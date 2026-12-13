# magpie 插件宿主 startOn · 一个函数的解剖

这份文档回答一个问题：**`startOn` 这一个函数，到底做了哪些事、按什么顺序做？**
用 **Read Repo（vs-read-repo）** 的 VSR 格式写成，可以直接导入插件侧栏按顺序读，也可以当普通 Markdown 看。

一句话结论：`startOn` 是「造一个能用的插件宿主」的工厂——脚本落盘 → 目录与模型目录 → 路径快照 →
环境与进程 → 结构体与四个 goroutine → 插件清单与 `init` → 记账；失败时返回 `crashed` 让外层换 Bun 重试。

## 读的是哪个仓库

| 项 | 值 |
| --- | --- |
| 参考仓库 | `D:\a_other\nxkvrepo\magpie`（GitHub: `yetone/magpie`，Go + JavaScript） |
| HEAD | `6a9b0c266c5fa0681326000abc38f2df4c0219a0`（2026-12-13） |
| 相关代码 | `internal/plugin/host.go`（`startOn` 在 1319–1502 行）、`internal/plugin/bun.go`、`bunready.go`、`bunupdate.go`、`internal/proc/output.go`、`tree.go`、`internal/plugin/pathstamp.go` |
| 权威文档 | `docs/subsystems/provider-plugins.md`、`docs/subsystems/plugin-runtime.md` |

> 本机另有一个同名但完全无关的项目（Windows 超分工具 `Blinue/Magpie`，C++/HLSL）。
> 本文档**只**关于 `yetone/magpie`。

## 文件

| 文件 | 内容 |
| --- | --- |
| [`plans/host-starton.md`](plans/host-starton.md) | 阅读计划：18 步，按函数体的七段拆开，每段对照源码与一条设计理由 |
| [`readings/host-starton.md`](readings/host-starton.md) | 源码解析：对照表（结构体字段 → 约束、init 参数分组、上限表、五本账、四种结束方式）+ 三个容易读错的地方 |

## 为什么单独读这一个函数

`startOn` 是 magpie 插件系统里最长、最集中、最容易被「跳读」的一个函数。它同时涉及：

- **进程**：Bun 从哪来、怎么落盘、怎么起、怎么回收；
- **协议**：`init` 交出去哪些参数、哪些是不可取消的；
- **并发**：四个 goroutine 各管一条方向，`live` 锁保护「启动 + 计数」；
- **持久化**：五本账写进 `settings.Dir()`，供下一次启动与另一个进程读。

读懂它，等于把 `host-sandbox.md` 与 `host-js.md` 两篇的结论落到具体行号上。

## 路径约定

所有 `@file` 里的路径都**相对于 magpie 仓库根目录**。

1. 用 VS Code 打开 `D:\a_other\nxkvrepo\magpie` 作为工作区；
2. 命令面板 → 「Read Repo: 选择文档库目录」，选 `D:\a_js\app_ext\vs-read-repo\docs`
   （或直接在用户设置里写 `vsr.libraryDir`）；工作区名 `magpie` 与组目录同名，会自动绑定；
3. 侧栏「阅读计划」现在有九份计划；这份是其中的「startOn 解剖」。
