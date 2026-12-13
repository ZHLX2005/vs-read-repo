---
vsr: 1
kind: reading
id: magpie-host-sandbox-analysis
title: magpie 插件宿主：沙箱、生命周期与起作用的点位（源码解析）
created: 2026-12-13
---

# magpie 插件宿主：沙箱、生命周期与起作用的点位（源码解析）

> 对象：yetone/magpie（Go + JavaScript），HEAD 6a9b0c26。路径相对仓库根目录。
> 这份是 `plans/host-sandbox.md` 的配套解析，回答三个问题：
> **有没有沙箱**、**生命周期怎么走**、**约束在哪几个点位真正生效**。
> 行号锚定 HEAD，符号名比行号可靠。

## 1. 一句话结论：没有 OS 沙箱，只有「影响半径约束」

@file internal/plugin/host.js 1-40
@file internal/plugin/host.go 55-106
@file docs/subsystems/plugin-tools.md 29-33
@file internal/plugin/page.go 20-32

先破除误解，这是整份文档最重要的一句：

**magpie 没有对插件代码做操作系统级沙箱。** 插件作为 npm 包被 Bun 以**当前用户身份**跑在一个普通子进程里，能读文件、能连网、能起进程，权限和你自己的 shell 一样。官方文档写得很清楚：

> A plugin's tool runs in the plugin host with the user's rights, as its provider code does. **Installing a plugin is trusting it.** — `docs/subsystems/plugin-tools.md:32`

代码层面也能实证：

| 检查项 | 结果 |
| --- | --- |
| `host.js` / `host.go` / `opens.js` / `bun.go` 里 "sandbox" 出现次数 | **0**（`grep -ci` 四个文件全是 0） |
| landlock / seccomp / AppContainer / `CreateRestrictedToken` / 低完整性 | 无 |
| Bun 的 `--permission` / `--allow-*` / `--deny` 启动参数 | 无 |
| Windows job object 的限制标志 | 只有 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`，没有内存/进程数上限 |
| `host.js` / `host.go` 里的 `worker_threads` / `node:vm` / 隔离运行时 | 无 |

> 说明：`internal/plugin/` 下 "sandbox" 有 300 多次命中，但几乎全是**测试辅助函数** `sandbox(t)`（把 HOME/USERPROFILE/XDG_* 指向临时目录，`internal/plugin/plugin_test.go:27-37`）与测试名，不是运行时沙箱。

所以真正存在的不是「权限沙箱」，而是四层**影响半径约束**（blast-radius bounding）：

1. **进程边界**：独立子进程 + 独立进程树（job/session），宿主死则全树死。
2. **进程内改写**：在插件代码加载前替换 `fetch`、`http2.connect`、`Bun.spawn`、`console`、`process.stdout.write`。
3. **协议与资源上限**：帧大小、行上限、credit 窗口、并发上限、超时、内存上界。
4. **定期替换与优雅退休**：内存超界换宿主，插件变更换宿主，旧宿主把手上的活干完再退。

唯一名副其实的沙箱是**插件页面**（iframe + CSP），而且它只覆盖页面，不覆盖同一包的请求钩子和本地服务（见第 14 节）。

## 2. 进程边界与进程树

@file internal/proc/tree.go 1-105
@file internal/proc/tree_windows.go 1-82
@file internal/proc/tree_other.go 1-77
@file internal/plugin/host.go 1095-1103

宿主是一个真正的子进程：Go 侧用 `cmd.StdinPipe()` 写、`proc.NewOutput(cmd)` 读 stdout/stderr，stderr 单独 `drainStderr` 当日志（`host.go:1614-1627`，单行超过 4MiB 就停止记录并继续丢弃，保证子进程不会阻塞在没人读的管道上）。

`proc.StartTree(cmd)` 把它放进「自己的组」：

- **Windows**：`CreateJobObject` + `AssignProcessToJobObject`，只设 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`。关掉 job 句柄，整棵进程树一起结束；注释也说了「job 一旦开始结束就不再接受新进程，所以不会漏」。
- **Unix**：`SysProcAttr{Setsid: true}`，`kill(-pgid, SIGKILL)`，并循环重发直到组里一个不剩（注释记了 macOS 上 fork 瞬间漏掉子进程、被 init 收养后自我复制的事故 #1278）。

`host.kill()` 优先走 `h.tree.Kill()`，只有测试里的假宿主才退回 `cmd.Process.Kill()`。注释里的真实事故：620 个 msedge.exe、一小时内 57GB 临时 profile（#5402）——「只杀宿主、不杀它起的进程」的代价。

> 注意：job object 是**生命周期**约束，不是**资源**约束。没有 `JOB_OBJECT_LIMIT_PROCESS_MEMORY`，也没有 `ACTIVE_PROCESS` 上限。插件起一万个进程，job 不会拦，只会一起杀掉。

## 3. 启动路径

@file internal/plugin/bun.go 33-53
@file internal/plugin/bun.go 278-357
@file internal/plugin/host.go 1106-1142
@file internal/plugin/host.go 1319-1502
@file internal/plugin/bun.go 442-462

三样东西各来自不同地方：

1. **Bun 运行时**：不在依赖里。`BunVersion = "1.4.2"`，`bunSums` 是各平台 zip 的 SHA-256；首次需要才 `downloadBun`，下载后先算 SHA-256 与期望值比，不符直接拒绝；zip 落到磁盘再解，避免「整包读进内存」（注释记了 512MiB 容器里 RSS 涨 ~65MB 的事故）。`MAGPIE_BUN` 可以让用户指定自己的 Bun。
2. **host.js 脚本**：`//go:embed host.js` 编进二进制。`hostScript("host", hostJS)` 按内容哈希写 `plugin-host/host-<12位hex>.js`；已存在且字节相同就直接复用，写失败（Windows 上另一个实例已打开同名文件）再读一次比对。**按内容哈希命名**让升级天然生效，也避免读到半份文件。
3. **启动命令**：`bunCommand(ctx, bun, settings.Dir(), "run", "--preload", opens, js)`。工作目录是 magpie 的配置目录；`--preload opens.js` 保证 opens.js 在插件代码之前跑。`bunCommand` 决定环境：`bun run` 用 magpie 的代理（`netproxy.Env`），其它 bun 命令（`add`/`update`/`remove`）用下载代理（`dlEnv`），再叠加 `BUN_INSTALL_CACHE_DIR`、系统 CA、npm registry。

`startOn` 之后依次：`MkdirAll(settings.Dir())` → `catalog.Seed()` → 后台 `syncCatalog`（30 秒超时，不阻塞启动）→ `seenStampParts()`（记录「宿主是从哪些文件加载的」，供后续判断是否需要重启）→ `bunCommand` → `StdinPipe` → `proc.NewOutput` → `live.Lock()`（`EndHosts` 之后不再启动）→ `output.StartTree` → 构造 `host` 结构 → 三个 goroutine（`read` / `reap` / `writerLoop` / `ctrlLoop`）→ `h.call(ictx, "init", ...)`。

## 4. init 契约：一次交清所有规矩

@file internal/plugin/host.go 1466-1502
@file internal/plugin/host.js 4584-4695
@file internal/plugin/host.js 4702-4735
@file internal/plugin/host.js 404-419

`init` 是唯一不可取消的调用：`host.call` 里 `c.cancellable = method != "init"`，注释解释「启动要么整体成功，要么整体失败，abort 只会打断它自己的加载」。它带的参数就是整套运行规矩：

| 参数 | 作用 |
| --- | --- |
| `authPath` / `modelsDevPath` / `piPath` | 账号文件、models.dev 目录、pi 扩展脚本 |
| `directory` | 插件眼里的「工作目录」（`settings.Dir()`） |
| `config` / `prefer` / `options` | 用户配置、同 id 仲裁、插件选项 |
| `plugins` | 要加载的插件清单（spec、target、options、gateway、是否 path） |
| `loadMillis` / `listMillis` | 单插件加载超时、单 provider 列模型超时（默认 20s） |
| `lineMax` | 单行上限（Go 的 `maxWireLine`，32MiB），子进程据此判断「这条答案会不会超长」 |
| `heavy` | 内存上界 `mb`、`afterMillis`、`everyMillis` |

子进程侧 `handlers.init` 把这些落到模块级变量，`await loadPlugins(...)` 之后才 `watchHeavy(p.heavy)`。`setReady` 把 init 的 promise 存起来，`waitForReady(record)` 让每个后续请求等它，**且每个请求的等待可被自己的 signal 打断**（`readyCleanup`）。

关键设计：**规矩通过 RPC 传，不通过命令行/环境变量传**。于是「改规矩」= 换一个子进程，父进程不用重启。

## 5. Go 侧状态机：call / host / ctrl

@file internal/plugin/host.go 108-170
@file internal/plugin/host.go 469-531
@file internal/plugin/host.go 240-319
@file internal/plugin/host.go 627-632

`call` 的四组字段：

- **答案**：`done chan message`、`closed atomic.Bool`。
- **流**：`stream`、`queue []message`、`queued`（解码后字节数）、`wake`、`headed`（head 只许一次）。
- **信用**：`window`（这次调用的额度）、`owed`（子进程已花、读者还没还的部分）。
- **生命周期**：`state callState`、`terminal *message`、`over error`、`stopped bool`、`stopCancel func() bool`。

`callState` 五个值：`callSending`（请求还没写完）、`callActive`（进行中）、`callDraining`（已结束、队列里还有没被读走的数据）、`callAborting`（abort 已排队但还没写出去）、`callReleased`。`callEvent` 六个：`callAccepted`、`callAnswered`、`callCancelled`、`callConsumed`、`callAbortWritten`、`callHostFailed`。所有迁移都在 `h.mu` 下经 `transitionLocked` 走。

`host` 持有：`cmd`、`in io.WriteCloser`、`out chan writeReq`（有界写队列，容量 `callLimit()`）、`calls map[int64]*call`、`slots chan struct{}`（容量 `callLimit()`）、`streams chan struct{}`（容量 `streamLimit()`）、`ctrl map[int64]*ctrl`、`ctrlWake`、`dead chan struct{}`、`stopping bool`、`failOnce sync.Once`、`proxy`/`addr`（用于判断「代理/网关地址变了就换宿主」）、`started time.Time`（用于 stale 退避）、`output`/`waited`/`tree`（进程与进程树）。

`push(m)` 是子进程数据的唯一入口，在这里做全部入口校验：head 只许一次、headers 不超过 `maxHeadEntries` 与 `maxHeadBytes`；chunk 必须是合法 base64 且 1..maxFrame 字节；`window > 0 && owed+cost > window` 直接判 `errProtocolOverrun` 并放弃这次调用。任何一条不满足都走 `rejectFrameLocked`，**不会把非法数据排进队列**。

## 6. 上限表（读这份代码先抄下来的数字）

@file internal/plugin/host.go 181-223

| 名字 | 值 | 含义 |
| --- | --- | --- |
| `streamWindow` | 512KiB | 一次 fetch 起步拿到的信用额度 |
| `streamBudget` | 64MiB | 所有活跃流式调用共享的总预算 |
| `maxFrame` | 64KiB | 单帧最大解码字节 |
| `frameOverhead` | 2048 | 每帧除字节外还要花掉的额度（消息结构 + 解码切片） |
| `rpcReserve` | 64 | 预留给非流式 RPC 的调用槽 |
| `maxWireLine` | 32MiB | 子进程单行上限（超了父进程直接杀宿主） |
| `maxHeadBytes` / `maxHeadEntries` | 64KiB / 256 | head 信封上限（两侧同一套计数） |
| `streamWait` | 1min | 流额度不够时最多等多久 |
| `callLimit()` | 192 | `streamLimit()`(128) + `rpcReserve`(64) |
| `streamLimit()` | 128 | `streamBudget / streamWindow` |

`callLimit` 的注释解释了为什么要有 RPC 预留：如果只有总预算，128 个流式调用会把槽占满，普通 RPC（列模型、签入）就永远排不上。`begin`/`beginStream`/`admit` 是准入：流式调用要同时拿「流额度」和「调用槽」，RPC 只拿调用槽。

`streamWait` 的来历：注释记了 192 个并发流曾产生 298 次本地拒绝（`errTooManyCalls`），网关把它当 502 重试，请求从没到达厂商（#3890）。于是改成「等额度，最多 1 分钟」，而不是立刻失败。

## 7. 两条方向相反的队列

@file internal/plugin/host.js 42-153
@file internal/plugin/host.js 118-153
@file internal/plugin/host.go 1955-2037
@file internal/plugin/host.go 2010-2037
@file internal/plugin/host.go 2043-2075

**子进程 → 父进程**（`host.js:42-153`）：

- `rpcWrite = process.stdout.write.bind(process.stdout)` 先存下来（因为后面会被改写）。
- `outq` 是唯一的输出队列，`pump()` 逐条写；`write()` 返回 `false` 只表示缓冲满，行已被接收——**等 `drain` 再写下一条，绝不重复写**。
- `queueLine` 返回 `{promise, cancel}`；调用方放弃时 `cancel` 把还没写出的行从队列摘掉。
- `outFail` 一旦置位，所有排队行一起失败。
- `lineFor` 在序列化后按 `wireLineMax` 判断：超长时**只让那一次调用失败**（返回一条 error 行代替），事件直接丢弃——因为父进程 `readLine` 遇到超长行会认为「子进程永远不换行」，直接杀掉整个宿主（#5699）。

**父进程 → 子进程**（`host.go:1955-2037`、`2010-2037`、`2043-2075`）：

- `enqueue*` 把消息交给唯一的 `writerLoop` goroutine；队列有界（`callLimit()`），所以子进程卡住时是「父进程施加背压」，不是无限积压。
- 写失败立刻 `fail` 整个宿主，让所有等待者返回（`failOnce` 保证只失败一次）。
- `fail` 会把 `h.calls` 里所有未完成的调用迁移到 `callHostFailed`，关闭 `dead`，取消 `h.ctx`，清空控制队列，并把 `out` 里还没写的 `done` 都填上错误。

## 8. credit：慢读者如何反压上游

@file internal/plugin/host.js 195-248
@file internal/plugin/host.js 4467-4580
@file internal/plugin/host.go 2080-2096
@file internal/plugin/host.go 2114-2166

JS 侧 `makeGate(window)`：

- `free` 是剩余额度；`fit(want) = min(want, free - FRAME_OVERHEAD)`。
- `take(want)`：额度够就返回可发字节数；不够就返回一个 promise，等 `add` 唤醒。
- `spend(cost)` 扣额度；`add(n)` 是读者归还；`stop()` 让所有等待者拿到 -1。

`fetchAs` 的读循环：

```js
for await (const chunk of res.body) {
  const n = await gate.take(Math.min(MAX_FRAME, bytes.length - off))
  if (n <= 0) break
  gate.spend(n + FRAME_OVERHEAD)
  await sendForFetch(record, chunkLine(id, data))
}
```

**关键点**：`await gate.take(...)` 在额度不够时让整个读取循环停在这里，上游的 `res.body` 自然不再被拉取——这就是「慢读者反压上游」。`gate.spend(n + FRAME_OVERHEAD)` 让「很多很小的帧」也绕不过内存上限。

Go 侧：`credit(n)` 把 `owed` 减回去，交给 `ctrlLoop`/`pumpCtrl` 合并后写给子进程；`pumpCtrl` 的注释说明「abort 先于 credit 写」，且「abort 写完前调用槽不释放」，所以子进程不读 stdin 也不能把积压撑过 `callLimit`。

为什么不用「读多少给多少」：那只能控制读者已经读掉的部分，读者一停生产者也停，但没有「可以领先读者多少」的明确上界，帧开销也不计入。测试 `TestHostStreamCreditBoundsTheQueue`、`TestHostStreamFrameOverheadBoundsTheQueue` 守的就是这两点。

## 9. 事件循环纪律

@file internal/plugin/host.js 404-419
@file internal/plugin/host.js 1357-1446
@file internal/plugin/auth_lock_async_test.go 19-85

三条纪律，每条都对应一个真实事故编号：

1. **`inTime(step, ms, what, ctl)`**：`Promise.race` + `setTimeout`，超时抛 `Late` 并 `ctl.abort()`。注释 #4678：不 abort 的话，超时只是「结果不要了」，请求还在跑。
2. **`sleep` 用 `setTimeout`，绝不用 `Atomics.wait`**。注释 #5112：`Atomics.wait` 在这里冻结了所有插件的请求、模型列表和签入。`lockAuth` 等文件锁时用 `await sleep` 轮询（5ms 起，逐步加到 50ms），锁超过 `AUTH_LOCK_STALE = 10s` 视为上一个宿主死掉留下的。
3. **`watchHeavy` 的 `setInterval` 带 `unref()`**：不让定时器拖住宿主退出。

`TestAuthLockWaitDoesNotFreezeTheHost` 的验证方式很特别：用 Node 读 `hostJS` 源码，切出 `parseAuth` 到 `// ---- accounts` 之间的片段，在 `vm` 里跑，人为持锁，然后断言「等锁期间另一个请求还能跑」。这是少数不依赖真实 Bun 也能验证 JS 侧行为的测试。

## 10. 起作用的点位（一）：进程内的全局改写

@file internal/plugin/host.js 961-976
@file internal/plugin/host.js 840-897
@file internal/plugin/host.js 899-959
@file internal/plugin/host.js 984-1008
@file internal/plugin/host.js 273-338

这些都在插件代码加载**之前**完成，是「约束真正生效」的第一组位置：

**`globalThis.fetch`**（`961-976`）按顺序做四件事：

1. `movedIn(input, init)`：检查这次请求是否携带「已迁走到另一台电脑」的登录 token（`plugin-auth.moved.json` 里的 head/len/sha256）。命中直接 reject。清单存在但读不出来时**拒绝所有请求**，而不是当成空——否则那些 token 会从这台机器漏出去（#9744）。
2. `unsaid(input, init)`：删掉 magpie 自己的 `x-magpie-*` 头（工作目录、session、caller agent 等）。这些是给插件读的，不能发给厂商。
3. `whileSigningIn(input, init)`：如果当前在跑某个登录流程，把它的 signal 叠加进来，登录被放弃时这次 fetch 也停（#5016）。
4. 按 `via`（`AsyncLocalStorage`）决定代理：`""` 用全局代理，`"direct"` 直连，URL 用它。

**`http2.connect`**（`984-1015`）：Cursor 插件用 `node:http2` 直连、不走 `fetch`，所以在 `createConnection` 里套 `tunnel()`，自己实现 HTTP CONNECT（#1035）。

**`Bun.spawn`/`spawnSync`**（`273-338`）：`guard(o)` 做三件事——没有 cwd 就设成 `plugin-work/`（并同步 `PWD`）；`stdio` 里继承宿主 fd 的位置改成 `"ignore"`/`"stderr"`；环境变量经 `proxied()` 注入代理。真实事故：`devin auth login` 用 `stdio: "inherit"` 把宿主的下一条请求当成自己的输入。

**stdout 纪律**（`252-272`）：`console.log/info/debug/warn` 和 `process.stdout.write` 全部改到 stderr。插件往 stdout 打一行日志就破坏协议，所以干脆不让它写。

> 注意边界：这些改写是「同一进程内的约定」，不是内核强制。插件只要在加载时重新赋值 `globalThis.fetch`、或者直接用 `node:net` 建 socket，就能绕过。magpie 的防线是「插件加载前改写 + 默认路径正确」，而不是「无法绕过」。

## 11. 起作用的点位（二）：preload opens.js

@file internal/plugin/opens.js 116-196
@file internal/plugin/plugin_emptyopen_test.go 19-86
@file internal/plugin/host.go 38-52

`opens.js` 是 `--preload` 的第二个点位，比 fetch 改写覆盖得更广：

- **进宿主**：`bun run --preload opens.js host-<hash>.js`。
- **也进宿主起的每个 Bun 脚本**：`withPreload(argv)` 在 `Bun.spawn` 被调用时判断——如果 argv 是 `bun -e ...` / `bun file.js` / `bun run file.js`，就补上 `--preload opens.js`；已经是 Bun 的其它命令（`add`/`install`/`test`/package.json script）不动。

它挡的是「什么也没打开」的命令：`cmd /c start "" ""`（或只有标题的 start）、没有路径的 explorer、`open ""`、`xdg-open ""`。这类命令会打开程序自己的目录；对插件起的程序，那就是 `plugin-work`。真实事故：某页面插件用 `magpie-bun -e <scan>` 启动扫描，扫描调用每个已安装插件的工厂，其中一个执行了 `start "" ""`，于是每启动一次宿主，资源管理器就在 `%USERPROFILE%\.config\magpie\plugin-work` 弹一次。

`TestEmptyOpenIsRefusedOnEveryRoute` 覆盖 `Bun.spawn`、`Bun.spawn({cmd})`、`Bun.spawnSync`、`spawn`、`spawnSync`、`execFile`、`execFileSync`、`exec`、`execSync` 九条路径，每条都验证「空目标被拒一次、真实目标照常打开」，并额外验证「插件起的 Bun 脚本也带上了 opens.js」（`child` 字段）。

设计取舍：「让危险的调用变成无操作」比「报错」更适合 preload——调用方看到的是「成功但什么也没发生」，不会因此重试或崩溃；stderr 会说明是哪一个被拒。

## 12. 起作用的点位（三）：auth.json 的三条纪律

@file internal/plugin/host.js 1100-1253
@file internal/plugin/host.js 1260-1352
@file internal/plugin/store.go 155-185

**读不到 ≠ 没有**：

- `readAuthState`：文件不存在 → `{all: {}, known: true}`；解析失败 → 先试 `.bak`，再不行 `known: false`；全零文件（崩溃留下的，#1505）也走这条路。
- `readAuth`：按 `mtime + size + ino` 缓存；文件太新（2 秒内）时连字节一起比，因为 Linux 时间戳精度可能不足以区分两次写。
- 读失败时**沿用上一次好结果**，绝不返回空。
- `noteAuth`：对比这次读到的和上次的，有变化就 `forgetAccount`（丢掉这个账号缓存的 loader/info），并通知 magpie「账号增删了」。这样另一个 magpie 进程改了文件，这个宿主也能跟上。

**写前备份**：

- `writeDurable`：临时文件 → 逐段 `writeSync` → `fsyncSync` → `renameSync`。rename 遇到 Windows 的 `EPERM/EACCES/EBUSY` 重试 50 次，每次 10ms。
- `keepAuth`：写之前先把当前文件变成 `.bak`；如果当前文件读不出来，先 `keepBad` 复制成 `.bad-<时间>`，**绝不写空覆盖它**。

**锁 + 重读**：

- 进程内 `authQueue` 串行（`changeAuth` 用 `authQueue.then(...)` 排队）。
- 跨进程 `plugin-auth.json.lock`（`openSync(lock, 'wx')`，`wx` 是原子的「不存在才创建」，10 秒过期）。
- 改的时候重新读一遍文件，只改自己那几个账号，避免把另一个进程刚写的新 token 覆盖掉。

Go 侧 `lockAuth`（`store.go:168-186`）用同一把锁、同样的 10 秒过期，`magpie` 在没有宿主运行时写这个文件也走同一条纪律。

## 13. 起作用的点位（四）：钩子白名单与工具适配

@file internal/plugin/host.js 1947-2095
@file internal/plugin/host.js 2196-2383
@file internal/plugin/gateway.go 187-222
@file internal/plugin/tools.go 55-110

**网关钩子**（`gatewayBegin` / `gatewayFinish` / `gatewaySignIn`）：

- 每个 hook 一个超时（`gatewayTimeoutMs`，整数，夹在 100–30000ms，默认 1000），整条链一个总预算（2–10s，取「各 hook 超时之和」与「最长单个 hook 超时」的较大者，上限 30s），两者都用 `AbortSignal.any` 组合。Go 侧 `gatewayTimeout`/`gatewayBudget` 镜像同一套算法（注释互相点名「Keep ... the same」）。
- 每个 hook 拿到的是 `structuredClone(body)` 和自己的 ctx，一个 hook 改了不影响别的。
- 返回值必须是对象，且序列化后仍是对象；**禁止**改 `tools` / `tool_choice` / `function_call` / `functions` / `toolConfig` / `model` / `stream`。改了就抛错、整次回滚，并且这次不回 `onResponse`。
- 没有任何 hook 改过 body 时返回 `{unchanged: true}`：请求字节根本不过线（既省序列化，也避免超长行）。
- `quiet`：没有 hook 实现 `onResponse` 时告诉 Go「不用保留回复」。
- `gatewaySignIn` 只发 provider、账号标签、状态，**没有 token**。

**工具**：

- `jsonSchema(z)` 手写遍历 zod v3（`_def.typeName`）和 v4（`_zod.def.type`）的内部结构，转成 JSON Schema；读不懂的返回 `{}`（任意值）。
- `runTool`：先用 `parsedArgs` 让 zod 解析（填默认值、拒绝错参，错误信息落到具体参数名），再在 `AbortSignal.timeout(ms)` 和调用方 signal 的组合下执行，最后 `toolParts` 把返回值转成 MCP content parts。
- `ToolTimeout` 在 Go 侧是 **10 分钟**（`tools.go:61`）。⚠️ 一处文档口径不一致：`docs/subsystems/plugin-tools.md:25` 举的报错例子仍写「took longer than 55s」，与代码不符——**以代码为准**，这里记作待确认口径，不当作事实。

## 14. 唯一真正的沙箱：插件页面 iframe

@file internal/gui/pluginpage.go 247-273
@file internal/gui/pluginpage.go 468-485
@file internal/gui/assets/pluginpages.js 88-114
@file internal/plugin/page.go 20-32

这是全项目里唯一名副其实的「沙箱」，但只覆盖**页面**：

- `pluginpages.js` 用 `document.createElement("iframe")` + `setAttribute("sandbox", "allow-scripts")`，注释写明「scripts, and nothing else: no same origin (no cookie, no storage of the window's, no reach into it), no forms, popups or top navigation」。
- `pagePolicy` 返回的 CSP：`sandbox allow-scripts`、`default-src 'none'`、`script-src` 只允许页面自己的文件夹（加内联哈希）、`connect-src 'none'`、`frame-src 'none'`、`worker-src 'none'`、`object-src 'none'`、`form-action 'none'`、`base-uri 'none'`、`frame-ancestors 'self'`。
- 文件只从 `/_magpie/plugin/<token>/` 提供，token 是「spec + 本次运行密钥」的 HMAC。
- `apiFramed` 挡住所有来自 `Origin: null`（沙箱 frame 的 origin）、`Sec-Fetch-Dest` 是 frame、或跨站子资源的 `/api` 请求——桌面窗口的 `/api` 没有 key，这是防止插件页面调用它的关键。

**它的边界在哪里失效**：同一个包的请求钩子（`Gateway`）和本地服务跑在这个沙箱**之外**。`page.go` 的 `WindowSpec.Hooks` 注释直说「request hooks … outside the page's sandbox: they can read local files whatever its Reads are」；`plugin-runtime.md` 也写了「A page's reads don't bound what its package can read」。所以「页面沙箱」约束的是**页面脚本**，不是**整个包**。

## 15. 生命周期全景：谁在什么时候做什么

@file internal/plugin/host.go 1146-1264
@file internal/plugin/host.go 943-1019
@file internal/plugin/host.go 1553-1591
@file internal/plugin/host.go 1593-1610
@file internal/plugin/host.js 4736-4748
@file internal/plugin/host.js 4750-4882

把两侧按时间轴摊开：

**父进程（Go）**

| 时机 | 动作 | 代码 |
| --- | --- | --- |
| 有调用/预热 | `get(ctx)` → `getLocked` | `host.go:1146` |
| 没有宿主 / 代理变了 / 插件变了 | `start` → `startOn` | `host.go:1266`、`1319` |
| 启动成功 | 记 `current`，`generation++` | `host.go:1171`、`1427` |
| 子进程结束 | `reap` → `fail` 整个宿主 | `host.go:550`、`2043` |
| 内存超界（收到 `heavy` 事件） | `recycle`：`current = nil`，`retire` 旧宿主，`changed()` | `host.go:1599` |
| 插件安装/更新/删除 | `Restart`/`RestartFor`：同样 `current = nil` + `retire` | `host.go:943`、`950` |
| 旧宿主还有调用 | `retire` 等它答完，最多 `retireWait`(10min)，再 `stop` | `host.go:976`、`968` |
| 旧宿主空闲 | `stopIfIdle`：`stopping = true` + `stop` | `host.go:1008` |
| 停 | 关 stdin → 等 `stopWait`(2s) → 若在续期登录再等 `stopRenewing`(15s) → `kill` 整棵树 | `host.go:1065`、`1095` |
| magpie 自己要重启（更新） | `EndHosts`：停所有宿主并等它们被 wait，之后不再启动 | `host.go:578` |

**子进程（Bun）**

| 时机 | 动作 | 代码 |
| --- | --- | --- |
| 启动 | 改全局对象（fetch/http2/spawn/console） | `host.js:252-338`、`840-1015` |
| 收到 `init` | `loadPlugins` → `setReady` → `watchHeavy` | `host.js:4591` |
| 收到请求 | `waitForReady` → 处理 → `send` → `done` | `host.js:4750-4882` |
| 收到 `abort`/`credit` | 不进 `pending`，直接处理 | `host.js:4759-4773` |
| 收到 `heavy` 事件（父进程） | `go h.recycle()` | `host.go:1720-1779` |
| stdin 关闭且 `pending == 0` | `process.exit(0)` | `host.js:4883-4886` |
| 内存超界 | `watchHeavy` 先 `Bun.gc(true)`，仍超就 `send({event:"heavy"})` | `host.js:404-419` |

**stale 退避**（`host.go:1175-1263`）：如果插件每启动一次就改自己的文件，会导致宿主无限重启。`staleNeed(n)` 让「连续第 n 个被年轻替换的宿主」要求先活够 5s、10s、20s…最多 5 分钟；`staleWait` 返回「还差多久」，`staleLater` 到点再触发变更。

**内存上界**（`host.go:1553-1591`）：`heavyBound() = min(512MiB, max(容器内存限制的一半, 128MiB))`。注释记了 783MiB 被 OOM killer 杀掉的事故，以及「512MiB 容器里 heavyMB 就是全部、宿主先被内核杀掉」的事故——所以取一半，另一半留给 magpie 和它跑的 Claude Code。

## 16. 验证地图

@file internal/plugin/host_test.go 266-393
@file internal/plugin/host_test.go 515-732
@file internal/plugin/host_test.go 1368-1397
@file internal/plugin/host_heavy_test.go 30-117
@file internal/plugin/plugin_stuck_test.go 38-103
@file internal/plugin/plugin_rpc_cancel_test.go 18-171
@file internal/plugin/host_stopping_test.go 56-139
@file internal/plugin/chunk_frame_test.go 1-94
@file internal/plugin/fetch_closed_test.go 71-248
@file internal/plugin/stderr_drain_test.go 19-62
@file internal/plugin/host_script_test.go 11-71

验收几乎全在 Go 侧，因为协议另一端是可控的假子进程：

| 测试 | 守什么 |
| --- | --- |
| `TestHostWriterFailureWakesWaiters` / `TestHostWriteFailureWakesRPCAndHeadWaiters` | 写失败唤醒所有等待者，不留悬挂 |
| `TestHostReadRejectsAnUnboundedLine` | 超长行直接失败宿主，不无限分配 |
| `TestHostStreamBoundsTheHeadEnvelope` / `TestHostStreamHeadChunksFinal` | head 信封与「head 只许一次」 |
| `TestHostStreamCreditBoundsTheQueue` / `TestHostStreamCreditIsPerDeliveredByte` / `TestHostStreamFrameOverheadBoundsTheQueue` | credit 的两个半边：窗口与帧开销 |
| `TestHostAdmissionLimitFailsTheNewCall` / `TestHostFetchWaitsForAStreamWindow` | 并发上限与等额度 |
| `TestHostCancelAfterHeadStopsTheFetch` / `TestHostFetchNotSentNoAbort` / `TestHostAbortIsQueuedOncePerCall` | 取消的各个时机 |
| `TestHostStreamRefusesBadFrames` / `TestHostStreamRefusesRepeatedHeadAndUnknownEvents` | 非法帧与未知事件被拒 |
| `TestHostShutdownPreservesDeliveredAnswer` | 关停不丢已交付的答案 |
| `TestHeavyHostIsReplaced` / `TestLightHostIsKept` / `TestHeavyBoundFitsTheContainer` | 内存上界与回收 |
| `TestStuckPluginLoadHoldsNoOther` / `TestStuckModelListHoldsNoOther` | 一个插件卡住不拖累其他 |
| `TestOrdinaryCallCancelTellsTheHost` / `TestCancelledUsageReachesThePlugin` | 普通 RPC 也能被取消 |
| `TestStoppedHostTakesNoCall` / `TestCallGoesToTheHostThatTookOver` | 停与换新之间的准入竞态 |
| `TestChunkFrameReadsWithoutJSON` / `TestReadBufHoldsAFrame` | 快路径与慢路径一致 |
| `TestPluginFetchResetSaysWhose` / `TestPluginStreamResetSaysWhose` | 连接被重置时报错归属 |
| `TestDrainStderrKeepsTheChildGoing` | stderr 单行超 4MiB 不阻塞子进程 |
| `TestHostScriptConcurrent` / `TestHostScriptIgnoresStaleTemp` | host.js 按哈希落盘的并发与残留临时文件 |
| `TestEmptyOpenIsRefusedOnEveryRoute` | opens.js 在九条启动路径上都生效 |
| `TestAuthLockWaitDoesNotFreezeTheHost` | 等 auth 锁不冻结事件循环 |

## 17. 读这份代码最容易忽略的三点

@file internal/plugin/host.js 195-248
@file internal/plugin/host.go 181-223
@file internal/plugin/host.go 1553-1591

1. **几乎所有复杂度都来自「对方不可信」**：插件会写 stdout、会卡住、会泄漏、会抢 provider、会改不该改的字段、会在签名中途被登出。host.js 的每一段防御都对应一个真实事故编号（注释里的 `#xxxx`）。
2. **「沙箱」这个词在 magpie 里有两层含义，必须分开**：页面 iframe 是真沙箱（浏览器强制）；插件宿主不是（同用户、同文件系统、同网络）。混着读会得出错误结论。
3. **上限是成组设计的，改一个要重算其余**：`streamWindow`/`streamBudget`/`maxFrame`/`frameOverhead`/`rpcReserve` 五个数字互相约束；`heavyBound` 依赖容器内存；`retireWait`/`stopWait`/`stopRenewing` 依赖登录流程的最长耗时。只改一个，通常会以另一个的形式爆出来。
