# magpie 插件宿主：沙箱、生命周期与起作用的点位

这份文档回答一个问题：**magpie 把「别人写的 npm 插件」跑起来，到底靠什么保证它不闯祸？**
用 **Read Repo（vs-read-repo）** 的 VSR 格式写成，可以直接导入插件侧栏按顺序读，也可以当普通 Markdown 看。

一句话结论先放在前面：**magpie 没有对插件代码做操作系统级沙箱。** 插件以当前用户身份跑在一个普通 Bun 子进程里，能读文件、能连网、能起进程——官方文档的原话是「Installing a plugin is trusting it」。
真正存在的是一套**影响半径约束**：独立进程与进程树、进程内的全局对象改写、协议与资源上限、定期替换与优雅退休。

## 读的是哪个仓库

| 项 | 值 |
| --- | --- |
| 参考仓库 | `D:\a_other\nxkvrepo\magpie`（GitHub: `yetone/magpie`，Go + JavaScript） |
| HEAD | `6a9b0c266c5fa0681326000abc38f2df4c0219a0`（2026-12-13） |
| 相关代码 | `internal/plugin/host.js`（4886 行，Bun 侧）、`internal/plugin/host.go`（2825 行，Go 侧）、`internal/plugin/opens.js`（preload）、`internal/proc/tree*.go`（进程树） |
| 权威文档 | `docs/subsystems/provider-plugins.md`、`docs/subsystems/plugin-runtime.md`、`docs/subsystems/plugin-tools.md` |

> 本机另有一个同名但完全无关的项目（Windows 超分工具 `Blinue/Magpie`，C++/HLSL）。
> 本文档**只**关于 `yetone/magpie`。

## 文件

| 文件 | 内容 |
| --- | --- |
| [`plans/host-sandbox.md`](plans/host-sandbox.md) | 阅读计划：17 步，先破除「沙箱」误解 → 进程边界 → 启动与 init 契约 → 状态机与上限 → 两条队列 → credit 流控 → 事件循环纪律 → 逐个数「起作用的点位」 → 主循环与退出 → 回收 → 唯一的真沙箱 → 验证 |
| [`readings/host-sandbox.md`](readings/host-sandbox.md) | 源码解析：没有沙箱的实证、四层约束、生命周期全景表、上限表、每个点位的具体写法与它对应的事故编号 |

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

## 为什么值得单独读「沙箱」这一篇

「沙箱」是插件系统里最容易被想当然的一个词。读完这篇能得到的，不是「magpie 有个沙箱」这种模糊印象，而是：

- **能明确说出它没有做什么**：没有 landlock/seccomp/AppContainer/受限令牌，没有 Bun 的权限参数，Windows job object 只设了「随 job 关闭一起结束」，没有内存与进程数上限；
- **能列出它实际做了什么**：进程树、`fetch`/`http2.connect`/`Bun.spawn`/`console` 的改写、`opens.js` preload、协议上限（窗口/帧/行/并发）、auth 文件的读不到≠空、钩子禁止清单、内存超界换宿主；
- **能指出每个点位在哪里生效、以及它的边界在哪**：进程内改写挡不住「重新赋值全局对象」，页面 iframe 沙箱管不到同一包的请求钩子；
- **能读懂生命周期**：谁拉起宿主、谁准入、谁在什么条件下换新、旧宿主怎么把手上的活干完再退。

这些不是 magpie 特有的技巧，是任何「宿主 + 不可信第三方代码」系统都会遇到的问题。
