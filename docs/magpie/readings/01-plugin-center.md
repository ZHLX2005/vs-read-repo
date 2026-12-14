---
vsr: 1
kind: reading
id: magpie-plugin-center-analysis
title: magpie 插件中心与跨语言边界（源码解析）
created: 2026-12-14
---

# magpie 插件中心与跨语言边界（源码解析）

> 对象：yetone/magpie（Go + JavaScript），HEAD 6a9b0c26。路径相对仓库根目录。
> 这份是 `plans/01-plugin-center.md` 的配套解析。一句话回答用户最开始的疑问：
> **「跨语言和插件中心」在 magpie 里其实是四层东西叠在一起，而不是一个插件系统。**

## 1. 四层，一张图

@file plugins/all/all.go 1-20
@file internal/plugin/store.go 1-17
@file internal/jsmod/jsmod.go 1-20
@file internal/gui/assets/kernel.js 1-14

```
                    编译期                     运行期（进程）              运行期（语言/浏览器）
内置插件    plugins/*.go → pluginrt.Manifest   magpie 自己              Go 接口
社区插件    npm 包 → plugins/                  Bun 子进程 host.js        JS（OpenCode 插件 API）
JS 引擎     moejs 编进二进制                   magpie 进程 或 helper     moejs 里的 JS 全局
UI 插件     assets/plugins/<id>/              magpie 窗口              同作用域 / iframe
```

四层之间**没有统一基类**，只有约定与协议。这就是为什么文档里「插件」这个词反复出现却各指一事：

| 层 | 谁写的 | 跑在哪 | 失败半径 |
| --- | --- | --- | --- |
| 内置插件 | magpie 自己 | magpie 进程 | 自己不可用（Apply 回滚），其他照常 |
| 社区插件 | 第三方（OpenCode 生态） | Bun 子进程 | 自己不可用；host 整体崩溃则整批重来 |
| moejs 中间件 | 第三方 | magpie 网关进程 | 自己不可用；超时则坐出本请求 |
| 插件页面 | 第三方 | 窗口里的 iframe | 只有那一页（opaque origin） |

## 2. 内置插件：Manifest 就是全部契约

@file internal/pluginrt/pluginrt.go 27-33
@file internal/pluginrt/pluginrt.go 35-85
@file internal/pluginrt/pluginrt.go 138-162
@file plugins/all/all.go 1-20
@file main.go 1-28

`API = "1.0"`，`Core` 是宿主自带的四个服务 `settings / providers / gateway / window`。`Manifest` 的字段分四组：

- 身份与兼容：`ID`、`API`（caret 范围，`Compatible` 要求同 major、minor 不高于宿主）。
- 依赖：`Requires` / `Provides`（服务名）。
- 展示与「在用」：`Name`/`Sub`（英文，窗口翻译）、`One`/`Many`、`InUse func() (int, error)`。`InUse` 返回 error 时按「在用」处理——未知绝不等于没用。
- 行为：`Apply`、`Parts`（窗口部件）、`SetAt`/`Opens`、`Defaults`/`Settings`、`Client`。

注册是 `init()` 自注册，重复 ID panic。边界由 `TestPluginsImportOnlyCore` 用 AST 扫描守着：只有 `main.go` 能通过 `plugins/all` 导入插件，`plugins/` 里的包不能互相 import。

**一个容易被误读的点**：全仓 `plugins/` 里搜不到 `c.Provide(` 或 `Provides:`。也就是说 `pending` 状态、依赖传递闭包、dispose 的依赖排序，目前**没有真实插件在走**——它们是给未来留的能力。读代码时不要以为现网有依赖链。

## 3. 生命周期：Reconcile 的两段

@file internal/pluginrt/pluginrt.go 221-316
@file internal/pluginrt/pluginrt.go 318-342
@file internal/pluginrt/pluginrt.go 344-364

1. **关**：算出「不再想要」的集合，再不断扩张——任何 Require 了「将关插件所提供的服务」的插件也一起关，直到闭包稳定；然后按 `order`（apply 顺序）**倒序** dispose。倒序是为了让服务在被使用者释放之后再撤销。
2. **开**：反复扫描，凡「想要 + 依赖已提供 + API 兼容」就 apply，一轮有新的起来就再来一轮，直到稳定。这样不依赖插件声明顺序。

状态五种：`off` / `pending`（开着但等的服务没人提供，会打日志）/ `active` / `failed`（Apply 返回错、panic、或 API 不兼容；已注册的东西全部回滚）/ `disposed`。`apply` 里包了 recover，`undo` 里每个 disposer 也各自 recover——**单个插件失败不影响其他插件**。

## 4. 配置：四层合成与来源

@file internal/pluginrt/config.go 24-50
@file internal/pluginrt/config.go 126-196
@file internal/pluginrt/config.go 197-218
@file internal/pluginrt/config.go 334-362
@file internal/pluginrt/schema.go 50-177

`plugins.yml` 只有三样东西：`preset`（`essentials` 或 `all`）、`settled`（文件被升到哪一版默认值）、`plugins`（用户自己的行）。`Compose` 逐字段叠四层，每个值都记住来源（`Source`）：

1. `default`：全开，取 `Manifest.Defaults`。
2. `preset`：选 Essentials 时，非 Essential 的关掉。
3. `user`：plugins.yml 的行。配置项按 key 深合并；Schema 不允许的值（手改文件改出来的）被丢弃，保留下一层的值，但文件里那行不删。
4. `in use`：`InUse > 0` 就强制开，来源记为 `in use`。理由：关掉之后它的东西还在工作，却没有地方看和改。

`Settle` 负责版本迁移：文件不存在就写一份 `preset: all`；`settled` 低于当前值就把旧的 Essentials 升成 All，但保留用户自己的行。写入用跨进程文件锁 + 进程内 mutex，整文件 temp+sync+rename，旧文件留成 `.bak`。**解析失败的文件绝不覆盖**：用户自己去修。

`Settings` 是一个 Go struct，`SchemaOf` 用反射生成 JSON Schema（含 `x-order` 保序）。画不出来的类型、解析不了的标签、没有 title 的字段，都在 `Register` 时 panic——「编程错误要在启动时炸，而不是等用户打开设置页才发现表单是空的」。

## 5. 内置插件的最小样本

@file plugins/usage/usage.go 9-16
@file plugins/groups/groups.go 1-31
@file plugins/otel/otel.go 1-46

三个最小形态，正好覆盖 Manifest 的表达力：

| 插件 | 有什么 | 说明 |
| --- | --- | --- |
| `usage` | 只有 `Parts` + `Client` | 纯界面：一块页面，没有任何 Apply |
| `groups` | `Apply` 里一句 `c.OnDispose(provider.ServeGroups())` | 「占一个服务门」：关掉时门一松，网关就不再列也不再路由用户自己的组 |
| `otel` | `Parts` + `Client` + `Settings` + `Apply` | 三者都有：页面、设置、以及注册一个 observer |

14 个内置插件里 9 个 Essential（budget、gateway、middleware、redact、rotation、routing、search、tools、usage），其余是 groups、library、sessions、warmups、otel。

## 6. 社区插件：两端各管什么

@file internal/plugin/host.go 1266-1318
@file internal/plugin/host.go 1319-1400
@file internal/plugin/host.go 2249-2260
@file internal/plugin/host.js 1-27

`host.go` 是父进程（Go）的管理端，`host.js` 是子进程（Bun）的运行时。**它们不是两份实现，而是同一条协议的两端。**

| 维度 | host.go | host.js |
| --- | --- | --- |
| 角色 | 客户端 + 管理者 | 服务端 + 运行时 |
| 进程 | `exec.Cmd` + `proc.Tree` | Bun，`--preload opens.js` |
| 通信 | stdin 写、stdout 读、stderr 当日志 | `readline` 读 stdin、`process.stdout` 写 |
| 决定 | 能不能、多少个、多久、死了怎么办 | 插件怎么 import、请求怎么发、帧怎么切 |
| 持久化 | plugins.json / plugins/ / plugin-auth.json / plugin-tools.json | 只发事件，不写盘 |

`startOn` 是「造一个能用的宿主」的工厂：脚本落盘 → 目录 → 路径快照 → 环境与进程 → 结构体与四个 goroutine → `init`（一次交清路径、配置、清单、上限）→ 记账。失败时返回 `crashed` 让外层换 Bun 重试。

## 7. 社区插件：上限表

@file internal/plugin/host.go 170-240
@file internal/plugin/host.js 226-250
@file internal/plugin/host.js 399-419

流控是信用制（credit）。关键数字都在 `host.go` 的常量块里：

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `streamWindow` | 512 KiB | 一个 fetch 起步拿到的窗口 |
| `streamBudget` | 64 MiB | 所有活跃流共享的预算 |
| `maxFrame` | 64 KiB | 单帧上限 |
| `frameOverhead` | 2048 | 每帧除了字节还花掉的「结构开销」 |
| `rpcReserve` | 64 | 留给普通 RPC 的名额 |
| `maxWireLine` | 32 MiB | 单行上限，超了视为子进程永远不换行，直接失败 host |
| `maxHeadBytes` / `maxHeadEntries` | 64 KiB / 256 | 头部信封上限 |
| `streamWait` | 1 min | 窗口全被占时 fetch 等待多久 |

`callLimit() = streamLimit() + rpcReserve = 128 + 64 = 192`。`watchHeavy` 在内存超界时发 `{event:"heavy"}`，Go 收到后回收整个宿主——这是「定期替换」而不是「限制」。

## 8. 社区插件：钩子面

@file internal/plugin/host.js 1783-1860
@file internal/plugin/host.js 2119-2161
@file internal/plugin/host.js 2164-2210
@file internal/plugin/host.js 2206-2230
@file internal/plugin/host.js 4475-4500

`loadPlugins` 并行加载每个插件（一个慢/卡不拖住其他），每个先跑 `config` 钩子再收集钩子。`host.js` 里真正读取的钩子名（grep 可验）：`config`、`auth`、`provider`、`tool`、`search`、`chat.headers`。

`auths()` 把 provider id 映射到「由哪个插件的 auth 钩子服务」：后加载的覆盖先加载的，但**第三方包永远不能从 `@magpie-community` 包手里抢走一个 id**，除非用户在 `plugins.json` 的 `prefer` 里明确指定。

`chat.headers` 是唯一在请求路径上改头部的地方，注释写明「theirs winning」——插件加的头部赢过 magpie 自己的。

## 9. 第三种执行面：moejs 被用在哪四处

@file internal/jsmod/jsmod.go 1-56
@file internal/middleware/middleware.go 1-20
@file internal/agentplug/agentplug.go 1-20
@file internal/coderun/script.go 1-30
@file internal/gateway/hub_code.go 17-28

| 调用面 | 包 | 进程 | 模块怎么来 | 运行时怎么来 |
| --- | --- | --- | --- | --- |
| 网关中间件 | `internal/middleware` | magpie 自己 | `jsmod.Compile` | 每个中间件一个 `sync.Pool`，每请求借一个 |
| agent 插件 | `internal/agentplug` | magpie 自己 | `jsmod.Compile` | 每个 agent 一个，长期持有 |
| `run_code` 脚本 | `internal/coderun` + `internal/gateway` | `magpie run-code-helper` 子进程 | 脚本是字符串，`CompileScript` | 每个脚本一个，用完即弃 |
| 浏览器 `run` 脚本 | `internal/gateway/browser_run.go` | 同上 | 同上（前面拼一段 prelude） | 同上 |

前两处走 `jsmod`（插件模块），后两处不走（跑的是「一段脚本」）。为什么中间件不跑 Bun，仓库里的理由只有一个：**它坐在每个请求和每个流式事件上，一次回复要流几千个事件；一个事件的钩子约一微秒，而往返 Bun 要几十微秒。**

## 10. moejs 的能力边界

@file internal/jsmod/jsmod.go 20-56
@file internal/coderun/script.go 111-140
@file internal/agentplug/agentplug.go 456-475

`jsmod.Compile(root, file, what)` 做三件事：读文件 + `moejs.Compile`；`moejs.Link` 链接 import（只接受 `./` 与 `../`，别的直接报错 `imports only files beside it; bundle packages into it`）；解析出的路径必须落在 `root` 之内。**没有 node_modules 不是遗漏，是设计**：依赖解析从运行时挪到发布时。

裸运行时（`moejs.Options{}`）的边界：

- 没有定时器（`setTimeout` 要另装 `eventloop` 包，magpie 没装）；
- 没有 `fetch`（要另装 `webapi` 包，magpie 没装）；
- 没有 Node API；
- 内建对象全进程构建一次、深度冻结、所有 runtime 共享（除非 `MutableIntrinsics`）。

所以 magpie 装上去的全局只有自己给的那几个：中间件与 agent 插件装 `console`；`run_code` 装 `console`、`tools`（Proxy）、`skills`、`args`。

## 11. UI 的两套隔离

@file internal/gui/assets/kernel.js 15-38
@file internal/gui/assets/kernel.js 62-110
@file internal/gui/assets/kernel.js 160-274
@file internal/gui/pluginpage.go 247-266
@file internal/plugin/page.go 20-56

**内置插件页面**：`kernel.js` 在 `i18n.js` 之后、插件脚本和 `app.js` 之前加载，所有 classic script 共享一个作用域。`magpie.plugin(id, setup)` 注册，`slots.add("page", part)` 把 `<main class="view">` 插到 index.html 的 `<template data-slot="page">` 位置。hook 抛错被 `run` 接住，整页换成「This page stopped working」+ Try again；坏页之后的 hook 全部短路。**同作用域、无沙箱、有错误边界。**

**社区插件页面**：`package.json` 的 `magpie.page` 变成 iframe，`sandbox="allow-scripts"`、opaque origin、token 是「spec + 本次运行密钥」的 HMAC、CSP 是 `sandbox allow-scripts; default-src 'none'; …`。它能读的东西必须先在 `magpie.permissions` 里声明（`usage:summary`、`usage:day`、`providers:list`），服务端再校验一次。

## 12. 最容易读错的四件事

@file internal/pluginrt/pluginrt.go 91-101
@file internal/middleware/middleware.go 58-65
@file internal/plugin/host.go 172-240
@file internal/plugin/page.go 98-106

1. **没有操作系统级沙箱**。社区插件以当前用户身份跑在普通 Bun 子进程里，能读文件、能连网、能起进程。官方原话是「Installing a plugin is trusting it」。真正存在的是一套「影响半径约束」。
2. **`Provides` 目前没人用**。依赖链、pending、依赖排序都是未启用的能力。
3. **moejs 不是「另一个 Bun」**。它没有定时器、没有 fetch、没有 Node API、没有 node_modules；能力全靠宿主装。
4. **「沙箱」这个词在这个仓库里只对插件页面成立**，且不覆盖同一个包的请求钩子和本地服务。
