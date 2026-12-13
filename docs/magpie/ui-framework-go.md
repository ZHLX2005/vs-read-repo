# magpie 前端用什么框架、桌面端为什么有 Go 文件

这份文档回答两个问题：**magpie 的前端用的什么框架？** 以及 **桌面端为什么会有 Go 文件？**
用 **Read Repo（vs-read-repo）** 的 VSR 格式写成，可以直接导入插件侧栏按顺序读，也可以当普通 Markdown 看。

一句话结论：

- **前端没有框架**：原生 JS，一个状态对象渲染成一个列表，没有 React/Vue/Svelte，没有打包器、没有绑定生成器；
- **桌面端有 Go 文件，是因为桌面外壳本身就是 Go 程序**：Wails v3 把 Go 当宿主进程，WebView 只是它开的一个窗口；同一份二进制还兼着网关、CLI、TUI。

## 读的是哪个仓库

| 项 | 值 |
| --- | --- |
| 参考仓库 | `D:\a_other\nxkvrepo\magpie`（GitHub: `yetone/magpie`，Go + JavaScript） |
| HEAD | `6a9b0c266c5fa0681326000abc38f2df4c0219a0`（2026-12-13） |
| 相关代码 | `internal/gui/assets/`（页面）、`internal/gui/app.go`（Wails 窗口）、`internal/gui/api.go`（JSON API）、`internal/cli/gui_on.go`（启动链）、`main.go` |
| 权威文档 | `docs/subsystems/gui-shell.md`、`docs/subsystems/plugin-runtime.md` |

> 本机另有一个同名但完全无关的项目（Windows 超分工具 `Blinue/Magpie`，C++/HLSL）。
> 本文档**只**关于 `yetone/magpie`。

## 文件

| 文件 | 内容 |
| --- | --- |
| [`plans/ui-framework-go.md`](plans/ui-framework-go.md) | 阅读计划：9 步，先给三句证据 → 桌面外壳 → 页面从哪来 → 前端结构 → 加载顺序 → 单二进制四形态 → 两套 UI 插件 → 取舍 → 验证 |
| [`readings/ui-framework-go.md`](readings/ui-framework-go.md) | 源码解析：结论表、启动链、embed、前端结构、加载顺序、四种形态、两套插件对照、取舍 |

## 一句话记住

| 问题 | 答案 |
| --- | --- |
| 前端框架 | 没有框架；`app.js` 第一行就写着「No framework」 |
| 桌面端 Go 文件 | Go 是宿主进程（Wails v3 创建窗口与托盘），页面是 `go:embed` 进二进制的资源 |
| 前后端怎么通 | 同一个 `http.Handler` 上，页面 `fetch("api/…")` |

## 路径约定

所有 `@file` 里的路径都**相对于 magpie 仓库根目录**。

1. 用 VS Code 打开 `D:\a_other\nxkvrepo\magpie` 作为工作区；
2. 命令面板 → 「Read Repo: 选择文档库目录」，选 `D:\a_js\app_ext\vs-read-repo\docs`；
3. 侧栏「阅读计划」现在有八份计划；这份是其中的「前端框架与桌面端 Go」。
