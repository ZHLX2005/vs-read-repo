# magpie 怎么用 github.com/MoeForge/moejs

这份文档回答一个问题：**magpie 项目是怎么使用 `github.com/MoeForge/moejs v0.1.0` 这个包的？**
用 **Read Repo（vs-read-repo）** 的 VSR 格式写成，可以直接导入插件侧栏按顺序读，也可以当普通 Markdown 看。

一句话结论：**moejs 是 magpie 进程内的一个纯 Go JavaScript 引擎，magpie 只用它跑三件「必须在进程内、又必须是 JS」的事**——
网关中间件（`onRequest`/`onAccount`/`onProvider`/`onEvent`/`onResponse`、`strategies`、`onUsage`）、
agent 插件（`agent` 导出 + `connect`）、以及 `run_code` 脚本（放在 `magpie run-code-helper` 子进程里）。
插件代码永远不编进 magpie 的二进制：它被编译成一个 `*moejs.Module`，再在若干个 `*moejs.Runtime` 里执行。

## 读的是哪个仓库

| 项 | 值 |
| --- | --- |
| 参考仓库 | `D:\a_other\nxkvrepo\magpie`（GitHub: `yetone/magpie`，Go + JavaScript） |
| HEAD | `6a9b0c266c5fa0681326000abc38f2df4c0219a0`（2026-12-13） |
| 依赖版本 | `go.mod:6` → `github.com/MoeForge/moejs v0.1.0`（`moego` 只作 `// indirect` 出现） |
| 相关代码 | `internal/jsmod/jsmod.go`（56 行，唯一编译入口）、`internal/middleware/`（middleware.go 527、run.go 525、points.go 543、account.go 179）、`internal/agentplug/agentplug.go`（930 行）、`internal/coderun/`（script.go 613、helper.go 280）、`internal/gateway/hub_code.go`（272 行）、`browser_run.go`（138 行）、`main.go` + `main_test.go`（notices） |
| 权威文档 | `docs/subsystems/gateway-middleware.md`、`docs/subsystems/mcp-router.md`、`docs/subsystems/agent-wiring.md`、`docs/reference.md`、`site/public/docs/plugins.html` |

> 本机另有一个同名但完全无关的项目（Windows 超分工具 `Blinue/Magpie`，C++/HLSL）。
> 本文档**只**关于 `yetone/magpie`。

## 文件

| 文件 | 内容 |
| --- | --- |
| [`plans/moejs.md`](plans/moejs.md) | 阅读计划：18 步，从依赖形状 → 为什么不是 Bun → 唯一的编译入口 → 中间件主线（装载/调用/超时/回收/ctx/流式）→ agent 插件 → 子进程里的脚本 → 沙箱面 → 引擎线程契约 → 验证 |
| [`readings/moejs.md`](readings/moejs.md) | 源码解析：四个调用面对照表、依赖与 notices 的钉法、Interrupt/disarm 时序、ReleaseCallData 的时机、`ctx` 的拼法、SSE 三种模式、上限表、四个最容易读错的地方 |

## 一句话记住

| 问题 | 答案 |
| --- | --- |
| moejs 是什么 | 一个纯 Go 的 JavaScript 引擎（支持 ES 模块、async/await、Proxy、BigInt，带 Intl 数据） |
| 用在哪 | 进程内：网关中间件、agent 插件；子进程内：`run_code` / 浏览器脚本 |
| 为什么不用 Bun | 中间件坐在每个请求和每个流式事件上，钩子约 1µs，往返 Bun 要几十 µs（文档唯一给出的理由） |
| 插件怎么加载 | `jsmod.Compile`（`moejs.Compile` + `moejs.Link`），import 只能是插件旁边的文件，没有 `node_modules` |
| 一个插件跑几份 | 编译一次（`Module` 不可变），运行时按需：中间件池化、agent 常驻、脚本用完即弃 |
| 能做什么 | 只有宿主 `SetGlobal` 装上去的东西：`console`、`ctx`、`tools`、`skills`、`args`；没有定时器、`fetch`、Node API |

## 怎么生成「完整阅读流程」文档

在侧栏「阅读计划」里，每份计划那一行右侧有一个 📖 按钮（悬停可见），点它会生成一份
`export/<id>-flow.md`：把整条路线摊开成总览表 + 每一步的「读这些 / 为什么先读 / 能学到什么 /
可以养成什么习惯 / 自检勾选框」，并在编辑器里打开。计划改了重新点一次即可。

## 路径约定（重要）

所有 `@file` 里的路径都是**相对于 magpie 仓库根目录**的。

1. 用 VS Code 打开 `D:\a_other\nxkvrepo\magpie` 作为工作区；
2. 让插件读到这份文档库：命令面板 → 「Read Repo: 选择文档库目录」，选 `D:\a_js\app_ext\vs-read-repo\docs`
   （或直接在用户设置里写 `vsr.libraryDir`，全局生效）；工作区名 `magpie` 与组目录同名，会自动绑定；
3. 侧栏「阅读计划」现在有九份计划；这份是其中的「moejs 的用法」。

## 和另外几篇的分工

| 主题 | 讲什么 | 本篇不重复的部分 |
| --- | --- | --- |
| [`bun-runtime.md`](bun-runtime.md) | Bun 这条线（下载/状态机/启动/环境）+ UI 插件 | 只取「中间件故意不跑 Bun」这条反面证据 |
| [`host-js.md`](host-js.md) | 子进程协议内部、credit 流控、fetch 拦截 | 不涉及，moejs 不在这条协议上 |
| [`plugin-system.md`](plugin-system.md) | 内置插件注册表、Manifest、Reconcile | 只取「中间件是内置插件 `middleware` 注册到网关的」这一点 |
| [`ui-backend.md`](ui-backend.md) | JSON API、前端启动、页面桥 | 不涉及 |
| **本篇** | **moejs 这个依赖本身：谁 import、怎么编译、怎么调、怎么超时、怎么回收、怎么隔离** | — |

## 为什么值得单独读这一篇

- **它是一个「嵌入式引擎」的完整用法样本**：编译一次、多个运行时、JSON 进 JSON 出、原生函数注入、中断与内存上限、单 goroutine 契约——每一条都在 magpie 的代码里有对应写法；
- **它解释了 magpie 的一条架构边界**：哪些 JS 在进程内、哪些在 Bun 子进程、哪些在 helper 进程，以及为什么；
- **它把几个真实的并发事故钉在行号上**：#3742（迟到的中断打到下一个调用）、#3727（同上的 agent 版）、#3383（长回复攥着请求体）、#3695（一个 runtime 被多个 goroutine 用）、#8781（堆监视器与解释器同时到限）；
- **它的「沙箱」不是权限系统**：没有 `fetch`/`fs`/`setTimeout`，是因为宿主没装；`run_code` 能整体被杀，是因为它另起进程。读懂这两句话，就不会把「纯 Go 引擎」误当成安全边界。
