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
@learn 前后端可以不靠绑定生成器：同一个 handler 上挂 /api/* JSON，桌面、web、托盘共用一份页面。
@habit 读桌面应用先找「页面和 API 是不是同一个 origin」。

## 2. 请求从哪进来：Handler 与 mux

@file internal/gui/api.go 1461-1480
@file internal/gui/api.go 1481-1488
@file internal/gui/app.go 460-470
@note Handler 建一个 http.ServeMux：根路径交给静态文件（assets/，revalidated 包裹），再依次挂 devRoutes、pluginPageRoutes、feedbackRoutes、appearanceRoutes，然后是大量 /api/*。它返回一个普通 http.Handler，桌面端交给 Wails 的 AssetOptions.Handler（ownWindow 包一层），web 端交给 webServed。同一个 Handler 同时服务页面与 API，这就是「进程内通讯」的落点。
@learn 一个大 handler 吃下整个应用，路由表就是能力清单；页面与 API 同源，省掉 CORS 与端口。
@habit 看到大路由表，先按前缀分组再读。

## 3. 前端怎么发请求：api() 一个函数

@file internal/gui/assets/app.js 133-245
@note 全前端只有一个 api(path, body, heads, signal)：body 为 undefined 是 GET，否则 POST JSON；相对路径 "api/"+path；读 res.headers（heads 回调）；非 JSON 响应体当作错误文本（notJSON）；res.ok 为假时把 {error, code, …} 翻成 Error 并挂上 code/offline/proxy 等字段。调用点约 190 处，路径覆盖 state/set/settings/providers/agents/usage/plugins… 几乎所有页面。
@learn 前端只留一个请求函数，错误统一翻译成带 code 的 Error，调用点才能一致。
@habit 读前端先找网络出口——只有一处就说明架构收敛。

## 4. 省一次：同读去重、行增量、压缩

@file internal/gui/assets/app.js 127-131
@file internal/gui/api.go 4526-4566
@file internal/gui/api.go 4568-4593
@file internal/gui/api.go 4594-4719
@note 读得多、变得少的接口做了两层省：writeJSONSame 把整份回答的字节哈希成 X-Magpie-Tag，请求带 X-Magpie-Had=该 tag 且没变就回 X-Magpie-Same 且无 body，前端直接复用上次对象；writeJSONRows 对长列表再做行级增量，回 X-Magpie-Delta: key，列表里只放新增行，旧的连续段用 [from,count] 指代。不用 ETag/304 是因为 WebView2 不发 If-None-Match、Wails 把 304 变成 505。web 端另有 gzip。
@learn 应用层自己做同读去重与行增量，是因为运行环境（WebView2 / Wails）不支持标准 HTTP 缓存。
@habit 遇到「为什么不用标准方案」，先找注释里的平台限制。

## 5. 状态怎么写：state() 与 writeStateJSON

@file internal/gui/api.go 4310-4464
@file internal/gui/api.go 1666-1686
@file internal/gui/statewrite.go 58-155
@file internal/gui/laststate.go 123-138
@note GET /api/state 是页面的主读：state() 汇总 agents、providers、settings、catalog 等。writeStateJSON 每个 agent 只编码一次，同时算「保留态」的哈希（供下次 X-Magpie-Same 和 lastKnown 用）；?last=1 直接回上次保留的状态，让首屏秒开。写操作（POST /api/set、/api/settings…）一律回「写完之后的新 state」，前端拿它整体重画，而不是自己拼。
@learn 写操作一律回「写完之后的新 state」，前端整体重画，避免局部拼接导致不一致。
@habit 读状态管理先分清「谁拥有真相」。

## 6. 一次请求内的共享：held 与 noFramedAPI

@file internal/gui/api.go 4202-4210
@file internal/gui/api.go 4212-4264
@note held 中间件把一次 /api 请求里所有读共享一份 catalog 构建（provider.Hold）、共享已读文件（filememo.Hold）；写请求结束后 provider.Changed 丢掉缓存。noFramedAPI 用 Origin/Sec-Fetch-* 把「沙箱 iframe 或别的站点发来的 /api」挡掉——桌面窗口的 /api 没有 key，这是唯一的门。fail() 把错误统一成 {error, code,…}。
@learn 一次请求内共享 catalog 构建与文件读取，能消掉重复工作；桌面窗口的安全模型是来源头，而不是鉴权。
@habit 读性能优化先找「共享的生命周期」在哪。

## 7. 前端怎么启动：index.html、boot.js、start.js

@file internal/gui/assets/index.html 25-45
@file internal/gui/assets/index.html 782-818
@file internal/gui/assets/start.js 1-29
@file internal/gui/api.go 1489-1654
@note index.html 先加载 boot.js/theme.js/omarchy.js（首帧前的语言、主题、字号），中段是各内置插件页的脚本，末尾 app.js → plugins.js → start.js。start.js 最后跑：magpie.start()、navHides()、决定首屏页、load()。boot.js 由 Go 现写（GET /boot.js），把语言/主题/字号/是否 web/是否 gateway 模式/折叠的侧栏组等塞进一个对象，让首帧就是对的，避免先英文后中文的闪动。
@learn 首帧前的语言/主题由服务端现写的 boot.js 注入，避免先英文后中文的闪烁。
@habit 读前端启动顺序，注意「谁必须在谁之前」。

## 8. 前端怎么保持同步：轮询与可见性

@file internal/gui/assets/app.js 4471-4571
@file internal/gui/assets/app.js 23711-23766
@note 没有 WebSocket/SSE 给页面用：页面靠定时轮询和事件。load() 读 state 并重画；visibilitychange/focus 时 loadBack()；drift 每 15s 问一次（仅 Agents 页）；更新徽标每 15min（web 每 60s）；页面隐藏时 POST /api/page-away 让服务端放掉它保留的东西。window.hidden 时轮询停。整套是「拉」不是「推」。
@learn 主 UI 用轮询 + 可见性事件，不用 SSE/WebSocket：简单、无需连接管理，代价是延迟。
@habit 设计同步机制先问「真的需要推吗」。

## 9. 原生窗口这层：Wails 与 ownWindow

@file internal/gui/app.go 356-380
@file internal/gui/window_peer.go 9-29
@file internal/gui/web.go 785-789
@note Wails 把窗口的请求交给 AssetOptions.Handler，ownWindow 把 RemoteAddr 设成 127.0.0.1、把 scheme 放进 context（wails:// 或 Windows 的 http://），于是「桌面窗口 = 本机 loopback」。isWeb/ownWeb 用 host 的接口类型区分「浏览器标签」「magpie web」「桌面窗口」三种来源，很多行为（能否开文件夹、要不要 key、gateway 模式）据此分叉。goJS/mainURL 则让已开窗口跳到某页而不重新加载。
@learn Wails 把窗口请求交给同一个 handler；ownWindow 伪装 loopback 是为了过 allow list。
@habit 读跨层代码先找「这一层在补什么平台的坑」。

## 10. 页面能反过来叫 Go 做事：Windows 接口

@file internal/gui/api.go 159-187
@note Windows 接口是「页面要的原生能力」清单：ShowMain、Quit、OpenURL、OpenFolder、ChooseFolder、Copy、FitPanel、TintPanel、TintTitleBar、SetTextSize。桌面用 host 实现，web 用 webHost（多数是空实现或返回错误），测试用假的。前端通过对应 /api 路由（如 /api/copy、/api/window/*）间接调用它们，前端本身不直接持有 Go 对象。
@learn 前端不直接持有 Go 对象，能力收敛成显式接口 + 一组路由。
@habit 读桥接层先列「暴露了哪些能力」。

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
@learn 第三方页面放 sandbox iframe，用 postMessage 桥，token 每次运行失效。
@habit 接第三方 UI 先想「它能不能直接碰主应用」。

## 12. 页面能读什么：permissions 与 pageRead

@file internal/gui/pluginpage.go 468-485
@file internal/gui/pluginpage.go 487-521
@file internal/gui/pluginpage.go 608-637
@file internal/gui/pluginpage.go 724-799
@note 页面能读的东西必须先在其 package.json 的 magpie.permissions 里声明（如 usage:summary、usage:day、providers:list），父窗口调 POST /api/plugin-pages/read 时服务端再核一次「这个插件声明过这个 read 吗」，没声明回 403。pageRead 只返回脱敏后的聚合（不返回 key、账号、地址）。apiFramed 兜底：即便页面绕过桥直接打 /api，Origin:null 也会被挡。
@learn 权限要「声明 + 服务端复核」两道：静态声明可审计，运行时强制才可信。
@habit 设计权限先问「只声明够不够」。

## 13. 插件页的本地服务：magpie web 下的转发

@file internal/gui/pageservice.go 119-206
@note 有的插件页要连它 host 部分在 127.0.0.1 起的本地服务。桌面窗口里 127.0.0.1 就是本机；但 magpie web 的浏览器在另一台机器，127.0.0.1 指向那台机器，于是帧连不上。pageservice 把服务挂到 /_magpie/plugin/<token>/_magpie/service/ 下，由本服务器反代到 127.0.0.1 的端口，并强制 sandbox + 改写 CSP 里的 'self'，让服务返回的东西仍跑在独立 origin。
@learn web 模式下 127.0.0.1 指向浏览器那台机器，所以要反代并改写 CSP。
@habit 读网络代码先问「这个地址在谁的机器上」。

## 14. 浏览器模式与鉴权：webGuard

@file internal/gui/web.go 272-418
@file internal/gui/web.go 621-623
@file internal/gui/apppage.go 1-80
@note magpie web 用启动链接里的 run key 换一个 HttpOnly、SameSite=Lax 的 cookie；webGuard 校验 cookie/key，或在 LazyCat 盒子上认盒子的登录；同一站点的跨源写由 webOwnPage / CrossOriginProtection 挡。应用自己的 Browser access（apppage.go）复用同一套 guard，只是把页面挂在应用自己的端口上，key 存在 web-page.json。桌面窗口的 /api 不走这套（它是进程内的）。
@learn run key 换 HttpOnly cookie，同站点跨源写还要额外挡。
@habit 读鉴权先列「信任边界有几层」。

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
@learn 验收分三层：Go 单测守协议、Playwright 跑真实页面、文档写权威说明。
@habit 读完子系统去测试里找「协议与安全边界」。
