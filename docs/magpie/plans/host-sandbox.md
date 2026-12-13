---
vsr: 1
kind: plan
id: magpie-host-sandbox
title: magpie 插件宿主：沙箱、生命周期与起作用的点位
repo: magpie
created: 2026-12-13
---

# magpie 插件宿主：沙箱、生命周期与起作用的点位

> 仓库 yetone/magpie（Go + JavaScript），锚定 HEAD 6a9b0c26。所有路径相对仓库根目录。
> 这份计划回答三个问题：
> 1. **magpie 到底有没有「沙箱」？**（结论：没有操作系统级沙箱，只有「影响半径约束」）
> 2. **一个插件宿主的完整生命周期是什么？**（谁拉起、谁准入、谁收尾、谁回收）
> 3. **约束究竟在哪些点位生效？**（协议上限、全局对象改写、preload、auth 文件、钩子白名单）
>
> 顺序设计：先破除「沙箱」这个词的误解 → 进程边界 → 启动与 init 契约 → 两侧的状态机与上限 →
> 读写队列与流控 → 事件循环纪律 → 逐个数「起作用的点位」 → 主循环与优雅退出 → 回收 →
> 唯一真正的沙箱（插件页面 iframe）→ 验证。

## 1. 先分清：这里没有 OS 沙箱，只有「影响半径约束」

@file internal/plugin/host.js 1-40
@file internal/plugin/host.go 55-106
@file docs/subsystems/plugin-tools.md 29-33
@file internal/plugin/page.go 20-32
@note host.js 顶部 27 行注释（第 1–27 行）是整套机制的规范：一行一个 JSON、三种消息形状、abort/credit 两个控制消息、若干主动事件。host.go 的 `message` struct 是这些形状的并集。官方文档写得很直白：插件工具「runs in the plugin host with the user's rights… Installing a plugin is trusting it」。`page.go` 里 `WindowSpec.Hooks` 的注释更明确：请求钩子跑在页面沙箱之外，「they can read local files whatever its Reads are」。实测也能证明：`host.js`、`host.go`、`opens.js`、`bun.go` 里 "sandbox" 出现 0 次，没有 landlock / seccomp / AppContainer / 受限令牌，没有 `--permission` / `--allow-*` 启动参数，Windows 的 job object 也只设了 `KILL_ON_JOB_CLOSE`，没有内存或进程数上限。
@learn 「沙箱」在宿主+插件系统里常被误用。magpie 实际做的是「影响半径约束」（blast-radius bounding）：进程隔离 + 协议上限 + 全局对象改写 + 定期重启，而不是权限沙箱。
@habit 读任何「插件沙箱」的说法，先去代码里搜 OS 级原语（landlock/seccomp/job limit/受限令牌）；搜不到，就把它当「资源与协议约束」来读，别按安全边界来读。

## 2. 边界：Go 是父进程，Bun 是子进程，子进程还带一棵进程树

@file internal/proc/tree.go 1-105
@file internal/proc/tree_windows.go 1-82
@file internal/proc/tree_other.go 1-77
@file internal/plugin/host.go 1095-1103
@note 宿主不是库、不是 goroutine，而是一个真正的子进程：stdin/stdout 两根管道接 Go 与 Bun，stderr 单独读走当日志。`proc.StartTree` 把它放进「自己的组」——Windows 是一个 job object（`KILL_ON_JOB_CLOSE`），Unix 是 `Setsid` 的会话；`Tree.Kill` 连同插件自己起的浏览器、守护进程一起结束。注释里记了真实事故：620 个 msedge.exe、一小时内 57GB 临时 profile，就是「只杀宿主、不杀它起的进程」造成的。
@learn 子进程隔离的第一层不是权限，而是「谁和谁一起死」。把子进程放进 job/session，退出才不留孤儿。
@habit 设计任何跑第三方代码的宿主，先把「它起的进程归谁管、宿主死了它们怎么办」写清楚。

## 3. 启动：Bun 从哪来、host.js 怎么落盘、怎么被拉起

@file internal/plugin/bun.go 33-53
@file internal/plugin/bun.go 278-357
@file internal/plugin/host.go 1106-1142
@file internal/plugin/host.go 1319-1502
@file internal/plugin/bun.go 442-462
@note Bun 不在项目依赖里：`BunVersion` 固定，`bunSums` 带每个平台的 SHA-256，首次需要才下载，校验不过就拒绝。host.js 通过 `go:embed` 编进二进制，`hostScript` 按内容哈希写到 `plugin-host/host-<hash>.js`，同名同内容就直接复用——升级天然生效，也避免读到半份文件。`startOn` 用 `bun run --preload opens.js host-<hash>.js` 拉起，`--preload` 保证 opens.js 在插件代码之前就跑。`bunCommand` 决定这个子进程拿哪套代理和 CA：`bun run` 用 magpie 的代理（插件的请求是插件自己发给厂商的），其它 bun 命令用下载用的代理。
@learn 「把脚本按内容哈希落盘再执行」既解决升级，也解决并发写：两个 magpie 实例写出同一份文件不会互相覆盖。
@habit 读启动路径，先问三个问题：二进制里带的是什么、运行时下载的是什么、为什么。

## 4. init：父进程把「规矩」一次性交给子进程

@file internal/plugin/host.go 1466-1502
@file internal/plugin/host.js 4584-4695
@file internal/plugin/host.js 4702-4735
@file internal/plugin/host.js 404-419
@note `init` 是唯一一个「不可取消」的调用（`c.cancellable = method != "init"`）：启动要么整体成功，要么整体失败，不能中途 abort 掉自己的加载。它一次交清所有规矩：`authPath`、`modelsDevPath`、`piPath`、`directory`、`config`、`prefer`、`options`、插件清单、`loadMillis`/`listMillis`（每个插件加载/列模型的超时）、`lineMax`（单行上限，32MiB）、`heavy`（内存上界与检查节奏）。子进程侧 `handlers.init` 把这些落到模块级变量，`loadPlugins` 之后 `watchHeavy` 才开始计时。`setReady`/`waitForReady` 让所有后续请求先等 init，且每个请求的等待可以被自己的 signal 打断。
@learn 把「运行参数」而不是「运行逻辑」通过一次 RPC 交过去，宿主就能在不重启父进程的情况下换掉整套规矩（重启子进程即可）。
@habit 读 RPC 协议，先找 init/hello 那一条：它通常定义了后面所有消息的合法范围。

## 5. Go 侧状态机：call 是一次调用的全部状态

@file internal/plugin/host.go 108-170
@file internal/plugin/host.go 469-531
@file internal/plugin/host.go 240-319
@note `call` 按职责分四组字段：答案（`done`/`closed`）、流（`stream`/`queue`/`queued`/`wake`/`headed`）、信用（`window`/`owed`）、生命周期（`state`/`terminal`/`over`/`stopped`/`stopCancel`）。`callState` 五个值、`callEvent` 六个事件，所有迁移都在 `h.mu` 下经 `transitionLocked` 走。`host` 持有 `cmd`、`in`、有界写队列 `out`、`calls map`、`slots`/`streams` 两个信号量、控制队列 `ctrl`。`push` 是子进程数据的唯一入口：head 只许一次、chunk 必须是 1..maxFrame 的合法 base64、超过窗口就判 `errProtocolOverrun` 并放弃这次调用。
@learn 把「一次请求」建模成带状态机的对象，比散落的布尔标志好推理；`push` 这种「唯一入口 + 入口处校验」是防御式协议实现的标配。
@habit 读并发代码先找「状态机 + 谁持有锁」，再读业务逻辑。

## 6. 准入与上限：谁能进来、同时最多几个

@file internal/plugin/host.go 181-223
@file internal/plugin/host.go 2171-2246
@note 五个数字定死一切：`streamWindow` 512KiB（一次 fetch 起步额度）、`streamBudget` 64MiB（所有活跃流共享）、`maxFrame` 64KiB、`frameOverhead` 2048、`rpcReserve` 64。于是 `streamLimit = 64MiB / 512KiB = 128`，`callLimit = 128 + 64 = 192`。`begin`/`beginStream`/`admit` 是准入：流式调用要同时拿「流额度」和「调用槽」，RPC 只拿调用槽，于是 RPC 预留永远不会被多一个流吃掉。`beginStream` 额度不够时最多等 `streamWait`（1 分钟）而不是立刻失败——注释记了 192 个并发流曾产生 298 次「本地拒绝」而从没到达厂商。
@learn 上限要成组设计：窗口、总预算、帧大小、帧开销、RPC 预留，五个数字互相约束，改一个要重算其余。
@habit 读资源受限系统，先把常量表抄下来，再验证「并发上限 = 预算 / 单元」这条恒等式。

## 7. 子进程 → 父进程：一条有序写队列

@file internal/plugin/host.js 42-153
@file internal/plugin/host.js 118-153
@file internal/plugin/host.go 1955-2037
@file internal/plugin/host.go 2043-2075
@note 这是整份 host.js 最容易写错的地方：`process.stdout.write` 返回 `false` **不表示没写进去**，只表示缓冲区满了——行已被接收，不能再写一次。所以所有输出进 `outq`，写完返回 false 就等 `drain` 再写下一条。`queueLine` 返回 `{promise, cancel}`，调用方放弃时可以把还没写出的行摘掉。`outFail` 一旦置位，所有排队行一起失败，绝不永远挂着。`lineFor` 是另一层保护：序列化后超过 `wireLineMax`（32MiB）时，只让那一次调用失败（返回一条 error 行），事件直接丢弃——因为 Go 侧 `readLine` 遇到超长行会认为「子进程永远不换行」，直接杀掉整个宿主。Go 侧 `writerLoop` 是唯一写 stdin 的 goroutine，写失败立刻 `fail` 整个宿主，让所有等待者都能返回。
@learn Node 的 stdout 是异步流：`write()` 的返回值只表示「缓冲是否已满」，与「数据是否被接收」是两件事。
@habit 写子进程输出前，先想清楚「父进程不读时会发生什么、行写失败时谁被唤醒」。

## 8. 父进程 → 子进程：读行上限与快路径

@file internal/plugin/host.go 1636-1718
@file internal/plugin/host.go 1720-1779
@note `read` 用 128KiB 的 `bufio.Reader`；`readLine` 超过 `maxWireLine` 直接报 `errLineTooLong`，子进程永不换行也不会让父进程无限分配。`chunkFrame` 是快路径：chunk 行形状固定、base64 不含需要转义的字符，于是用前缀/后缀切割代替 `encoding/json` 全量扫描（注释说 JSON 扫描 base64 每个字节多次，成本比解码本身还高）。`dispatch` 按 id 分派：`id == 0` 是事件（auth/log/toast/load/tag/usage/heavy/recovered/signIn/renewing），否则是某次调用的 head/chunk/答案。
@learn 热路径「跳过通用解析器」是常见优化，但必须由写入方保证形状固定，并在慢路径上仍然校验。
@habit 读协议实现时，把「快路径」和「校验」分开看：优化不能省掉边界检查。

## 9. credit 流控：慢读者反压上游

@file internal/plugin/host.js 195-248
@file internal/plugin/host.js 4467-4580
@file internal/plugin/host.go 2080-2096
@file internal/plugin/host.go 2114-2166
@note 一个 fetch 起步拿 512KiB 额度；每帧花掉「帧字节 + 2048」，读者读掉多少就 credit 回去多少。`makeGate(window)` 维护 `free`，`take(want)` 返回这次能发多少（不够就返回一个 promise，等 `add` 唤醒），`spend` 扣额度，`add` 是读者归还。`fetchAs` 里 `for await (const chunk of res.body)` 拿到上游的块，按 `Math.min(MAX_FRAME, 剩余)` 切帧、`gate.spend(n + FRAME_OVERHEAD)` 后 base64 发送——**关键点**是 `gate.take` 是 `await` 的，额度不够时整个读取循环停在这里，上游的流自然不再被拉取。Go 侧 `credit(n)` 把 `owed` 减回去，`ctrlLoop`/`pumpCtrl` 把归还量合并后写给子进程，且「abort 先于 credit」写、abort 写完前调用槽不释放。
@learn 信用制（credit）比「读多少给多少」更完整：窗口给出「可以领先读者多少」的明确上界，帧开销也计入，于是很多很小的帧也绕不过内存上限。
@habit 设计流式接口，先把「窗口、帧大小、帧开销」三个数字定下来，再写代码。

## 10. 事件循环纪律：任何等待都不能卡住别人

@file internal/plugin/host.js 404-419
@file internal/plugin/host.js 1357-1446
@file internal/plugin/auth_lock_async_test.go 19-85
@note `inTime(step, ms, what, ctl)` 给一步设上限：`Promise.race`，超时抛 `Late` 并 `ctl.abort()`，让底层 I/O 也停（注释记了 #4678：不 abort 的话，超时只是「结果不要了」，请求还在跑）。`sleep` 用 `setTimeout`，注释明确写着「host 里没有任何别的方式等待：`Atomics.wait` 在这里冻结了所有插件的请求、模型列表和签入」（#5112）。`lockAuth` 用 `openSync(lock, 'wx')` 抢文件锁，抢不到就 `await sleep` 轮询，锁超过 10 秒视为上一个 host 死了。`TestAuthLockWaitDoesNotFreezeTheHost` 直接用 Node 跑一遍 host.js 的相关片段，守「等锁期间别的请求还能跑」。
@learn 单线程运行时里，同步阻塞（哪怕只是等一把文件锁）等于让所有并发请求一起停摆。
@habit 看到 JS 里的轮询等待，先确认它没有用同步原语；再确认「超时之后底层 I/O 真的停了」。

## 11. 起作用的点位一：fetch / http2 / 子进程 / 全局对象

@file internal/plugin/host.js 961-976
@file internal/plugin/host.js 840-897
@file internal/plugin/host.js 899-959
@file internal/plugin/host.js 984-1008
@file internal/plugin/host.js 273-338
@note 这是「约束真正生效」的第一组位置，全在 host.js 里，靠改写全局对象实现：
  - `globalThis.fetch` 被替换：先查「已迁走的登录」清单（`movedIn`），命中直接拒绝；清单存在但读不出来就拒绝所有请求，而不是当成空（#9744）；再删掉 magpie 自己的 `x-magpie-*` 头（`unsaid`），避免泄露给厂商；再叠加登录流程的 signal（`whileSigningIn`）；最后按 `AsyncLocalStorage` 里的 `via` 决定代理。
  - `http2.connect` 也被包了一层：Cursor 插件用 `node:http2` 直连、不走 fetch，所以在 `createConnection` 里套一个 `tunnel()`，自己实现 HTTP CONNECT。
  - `Bun.spawn`/`spawnSync` 被 `guard` 包住：插件起的程序不能继承宿主的 stdin/stdout（真实事故：`devin auth login` 用 `stdio: "inherit"` 把宿主的下一条请求当成自己的输入），默认工作目录改到 `plugin-work/`（否则相对路径写文件会写进 magpie 配置目录），并注入代理环境变量。
@learn 对不可信的第三方代码，「它碰得到的全局对象」就是你的安全边界；能改的都要在加载插件之前改掉。
@habit 接第三方代码前，先列出「它能碰到的全局对象」，逐个问「它拿这个能干什么」。

## 12. 起作用的点位二：preload opens.js 与 stdout 纪律

@file internal/plugin/opens.js 116-196
@file internal/plugin/plugin_emptyopen_test.go 19-86
@file internal/plugin/host.js 252-272
@note `opens.js` 是 `--preload` 的第二个「点位」：它不只进宿主，也进宿主起的每一个「跑自己脚本」的 Bun 程序（`withPreload` 会把 `--preload` 补上）。它拒绝「什么也没打开」的命令——`cmd /c start "" ""`、没有目标的 explorer/open/xdg-open——因为这类命令会打开程序自己的目录；对插件起的程序，那就是 `plugin-work`，于是每启动一次宿主，资源管理器就在 `%USERPROFILE%\.config\magpie\plugin-work` 弹一次。`TestEmptyOpenIsRefusedOnEveryRoute` 覆盖 Bun.spawn、spawnSync、child_process 的 exec/execFile 各条路径，并验证真实目标照常打开。另一半是 stdout 纪律：`console.log/info/debug/warn` 和 `process.stdout.write` 全部改到 stderr——插件往 stdout 打一行日志就破坏了协议，所以干脆不让它写。
@learn 「让危险的调用变成无操作」比「报错」更适合 preload：调用方看到的是「成功但什么也没发生」，不会因此重试或崩溃。
@habit 设计 preload，先问「它要在哪些进程里生效」；只在宿主里生效的 preload，挡不住插件自己起的程序。

## 13. auth.json：读不到 ≠ 没有，写前备份、跨进程锁

@file internal/plugin/host.js 1100-1253
@file internal/plugin/host.js 1260-1352
@file internal/plugin/store.go 155-185
@note 读：`readAuthState` 文件不存在 → 空且 known；解析失败 → 先试 `.bak`，再不行 `known: false`；全零文件（崩溃留下的，#1505）也走这条路。`readAuth` 按 `mtime + size + ino` 缓存，文件太新（2 秒内）时连字节一起比（Linux 时间戳精度不够）。读失败时**沿用上一次好结果**，绝不返回空。写：`writeDurable` 先写临时文件、`fsync`、再 `rename`，rename 遇到 Windows 的 EPERM/EACCES/EBUSY 重试 50 次；`keepAuth` 写前先把当前文件变成 `.bak`，读不出来就先 `keepBad` 另存，**绝不写空覆盖**；`changeAuth` 进程内用 `authQueue` 串行，跨进程用 `plugin-auth.json.lock`，改的时候重新读一遍文件，只改自己那几个账号。Go 侧 `lockAuth` 用同一把锁、同样的 10 秒过期。
@learn 「读不到 ≠ 空」是持久化数据最容易犯的错；崩溃可能留下全零文件，网络盘可能读到半份。
@habit 写任何配置文件，都问「写到一半断电会怎样、两个进程同时写会怎样」。

## 14. 账号作用域与宽容客户端

@file internal/plugin/host.js 1451-1500
@file internal/plugin/host.js 1556-1610
@file internal/plugin/host.js 1626-1717
@note 一个 provider 可以有多个账号：第一个存在 provider id 下，其余存 `id#<slot>`（`freshKey`）。`scope` 是 `AsyncLocalStorage`，存 `{provider, key, had}`；`keyFor` 让插件用 provider id 写的 `auth.set` 落到当前账号上；`inScope` 负责进入作用域，`had` 处理「hook 运行期间账号被登出」——这种情况下 hook 保存的 token 不会把它重新登回来。`settle` 在保存后判断「这是不是同一个账号」，同一账号的重复登录会合并。`makeClient` 给插件一个 OpenCode 形状的 client，外面套 `Proxy`：插件问任何没实现的方法，都返回 `{data: undefined}`——宿主只实现一部分 API，插件也不会因为「方法不存在」直接崩。`authCopy` 永远返回 `structuredClone`，插件改它手里的副本改不到宿主的状态。
@learn 用 Proxy 做「宽容的 SDK 桩」，能让插件在宿主只实现一部分 API 时仍然可运行；代价是「拼错方法名」也不会报错。
@habit 读多账号逻辑，先找「账号的键是什么、谁决定当前账号」；读 SDK 适配层，先找「哪些方法是真实现的」。

## 15. 加载与钩子：并行加载、串行配置、显式禁止清单

@file internal/plugin/host.js 1736-1761
@file internal/plugin/host.js 1783-1894
@file internal/plugin/host.js 1947-2095
@file internal/plugin/host.js 2196-2383
@note `entries` 按 OpenCode 的规则找入口（`exports["./server"]` → `main` → `exports["."]` → `index.*`）；只有网关钩子的包（GatewayOnly）不需要 OpenCode 入口。`loadPlugins` 用 `Promise.all` 并行加载，每个插件包一层 `inTime(..., loadWait, ...)`，一个卡住不拖累其他；加载完统一跑 `config` hook，**串行**，因为后一个可能基于前一个改过的配置。`gatewayBegin` 跑每个插件的 `onRequest`：每个 hook 有自己的超时，整条链有总预算；返回值必须是合法 JSON 对象，并且**禁止**改 `tools` / `tool_choice` / `function_call` / `functions` / `toolConfig` / `model` / `stream`——改了就整次回滚。没有 hook 改过 body 时返回 `unchanged`，请求字节根本不过线。工具侧：`jsonSchema` 手写遍历 zod v3/v4 的内部结构转 JSON Schema，`runTool` 先 `safeParse`（填默认值、拒绝错参）再在超时/取消下 `execute`，最后转成 MCP content parts。
@learn 给第三方钩子的「禁止清单」要写成代码里的显式校验，而不是文档里的约定。
@habit 设计钩子接口，先列「它可以改哪些字段」，其余一律拒绝；设计工具适配层，先确认「参数从哪种 schema 来、失败怎么报」。

## 16. 生命周期收尾：主循环、优雅退出、回收与重启

@file internal/plugin/host.js 4736-4748
@file internal/plugin/host.js 4750-4882
@file internal/plugin/host.go 1553-1591
@file internal/plugin/host.go 1593-1610
@file internal/plugin/host.go 943-1019
@file internal/plugin/host.go 1146-1264
@note 子进程侧：`readline` 逐行读 stdin；`abort` 和 `credit` 不进 `pending` 计数，直接处理；`init` 触发 `loadPlugins` 并 `setReady`；`fetch` 读到消息就登记 `record`（早到的 abort 也能停掉它），等 ready 后开始；登录步骤单独一组；其余 RPC 走 `handlers` 表并拿自己的 signal。`pending` 计数到 0 且 stdin 已关闭才 `exit(0)`——正在续期或保存登录的 handler 不会被提前杀掉。父进程侧：`getLocked` 决定复用还是换新（代理变了、插件变了都会换），`start`/`startOn` 负责拉起，`retire` 让旧宿主把手上的活干完（最多 10 分钟），`stopIfIdle` 在「没有调用」时停，`stop` 先关 stdin 等 2 秒、再给正在续期的登录最多 15 秒，最后 `kill` 整棵进程树，`reap` 在子进程一结束就 `fail` 整个宿主。`recycle` 由 `heavy` 事件触发：内存超上界（`min(512MiB, 容器上限的一半, 不低于 128MiB)`）先 `Bun.gc(true)`，仍超就换新宿主，旧宿主把手上的调用答完再退。
@learn 关停要「等手上的活干完」：`pending` 计数 + stdin close 是最小可用的优雅退出；「先切流量、再等旧实例排空」是重启不丢请求的通用做法。
@habit 读常驻进程，先找它的退出条件；读可替换的宿主，先找「谁决定换、换了之后旧的在干什么」。

## 17. 唯一真正的沙箱：插件页面 iframe，以及怎么验证

@file internal/gui/pluginpage.go 247-273
@file internal/gui/pluginpage.go 468-485
@file internal/gui/assets/pluginpages.js 88-114
@file internal/plugin/host_test.go 266-393
@file internal/plugin/host_heavy_test.go 30-117
@file internal/plugin/plugin_stuck_test.go 38-103
@note 全项目里唯一名副其实的「沙箱」是**插件页面**：`<iframe sandbox="allow-scripts">`，CSP 为 `default-src 'none'`、`connect-src 'none'`、`frame-src 'none'`、`worker-src 'none'`、`object-src 'none'`，文件只从 `/_magpie/plugin/<token>/` 提供（token 是 spec + 本次运行密钥的 HMAC），`apiFramed` 再挡住所有来自 `Origin: null` / frame 的 `/api` 请求。但它的边界只覆盖「页面」：同一个包的请求钩子和本地服务跑在这个沙箱之外（`WindowSpec.Hooks`）。验证集中在 Go 侧，因为协议另一端是可控的假子进程：`host_test.go` 覆盖写失败唤醒、读行上限、head 信封、credit 边界、帧开销边界、准入上限、取消、关闭时保留已交付答案；`host_heavy_test.go` 覆盖「超过内存上界就换宿主」；`plugin_stuck_test.go` 覆盖「一个插件卡住不拖累其他」。
@learn 并发/流式/进程代码的测试要盯「上限」和「取消」，而不是只看正常返回；真正的权限隔离（iframe + CSP）和「影响半径约束」（进程 + 协议）要分开验证。
@habit 读完一个协议实现，去测试里找它最怕的那几个数字（窗口、帧大小、行上限、内存上界）；读「沙箱」实现，先确认它到底限制了谁的什么。
