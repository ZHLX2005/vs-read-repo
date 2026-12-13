---
vsr: 1
kind: plan
id: magpie-ui-framework-go
title: magpie 前端用什么框架、桌面端为什么有 Go 文件
repo: magpie
created: 2026-12-13
---

# magpie 前端用什么框架、桌面端为什么有 Go 文件

> 仓库 yetone/magpie（Go + JavaScript），锚定 HEAD 6a9b0c26（2026-12-13）。路径相对仓库根目录。
> 两个问题，两句话答案：
> 1. **前端没有框架**：原生 JS，一个状态对象渲染成一个列表，没有 React/Vue/Svelte，没有打包器、没有绑定生成器。
> 2. **桌面端有 Go 文件，是因为桌面外壳本身就是 Go 程序**：Wails v3 把 Go 当宿主进程，WebView 只是它开的一个窗口；同一份 Go 二进制还兼着网关、CLI、TUI。
>
> 下面按「先看证据 → 再拆架构 → 最后看边界」的顺序读。

## 1. 先给结论：三句话说完

@file internal/gui/assets/app.js 1-2
@file docs/subsystems/gui-shell.md 1-8
@file go.mod 25-25
@note 三句证据：① `app.js` 第一行注释写着「one state object per view, rendered into a list. **No framework.**」；② `docs/subsystems/gui-shell.md` 开头写「The page talks to Go over a JSON API on the same handler, with **no binding generator and no bundler**」；③ `go.mod` 里有 `github.com/wailsapp/wails/v3`——Wails 是 Go 的桌面应用框架，负责开窗口、装 WebView、把 Go 方法暴露给页面。所以「前端」和「桌面端」不是两个项目：页面是资源，Go 是宿主。
@learn 判断一个桌面应用「前端用什么」，先看它有没有 `package.json` 里的框架依赖；没有框架依赖、只有静态资源，说明它是「原生 JS + WebView」。
@habit 看到「桌面端有 Go 文件」，先分清「Go 是宿主」还是「Go 是后端服务」；Wails/Tauri 这类框架是前者。

## 2. 桌面外壳：Go 进程 + 系统 WebView

@file main.go 1-12
@file internal/cli/main.go 268-300
@file internal/cli/gui_on.go 13-30
@file internal/gui/app.go 460-471
@note 启动链是 `main.go` → `cli.Main(version)` → `runGUI` → `openApp` → `gui.Run`。`gui.Run` 里 `application.New(application.Options{...})` 创建 Wails 应用：`Assets` 指向内嵌的页面资源，`Mac`/`Windows`/`Linux` 各给一份平台窗口选项。**Go 进程就是桌面应用本身**：它管托盘、窗口、单实例、`magpie://` 链接、开机自启。WebView 里跑的 JS 只是它显示的内容。
@learn Wails/Tauri 的模型是「宿主进程 + 系统 WebView」；Go/Rust 负责原生能力，JS 负责界面。
@habit 读桌面应用，先找「谁创建了窗口」；创建窗口的那一侧就是宿主。

## 3. 页面从哪来：`go:embed` 把 `assets/` 编进二进制

@file internal/gui/assets_embed.go 1-11
@file internal/gui/app.go 468-468
@file internal/gui/api.go 1458-1470
@note 页面不是运行时从磁盘读的：`//go:embed assets` 把整个 `internal/gui/assets/` 目录编进 Go 二进制（发布版换成 `assets.zip`，`assets_packed.go`）。`application.AssetOptions{Handler: ownWindow(handler)}` 让 Wails 通过这个 handler 提供页面；同一个 handler 还提供 `/api/...` 的 JSON 接口。所以「前端资源」和「后端接口」在同一个 `http.Handler` 上，页面用相对路径 `fetch("api/…")` 就能打到 Go。
@learn `go:embed` + 同一个 handler 是 Go 桌面应用最常见的「前后端同源」做法：没有跨域、没有单独的前端服务器。
@habit 看到 `//go:embed assets`，就知道「前端代码在二进制里」；改页面必须重新编译 Go。

## 4. 前端框架：没有框架，只有「一个状态对象 + 一个渲染函数」

@file internal/gui/assets/app.js 1-3
@file internal/gui/assets/app.js 133-155
@file internal/gui/assets/kernel.js 1-18
@note `app.js` 的注释就是它的架构说明：每个视图一个状态对象，渲染成一个列表；`$`/`$$` 是 `querySelector` 的简写。页面与 Go 之间只有一个 `api(path, body, heads, signal)` 函数，内部就是 `fetch("api/" + path)`。插件页面由 `kernel.js` 管：`magpie.plugin(id, fn)` 注册，`ctx.slots.add("page", …)` 把页面挂进 `index.html` 的 `<template data-slot="page">`；钩子抛错只坏自己那一页（错误边界）。没有虚拟 DOM、没有响应式系统、没有构建步骤。
@learn 「无框架」不等于「无结构」：magpie 用「状态对象 + 渲染函数 + 错误边界」三件套替代了框架的核心职责。
@habit 读无框架前端，先找它的「渲染入口」和「状态容器」；找到这两个，剩下的都是细节。

## 5. 页面怎么被加载：`index.html` 的 script 顺序就是依赖顺序

@file internal/gui/assets/index.html 782-818
@file internal/gui/assets/start.js 1-6
@file internal/gui/assets/kernel.js 1-18
@note `index.html` 在 body 末尾按顺序加载：`i18n.js` → `kernel.js` → 各内置插件的脚本（`plugins/gateway/keys.js`、`plugins/sessions/client.js` …）→ `app.js`（801 行）→ 各页面的 `settings.js` / `page.js` → 最后 `start.js`（818 行）。顺序有意义：`kernel.js` 必须先注册 `magpie.plugin`，插件脚本才能注册页面；`app.js` 的渲染函数要先就位；`start.js` 第一行注释写着「loaded last」，它才调 `magpie.start()` 把所有页面挂上去。这是「没有打包器」的代价：依赖顺序靠人工维护，靠注释说明。
@learn 无打包器的项目，`<script>` 顺序就是依赖图；改顺序等于改依赖。最后一个脚本通常才是「启动」。
@habit 读这类项目，先读 `index.html` 的脚本顺序，再读每个脚本顶部的注释——注释通常写着「我在谁之后加载」。

## 6. 为什么桌面端还有 Go：同一份二进制兼四种形态

@file internal/cli/main.go 71-90
@file internal/cli/main.go 355-364
@note `magpie` 一个二进制同时是：桌面应用（`magpie`）、托盘模式（`magpie tray`）、终端界面（`magpie tui`）、浏览器服务（`magpie web`）。它们共用同一套 Go 代码：网关、插件宿主、设置、账号。`exit()` 在退出前调 `plugin.EndHosts()`，保证插件宿主被回收。桌面端有 Go 文件，不是「桌面端混进了后端代码」，而是**桌面端本来就是 Go 程序的一种启动形态**。
@learn 单二进制多形态（GUI/TUI/CLI/web）是 Go 生态的常见做法；它让「桌面端」和「命令行」共享同一套业务代码。
@habit 看到「桌面端有 Go」，先看 `main.go` 是不是只有一个入口、按参数分发；是的话，Go 就是宿主，不是「混入」。

## 7. 两套 UI 插件，别混在一起

@file internal/pluginrt/pluginrt.go 1-11
@file internal/gui/assets/kernel.js 1-18
@file internal/gui/assets/plugins/routing/client.js 18-20
@note magpie 的「插件页面」有两套：**内置插件**（`internal/pluginrt` + `plugins/*`）编译进二进制，用 `magpie.plugin` 注册，和 `app.js` 同作用域、没有沙箱；**社区插件页面**（`package.json` 的 `magpie.page`）是运行时装进来的，走 token + CSP + iframe + postMessage 白名单。两者都叫「插件页面」，但加载方式、权限、生命周期完全不同。读「UI 插件怎么实现」时，先问是哪一套。
@learn 同一个产品里「插件」一词经常指两套系统；先按「编译进二进制 / 运行时加载」分开，再谈实现。
@habit 看到「插件页面」，先找它的 manifest 字段（`magpie.page`）和加载路径（embed vs iframe）；这一步能省掉一半的困惑。

## 8. 边界：没有框架带来的取舍

@file internal/gui/assets/app.js 1-3
@file internal/gui/assets/kernel.js 1-18
@note 没有框架换来的是：没有构建步骤、没有 node_modules、页面就是浏览器能直接跑的 JS，改一行刷新即可。代价是：状态管理、依赖顺序、错误边界都要手写；页面多了以后，`app.js` 会很大（两万多行）。magpie 的应对是「按页面拆文件 + kernel 统一注册 + 错误边界隔离」，而不是引入框架。
@learn 技术选型的取舍要看「省下了什么、付出了什么」；magpie 省下的是构建链，付出的是手写基础设施。
@habit 读「为什么不用框架」，去数它的页面数量与构建步骤；数量大又没有构建，说明它把复杂度放在了别处。

## 9. 验证地图

@file internal/gui/assets/app.js 1-3
@file internal/gui/assets_embed.go 1-11
@file internal/gui/api.go 1458-1470
@file internal/cli/gui_on.go 13-30
@note 四个文件就能验证整条链：`app.js` 第一行证明没有框架；`assets_embed.go` 证明页面编进二进制；`api.go` 的 `Handler` 证明页面与接口同源；`gui_on.go` 证明 Go 是桌面宿主。读完后能回答：如果要把这个前端换成 React，需要动哪几层？（答：只动 `assets/`，但会引入打包器与构建步骤。）
@learn 验证一个架构判断，找「最少的一组文件」；四个文件能证明的事，不要读四十个。
@habit 读完一份架构文档，试着找出「如果换掉某一层，需要动哪些文件」；这个问题能把边界逼出来。
