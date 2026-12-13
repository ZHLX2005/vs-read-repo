# magpie UI 与后端通讯 · 阅读计划与源码解析

这份文档回答一个问题：**magpie 的前端（页面）和后端（Go）是怎么通讯的？**
用 **Read Repo（vs-read-repo）** 的 VSR 格式写成，可以直接导入插件侧栏按顺序读，也可以当普通 Markdown 看。

## 读的是哪个仓库

| 项 | 值 |
| --- | --- |
| 参考仓库 | `D:\a_other\nxkvrepo\magpie`（GitHub: `yetone/magpie`，Go 项目） |
| HEAD | `6a9b0c266c5fa0681326000abc38f2df4c0219a0`（2026-12-13） |
| 相关代码 | `internal/gui/`（Go + 内嵌前端 `internal/gui/assets/`） |
| 权威文档 | `docs/subsystems/gui-shell.md` |

> 本机另有一个同名但完全无关的项目（Windows 超分工具 `Blinue/Magpie`，C++/HLSL）。
> 本文档**只**关于 `yetone/magpie`。

## 文件

| 文件 | 内容 |
| --- | --- |
| [`plans/ui-backend.md`](plans/ui-backend.md) | 阅读计划：15 步，从整体链路到插件桥、浏览器鉴权、测试地图 |
| [`readings/ui-backend.md`](readings/ui-backend.md) | 源码解析：同主题的协议细节、失败边界、以及读代码时值得追问的点 |

## 路径约定（重要）

所有 `@file` 里的路径都是**相对于 magpie 仓库根目录**的。
用法：

1. 用 VS Code 打开 `D:\a_other\nxkvrepo\magpie` 作为工作区；
2. 让插件读到这份文档库：命令面板 → 「Read Repo: 选择文档库目录」，选本仓库的 `docs` 目录
   （即 `D:\a_js\app_ext\vs-read-repo\docs`）。这个选择只记在 magpie 工作区里，
   重开仍在，也不会影响你打开的其他仓库。工作区名 `magpie` 与组目录名 `magpie` 相同，
   插件会**自动绑定**该组；
3. 侧栏只有一棵「阅读计划」树：列出本组的全部计划，点文件条目跳到对应行
   （定位器写法会在打开文件后按内容算出行号）；每份计划右侧的 📖 按钮生成「完整阅读流程」。

也可以绕过文档库模式：把 `plans/`、`readings/` 下的文件复制进 magpie 工作区的
`.vs-read-repo/plans/`、`.vs-read-repo/readings/`，或用命令面板「Read Repo: 导入阅读计划」导入。

行号锚定 HEAD `6a9b0c26`。magpie 迭代很快，行号会漂移；对不上时用 `@note` 里的符号名
（函数名 / 类型名）在文件里搜，比行号可靠。

## 一句话结论

magpie 的 UI↔后端**不是** RPC/绑定生成器，而是**同一份 `http.Handler` 上的 JSON API**：

- 页面（`internal/gui/assets/`，原生 JS，无框架、无打包器）用唯一的 `api(path, body)` 函数 `fetch("api/…")`；
- Go（`internal/gui/api.go` 的 `Handler` + `http.ServeMux`）接住，回 JSON；
- 桌面窗口（Wails v3）、托盘面板、`magpie web` 的浏览器标签，加载同一份页面、走同一份 API。

在此之上有四层「怎么连、怎么信」：

1. **业务数据**：客户端轮询（`load()`、`drift`、可见性/焦点事件），不是服务端推；
2. **省流量**：应用层的同读去重（`X-Magpie-Same`）和行增量（`X-Magpie-Delta`），因为 WebView2/Wails 不吃 ETag/304；
3. **插件页**：沙箱 `iframe` + `postMessage` 桥 + 声明式权限（`magpie.permissions`）+ 服务端复核；
4. **浏览器模式**：cookie + SameSite=Lax + Sec-Fetch 校验（`webGuard`），桌面窗口则靠 `Origin`/`Sec-Fetch` 挡来源（`noFramedAPI`）。

详见 [`readings/ui-backend.md`](readings/ui-backend.md) 第 1、14、15 节。
