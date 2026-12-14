---
vsr: 1
kind: reading
id: magpie-runtime-surface-analysis
title: magpie 的运行时提供了什么（源码解析）
created: 2026-12-14
---

# magpie 的运行时提供了什么（源码解析）

> 对象：yetone/magpie，HEAD 6a9b0c26。这份是 `plans/03-runtime-surface.md` 的配套解析。
> 一句话：**「运行时」在 magpie 里不是一个东西，而是四层，每层的「提供」是一张独立的能力表。**

## 1. 四层与四张表

@file internal/pluginrt/pluginrt.go 27-33
@file internal/plugin/host.js 1-27
@file internal/middleware/middleware.go 1-20
@file internal/gui/assets/kernel.js 1-14

| 层 | 谁在跑 | 拿到的对象 | 信任级别 |
| --- | --- | --- | --- |
| 内置插件运行时 | magpie 进程 | `*pluginrt.Ctx` + 四个 Core 服务 | 最高（同一二进制） |
| 社区插件宿主 | Bun 子进程 | OpenCode 的 `PluginInput` + 七个钩子 | 低（第三方代码） |
| moejs | magpie 进程 / helper 进程 | 宿主 `SetGlobal` 装的名字 | 中（同进程但只有受控全局） |
| 窗口内核 | 窗口主页面 | `window.magpie` | 最高（同作用域） |
| 插件页面 | iframe | 三个只读权限 | 最低（opaque origin） |

## 2. 内置插件：四个 Core 服务

@file internal/pluginrt/pluginrt.go 27-33
@file internal/pluginrt/pluginrt.go 35-85

```go
const API = "1.0"
var Core = []string{"settings", "providers", "gateway", "window"}
```

`Core` 是宿主自己提供的服务，插件可以直接 `Requires` 而不需要别的插件 `Provide`。`New(ms)` 把四个名字预先放进 `services` map，`satisfied` 检查的就是这个 map。

注意：`Requires` 与 `Provides` 是**字符串**，不是 Go 接口。这是刻意的——插件之间只认名字，所以核心永远不用 import 插件，插件也不用 import 彼此。边界由 `TestPluginsImportOnlyCore` 守。

## 3. 内置插件：Ctx 给 Apply 的四件事

@file internal/pluginrt/pluginrt.go 103-136

| 方法 | 作用 | 撤销方式 |
| --- | --- | --- |
| `OnDispose(f)` | 登记撤销函数 | 关掉时倒序执行，每个都 recover |
| `Contribute(slot, key)` | 往窗口塞一个部件 | 随插件一起消失 |
| `Provide(name, v)` | 提供一个服务 | 自动登记一个 `delete(services, name)` |
| `Service(name)` | 查一个服务 | — |
| `Config` | 合成后的只读配置 | — |

`Apply` 能做的事全在这五个里。**没有「全局注册」这种后门**——这是关掉插件时能精确撤销的前提。

## 4. 内置插件：Parts、SetAt、Client

@file internal/pluginrt/pluginrt.go 35-85
@file internal/pluginrt/schema.go 50-177
@file internal/gui/assets/kernel.js 160-274

`Parts []Part{Slot, Key}` 是窗口部件。仓库里出现过的 slot：

| slot | 用它的插件 | 含义 |
| --- | --- | --- |
| `nav.page` | usage、gateway、routing、sessions、library | 侧栏一整页 |
| `settings.section` | otel | 设置页的一节 |
| `part` | groups、rotation、warmups | 页面里一块（`data-feature="<id>"`） |

`SetAt` 是设置页的落点（`"privacy #redactList"`），`Client` 是窗口里的脚本（`assets/plugins/<id>/`）。`Settings` 是 struct，`SchemaOf` 反射成 JSON Schema，窗口用 `ui.form` 直接画——**设置表单也是运行时提供的能力，插件只声明字段。**

## 5. 网关的五个扩展点：接口与失败策略

@file internal/gwmw/gwmw.go 1-20
@file internal/gwmw/gwmw.go 62-117
@file internal/usage/observe.go 19-56
@file internal/routes/routes.go 130-168
@file internal/gwtool/gwtool.go 1-72
@file internal/gwbudget/gwbudget.go 33-76

| 点位 | 接口 | 能做什么 | 失败策略 |
| --- | --- | --- | --- |
| observer | `usage.Observer`：`Serve/Bodies/Begin/Ledger` | 只读：看请求、看账本 | fail-open（不看就是不看） |
| router strategy | `routes.Strategy`：`Order(pool, seats) []int` | 只排序 | fail-open（回落原顺序） |
| middleware | `gwmw.Agent`：`Begin(Info) Run`，`Run` 有 `Request/Tried/Account/Wrap/End` | 改请求、改回复、拒绝、跳过账号 | fail-open（当没改） |
| tool | `gwtool.Gate/Serve/Served` | 提供或回答问题 | 没有服务就不提供也不回答 |
| budget | `gwbudget.Limiter` + `Limiting` | 额度限制 | **fail-closed**（503，什么都不发） |

同一个包 `gwmw` 里还有 `Masker`（脱敏），也是 fail-closed。**fail-open 与 fail-closed 的分界是数据流向**：改请求失败最坏是少一点上下文；脱敏失败最坏是把密钥发给厂商。

## 6. 扩展点由内置插件点亮

@file plugins/otel/otel.go 1-46
@file plugins/rotation/rotation.go 1-50
@file plugins/redact/redact.go 1-22
@file plugins/search/search.go 20-35
@file plugins/tools/tools.go 18-30
@file plugins/middleware/middleware.go 1-35

| 内置插件 | Apply 里做的事 | 点亮哪个点 |
| --- | --- | --- |
| `otel` | `usage.Observe(otlp.New())` | observer |
| `rotation` | 13 个 `routes.Register` | router strategy |
| `middleware` | `gwmw.Use(middleware.Chain{})` + `usage.Observe(middleware.Points())` | middleware + observer |
| `redact` | `masking.Masker` | masker |
| `search` | `gwtool.Serve(gwtool.WebSearch)` | tool |
| `tools` | `gwtool.Serve(gwtool.PluginTools)` | tool |
| `budget` | `gwbudget` 的 limiter | budget |

**「提供者」与「开关」是同一个东西**：关掉插件，点位就空了，网关回落到原行为。这也是为什么这些插件大多是 Essential。

## 7. 社区插件宿主：PluginInput 清单

@file internal/plugin/host.js 1-27
@file internal/plugin/host.js 1783-1807

`loadPlugins` 构造的 `input` 就是「宿主提供什么」的完整清单：

| 字段 | 提供什么 |
| --- | --- |
| `client` | OpenCode 的 client（`auth.set` 写到 magpie 的 plugin-auth.json、`config.get` 等）；其余请求返回 `{data: undefined}` |
| `project` / `directory` / `worktree` | 一个假的 OpenCode 工作区（`id: "magpie"`） |
| `serverUrl` | 一个假地址（`http://127.0.0.1:4096`） |
| `$` | Bun 的 shell |
| `magpie` | magpie 自己的扩展：`option/options`（用户设置）、`load/tag/usage/account`（上报）、`cardActions`、`askedOnlySearches`、`chatSearches`、`searchCards` |

**「照抄 PluginInput」是这个项目兼容 OpenCode 生态的核心手段**：插件代码一行不改就能跑。

## 8. 社区插件宿主：七个钩子

@file internal/plugin/host.js 2119-2161
@file internal/plugin/host.js 2206-2230
@file internal/plugin/host.js 2363-2400
@file internal/plugin/host.js 4475-4500

grep `host.js` 能确认它真正读取的钩子名只有这些：

| 钩子 | 提供什么能力 | 在哪里被调用 |
| --- | --- | --- |
| `config` | 改 OpenCode 的 config（模型、provider 名） | `loadPlugins` 之后 |
| `auth` | 签入一个 provider（`provider` 字段声明 id） | `auths()` |
| `provider` | 列模型 | 列模型时 |
| `tool` | 给一个工具（zod/JSON Schema） | 被包成 MCP 工具 |
| `search` | 提供搜索 | 搜索时 |
| `chat.headers` | 往请求加头 | 发请求前 |

`gatewayRequest` 是另一条线：`magpie.hooks` 声明的异步请求钩子（`onRequest`/`onResponse`/`onSignIn`），在 Bun 里可以 await I/O，跑在 JS 中间件之前。

## 9. 社区插件：禁止改的东西

@file internal/plugin/host.js 1947-1975

请求钩子的返回值必须是合法 JSON 对象，并且**明确禁止**改 `tools` / `tool_choice` / `function_call` / `functions` / `toolConfig` / `model` / `stream`。理由写在代码注释里：网关已经按 key 校验过 model，客户端也期待它请求的流式方式。改了就整次回滚，并且这次不回 `onResponse`。

**能力清单要配一张禁止清单**，否则读的人会以为什么都能改。

## 10. moejs：只装 console

@file internal/middleware/middleware.go 263-291
@file internal/agentplug/agentplug.go 456-475
@file internal/coderun/script.go 111-140
@file internal/coderun/script.go 560-613

| 调用面 | 装了什么全局 |
| --- | --- |
| 网关中间件 | `console`（五个方法转 NativeFunc，写进 magpie 日志） |
| agent 插件 | `console` |
| `run_code` 脚本 | `console`、`tools`（Proxy 包 `__magpieTools`，取不到的名字去问路由器）、`skills`（`__magpieSkillSrc` 按需编译）、`args` |
| 浏览器 `run` 脚本 | 同 run_code，外加一段 `browserRunPrelude` 把 `browser.<action>` 变成工具调用 |

裸运行时（`moejs.Options{}`）没有定时器、没有 fetch、没有 Node API。**「什么都不给」让宿主能精确决定给什么**——这是 moejs 与 Bun 最根本的区别。

## 11. 窗口内核：window.magpie

@file internal/gui/assets/kernel.js 15-38
@file internal/gui/assets/kernel.js 160-274
@file internal/gui/builtins.go 28-60

| API | 作用 |
| --- | --- |
| `plugin(id, setup)` | 注册；`setup` 拿到 ctx（config / onConfig / onDispose / slots.add / ui / broke） |
| `start()` | app.js 准备好后统一 mount 所有页面 |
| `call(key, hook, …)` | 带错误边界地调 hook；坏页短路，其他页照常 |
| `strings(dict)` | 插件自己的多语言词条，合并进 i18n |
| `page(key)` / `pages()` | 查询已注册页面 |
| `configure(id, config)` | 设置变化时推给插件（只在真的变了时调 onConfig） |

`ui` 是 kit：`el`、`button`、`toggle`、`menu`（走 App 自己的菜单，绝不用原生 select）、`row`、`form(schema, values, onChange)`——`form` 直接吃第 4 节那个 schema。

`builtinsState`（`internal/gui/builtins.go`）把合成后的配置、运行态、schema、InUse 文案一起交给前端；一个插件「在用」时开关是禁用的。

## 12. 插件页面：三个只读权限

@file internal/plugin/page.go 20-56
@file internal/plugin/page.go 98-106
@file internal/gui/pluginpage.go 36-49
@file internal/gui/pluginpage.go 247-272

社区插件页面拿不到 `window.magpie`。它的能力是：

| 项 | 值 |
| --- | --- |
| 运行环境 | `<iframe sandbox="allow-scripts">`，opaque origin |
| 文件来源 | `/_magpie/plugin/<token>/`，token = HMAC(spec + 本次运行密钥) |
| CSP | `sandbox allow-scripts; default-src 'none'; connect-src 'none'; frame-src 'none'` |
| 能读的数据 | 只能读 `magpie.permissions` 声明过的：`usage:summary`、`usage:day`、`providers:list` |
| 读数据的方式 | 向窗口发消息，窗口再向 `/api/plugin-pages/read` 换 |

**「提供什么」也可以是否定式的**：明确列出只能读哪三个东西，比写「有沙箱」有用得多。

## 13. 运行时还提供「怎么死」

@file internal/proc/tree.go 1-60
@file internal/plugin/host.go 170-240
@file internal/middleware/middleware.go 58-65

| 层 | 边界 |
| --- | --- |
| 社区插件进程 | 进程树（Windows job object，`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），宿主死则全树死 |
| 社区插件流 | credit 窗口 512 KiB、总预算 64 MiB、192 个并发调用、单帧 64 KiB、单行 32 MiB |
| 社区插件内存 | `watchHeavy` 超界发 `heavy` 事件，Go 回收整个宿主 |
| 网关中间件 | 15s（onRequest/onProvider/onAccount）、5s（onResponse）、1s（onEvent）、15s（load） |
| 策略 / onUsage | 5s / 1s，队列 1024 行 |
| run_code | 50s、100 次调用、8 并发、512 MB、结果 40000 字节 |
| 浏览器脚本 | 100s、60 次调用、1 并发、256 MB、结果 30000 字节 |

**读「运行时提供了什么」，别漏掉「它保证怎么结束」**——上限表比能力表更能说明设计者的担心。

## 14. 一张对照表

@file internal/pluginrt/pluginrt.go 103-136
@file internal/plugin/host.js 1783-1807
@file internal/gui/assets/kernel.js 160-274
@file internal/gui/pluginpage.go 247-272

| 层 | 核心对象 | 能力数量 | 隔离 |
| --- | --- | --- | --- |
| 内置插件 | `Ctx` + 4 个 Core 服务 + 5 个扩展点 | 多（同进程） | 无（同二进制） |
| 社区插件 | `PluginInput` + 6 个钩子 + 1 条 request hooks 线 | 多（跨进程） | 进程 + 协议 |
| moejs | `console`（+ run_code 的 tools/skills/args） | 极少 | 同进程，受控全局 |
| 窗口内核 | `window.magpie` | 中 | 无（同作用域） |
| 插件页面 | 3 个只读权限 | 极少 | iframe + CSP |
