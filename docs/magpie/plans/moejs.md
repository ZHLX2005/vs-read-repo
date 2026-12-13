---
vsr: 1
kind: plan
id: magpie-moejs
title: magpie 怎么用 github.com/MoeForge/moejs：编译、装钩子、跑脚本
repo: magpie
created: 2026-12-13
---

# magpie 怎么用 github.com/MoeForge/moejs

> 仓库 yetone/magpie（Go + JavaScript），锚定 HEAD 6a9b0c26（2026-12-13）。路径相对仓库根目录。
> 一句话答案：**moejs 是 magpie 进程内的 JavaScript 引擎**，magpie 只把它用在三件「必须快、
> 又必须是 JS」的事上——网关中间件、agent 插件、以及 `run_code` 脚本；插件代码永远不编进
> magpie 的二进制，而是编译成一个 `*moejs.Module`，再在若干个 `*moejs.Runtime` 里执行。
>
> 顺序设计：先给结论与依赖形状 → 为什么不是 Bun → 唯一的编译入口 → 中间件这条主线的
> 装载/调用/超时/回收/ctx → 流式事件 → agent 插件 → 另一个进程里的脚本 → 沙箱面 →
> 引擎的线程契约如何反过来改了网关 → 验证。

## 1. 先给结论：一个引擎，四处调用，全在进程内

@file go.mod 1-6
@file internal/jsmod/jsmod.go 1-5
@file internal/middleware/middleware.go 1-14
@file internal/agentplug/agentplug.go 1-19
@file internal/coderun/script.go 1-14

@note 四处调用各有各的注释，但说的是同一件事：`internal/jsmod` 是**唯一的编译入口**（「compiles a plugin's JavaScript module for moejs」），`internal/middleware` 在网关自己的进程里跑中间件，`internal/agentplug` 在同一个进程里跑 agent 插件，`internal/coderun` 则把脚本放进**另一个进程**（`magpie run-code-helper`）——因为它要能被整体杀掉。前三处共用 `jsmod`；第四处自己 `CompileScript`。注意 `jsmod` 的注释把调用方点名了：「gateway middleware (internal/middleware) and agents (internal/agentplug)」。
@learn 读一个第三方库的用法，先数「谁 import 了它」；四个 import 点就是四个用法面，比读库文档快得多。
@habit 看到同一个库既在进程内又在子进程里用，先问「为什么这一处要另起进程」——那通常是隔离需求，不是性能需求。

## 2. 依赖的形状：一行 require、一个间接依赖、一份编进二进制的 notices

@file go.mod 37-39
@file main.go 18-23
@file main_test.go 9-35

@note `go.mod` 里 moejs 是**直接依赖**（第 6 行 `github.com/MoeForge/moejs v0.1.0`），而 `moego`（moejs 自己的 Base64 依赖）只以 `// indirect` 出现——说明 magpie 的代码从不直接碰 moego。真正不寻常的是 `main.go` 与 `main_test.go`：moejs 把 Intl 的 CLDR / Unicode / ICU / V8 数据编进每一个引用它的二进制，并要求程序携带它的 notices 第 1–4 节；magpie 于是用 `go:embed THIRD_PARTY_NOTICES` 把这份文本塞进二进制，再用 `TestNoticesFollowMoejs` 把文本和 `go.mod` 里的版本号钉在一起——升级 moejs 而忘了换 notices，测试直接红。
@learn 有些依赖的代价不在 API 上，而在「编进二进制的数据」和「法务义务」上；`go:embed` + 一个测试是最省事的钉法。
@habit 加一个会往二进制里塞数据的依赖时，顺手写一个「版本 ↔ 随包文本」的一致性测试。

## 3. 为什么不用 Bun：仓库自己写下的那句「一微秒 vs 几十微秒」

@file docs/subsystems/gateway-middleware.md 3
@file docs/reference.md 1769-1775
@file site/public/docs/plugins.html 899-905

@note 三处说法一致，且都只给了一个理由：中间件坐在**每一个请求和每一个流式事件**上，一个事件的钩子约一微秒，而「a round trip to Bun would cost tens」——一次回复要流几千个事件，往返一次就输光了。文档同时列出了 moejs 这边的限制：**没有定时器、没有 `fetch`、没有 Node API，import 只能是旁边的文件**。要注意仓库里**没有**「moejs 比 Sobek / goja / quickjs 快」这类比较，也没有解释为什么选 moejs 而不是别的纯 Go 引擎；能引用的只有「在进程内 + 够快」这两条。
@learn 一个选型理由如果只写了一句话，就只引用那一句话；别把引擎 README 的 benchmark 当成 magpie 的理由。
@habit 写「为什么用 X」时，把「文档明说的」「结构逼出来的」「反例」分开列，可信度不同。

## 4. 编译入口只有一个：jsmod.Compile + moejs.Link

@file internal/jsmod/jsmod.go 16-56
@file internal/middleware/middleware.go 197-212
@file internal/agentplug/agentplug.go 461-465

@note 所有插件模块都从这里过：先 `moejs.Compile(file, src)` 编译入口，再 `moejs.Link(entry, resolver)` 把 `import` 链接起来。resolver 的规则很硬——只接受 `./` 与 `../`，别的 specifier 直接报错并提示「bundle packages into it」；解析出的路径必须落在 `root` 之内，否则「is outside the plugin」。原因是这里**没有 node_modules**：插件要用的 npm 包必须自己打包进文件。两个调用方都套了一层 `plugin.OnPath(...)`：用户自己的插件如果文件读不出来（比如网络盘掉了），就用上一次编译好的模块，而不是让整个中间件列表消失。
@learn 「没有 node_modules」不是缺陷而是设计：它把依赖解析从运行时挪到了发布时，代价是插件作者要打包。
@habit 读「加载插件」的代码，先看它的 import resolver 允许什么；允许什么，就是插件的依赖边界。

## 5. 中间件怎么装：一个 Module、一个 pool、每请求一个 Runtime

@file internal/middleware/middleware.go 67-97
@file internal/middleware/middleware.go 245-304
@file internal/middleware/run.go 55-79

@note 结构分三层：`mw` 是**编译好的一个中间件**（`mod *moejs.Module` + 五个 `moejs.Hook` + 一个 `sync.Pool`）；`inst` 是**一个运行时**（`rt *moejs.Runtime` + 一个 `time.Timer` + 一个 `done` 通道）；`Run` 是**一个请求**（每个中间件一个 `inst`、一个 `ctx`、一个 `out` 标记）。`newInst` 里三件事按顺序做：`moejs.NewRuntime(moejs.Options{})`（默认选项：内建对象全进程共享且冻结、没有 Importer、`eval` 有默认长度上限）、`SetGlobal("console", …)`、`Load(m.mod)`——加载本身也有 `loadLimit`。`Run.acquire` 才真正从 pool 取运行时，并把 `ctx` 造出来。
@learn 「一个 Module + N 个 Runtime」是这个引擎的基本用法：Module 不可变、可被多个 runtime 并发加载；Runtime 有独立全局环境，只能一个 goroutine 用。
@habit 看到 `sync.Pool` + 第三方运行时，先找「放回去之前做了什么清理」——那决定了池子会不会漏内存。

## 6. 什么时候重新加载：stamp 与「每秒看一次」

@file internal/middleware/middleware.go 99-116
@file internal/middleware/middleware.go 118-142
@file internal/middleware/middleware.go 169-195

@note `set` 是「此刻生效的一批中间件」，`stamp` 是 `plugins.json` 的指纹加上每个中间件文件的 `ModTime + Size`。`current()` 每秒最多真正比对一次（`nextCheck` 的 CAS），指纹没变就直接返回旧 `set`；变了才 `load()`：逐个 `compile`，失败的不进 `list`，只记进 `errs`（「why it didn't load」）。所以**一个中间件写错了不会拖垮其他中间件**，只会在 Plugins 页面上显示一行错误。
@learn 热更新最省事的实现是「指纹 + 节流比对 + 整体替换」，而不是给每个文件挂 watcher。
@habit 读热加载代码，先找「指纹由什么组成」；漏掉一个输入，就会漏掉一类更新。

## 7. 找一个钩子：`mod.Hook` 的两种写法

@file internal/middleware/middleware.go 358-371
@file internal/middleware/points.go 140-159

@note `hook(name)` 先试 `mod.Hook(name)`（具名导出），再试 `mod.Hook("default", name)`（默认导出上的成员），两次都要用 `rt.Has(h)` 确认它真的是函数。`member(n)` 是同一套逻辑的三层版本，给 `strategies.<name>` 与 `strategies.<name>.order` 用。`compile` 最后还有一道闸：五个钩子、`strategies`、`onUsage` 一个都没有，就直接报「exports none of …」——空模块不算中间件。
@learn 「导出形状」是 JS 插件最常见的兼容问题；一个 `hook()` 帮助函数把两种写法收敛掉，比在每个调用点判断便宜。
@habit 读插件加载器，先看它接受哪几种导出形状，再看它怎么拒绝空插件。

## 8. 调一次钩子：JSON 进、JSON 出、Promise 当场结算

@file internal/middleware/run.go 236-277
@file internal/middleware/middleware.go 336-356

@note `apply` 的流程是固定的：`ParseJSON(data)` 把请求体读进运行时 → `in.call(h, limit, v, ctx)` → `AppendJSON(nil, res)` 把结果写回字节。返回值的三种形状各有含义：`undefined` 表示「不改」（返回 nil）、`null` 表示「丢掉」（`errDropped`）、对象才是新内容；别的类型直接报错。`call` 里还有一层：`moejs.PromiseResult` 把 async 钩子的 promise 当场结算——因为裸运行时**没有定时器**，没有东西可等，所以 promise 在 `Call` 返回时必然已结算；真没结算就报「returned a promise that never settled」。
@learn 「undefined = 不改、null = 丢掉」这种三态约定，比返回一个 `{changed: bool}` 更贴近 JS 的习惯，但必须写进文档，否则调用方一定会猜错。
@habit 读跨语言调用，先把「返回值有哪几种形状、每种什么意思」列成表。

## 9. 超时怎么停：Interrupt 与 disarm 的时序（#3742）

@file internal/middleware/middleware.go 58-65
@file internal/middleware/middleware.go 306-335
@file internal/middleware/late_interrupt_test.go 12-24

@note 四个上限：`requestLimit` 15s（onRequest/onProvider/onAccount）、`responseLimit` 5s（整条回复）、`eventLimit` 1s（单个流事件）、`loadLimit` 15s。它们都是**墙钟**，注释解释了为什么给得这么宽：机器忙时钩子还要排队等 CPU，被截断的钩子会让上游的 prompt cache 整个失效。实现是 `arm` 起一个 `time.Timer`，到点 `rt.Interrupt(errTimeout)`；`disarm` 的关键在于 `timer.Stop()` **不等**已经跑起来的回调，所以它要 `<-in.done` 等回调说完「我到底开没开枪」，再 `ClearInterrupt()`——否则那颗迟到的中断会打到下一个调用上（#3742，`TestLateInterruptSparesTheNextCall` 专门复现这个时序）。
@learn 用「定时器 + 中断」实现超时，最难的从来不是中断，而是**中断和下一次调用之间的竞态**。
@habit 看到 `Stop()` 之后还有等待，先问「它在等谁、等不到会怎样」；这里等的是「中断有没有落地」。

## 10. 超时之后：坐出本请求，而不是每个事件都再试一次

@file internal/middleware/run.go 108-142
@file internal/middleware/run.go 169-191
@file internal/middleware/busy_test.go 56-100

@note 一个中间件在本请求里超时一次，`r.out[i]` 就置位：本请求剩下的钩子和事件**都不再问它**，输入按原样继续（fail open）。这个设计有明确的算术理由：一次回复有几千个事件，如果每个事件都重新加载、重新等 15 秒，一个坏插件就能把一个请求拖成几小时。`acquire` 里对「加载超时」做了同样处理。
@learn 「失败开放」不只是「出错就放过」，还要规定**出错之后本请求内还试不试**；不规定，重试风暴会自己长出来。
@habit 读容错代码，把「失败策略」和「失败后的状态」分开看：前者是 fail open/closed，后者是坐出、降级还是重排队。

## 11. 内存怎么还：ReleaseCallData 的时机（#3383）

@file internal/middleware/run.go 94-106
@file internal/middleware/middleware.go 300-304
@file internal/middleware/middleware_test.go 496-529

@note 运行时是「本请求的」，一直到回复流完才还回池子；一条长回复可能几分钟，期间它一直攥着请求体（注释给了实测：7MB 的 body 占约 10MB）。所以 `letGo()` 在 `Request`/`Tried`/`Account` 结束时调 `rt.ReleaseCallData()`：把「钩子看到的输入和它造出来的东西」放掉，但 `ctx` 和 `ctx.state` 留着——因为后面的 `onEvent` 还要读它。放回池子时（`put`）再放一次。注释还专门说「不在每个 onEvent 之后放」：事件很小，而钩子一次回复要跑上千次。
@learn 「什么时候释放」比「释放什么」更难：放早了后续钩子读不到，放晚了长连接一直占着内存。
@habit 读池化代码，把「借出 → 中途瘦身 → 归还」三个阶段画出来，每一阶段列出还活着的东西。

## 12. `ctx` 是造出来的：Info + options + state + reject

@file internal/middleware/run.go 108-162
@file internal/middleware/account.go 23-93

@note `ctx` 不是传进去的，是拼出来的一段 JSON：`Info`（协议/模型/是否流式/路径/agent/caller）去掉收尾的 `}`，接上 `"options":<插件的 options>` 与 `"state":{}`，再 `ParseJSON`。然后 `realm.SetV` 往这个对象上挂一个 Go 函数 `reject(status, message)`——插件调 `ctx.reject(403, "…")`，`Run.reject` 就记下这次拒绝，`Request` 看到 `r.rejected != nil` 就提前返回。`onAccount` 另有一个 `ctx.account`（只有 ref，没有邮箱/登录/id），`onProvider` 有 `ctx.provider`，`onResponse` 有 `ctx.status`——都是同一个 `ctx` 对象上换字段。
@learn 「给 JS 的上下文对象」通常是「一段 JSON + 几个 Go 函数」；函数是能力，JSON 是数据，分开想就清楚了。
@habit 读宿主注入的 ctx，先列「哪些字段是数据、哪些是函数」，函数就是插件能反过来影响宿主的口子。

## 13. 流式事件：`onEvent` 真的在每个 SSE 事件上被调用

@file internal/middleware/run.go 279-296
@file internal/middleware/run.go 427-457
@file internal/gateway/middleware.go 18-24

@note `Wrap` 把 `http.ResponseWriter` 包一层，按 `Content-Type` 判三种模式：SSE 流、整段 JSON、原样放行；只有在**有中间件声明了对应钩子**时才真的包装（没有 `onEvent` 就 `asIs`）。`Write` 里按空行切事件，`splitEvent` 找出唯一一行 `data:` 且以 `{` 开头的 JSON；`event()` 逐个中间件调 `onEvent`，全都没改就把原始字节原样写出去（避免重新序列化带来的差异）。注释还记了一个坑：`": keepalive"` 注释行要**立刻**转发，不能等下一个事件，否则代理会以为连接死了（#2402）。这里就是第 3 步那句「一微秒」真正兑现的地方。
@learn 「流式中间件」的性能预算不在钩子本身，而在「没改的时候能不能原样透传」。
@habit 读流式改写代码，先找「没有变化」的那条快速路径；它决定了这个中间件能不能默认开着。

## 14. 第二类用法：agent 插件，一个 agent 一个 runtime

@file internal/agentplug/agentplug.go 320-340
@file internal/agentplug/agentplug.go 799-836
@file internal/agentplug/agentplug.go 873-898
@file internal/agentplug/limit_test.go 12-20

@note 与中间件不同，agent 插件**不池化**：每个 agent 一个 `rt`、一把 `mu`，因为 `connect` 要读它自己上次写下的东西，天然是有状态的。`call` 的流程是 `FromGo(in)` → `Call(hook, arg)` → `PromiseResult` → `AppendJSON`，每个 agent 的 `connect` 与 `own` 各 1 秒（`connectLimit`/`loadLimit`）。`limit()` 是第 9 步那套时序的另一个版本，注释把坑写得很直白：moejs 会把「没有代码在跑时落下的中断」留给**下一次调用**，于是那一次没超时的 `connect` 也会失败（#3727，`TestLimitRunsOutAsTheCallEnds`）。
@learn 同一个引擎、同一类超时问题，在「池化」和「有状态」两种宿主里要写两遍不同的时序代码——别指望抽一个通用 helper 就完事。
@habit 看到两处几乎一样的 `Interrupt`/`ClearInterrupt`，先确认它们的并发前提是否相同，再决定要不要合并。

## 15. 第三类用法：`run_code` 与浏览器脚本，另一个进程里的 moejs

@file internal/gateway/hub_code.go 18-28
@file internal/coderun/script.go 107-114
@file internal/coderun/helper.go 17-40
@file internal/coderun/helper.go 155-175

@note `run_code` 的脚本是「一个 async 函数的函数体」，跑在 `magpie run-code-helper` 这个隐藏子命令里（`cli.Main` 第一件事就分流过去）。为什么另起进程，注释说得很清楚：moejs 能在内建函数（Go 写的）里按时中断、按内存上限停止，但一个漏检查的内建函数会一直跑到结束——在 magpie 自己的进程里，那就是把 magpie 的内存或一个核带走。所以脚本进程可以被整体杀掉：网关在 `Wait + grace` 后 kill，脚本自己的堆监视器超限时 `os.Exit(3)`。
@learn 「同一个引擎，两个进程」的分界线通常是：这段代码**能不能被信任到不会拖垮宿主**。
@habit 读「另起进程」的设计，先找它换来了什么（这里是「可以被杀」），再找它付出了什么（这里是「工具调用要跨进程往返」）。

## 16. 脚本的沙箱面：只有标准库和宿主装上去的那几个全局

@file internal/coderun/script.go 116-142
@file internal/coderun/script.go 152-207
@file internal/coderun/script.go 290-330
@file internal/coderun/script.go 412-450

@note 运行时的选项是 `MutableIntrinsics: true`（脚本可以改自己的内建对象，反正只影响它自己）、`MaxDynamicSource: -1`（`eval`/`Function` 不限长，因为技能代码要动态编译）、`MemoryLimit`（脚本的内存上限）。宿主装上去的全局只有四类：`console`（五个方法都进日志，超出 `Max` 的部分丢弃）、`tools`（一个 Proxy，取不到的名字就当成「问路由器」）、`skills`（每个技能的 `code.js` 按需编译）、`args`。脚本本身用 `CompileScript` + `RunScript` 跑，结束靠 `__magpieDone`/`__magpieFail` 两个全局回调；工具调用返回的 promise 由宿主在**同一个 goroutine** 上结算，因为运行时只能一个 goroutine 用。
@learn 「沙箱」在纯 Go 引擎里不是权限系统，而是「你只装了这些全局」；没装 `fetch`/`fs`/`setTimeout`，脚本就没有这些能力。
@habit 读嵌入式脚本宿主，先把「装了哪些全局」列全，那张表就是它能做的事的上限。

## 17. 引擎的线程契约，反过来改了网关（#3695）

@file internal/gateway/middleware.go 160-167
@file internal/gateway/middleware_test.go 188-192

@note 引擎的规则是「一个 Runtime 同一时间只能被一个 goroutine 用，只有 `Interrupt`/`ClearInterrupt` 例外」。这条规则直接写进了网关：`Run` 本身没有锁，靠「一个请求一个 runtime」来保证；但 magpie 自己的请求（标题、分类器、搜索/视觉替身）会**借用**这个请求的上下文去问模型，如果它们也走中间件，就会有多个 goroutine 同时用一个 runtime——#3695 的事故就是 `concurrent map read and map write` 直接把网关打挂。修法是 `ownAsk`：magpie 自己的请求把中间件从 ctx 上摘掉。
@learn 第三方运行时的线程契约会沿着调用链一路上浮，最后变成你自己架构里的约束；把它写在最显眼的地方，比事后加锁便宜。
@habit 用「只能单 goroutine」的组件时，先画清楚「谁拥有它、什么时候借出去」；借出去的地方就是事故点。

## 18. 验证地图：一条命令一层

@file docs/subsystems/plugin-runtime.md 234-243
@file internal/middleware/points_test.go 330-343
@file internal/gateway/hub_code_test.go 252-264
@file internal/coderun/helper_test.go 36-55

@note 四层各有各的命令：①**中间件**——`go test ./internal/middleware/`（`TestLateInterruptSparesTheNextCall` 管中断时序、`TestOutOfTimeSitsOutTheRequest` 管坐出、`TestStreamKeepaliveNotHeld` 管注释行、`TestPointsHaveNoNetwork` 管「策略里没有网络」）；②**agent 插件**——`go test ./internal/agentplug/`（`TestLimitRunsOutAsTheCallEnds`、`TestLimitStopsAModuleStillRunning`）；③**run_code**——`go test ./internal/gateway/ -run 'HubCode'` 与 `go test ./internal/coderun/`（后者把测试二进制自己当 helper，用 `MAGPIE_CODERUN_STAND_IN` 模拟「堆超限时被杀」）；④**跨层**——`go test ./internal/gateway/` 整个包，`TestImagesDescribedWithoutTheAgentsMiddleware` 复现 #3695。另外 `go test .`（仓库根）跑 `TestNoticesFollowMoejs`，把 notices 钉在 `go.mod` 的版本上。
@learn 一个引擎被四个包使用时，测试也必然是四层；「哪一层用什么命令」写成表，出问题时按层缩小范围。
@habit 接手跨层功能，先跑一遍最外层的测试，再逐层往里跑；反过来会把时间花在定位「到底是哪一层」上。
