# magpie 里 host.js 与 host.go 的关系

这份文档回答一个问题：**`internal/plugin/host.js` 和 `internal/plugin/host.go` 是什么关系？**
用 **Read Repo（vs-read-repo）** 的 VSR 格式写成，可以直接导入插件侧栏按顺序读，也可以当普通 Markdown 看。

一句话结论：**它们是同一条 JSON 行协议的两端。** `host.go` 是 Go 写的父进程（客户端 + 管理者），
`host.js` 是 Bun 里跑的子进程（服务端 + 运行时）；host.go 决定「能不能、多少个、多久、死了怎么办」，
host.js 决定「插件怎么 import、请求怎么发、帧怎么切」。

## 读的是哪个仓库

| 项 | 值 |
| --- | --- |
| 参考仓库 | `D:\a_other\nxkvrepo\magpie`（GitHub: `yetone/magpie`，Go + JavaScript） |
| HEAD | `6a9b0c266c5fa0681326000abc38f2df4c0219a0`（2026-12-13） |
| 相关代码 | `internal/plugin/host.go`（2825 行）、`internal/plugin/host.js`（4886 行）、`internal/plugin/store.go`（包注释） |
| 权威文档 | `docs/subsystems/provider-plugins.md`、`docs/subsystems/plugin-runtime.md` |

> 本机另有一个同名但完全无关的项目（Windows 超分工具 `Blinue/Magpie`，C++/HLSL）。
> 本文档**只**关于 `yetone/magpie`。

## 文件

| 文件 | 内容 |
| --- | --- |
| [`plans/host-js-go.md`](plans/host-js-go.md) | 阅读计划：8 步，从协议定义 → 进程关系 → 职责分工 → 消息形状 → init 分界 → 数据面 → 记账 → 崩溃传播 |
| [`readings/host-js-go.md`](readings/host-js-go.md) | 源码解析：一张对照表（角色/进程/通信/配额/状态/持久化/结束）+ 逐节源码位置 + 三个容易读错的地方 |

## 一句话记住分工

| | host.go | host.js |
| --- | --- | --- |
| 角色 | 客户端 + 管理者 | 服务端 + 运行时 |
| 管什么 | 进程生死、配额、持久化 | 插件 import、请求发送、分帧 |
| 不做什么 | 不执行任何插件代码 | 不写任何持久化账本 |

## 路径约定

所有 `@file` 里的路径都**相对于 magpie 仓库根目录**。

1. 用 VS Code 打开 `D:\a_other\nxkvrepo\magpie` 作为工作区；
2. 命令面板 → 「Read Repo: 选择文档库目录」，选 `D:\a_js\app_ext\vs-read-repo\docs`；
3. 侧栏「阅读计划」现在有九份计划；这份是其中的「host.js 与 host.go 的关系」。
