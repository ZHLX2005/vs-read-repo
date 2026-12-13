---
vsr: 1
kind: reading
id: magpie-ui-framework-go-analysis
title: magpie 前端用什么框架、桌面端为什么有 Go 文件（源码解析）
created: 2026-12-13
---

# magpie 前端用什么框架、桌面端为什么有 Go 文件（源码解析）

> 对象：yetone/magpie（Go + JavaScript），HEAD 6a9b0c26。路径相对仓库根目录。
> 这份是 `plans/ui-framework-go.md` 的配套解析。先给结论，再给证据链。
> 行号锚定 HEAD；符号名比行号可靠。

## 1. 结论

@file internal/gui/assets/app.js 1-2
@file docs/subsystems/gui-shell.md 1-8
@file go.mod 25-25

| 问题 | 答案 | 一句话证据 |
| --- | --- | --- |
| 前端用什么框架？ | **没有框架**，原生 JS | `app.js` 第一行「No framework」；文档写「no binding generator and no bundler」 |
| 桌面端为什么有 Go 文件？ | **Go 就是桌面宿主** | `go.mod` 依赖 `wailsapp/wails/v3`，Go 进程创建窗口与托盘 |

「前端」与「桌面端」不是两个项目：页面是 `go:embed` 进二进制的资源，Go 是运行它们的宿主进程。

## 2. 启动链：从 `main.go` 到窗口

@file main.go 1-12
@file internal/cli/main.go 268-300
@file internal/cli/gui_on.go 13-30
@file internal/gui/app.go 460-471

```
main.main() → cli.Main(version) → runGUI → openApp → gui.Run → application.New(Wails)
```

`application.Options` 里 `Assets` 指向内嵌页面，`Mac`/`Windows`/`Linux` 给平台窗口选项。
同一个 `cli.Main` 也分发 `tui`、`web`、CLI 子命令——桌面端只是其中一种形态。

## 3. 页面从哪来：`go:embed` + 同一个 handler

@file internal/gui/assets_embed.go 1-11
@file internal/gui/api.go 1458-1470

`//go:embed assets` 把 `internal/gui/assets/` 编进二进制（发布版用 `assets.zip`）。
`Handler` 同时提供页面与 `/api/…`：页面用相对路径 `fetch("api/…")`，没有跨域、
没有独立前端服务器。改页面必须重新编译 Go。

## 4. 前端结构：状态对象 + 渲染函数 + 错误边界

@file internal/gui/assets/app.js 1-3
@file internal/gui/assets/app.js 133-155
@file internal/gui/assets/kernel.js 1-18

- `app.js`：每个视图一个状态对象，渲染成一个列表；`$`/`$$` 是选择器简写。
- `api(path, body, heads, signal)`：唯一的请求函数，内部是 `fetch("api/" + path)`。
- `kernel.js`：`magpie.plugin(id, fn)` 注册插件页面，`ctx.slots.add("page", …)` 挂载；
  钩子抛错只坏自己那一页。

没有虚拟 DOM、没有响应式系统、没有构建步骤。框架的三件核心职责（状态、渲染、隔离）
由这三层手写承担。

## 5. 加载顺序就是依赖顺序

@file internal/gui/assets/index.html 782-818
@file internal/gui/assets/start.js 1-6
@file internal/gui/assets/plugins/routing/client.js 18-20

`i18n.js` → `kernel.js` → 各内置插件脚本 → `app.js` → 各页面的 `settings.js` / `page.js`
→ 最后 `start.js`。`kernel.js` 必须先于插件脚本（提供 `magpie.plugin`），插件脚本必须先于
`app.js`（注册页面），页面脚本必须先于 `start.js`；`start.js` 第一行注释写着「loaded last」，
它才调 `magpie.start()` 把页面挂上去。没有打包器，依赖图靠 `<script>` 顺序与注释维护。

## 6. 单二进制四种形态

@file internal/cli/main.go 71-90
@file internal/cli/main.go 355-364

`magpie`（桌面）、`magpie tray`（托盘）、`magpie tui`（终端）、`magpie web`（浏览器）
共用同一套 Go 代码。`exit()` 在退出前 `plugin.EndHosts()`，保证插件宿主回收。
所以「桌面端有 Go 文件」不是混入，而是「桌面端本来就是 Go 的一种启动形态」。

## 7. 两套 UI 插件

@file internal/pluginrt/pluginrt.go 1-11
@file internal/gui/assets/kernel.js 1-18

| | 内置插件 | 社区插件页面 |
| --- | --- | --- |
| 来源 | 编译进二进制（`plugins/*`） | 运行时安装（npm / 路径） |
| 注册 | `magpie.plugin(id, fn)` | `package.json` 的 `magpie.page` |
| 隔离 | 与 `app.js` 同作用域，无沙箱 | token + CSP + iframe + postMessage |
| 加载 | `index.html` 的 `<script>` | Go 侧生成页面 + HMAC token |

两者都叫「插件页面」，但实现完全不同。读「UI 插件怎么实现」时先分清是哪一套。

## 8. 取舍

@file internal/gui/assets/app.js 1-3
@file internal/gui/assets/kernel.js 1-18

没有框架换来：无构建步骤、无 node_modules、改一行刷新即可。
代价是：状态管理、依赖顺序、错误边界都要手写；`app.js` 长到两万多行。
magpie 的应对是「按页面拆文件 + kernel 统一注册 + 错误边界隔离」，而不是引入框架。

## 9. 验证清单

@file internal/gui/assets/app.js 1-3
@file internal/gui/assets_embed.go 1-11
@file internal/gui/api.go 1458-1470
@file internal/cli/gui_on.go 13-30

四个文件足以验证整条链。读完后自问：把前端换成 React 需要动哪几层？
（只动 `assets/`，但会引入打包器与构建步骤——这就是「无框架」省下的东西。）
