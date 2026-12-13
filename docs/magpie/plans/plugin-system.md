---
vsr: 1
kind: plan
id: magpie-plugin-system
title: magpie 插件系统阅读顺序
repo: magpie
created: 2026-12-13
---

# magpie 插件系统阅读顺序

> 仓库 yetone/magpie（Go），锚定 HEAD 3e5d6c01。所有路径相对仓库根目录。
> 顺序设计：先分清两套插件系统 → 内置插件的注册/生命周期/配置/schema → 窗口内核 →
> 五个网关扩展点 → 网关接线 → 社区插件宿主 → 社区插件能力面 → 验证。

## 1. 先分清两套插件系统

@file README.md 37-54
@file docs/subsystems/README.md 1-20
@file AGENTS.md 25-45
@note magpie 有两个互不相干的「插件」：内置插件（编译进二进制，plugins.yml 开关）和社区/OpenCode 插件（npm 包，Bun 子进程）。先读这三处建立全局地图，否则后面会把两套概念混在一起。
@learn 同一个词「插件」在一个项目里可以指两套完全不同的机制。先分清「编译进本体的功能开关」和「外部可下载的第三方代码」，后面的代码才读得下去。
@habit 读任何项目先问一句「这个词在文档里指哪一层」，把术语表列出来再往下读。

## 2. 内置插件的注册表与 Manifest

@file internal/pluginrt/pluginrt.go 24-82
@file internal/pluginrt/pluginrt.go 131-192
@file plugins/all/all.go 1-21
@file main.go 1-29
@note Manifest 是一个内置插件的全部声明：ID、API 范围、Requires/Provides、Essential、InUse、Apply、Parts、SetAt、Settings、Client。注册靠 init() 里的 pluginrt.Register，而只有 main.go 通过 plugins/all 导入全部插件，所以核心代码和它的测试可以在没有任何插件的情况下运行。
@learn 用「数据声明 + init 自注册」把功能注册收敛到一处；Manifest 的字段就是插件的全部契约（依赖、兼容、开关、入口）。
@habit 读注册表先读字段注释——字段名往往就是这个系统的能力清单。

## 3. 生命周期：Reconcile 的「先关后开」

@file internal/pluginrt/pluginrt.go 194-364
@file internal/pluginrt/pluginrt.go 366-397
@file internal/pluginrt/pluginrt.go 399-412
@note Reconcile 分两段：先按「不再要的 + 依赖了某个将关服务」的传递闭包，从新到旧 dispose；再反复尝试 apply，直到没有新的能起来。五种状态 off/pending/active/failed/disposed，单个插件失败或 panic 不会影响其他插件。Compatible 用 caret 范围（^1）判断 API 兼容。
@learn 生命周期要按依赖「先关后开」：关时倒序撤服务，开时反复扫描直到没有新的能起来；单个插件失败要隔离，不能带崩整体。
@habit 看到「启动/关闭」逻辑，先找它如何保证顺序与失败隔离，而不是只看 happy path。

## 4. plugins.yml 与三层合成 Compose / InUse

@file internal/pluginrt/config.go 24-71
@file internal/pluginrt/config.go 125-190
@file internal/pluginrt/config.go 192-283
@note 配置按字段逐层合成：default（全开）→ preset（essentials 关掉非 Essential）→ user（plugins.yml 的行）→ in use（InUse 大于 0 就强制开）。Settle 会给新装用户写 all；用户手改的非法值被 Schema 挡掉、保留下一层的值。
@learn 配置分层合成（默认→预设→用户→在用），并且每个值记住来源，才能既尊重用户又自动兜底。
@habit 读配置先找「优先级」和「非法值怎么办」，这两点决定线上行为。

## 5. 设置 schema 与表单

@file internal/pluginrt/schema.go 12-105
@file internal/pluginrt/schema.go 107-192
@note 插件的 Settings 是一个 Go struct，SchemaOf 用反射把它变成 JSON Schema（含 x-order 保序），字段类型只允许 bool/int/float64/string，标签有 title/description/enum/min/max。表单画不出来的类型、解析不了的标签都会在 Register 时 panic，属于编程错误而非运行时错误。
@learn 用反射把 struct 变成 JSON Schema，把「表单画不出来」提前到注册期 panic，是「编程错误尽早炸」的典型做法。
@habit 见到表单/配置 UI，先找它的 schema 从哪来、校验在哪一层。

## 6. 一个最小的内置插件：groups

@file plugins/groups/groups.go 1-32
@file internal/cli/builtin_cli.go 18-104
@file internal/cli/main.go 400-420
@note groups 是最适合入门的内置插件：init 里一个 Manifest，Apply 只是 c.OnDispose(provider.ServeGroups())。配合 builtin CLI（list/on/off/dump）能看到合成后的状态、来源层、以及运行态。main.go 在启动时先 Settle 再 Refresh。
@learn 最小的插件可以只有一个 init 加一个 OnDispose；先读最小的那个，能建立「插件长什么样」的模板。
@habit 读大系统先找一个最小可运行样例，再回头看复杂实现。

## 7. 窗口内核：页面、插槽、错误边界、kit

@file internal/gui/assets/kernel.js 1-275
@file internal/gui/builtins.go 28-120
@file docs/subsystems/plugin-runtime.md 38-95
@note kernel.js 是窗口里所有插件页面的宿主：magpie.plugin(id, setup) 注册，slots.add 把页面插进 index.html 的 template 位置，call 走错误边界（某个 hook 抛错只坏自己那一页，有 Try again）。ui.form 用第 5 步的 schema 画设置表单。builtinsState 把 plugins.yml 的合成结果 + 运行态一起交给前端。
@learn 前端插件宿主用「插槽 + 错误边界」隔离每个页面：一个 hook 抛错只坏自己那一页，其他页面照常。
@habit 看到多来源页面/组件，先找错误边界与注册协议。

## 8. 网关扩展点一：observer（只读）

@file internal/usage/observe.go 9-160
@file plugins/otel/otel.go 1-47
@note observer 是五个扩展点里最安全的：它只读，不改请求也不改账本。Observer 有 Serve/Bodies/Begin/Ledger，Watch 有 Attempt/End。Bodies 有三档（不要/前 256KiB/整包），网关取所有 observer 里要得最多的那一档。plugins/otel 是第一个消费者，注册 internal/otlp 的 exporter。
@learn 只读扩展点可以做得最安全；「要多少正文」做成三档，由网关取所有 observer 的最大需求，避免为没人要的东西付成本。
@habit 设计扩展点时先问「它能不能只读」——只读的能力边界最小。

## 9. 网关扩展点二：router strategy

@file internal/routes/routes.go 20-231
@file internal/routes/strategies.go 131-218
@file internal/routes/strategies.go 820-841
@file plugins/rotation/rotation.go 1-51
@note 策略只负责「排序」：Order(pool, seats) 返回座位下标的排列。网关仍然负责列池子、休息、亲和、规则、pin 和走查。Smart 留在核心，其余十几个策略是 plugins/rotation 注册的。Apply 会校验返回值是不是合法排列，panic 或非法都 fail-open 回落到原始顺序。
@learn 策略只负责排序，不负责路由；返回值要校验，策略 panic 或返回非法都要 fail-open 回落到原始顺序。
@habit 看到「策略/算法」接口，先确认它的职责边界与失败回退。

## 10. 网关扩展点三：middleware 与 masker

@file internal/gwmw/gwmw.go 1-128
@file internal/gwmw/gwmw.go 180-279
@file plugins/middleware/middleware.go 1-36
@file plugins/redact/redact.go 1-59
@note 同一个包里有两种失败策略：Agent 中间件（改请求/回复）fail-open，出错就当没改；Masker（脱敏）fail-closed，设置要求脱敏但没有 masker 时直接 503、什么都不发。plugins/middleware 同时注册 JS 中间件链和 Points 观察者，plugins/redact 注册 masking.Masker。
@learn 同一个包里可以有相反的失败策略：改请求 fail-open，脱敏 fail-closed——取决于最坏后果，而不是统一风格。
@habit 给每个扩展点写清「失败时会发生什么」，按数据流向决定 open 还是 closed。

## 11. 网关扩展点四、五：tool 与 budget

@file internal/gwtool/gwtool.go 1-73
@file plugins/search/search.go 1-51
@file plugins/tools/tools.go 1-30
@file internal/gwbudget/gwbudget.go 1-132
@file plugins/budget/budget.go 1-48
@note tool 点用 Gate/Serve 表达「在服务网关的进程里，没有插件服务就不提供也不回答」；非网关进程（CLI/TUI）不受 gate 限制。budget 点同样 fail-closed：有额度但没有 limiter 时返回 ErrUnlimited，什么都不发。
@learn 「没有服务就不提供也不回答」用 Gate/Serve 表达；fail-closed 的点必须配主动 Refresh，否则会有拒绝服务窗口。
@habit 读限流/工具类扩展点，先找「谁在哪个进程里服务」。

## 12. 网关里这些点是怎么接上的

@file internal/gateway/gateway.go 1042-1145
@note ListenAndServe 里逐个把扩展点接上：ServeObservers、GateGroups、gwtool.Gate、gwmw.Refresh、gwbudget.Refresh，然后起 KeepFresh 每 2 秒看 plugins.yml/settings/providers/plugins.json/tools/keys 有没有变。Refresh 回调让「刚刚才需要的插件」在本次请求内被打开，而不用等下一次轮询。
@learn 扩展点的接线是固定套路：Serve + Gate + Refresh + 轮询；fail-closed 的点必须能主动刷新。
@habit 读一个大启动函数，按「注册了什么 → 谁触发刷新」两列记下来。

## 13. 社区插件：宿主协议与资源上限

@file internal/plugin/store.go 1-17
@file internal/plugin/store.go 51-81
@file internal/plugin/store.go 149-267
@file internal/plugin/host.go 1-107
@file internal/plugin/host.go 160-240
@file internal/plugin/host.go 2304-2332
@file internal/plugin/host.go 2368-2382
@file internal/plugin/host.go 2566-2619
@file internal/plugin/host.js 1-43
@note 社区插件是 npm 包，Go 侧把 Bun 作为子进程跑 host.js，双方用「一行一个 JSON」通信。fetch 的回复先流式发 head，再发 chunk（base64），读者读多少就 credit 回去多少，于是慢读者会反压上游而不是让 host 无限缓存。协议有明确的帧大小、头部大小、并发调用数上限。
@learn 子进程 + 一行一个 JSON 的协议要自己定义帧大小、头部上限、并发上限；流式回复用 credit 把读者进度变成生产额度。
@habit 设计跨进程协议，先把「上限」和「取消」写进协议，而不是事后补。

## 14. 社区插件：装载、auths、hooks、工具、页面

@file internal/plugin/host.js 1720-1901
@file internal/plugin/host.js 2119-2161
@file internal/plugin/host.js 1947-2070
@file internal/plugin/host.js 2204-2300
@file internal/plugin/host.js 2363-2487
@file internal/plugin/providers.go 27-282
@file internal/plugin/gateway.go 18-125
@file internal/plugin/gateway.go 255-435
@file internal/plugin/tools.go 21-53
@file internal/plugin/tools.go 55-110
@file internal/plugin/page.go 15-110
@file internal/plugin/page.go 139-239
@file internal/plugin/agent.go 1-59
@file internal/plugin/bun.go 33-53
@note 这一节是社区插件的能力面：loadPlugins 逐个加载（并行、互相隔离），auths 决定同一个 provider id 由哪个插件服务，gatewayBegin 跑 onRequest 并校验「不许改工具/模型/stream」，tool 把插件工具包成 MCP 工具，page 把 package.json 里的 magpie.page 变成窗口里一个沙箱 iframe。Bun 是首次需要时才下载的。
@learn 插件能力面要逐项设边界：auths 仲裁 provider 归属、请求钩子禁止改 tools/model/stream、页面只能读声明过的权限。
@habit 读第三方代码的接入点，先列「它能改什么、不能改什么」。

## 15. 怎么验证，以及文档地图

@file internal/pluginrt/pluginrt_test.go 20-150
@file internal/pluginrt/config_test.go 35-190
@file internal/pluginrt/schema_test.go 20-90
@file internal/plugin/page.go 139-239
@file internal/plugin/market.go 29-62
@file internal/plugin/withdrawn.go 1-136
@file internal/provider/migrate.go 283-345
@file internal/provider/pluginsignin.go 25-72
@file internal/provider/plugin_usage.go 330-419
@file docs/subsystems/plugin-runtime.md 456-470
@file docs/subsystems/plugin-runtime.md 525-579
@note 读完之后用测试当验收：TestReconcile 覆盖生命周期与失败隔离，TestPluginsImportOnlyCore 守住「核心不 import 插件」的边界，config/schema 的测试覆盖合成与校验。文档侧的 plugin-runtime.md 是内置插件的权威说明，provider-plugins.md 是社区插件的权威说明。
@learn 用测试当验收：生命周期、配置合成、schema 校验、核心不 import 插件的边界，都各有测试守着。
@habit 读完一个子系统，去它的测试里找「作者认为最重要的不变量」。
