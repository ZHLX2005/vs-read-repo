---
vsr: 1
kind: plan
id: magpie-one-request
title: 一个请求的完整生命周期——加载时做了什么，请求时做了什么
repo: magpie
created: 2026-12-14
---

# 一个请求的完整生命周期——加载时做了什么，请求时做了什么

> 仓库 yetone/magpie，锚定 HEAD 6a9b0c26。这一篇回答用户第三问：**「一个 case，运行时会处理什么，哪些是在程序加载的时候就已经处理了的」**。
> 做法：跟着一次真实的 agent 请求走完，沿途标出**这一步发生在加载期还是请求期**。
> 结论先给：加载期只做「注册与合成」（很轻，毫秒级）；真正耗时的编译、起进程、读文件全部推迟到**第一次需要它的时候**。

## 1. 先看两个时刻的分界

@file main.go 1-28
@file internal/cli/main.go 268-280
@file internal/cli/main.go 402-420
@file internal/cli/main.go 638-650
@note 进程启动：main.go 只做两件事——装 notices、调 cli.Main。cli.Main 先处理几个内部子命令（run-code-helper、tui-helper 等），然后判断这条命令要不要服务页面（servesPages），最后调 startUp()。startUp 里与插件有关的只有两句：pluginrt.Settle() 与 pluginrt.Refresh()。
@learn 加载期要做的事越少越好；先分清「进程启动」与「功能第一次被用到」两个时刻。
@habit 读启动链，先找 main 到「真正干活」之间有几层。

## 2. 加载期（一）：内置插件全部注册

@file plugins/all/all.go 1-20
@file internal/pluginrt/pluginrt.go 138-162
@file internal/pluginrt/pluginrt.go 165-204
@note import 一个包就会执行它的 init。main.go 用 blank import 导入 plugins/all，plugins/all 再 blank import 14 个插件包，于是 14 个 init 依次跑，每个只做一件事：pluginrt.Register(Manifest)。没有 IO、没有起进程、没有编译任何东西——**加载期的注册是纯内存操作**。
@learn 用 init 做注册，可以让「有哪些插件」在 main 之前就确定，而代价几乎为零。
@habit 看到 blank import，去想它触发了什么 init。

## 3. 加载期（二）：Settle 与 Refresh

@file internal/pluginrt/config.go 197-218
@file internal/pluginrt/config.go 334-362
@file internal/pluginrt/config.go 126-196
@note Settle 只碰 plugins.yml：不存在就写一份 preset:all，版本旧就迁移。Refresh 读 plugins.yml → Compose（四层合成）→ 把 on/config 交给 Runtime.Reconcile。Reconcile 会真的 apply 每个开着的插件，也就是执行它们的 Apply 函数——这是加载期唯一「真的干活」的地方，但每个 Apply 都很短（注册一个服务门、一个 observer 之类）。
@learn 「读配置 + 合成 + apply」是加载期的主体；它很快，因为每个插件只登记、不初始化重资源。
@habit 读启动代码，区分「读配置」与「初始化资源」。

## 4. 加载期（三）：窗口与网关各自接线

@file internal/gateway/gateway.go 1086-1100
@file internal/gateway/gateway.go 1126-1140
@file internal/pluginrt/config.go 363-410
@file internal/gui/assets/kernel.js 15-38
@note 服务网关的进程在 ListenAndServe 里逐个接点位：usage.ServeObservers、provider.GateGroups、gwtool.Gate、gwmw.Refresh、gwbudget.Refresh，然后起 pluginrt.KeepFresh（每 5 秒或 1 分钟看一次文件）与 plugin.KeepNoticing（社区插件的变化）。窗口侧则在页面加载时执行 kernel.js，插件脚本注册页面，app.js 准备好后调 magpie.start() 统一 mount。
@learn 「接线」也是加载期的事：点位先挂上，具体插件在不在是运行时才决定。
@habit 读一个启动函数，按「注册了什么 → 谁触发刷新」两列记。

## 5. 加载期（四）：什么被刻意推迟了

@file internal/plugin/host.go 1132-1145
@file internal/plugin/gateway.go 150-174
@file internal/middleware/middleware.go 121-180
@file internal/pluginrt/config.go 363-410
@note 三件重活都不在加载期：
1. **社区插件宿主**：Bun 是「第一次需要时才下载、才启动」，host 由 get()/getLocked() 惰性创建。
2. **JS 中间件**：current() 第一次被调时才 load()，而且之后每秒最多检查一次文件指纹。
3. **agent 插件**：agentplug.List() 第一次被调时才 Compile（每个模块编译一次，之后看文件指纹）。
@learn 惰性初始化的判据是「有没有人真的要用」；把编译/起进程放进第一次调用，冷启动就只剩注册。
@habit 读启动路径时，专门找「第一次」这三个字。

## 6. 请求期（一）：从 HTTP 到 serveAgent

@file internal/gateway/gateway.go 1326-1340
@file internal/gateway/oneport.go 15-25
@file internal/gateway/gateway.go 3270-3280
@file internal/gateway/middleware.go 25-100
@note 请求进来先过一串中间件（lanGuard、corsGuard、keyLimited…），再按路由分发。**agent 的请求**最终都汇到 serveAgent；magpie 自己的请求（标题、压缩、分类器）在上面就被拦掉了，不会进这条链。serveAgent 是「请求期」的真正起点。
@learn 一个网关里「谁算 agent 的请求」是一个明确的分界；magpie 自己的请求绕开插件链。
@habit 读网关先找「哪几个入口会进插件链」。

## 7. 请求期（二）：serveAgent 的前置处理

@file internal/gateway/conversations.go 24-45
@file internal/gateway/conversations.go 61-80
@file internal/gateway/prev_response.go 430-450
@file internal/gateway/tool_loop.go 68-89
@file internal/gateway/middleware.go 174-200
@note serveAgent 在调插件之前先做四件事：建网关会话（withGatewaySession）、可选记录会话（recordConversation）、把「续写上一轮」的请求补全（previousResponse）、拦一下工具循环（toolLoopGuard）。然后是 gatewayHooks：如果 plugins.json 里有异步请求钩子（magpie.hooks），先交给 Bun 跑；没有就原样返回。
@learn 插件链不是第一步；鉴权、会话、请求补全都在它之前。
@habit 读请求链，把「插件之前」与「插件之中」分开列。

## 8. 请求期（三）：中间件链的三段

@file internal/gateway/middleware.go 55-100
@file internal/middleware/run.go 72-99
@file internal/middleware/run.go 169-198
@file internal/middleware/run.go 199-236
@note gwmw.AgentsWanted 拿到当前注册的 agent 中间件（没有就触发一次 Refresh）。每个中间件 `Begin(info)` 得到一个 Run，然后：
- `Run.Request(body)`：onRequest 依次改请求体，可以 ctx.reject 拒绝；
- `Run.Wrap(w)`：包住回复，onEvent 逐事件、onResponse 整包；
- 在网关每次「试一个 provider」时，`triedOn` 调 onProvider，`accountSkipped` 调 onAccount。
@learn 一个中间件在请求里出现三次：改请求、按 provider 再改、包回复。
@habit 读中间件接口，先数它有几个调用点。

## 9. 请求期（四）：一个钩子真正怎么跑

@file internal/middleware/middleware.go 293-304
@file internal/middleware/middleware.go 263-291
@file internal/middleware/middleware.go 306-336
@file internal/middleware/middleware.go 337-356
@file internal/middleware/run.go 110-140
@note 每个中间件有一个 `sync.Pool`。请求来了 `get()`：池里有就复用，没有就 `newInst()`（`moejs.NewRuntime` + 装 console + `Load`，加载本身有 15 秒上限）。拿到运行时后 `acquire` 拼出 ctx（Info + options + 空 state + reject 函数）。调用是 `arm(limit)` → `rt.Call` → `disarm()`；`disarm` 若发现定时器已经开火，会等它说完再 `ClearInterrupt`——防止迟到的中断打到下一个调用（#3742）。返回的 promise 当场结算（裸运行时没有东西可等）。
@learn 「池 + 超时 + 中断清理」是热路径上跑第三方代码的最小骨架。
@habit 读热路径代码，先找池、超时、错误隔离三件事。

## 10. 请求期（五）：回复怎么被逐事件处理

@file internal/middleware/run.go 282-318
@file internal/middleware/run.go 320-360
@file internal/middleware/run.go 355-400
@note `Wrap` 先看有没有中间件声明 onEvent/onResponse，都没有就返回原 writer（零成本）。有的话按 Content-Encoding、Content-Type、首字节判三种模式：asIs（原样）、stream（按空行切事件）、whole（整包缓冲）。stream 模式下注释行（`: keepalive`）立刻转发；每个事件的 `data:` 若是 JSON 对象，就交给 onEvent；**全都没改就写原始字节**——这是性能预算真正兑现的地方。
@learn 流式处理的性能关键是「没改就不重新序列化」。
@habit 读流式代理，先找它怎么切帧、怎么判断「没改」。

## 11. 请求期（六）：收尾

@file internal/middleware/run.go 82-99
@file internal/middleware/run.go 100-109
@file internal/gateway/middleware.go 25-100
@note 请求结束调 `run.End()`：每个借出的运行时 `put()` 回池，归还前 `ReleaseCallData()` 放掉请求体（长回复可能几分钟，不放开会一直攥着几 MB）。`letGo()` 在 onRequest/onProvider/onAccount 返回时就先放一次，但保留 ctx.state，因为后面 onEvent 还要读。
@learn 「什么时候放掉大对象」要单独设计：放早了后面要用，放晚了内存峰值高。
@habit 读长生命周期对象，先找它在哪里被释放。

## 12. 一张时间线

@file internal/pluginrt/pluginrt.go 138-162
@file internal/pluginrt/config.go 334-362
@file internal/plugin/host.go 1132-1145
@file internal/middleware/middleware.go 121-180
@file internal/gateway/middleware.go 25-100
@note 加载期：14 个 init 注册 → Settle/Refresh → Reconcile apply → 网关接线（observers/gate/tool/budget/KeepFresh/KeepNoticing）→ 窗口 kernel.js 注册页面 → app.js 调 start()。请求期：HTTP 中间件 → serveAgent → 会话/记录/补全/工具循环 → gatewayHooks（Bun，可选）→ 中间件 Request → serve（试 provider 时 Tried/Account）→ Wrap（流式或整包）→ End。
@learn 把「加载期」与「请求期」画成一条时间线，才能回答「哪些是程序加载时就处理好的」。
@habit 收尾用时间线，比再写一段话有用。

## 13. 怎么验证这条链

@file internal/middleware/middleware.go 200-243
@file internal/middleware/middleware_test.go 1-19
@file internal/pluginrt/pluginrt_test.go 94-142
@note 验证方法：`go test ./internal/middleware/` 覆盖池化、超时、中断时序；`go test ./internal/pluginrt/` 覆盖生命周期与边界；`go test ./internal/gateway/ -run Middleware` 覆盖接线。读代码时用「加载期 / 请求期」两栏做笔记，任何一步归不进去，就说明还没读懂。
@learn 用测试当验收，比凭记忆复述可靠。
@habit 读完一条链，去它的测试里找作者认为最重要的不变量。
