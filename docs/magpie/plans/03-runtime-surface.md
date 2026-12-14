---
vsr: 1
kind: plan
id: magpie-runtime-surface
title: magpie 的运行时提供了什么
repo: magpie
created: 2026-12-14
---

# magpie 的运行时提供了什么

> 仓库 yetone/magpie，锚定 HEAD 6a9b0c26。这一篇回答用户第二问：**「运行时提供了哪些东西」**。
> 「运行时」在这个项目里有四层，各有各的「提供」：内置插件运行时（服务与扩展点）、社区插件宿主（给 JS 的那套 API）、moejs（给 JS 的那套全局）、窗口内核（给页面那套 API）。

## 1. 四层运行时，四张能力表

@file internal/pluginrt/pluginrt.go 27-33
@file internal/plugin/host.js 1-27
@file internal/middleware/middleware.go 1-20
@file internal/gui/assets/kernel.js 1-14
@note 内置插件拿到的是 Go 的 Ctx（Provide/Service/Contribute/OnDispose）与宿主自带的四个服务；社区插件拿到的是 OpenCode 的 PluginInput（client/tui/app/config/$）；moejs 里的 JS 拿到的是宿主 SetGlobal 装进去的几个名字；页面拿到的是 window.magpie（plugin/start/call/strings/ui）。
@learn 「运行时提供什么」= 「它愿意把哪些能力交出去」；每层的答案都不一样，因为它们信任程度不同。
@habit 读任何插件系统，先列一张「宿主提供 / 插件提供」两列表。

## 2. 内置插件：宿主自带的四个服务

@file internal/pluginrt/pluginrt.go 27-33
@file internal/pluginrt/pluginrt.go 103-136
@note Core 只有四个：settings、providers、gateway、window。插件通过 Requires 声明「我要这几个」，通过 Provide 把自己提供的服务交出去。Ctx 给 Apply 四件事：OnDispose（关掉时撤销）、Contribute（往窗口塞部件）、Provide/Service（服务注册与查找）、只读 Config。
@learn 服务名是最小接口：插件之间只认名字，不认类型，于是核心永远不用 import 插件。
@habit 设计插件系统时，先把「核心提供什么」压缩到最短的一列。

## 3. 内置插件：窗口部件与设置

@file internal/pluginrt/pluginrt.go 35-85
@file internal/pluginrt/schema.go 50-177
@file internal/gui/assets/kernel.js 160-274
@note Manifest 里与「提供」有关的三项：Parts（窗口部件，slot + key，比如 nav.page / settings.section / part）、SetAt（设置页的落点，如 "privacy #redactList"）、Client（窗口里的脚本/CSS，在 assets/plugins/<id>/ 下）。Settings 是一个 struct，SchemaOf 反射成 JSON Schema，窗口用 ui.form 直接画。
@learn 「页面」也是运行时提供的一种能力：插件不自己造路由，只声明一个 slot。
@habit 看到 slot/part 这类词，先找宿主的插槽定义表。

## 4. 网关的五个扩展点

@file internal/gwmw/gwmw.go 1-20
@file internal/gwmw/gwmw.go 62-117
@file internal/usage/observe.go 19-56
@file internal/routes/routes.go 130-168
@file internal/gwtool/gwtool.go 1-72
@file internal/gwbudget/gwbudget.go 33-76
@note 网关对外开放五个点位，每个都有自己的接口与失败策略：observer（只读，fail-open）、router strategy（只排序，fail-open）、middleware（改请求/回复，fail-open）、tool（有 gate，没有服务就不提供）、budget（fail-closed）。它们分散在 internal/gwmw、internal/usage、internal/routes、internal/gwtool、internal/gwbudget 五个包里。
@learn 扩展点不是「一个大接口」，而是按数据流向拆开的五个小接口；每个的失败策略由最坏后果决定。
@habit 读扩展点先问：它能不能只读？失败了最坏是什么？

## 5. 扩展点怎么被插件点亮

@file plugins/otel/otel.go 1-46
@file plugins/rotation/rotation.go 1-50
@file plugins/redact/redact.go 1-22
@file plugins/search/search.go 20-35
@file plugins/tools/tools.go 18-30
@file plugins/middleware/middleware.go 1-35
@note 每个扩展点都有对应的内置插件，Apply 里只有一句「注册 + OnDispose」。otel → usage.Observe；rotation → routes.Register（13 个策略）；redact → masking.Masker；search/tools → gwtool.Serve；middleware → gwmw.Use + usage.Observe。关掉插件，点位就空了，网关回落到原行为。
@learn 扩展点的「提供者」和「开关」是同一个东西：一个内置插件。
@habit 看到一个点位，去找 plugins/ 下哪个包 Apply 了它。

## 6. 社区插件宿主：给 JS 的那套 API

@file internal/plugin/host.js 1-27
@file internal/plugin/host.js 1783-1807
@file internal/plugin/host.js 2119-2161
@note host.js 给插件的是 OpenCode 的 PluginInput：client（auth.set / config.get 等）、tui.showToast、app.log、Bun 的 $、以及 magpie 自己的 magpie 命名空间（option/options/load/tag/usage/account/cardActions）。插件通过钩子把能力挂上来：config、auth、provider、tool、search、chat.headers。
@learn 兼容一个生态的最省力方式：照抄它的 PluginInput，插件不用改。
@habit 读宿主代码，先找它构造 input 的那一段——那就是「提供什么」的清单。

## 7. 社区插件宿主：钩子与它禁止的事

@file internal/plugin/host.js 1947-1975
@file internal/plugin/host.js 2206-2230
@file internal/plugin/host.js 2363-2400
@note 请求钩子有独立超时（100–30000ms，默认 1000）与整链预算；返回值必须是合法 JSON 对象；**明确禁止**改 tools / tool_choice / function_call / functions / toolConfig / model / stream——因为网关已按 key 校验过 model。工具钩子被包成 MCP 工具 `<plugin>_<tool>`，参数 schema 从 zod 转 JSON Schema。
@learn 「提供了什么」要配一张「禁止什么」；只写能力清单，读的人会以为什么都能改。
@habit 读第三方接入代码，先 grep「changed」这类报错文案。

## 8. moejs：给 JS 的全局

@file internal/middleware/middleware.go 263-291
@file internal/agentplug/agentplug.go 456-475
@file internal/coderun/script.go 111-140
@file internal/coderun/script.go 560-613
@note 中间件与 agent 插件只装 `console`；run_code 脚本装 `console`、`tools`（Proxy 包一层，取不到的名字去问路由器）、`skills`（按需编译 code.js）、`args`。没有定时器、没有 fetch、没有 Node API——这不是遗漏，是能力清单本身。
@learn 一个「什么都不给」的运行时，反而让宿主能精确决定给什么。
@habit 读嵌入式引擎，先找 SetGlobal 的调用点，那就是全部能力。

## 9. 窗口内核：给页面的 API

@file internal/gui/assets/kernel.js 15-38
@file internal/gui/assets/kernel.js 160-274
@file internal/gui/builtins.go 28-60
@note window.magpie 提供：plugin(id, setup)（注册，setup 拿到 ctx）、start()（app.js 准备好后统一 mount）、call(key, hook, …)（带错误边界地调 hook）、strings(dict)（多语言）、page/pages（查询）、configure(id, config)（设置变化）。ctx 里还有 ui（el/button/toggle/menu/row/form）与 broke（页面异步崩了也能报）。
@learn 内核 API 越窄，页面越不容易互相踩；错误边界放在 call 这一层，插件不用自己写 try/catch。
@habit 读前端插件宿主，先读它暴露的全局对象。

## 10. 社区插件页面：被刻意收窄的 API

@file internal/plugin/page.go 20-56
@file internal/plugin/page.go 98-106
@file internal/gui/pluginpage.go 36-49
@file internal/gui/pluginpage.go 247-272
@note 社区插件页面拿不到 window.magpie。它在一个 sandbox="allow-scripts" 的 iframe 里，origin 是 opaque，CSP 是 default-src 'none'、connect-src 'none'，只能加载自己文件夹里的文件。它要读 magpie 的数据，必须先在 package.json 的 magpie.permissions 里声明（usage:summary、usage:day、providers:list），窗口再向 /api/plugin-pages/read 换。
@learn 「提供什么」也可以是否定式的：明确列出只能读哪三个东西。
@habit 读 iframe 相关代码，先看 CSP 与 permissions 两张白名单。

## 11. 进程与生命周期：运行时还提供了「怎么死」

@file internal/proc/tree.go 1-60
@file internal/plugin/host.go 170-240
@file internal/middleware/middleware.go 58-65
@note 运行时不只提供能力，还提供「边界」：社区插件跑在进程树里（Windows 是 job object，`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），宿主死则全树死；流控有 credit 与 192 个并发上限；中间件有四个超时（15s/5s/1s/15s）。
@learn 读「运行时提供了什么」，别漏掉「它保证怎么结束」。
@habit 给每个扩展点写清「超时多少、超了怎么办」。

## 12. 一张对照表收尾

@file internal/pluginrt/pluginrt.go 103-136
@file internal/plugin/host.js 1783-1807
@file internal/gui/assets/kernel.js 160-274
@file internal/gui/pluginpage.go 247-272
@note 四层运行时提供的核心对象：内置插件 = Ctx + 四个 Core 服务 + 五个扩展点；社区插件 = PluginInput + 七个钩子；moejs = console（以及 run_code 的 tools/skills/args）；页面 = window.magpie（可信）/ 三个只读权限（不可信）。
@learn 把四层放一张表里，才能回答「运行时提供了什么」而不混淆。
@habit 收尾用一张表，比再写一段话有用。
