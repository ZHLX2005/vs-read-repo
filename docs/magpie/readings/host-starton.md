---
vsr: 1
kind: reading
id: magpie-host-starton-analysis
title: magpie 插件宿主 startOn：结构体、启动准备、数据构建、循环与收尾（源码解析）
created: 2026-12-13
---

# magpie 插件宿主 startOn：结构体、启动准备、数据构建、循环与收尾（源码解析）

> 对象：yetone/magpie（Go + JavaScript），HEAD 6a9b0c26。路径相对仓库根目录。
> 这份是 `plans/host-starton.md` 的配套解析：把 `startOn` 一个函数拆成七段，
> 每段回答「它动了什么、为什么必须在这个位置」。行号锚定 HEAD；符号名比行号可靠。

## 1. 一句话概括

@file internal/plugin/host.go 1317-1319
@file internal/plugin/host.go 1489-1502

`startOn` 是「造一个能用的插件宿主」的工厂：脚本落盘 → 目录与模型目录 → 路径快照 →
环境与进程 → 结构体与四个 goroutine → 插件清单与 `init` → 记账。它成功时返回一个**已经
加载完插件**的 `*host`；失败时返回 `crashed`（子进程是否已死）让外层决定要不要换 Bun 重试。
它不登记 `current`、不重试、不打印用户提示——那三件事分别属于 `getLocked`、`start` 与 GUI。

## 2. 签名与返回值

@file internal/plugin/host.go 1317-1319
@file internal/plugin/host.go 1266-1293

```go
func startOn(ctx context.Context, bun string) (*host, bool, error)
```

| 返回值 | 含义 | 谁用 |
| --- | --- | --- |
| `*host` | 已启动、已 `init`、`loaded` 已填好的宿主 | `getLocked` 存进 `current` |
| `bool` | `crashed`：Bun 子进程在启动完成前就死了 | `start` 决定是否 `fallBack()` |
| `error` | 失败原因（脚本落盘 / 目录 / 启动 / init） | 外层包 `starting plugins:` 或 `whyDied` |

关键设计：`crashed` 只有失败时才有意义，且**只有它才能触发回退**。init 返回业务错误
（比如某个插件加载失败）不算 crashed——换 Bun 也没用，反而会把一个好版本标成坏版本
（代码里 #1877 的注释就是在说这件事）。

## 3. 启动准备（一）：三个脚本按内容哈希落盘

@file internal/plugin/host.go 1319-1334
@file internal/plugin/host.go 1105-1128
@file internal/plugin/host.go 38-52

`host.js`、`pi.js`、`opens.js` 都用 `go:embed` 编进二进制（38–52 行）。`hostScript`
把内容做 SHA-256，取前 6 字节命名：`plugin-host/host-<hash>.js`。先 `steady.ReadFile`
比对内容，相同就复用；不同就写新文件。写失败时再回读一次——Windows 上另一个 magpie
实例可能已经写了同名文件并让 Bun 打开，rename 覆盖会失败，但内容相同就可以接受。

| 脚本 | 作用 | 怎么进 Bun |
| --- | --- | --- |
| `host.js` | 宿主本体（4886 行） | `bun run --preload opens.js host-<hash>.js` |
| `pi.js` | 把 pi 的扩展当插件加载 | 由 host.js 在遇到 pi 插件时 import |
| `opens.js` | preload：拒绝「打开空目标」 | `--preload`，先于所有插件代码执行 |

## 4. 启动准备（二）：0700 的设置目录

@file internal/plugin/host.go 1332-1334

`os.MkdirAll(settings.Dir(), 0o700)`。这个目录后面要放 `plugin-auth.json`（登录凭据）、
`plugins.json`、Bun、插件的 `node_modules`。`startOn` 自己不写这些，但它拉起的 host 会写，
所以目录必须先存在、且只有当前用户可读。

## 5. 启动准备（三）：模型目录先种副本，再后台同步

@file internal/plugin/host.go 1335-1360
@file internal/catalog/bundled.go 84-100
@file internal/catalog/catalog.go 703-716
@file internal/catalog/catalog.go 1019-1030

`catalog.Seed()` 把编进二进制的 models.dev 副本解出来；`catalog.Source()` 为空说明还没有
可用副本，于是开一个 **30 秒超时**的后台 goroutine 调 `syncCatalog`，成功就
`forgetProviders()`。`catalogCancels`（id → cancel）让 `cancelCatalogSyncs` 能统一取消，
`catalogSyncing` 让退出时能等它结束。注释里的 #1922、#1928 说明原因：一个插件的 provider
可能有 models.dev 上列出的模型，但**启动不能卡在网络上**。

## 6. 启动准备（四）：加载前的路径快照

@file internal/plugin/host.go 1361-1362
@file internal/plugin/pathstamp.go 65-74

`seen, seenParts := seenStampParts()` 在启动前取一次指纹（`plugins.json` + 按路径添加的
插件的文件元数据）。它唯一的消费者是 1491 行的 `noteFiles(..., seen, seenParts, h.started)`：
加载期间文件被改过，就靠这份「之前」的快照识别出来，避免「读到旧内容、之后又不再重启」。

## 7. 启动准备（五）：代理 → 命令 → 地址 → 环境

@file internal/plugin/host.go 1363-1368
@file internal/plugin/host.go 2405-2418
@file internal/plugin/bun.go 442-462
@file internal/plugin/host.go 2507-2530
@file internal/plugin/host.go 2532-2562

四步顺序不能换：

1. `hostProxy(env())` 记下「用哪套代理启动」，之后 `proxyMoved` 拿它和当前环境比；
2. `bunCommand(..., "run", "--preload", opens, js)`：`bun run` 用 magpie 的代理
   （插件的请求是插件自己发给厂商的），其它 bun 命令用下载代理（`dlEnv`）；
3. `hostAddr(cmd.Env)` 算 `MAGPIE_ADDR`：`MAGPIE_ADDR=0.0.0.0:…` 会折成 `127.0.0.1:…`，
   没有就用 `settings.SavedAddr()`；
4. `hostEnv(cmd.Env)` 把 `*_PROXY` 改名成 `MAGPIE_*_PROXY`，并补 `MAGPIE_ADDR`、
   `MAGPIE_EXE`。改名是因为 **Bun 只读一次 `*_PROXY` 并让所有 fetch 都走它**，
   改名后 host.js 才能按请求挑代理；SOCKS5 由 `netproxy.ForBun` 桥接。

## 8. 启动准备（六）：stdin 与「与 Wait 分离」的 stdout/stderr

@file internal/plugin/host.go 1369-1378
@file internal/proc/output.go 1-50

`cmd.StdinPipe()` 给 host 写请求；`proc.NewOutput(cmd)` 给 stdout/stderr 各一根自己的管道，
**与 `Wait` 分开读**。`Output` 的注释记了真实事故：插件起的守护进程继承了 stdout，
`cmd.StdoutPipe()` 的读端永远等不到 EOF，`Wait` 就永远不返回，47 小时后留下 57 个
`<defunct> magpie-bun`。`Output.start` 在命令结束的那一刻就 `Wait`，再给读端
`OutputGrace`（2 秒）读完最后内容，然后关管道。

## 9. 登记与进程树：live 锁、EndHosts、StartTree

@file internal/plugin/host.go 1379-1394
@file internal/plugin/host.go 557-569
@file internal/plugin/host.go 578-597
@file internal/proc/tree.go 1-56

「启动」与「计数」在同一把 `live` 锁下：`live.ended` 为真（`EndHosts` 已跑，magpie 要重启
换版本）时直接关 output 返回 `errHostsEnded`，不会漏登记。`output.StartTree(cmd)` 把子进程
放进自己的进程组/会话（Unix）或 job object（Windows），`Tree.Kill` 连同插件起的浏览器、
守护进程一起结束（#5402：620 个 msedge.exe、一小时 57GB 临时 profile）。`live.efficient`
为真时再 `SetEfficiencyMode`，把宿主放进 Windows 的 EcoQoS。

## 10. 结构体（一）：host 的字段 = 约束清单

@file internal/plugin/host.go 468-531

| 字段 | 一句话约束 |
| --- | --- |
| `out chan writeReq` | 唯一写 stdin 的队列，有界（callLimit），写不进去就反压 |
| `slots` / `streams` | 两道独立配额：192 个调用 / 128 个流式，RPC 预留 64 |
| `ctrl` / `ctrlWake` | 控制消息（credit、abort）合并队列，abort 先于 credit |
| `ctx` / `cancel` | 控制写等待随 host 结束而放弃 |
| `stopping` | 关 stdin 前置位，`admit` 之后不再收新调用（#9495） |
| `failOnce` | stdout 读端与 stdin 写端谁先发现失败都只失败一次 |
| `proxy` / `proxyAt` / `addr` | 代理或网关地址变了就换 host（#1363） |
| `output` / `waited` / `tree` | 子进程的管道、等待函数与进程树 |

## 11. 结构体（二）：call 的状态机与 credit 窗口

@file internal/plugin/host.go 108-127
@file internal/plugin/host.go 129-170
@file internal/plugin/host.go 181-223

`callState` 五态：`sending → active → draining/aborting → released`；`callEvent` 六事件。
`call` 的流式字段：`queue` 按到达顺序存帧、`window`/`owed` 是 credit 记账、`headed`
保证只有一个 head。上限：

| 常量 | 值 | 作用 |
| --- | --- | --- |
| `streamWindow` | 512 KiB | 单个流的 credit 窗口 |
| `streamBudget` | 64 MiB | 所有流窗口之和 |
| `maxFrame` | 64 KiB | 一帧解码后的最大字节 |
| `frameOverhead` | 2048 | 每帧额外记的元数据成本 |
| `rpcReserve` | 64 | 给普通 RPC 预留的调用名额 |
| `maxWireLine` | 32 MiB | 子进程单行上限（init 时告诉它） |
| `streamWait` | 1 分钟 | 预算用满时一个 fetch 最多等多久 |

`streamLimit() = 64MiB / 512KiB = 128`，`callLimit() = 128 + 64 = 192`。

## 12. 循环：四个 goroutine，各管一条方向

@file internal/plugin/host.go 1417-1427
@file internal/plugin/host.go 1636-1661
@file internal/plugin/host.go 2010-2037
@file internal/plugin/host.go 2114-2124

| goroutine | 读/写 | 失败时 |
| --- | --- | --- |
| `read` | 逐行读 stdout | 行超 `lineLimit` 直接判死；EOF 后 `fail` |
| `reap` | 等子进程 | 一结束就 `fail` 并从 `live` 删除 |
| `writerLoop` | 唯一写 stdin | 写失败让整个 host 失败 |
| `ctrlLoop` | 唯一写控制消息 | abort 写成功前不释放 slot |

另有一个 goroutine 读 stderr 当日志（`drainStderr`，单行超 4MiB 丢弃剩余）。「一个方向一个
写者」是这套协议能成立的前提：大回复堵不住 abort，abort 也不会被大回复插队。

## 13. 数据构建（一）：哪些插件进宿主

@file internal/plugin/host.go 1429-1455
@file internal/plugin/store.go 244-249
@file internal/plugin/store.go 495-506
@file internal/plugin/store.go 576-587
@file internal/plugin/agent.go 43-58
@file internal/plugin/gateway.go 23-32
@file internal/plugin/pathread.go 146-157

`Load()` 读 `plugins.json`，读不出来就当没有插件（刻意的：读不出的清单不该让启动失败）。
三个 `continue` 条件决定了「不进宿主」的完整名单：

1. `e.Off`：用户关了；
2. `InMagpieOnly(target)`：网关中间件、agent、窗口部分、隐私模型启动器——都跑在 magpie
   自己的进程里（`internal/middleware`、`internal/agentplug` 等）；
3. `Held(target)` 非空：用户插件的文件暂时读不到，放进 `held` 等能读了再重启宿主。

剩下的组成 `items`：`spec` / `target` / `options` / `gateway` / `path`。`hostOptions` 还会在
「不跑页面服务」的 magpie 里把插件占用的端口换成一个空闲端口。

## 14. 数据构建（二）：init 的十四项规矩

@file internal/plugin/host.go 1456-1483
@file internal/plugin/host.go 1548-1573
@file internal/plugin/host.js 4584-4608

| 组 | 参数 | 说明 |
| --- | --- | --- |
| 路径 | `authPath` `modelsDevPath` `piPath` `directory` | 凭据、模型目录、pi 扩展、工作目录 |
| 配置 | `config` `prefer` `options` | OpenCode 的 provider 配置、provider id 归属、用户选项 |
| 清单 | `plugins` | 每个插件的 spec/target/options/gateway/path |
| 上限 | `loadMillis` `listMillis` `lineMax` `heavy` | 各 20 秒、32MiB、内存上界与检查节奏 |

调用带 2 分钟超时，且是唯一不可取消的调用（`c.cancellable = method != "init"`）。host.js 的
`handlers.init` 把这些落到模块级变量，`loadPlugins` 之后才 `watchHeavy` 开始计时；
`setReady`/`waitForReady` 让后续每个请求先等 init，且各自能被自己的 signal 打断。

## 15. 失败路径：crashed 与 stop

@file internal/plugin/host.go 1484-1488
@file internal/plugin/host.go 1065-1103
@file internal/plugin/bun.go 146-169

init 失败：`crashed := !h.alive()` → `h.stop()` → 包 `starting plugins: %w`。`stop()` 先置
`stopping`、关 stdin，等 2 秒（`stopWait`）；`renewing > 0` 时最多等到 15 秒
（`stopRenewing`），因为厂商可能已经作废旧 refresh token，新 token 必须存下来；最后
`kill()` 结束整棵进程树。外层 `start` 用 `crashed` 决定是否 `whyDied` + `fallBack`。

## 16. 成功路径：五本账

@file internal/plugin/host.go 1489-1500
@file internal/plugin/pathstamp.go 150-206
@file internal/plugin/lastloaded.go 43-66
@file internal/plugin/providers.go 350-355
@file internal/plugin/tools.go 121-150
@file internal/plugin/search.go 180-205

| 函数 | 写什么 | 谁读 |
| --- | --- | --- |
| `noteFiles` | 路径插件已加载的文件 | `pathsStamp`（决定是否重启） |
| `noteLoaded` | 每个插件的加载结果 | `LastLoaded` |
| `noteHanded` | 交给宿主的 options | `noticeOptions`（另一个进程改了设置） |
| `noteTools` | 插件提供的工具 | 工具列表 |
| `noteSearches` | 插件提供的搜索 API | `NotedSearches` |

`h.loaded` 留在内存里，`Plugins()` 直接返回它；文件版本供下一次启动和另一个进程使用。

## 17. 回退：start 的两次 startOn

@file internal/plugin/host.go 1266-1293
@file internal/plugin/bunready.go 197-230
@file internal/plugin/bunupdate.go 256-271
@file internal/plugin/bunupdate.go 273-290

`start` 先 `hostBun(ctx)`（可能是下载中，`bunReadyWait` 10 秒内有界等待），再 `startOn`。
失败且 `crashed` 且不是 `MAGPIE_BUN` 时：`fallBack()` 拿上一个 Bun 再 `startOn` 一次，
成功则 `setAside(当前 Bun, 原因)`——加进 `state.json` 的 `Bad`，`Current`/`Previous` 前移，
从磁盘删除。「回退」与「标记坏版本」必须成对：只回退不标记，下次启动还会踩同一个坑。

## 18. 结束：recycle / retire / stop / EndHosts

@file internal/plugin/host.go 1596-1610
@file internal/plugin/host.go 968-1002
@file internal/plugin/host.go 1004-1019
@file internal/plugin/host.go 578-597

| 入口 | 触发 | 行为 |
| --- | --- | --- |
| `recycle` | 内存超 `heavyMB`、插件更新 | `current = nil`，`retire()` |
| `retire` | 被替换 | 先试 `stopIfIdle()`，否则后台每 250ms 试，最多 10 分钟 |
| `stop` | 强制 | 关 stdin、等续期、`kill()` |
| `EndHosts` | magpie 换版本前 | 停所有 host、等 `Wait`、此后不再启动 |

`stopIfIdle` 的「检查是否空闲」与「置 `stopping`」在同一把锁下——否则刚判定空闲就被塞进
一个新调用，写进已关闭的 stdin（#9495）。

## 19. 验证地图

@file internal/plugin/modelsdev_wait_test.go 78-131
@file internal/plugin/reap_linux_test.go 119-152
@file internal/plugin/host_script_test.go 20-56
@file internal/plugin/plugin_authstore_test.go 120-140

| 测试 | 证明什么 | 对应本文章节 |
| --- | --- | --- |
| `modelsdev_wait_test.go` | models.dev 卡住时 `startOn` 仍快速返回 | 第 5 节 |
| `reap_linux_test.go` | `EndHosts` 之后没有残留子进程 | 第 9、18 节 |
| `host_script_test.go` | 脚本按内容哈希落盘、同内容复用 | 第 3 节 |
| `plugin_authstore_test.go` | 真实 `startOn` 起宿主后 auth 文件正确 | 第 16 节 |

读完后自问：init 超时谁收尾？插件文件在加载中被改，下次启动怎么知道？如果答不上来，
回到对应章节的源码，而不是继续往下读。

## 20. 三个容易读错的地方

1. **`crashed` 不等于「失败」**：init 返回业务错误时 `crashed=false`，不触发回退。
2. **`hostProxy` 只是记账，不设环境**：真正设 `*_PROXY` 的是 `hostEnv`，而且改成了
   `MAGPIE_*_PROXY`；`hostProxy` 的返回值只用于 `proxyMoved` 比对。
3. **`seenStampParts` 在启动前取**：它不是为了判断「现在要不要重启」，而是为了判断
   「加载期间有没有被改」——这两件事用的是同一份数据，但时机相反。
