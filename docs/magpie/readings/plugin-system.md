---
vsr: 1
kind: reading
id: magpie-plugin-system-analysis
title: magpie 插件系统源码解析
created: 2026-12-13
---

# magpie 插件系统源码解析

> 对象：yetone/magpie（Go），HEAD 6a9b0c26。路径相对仓库根目录。
> 这份是 `plans/plugin-system.md` 的配套源码解析：每一节对应阅读计划里的一个主题，记结构、机制、失败策略，以及读的时候真正卡住的问题。
> 行号锚定 HEAD，magpie 迭代快，符号名比行号可靠。

## 1. 两套插件系统：先分开，再读

magpie 里的「插件」指两个完全不同的东西，代码上没有任何共用基类或接口：

- 内置插件（built-in plugins）：编译进同一个二进制。运行时在 `internal/pluginrt`，每个插件是 `plugins/` 下的一个 Go 包，在 `init()` 里调 `pluginrt.Register(Manifest)`。开关存在 `plugins.yml`。它解决的问题是「功能太多，把不是人人都要的部分做成可关」（源码注释里直接引用了用户的话「功能太多了」）。
- 社区插件（community / OpenCode plugins）：npm 包（或 git 仓库、本地目录），由 `internal/plugin` 安装到 `plugins/` 目录，用 Bun 跑在独立子进程 `internal/plugin/host.js` 里，与 Go 侧用 stdin/stdout 的 JSON 行协议通信。它解决的问题是「某些订阅被厂商禁止在自家 App 外使用，于是把登录/刷新/模型/请求/用量整体搬到社区插件里，让 magpie 本体不被牵连」。

两者唯一的交汇点：内置插件 `plugins/middleware`（名字叫「JS gateway plugins」）在 Apply 时注册 JS 中间件链，并把社区插件模块里的 `strategies` / `onUsage` 接到网关的 router strategy 和 observer 两个扩展点上。也就是说，社区插件的能力要借内置插件的手才能进网关。

为什么这么设计：内置插件是「magpie 自己的功能开关」，社区插件是「别人写的、可能惹麻烦的代码」。前者可信、可编译期检查；后者必须沙箱化、可下载、可卸载、可版本约束。混在一起会让「关掉一个功能」和「卸载一段第三方代码」变成同一件事，风险不可控。

## 2. 注册表与 Manifest

@file internal/pluginrt/pluginrt.go 24-82
@file internal/pluginrt/pluginrt.go 131-192
@file plugins/all/all.go 1-20
@file main.go 1-28

`Manifest` 字段分四组：

- 身份与兼容：`ID`、`API`（caret 范围，宿主是 `API = "1.0"`）。`Compatible` 只接受 `^` 开头，要求同 major、minor 不高于宿主。
- 依赖：`Requires` / `Provides`（服务名）。宿主自带的服务是 `settings`、`providers`、`gateway`、`window`（`Core`）。
- 展示与「在用」：`Name`/`Sub`（英文，窗口负责翻译）、`One`/`Many`（InUse 为 1 或 n 时的文案）、`InUse func() (int, error)`。InUse 返回 error 时按「在用」处理——未知绝不等于没用。
- 行为：`Apply func(*Ctx) error`（可为 nil，表示只贡献界面部件）、`Parts`（窗口部件，按 slot）、`SetAt`/`Opens`（设置项和入口页）、`Defaults`/`Settings`（配置与 schema）、`Client`（窗口里的脚本/CSS 文件）。

注册是 `init()` 自注册，重复 ID 直接 panic。关键约束：只有 `main.go` 通过 `plugins/all` 导入全部插件；`pluginrt` 本身从不 import 任何插件，插件之间也从不互相 import。这条边界由 `TestPluginsImportOnlyCore` 用 AST 扫描守着（读 `plugins/` 之外的包有没有 import 插件）。好处是核心代码和核心测试可以在一个插件都没有的情况下编译运行。

## 3. 生命周期：Reconcile 为什么先关后开

@file internal/pluginrt/pluginrt.go 194-364
@file internal/pluginrt/pluginrt.go 366-397
@file internal/pluginrt/pluginrt.go 399-412

`Reconcile(on, config)` 分两段：

1. 关：先算出「不再想要」的集合，再不断扩张——任何 Require 了「将关插件所提供的服务」的插件也一起关，直到闭包稳定；然后按 `order`（apply 顺序）**倒序** dispose。倒序是为了让服务在被它的使用者释放之后再撤销。
2. 开：反复扫描，凡是「想要、且 Require 的服务都已提供、且 API 兼容」的就 apply；一轮里有新起来的就再来一轮，直到没有新的能起来。这样不依赖插件声明顺序。

状态五种：`off`（plugins.yml 关了）、`pending`（开着但等的服务没人提供，会打日志）、`active`、`failed`（Apply 返回错、panic、或 API 不兼容；已注册的东西全部回滚）、`disposed`。单个插件失败不影响其他插件——apply 里包了 recover，dispose 里每个 disposer 也各自 recover。

`Ctx` 是 Apply 拿到的东西：`OnDispose(f)`、`Contribute(slot,key)`、`Provide(name,v)`、`Service(name)`、以及只读的 `Config`。所有注册都通过 Ctx，所以关掉时能精确撤销；撤销顺序是注册的逆序。

## 4. plugins.yml 与三层（实际四层）合成

@file internal/pluginrt/config.go 24-71
@file internal/pluginrt/config.go 125-190
@file internal/pluginrt/config.go 192-283

`plugins.yml` 只有三样东西：`preset`（`essentials` 或 `all`）、`settled`（文件被升到哪一版默认值）、`plugins`（用户自己的行，只有他们改过的字段）。

`Compose` 逐字段叠四层，每个值都记住来源（`Source`）：

1. `default`：全开，取 Manifest.Defaults。
2. `preset`：选 Essentials 时，非 Essential 的关掉。
3. `user`：plugins.yml 的行。配置项按 key 深合并；Schema 不允许的值（手改文件改出来的）被丢弃，保留下一层的值，但文件里那行不删。
4. `in use`：InUse > 0 就强制开，并把来源记为 `in use`。理由：关掉之后它的东西还在工作，却没有地方看和改。

`Settle` 负责版本迁移：文件不存在就写一份 `preset: all`；`settled` 低于当前值就把旧的 Essentials 升成 All，但保留用户自己的行（用户关掉的仍然关着）。这是刻意取舍——新用户先看到全部功能，再自己关，而不是一上来就少一半。

写入用 `filelock.Mutex`（跨进程）+ 进程内 mutex，整文件 temp+sync+rename，旧文件留成 `plugins.yml.bak`。解析失败的文件绝不覆盖：用户自己去修。

## 5. 设置 schema：struct + tag 反射

@file internal/pluginrt/schema.go 12-105
@file internal/pluginrt/schema.go 107-192

插件的 `Settings` 是一个 struct，`SchemaOf` 反射生成 JSON Schema：每个导出且有 json 名的字段是一个设置，类型只允许 `bool` / 整数 / `float64` / `string`，标签有 `title`（必填，英文）、`description`、`enum`（逗号分隔）、`min`/`max`。`x-order` 保留字段顺序（JSON 对象本身无序）。

校验很严：`Property.value` 把值转成该类型，整数必须是整值，NaN/Inf 拒绝，enum 不在集合里拒绝。`Schema.Validate` 只接受 schema 允许的键和值；`SetConfig` 通过它写用户行；`Compose` 用同一套校验过滤手改文件。

一个刻意的设计：画不出来的类型、解析不了的 tag、没有 title 的字段，都在 `Register` 时 panic。这是「编程错误要在启动时炸，而不是等到用户打开设置页才发现表单是空的」。

## 6. 窗口内核：插槽、错误边界、kit

@file internal/gui/assets/kernel.js 1-274
@file internal/gui/builtins.go 28-120
@file docs/subsystems/plugin-runtime.md 38-95

`kernel.js` 在 `i18n.js` 之后、插件脚本和 `app.js` 之前加载，所有 classic script 共享一个作用域。它暴露 `window.magpie`：

- `plugin(id, setup)`：插件注册，setup 拿到 ctx（config、onConfig、onDispose、slots.add、ui、broke）。
- 插槽：目前只有 `page`。一个 part 变成 `<main class="view" id="view-<key>" data-feature="<plugin>">`，插在 index.html 的 `<template data-slot="page">` 位置，所以 app.js 找得到它。app.js 准备好后调 `magpie.start()`，统一 mount 所有页面。
- 错误边界：hook 抛错或 promise reject 被 `run` 接住，整页替换成一张「This page stopped working」卡片 + Try again。坏掉的页面之后的 hook 全部短路，避免画出半成品；其他页面照常。Try again 会把标记原样放回、重新翻译、mount，再跑出错的那个 hook。
- kit（`ui`）：`el`、`button`、`toggle`、`menu`（走 App 自己的菜单，绝不用原生 select）、`row`、`form(schema, values, onChange)`——form 直接吃第 5 步的 schema。

`builtinsState` 把合成后的配置、运行态、schema、以及 InUse 文案一起给前端；一个插件「在用」时开关是禁用的。

## 7. 最小内置插件：groups

@file plugins/groups/groups.go 1-31
@file internal/cli/builtin_cli.go 18-104
@file internal/cli/main.go 400-420

groups 的全部代码就是一个 `init()`：

```go
pluginrt.Register(pluginrt.Manifest{
    ID: "groups", API: "^1", Requires: []string{"window", "providers"},
    InUse: provider.NamedGroups,
    Parts: []pluginrt.Part{{Slot: "part", Key: "groups"}},
    Apply: func(c *pluginrt.Ctx) error {
        c.OnDispose(provider.ServeGroups())
        return nil
    },
})
```

它没有自定义配置，没有 Client 脚本，Apply 只做一件事：持有 `provider.ServeGroups()` 这个「门」，并把返回的撤销函数挂到 OnDispose。关掉时门一松，网关就不再列也不再路由用户自己的组。

对照 `plugins/usage`（只有 Parts、没有 Apply）和 `plugins/gateway`（Parts + Settings + Client，也没有 Apply），可以看出 Manifest 的表达力：有的插件只是「一块界面」，有的要「占一个服务门」，有的两者都有。

CLI 侧 `magpie plugin builtin [list|on <id>|off <id>]` 与 `magpie plugin dump` 是验证这一节最快的工具：dump 会打出每个插件的合成值、每个值的来源层、以及运行态和原因。

## 8. 扩展点一：observer（只读，fail-open 的自然形态）

@file internal/usage/observe.go 9-160
@file plugins/otel/otel.go 1-46

`Observer` 接口四件事：`Serve()`（在本进程服务网关期间运行，返回 stop）、`Bodies()`（要多少请求/回复体）、`Begin(Request) Watch`（每个请求开始时问一次，返回 nil 表示不观察）、`Ledger(Record)`（账本每写一行都给它）。`Watch` 有 `Attempt`（每次路由尝试，含未计费失败和重试）和 `End`。

三档 Bodies：`NoBodies` / `CapturedBodies`（前 256KiB）/ `WholeBodies`（回复边流边整包 spool）。网关取「当前所有 observer 里要得最多的那一档」，所以没有 observer 要整包时，网关根本不保留整包——这是 observer 存在的性能理由。

它放在 `internal/usage` 而不是 `internal/gateway`，因为每一行都是 usage.Record，而账本的其他写入方（budget、routing）也走这里。

`plugins/otel` 是最小消费者：Requires window/settings/gateway，InUse 看 `settings.OTelExport()` 是否开启，Apply 只做 `c.OnDispose(usage.Observe(otlp.New()))`。关掉后网关不做任何观察工作，也不为它保留整包回复。

## 9. 扩展点二：router strategy（只排序，fail-open）

@file internal/routes/routes.go 21-231
@file internal/routes/strategies.go 131-218
@file internal/routes/strategies.go 820-840
@file plugins/rotation/rotation.go 1-50

`Strategy.Order(pool, seats) []int` 返回座位下标的排列。`Seat` 是一个很宽的只读视图：休息键、是不是账号、额度已知还是边答边学、已用份额、窗口何时重置、周节奏、权重、是否在休息、最近几小时的 token、预付钱包余额、单位和 provider（`Left`/`LeftIn`），以及策略明确要求时才填的免费/免费套餐/首 token 毫秒/近期 TPS/上下文窗口。

关键边界：网关仍然负责列池子、休息、亲和、规则、pin 和走查；策略**只**决定顺序。`Apply` 会校验返回值是不是合法排列，策略 panic 或返回非法都 fail-open 回落到原始顺序并打日志——「每个 route 仍然会被试到」是硬约束。

`routes.Builtin` 里除 Smart 之外有 13 个策略（Ordered、Rotate、LeastUsed、Pace、Weighted、FreeFirst、Fastest、Cheapest、Drain、PaceDrain、FreeExpiring、FreeCheapest、SmallFirst），全部由 `plugins/rotation` 在 Apply 里逐个 `routes.Register`。关掉后，一个被设成这些策略的池子就按原始顺序试，窗口里也只提供 Smart。

## 10. 扩展点三：middleware 与 masker（一个包，两种失败策略）

@file internal/gwmw/gwmw.go 1-128
@file internal/gwmw/gwmw.go 182-280
@file plugins/middleware/middleware.go 1-35
@file plugins/redact/redact.go 1-58

`gwmw` 里有两个位置：

- `Agent`：agent 发来的请求，在网关路由之前、以及回复回去的路上。`Begin(Info) Run`，Run 有 `Request`（可 `Reject`）、`Wrap`（包住回复流）、`End`。fail-open：中间件失败就当没改。`plugins/middleware` 注册 `middleware.Chain`。
- `Masker`：magpie 发给厂商的内容脱敏，回复里再把值还原。fail-closed：设置要求脱敏但没有 masker 时返回 `ErrUnmasked`，网关各调用点统一 503「nothing was sent」，厂商什么都收不到。`plugins/redact` 注册 `masking.Masker`。

同一个包、同一个注册模式（`add[T]` 泛型），但失败策略相反。理由是数据流向：改请求失败最坏是「少了一点上下文」，脱敏失败最坏是「把密钥/PII 明文发给厂商」——后者必须拒绝发送。

`Refresh(f)` 让网关在「设置要求脱敏但还没有 masker」时主动触发一次 `pluginrt.Refresh`（每秒最多一次、且不允许重入），于是刚打开开关的那个请求就能被服务，而不是等 KeepFresh 下一轮。

## 11. 扩展点四、五：tool 与 budget（都 fail-closed）

@file internal/gwtool/gwtool.go 1-72
@file plugins/search/search.go 1-50
@file plugins/tools/tools.go 1-30
@file internal/gwbudget/gwbudget.go 1-131
@file plugins/budget/budget.go 1-48

tool 点用 `Gate()` + `Serve(name)` 表达：

- `Gate()` 在网关开始服务时调用，表示「本进程服务网关」。
- `Serve(name)` 由插件在自己 on 的时候调用，返回 remove。
- `Served(name)` 的语义是：没有 gate（非网关进程，比如 CLI/TUI）→ 有；有 gate → 看有没有人 Serve。

于是「关掉 search 插件」在网关里意味着不提供也不回答 web_search，而在 CLI/TUI 里仍然可用。两个工具名：`web_search`（plugins/search）和 `plugin_tools`（plugins/tools）。

budget 点：`Limiting(who)` 对没有 key 或 key 没限额的请求返回 nil；有限额但没人服务返回 `ErrUnlimited`，网关回 503 且什么都不发。它同样配 `Refresh`。

## 12. 网关接线：Gate + Refresh 的固定套路

@file internal/gateway/gateway.go 1042-1145

`ListenAndServe` 里按顺序接：

1. `usage.ServeObservers()`：启动所有 observer。
2. `provider.GateGroups(refresh)`：用户自己的路由组只在 groups 插件 on 时才被列/路由；查找时若门关着会先问一次 refresh。
3. `gwtool.Gate()`：标记「本进程服务网关」。
4. `gwmw.Refresh(refresh)`：脱敏需要时触发刷新。
5. `gwbudget.Refresh(refresh)`：额度需要时触发刷新。
6. 起 `pluginrt.KeepFresh`（每 2 秒看 plugins.yml + settings/providers/plugins.json/tools/keys 的修改时间）。
7. 起 `plugin.KeepNoticing`：另一个 magpie 进程（`magpie plugin ...`）改了社区插件，本进程立刻跟上。

规律：**fail-closed 的点必须配 Refresh**，否则「刚打开开关」到「下一轮轮询」之间会有一段拒绝服务窗口；fail-open 的点不需要，因为最坏也只是回落到原行为。`provider.GateGroups` 也是同一模式（用户刚建的组，请求到来时就把它打开）。

## 13. 社区插件宿主：协议、流控、上限

@file internal/plugin/store.go 1-17
@file internal/plugin/store.go 51-81
@file internal/plugin/store.go 149-267
@file internal/plugin/host.go 1-106
@file internal/plugin/host.go 161-240
@file internal/plugin/host.go 2304-2332
@file internal/plugin/host.go 2368-2382
@file internal/plugin/host.go 2566-2619
@file internal/plugin/host.js 1-42

磁盘上四样东西：`plugins.json`（用户加了哪些、开关、options、autoUpdate、prefer）、`plugins/`（bun 安装的包）、`plugin-auth.json`（OpenCode auth.json 形状，可以和 OpenCode 互相搬）、`plugin-tools.json`（上次加载时哪些插件给了工具，供 InUse 读而不必启动 host）。

协议（host.js 顶部注释写得很清楚）：一行一个 JSON。magpie → host 是 `{id, method, params}`；host 回 `{id, result}` 或 `{id, error}`。fetch 是流式的：先 `{id, event:"head", status, headers}`，再若干 `{id, event:"chunk", data}`（base64），最后 `{id, result:null}`。`abort` 取消一个 fetch，`credit` 把读者已经读掉的字节还回去。

流控是信用制（credit）：一个 fetch 起步拿到一个窗口（`streamWindow = 512KiB`），每发一帧就花掉「帧字节 + 帧开销（`frameOverhead = 2048`）」，读者读掉多少就 credit 回去多少。所有活跃调用共享一个预算（`streamBudget = 64MiB`），所以同时最多 `streamLimit = 64MiB / 512KiB = 128` 个流式调用；`callLimit = 128 + rpcReserve(64) = 192` 是流式 + RPC + 正在退场的调用总数上限。单帧最大 `maxFrame = 64KiB`；单行最大 `maxWireLine = 32MiB`（超长行视为子进程永远不换行，直接失败 host 而不是无限分配）；头部信封上限 `maxHeadBytes = 64KiB`、`maxHeadEntries = 256`。

为什么用 credit 而不是简单背压：Go 侧是读者，Bun 侧是生产者。如果只做「读多少给多少」而没有窗口，慢读者会让上游继续推、host 无限缓存；如果一次性返回整包，又失去了流式。credit 把「读者进度」变成「生产额度」，于是慢读者会反压到上游，而 host 的内存有上界。

## 14. 社区插件的能力面：装载、auths、hooks、工具、页面

@file internal/plugin/host.js 1721-1900
@file internal/plugin/host.js 2119-2161
@file internal/plugin/host.js 1947-2070
@file internal/plugin/host.js 2204-2300
@file internal/plugin/host.js 2363-2487
@file internal/plugin/providers.go 27-282
@file internal/plugin/gateway.go 18-125
@file internal/plugin/gateway.go 255-434
@file internal/plugin/tools.go 22-53
@file internal/plugin/tools.go 55-110
@file internal/plugin/page.go 15-110
@file internal/plugin/page.go 139-239
@file internal/plugin/agent.go 1-58
@file internal/plugin/bun.go 33-53

装载：`loadPlugins` 并行加载每个插件（一个慢/卡不会拖住其他），每个插件先跑 `config` hook 再收集 hooks；`entries` 按 OpenCode 的入口规则找 index.ts/js/mjs/cjs；只有网关 hook 的包（`GatewayOnly`）不需要 OpenCode 入口。加载失败的插件记一条 error，不拖垮 host。

auths：`auths()` 把 provider id 映射到「由哪个插件的 auth hook 服务」。规则：后加载的覆盖先加载的，但**第三方包永远不能从 @magpie-community 包手里抢走一个 id**，除非用户在 `plugins.json` 的 `prefer` 里明确指定。这就是「同一个 provider id 被两个插件签入」时的仲裁。Go 侧 `plugin.Clashes` 会把冲突列到 Plugins 页上。

请求钩子：`gatewayBegin` 跑每个插件的 `onRequest`，每 hook 有独立超时（100–30000ms，默认 1000），整条链有总预算（2–10s，取「各 hook 超时之和」与「最长单个 hook 超时」的较大者，上限 30s）。返回值必须是合法 JSON 对象；**明确禁止**改 `tools` / `tool_choice` / `function_call` / `functions` / `toolConfig` / `model` / `stream`——因为网关已经按 key 校验过 model，客户端也期待它请求的流式方式。改了就整次回滚，并且这次不回 `onResponse`。`gatewayFinish` 是有界的完成通知，不阻塞请求。

工具：插件的 OpenCode `tool` hook 被转成 MCP 工具，命名 `<plugin>_<tool>`，参数 schema 从 zod 或 JSON Schema 转出，每次调用有超时（见下一节的口径分歧）。

页面：`package.json` 的 `magpie.page` 变成一个沙箱 iframe（`allow-scripts`），文件从 `/_magpie/plugin/<token>/` 提供，token 是「spec + 本次运行密钥」的 HMAC。页面能读的东西必须先在 `magpie.permissions` 里声明（`usage:summary`、`usage:day`、`providers:list`），服务端再校验一次。`magpie.panels` 可以把面板塞进 magpie 自己的页面，`magpie.actions` 可以往 provider/agent 行菜单加项。

Bun 不在项目依赖里，是首次需要时下载的（`BunVersion` 固定，`bunSums` 带 SHA-256，可走镜像）。

## 15. 验证、边界，以及一个待确认的口径

@file internal/pluginrt/pluginrt_test.go 20-149
@file internal/pluginrt/config_test.go 35-190
@file internal/pluginrt/schema_test.go 20-90
@file internal/plugin/page.go 139-239
@file internal/plugin/market.go 29-61
@file internal/plugin/withdrawn.go 1-135
@file internal/provider/migrate.go 283-345
@file internal/provider/pluginsignin.go 25-72
@file internal/provider/plugin_usage.go 330-419
@file docs/subsystems/plugin-runtime.md 456-470
@file docs/subsystems/plugin-runtime.md 525-579

读代码时确认的事实（不是文档复述）：

- **没有任何内置插件用过 `Provide`/`Provides`**。全仓 `plugins/` 里搜 `c.Provide(` 和 `Provides:` 都是零命中，只有 `pluginrt_test.go` 里的假插件用过。所以 `pending` 状态、`needsGoing` 的「依赖传递闭包」、以及 dispose 的依赖排序，在真实运行中目前都不被触发——它们是给未来插件留的能力，读的时候不要以为现网有插件在走这条路径。
- **9 个 Essential 内置插件**：budget、gateway、middleware、redact、rotation、routing、search、tools、usage；非 Essential 的是 groups、library、sessions、warmups、otel。共 14 个。
- **在用就关不掉**：CLI 的 `builtinCmd` 在 `InUse > 0` 时直接拒绝 off，窗口的 POST 也拒绝。这是「InUse 强制开」在写入侧的另一半。
- **新装默认 all**：`Settle` 写 `preset: all`，Essentials 只有用户自己选。`settled` 字段就是为这次「从 Essentials 改回 All」的迁移准备的。
- **两套 fail 策略**：observer、router strategy、agent middleware 是 fail-open（读或改失败就回原样）；masker、budget 是 fail-closed（宁可 503 也不发）。tool 的 gate 是「关掉即不提供」，介于两者之间，但也不发。
- **待确认的口径分歧**：`docs/subsystems/plugin-runtime.md` 第 289 行说插件工具「run in the host within 55s」，但 `internal/plugin/tools.go` 第 61 行 `ToolTimeout = 10 * time.Minute`；`internal/library/plugin_tools.go` 的 `pluginCallWait()` 是 `ToolTimeout + hubCallMargin(10)`，即 610 秒；`internal/cli/tool_cli.go` 第 64 行的注释也写「a plugin's tool within 55s」但同文件 `toolCallMost = 10 * time.Minute`。代码侧一致指向 10 分钟，文档和一条注释里的 55s 看起来是旧值。这一条留作 open question，不在这里断言谁对。

测试地图（当验收用）：

- `go test ./internal/pluginrt/`：`TestReconcile`（生命周期、失败隔离、dispose 逆序）、`TestCompatible`（caret 范围）、`TestPluginsImportOnlyCore`（核心不 import 插件的边界）。
- `go test ./internal/pluginrt/ -run 'TestSchemaOf|TestValidate|TestSetConfig'`：schema 生成与校验。
- `go test ./internal/pluginrt/ -run 'TestCompose|TestSettleAndSet|TestBrokenFileIsKept'`：合成、迁移、坏文件不覆盖。
- `go test ./internal/gui/ -run 'TestBuiltin'`：`builtinsState` 与 `TestBuiltinClientsLoaded`（index.html 必须加载每个插件的 Client 脚本）。
- 社区插件：`internal/gateway/plugin_*_test.go` 是一组「对照测试」，用假插件（`internal/plugin/testdata/fake`）验证搬走的内置订阅在新插件下行为一致。

边界总结：内置插件守住「核心不 import 插件、插件不互相 import、只通过服务通信」；社区插件守住「协议有界、失败可回滚、第三方不能抢社区包的 provider id、页面只能读声明过的东西、被撤下的包只对已有用户放行」。
