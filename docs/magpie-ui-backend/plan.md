---
vsr: 1
kind: plan
id: magpie-ui-backend
title: magpie UI 与后端通讯：阅读顺序
repo: magpie
created: 2026-12-13
---

# magpie UI 与后端通讯：阅读顺序

> 仓库 yetone/magpie（Go），锚定 HEAD 3e5d6c01。所有路径相对仓库根目录。
> 顺序设计：先看整体链路（一份进程内 JSON API）→ 请求怎么发、怎么省 → 状态怎么写 →
> 读的复用与增量 → 前端怎么启动与轮询 → 原生窗口这层怎么接 → 插件页的沙箱桥 →
> 浏览器模式与鉴权 → 测试与文档地图。

## 1. 全局：一份 JSON API，没有绑定生成器

@file docs/subsystems/gui-shell.md 1-8
@file docs/subsystems/gui-shell.md 63-75
@note 桌面应用是 Wails v3：一个托盘面板 + 一个主窗口，都加载同一份内嵌的前端（internal/gui/assets）。前端与 Go 之间不是 Wails 的绑定调用，而是同一个 http.Handler 上的 /api/* JSON 路由；没有 binding generator，也没有打包器。magpie web 把同一份页面喂给浏览器。先把这张总图记住，后面所有细节都挂在这条链上。
@ask 为什么不用 Wails 的绑定（自动生成 RPC），而是自己起一份 HTTP API？

## 2. 请求从哪进来：Handler 与 mux

@file internal/gui/api.go 1461-1480
@file internal/gui/api.go 1481-1488
@file internal/gui/app.go 460-470
@note Handler 建一个 http.ServeMux：根路径交给静态文件（assets/，revalidated 包裹），再依次挂 devRoutes、pluginPageRoutes、feedbackRoutes、appearanceRoutes，然后是大量 /api/*。它返回一个普通 http.Handler，桌面端交给 Wails 的 AssetOptions.Handler（ownWindow 包一层），web 端交给 webServed。同一个 Handler 同时服务页面与 API，这就是「进程内通讯」的落点。
@ask 把页面和 API 放在同一个 Handler、同一个 origin 上，省掉了哪些东西（CORS、端口、序列化框架）？

## 3. 前端怎么发请求：api() 一个函数

@file internal/gui/assets/app.js 133-245
@note 全前端只有一个 api(path, body, heads, signal)：body 为 undefined 是 GET，否则 POST JSON；相对路径 "api/"+path；读 res.headers（heads 回调）；非 JSON 响应体当作错误文本（notJSON）；res.ok 为假时把 {error, code, …} 翻成 Error 并挂上 code/offline/proxy 等字段。调用点约 190 处，路径覆盖 state/set/settings/providers/agents/usage/plugins… 几乎所有页面。
@ask 为什么错误要用「非 2xx + JSON {error, code}」表达，而不是 HTTP 状态码单独承载语义？

## 4. 省一次：同读去重、行增量、压缩

@file internal/gui/assets/app.js 127-131
@file internal/gui/api.go 4526-4566
@file internal/gui/api.go 4568-4593
@file internal/gui/api.go 4594-4719
@note 读得多、变得少的接口做了两层省：writeJSONSame 把整份回答的字节哈希成 X-Magpie-Tag，请求带 X-Magpie-Had=该 tag 且没变就回 X-Magpie-Same 且无 body，前端直接复用上次对象；writeJSONRows 对长列表再做行级增量，回 X-Magpie-Delta: key，列表里只放新增行，旧的连续段用 [from,count] 指代。不用 ETag/304 是因为 WebView2 不发 If-None-Match、Wails 把 304 变成 505。web 端另有 gzip。
@ask 为什么同读去重和行增量要做在应用层，而不是交给 HTTP 缓存（ETag/304）？

## 5. 状态怎么写：state() 与 writeStateJSON

@file internal/gui/api.go 4310-4464
@file internal/gui/api.go 1666-1686
@file internal/gui/statewrite.go 58-155
@file internal/gui/laststate.go 123-138
@note GET /api/state 是页面的主读：state() 汇总 agents、providers、settings、catalog 等。writeStateJSON 每个 agent 只编码一次，同时算「保留态」的哈希（供下次 X-Magpie-Same 和 lastKnown 用）；?last=1 直接回上次保留的状态，让首屏秒开。写操作（POST /api/set、/api/settings…）一律回「写完之后的新 state」，前端拿它整体重画，而不是自己拼。
@ask 每个写都回整份 state，代价是响应大；为什么还这么做，而不是让前端局部更新？

## 6. 一次请求内的共享：held 与 noFramedAPI

@file internal/gui/api.go 4202-4210
@file internal/gui/api.go 4212-4264
@note held 中间件把一次 /api 请求里所有读共享一份 catalog 构建（provider.Hold）、共享已读文件（filememo.Hold）；写请求结束后 provider.Changed 丢掉缓存。noFramedAPI 用 Origin/Sec-Fetch-* 把「沙箱 iframe 或别的站点发来的 /api」挡掉——桌面窗口的 /api 没有 key，这是唯一的门。fail() 把错误统一成 {error, code,…}。
@ask 桌面窗口的 /api 没有鉴权，靠 Sec-Fetch / Origin 判断来源，这够吗？在什么前提下才够？

## 7. 前端怎么启动：index.html、boot.js、start.js

@file internal/gui/assets/index.html 25-45
@file internal/gui/assets/index.html 782-818
@file internal/gui/assets/start.js 1-29
@file internal/gui/api.go 1489-1654
@note index.html 先加载 boot.js/theme.js/omarchy.js（首帧前的语言、主题、字号），中段是各内置插件页的脚本，末尾 app.js → plugins.js → start.js。start.js 最后跑：magpie.start()、navHides()、决定首屏页、load()。boot.js 由 Go 现写（GET /boot.js），把语言/主题/字号/是否 web/是否 gateway 模式/折叠的侧栏组等塞进一个对象，让首帧就是对的，避免先英文后中文的闪动。
@ask 为什么首帧要由服务端现写的 boot.js 决定主题/语言，而不是页面加载后再从 /api/state 取？

## 8. 前端怎么保持同步：轮询与可见性

@file internal/gui/assets/app.js 4471-4571
@file internal/gui/assets/app.js 23711-23766
@note 没有 WebSocket/SSE 给页面用：页面靠定时轮询和事件。load() 读 state 并重画；visibilitychange/focus 时 loadBack()；drift 每 15s 问一次（仅 Agents 页）；更新徽标每 15min（web 每 60s）；页面隐藏时 POST /api/page-away 让服务端放掉它保留的东西。window.hidden 时轮询停。整套是「拉」不是「推」。
@ask 页面用轮询而不是服务端推送（SSE/WebSocket），在「多窗口 + 浏览器 + 后台省电」这些约束下各有什么取舍？

## 9. 原生窗口这层：Wails 与 ownWindow

@file internal/gui/app.go 356-380
@file internal/gui/window_peer.go 9-29
@file internal/gui/web.go 785-789
@note Wails 把窗口的请求交给 AssetOptions.Handler，ownWindow 把 RemoteAddr 设成 127.0.0.1、把 scheme 放进 context（wails:// 或 Windows 的 http://），于是「桌面窗口 = 本机 loopback」。isWeb/ownWeb 用 host 的接口类型区分「浏览器标签」「magpie web」「桌面窗口」三种来源，很多行为（能否开文件夹、要不要 key、gateway 模式）据此分叉。goJS/mainURL 则让已开窗口跳到某页而不重新加载。
@ask ownWindow 为什么要把 RemoteAddr 伪造成 127.0.0.1？不这么做会踩到什么坑？

## 10. 页面能反过来叫 Go 做事：Windows 接口

@file internal/gui/api.go 159-187
@note Windows 接口是「页面要的原生能力」清单：ShowMain、Quit、OpenURL、OpenFolder、ChooseFolder、Copy、FitPanel、TintPanel、TintTitleBar、SetTextSize。桌面用 host 实现，web 用 webHost（多数是空实现或返回错误），测试用假的。前端通过对应 /api 路由（如 /api/copy、/api/window/*）间接调用它们，前端本身不直接持有 Go 对象。
@ask 把「打开 URL / 复制 / 选文件夹」这类能力做成接口 + HTTP 路由，而不是让前端直接调系统 API，好处和代价各是什么？

## 11. 社区插件页：沙箱 iframe 与 postMessage 桥

@file internal/gui/pluginpage.go 42-68
@file internal/gui/pluginpage.go 139-222
@file internal/gui/pluginpage.go 367-466
@file internal/gui/assets/pluginpages.js 1-30
@file internal/gui/assets/pluginpages.js 86-114
@file internal/gui/assets/pluginpages.js 193-260
@file internal/gui/pagebridge.js 1-80
@file internal/gui/pagebridge.js 206-237
@note 社区插件的页面是 sandbox="allow-scripts" 的 iframe，文件从 /_magpie/plugin/<token>/ 提供，token 是「spec + 本次运行密钥」的 HMAC（换一次运行就失效）。页面不能直接 fetch /api：它加载 bridge.js，用 postMessage 把 {magpie:1, id, method, params} 发给父窗口；父窗口（pluginpages.js）校验后转成对 /api/plugin-pages/* 的请求。页面 10s 内不说 hello 就当坏了。
@ask 插件页为什么必须走 postMessage 桥，而不能让它直接 fetch 同源的 /api？

## 12. 页面能读什么：permissions 与 pageRead

@file internal/gui/pluginpage.go 468-485
@file internal/gui/pluginpage.go 487-521
@file internal/gui/pluginpage.go 608-637
@file internal/gui/pluginpage.go 724-799
@note 页面能读的东西必须先在其 package.json 的 magpie.permissions 里声明（如 usage:summary、usage:day、providers:list），父窗口调 POST /api/plugin-pages/read 时服务端再核一次「这个插件声明过这个 read 吗」，没声明回 403。pageRead 只返回脱敏后的聚合（不返回 key、账号、地址）。apiFramed 兜底：即便页面绕过桥直接打 /api，Origin:null 也会被挡。
@ask 权限既写在 package.json 又在服务端校验，是重复吗？只留一边会怎样？

## 13. 插件页的本地服务：magpie web 下的转发

@file internal/gui/pageservice.go 119-206
@note 有的插件页要连它 host 部分在 127.0.0.1 起的本地服务。桌面窗口里 127.0.0.1 就是本机；但 magpie web 的浏览器在另一台机器，127.0.0.1 指向那台机器，于是帧连不上。pageservice 把服务挂到 /_magpie/plugin/<token>/_magpie/service/ 下，由本服务器反代到 127.0.0.1 的端口，并强制 sandbox + 改写 CSP 里的 'self'，让服务返回的东西仍跑在独立 origin。
@ask 为什么插件页的本地服务要经过 magpie 反代，而不是让浏览器直连 127.0.0.1？

## 14. 浏览器模式与鉴权：webGuard

@file internal/gui/web.go 272-418
@file internal/gui/web.go 621-623
@file internal/gui/apppage.go 1-80
@note magpie web 用启动链接里的 run key 换一个 HttpOnly、SameSite=Lax 的 cookie；webGuard 校验 cookie/key，或在 LazyCat 盒子上认盒子的登录；同一站点的跨源写由 webOwnPage / CrossOriginProtection 挡。应用自己的 Browser access（apppage.go）复用同一套 guard，只是把页面挂在应用自己的端口上，key 存在 web-page.json。桌面窗口的 /api 不走这套（它是进程内的）。
@ask 一个 cookie 加 SameSite=Lax 加 Sec-Fetch 校验，能挡住哪些攻击、挡不住哪些？

## 15. 怎么验证，以及文档地图

@file docs/subsystems/gui-shell.md 2821-2900
@file internal/gui/web_test.go 1-40
@file internal/gui/sessions_same_test.go 1-70
@file internal/gui/pluginpage_test.go 1-60
@file internal/gui/pluginpanel_test.go 1-40
@file internal/gui/web_oneport_test.go 1-40
@file internal/gui/tests/plugin-page.test.cjs 1-30
@file internal/gui/tests/web-app-standalone.test.cjs 1-30
@note 验收分三层：Go 单测（TestWebGuard、TestSessionsSentOnceWhileTheSame、TestPluginPageServedShutIn、TestPluginPageNoAPI…）守协议与安全边界；internal/gui/tests/*.test.cjs 用 Playwright 在 Chromium/WebKit 里跑真实页面（make test-ui，CI 不跑，要本地跑）；docs/subsystems/gui-shell.md 是这套通讯的权威说明（Runtime path、各职责表、失败行为）。
@ask 为什么这些前端行为要用 Playwright 在真实浏览器里测，而不是只靠 Go 的 httptest？
