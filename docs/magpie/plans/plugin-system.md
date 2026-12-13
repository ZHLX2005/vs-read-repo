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
@ask 为什么一个项目要同时存在两套插件系统？它们各自解决什么问题？

## 2. 内置插件的注册表与 Manifest

@file internal/pluginrt/pluginrt.go 24-82
@file internal/pluginrt/pluginrt.go 131-192
@file plugins/all/all.go 1-21
@file main.go 1-29
@note Manifest 是一个内置插件的全部声明：ID、API 范围、Requires/Provides、Essential、InUse、Apply、Parts、SetAt、Settings、Client。注册靠 init() 里的 pluginrt.Register，而只有 main.go 通过 plugins/all 导入全部插件，所以核心代码和它的测试可以在没有任何插件的情况下运行。
@ask 为什么要把「导入全部插件」这件事只放在 main.go 一处？

## 3. 生命周期：Reconcile 的「先关后开」

@file internal/pluginrt/pluginrt.go 194-364
@file internal/pluginrt/pluginrt.go 366-397
@file internal/pluginrt/pluginrt.go 399-412
@note Reconcile 分两段：先按「不再要的 + 依赖了某个将关服务」的传递闭包，从新到旧 dispose；再反复尝试 apply，直到没有新的能起来。五种状态 off/pending/active/failed/disposed，单个插件失败或 panic 不会影响其他插件。Compatible 用 caret 范围（^1）判断 API 兼容。
@ask 为什么「关」要按依赖传递闭包处理，而「开」可以反复多轮直到稳定？

## 4. plugins.yml 与三层合成 Compose / InUse

@file internal/pluginrt/config.go 24-71
@file internal/pluginrt/config.go 125-190
@file internal/pluginrt/config.go 192-283
@note 配置按字段逐层合成：default（全开）→ preset（essentials 关掉非 Essential）→ user（plugins.yml 的行）→ in use（InUse 大于 0 就强制开）。Settle 会给新装用户写 all；用户手改的非法值被 Schema 挡掉、保留下一层的值。
@ask 「in use 就强制开」和「用户手动关」冲突时，最终谁说了算？为什么这样设计？

## 5. 设置 schema 与表单

@file internal/pluginrt/schema.go 12-105
@file internal/pluginrt/schema.go 107-192
@note 插件的 Settings 是一个 Go struct，SchemaOf 用反射把它变成 JSON Schema（含 x-order 保序），字段类型只允许 bool/int/float64/string，标签有 title/description/enum/min/max。表单画不出来的类型、解析不了的标签都会在 Register 时 panic，属于编程错误而非运行时错误。
@ask 为什么选择「用 struct + tag 反射生成 schema」，而不是让插件直接写一份 JSON Schema？

## 6. 一个最小的内置插件：groups

@file plugins/groups/groups.go 1-32
@file internal/cli/builtin_cli.go 18-104
@file internal/cli/main.go 400-420
@note groups 是最适合入门的内置插件：init 里一个 Manifest，Apply 只是 c.OnDispose(provider.ServeGroups())。配合 builtin CLI（list/on/off/dump）能看到合成后的状态、来源层、以及运行态。main.go 在启动时先 Settle 再 Refresh。
@ask 一个只有 Parts、没有 Apply 的插件（比如 usage）和 groups 这种有 Apply 的插件，运行时差别在哪里？

## 7. 窗口内核：页面、插槽、错误边界、kit

@file internal/gui/assets/kernel.js 1-275
@file internal/gui/builtins.go 28-120
@file docs/subsystems/plugin-runtime.md 38-95
@note kernel.js 是窗口里所有插件页面的宿主：magpie.plugin(id, setup) 注册，slots.add 把页面插进 index.html 的 template 位置，call 走错误边界（某个 hook 抛错只坏自己那一页，有 Try again）。ui.form 用第 5 步的 schema 画设置表单。builtinsState 把 plugins.yml 的合成结果 + 运行态一起交给前端。
@ask 错误边界为什么要把「坏掉的页面」整页替换成一张卡片，而不是只打印日志继续？

## 8. 网关扩展点一：observer（只读）

@file internal/usage/observe.go 9-160
@file plugins/otel/otel.go 1-47
@note observer 是五个扩展点里最安全的：它只读，不改请求也不改账本。Observer 有 Serve/Bodies/Begin/Ledger，Watch 有 Attempt/End。Bodies 有三档（不要/前 256KiB/整包），网关取所有 observer 里要得最多的那一档。plugins/otel 是第一个消费者，注册 internal/otlp 的 exporter。
@ask observer 为什么放在 internal/usage 而不是 internal/gateway？

## 9. 网关扩展点二：router strategy

@file internal/routes/routes.go 20-231
@file internal/routes/strategies.go 131-218
@file internal/routes/strategies.go 820-841
@file plugins/rotation/rotation.go 1-51
@note 策略只负责「排序」：Order(pool, seats) 返回座位下标的排列。网关仍然负责列池子、休息、亲和、规则、pin 和走查。Smart 留在核心，其余十几个策略是 plugins/rotation 注册的。Apply 会校验返回值是不是合法排列，panic 或非法都 fail-open 回落到原始顺序。
@ask 为什么把「排序」和「走查」拆开？只让插件排序能避免哪些风险？

## 10. 网关扩展点三：middleware 与 masker

@file internal/gwmw/gwmw.go 1-128
@file internal/gwmw/gwmw.go 180-279
@file plugins/middleware/middleware.go 1-36
@file plugins/redact/redact.go 1-59
@note 同一个包里有两种失败策略：Agent 中间件（改请求/回复）fail-open，出错就当没改；Masker（脱敏）fail-closed，设置要求脱敏但没有 masker 时直接 503、什么都不发。plugins/middleware 同时注册 JS 中间件链和 Points 观察者，plugins/redact 注册 masking.Masker。
@ask 为什么「改请求」可以 fail-open，而「脱敏」必须 fail-closed？

## 11. 网关扩展点四、五：tool 与 budget

@file internal/gwtool/gwtool.go 1-73
@file plugins/search/search.go 1-51
@file plugins/tools/tools.go 1-30
@file internal/gwbudget/gwbudget.go 1-132
@file plugins/budget/budget.go 1-48
@note tool 点用 Gate/Serve 表达「在服务网关的进程里，没有插件服务就不提供也不回答」；非网关进程（CLI/TUI）不受 gate 限制。budget 点同样 fail-closed：有额度但没有 limiter 时返回 ErrUnlimited，什么都不发。
@ask Gate 为什么要区分「服务网关的进程」和「不服务网关的进程」？这个区分在 tool 和 budget 上分别意味着什么？

## 12. 网关里这些点是怎么接上的

@file internal/gateway/gateway.go 1042-1145
@note ListenAndServe 里逐个把扩展点接上：ServeObservers、GateGroups、gwtool.Gate、gwmw.Refresh、gwbudget.Refresh，然后起 KeepFresh 每 2 秒看 plugins.yml/settings/providers/plugins.json/tools/keys 有没有变。Refresh 回调让「刚刚才需要的插件」在本次请求内被打开，而不用等下一次轮询。
@ask 为什么每个 fail-closed 的点都要配一个 Refresh 回调，而 fail-open 的点不需要？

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
@ask 为什么流式回复要设计成「credit（信用）」而不是简单的背压或一次性返回全部？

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
@ask 为什么 onRequest 明确禁止插件修改 tools / tool_choice / model / stream？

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
@ask TestPluginsImportOnlyCore 守的是什么边界？如果它不存在，最坏会发生什么？
