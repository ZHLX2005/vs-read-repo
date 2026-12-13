---
vsr: 1
kind: plan
id: magpie-host-js-go
title: magpie 里 host.js 与 host.go 是什么关系
repo: magpie
created: 2026-12-13
---

# magpie 里 host.js 与 host.go 是什么关系

> 仓库 yetone/magpie（Go + JavaScript），锚定 HEAD 6a9b0c26（2026-12-13）。路径相对仓库根目录。
> 一句话答案：**host.go 是父进程（Go 写的宿主管理端），host.js 是子进程（Bun 里跑的宿主本体）；
> 两者通过 stdin/stdout 上一行一个 JSON 消息对话。** host.go 管「进程的生死、配额、记账」，
> host.js 管「插件代码怎么跑、请求怎么发」。下面的步骤把这句话拆成可以逐段对照源码的证据。

## 1. 先给结论：同一套协议的两端，不是两份实现

@file internal/plugin/store.go 1-17
@file internal/plugin/host.js 1-27
@note `internal/plugin/store.go` 的包注释（host.go 属于同一个包）写得很清楚：「magpie runs them under Bun … in one process (host.js) it talks to over stdin and stdout」。host.js 顶部 27 行则是**协议规范**：`{id, method, params}` 请求、`{id, result}` / `{id, error}` 回复、fetch 的 head/chunk 流式形状、abort 与 credit 两个控制消息。所以它们不是「同一功能的两种写法」，而是**同一条协议的两端**：Go 侧是客户端兼管理者，JS 侧是服务端兼运行时。
@learn 判断两个文件的关系，先看它们有没有共同的「协议定义」；有，就是两端，不是重复实现。
@habit 读跨语言项目，先分别读两侧文件顶部的注释——协议通常就写在那里。

## 2. 进程关系：host.go 拉起 host.js，父子进程各一根管道

@file internal/plugin/host.go 1363-1368
@file internal/plugin/host.go 1369-1378
@file internal/plugin/host.go 1417-1427
@note host.go 用 `bunCommand(..., "run", "--preload", opens, js)` 起一个 Bun 子进程跑 host.js；`cmd.StdinPipe()` 是父→子的写端，`proc.NewOutput` 给 stdout/stderr 各一根读端。四个 goroutine 分别负责：读 stdout（`read`）、等子进程结束（`reap`）、写 stdin（`writerLoop`）、写控制消息（`ctrlLoop`）。host.js 侧对应的是 `readline.createInterface({input: process.stdin})` 与 `process.stdout.write` 包出来的有序队列。
@learn 「父子进程 + 两根管道」是最朴素的跨语言调用方式；复杂的是管道上的协议与配额，不是进程本身。
@habit 读跨进程代码，先画「谁写哪个 fd」，再读消息格式。

## 3. 职责分工：Go 管生死与配额，JS 管插件与请求

@file internal/plugin/host.go 468-531
@file internal/plugin/host.go 181-223
@file internal/plugin/host.js 4584-4608
@file internal/plugin/host.js 1783-1805
@note Go 侧 `host` 结构体装的全是「管理」：调用表 `calls`、两道配额 `slots`/`streams`、控制队列 `ctrl`、进程树 `tree`、代理与地址。JS 侧 `handlers` 装的全是「业务」：`init`（落配置）、`providers`（列模型）、`prompt`（取提示词）、`authorize`/`callback`/`apiKey`（登录）、`tool`/`search`（工具与搜索）、`loadPlugins`（动态 import 插件）。一句话：**Go 决定「能不能、多少个、多久」；JS 决定「怎么做」。**
@learn 宿主系统的分工通常是「控制面在父进程、数据面在子进程」；先分清哪边是控制面，读起来就不会乱。
@habit 看到两边都有「同名概念」（比如 loaded、plugins），先确认哪边是权威、哪边是副本。

## 4. 消息形状：Go 的 message struct 就是 JS 写的所有行

@file internal/plugin/host.go 54-88
@file internal/plugin/host.js 120-153
@file internal/plugin/host.js 4697-4749
@note Go 的 `message` struct 是所有字段的并集：`id`/`result`/`error`（回复）、`event`/`status`/`headers`/`data`（流式）、`provider`/`account`/`said`（登录事件）、`level`/`message`（日志）、`loads`/`tags`/`usage`（插件上报）。JS 侧 `lineFor` 负责把一条消息序列化，超长就替换成一条错误（只让那个调用失败，不杀进程）；`send`/`sendCancelable`/`chunkLine` 是三种发送方式。主循环（`rl.on("line")`）按 `method` 分发：`abort`/`credit` 先行处理，`init`/`fetch`/`gatewayRequest`/登录步骤/普通 RPC 各有分支。
@learn 跨语言协议最容易出错的地方是「字段并集」与「可选字段」；读 struct 时把每个字段对应到 JS 的一个发送点。
@habit 读协议先读「发送函数」，再读「接收分发」；顺序反了容易被字段名带偏。

## 5. 生命周期：init 是分界线，之前之后职责不同

@file internal/plugin/host.go 1466-1483
@file internal/plugin/host.js 4592-4608
@file internal/plugin/host.js 4702-4735
@note init 之前，host.js 什么业务都不做：`ready` 是 undefined，所有请求都返回「the host has not been initialised」。init 之后，Go 把路径、配置、清单、上限一次交清，JS 把它们落到模块级变量，`loadPlugins` 加载插件，`watchHeavy` 开始计时。Go 侧 init 带 2 分钟超时且不可取消；JS 侧 `setReady`/`waitForReady` 让每个后续请求等 init 完成，同时能被自己的 signal 打断。
@learn 长生命周期子进程几乎都有一个「初始化屏障」；找到它，就找到了「什么必须先于什么」。
@habit 读子进程代码，先找它「在 init 之前拒绝一切」的那段；那是理解启动顺序的钥匙。

## 6. 流式请求：fetch 是唯一跨两端的「数据面」路径

@file internal/plugin/host.go 2248-2301
@file internal/plugin/host.go 236-302
@file internal/plugin/host.js 4806-4836
@file internal/plugin/host.js 194-225
@note 普通 RPC 是「一问一答」，fetch 是「一问、多帧回答、可中途 abort」。Go 侧 `call` 等 `c.done`；fetch 走 `beginStream`，每帧进 `call.push`，受 `window`/`owed` 约束，读者每消费一段就 `credit` 回去。JS 侧 `doFetch` 发 `head` 再逐帧发 `chunk`，`makeGate` 按窗口大小放行，`transitionFetch` 处理取消。两端的上限是同一组数字：512KiB 窗口、64KiB 帧、2048 字节帧开销。
@learn 流式协议的关键不是「怎么分帧」，而是「谁欠谁多少信用」；credit 是两端的共同语言。
@habit 读流式实现，先找「窗口」与「归还」两个动作，再看分帧细节。

## 7. 谁在什么时候写哪本账

@file internal/plugin/host.go 1489-1500
@file internal/plugin/host.js 404-419
@note Go 侧成功后写五本账（`noteFiles`/`noteLoaded`/`noteHanded`/`noteTools`/`noteSearches`），全部落到 `settings.Dir()` 下的文件，供下一次启动和另一个进程读。JS 侧只写一本：`watchHeavy` 在内存超界时发 `{event:"heavy"}`，Go 收到后 `recycle`。**持久化的账在 Go 侧，运行时的信号从 JS 侧来**——这是分工的又一个例子。
@learn 「谁持久化、谁上报」是宿主设计的固定问题；把它写进注释，比散落在代码里好。
@habit 看到 `event:` 开头的消息，去 Go 的 `dispatch` 找它的处理；通常是一本账或一次回收。

## 8. 用一句话检验你是否读懂了

@file internal/plugin/host.go 1266-1293
@file internal/plugin/host.js 4883-4886
@note 检验方法：如果 host.js 崩溃，谁会知道、谁会重启、重启时哪些状态会丢？答案在 host.go 的 `reap`→`fail`→`getLocked`→`start`，以及 host.js 的 `rl.on("close")`→`process.exit(0)`。能完整说出这条链，就说明两端的职责边界已经清楚了。
@learn 检验理解的最好方式是「假设一端挂掉，推演另一端的反应」。
@habit 读完一对父子进程，试着画一张「崩溃传播图」；画不出来说明还有一段没读到。
