---
vsr: 1
kind: plan
id: magpie-host-starton
title: magpie 插件宿主 startOn：结构体、启动准备、数据构建、循环与收尾
repo: magpie
created: 2026-12-13
---

# magpie 插件宿主 startOn：结构体、启动准备、数据构建、循环与收尾

> 仓库 yetone/magpie（Go + JavaScript），锚定 HEAD 6a9b0c26（2026-12-13）。路径相对仓库根目录。
> 这份计划只读一个函数：`internal/plugin/host.go` 的 `startOn`（1319–1502 行）。
> 它回答五个问题：
> 1. **它操作哪些结构体？**（`host`、`call`、`callState`、`writeReq`、`ctrl`、`Loaded`、`live`）
> 2. **启动前准备了什么？**（三个脚本落盘、目录、模型目录、路径快照、代理与地址、进程与管道）
> 3. **交出去的数据长什么样？**（`items` 的五个字段、`init` 的十四个参数）
> 4. **哪几个 goroutine 在跑？**（read / reap / writerLoop / ctrlLoop，外加 catalog 的同步）
> 5. **它怎么结束？**（失败时 `h.stop()`，成功时 `note*` 五个函数，外层 `start` 的回退）
>
> 顺序设计：先看签名与返回值 → 逐段拆启动准备 → 建结构体 → 起循环 → 构数据 → 调 init →
> 收尾与回退。每一段都能单独停下来对照源码。

## 1. 先给结论：startOn 是一个「把所有启动准备做完，再交钥匙」的工厂

@file internal/plugin/host.go 1317-1319
@file internal/plugin/host.go 1484-1502
@note `startOn` 的签名是 `func startOn(ctx context.Context, bun string) (*host, bool, error)`：成功时返回一个**已经跑起来、已经加载完插件**的 `*host`；第二个返回值 `crashed` 只在失败时有用——「Bun 进程在启动完成前就死了」。它不注册全局变量（那是外层 `getLocked` 的事），也不重试（那是外层 `start` 的事）。函数体可以切成七段：脚本落盘 → 目录与模型目录 → 路径快照 → 环境与进程 → 结构体与 goroutine → 插件清单与 init → 成功后的记账。失败路径只有一处 `h.stop()`。
@learn 工厂函数把「构造」与「登记/重试」分开：`startOn` 只负责造出一个能用的 host，`current = h` 和 `fallBack()` 都在外面。读这种函数先找「谁负责什么」，不要把所有逻辑当成一坨。
@habit 读长函数先看签名与最后 20 行：返回值形状和失败路径通常就决定了整段代码的分段方式。

## 2. 启动准备（一）：三个脚本先按内容哈希落盘

@file internal/plugin/host.go 1319-1334
@file internal/plugin/host.go 1105-1128
@file internal/plugin/host.go 38-52
@note 前三步都是同一件事：`hostFile()`、`hostScript("pi", piJS)`、`hostScript("opens", opensJS)`。三个 JS 都用 `go:embed` 编进二进制，`hostScript` 用 `sha256` 前 6 字节给文件命名（`plugin-host/host-<hash>.js`），同名同内容直接复用，内容变了自然落到新文件名。好处有两个：升级不需要清理旧文件；两个 magpie 实例并发写同一份脚本也不会互相截断（Windows 上 rename 覆盖已打开文件会失败，代码里为此专门回读比对）。`opens.js` 是 preload，稍后会以 `--preload` 传给 Bun。
@learn 「按内容哈希落盘再执行」同时解决了升级与并发：路径本身就是内容指纹。
@habit 看到 `go:embed` + 写临时文件 + 执行，先问「文件名怎么定、内容变了怎么办、并发写怎么办」。

## 3. 启动准备（二）：先建 0700 的设置目录

@file internal/plugin/host.go 1332-1334
@note `os.MkdirAll(settings.Dir(), 0o700)` 在脚本落盘之后、任何写入之前。权限是 0700：这个目录后面要放 `plugin-auth.json`（登录凭据）、`plugins.json`、Bun 与插件的 node_modules。`startOn` 自己不写这些文件，但它启动的 host 会写——所以目录必须先存在且只有当前用户可读。
@learn 进程启动顺序里，「目录存在」往往比「目录里有什么」更早成为失败点。
@habit 读启动路径时把「会写盘的地方」列出来，再看它依赖的目录是谁、在什么时候建的。

## 4. 启动准备（三）：模型目录先种下，同步放后台

@file internal/plugin/host.go 1335-1360
@file internal/catalog/bundled.go 84-100
@file internal/catalog/catalog.go 703-716
@file internal/catalog/catalog.go 1019-1030
@note `catalog.Seed()` 把编进二进制的 models.dev 副本解出来；`catalog.Source()` 为空时说明还没有可用副本，于是开一个 **30 秒超时**的后台 goroutine 去 `syncCatalog`，成功就 `forgetProviders()` 让缓存失效。注释写明了原因（#1922、#1928）：一个插件的 provider 可能有 models.dev 上列出的模型，但启动不能卡在网络上。`catalogCancels` + `catalogCancelID` 让每次同步都能被 `cancelCatalogSyncs` 统一取消，`catalogSyncing` 让退出时能等它结束。
@learn 「先给一份内置副本，再后台换新」是启动路径的常用模式：前台永远有东西可用，后台负责变新。
@habit 看到「启动时联网」先找它有没有兜底副本和超时；没有的话，这就是一个隐藏的启动阻塞点。

## 5. 启动准备（四）：留一份「加载前」的路径快照

@file internal/plugin/host.go 1361-1362
@file internal/plugin/pathstamp.go 65-74
@note `seen, seenParts := seenStampParts()` 在启动**之前**取一次 `plugins.json` 与按路径添加的插件的文件指纹。它的用途在 1491 行的 `noteFiles(res.Plugins, seen, seenParts, h.started)`：加载过程中如果插件文件被改过，就要靠这份「之前」的快照判断出来，避免「加载时读到旧内容、之后又不再重启」。这是一次读盘，但只读元数据（名字/时间/大小），不是读文件内容。
@learn 「先取快照、后比对」是检测「加载期间被修改」的标准做法，比在加载后再读一遍可靠。
@habit 看到 `before` / `parts` 这类参数，去追它的消费点；通常那里藏着一条竞态条件的修复。

## 6. 启动准备（五）：代理、命令、地址、环境，四步各管一件事

@file internal/plugin/host.go 1363-1368
@file internal/plugin/host.go 2405-2418
@file internal/plugin/bun.go 442-462
@file internal/plugin/host.go 2507-2530
@file internal/plugin/host.go 2532-2562
@note 四步的顺序有讲究：① `hostProxy(env())` 先记下「这个 host 是用哪套代理启动的」，之后 `proxyMoved` 拿它和当前环境比对，代理一变就换新 host（#1363）；② `bunCommand(..., "run", "--preload", opens, js)` 造命令，`bun run` 走 magpie 的代理（插件的请求是插件自己发给厂商的），其它 bun 命令走下载代理；③ `hostAddr` 算出 `MAGPIE_ADDR`（网关地址，0.0.0.0 会折成 127.0.0.1）；④ `hostEnv` 把 `*_PROXY` 改名成 `MAGPIE_*_PROXY`——因为 Bun 只读一次 `*_PROXY` 并让所有 fetch 都走它，改名后 host.js 才能按请求挑代理；SOCKS5 由 `netproxy.ForBun` 桥接。
@learn 环境变量注入不是「塞进去就行」：每个变量都要回答「谁读、读几次、改了怎么办」。
@habit 看到 `cmd.Env = f(cmd.Env)`，去读 `f` 的注释；它通常在解释一个上游运行时的怪癖。

## 7. 启动准备（六）：stdin 管道与「与 Wait 分离」的 stdout/stderr

@file internal/plugin/host.go 1369-1378
@file internal/proc/output.go 1-50
@note `cmd.StdinPipe()` 给 host 写请求；`proc.NewOutput(cmd)` 给 stdout/stderr 各一根自己的管道，**与 `Wait` 分开读**。注释里的真实事故（acezan：47 小时后 57 个 `<defunct> magpie-bun`）说明了原因：插件起的守护进程可能继承 stdout，`cmd.StdoutPipe()` 的读端要等 EOF，而 EOF 永远不来，`Wait` 就永远不返回。`Output` 在命令结束的那一刻就 `Wait`，再给读端 `OutputGrace`（2 秒）读完最后的内容，然后关管道。
@learn 子进程的 stdout 不是「一定会关」的：它可能被孙子进程继承。把 `Wait` 与读端解耦，才能保证子进程一定被回收。
@habit 读进程管理代码，先看它有没有处理「孙进程继承 fd」这一情况；这是 `defunct` 进程最常见的来源。

## 8. 登记与进程树：live 锁、EndHosts、StartTree

@file internal/plugin/host.go 1379-1394
@file internal/plugin/host.go 557-569
@file internal/plugin/host.go 578-597
@file internal/proc/tree.go 1-56
@note 「启动」与「计数」在同一把 `live` 锁下完成：`live.ended` 为真说明 `EndHosts` 已经跑过（magpie 要重启换新版本），这时直接关掉 output 返回 `errHostsEnded`，不会漏登记一个没人管的 host。`output.StartTree(cmd)` 把子进程放进自己的进程组/会话（Unix）或 job object（Windows），之后 `Tree.Kill` 连同插件起的浏览器、守护进程一起结束。`live.efficient` 为真时再调 `SetEfficiencyMode`，把宿主进程放进 Windows 的 EcoQoS，降低它抢占前台。
@learn 「检查是否已结束」和「登记」必须在同一临界区，否则会漏掉一个正在启动的进程。
@habit 读启动代码看到锁，先问「这把锁保护的是哪两个动作」；如果只有登记没有检查，就可能有泄漏。

## 9. 结构体（一）：host 的每个字段都能对上一条约束

@file internal/plugin/host.go 468-531
@note `host` 不是「随便装几个字段」，每个字段都对应一条前面或后面的约束：`out` 是交给唯一写 goroutine 的队列（有界，写不进去就反压）；`slots` 与 `streams` 是两道独立配额（RPC 预留 64，流式按预算算）；`ctrl`/`ctrlWake` 是控制消息（credit 与 abort）的合并队列；`ctx`/`cancel` 让控制写等待能随 host 结束而放弃；`stopping` 在关 stdin 之前置位，`admit` 之后不再收新调用；`failOnce` 保证「stdout 读端」和「stdin 写端」谁先发现失败都只失败一次；`proxy`/`proxyAt`/`addr` 支撑「代理或网关地址变了就换 host」；`output`/`waited`/`tree` 就是上一节的进程与管道。
@learn 读结构体定义时把每个字段翻译成一句话的约束；翻不出来，通常说明你还没读到用它的地方。
@habit 设计长期存活的对象，先按「队列 / 配额 / 生命周期 / 外部状态」给字段分组，再写字段。

## 10. 结构体（二）：call 的状态机与 credit 窗口

@file internal/plugin/host.go 108-127
@file internal/plugin/host.go 129-170
@file internal/plugin/host.go 181-223
@note `callState` 五态：`sending`（已入队未写完）→ `active`（可收回复）→ `draining`/`aborting` → `released`；`callEvent` 六个事件驱动迁移。`call` 里最值得看的是流式相关的字段：`queue` 按到达顺序存帧、`window`/`owed` 是 credit 记账、`headed` 保证只有一个 head。上限来自 `streamWindow`（512KiB）、`streamBudget`（64MiB）、`maxFrame`（64KiB）、`frameOverhead`（2048）、`rpcReserve`（64）、`maxWireLine`（32MiB）、`streamWait`（1 分钟）。`streamLimit() = 64MiB / 512KiB = 128`，`callLimit() = 128 + 64 = 192`。
@learn 状态机的价值在于「哪些事件在哪个状态合法」；把这句写下来，比背状态名有用。
@habit 看到 credit/window 这类流控，先把「谁欠谁、什么时候还」写成一句话，再看代码是否符合。

## 11. 循环（一）：四个 goroutine 各管一条方向

@file internal/plugin/host.go 1417-1427
@file internal/plugin/host.go 1636-1661
@file internal/plugin/host.go 2010-2037
@file internal/plugin/host.go 2114-2124
@note 起完结构体立刻起四个循环：`read` 逐行读 stdout（超过 `lineLimit` 的行直接判死，避免无限分配）；`reap` 在子进程一结束就 `fail` 并从 `live` 里删除；`writerLoop` 是**唯一**写 stdin 的 goroutine（写失败就让整个 host 失败，避免有人等一个已经死掉的 host）；`ctrlLoop` 是**唯一**写控制消息的 goroutine（abort 先于 credit，abort 写成功前调用不释放 slot）。另有一个 goroutine 专门读 stderr 当日志（`drainStderr`，单行超 4MiB 就丢弃剩余）。
@learn 一个方向一个写者：stdin 与「控制消息」分开两个 goroutine，才能保证 abort 不会被大回复堵住。
@habit 读并发代码先画「谁写哪个 fd / channel」，再读函数体；方向对了，细节才读得进去。

## 12. 数据构建（一）：哪些插件进宿主，哪些留在 magpie

@file internal/plugin/host.go 1429-1455
@file internal/plugin/store.go 244-249
@file internal/plugin/store.go 495-506
@file internal/plugin/store.go 576-587
@file internal/plugin/agent.go 43-58
@file internal/plugin/gateway.go 23-32
@file internal/plugin/pathread.go 146-157
@note `Load()` 读 `plugins.json`（读不出来就当没有插件，这是刻意的：一个读不出的清单不该让整个启动失败）。随后对每个插件做三件事：`e.Off` 或 `InMagpieOnly(target)` 的跳过——网关中间件与 agent 跑在 magpie 自己的进程里，不进宿主；`Held(target)` 非空的放进 `held`（文件暂时读不到的用户插件，先不加载，等能读了再重启宿主）；剩下的组成 `items`，字段是 `spec`/`target`/`options`/`gateway`/`path`。`hostOptions` 还会在「不跑页面服务」的 magpie 里把插件占用的端口改到一个空闲端口。
@learn 「哪些代码进哪个进程」是插件系统最重要的边界；它通常由目标类型（path/gateway/agent）决定，而不是由用户配置决定。
@habit 读清单构建循环，把每个 `continue` 的条件抄下来；那几条就是「不进宿主」的完整名单。

## 13. 数据构建（二）：init 一次交清十四项规矩

@file internal/plugin/host.go 1456-1483
@file internal/plugin/host.go 1548-1573
@file internal/plugin/host.js 4584-4608
@note `init` 的参数可以分成四组：**路径**（`authPath`、`modelsDevPath`、`piPath`、`directory`）；**配置**（`config`、`prefer`、`options`）；**清单**（`plugins`）；**上限**（`loadMillis`/`listMillis` 各 20 秒、`lineMax` 32MiB、`heavy` 的内存上界与检查节奏）。调用带 2 分钟超时，且是唯一不可取消的调用（`call()` 里 `cancellable = method != "init"`）——启动要么整体成功，要么整体失败。host.js 的 `handlers.init` 把这些落到模块级变量，`loadPlugins` 之后才 `watchHeavy` 开始计时。
@learn 把「运行参数」而不是「运行逻辑」通过一次 RPC 交过去，宿主就能靠「重启子进程」换掉整套规矩，而不用改父进程代码。
@habit 读 init 参数表，先按「路径 / 配置 / 清单 / 上限」分组；分组之后，每个参数为什么存在就好解释了。

## 14. 失败路径：crashed 的判定与 h.stop()

@file internal/plugin/host.go 1484-1488
@file internal/plugin/host.go 1065-1103
@file internal/plugin/host.go 1090-1103
@file internal/plugin/bun.go 146-169
@note init 失败时先算 `crashed := !h.alive()`——「子进程是不是已经死了」，再 `h.stop()`，最后包一层 `starting plugins: %w`。`stop()` 先置 `stopping`、关 stdin，等 2 秒（`stopWait`）；如果还有登录续期在进行（`renewing > 0`），最多等到 15 秒（`stopRenewing`），因为厂商可能已经作废旧 refresh token，新 token 必须存下来；最后 `kill()` 结束整棵进程树。外层 `start` 拿到 `crashed` 后调 `whyDied`，问一次 `bun --version`，把「缺 glibc/musl 加载器」「缺动态库」翻译成人话。
@learn 失败路径要区分「进程死了」和「进程活着但调用失败」；前者才能触发回退，后者回退只会掩盖问题。
@habit 读错误处理，先看它有没有区分「可重试」与「不可重试」；分不清就会无限重启。

## 15. 成功路径：note* 五个函数各记一件事

@file internal/plugin/host.go 1489-1500
@file internal/plugin/pathstamp.go 150-206
@file internal/plugin/lastloaded.go 43-66
@file internal/plugin/providers.go 350-355
@file internal/plugin/tools.go 121-150
@file internal/plugin/search.go 180-205
@note 成功后做五件记账，都写进 `settings.Dir()` 下的文件，让「下一次启动」和「另一个进程」能读到：`noteFiles` 记下每个路径插件的已加载文件（下次判断是否需要重启）；`noteLoaded` 记下每个插件的加载结果（`Loaded`）；`noteHanded` 记下交给宿主的 options（另一个进程改了设置时用来比对）；`noteTools` 与 `noteSearches` 记下插件提供的工具与搜索 API。最后把带 `Error` 的插件逐条写日志。`h.loaded` 留在内存里，`Plugins()` 直接返回它。
@learn 启动的「最后一公里」是记账：没有这些文件，下一次启动就无法判断「什么变了」。
@habit 看到 `noteXxx` 系列，先找它的读取方（通常是 `LastXxx`）；写入与读取成对出现才是完整的设计。

## 16. 收尾：外层 start 的回退与 setAside

@file internal/plugin/host.go 1266-1293
@file internal/plugin/bunready.go 197-230
@file internal/plugin/bunupdate.go 256-271
@file internal/plugin/bunupdate.go 273-290
@note `startOn` 不重试，重试在外层 `start`：先 `hostBun(ctx)` 拿到一个 Bun（可能是下载中，`bunReadyWait` 10 秒内有界等待），`startOn` 失败且 `crashed` 时调 `whyDied`；如果当前 Bun 是 magpie 自己下载的（不是 `MAGPIE_BUN`），就 `fallBack()` 拿上一个 Bun 再 `startOn` 一次，成功则 `setAside(当前 Bun, 原因)`——把它标成坏版本、从磁盘删掉。`setAside` 会把它加进 `state.json` 的 `Bad`，并把 `Current`/`Previous` 前移。
@learn 「回退」和「标记坏版本」要一起做：只回退不标记，下次启动还会踩同一个坑。
@habit 读重试逻辑，先确认「回退到什么」和「怎么记住这次失败」两件事都有人做。

## 17. 结束之后：谁让 host 停下来

@file internal/plugin/host.go 1596-1610
@file internal/plugin/host.go 968-1002
@file internal/plugin/host.go 1004-1019
@file internal/plugin/host.go 578-597
@note `startOn` 造出来的 host 有四种结束方式：① `recycle()`（内存超过 `heavyMB`，或插件更新）把 `current` 置空，调 `retire()`；② `retire()` 先试 `stopIfIdle()`（没有任何 slot 被占就立刻停），否则在后台每 250ms 试一次，最多 `retireWait`（10 分钟）；③ `stop()` 关 stdin、等续期、`kill()`；④ `EndHosts()` 在 magpie 换新版本前停掉所有 host 并等它们被 `Wait`，此后不再启动新 host。`stopIfIdle` 的「检查」与「置 `stopping`」在同一把锁下，避免刚判定空闲就被塞进一个新调用。
@learn 优雅退出的关键是「先拒绝新工作，再等旧工作」；两者顺序反了，就会出现「关了一半又被塞进新请求」。
@habit 读生命周期，把「创建 / 空闲 / 退休 / 强制结束」四个状态画出来，再看每个状态的触发条件。

## 18. 验证地图：怎么确认你读懂了 startOn

@file internal/plugin/modelsdev_wait_test.go 78-131
@file internal/plugin/reap_linux_test.go 119-152
@file internal/plugin/host_script_test.go 20-56
@file internal/plugin/plugin_authstore_test.go 120-140
@note 三个测试正好覆盖这份计划的三条主线：`modelsdev_wait_test.go` 验证「models.dev 卡住时 startOn 仍然快速返回」（对应第 4 节）；`reap_linux_test.go` 验证 `EndHosts` 之后没有残留子进程（对应第 8、17 节）；`host_script_test.go` 验证脚本按内容哈希落盘、同内容复用（对应第 2 节）。`plugin_authstore_test.go` 用真实 `startOn` 起宿主验证 auth 文件（对应第 15 节的记账）。读完后能自己回答：如果 init 超时，谁负责收尾？如果插件文件在加载中被改，下一次启动怎么知道？
@learn 验证地图不是「测试清单」，而是「每条设计决策对应哪个测试」；找不到对应测试的地方，通常就是最容易回归的地方。
@habit 读完一段核心代码，去测试目录找它的名字；找到的测试往往比注释更能说明设计意图。
