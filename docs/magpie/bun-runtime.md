# magpie：Bun 运行时与 UI 插件 · 阅读计划与源码解析

这份文档回答四个问题：

1. **magpie 为什么选 Bun？**
2. **Bun 和 Node.js 有什么区别？**
3. **Bun 在 Go 代码里怎么用、怎么开发？**
4. **UI 里的插件是怎么实现的？**

用 **Read Repo（vs-read-repo）** 的 VSR 格式写成，可以直接导入插件侧栏按顺序读，也可以当普通 Markdown 看。

一句话结论先放在前面：magpie 选 Bun 是因为插件本来就是 **OpenCode 的 npm 插件**——Bun 能直接跑 TypeScript、能当 npm 安装器、能由程序自己下载校验，于是 Go 桌面应用不必要求用户装 Node；而热路径上的 JS（网关中间件）反而**故意不跑**在 Bun 上，跑在 Go 里的 moejs。UI 里的「插件」有两套完全不同的东西：内置插件（同作用域、无沙箱、有错误边界）和社区插件页面（随机 token + CSP + `sandbox="allow-scripts"` iframe + postMessage 白名单）。

## 读的是哪个仓库

| 项 | 值 |
| --- | --- |
| 参考仓库 | `D:\a_other\nxkvrepo\magpie`（GitHub: `yetone/magpie`，Go + JavaScript） |
| HEAD | `6a9b0c266c5fa0681326000abc38f2df4c0219a0`（2026-12-13） |
| 相关代码 | `internal/plugin/bun.go`（462 行）、`bunready.go`（345 行）、`bunupdate.go`（327 行）、`systemca.go`、`host.go`（2825 行）、`host.js`（4886 行）、`opens.js`、`pi.js`；UI 侧 `internal/pluginrt/`、`internal/gui/assets/kernel.js`、`pluginpages.js`、`pagebridge.js`、`internal/gui/pluginpage.go` |
| 权威文档 | `docs/subsystems/provider-plugins.md`、`docs/subsystems/plugin-runtime.md`、`docs/subsystems/gateway-middleware.md`、`site/public/docs/plugins.html` |

> 九篇文档现在都锚定 HEAD `6a9b0c26`，行号可以互换使用。`docs/reference.md`、`internal/gui/api.go`、
> `internal/gwmw/gwmw.go`、`internal/gateway/gateway.go` 在 `3e5d6c01` 之后改过，相关引用已按新 HEAD 重算。

> 本机另有一个同名但完全无关的项目（Windows 超分工具 `Blinue/Magpie`，C++/HLSL）。
> 本文档**只**关于 `yetone/magpie`。

## 文件

| 文件 | 内容 |
| --- | --- |
| [`plans/bun-runtime.md`](plans/bun-runtime.md) | 阅读计划：19 步，四个问题分四段——为什么是 Bun（含反面证据）→ Bun 与 Node 的仓库内差别 → Go 侧怎么用 Bun（下载/状态机/启动/环境/三种形态）→ UI 插件（内置内核与社区页面两条链路）→ 验证 |
| [`readings/bun-runtime.md`](readings/bun-runtime.md) | 源码解析：证据分级表、六处被 Bun 逼出来的补丁、下载与解包的三坑、state.json 状态机、上限表、两套 UI 插件的对照表、postMessage 白名单、页面 manifest 四种入口 |

## 怎么生成「完整阅读流程」文档

在侧栏「阅读计划」里，每份计划那一行右侧有一个 📖 按钮（悬停可见），点它会生成一份
`export/<id>-flow.md`：把整条路线摊开成总览表 + 每一步的「读这些 / 为什么先读 / 能学到什么 /
可以养成什么习惯 / 自检勾选框」，并在编辑器里打开。计划改了重新点一次即可。

## 路径约定（重要）

所有 `@file` 里的路径都是**相对于 magpie 仓库根目录**的。

1. 用 VS Code 打开 `D:\a_other\nxkvrepo\magpie` 作为工作区；
2. 让插件读到这份文档库：命令面板 → 「Read Repo: 选择文档库目录」，选 `D:\a_js\app_ext\vs-read-repo\docs`
   （或直接在用户设置里写 `vsr.libraryDir`，全局生效）；工作区名 `magpie` 与组目录同名，会自动绑定；
3. 侧栏「阅读计划」现在有九份计划：插件系统、UI 与后端通讯、社区插件宿主 host.js、插件宿主沙箱与生命周期、Bun 运行时与 UI 插件，以及 startOn 解剖、host.js 与 host.go 的关系、前端框架与桌面端 Go、moejs 的用法。

## 和另外几篇的分工

| 主题 | 讲什么 | 本篇不重复的部分 |
| --- | --- | --- |
| [`plugin-system.md`](plugin-system.md) | 内置插件注册表、Manifest、Reconcile、扩展点 | 只取 `pluginrt` 的「内核 vs 插件」边界 |
| [`ui-backend.md`](ui-backend.md) | JSON API、前端启动、页面桥、webGuard | 社区页面只讲 manifest → token → CSP → iframe 这条链 |
| [`host-js.md`](host-js.md) | 子进程协议内部、credit 流控、fetch 拦截、auth 文件 | 只引用协议形状，不重推流控 |
| [`host-sandbox.md`](host-sandbox.md) | 上限、生命周期、起作用的点位、唯一真沙箱 | 只引用结论，不重数列点位 |
| [`moejs.md`](moejs.md) | 反面证据的那一端：进程内的 moejs 引擎怎么编译、怎么调、怎么超时 | 只取「为什么不用 Bun」这一条，不重推引擎用法 |
| **本篇** | **Bun 这条线（下载/状态机/启动/环境）+ UI 插件端到端** | — |

## 为什么值得单独读这一篇

- **「为什么是 Bun」在仓库里是有证据链的**，但分三级：文档明说的、结构逼出来的、反面证据。读完能分清哪句能直接引用、哪句只能写成推断；
- **Bun 与 Node 的差别只有落在具体补丁上才可验证**：证书、SOCKS 代理、`*_PROXY` 只读一次、重定向、http2、Windows 写文件——每一条都有 issue 号；
- **Bun 在 Go 里的用法是一套完整的工程**：固定版本 + 每平台校验和 + 落盘校验 + 后台下载 + 有界等待 + PATH 兜底 + 48 小时观察期 + 回退位；
- **UI 插件是两套东西**：内置插件用同作用域 + 错误边界，社区页面用随机 token + CSP + iframe + 消息白名单；混着读必乱。
