# magpie 插件系统 · 阅读计划与源码解析

这份文档是「读开源项目 magpie 的插件系统」的产物，用 **Read Repo（vs-read-repo）** 的 VSR 格式写成，
可以直接导入插件侧栏按顺序读，也可以当普通 Markdown 直接看。

## 读的是哪个仓库

| 项 | 值 |
| --- | --- |
| 参考仓库 | `D:\a_other\nxkvrepo\magpie`（GitHub: `yetone/magpie`，Go 项目） |
| HEAD | `3e5d6c017baca9132da41f349a7cca3a47e0c835`（2026-12-12，`sessions: a thinned long line is gathered in a pooled buffer…`） |
| 语言 | Go（后端 + CLI + 网关），窗口前端是原生 JS（`internal/gui/assets/`），插件运行时是 Bun/TypeScript |

> 注意：本机另有一个同名但完全无关的项目（Windows 超分工具 `Blinue/Magpie`，C++/HLSL）。
> 本文档**只**关于 `yetone/magpie`，不要拿那个项目的「效果（effect）」系统来对照。

## 文件

| 文件 | 内容 |
| --- | --- |
| [`plans/plugin-system.md`](plans/plugin-system.md) | 阅读计划：15 步，每步一个主题 + 若干 `@file` 精确定位 |
| [`readings/plugin-system.md`](readings/plugin-system.md) | 源码解析：按同样主题给出的结构说明、关键机制、失败策略、以及读代码时值得追问的点 |

## 路径约定（重要）

所有 `@file` 里的路径都是**相对于 magpie 仓库根目录**的（VSR 的定位就是工作区相对路径）。
所以：

1. 用 VS Code 打开 `D:\a_other\nxkvrepo\magpie` 作为工作区；
2. 让插件读到这份文档库：命令面板 → 「Read Repo: 选择文档库目录」，选本仓库的 `docs` 目录
   （即 `D:\a_js\app_ext\vs-read-repo\docs`）。这个选择只记在 magpie 工作区里，
   重开仍在，也不会影响你打开的其他仓库。工作区名 `magpie` 与组目录名 `magpie` 相同，
   插件会**自动绑定**该组；
3. 侧栏只有一棵「阅读计划」树：列出本组的全部计划，点任意文件条目就会跳到对应行
   （写的是 `@class` / `@regex` / `@text` 定位器时，打开文件后按内容算出行号）；
   每份计划右侧的 📖 按钮把计划展开成「完整阅读流程」。

也可以绕过文档库模式：把 `plans/`、`readings/` 下的文件复制进 magpie 工作区的
`.vs-read-repo/plans/`、`.vs-read-repo/readings/`，或用命令面板的
「Read Repo: 导入阅读计划」导入。

行号锚定在 HEAD `3e5d6c01`。magpie 迭代很快，行号会漂移；对不上时用 `@note` 里的符号名
（函数名 / 类型名）在文件里搜，比行号可靠。

## 一句话结论

magpie 里有**两套互不相干**的插件系统，读的时候必须先分开，否则会越读越乱：

- **内置插件（built-in plugins）**：编译进二进制，位于 `internal/pluginrt`（运行时）+ `plugins/*`（每个插件一个包），
  由 `plugins.yml` 决定开关，通过 `pluginrt.Manifest` 在 `init()` 里自注册。作用是「把不是人人都要的功能做成可关」。
- **社区插件 / OpenCode 插件（provider plugins）**：npm 包，由 `internal/plugin` 下载并用 Bun 跑在独立进程 `host.js` 里，
  通过 stdin/stdout 的 JSON 行协议与 Go 侧通信。作用是「把某些订阅的登录、请求、模型、用量交给社区插件实现」。

两者只在一个地方交汇：内置插件里的 `middleware`（JS 网关插件）会把社区插件提供的策略/中间件接到网关扩展点上。
详见 [`readings/plugin-system.md`](readings/plugin-system.md) 第 1 节。
