---
vsr: 1
kind: reading
id: magpie-one-request-analysis
title: 一个请求的完整生命周期（源码解析）
created: 2026-12-14
---

# 一个请求的完整生命周期（源码解析）

> 对象：yetone/magpie，HEAD 6a9b0c26。这份是 `plans/04-one-request.md` 的配套解析。
> 一句话：**加载期只做「注册 + 读配置 + 接线」，一切重活（编译 JS、下载 Bun、起子进程、读插件文件）都推迟到第一次真的要用。**

## 1. 两个时刻

@file main.go 1-28
@file internal/cli/main.go 268-280
@file internal/cli/main.go 402-420
@file internal/cli/main.go 638-650

```
main()                          ← 装 notices，调 cli.Main
  cli.Main(version)             ← 先分流内部子命令（run-code-helper / tui-helper / …）
    plugin.ServePages(...)      ← 本进程要不要服务插件页面
    startUp()                   ← 与插件有关的只有 Settle + Refresh
    run(args)                   ← 才进入真正的命令（app / serve / tui / web / …）
```

`startUp` 是一个 var（测试可以替换它），里面与插件有关的两句是：

```go
pluginrt.Settle()   // plugins.yml 迁移
pluginrt.Refresh()  // 读配置 → Compose → Reconcile
```

**注意 `startUp` 在 `Main` 里对所有命令都调用**（`internal/cli/main.go:643`），不只是服务网关的命令。所以「加载期」对 `magpie ls` 这种命令也会发生——但因为它很轻，代价可以忽略。

## 2. 加载期（一）：14 个 init

@file plugins/all/all.go 1-20
@file internal/pluginrt/pluginrt.go 138-162

`main.go` 的 `import _ ".../plugins/all"` 触发 `plugins/all` 的 init，后者 14 个 blank import 又触发 14 个插件包的 init。每个 init 只做一件事：

```go
pluginrt.Register(pluginrt.Manifest{ID: "groups", …})
```

`Register` 做的是：检查 ID 非空、不重复；若有 `Settings`，反射出 schema 并合并进 `Defaults`；写进 `registry` map。**没有 IO、没有 goroutine、没有编译。**

## 3. 加载期（二）：Settle 与 Refresh

@file internal/pluginrt/config.go 197-218
@file internal/pluginrt/config.go 334-362
@file internal/pluginrt/config.go 126-196

`Settle`：plugins.yml 不存在 → 写 `preset: all`；`settled` 低于当前 → 迁移（Essentials 升 All，保留用户行）。只碰一个文件。

`Refresh`：`Load()` → `Compose()`（四层合成）→ 组装 `on map[string]bool` 与 `config map[string]map[string]any` → `def.Reconcile(on, config)`。

`Reconcile` 会真的执行每个开着的插件的 `Apply`。这是加载期唯一「真的干活」的地方，但每个 Apply 都很短——注册一个服务门（`provider.ServeGroups`）、一个 observer（`usage.Observe`）、几个策略（`routes.Register`）。

## 4. 加载期（三）：网关接线

@file internal/gateway/gateway.go 1086-1100
@file internal/gateway/gateway.go 1126-1140
@file internal/pluginrt/config.go 363-410

`ListenAndServe` 里的顺序（只列与插件有关的）：

1. `usage.ServeObservers()`：启动所有 observer。
2. `provider.GateGroups(refresh)`：用户路由组只在 groups 插件 on 时被列/路由。
3. `gwtool.Gate()`：标记「本进程服务网关」。
4. `gwmw.Refresh(refresh)`：脱敏需要时触发刷新。
5. `gwbudget.Refresh(refresh)`：额度需要时触发刷新。
6. `bg.Go("pluginrt.KeepFresh", …)`：每 5 秒（或 watch 生效时每分钟）看一次 plugins.yml + 几个文件。
7. `bg.Go("plugin.KeepNoticing", …)`：另一个 magpie 进程改了社区插件时立刻跟上。

**fail-closed 的点（脱敏、额度）必须配 Refresh**，否则「刚打开开关」到「下一轮轮询」之间会有一段拒绝服务窗口。fail-open 的点不需要。

## 5. 加载期（四）：窗口

@file internal/gui/assets/kernel.js 15-38
@file internal/gui/assets/kernel.js 160-274

页面加载顺序：`i18n.js` → `kernel.js` → 各插件的 `Client` 脚本 → `app.js`。插件脚本在加载时只做 `magpie.plugin(id, setup)` 注册（`setup` 立刻执行，但它只登记页面部件，不画）。`app.js` 准备好后调 `magpie.start()`，这时才 `mount` 每个页面。

**所以「窗口插件」也分两段：注册（加载期）与 mount（start 之后）。**

## 6. 被刻意推迟的三件重活

@file internal/plugin/host.go 1132-1145
@file internal/plugin/gateway.go 150-174
@file internal/middleware/middleware.go 121-180
@file internal/pluginrt/config.go 363-410

| 重活 | 什么时候发生 | 代码 |
| --- | --- | --- |
| 下载/启动 Bun、起 host.js | 第一次需要社区插件时 | `get()` / `getLocked()` / `startOn` |
| 编译 JS 中间件 | `current()` 第一次调用（且之后每秒最多查一次文件指纹） | `current` / `load` / `compile` |
| 编译 agent 插件 | `agentplug.List()` 第一次调用 | `current` / `load` / `Compile` |

`HasGateway()` 是这条原则的典型：它只读 plugins.json 与每个插件的 package.json（有缓存，每秒最多一次），**不会为了回答「有没有异步钩子」去启动 Bun**。

## 7. 请求期（一）：谁算 agent 的请求

@file internal/gateway/gateway.go 1326-1340
@file internal/gateway/oneport.go 15-25
@file internal/gateway/gateway.go 3270-3280
@file internal/gateway/middleware.go 25-100

`Handler()` 把一串中间件套在 mux 外面；`Front()` 再套一层 lanGuard。路由里，agent 的请求最终调 `serveAgent`（7 处调用点，分布在 gateway.go、codex_backend.go、responses_compact.go）。

**magpie 自己的请求不走这条链**：标题、压缩、分类器这些在 `serveAgent` 之前就被处理掉，或者在 `ownAsk` 里显式把中间件摘掉（#3695：magpie 自己的请求如果也走中间件，多个 goroutine 会同时用一个 runtime，导致 `concurrent map read and map write`）。

## 8. 请求期（二）：serveAgent 的前置

@file internal/gateway/conversations.go 24-45
@file internal/gateway/conversations.go 61-80
@file internal/gateway/prev_response.go 430-450
@file internal/gateway/tool_loop.go 68-89
@file internal/gateway/middleware.go 174-200

```
serveAgent
  withGatewaySession        ← 网关会话身份
  recordConversation        ← 可选：记录这次对话
  previousResponse          ← 把「续写上一轮」补成完整对话
  toolLoopGuard             ← 拦住工具循环
  gatewayHooks              ← 异步请求钩子（Bun，可选）
  gwmw.AgentsWanted         ← 拿 agent 中间件
  for each: Begin / Request / Wrap
  serve                     ← 真正的路由与转发
```

`gatewayHooks` 第一句是 `if !plugin.HasGateway() { return }`——没有异步钩子时零成本。

## 9. 请求期（三）：中间件的三个调用点

@file internal/gateway/middleware.go 55-100
@file internal/middleware/run.go 169-198
@file internal/middleware/run.go 199-236
@file internal/gateway/gateway.go 4972-4990
@file internal/gateway/gateway.go 5418-5424

| 调用点 | 方法 | 时机 |
| --- | --- | --- |
| 请求体 | `Run.Request(body)` | 路由之前，每个中间件依次改 |
| 每个 provider | `Run.Tried(body, to)` | 每次「试一个 provider」之前（`triedOn`） |
| 每个账号 | `Run.Account(a)` | 每次「试一个订阅账号」之前（`accountSkipped`），可以跳过这个账号 |
| 回复 | `Run.Wrap(w)` | 包住响应，逐事件或整包 |
| 结束 | `Run.End()` | 归还运行时 |

`onProvider` 的语义值得注意：**每次尝试都从 onRequest 留下的 body 重新开始**，所以给 A provider 的改动不会带到 B。

## 10. 请求期（四）：一个钩子的执行

@file internal/middleware/middleware.go 293-304
@file internal/middleware/middleware.go 263-291
@file internal/middleware/middleware.go 306-336
@file internal/middleware/middleware.go 337-356
@file internal/middleware/run.go 110-140

```
get()           池里有 → 直接复用；没有 → newInst()
newInst()       NewRuntime(Options{}) → SetGlobal("console") → arm(15s) → Load → disarm()
acquire()       ParseJSON(Info + options + state) → 挂 reject 函数 → 得到 ctx
apply()         ParseJSON(body) → call(hook, limit, v, ctx) → AppendJSON
call()          arm(limit) → rt.Call → disarm() → 结算 promise
```

`disarm()` 是这段代码里最容易读错的地方：`timer.Stop()` 返回 false 说明回调已经开跑，此时要 `<-in.done` 等它说完，再 `ClearInterrupt()`。原因是引擎会把「没有代码在跑时落下的中断」留给下一次调用（#3742）。

## 11. 请求期（五）：流式回复

@file internal/middleware/run.go 282-318
@file internal/middleware/run.go 320-360
@file internal/middleware/run.go 355-400

`decide(first)` 按三件事判模式：

| 条件 | 模式 |
| --- | --- |
| 有 Content-Encoding（非 identity）、非 JSON 非 SSE、或没有对应钩子 | `asIs`（原样写） |
| `text/event-stream`，或空 CT 且首字节是 `event:`/`data:` | `stream` |
| CT 含 `json` | `whole`（缓冲到 finish 再 onResponse） |

`stream` 模式的循环：先处理注释行（`: keepalive`）**立刻转发**（#2402：代理在模型静默推理时以为连接死了）；再找事件边界（`\n\n` 或 `\r\n\r\n`）；再 `splitEvent` 找唯一的 `data:` 且以 `{` 开头。**全都没改就写原始字节**。

## 12. 请求期（六）：内存

@file internal/middleware/run.go 100-109
@file internal/middleware/run.go 82-99
@file internal/middleware/middleware.go 293-304

- `letGo()`：onRequest/onProvider/onAccount 返回时调 `ReleaseCallData()`——放掉请求体与派生值，**保留 ctx 与 ctx.state**（后面的 onEvent 还要读）。
- `put()`：归还前再放一次。
- **不在每个 onEvent 之后放**：事件很小，钩子一次回复要跑上千次，每次都放不划算（#3383：7 MB body 在长回复期间一直攥着约 10 MB）。

## 13. 完整时间线

@file internal/pluginrt/pluginrt.go 138-162
@file internal/pluginrt/config.go 334-362
@file internal/plugin/host.go 1132-1145
@file internal/middleware/middleware.go 121-180
@file internal/gateway/middleware.go 25-100

| 阶段 | 加载期 | 请求期 |
| --- | --- | --- |
| 插件注册 | 14 个 init → `Register` | — |
| 配置 | `Settle` + `Refresh` + `Compose` + `Reconcile`（执行 Apply） | `KeepFresh` 每 5s/1min 检查文件 |
| 网关 | `ServeObservers` / `Gate` / `Refresh` / `KeepFresh` / `KeepNoticing` | `AgentsWanted` / `Begin` / `Request` / `Tried` / `Account` / `Wrap` / `End` |
| 社区插件 | 只读 plugins.json（`HasGateway` 有缓存） | 第一次需要才起 Bun 与 host.js |
| JS 中间件 | — | 第一次 `current()` 才编译；之后每秒最多查一次指纹 |
| agent 插件 | — | 第一次 `List()` 才编译 |
| 窗口 | `kernel.js` + 插件脚本注册页面 | `app.js` 调 `start()` 才 mount |

**一句话**：加载期做的是「让系统知道自己有哪些插件、哪些开着」；请求期做的是「让这些插件真的碰这一次请求」。所有贵的动作都在两者之间的「第一次用到」那一刻发生。

## 14. 验证

@file internal/middleware/middleware_test.go 1-19
@file internal/pluginrt/pluginrt_test.go 94-142
@file internal/middleware/middleware.go 200-243

| 命令 | 覆盖什么 |
| --- | --- |
| `go test ./internal/middleware/` | 池化、超时、中断时序、流式切分 |
| `go test ./internal/pluginrt/` | 生命周期、失败隔离、边界 |
| `go test ./internal/gateway/ -run Middleware` | 网关接线（caller、off、origin） |
| `go test .`（仓库根） | notices 与 moejs 版本一致 |

读代码时用「加载期 / 请求期」两栏做笔记；任何一步归不进去，说明还没读懂。
