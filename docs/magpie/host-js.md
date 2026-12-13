# magpie 社区插件宿主 host.js · 阅读计划与源码解析

这份文档回答一个问题：**magpie 怎么把「别人写的 npm 插件」跑起来，又不让它拖垮主程序？**
用 **Read Repo（vs-read-repo）** 的 VSR 格式写成，可以直接导入插件侧栏按顺序读，也可以当普通 Markdown 看。

这份是专讲 **Node.js / Bun 开发逻辑**的一篇：子进程协议、credit 流控、事件循环纪律、
fetch 拦截与代理、auth 文件并发、账号作用域、动态加载、zod→JSON Schema、优雅退出、内存回收。

## 读的是哪个仓库

| 项 | 值 |
| --- | --- |
| 参考仓库 | `D:\a_other\nxkvrepo\magpie`（GitHub: `yetone/magpie`，Go + JavaScript） |
| HEAD | `6a9b0c266c5fa0681326000abc38f2df4c0219a0`（2026-12-13） |
| 相关代码 | `internal/plugin/host.js`（4886 行，Bun 侧）、`internal/plugin/host.go`（2825 行，Go 侧）、`internal/plugin/opens.js`（preload） |
| 权威文档 | `docs/subsystems/provider-plugins.md`、`docs/subsystems/plugin-runtime.md` |

> 本机另有一个同名但完全无关的项目（Windows 超分工具 `Blinue/Magpie`，C++/HLSL）。
> 本文档**只**关于 `yetone/magpie`。

## 文件

| 文件 | 内容 |
| --- | --- |
| [`plans/host-js.md`](plans/host-js.md) | 阅读计划：17 步，每步一个主题 + 若干 `@file` 精确定位 + `@learn`/`@habit` |
| [`readings/host-js.md`](readings/host-js.md) | 源码解析：协议、流控、事件循环、fetch 拦截、auth 文件、加载、钩子、工具、主循环、内存回收 |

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

## 为什么值得单独读 host.js

它是 magpie 里唯一的「不可信代码运行时」。读完能学到的东西，和读一般业务代码不一样：

- **跨语言子进程协议**怎么设计（帧、上限、取消、流控）；
- **Node 的单线程模型**下，怎样做到「一个请求卡住不拖累其他」（`AsyncLocalStorage`、`AbortSignal`、绝不 `Atomics.wait`）；
- **第三方代码的接入边界**：能改什么、不能改什么、页面能读什么、provider id 归谁；
- **持久化数据的纪律**：读不到不等于空、写前备份、跨进程锁、原子 rename。

这些不是 magpie 特有的技巧，是任何「宿主 + 插件」系统都会遇到的问题。
