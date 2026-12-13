---
vsr: 1
kind: plan
id: magpie-bun-runtime
title: magpie 为什么用 Bun、Bun 与 Node.js 的差别、Go 里怎么用、UI 插件怎么做
repo: magpie
created: 2026-12-13
---

# magpie：Bun 运行时与 UI 插件

> 仓库 yetone/magpie（Go + JavaScript），锚定 HEAD 6a9b0c26（2026-12-13）。
> 九篇文档现在都锚定同一个 HEAD，行号可以互换使用；`docs/reference.md`、`internal/gui/api.go`、
> `internal/gwmw/gwmw.go`、`internal/gateway/gateway.go` 在 3e5d6c01 之后改过，相关引用已按新 HEAD 重算。
>
> 这份计划回答四个问题，顺序就是四个部分：
> 1. **magpie 为什么选 Bun？**（文档写了什么、结构上能推出什么、反面证据是什么）
> 2. **Bun 和 Node.js 有什么区别？**（只讲这个仓库里**观察得到**的差别，不搬通用对比表）
> 3. **Bun 在 Go 代码里怎么用、怎么开发？**（下载、校验、版本状态机、启动、环境注入、三种调用形态）
> 4. **UI 里的插件是怎么实现的？**（内置插件页面与社区插件页面，两套完全不同的东西）
>
> 和已有四篇的分工：`host-js.md` 讲协议内部，`host-sandbox.md` 讲上限与生命周期，
> `plugin-system.md` 讲内置插件内核，`ui-backend.md` 讲页面桥；**本篇专讲 Bun 这条线
> 和 UI 插件的端到端实现**，不重复推导前四篇已经讲透的东西。

## 1. 先给结论：四个问题，四段证据

@file internal/plugin/store.go 1-17
@file internal/plugin/host.js 1-27
@file docs/subsystems/provider-plugins.md 7-14

@note 这个包的第一句注释就把定位说清了：「Package plugin runs OpenCode's provider plugins for magpie」——magpie 不自己实现订阅，而是跑别人给 OpenCode 写的 npm 插件。`host.js` 顶部 27 行是协议规范：一行一个 JSON、请求/回复/流式三种形状、abort 与 credit 两个控制消息。`provider-plugins.md` 的责任表把「Plugin host」单独列一行：Load plugins and execute their code → `internal/plugin` + `host.js`。四个问题里，前三个的答案都落在这条「Go 拉起一个 Bun 子进程跑 JS」的边界上，第四个问题则完全在另一个地方（窗口里的 iframe），下面会分开讲。
@learn 读一个「宿主 + 插件」系统，先找它到底在跑谁的代码：这里跑的是 OpenCode 的插件 API，不是 magpie 自己的格式。
@habit 拿到「为什么用 X」这类问题，先看包注释和文档里写下的理由，再看结构逼出来的理由，最后看反例；三者分开记，别混成一段。

## 2. 为什么是 Bun（一）：文档写下的理由与结构逼出来的理由

@file site/public/docs/plugins.html 271-282
@file docs/reference.md 1550-1557
@file internal/plugin/host.js 1719-1721
@file internal/plugin/store.go 1195-1236
@file internal/plugin/bun.go 33-53

@note **文档明确写下的有两条**：①「Bun runs TypeScript as is, so an entry can be `index.ts`」——插件作者可以不编译，入口直接写 `.ts`（`host.js` 的 `INDEX_FILES` 也把 `index.ts`、`index.tsx` 排在 `.js` 前面）；②插件是 npm 包，需要一个 npm 安装器，`bun add --ignore-scripts` 与 OpenCode 的安装方式一致。**结构上还能推出一条**：magpie 是 Go 桌面应用，不能假设用户装了 Node，所以运行时必须能自己下载、能校验完整性、能单文件落地——`BunVersion` 固定、`bunSums` 带每个平台 zip 的 SHA-256、首次需要才下载，正是这套要求。仓库里**没有**任何一句说「Bun 比 Node 快/小」，也没有说 OpenCode 本身跑在什么上面；别替它编理由。
@learn 「为什么选 X」的答案通常分三层：文档明说的、结构逼出来的、以及作者没说但代码能证明的。三层可信度不同，写文档时要说清哪层是哪层。
@habit 引用一个技术选型的理由前，先在仓库里 grep 一遍；搜不到就写「仓库未说明，以下是结构推断」，别把社区共识当成项目理由。

## 3. 为什么是 Bun（二）：反面证据——有些 JS 故意不跑在 Bun 上

@file docs/subsystems/gateway-middleware.md 1-3
@file docs/reference.md 1778-1784
@file site/public/docs/plugins.html 899-905

@note 最强的定位证据是反例：网关中间件（middleware）是 JavaScript，但**故意不跑在 Bun 上**，而是跑在 `moejs`——一个用 Go 写的 JS 引擎。原因写在文档里：它坐在每个请求和每个流式事件上，一个事件的钩子约一微秒，而「a round trip to Bun would cost tens」。这说明 Bun 在 magpie 里的定位不是「所有 JS 都放这」，而是「**做 I/O 的插件代码**」——签登录、列模型、发请求这些一次几秒的事；热路径上的钩子宁可换一个进程内引擎。读懂了这条边界，才知道第 2 步那些「为什么是 Bun」的理由为什么成立。
@note 这条反面证据的另一端是单独一篇：`plans/moejs.md` 讲 moejs 这个依赖本身怎么编译插件、怎么装钩子、怎么超时与回收。这里只需要记住「进程内 / 一微秒」这个结论。
@learn 一个系统的选型边界，往往由它**拒绝**把某类代码放进来的地方定义得最清楚。
@habit 看到「A 用了 X 技术」，顺手找「同一个仓库里哪些地方明明也是同类代码却没用 X」，那通常就是 X 的适用边界。

## 4. Bun 与 Node.js（一）：仓库里观察得到的六处差别

@file internal/plugin/systemca.go 18-52
@file internal/netproxy/bridge.go 290-321
@file internal/plugin/host.js 440-461
@file internal/plugin/host.js 578-591
@file internal/plugin/host.js 978-1008
@file internal/plugin/store.go 120-127
@note 不搬通用对比表，只看这个仓库**因为运行时是 Bun 而不得不做的事**：①Bun 只信自带的根证书，不信系统库，所以要注入 `NODE_USE_SYSTEM_CA=1` 和 `NODE_EXTRA_CA_CERTS`，否则公司代理/VPN 后面 `bun add` 和插件请求都会失败；②Bun 只吃 `http://`/`https://` 代理，`socks5://` 要先用 `netproxy.ForBun` 桥成 HTTP；③`*_PROXY` 只读一次，所以启动时把 magpie 的代理改名成 `MAGPIE_*_PROXY` 传进去，每个 fetch 再按请求上下文自己加；④Bun 跟任意重定向并只丢 Authorization/Cookie，所以 `x-api-key` 这类头会漏给第三方，于是 host.js 自己实现「只跟同源重定向」；⑤Bun 的 `node:http2` 直连、无视代理，所以要包一层 `createConnection` 走隧道；⑥Bun 在 Windows 上会把短的 `package.json` 写在长的上面而不截断，所以要 `mendPackageJSON` 先砍掉尾巴。每一条都带真实 issue 号。
@learn 「Bun 与 Node 的区别」在这个项目里不是语言特性对比，而是「Bun 的行为差异逼出了哪些补丁」。这种差别才可验证、才可维护。
@habit 读跨运行时兼容代码，把每个 workaround 还原成「运行时做了什么不一样的事 + 谁踩过坑」；只记 workaround 不记原因，下次升级就会误删。

## 5. Bun 与 Node.js（二）：host.js 里的 Node API 面

@file internal/plugin/host.js 29-40
@file internal/plugin/host.js 672-722
@file internal/plugin/host.js 2164-2194
@file internal/plugin/pi.js 1-29

@note host.js 用的是 **Node 兼容层**：`node:async_hooks`（AsyncLocalStorage 传账号/代理作用域）、`node:readline`（读 stdin 一行一个 JSON）、`node:http2`、`node:tls`、`node:crypto`、`node:fs`。也就是说「Bun」在这里是「一个跑 Node API 的更快运行时」，插件代码本身按 Node 写就能跑——这正是「OpenCode 插件不改就能用」的前提。同时能看到 Bun 的**错误文案太简略**：TLS 失败只说 "unable to get issuer certificate"，连接断开只说 "The socket connection was closed unexpectedly… pass `verbose: true`"，于是 `throwTLS`/`closedSaid` 把主机名补进消息里，否则用户会以为是厂商在拒绝账号。`withFiles` 还留了一个防御：`require.cache` 可能不存在（Bun 不一定有），没有就退化成「看文件夹里所有文件」。
@learn 「兼容 Node API」和「行为与 Node 完全一致」是两件事；前者让你能复用生态，后者要靠一个个补丁去补。
@habit 读宿主代码时，把「用了哪些 node: 模块」列一遍，就知道它对运行时的最低要求是什么。

## 6. Bun 从哪来（一）：固定版本、按平台校验、首次下载

@file internal/plugin/bun.go 33-53
@file internal/plugin/bun.go 74-114
@file internal/plugin/bun.go 278-357

@note `BunVersion = "1.4.2"` 是**下载的默认版，也是允许的最老版本**；更新注释明确要求同步改 `bunSums`、`testenv.MinBun` 和 CI 的 `bun-version`。`bunSums` 是各平台 zip 的 SHA-256，作用不是「防篡改」那么宏大，而是「GitHub release 页打不开时还能走镜像，且镜像来的包仍然按官方校验和验」。`bunTargetFor` 处理平台差异：x64 的 Linux/Windows 用 baseline 构建（不带 AVX2 也能跑），arm64 没有 baseline，musl Linux 用 musl 构建。`downloadBun` 的流程是：先查固定校验和，没有就下载官方 `SHASUMS256.txt` 现查；zip **落到磁盘上的临时文件**而不是读进内存（注释记了 512MiB 容器里 RSS 涨 ~65MB 的事故）；边下边算 SHA-256，不符直接拒绝；解压时只取 `bun.exe`/`bun`，写 `.part` 再 rename。
@learn 「固定版本 + 每平台校验和 + 落盘校验」是给桌面应用分发运行时的标准做法：用户不用装，出问题能复现，镜像坏了也不会装进坏包。
@habit 设计「自动下载二进制」时，先定三件事：版本怎么钉、完整性怎么验、下载失败怎么退。

## 7. Bun 从哪来（二）：下载本身也是一段需要工程化的代码

@file internal/plugin/bun.go 359-405
@file internal/plugin/bun.go 407-440
@file internal/plugin/bunready.go 1-20

@note 下载几十 MB 的 zip 会遇到三类真实问题，代码里各有对策：①代理切 HTTP/2 流，所以 `getURLFrom` 在连接断开时**改用 HTTP/1.1 重试**（`netproxy.AgainOverHTTP1`）；②慢链路会「停一分钟又继续」，所以 `downloadStall` 只看「下一个字节等多久」，不设总时长上限；③下载期间如果占着宿主的锁，所有插件请求都会排队等到零字节、无日志，所以 `bunready.go` 把下载放到后台、每个 Bun 只跑一个，调用方等一小会儿就拿到 `BunNotReadyError`，网关照常切到路由组的下一个成员。这是「一个慢依赖不能拖垮整个进程」的典型改法。
@learn 下载/拉取这类「慢且会挂」的操作，正确的隔离方式是后台任务 + 有界等待 + 明确的「还没好」错误，而不是把锁一直握着。
@habit 看到「下载」代码，先问：失败会重试吗？会阻塞别人吗？慢到不动时怎么判定？

## 8. Bun 的版本状态机：state.json 是唯一真相

@file internal/plugin/bunupdate.go 31-43
@file internal/plugin/bunupdate.go 45-59
@file internal/plugin/bunupdate.go 91-105
@file internal/plugin/bunupdate.go 194-254
@file internal/plugin/bunupdate.go 256-304
@file internal/plugin/bunupdate.go 306-327
@file internal/plugin/updates.go 130-140

@note `bun/state.json` 只有四个字段：`Current`（现在用的）、`Previous`（留着回退的）、`Bad`（试过不行、别再用的）、`Checked`（上次检查时间）。`usable(v)` 的判据是「不早于 `BunVersion` 且不在 `Bad` 里」——所以「固定版本」是下限，不是上限。`CheckBun` 由 `KeepBunUpdated` 每 `bunEvery`（6 小时）调一次，启动后 2 分钟先查一次：比现在新、发布满 48 小时（`bunSettle`，躲开刚发就炸的版本）、没被 set aside，才下载→`tryBun` 冒烟测试→切过去。切的时候如果宿主正在服务请求（`pluginsInUse`），**不重启**，让老宿主把手上的请求答完，下一个宿主才用新版；失败的版本进 `Bad` 并从磁盘删掉，回退到 `Previous`。`pruneBuns` 只保留 Current、Previous（没有 Previous 时保留 `BunVersion`）。
@learn 「当前版本 / 上一版 / 黑名单 / 上次检查」四字段，足够表达一个可回滚、可自愈的运行时升级状态机。
@habit 设计自动升级，默认带上「观察期」和「回退位」；没有回退位的自动升级等于把用户当测试机。

## 9. Bun 的启动等待：等不到就说清楚，等不到就退到 PATH

@file internal/plugin/bunready.go 34-76
@file internal/plugin/bunready.go 78-99
@file internal/plugin/bunready.go 197-230
@file internal/plugin/bunready.go 251-295
@file internal/plugin/bunupdate.go 169-192

@note `BunNotReadyError` 的文案分两种：还在下（「downloading Bun 1.4.2 (12s so far); plugins run once it is done」）和下失败了（带上原因）。`hostBun` 从下载开始算等 `bunReadyWait`（10s），超过就返回这个错误，下载继续在后台跑。如果下载失败，`bunFromPath` 会退而求其次：PATH 上的 `bun` 或 `~/.bun/bin/bun`，只要版本不早于 `BunVersion`、没被 set aside、并且通过 `tryBun` 的冒烟测试，就复制进来当 `magpie-bun` 用——「用户自己的 Bun 也好过没有插件」。`tryBun` 只测三件事：`--version` 说得对、`node:async_hooks` 的 AsyncLocalStorage 能用、`fetch` 和 `fs` 在——正是宿主真正依赖的那几样。
@learn 一个「运行时未就绪」的错误要带三样东西：在下什么、下了多久、好了会怎样；否则调用方只能干等。
@habit 写冒烟测试时，只测「我真正依赖的能力」，不要测「版本号好看」。

## 10. bunCommand：一个函数配齐代理、证书、registry、缓存目录

@file internal/plugin/bun.go 442-462
@file internal/plugin/host.go 2537-2562
@file internal/plugin/systemca.go 42-52

@note 所有 Bun 进程都从 `bunCommand` 出来，它做四件事：①`cmd.Dir` 固定到 plugins 目录，插件相对路径才有意义；②代理——`bun run`（宿主）用 magpie 自己的代理，因为插件的请求是插件替用户发给厂商的；其它命令（`add`/`update`）用「下载用」的代理，两者在设置里是分开的；③`netproxy.EnvForBun` 把 SOCKS5 桥成 HTTP，并设 `BUN_INSTALL_CACHE_DIR`；④`caEnv` 加系统证书，`registryEnvFor` 在 Bun 自己找不到 registry 时补上。宿主进程还多一层 `hostEnv`：把 `HTTPS_PROXY` 改名为 `MAGPIE_HTTPS_PROXY` 传进去（因为 Bun 只读一次 `*_PROXY`），再补 `MAGPIE_ADDR` 和 `MAGPIE_EXE`。
@learn 把「子进程环境」收敛到一个构造函数，是跨平台桌面应用最省事的一招：代理、证书、镜像、缓存这四类差异只在这里处理一次。
@habit 读启动代码，先找「环境变量是在哪拼的」；拼环境的地方就是平台差异的集中点。

## 11. Go 侧怎么「用」Bun：三种调用形态

@file internal/plugin/store.go 104-118
@file internal/plugin/store.go 1224-1236
@file internal/plugin/dist.go 462-471
@file internal/plugin/host.go 1319-1331
@file internal/plugin/host.go 1364-1369

@note 三种形态，各有用处：①**`bun add`/`update`/`remove`**——安装和更新插件包，都直接走 `bunCommand`，但由调用方持 `installMu` 串行（`installAt` 持锁调 `bunAdd`，`runBun` 是另一个持锁入口；两个 bun 同时跑会互相覆盖 `package.json`/`bun.lock`，注释记了真实事故），并且一律 `--ignore-scripts`（不跑 `postinstall`，和 OpenCode 一致）；②**`bun run --preload opens.js host-<hash>.js`**——跑宿主，长期驻留，stdin/stdout 就是协议通道；③**`bun -e <script>`**——只用来做 `tryBun` 的冒烟测试。`startOn` 里还顺手做了两件与 Bun 无关但必须在启动前完成的事：`catalog.Seed()`（先用内置的模型目录，别卡在 models.dev 上）和 `seenStampParts()`（记下插件文件时间戳，用于判断要不要重启）。
@learn 「用某个外部运行时」通常就是这三种：装包、跑长驻服务、跑一次性脚本；把它们的锁、超时、环境分别想清楚，比记 API 有用。
@habit 看到 `--ignore-scripts` 这种参数，先想它挡掉的是什么风险（这里是供应链的 postinstall）。

## 12. host.js 怎么落盘、怎么被拉起

@file internal/plugin/host.go 1105-1128
@file internal/plugin/opens.js 1-20
@file internal/plugin/opens.js 151-165
@file internal/plugin/opens.js 183-196

@note host.js 用 `go:embed` 编进 Go 二进制，运行时由 `hostScript` 写到 `plugin-host/host-<内容哈希前 6 字节>.js`：同名同内容直接复用，所以升级天然生效，并发写也不会互相覆盖（注释专门讲了 Windows 上「另一个实例已经把它打开给 Bun」的情况）。拉起时带 `--preload opens.js`：opens.js 会在**插件代码之前**跑，做两件事——把 `Bun.spawn`/`spawnSync` 包一层，拒绝「打开空目标」的命令（`cmd /c start "" ""` 会让资源管理器弹到 `plugin-work` 目录，注释记了「每次启动宿主约 10 秒后弹一次、关掉后每分钟再弹」的事故），并给插件自己起的 Bun 脚本也补上 `--preload`，让这条纪律递归生效。
@learn 「按内容哈希落盘再执行」同时解决了三件事：版本升级、并发写冲突、以及「读到的永远是完整文件」。
@habit 设计「宿主注入」时，优先用运行时自带的 preload/hook 机制，而不是要求插件配合。

## 13. init：Go 一次把运行参数交给 Bun

@file internal/plugin/host.go 1456-1502
@file internal/plugin/host.js 4592-4608
@file internal/plugin/host.go 172-234

@note `init` 是唯一不可取消的调用（启动要么整体成功要么整体失败）。它交过去的是**运行参数而不是运行逻辑**：`authPath`、`modelsDevPath`、`piPath`、`directory`、`config`、`prefer`、`options`、插件清单、`loadMillis`/`listMillis`（每个插件加载/列模型的超时）、`lineMax`（单行上限 32MiB）、`heavy`（内存上界与检查节奏）。子进程侧 `handlers.init` 把它们落到模块级变量，`loadPlugins` 之后 `watchHeavy` 才开始计时。上限常量（`streamWindow` 512KiB、`streamBudget` 64MiB、`maxFrame` 64KiB、`callLimit` = 128+64）都在 Go 侧定义，通过 init 和每条消息传达给子进程。
@learn 把「配置」一次性推给子进程，而不是让它自己读文件，父进程就能在不重启父进程的情况下换掉整套规矩（重启子进程即可）。
@habit 读跨进程启动代码，先列出「哪些是参数、哪些是逻辑」；参数化的部分通常就是未来要能热换的部分。

## 14. UI 插件（一）：先分清两套完全不同的东西

@file internal/pluginrt/pluginrt.go 1-11
@file internal/plugin/page.go 15-32
@file internal/pluginrt/pluginrt.go 70-85
@file docs/subsystems/plugin-runtime.md 295-300

@note 「UI 里的插件」在 magpie 里有两个来源，混在一起读必乱：①**内置插件**（`internal/pluginrt`）——是 magpie 自己的代码，按 Manifest 注册，可以把页面、样式、文案放进窗口，**和 app.js 在同一个作用域里跑，没有沙箱**；②**社区插件页面**（`plugin.Window` 读 `package.json` 的 `magpie.page`）——是第三方代码，跑在 `sandbox="allow-scripts"` 的 iframe 里，只能通过 postMessage 跟窗口说话。`page.go` 的 `WindowSpec.Hooks` 注释还提醒一件事：同一个包的**请求钩子**跑在页面沙箱之外，「they can read local files whatever its Reads are」——页面安全不等于插件安全。另外 `plugin-runtime.md` 明说 P5 的页面和面板**不启动 Bun 宿主**，纯前端插件不需要运行时。
@learn 同一个产品里叫「插件」的东西可能有两套生命周期、两套安全模型；先分清，再读细节。
@habit 遇到「插件页面」这种词，先问：这是内置的还是第三方的？跑在哪个进程、哪个作用域？

## 15. UI 插件（二）：内置插件页面的内核 kernel.js

@file internal/gui/assets/kernel.js 1-18
@file internal/gui/assets/kernel.js 20-58
@file internal/gui/assets/kernel.js 60-125
@file internal/gui/assets/kernel.js 226-274
@file internal/gui/assets/index.html 782-803
@file internal/gui/builtins_test.go 243-295
@file internal/pluginrt/pluginrt.go 216-252

@note 内置插件的页面不是 iframe，而是**直接插进 DOM 的 `<main class="view">`**：`magpie.plugin(id, setup)` 注册，`ctx.slots.add("page", {key, html, mount, open, …})` 把一个页面塞到 `index.html` 的 `<template data-slot="page">` 前面。`magpie.start()`（app.js 装配完后调用）统一 mount；之后窗口通过 `magpie.call(key, hook, …)` 调它的钩子（`open`/`refresh`/`reload`/`leave`/`relang`…）。**错误边界**在 `run()` 里：钩子抛异常或 promise 失败，只把这一页换成「This page stopped working / Try again」卡片，别的页面照常。`ui` 是画界面用的 kit（`el`/`button`/`toggle`/`menu`/`row`/`form`），`form` 直接吃 Go 侧 `pluginrt.SchemaOf` 生成的 JSON Schema。加载顺序由 `TestBuiltinClientsLoaded` 钉死：kernel.js → 各插件的 client.js → app.js → 各插件的 page.js → start.js；CSS 必须在 `<head>` 里；所有资源带 `?v=<hash>`。
@learn 「插件」不一定要隔离：可信的内置插件用同作用域 + 错误边界，比 iframe 简单得多，代价是一旦出错影响面更大（所以才要有边界）。
@habit 读前端插件内核，先看三件事：注册点、插槽、错误边界；其余都是细节。

## 16. UI 插件（三）：社区插件页面从 package.json 到 iframe

@file internal/plugin/page.go 34-56
@file internal/gui/pluginpage.go 31-44
@file internal/gui/pluginpage.go 139-222
@file internal/gui/pluginpage.go 247-273
@file internal/plugin/page_test.go 14-72

@note 链路是：`package.json` 的 `magpie.page {title, file, icon}` + `magpie.permissions` → `plugin.Window` 解析成 `PageSpec`（`file` 必须是包内 `.html`，`replaces` 只能替换可替换的内置页，`service` 可指向本地服务，`keepAlive` 可让页面在后台常驻）→ `windowParts()` 给每个页面算一个 `key`（`plugin-<short name>`）和一个 **HMAC token**（`pageToken(spec)`，用本次运行的随机密钥，换一次进程就失效）→ 页面文件从 `/_magpie/plugin/<token>/…` 提供 → 响应头里是 `pagePolicy`：`sandbox allow-scripts`、`default-src 'none'`、`connect-src 'none'`、`frame-src 'none'`、`form-action 'none'`、`base-uri 'none'`，`script-src` 只允许页面自己文件夹下的文件和带哈希的内联脚本。`page_test.go` 把「越界」全测了：`../`、绝对路径、符号链接、非 HTML、别的 token、不存在的文件，全都不给。
@learn 页面沙箱的强度不在 `sandbox` 一个属性，而在「随机 token + 只服务自己文件夹 + CSP 白名单 + frame-ancestors」四件套一起。
@habit 审一个「插件页面」的安全，先看 token 怎么生成、能不能猜到、换进程是否失效。

## 17. UI 插件（四）：窗口侧与页面侧的消息白名单

@file internal/gui/assets/pluginpages.js 1-31
@file internal/gui/assets/pluginpages.js 89-114
@file internal/gui/assets/pluginpages.js 151-224
@file internal/gui/pagebridge.js 1-45
@file internal/gui/pagebridge.js 77-94
@file internal/gui/pluginpage.go 468-485

@note 两侧各有一个文件：窗口侧 `pluginpages.js` 造 iframe（`sandbox="allow-scripts"`、`referrerpolicy="no-referrer"`、`allow=""`，`src` 指向带 token 的地址），页面侧 `pagebridge.js` 是页面唯一能用的 API。消息规则很硬：窗口只接**自己那个 frame** 发来的消息（`ev.source === frame.contentWindow`），并且消息必须带 `magpie: 1` 和字符串 `method`；能问的方法只有白名单里的几个——`hello`（拿主题/语言/上下文）、`theme`、`options.get`/`options.set`（**写**由服务端限流，每个插件每秒最多一次，因为每次写都可能重启宿主）、`read`（只能读包声明过的 `usage:summary`/`usage:day`/`providers:list`，而且**服务端会再查一次**）、`plugin.open`、`asset`、`text.copy`/`image.copy`/`image.save`。页面自己访问网络被 CSP 的 `connect-src 'none'` 挡住；想碰 magpie 的 `/api` 会被 `apiFramed` 挡（`Origin: null`、`Sec-Fetch-Dest` 是 frame、跨站子资源，一律拒），因为桌面窗口的 `/api` 没有 key，这道检查就是它的门。
@learn 「iframe + postMessage」的安全性取决于接收端有多严格：只认自己的 frame、只认白名单方法、参数再校验一次——三步缺一不可。
@habit 读 postMessage 代码，先看 `addEventListener` 里有没有校验 `ev.source` 和消息形状；没有的话，任何页面都能指挥窗口。

## 18. 一个社区插件页面的端到端：panels / replaces / actions / service

@file internal/gui/pluginpage.go 491-521
@file internal/gui/assets/pluginpages.js 355-377
@file internal/gui/assets/pluginpages.js 425-474
@file internal/gui/pageservice.go 17-40
@file internal/gui/testdata/page-plugin/package.json 1-9

@note 除了「独立页面」，同一个 manifest 还能给插件四种入口：①**panel**——把 HTML 塞进 magpie 自己的页面（Agents 末尾、Usage 末尾、Settings 的 Plugins 页签、provider 编辑器），每个 panel 有自己的 token，iframe 同样沙箱化，高度由页面通过 `size` 消息上报（上限 2400px）；②**replaces**——顶替一个可替换的内置页（sessions/library/routing/usage），侧栏顺序由用户拖拽决定并写进 settings；③**actions**——在 provider/agent 行菜单里加一项，点了打开插件页面并告诉它 `{id, provider|agent}`；④**service**——页面背后可以有一个跑在 `127.0.0.1` 的本地 HTTP 服务；在 `magpie web`（浏览器访问另一台机器）里，`/api/plugin-pages` 会给页面一个经服务器转发的 `service` 地址，否则 127.0.0.1 指的是浏览器那台机器。`internal/gui/testdata/page-plugin` 是一个最小示例（`magpie-usage-glance`，只声明了 `usage:summary` 一个读权限）。
@learn 一个插件 manifest 的设计，往往比插件代码更能说明「作者想让插件能做什么」；把入口类型列全，就得到了能力面。
@habit 读插件系统，先画一张「manifest 字段 → 运行时入口」的表；字段和入口对不上的地方，通常是历史遗留或安全边界。

## 19. 验证地图与文档分工

@file docs/subsystems/plugin-runtime.md 525-579
@file internal/gui/pluginpage_test.go 99-154
@file internal/testenv/bun.go 11-14
@file internal/plugin/bunupdate_test.go 127-131

@note 验证分三层：①**Bun 这条线**——`go test ./internal/plugin/ -run 'Bun|Host'`（`bunready_test.go`、`bunupdate_test.go`、`bunmusl_test.go`、`bunload_test.go`、`bunname_test.go`、`bun_storage_test.go`、`systemca_bun_test.go`），版本同步由两道锁保证：`testenv.MinBun`（`internal/testenv/bun.go:14`）和 `TestMinBunIsBunVersion`（`testenv.MinBun != BunVersion` 直接失败），CI 的 `bun-version: 1.4.2` 也要一起改；②**内置插件页面**——`TestBuiltinClientsLoaded` 管加载顺序，`TestWindowPanels`/`TestWindowActions` 管 manifest 解析，`plugin-page.test.cjs` 等在 Chromium/WebKit 两种引擎、四种语言、1100/420 两个宽度下跑；③**社区插件页面**——`TestPluginPageServedShutIn`（CSP 与越界）、`TestPluginPageReadsWhatItDeclared`（读权限）、`TestPluginPageNoAPI`（`apiFramed`）、`TestPluginPageStartsItsHost`、`TestPluginPageService*`、`TestPluginPageFramedRefusal`。`plugin-runtime.md` 的验证小节按 P0–P6 列出了每一层的命令，照着跑即可。
@learn 一个功能横跨 Go、Bun、浏览器三层时，验证也要分层：每层有独立的可执行命令，别指望一个端到端测试覆盖所有。
@habit 接手一个跨层功能，先把「哪一层用什么命令验证」写成一张表；出问题时按层缩小范围，比从头 debug 快得多。
