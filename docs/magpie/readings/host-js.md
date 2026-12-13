---
vsr: 1
kind: reading
id: magpie-host-js-analysis
title: magpie 社区插件宿主 host.js：源码解析
created: 2026-12-13
---

# magpie 社区插件宿主 host.js：源码解析

> 对象：yetone/magpie（Go + JavaScript），HEAD 6a9b0c26。路径相对仓库根目录。
> 这份是 `plans/host-js.md` 的配套源码解析：讲清 Go 与 Bun 两个进程之间到底发生了什么，
> 以及 host.js 里那些 Node.js 写法为什么必须那样写。
> 行号锚定 HEAD，符号名比行号可靠。

## 1. 一句话概括

magpie 的社区插件不是 Go 代码，而是 npm 包（OpenCode 风格的插件）。为了不把第三方代码编进主程序，magpie 把 Bun 当子进程跑 `internal/plugin/host.js`，由 host.js 去 `import()` 这些插件，双方用 **stdin/stdout 上「一行一个 JSON」** 通信。Go 侧是 `internal/plugin/host.go`，JS 侧是 `internal/plugin/host.js`。

这条边界带来四个必须自己解决的问题，也是整份 host.js 的主线：

1. **背压**：回复可能是几 MB 的流，父进程读得慢时子进程不能无限缓存。
2. **取消**：请求随时可能被调用方放弃，I/O 必须真的停下来，而不是「结果丢掉、请求还在跑」。
3. **并发**：一个 host 同时服务多个请求、多个插件，任何一处同步阻塞都会拖住全部。
4. **持久化**：登录信息写在 `plugin-auth.json`，崩溃和并发写都不能把它读成「没有登录」。

## 2. 协议：三种消息形状

@file internal/plugin/host.js 1-42
@file internal/plugin/host.go 55-95

host.js 顶部注释就是规范：

- **请求**：`{id, method, params}`。
- **普通回复**：`{id, result}` 或 `{id, error: {message}}`。
- **流式回复**（只有 `fetch`）：先 `{id, event: "head", status, headers}`，再若干 `{id, event: "chunk", data}`（base64），最后 `{id, result: null}`。
- **控制**：`{method: "abort", params: {id}}`、`{method: "credit", params: {id, n}}`。控制消息没有 `id` 等待回复，所以不占调用名额。
- **主动事件**：`{event: "log" | "toast" | "auth" | "load" | "tag" | "usage" | "heavy" | "recovered" | "signingIn"}`，`id == 0`。

Go 侧 `message` struct 就是这几种消息的并集：`ID`、`Result`、`Error`、`Event`、`Status`、`Headers`、`Data`，外加事件用的 `Provider/Account/Level/Message/...`。`ID == 0` 一律当事件。

为什么不用 gRPC / JSON-RPC 框架：这个协议只需要「一行一个 JSON」，Bun 和 Go 各自的标准库都能直接读写，没有依赖、没有版本协商。代价是流控、取消、上限都得自己写——也就是下面几节。

## 3. Go 侧：call 是一次调用的全部状态

@file internal/plugin/host.go 108-180
@file internal/plugin/host.go 469-534

`call` 字段按职责分四组：

- **答案**：`done chan message`、`closed atomic.Bool`。
- **流**：`stream`、`queue []message`、`queued`、`wake chan struct{}`、`headed bool`。
- **credit**：`window`（这次调用拿到的额度）、`owed`（子进程已花、读者还没还的部分）。
- **生命周期**：`state callState`、`terminal *message`、`over error`、`stopped bool`、`stopCancel func() bool`。

`host` 持有 `cmd`、`in io.WriteCloser`、`out chan writeReq`（有界写队列）、`outSpace chan struct{}`、`calls map[int64]*call`、`next int64`。注释写得很直白：写队列由 callLimit 界定，所以子进程卡住时是「父进程施加背压」，而不是积压无限增长。

`callState` 五个值：`callSending`（还没写完请求）、`callActive`（进行中）、`callDraining`（已结束、队列里还有没被读走的数据）、`callAborting`（abort 已排队但还没写出去）、`callReleased`。`callEvent` 六个：`callAccepted`、`callAnswered`、`callCancelled`、`callConsumed`、`callAbortWritten`、`callHostFailed`。所有状态迁移都在 `h.mu` 下，`transitionLocked` 是唯一入口。

## 4. 流控：credit 的两个半边

@file internal/plugin/host.js 195-248
@file internal/plugin/host.js 4467-4580
@file internal/plugin/host.go 181-239
@file internal/plugin/host.go 240-343

四个数字（两侧注释里都写了同一组）：

| 名字 | 值 | 含义 |
| --- | --- | --- |
| `streamWindow` / `window` | 512KiB | 一次 fetch 起步拿到的额度 |
| `streamBudget` | 64MiB | 所有活跃调用共享的总预算 → 最多 128 个并发流 |
| `maxFrame` / `MAX_FRAME` | 64KiB | 单帧最大解码字节 |
| `frameOverhead` / `FRAME_OVERHEAD` | 2048 | 每帧除字节外还要花掉的额度（消息结构 + 解码切片） |

`rpcReserve = 64` 让 `callLimit = 128 + 64 = 192`：流式 + RPC + 正在退场的调用总数有上界，控制队列（每次调用最多一条）也就有界了。

JS 侧：`makeGate(window)` 维护 `free`，`take(want)` 返回这次能发多少（不够就返回一个 promise，等 `add` 唤醒），`spend(cost)` 扣额度，`add(n)` 是读者归还。`fetchAs` 里 `for await (const chunk of res.body)` 拿到上游的块，按 `Math.min(MAX_FRAME, 剩余)` 切成帧，`gate.spend(n + FRAME_OVERHEAD)` 后 base64 发送。**关键点**：`gate.take` 是 `await` 的，额度不够时整个读取循环停在这里，上游的流自然就不再被拉取——这就是「慢读者反压上游」的实现。

Go 侧：`push(m)` 校验 head 只许一次、headers 不超过 `maxHeadEntries=256` 和 `maxHeadBytes=64KiB`、chunk 必须是合法 base64 且 1..maxFrame 字节；`c.window > 0 && c.owed+cost > c.window` 直接判定子进程违约（`errProtocolOverrun`）并放弃这次调用。`credit(n)` 把 `owed` 减回去，再 `h.credit(c, n)` 合并后写给子进程（`ctrl` 结构专门做「credit 合并、abort 只发一次」）。

为什么不用「读多少给多少」的简单背压：那样只能控制「读者已经读的部分」，读者一停，生产者也停，但**窗口**给了明确的「可以领先读者多少」的额度，帧开销也计入，于是「很多很小的帧」也不能绕过内存上界。测试 `TestHostStreamCreditBoundsTheQueue`、`TestHostStreamFrameOverheadBoundsTheQueue` 守的就是这两点。

## 5. 写队列：Node 的 stdout 是异步的

@file internal/plugin/host.js 42-155

这段是整份 host.js 最容易被写错的地方，注释写得很清楚：

- `process.stdout.write(line)` 返回 `false` **不表示没写进去**，只表示缓冲区满了。行已经被接收，不能再写一次。
- 所以 `pump()` 写完一行后，如果返回 false，就 `waitDrain()` 等 `drain` 事件，再继续。
- 所有行进 `outq`，`queueLine` 返回 `{promise, cancel}`：`cancel` 在行还没写出去时把它从队列里摘掉，用于「调用方已经放弃了」。
- `outFail` 一旦置位，所有还在排队的行一起失败——不能让它们永远挂着。

`lineFor` 是另一层保护：序列化后如果超过 `wireLineMax`（32MiB，Go 在 init 时通过 `lineMax` 告知），**只让这一次调用失败**（返回一条 error 行代替），事件直接丢弃，绝不写一条超长行——因为 Go 侧 `readLine` 遇到超长行会认为「子进程永远不换行」，直接杀掉整个 host。

对应 Go 侧：`readLine` 用 `bufio.Reader.ReadSlice('\n')` 拼行，超过 max 返回 `errLineTooLong`；`chunkFrame` 是快路径，因为 chunk 行形状固定且 base64 不需要 JSON 转义，用前缀/后缀切割代替 `encoding/json` 全量扫描（注释说 base64 的每个字节都被扫描多次，成本比解码本身还高）。`chunk_frame_test.go` 守「快路径与慢路径结果一致」。

## 6. 事件循环纪律：不许同步等待

@file internal/plugin/host.js 426-450
@file internal/plugin/host.js 1361-1400
@file internal/plugin/auth_lock_async_test.go 19-85

- `inTime(step, ms, what, ctl)`：`Promise.race([step, timeout])`，超时抛 `Late` 并 `ctl.abort()`，让底层 I/O 也停。注释提到一个具体 bug（#4678）：不 abort 的话，超时只是「结果不要了」，请求还在跑。
- `sleep(ms)`：`setTimeout` 包装。注释明确写着「host 里没有任何别的方式等待：`Atomics.wait` 在这里冻结了所有插件的请求、模型列表和签入」（#5112）。
- `lockAuth()`：用 `openSync(lock, 'wx')` 抢文件锁，抢不到就 `await sleep(...)` 轮询，锁超过 `AUTH_LOCK_STALE = 10s` 视为上一个 host 死了。测试 `TestAuthLockWaitDoesNotFreezeTheHost` 就是守「等锁期间别的请求还能跑」。

## 7. fetch 拦截：插件以为自己在直接上网

@file internal/plugin/host.js 275-340
@file internal/plugin/host.js 447-470
@file internal/plugin/host.js 815-982

`globalThis.fetch` 被替换成一个包装函数，顺序是：

1. `movedIn(input, init)`：检查这次请求是否携带「已迁走到另一台电脑」的登录 token（`plugin-auth.moved.json` 里的 head/len/sha256）。命中直接 reject。如果清单存在但读不出来，**拒绝所有请求**，而不是当成空——否则那些 token 会从这台机器漏出去（#9744）。
2. `unsaid(input, init)`：删掉 magpie 自己的 `x-magpie-*` 头（工作目录、session、caller agent 等）。这些是给插件读的，不能发给厂商。
3. `whileSigningIn(input, init)`：如果当前在跑某个登录流程，把它的 signal 叠加进来，登录被放弃时这次 fetch 也停（#5016）。
4. 按 `via`（`AsyncLocalStorage`）决定代理：`""` 用全局代理，`"direct"` 直连，URL 用它。

`proxied(env)` 和 `guard(o)` 处理子进程：插件用 `Bun.spawn` 起的程序，如果 stdin/stdout 是 `"inherit"` 或指向 host 自己的管道，就改成 `"ignore"` / 指向 stderr（注释里有真实事故：`devin auth login` 用 `stdio: "inherit"` 把 host 的下一条请求当成了自己的输入）；没有 cwd 的程序默认跑在 `plugin-work/`，避免把文件写进 magpie 的配置目录；代理环境变量也注入进去（Node 的 fetch 默认不看 `*_PROXY`，所以还要设 `NODE_USE_ENV_PROXY=1`）。

`http2.connect` 也被包了（#1035）：Cursor 插件用 `node:http2` 直连，不走 `fetch`，所以要在 `createConnection` 里套一个 `tunnel()`——自己实现 HTTP CONNECT，把 socket 接到代理上。`tunnel()` 用 `Duplex` 做一个「先排队、连上后再放行」的流，CONNECT 失败时把代理的回复文本带进错误信息（「proxyconnect tcp: ...」）。

## 8. auth.json：读不到 ≠ 没有

@file internal/plugin/host.js 1101-1300
@file internal/plugin/host.js 1370-1456

读路径：

- `readAuthState`：文件不存在 → `{all: {}, known: true}`；解析失败 → 先试 `.bak`，再不行 `known: false`。全零文件（崩溃留下的，#1505）也走这条路。
- `readAuth`：按 `mtime + size + ino` 缓存；文件太新（2 秒内）时连字节一起比，因为 Linux 的时间戳精度可能不足以区分两次写。读失败时**沿用上一次好结果**，绝不返回空。
- `noteAuth`：对比这次读到的和上次的，有变化就 `forgetAccount`（丢掉这个账号缓存的 loader/info），并通知 magpie「账号增删了」。这样另一个 magpie 进程（比如 gateway 作为服务跑）改了文件，这个 host 也能跟上。

写路径：

- `writeDurable`：临时文件 → 逐段 `writeSync` → `fsyncSync` → `renameSync`。rename 遇到 Windows 的 `EPERM/EACCES/EBUSY`（文件被扫描器或读者占用）会重试 50 次，每次 10ms。
- `keepAuth`：写之前先把当前文件变成 `.bak`；如果当前文件读不出来，先 `keepBad` 复制成 `.bad-<时间>`，**绝不写空覆盖它**。
- `changeAuth`：进程内用 `authQueue` 串行，跨进程用 `plugin-auth.json.lock`。改的时候重新读一遍文件，只改自己那几个账号，避免把另一个进程刚写的新 token 覆盖掉。

这套「读不到 ≠ 空」「写前备份」「锁 + 重读」是持久化数据的三条基本纪律，和 Go 侧 `internal/lastgood` 是同一个思路。

## 9. 账号作用域：AsyncLocalStorage

@file internal/plugin/host.js 1457-1530
@file internal/plugin/host.js 1556-1614
@file internal/plugin/host.js 1626-1719

一个 provider 可以有多个账号：第一个存 `provider`，其余存 `provider#<slot>`（`freshKey`）。

- `scope` 是 `AsyncLocalStorage`，存 `{provider, key, had}`：这次请求属于哪个 provider、哪个账号、开始时是否已登录。
- `keyFor(id)`：插件用 provider id 调 `auth.set` 时，如果当前作用域的 provider 就是它，就落到当前账号上，否则用 id 本身。
- `inScope(provider, key, fn)`：进入作用域执行。`had` 用来处理「hook 运行期间账号被登出」：这种情况下 hook 保存的 token 不会把它重新登回来。
- `settle(provider, key)`：登录保存后判断「这是不是已有账号」。规则依次是：插件自己的 `auth.same` hook → 相同 accountId 且 uid 不冲突 → 改名（同 uid、名字变了且其中一个是 uid）→ 没有 id 时比较 secret。命中的话合并到已有账号，保留原 accountId。
- `makeClient()`：给插件一个 OpenCode 形状的 client（`auth.set/remove/lock`、`tui.showToast`、`app.log`、`config.get`），外面套一层 `Proxy`：插件问任何没实现的方法，都返回 `{data: undefined}`（`stub`）。这样宿主只实现一部分 API，插件也不会因为「方法不存在」直接崩。

## 10. 加载：入口规则与「谁服务这个 provider」

@file internal/plugin/host.js 1719-1900
@file internal/plugin/host.js 2119-2160

`entries(target)` 按 OpenCode 的规则找入口：`package.json` 的 `exports["./server"]` → `main` → `exports["."]` → `index.ts/tsx/js/mjs/cjs`。找不到就报一个「这不是 OpenCode 或 magpie 插件」的错（如果只有 `bin`，提示它可能是 MCP server）。

`servers(mod)` 从模块里取插件函数：`default` 是 `{server}` 对象就取 `server`，否则取所有导出的函数，或 `{server}` 对象。

`loadPlugins(list)`：

- 用 `Promise.all` 并行加载，每个插件包一层 `inTime(..., loadWait, ...)`，一个卡住不拖累其他。
- 只有网关钩子的包（`GatewayOnly`）不需要 OpenCode 入口。
- 加载完统一跑 `config` hook，**串行**，因为后一个可能基于前一个改过的配置。
- 每个插件签入的 provider，其配置条目只由「服务这个 provider 的插件」的 config hook 决定（`ownConfig`），避免第三方插件的 `models: {}` 把社区插件的模型清空。

`auths()`：provider id → 由哪个插件的 auth hook 服务。规则是「后加载的覆盖先加载的」，但有两条例外：第三方包不能从 `@magpie-community/` 包手里抢 id（真实事故：三个未审核的 CodeArts 插件抢走了社区插件的 `codearts`，把账号登出了）；用户自己的文件夹插件按顺序可以抢；用户在 `prefer` 里指定的最终生效。

## 11. 网关钩子：显式的禁止清单

@file internal/plugin/host.js 1947-2118

`gatewayBegin`：

- 每个 hook 一个超时（`gatewayTimeout`），整条链一个总预算（`gatewayBudget`），两者都用 `AbortSignal.any` 组合。
- 每个 hook 拿到的是 `structuredClone(body)` 和自己的 ctx，一个 hook 改了不影响别的。
- 返回值必须是对象，且序列化后仍是对象；**禁止**改 `tools` / `tool_choice` / `function_call` / `functions` / `toolConfig` / `model` / `stream`。改了就抛错、整次回滚，并且这次不回 `onResponse`。
- 没有任何 hook 改过 body 时返回 `{unchanged: true}`：请求字节根本不过线（既省序列化，也避免超长行）。
- `quiet`：没有 hook 实现 `onResponse` 时告诉 Go「不用保留回复」。

`gatewayFinish` 是有界通知：`lazyRequest` 让 `ctx.request` 只在 hook 真的读它时才克隆（很多 hook 只读回复，克隆一个几 MB 的请求体是浪费）。

`gatewaySignIn` 把「需要重新登录」的事件发给每个 hook 的 `onSignIn`，事件里只有 provider、账号标签、状态，**没有 token**。

## 12. 工具：zod → JSON Schema → MCP

@file internal/plugin/host.js 2196-2409

`jsonSchema(z)` 手写遍历 zod v3（`_def.typeName`）和 v4（`_zod.def.type`）的内部结构，转成 JSON Schema：string/number/int/boolean/null/enum/literal/array/object/optional/nullable/default/union/record。读不懂的返回 `{}`（任意值）。`objectSchema` 处理 shape，`optionalIn` 判断字段是否必填。

`runTool`：先用 `parsedArgs` 让 zod 解析（填默认值、拒绝错参，错误信息落到具体参数名），再在 `AbortSignal.timeout(ms)` 和调用方 signal 的组合下执行，最后 `toolParts` 把返回值转成 MCP content parts（`text` / `image` / `audio` / `resource` / `resource_link`），也支持 OpenCode 的 `attachments` 里的 data URL。

注意 `ToolTimeout` 在 Go 侧是 10 分钟（`internal/plugin/tools.go`），而文档里有一处写 55s——这是旧值，以代码为准。

## 13. 主循环：readline 与优雅退出

@file internal/plugin/host.js 4584-4620
@file internal/plugin/host.js 4750-4886

- `readline.createInterface({input: process.stdin, terminal: false})`，逐行读。
- `abort` / `credit`：直接处理，不增加 `pending`。
- `init`：调 `handlers.init`，`setReady`；所有后续请求先 `waitForReady`。
- `fetch`：读到消息就登记 `record`（`inflight`），这样早到的 abort 也能停掉它；`waitForReady` 之后开始 `doFetch`。
- 登录步骤（`authorize` / `callback` / `apiKey` / `importFiles`）：单独一组，有自己的 `signInInflight`。
- 其余 RPC：查 `handlers` 表，交给 handler，`signal` 传进去。
- `pending` 计数 + `rl.on("close")`：stdin 关闭且没有未完成的调用时才 `process.exit(0)`。注释强调「一个忽略 signal 的 handler 可能还在续期或保存登录，host 不能在它下面退出」。

## 14. 内存上界与自我回收

@file internal/plugin/host.js 404-419
@file internal/plugin/host.go 1553-1612

`watchHeavy(heavy)`：每隔 `heavy.everyMillis` 看一次 `process.memoryUsage().rss`，启动 `heavy.afterMillis` 后才开始看；超过 `heavy.mb` 先 `Bun.gc(true)` 强制回收一次，仍然超就 `send({event:"heavy", count})` 并停掉定时器。

Go 侧 `heavyBound()`：`min(heavyMB=512, max(容器内存限制的一半, 128))`。`recycle()` 把 `current` 置空、`retire()` 旧 host、`changed()` 通知。旧 host 继续把手上的调用答完（`retireWait = 10min`），新调用起新 host。

设计取舍：与其要求第三方插件不泄漏，不如给宿主设一个明确的内存上界，超了就换一个——但换的时候不能丢正在进行的请求。

## 15. Node.js / Bun 惯用法：这份代码里反复出现的

@file internal/plugin/host.js 29-40
@file internal/plugin/host.js 1958-1990
@file internal/plugin/host.js 2050-2060
@file internal/plugin/host.js 2170-2194

| 惯用法 | 在这份代码里干什么 | 为什么必须这样 |
| --- | --- | --- |
| `AsyncLocalStorage` | 把代理 / 账号 / 登录 signal 带到任意深的调用 | 不污染函数签名，也不会串到别的并发请求 |
| `AbortController` + `AbortSignal.any/timeout` | 超时、调用方取消、登录取消的组合 | 取消要真的停 I/O，而不只是丢结果 |
| `structuredClone` | 给每个 hook 独立副本 | 一个插件改了请求体不能影响下一个 |
| `Proxy` | `makeClient` 给未实现的 SDK 方法兜底 | 宿主只实现一部分 API 时插件仍可运行 |
| `for await (const chunk of res.body)` | 逐块读上游流 | 配 `gate.take` 实现背压 |
| `require.cache` | 判断本地插件目录里加载过哪些模块 | 文件变了要重启 host，但插件写自己的数据文件不该触发 |
| `readline.createInterface` | 主循环逐行读 stdin | 一行一个 JSON，天然分帧 |
| `Bun.gc(true)` / `Bun.spawn` / `Bun.inspect` | 强制回收 / 起子进程 / 打印对象 | Bun 对 Node 的补充，`console.log` 已被改到 stderr |
| `fs.openSync(lock, "wx")` | 跨进程文件锁 | `wx` 是原子的「不存在才创建」 |
| `fsyncSync` + `renameSync` | 原子写配置文件 | rename 前先落盘，崩溃不会留下全零文件 |

一个刻意的全局改写：`console.log/info/debug/warn` 和 `process.stdout.write` 全部改到 stderr。插件往 stdout 打一行日志就会破坏协议，所以干脆不让它写。

## 16. 怎么验证

@file internal/plugin/host_test.go 266-397
@file internal/plugin/host_test.go 515-735
@file internal/plugin/host_test.go 1368-1447
@file internal/plugin/chunk_frame_test.go 1-94
@file internal/plugin/gateway_test.go 181-254
@file internal/plugin/fetch_closed_test.go 71-145
@file docs/subsystems/provider-plugins.md 299-344

验收几乎全在 Go 侧，因为协议的另一端是可控的假子进程：

- `host_test.go`：写失败唤醒等待者、读行上限、head 信封、credit 边界、帧开销边界、准入上限、取消、关闭时保留已交付的答案。
- `chunk_frame_test.go`：快路径解析与 `encoding/json` 结果一致。
- `gateway_test.go`：钩子不能注册工具、不能改 model/stream；运行容量与释放；超时会取消 HTTP 并保留原 body。
- `fetch_closed_test.go`：连接被重置时，报错要说清是哪个插件的哪次请求。
- `docs/subsystems/provider-plugins.md` 的「Two plugins for one provider id」「A plugin that is slow or stuck」是这套机制的权威说明。

读这份代码最容易忽略的一点：**几乎所有复杂度都来自「对方不可信」**——插件会写 stdout、会卡住、会泄漏、会抢 provider、会改不该改的字段。host.js 的每一段防御都对应一个真实事故编号（注释里的 #xxxx）。
