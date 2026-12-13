---
vsr: 1
kind: reading
id: magpie-host-js-go-analysis
title: magpie 里 host.js 与 host.go 的关系（源码解析）
created: 2026-12-13
---

# magpie 里 host.js 与 host.go 的关系（源码解析）

> 对象：yetone/magpie（Go + JavaScript），HEAD 6a9b0c26。路径相对仓库根目录。
> 这份是 `plans/host-js-go.md` 的配套解析：用一张对照表把「谁负责什么」定下来，
> 再逐条给源码位置。行号锚定 HEAD；符号名比行号可靠。

## 1. 一句话

@file internal/plugin/store.go 1-17
@file internal/plugin/host.js 1-27

**host.go 是父进程（Go）的管理端，host.js 是子进程（Bun）的运行时；两者是同一条 JSON 行协议的两端。**
host.go 决定「能不能、多少个、多久、死了怎么办」；host.js 决定「插件怎么 import、请求怎么发、帧怎么切」。
不存在「两份实现」：Go 侧没有任何插件执行逻辑，JS 侧没有任何进程配额逻辑。

## 2. 对照表

| 维度 | host.go（Go，父进程） | host.js（JS，子进程） |
| --- | --- | --- |
| 角色 | 客户端 + 管理者 | 服务端 + 运行时 |
| 进程 | `exec.Cmd`，`proc.Tree` | Bun，`--preload opens.js` |
| 通信 | stdin 写、stdout 读、stderr 当日志 | `readline` 读 stdin、`process.stdout` 写 |
| 配额 | `slots` 192 / `streams` 128 / 窗口 512KiB | `MAX_FRAME` 64KiB / gate 按窗口放行 |
| 状态 | `calls` 表、`live` 表、`retire` | `inflight`、`ready`、`plugins` |
| 持久化 | `noteFiles` 等五本账 | 只发 `heavy` 事件，不写盘 |
| 结束 | `stop`/`kill`/`EndHosts` | `rl.on("close")` → `process.exit(0)` |

## 3. 进程关系

@file internal/plugin/host.go 1363-1368
@file internal/plugin/host.go 1369-1378
@file internal/plugin/host.go 1417-1427
@file internal/plugin/host.js 4750-4758
@file internal/plugin/host.js 4883-4886

host.go 用 `bunCommand(..., "run", "--preload", opens, js)` 起子进程，`StdinPipe` 写、
`proc.NewOutput` 读 stdout/stderr；四个 goroutine 各管一条方向（read / reap / writerLoop /
ctrlLoop）。host.js 侧 `readline.createInterface` 逐行读，`rl.on("close")` 置 `closed`，
`pending` 归零时 `process.exit(0)`。父子两端对「结束」的理解一致：stdin 关闭 = 父进程不要我了。

## 4. 消息形状

@file internal/plugin/host.go 54-88
@file internal/plugin/host.js 120-153
@file internal/plugin/host.js 4759-4773
@file internal/plugin/host.js 4774-4781

Go 的 `message` struct 是 JS 所有发送行的并集（回复、流式、事件、日志、上报）。JS 的
`lineFor` 把消息序列化，超 `wireLineMax`（32MiB）时替换成一条只让该调用失败的错误；
`send`/`sendCancelable`/`chunkLine` 是三种发送路径。主循环先处理 `abort` 与 `credit`
（它们不占 `pending`），再按 `init` / `gatewayRequest` / `fetch` / 登录步骤 / 普通 RPC 分发。

## 5. init 是分界线

@file internal/plugin/host.go 1466-1483
@file internal/plugin/host.js 4592-4608
@file internal/plugin/host.js 4702-4735

init 前，host.js 的 `ready` 是 undefined，任何请求都返回「the host has not been initialised」。
init 时 Go 一次交清路径、配置、清单、上限；JS 落到模块级变量，`loadPlugins` 后 `watchHeavy`
开始计时。Go 侧 init 带 2 分钟超时且 `cancellable = false`；JS 侧 `setReady`/`waitForReady`
让后续请求等 init，但每个请求能被自己的 signal 打断。

## 6. 数据面：fetch 的 credit 是两端共同语言

@file internal/plugin/host.go 236-302
@file internal/plugin/host.go 2248-2301
@file internal/plugin/host.js 194-225
@file internal/plugin/host.js 4806-4836

普通 RPC 一问一答；fetch 一问、多帧回答、可 abort。Go 侧每帧 `push` 进 `call.queue`，
受 `window`/`owed` 约束，读者消费后 `credit` 归还；JS 侧 `makeGate` 按窗口放行，`doFetch`
发 head 再逐帧发 chunk。两端用同一组数字：512KiB 窗口、64KiB 帧、2048 字节帧开销。

## 7. 记账：持久化在 Go，运行时信号在 JS

@file internal/plugin/host.go 1489-1500
@file internal/plugin/host.js 404-419

Go 成功后写五本账（`noteFiles`/`noteLoaded`/`noteHanded`/`noteTools`/`noteSearches`），
供下次启动与另一个进程读。JS 侧只发一个运行时信号：`watchHeavy` 内存超界时
`{event:"heavy"}`，Go 收到后 `recycle`。**账在 Go，信号从 JS 来**。

## 8. 崩溃传播

@file internal/plugin/host.go 550-555
@file internal/plugin/host.go 2043-2075
@file internal/plugin/host.go 1130-1173
@file internal/plugin/host.js 4883-4886

host.js 退出 → Go 的 `read` 读到 EOF → `fail(quitErr(wait()))` → 所有未完成调用收到错误、
`dead` 关闭；`reap` 从 `live` 删除；下一次 `getLocked` 发现 `current` 死了就 `start` 新的。
JS 侧不会知道 Go 死了以外的事——它只看到 stdin 关闭，然后 `process.exit(0)`。

## 9. 三个容易读错的地方

1. **host.go 不在 host.go 顶部写包注释**：包注释在 `store.go`，host.go 只是同包的一个文件。
2. **`hostProxy` 与 `hostEnv` 不是一回事**：前者只记账（供 `proxyMoved` 比对），后者才真正设环境变量，且改成 `MAGPIE_*_PROXY`。
3. **`loaded` 有两份**：Go 的 `h.loaded` 是内存副本，磁盘上的 `noteLoaded` 是给下一次启动读的；两者内容相同、用途不同。
