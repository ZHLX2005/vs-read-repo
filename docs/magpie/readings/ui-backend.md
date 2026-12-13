---
vsr: 1
kind: reading
id: magpie-ui-backend-analysis
title: magpie UI 与后端通讯：源码解析
created: 2026-12-13
---

# magpie UI 与后端通讯：源码解析

> 对象：yetone/magpie（Go），HEAD 6a9b0c26。路径相对仓库根目录。
> 这份是 `plans/ui-backend.md` 的配套源码解析：每节对应阅读计划里的一个主题，记协议、机制、失败边界，以及读的时候真正卡住的问题。
> 行号锚定 HEAD，符号名比行号可靠。

## 1. 两句话概括

magpie 的「前端」是一份内嵌的原生 JS 页面（`internal/gui/assets/`），「后端」是 Go 写的同一个 `http.Handler`。二者之间**没有绑定生成器、没有 RPC 框架、没有打包器**：页面用 `fetch("api/…")` 打 JSON，Go 用 `http.ServeMux` 接。桌面窗口（Wails v3）、托盘面板、`magpie web` 的浏览器标签，加载的是同一份页面、走的是同一份 API。

`docs/subsystems/gui-shell.md` 开头一句就是权威定义：「The page talks to Go over a JSON API on the same handler, with no binding generator and no bundler.」

## 2. 请求从哪进来

@file internal/gui/api.go 1461-1480
@file internal/gui/api.go 1481-1488
@file internal/gui/app.go 460-470

`Handler(w Windows, gw *gateway.Server) http.Handler` 建一个 `http.ServeMux`：

1. 根路径 `/` 交给静态文件服务（`assets/`，`//go:embed` 内嵌，外面包 `revalidated`）。
2. `devRoutes`、`pluginPageRoutes`、`feedbackRoutes`、`appearanceRoutes` 各自挂一批路由。
3. 然后是一长串 `mux.HandleFunc("GET /api/…")` / `("POST /api/…")`。

关键点：**页面和 API 同一个 origin、同一个 handler**。桌面端把 `Handler` 交给 Wails 的 `application.AssetOptions{Handler: ownWindow(handler)}`（`app.go:468`）；web 端把 `Handler` 交给 `webServed`。所以「前后端通讯」本质就是一次进程内的 HTTP 往返——没有真实网络端口（桌面端），也不需要 CORS。

路由数量很大：`api.go` 一个文件就有 5000 多行、上百个 `HandleFunc`，`settings/*` 前缀就占 80 个左右（`/api/settings/redact-route`、`/api/settings/codex-*`、`/api/settings/plugin-option`…）。这是「一个 handler 吃下整个应用」的直接后果。

## 3. 前端只有一个请求函数

@file internal/gui/assets/app.js 133-245

整个前端的网络出口就是一个 `async function api(path, body, heads, signal)`：

- `body === undefined` → GET，否则 POST，body `JSON.stringify`。
- 路径拼成 `"api/" + path`（相对当前页面），所以桌面窗口、web、插件反代下都对。
- `heads` 回调拿到 `res.headers`（例如 `loadQuotas` 读 `X-Magpie-Reading`）。
- `signal` 用来取消（读者已经翻页的那次读）。
- 非 2xx：把响应体的 `{error, code, …}` 翻成 `Error`，并挂上 `code` / `offline` / `proxy` / `output` 等字段；**响应体不是 JSON**（代理的 HTML 错误页）走 `notJSON`，用页面标题而不是「did not match pattern」来说。
- 成功：解析 JSON；处理 `optionLists` 索引还原；处理同读（`X-Magpie-Same`）与行增量（`X-Magpie-Delta`）；最后 `noteAccounts`（给「隐藏账号」功能记账）。

调用点约 190 处，覆盖 `state`、`set`、`settings`、`providers`、`agents`、`usage`、`plugins`、`groups`、`keys`、`sessions`… 几乎所有页面。**没有第二套传输**：页面的每一次读和写都从这里出去。

`fail(rw, err)`（`api.go:4754`）是 Go 侧对应的错误出口：统一写 `{error, code, …}`，并把 `runtime_unavailable`、`no_link_handler`、`config_blocked`、`proxy_why`、`unreachable` 等具体类型翻成结构化字段，前端按 `code` 出人话。

## 4. 省一次：同读去重与行增量

@file internal/gui/api.go 4541-4581
@file internal/gui/api.go 4583-4607
@file internal/gui/api.go 4609-4734
@file internal/gui/assets/app.js 127-131

读得多、变得少的接口（主要是 `sessions`、`sessions/stats`）做了两层省：

- **同读（whole-answer）**：`writeJSONSame` 把整份回答编码后算 SHA-256 前 16 字节作 `X-Magpie-Tag`；请求带 `X-Magpie-Had: <tag>` 且内容没变，就回 `X-Magpie-Same: 1` 且**没有 body**，前端直接复用上次那个对象（`sameReads` Map）。前端 `readsSame(path)` 只对 `sessions`/`sessions/stats` 启用。
- **行增量（row-level）**：`writeJSONRows[T]` 对长列表再进一步：每个行单独哈希，整表的 tag 也发；请求带旧 tag 时回 `X-Magpie-Delta: <key>`，列表里只放**新增的行**，旧的连续段用 `[from, count]` 指代（前端 `flatMap` 把它展开成上次数组的切片）。

为什么不用标准 HTTP 缓存（ETag/304）？代码注释写得很直白：**WebView2 不发 `If-None-Match`，Wails 把 304 变成 505**。所以只好自己在应用层做「标签 + 复用」。

还有一层：`writeSame` 的设计是「写两遍」——一遍进哈希算 tag，一遍直接写 `rw`（没命中才写）。这样整份回答从不整体驻留内存；注释说统计页每份约 6MB，两次缓冲曾让 warm start 多占 12.5MB。`writeJSONRows` 同理，先每行编码成小缓冲算哈希，再只把要发的行直接写给 `rw`。

## 5. 状态怎么写

@file internal/gui/api.go 4325-4479
@file internal/gui/api.go 1666-1686
@file internal/gui/statewrite.go 58-155
@file internal/gui/laststate.go 123-138

`GET /api/state` 是页面最重要的读。`state()` 汇总 `agents`、`providers`、`settings`（经 `stateSettings` 去掉 token/webhook 等凭据）、`catalog`、`gatewayMode` 等。

`writeStateJSON` 做两件事：把 state 写给 `rw`，同时算「保留态」的哈希。它每个 agent 只编码一次，同时写进「发送」和「哈希」两路；只有不含 agents 的那部分（含 settings 的和不含的）编码两次。返回的哈希供两用：下次同读的 `X-Magpie-Tag`，以及 `lastKnown()` 的保留。

`?last=1` 直接回上次保留的状态（`laststate.go`），让首屏在新鲜 state（可能几秒）还没回来时先用旧的整体画出来，避免空白。

写操作（`POST /api/set`、`POST /api/settings`…）的约定是：**一律回「写完之后的新 state」**。前端拿到整份 state 就重画，不自己局部拼。`/api/set` 改一个字段，回的也是 `state()`。

## 6. 一次请求内的共享，以及唯一的门

@file internal/gui/api.go 4217-4225
@file internal/gui/api.go 4227-4279

`held` 中间件包住所有 `/api`：

- `provider.Hold()`：一次请求内所有「按模型解析行」的读共享一份 catalog 构建（`/api/state` 在几百个模型时曾要 4 秒）。
- `filememo.Hold()`：读过的文件不再逐个查。
- 对 `sessions`/`usage`：`sessions.Ask()` 让预热读全速进行，`readingPage()` 页面休息时归还，`tightenGC()` 在轮询期间用 GOGC 10 收紧。
- 非 GET 请求结束时 `provider.Changed()` 丢掉缓存；`/api` 的写还调 `provider.UserAsked()`。

`noFramedAPI` 是桌面窗口 `/api` 的**唯一门**：桌面窗口没有 key，它靠 `Origin: null`、`Sec-Fetch-Dest: iframe/frame/embed/object`、`Sec-Fetch-Site: cross-site` 来判定「这不是本窗口发的」，挡掉插件沙箱页或别的站点。也就是说，桌面窗口的安全模型是「进程内 + 来源头」，不是鉴权。

## 7. 前端怎么启动

@file internal/gui/assets/index.html 25-45
@file internal/gui/assets/index.html 782-818
@file internal/gui/assets/start.js 1-28
@file internal/gui/api.go 1489-1654

`index.html` 的加载顺序是有讲究的：

1. `<head>` 里先 `boot.js`、`theme.js`、`omarchy.js`——首帧之前就要有语言、主题、字号。
2. `<body>` 末尾是各内置插件页的脚本（`plugins/gateway/client.js`、`plugins/sessions/client.js`…），再到 `app.js`、`plugins.js`，最后 `start.js`。

`boot.js` 不是静态文件，是 `GET /boot.js` 由 Go 现写的：把 `lang`、`theme`、`textSize`、`web`、`gateway`/`gatewayWhy`、`navFolded`、`name`、`pin`、`noVideo` 等塞进一个对象。目的写在注释里——「它们原本只随 settings 一起来，于是标签页先闪英文」。`boot.js` 还负责给静态资源加 `?v=<Version>` 缓存破坏。

`start.js` 最后跑：`magpie.start()`（把内核里的插件页挂上）、`navHides()`（按内置插件开关隐藏页）、`keptView()` 决定首屏（`?view=` 优先，否则上次的 `magpie.lastView`，再否则第一页）、最后 `load()`。

## 8. 前端怎么保持同步：拉，不推

@file internal/gui/assets/app.js 4471-4571
@file internal/gui/assets/app.js 23711-23766

页面**没有**给主 UI 用的 SSE/WebSocket（SSE 只出现在 artifact 运行时和网关的 artifact 接口，是另一套东西）。主页面靠：

- `load()` 读 `state` 并重画；`loadBack()` 在 `visibilitychange`（重新可见）和 `focus` 时触发。
- `drift` 每 15s 问一次，只在 Agents 页，且菜单打开/页面隐藏时跳过。
- 更新徽标每 15min 一次（web 每 60s）。
- 页面隐藏时 `POST /api/page-away`（`keepalive`），让服务端把它保留的 Sessions/Usage 数据在 30s 后放掉。
- `document.hidden` 时这些定时器/循环直接 return。

所以整个同步模型是**客户端轮询 + 事件触发**。对「多窗口同时开、浏览器标签、后台省电」来说，拉比推简单：不需要连接管理、重连、背压；代价是延迟和空轮询。真正需要「推」的只有窗口外壳层（见下节）和网关的流式回复（那是 gateway 自己的 SSE，不是 UI）。

## 9. 原生窗口这层

@file internal/gui/app.go 356-380
@file internal/gui/window_peer.go 9-29
@file internal/gui/web.go 785-789

`Run` 起 Wails v3：托盘图标 + 面板 + 主窗口 + 单实例交接 + `magpie://` 链接 + 开机自启。窗口的请求交给 `ownWindow(handler)`：

- `ownWindow` 把 `r.RemoteAddr` 设成 `127.0.0.1:0`——因为 Wails 交来的请求没有 RemoteAddr、还填了 `192.0.2.1:1234`（TEST-NET-1），allow list 会把桌面窗口当成外部机器。桌面窗口只可能是本机，所以伪装成 loopback。
- 把原生 scheme 放进 context（`wails://`，Windows 上是 `http://`），供 CSP 的 `ownSources` 用。

`isWeb(w)` / `ownWeb(w)` 用 host 的**接口类型**区分来源：`browserTab` = 浏览器标签，`webHost` = `magpie web`，`*host` = 桌面窗口。很多行为据此分叉（能不能开文件夹、要不要 key、gateway 模式）。

反向的「Go 叫页面」走 `ExecJS`：`goJS(url)`（让已开窗口跳到某页而不重载）、`captionJS`（告诉页面窗口是否最大化）、`pageHiddenJS`/`pageShownJS`（窗口隐藏/显示）、`mainClosedJS`。这是外壳层的「推」，和业务数据的「拉」分开。

## 10. 页面叫 Go 做事：Windows 接口

@file internal/gui/api.go 159-187

`Windows` 接口是「页面要的原生能力」清单：`ShowMain`、`Quit`、`OpenURL`、`OpenFolder`、`ChooseFolder`、`Copy`、`FitPanel`、`TintPanel`、`TintTitleBar`、`SetTextSize`。

前端**不直接持有 Go 对象**，而是打对应路由（`/api/copy`、`/api/window/ontop`、`/api/settings/open-window`…），Go 侧在 handler 里调 `w.Copy(...)` 之类。桌面用 `*host` 实现，web 用 `webHost`（多数返回错误或空操作），测试用假的。

这样「前端能做什么」被收敛成一个显式接口 + 一组路由，而不是任意方法调用。

## 11. 社区插件页：沙箱 iframe 与 postMessage 桥

@file internal/gui/pluginpage.go 42-68
@file internal/gui/pluginpage.go 139-222
@file internal/gui/pluginpage.go 367-466
@file internal/gui/assets/pluginpages.js 1-30
@file internal/gui/assets/pluginpages.js 86-114
@file internal/gui/assets/pluginpages.js 193-260
@file internal/gui/pagebridge.js 1-80
@file internal/gui/pagebridge.js 206-237

社区插件的页面不是直接塞进主文档，而是 `<iframe sandbox="allow-scripts">`（`pluginpages.js`）：

- 文件从 `/_magpie/plugin/<token>/` 提供（`pluginPagePrefix`）。`token = HMAC(本次运行密钥, spec)` 的前 16 字节，换一次运行就失效（`pageToken`）。
- 页面**不能**直接 `fetch("/api")`：CSP `connect-src 'none'`，且即便绕过，`apiFramed` 也会把 `Origin: null` 挡掉。
- 页面加载 `_magpie/bridge.js`（`pagebridge.js`），把请求包成 `{magpie:1, id, method, params}` 用 `postMessage` 发给 `parent`。
- 父窗口（`pluginpages.js` 的 `message` 监听）校验 `e.source === frame.contentWindow`，再转成对 `/api/plugin-pages/*` 的请求，把结果 postMessage 回去。
- 页面 10s 内不说 `hello`（`HELLO_MS`）就当坏了，显示「This page stopped working」；读者离开 10 分钟（`IDLE_MS`）且没有 `keepAlive`，帧就被放掉。

`pagebridge.js` 还提供主题（`--magpie-*` 变量）、可见性、`magpie.options.get/set`、`magpie.read(name, params)`、`magpie.copy`、`magpie.image.copy/save`、`magpie.openPlugin`、`magpie.onAction`。这些全部走同一条 postMessage 通道，没有例外。

## 12. 页面能读什么：permissions 与 pageRead

@file internal/gui/pluginpage.go 468-485
@file internal/gui/pluginpage.go 487-521
@file internal/gui/pluginpage.go 608-637
@file internal/gui/pluginpage.go 724-799

权限是「声明 + 服务端复核」两道：

- 插件在 `package.json` 的 `magpie.permissions` 里声明它能读什么（`usage:summary`、`usage:day`、`providers:list`）。
- 父窗口调 `POST /api/plugin-pages/read` 时，服务端 `windowOf(spec)` 拿到这个插件**声明过的** reads，`slices.Contains(reads, in.Read)` 不成立就回 403「X's package doesn't ask to read …」。
- `pageRead` 只返回脱敏后的聚合：`providers:list` 只给 id 和 name（不给 key、账号、地址）；`usage:summary` 按模型名合并、取前 20，不返回任何 key/账号/session。

`apiFramed` 是兜底：即便页面绕过桥直接打 `/api`，`Origin: null` 或 `Sec-Fetch-Dest: iframe` 也会被 `noFramedAPI` 挡掉。

两道不是重复：`package.json` 是「这个页面被允许读什么」的**静态声明**（可审计、可展示给用户），服务端复核是「这次请求真的被允许吗」的**运行时强制**。只留 package.json 等于信任页面自报；只留服务端等于没有「安装前告诉用户」的依据。

## 13. 插件页的本地服务

@file internal/gui/pageservice.go 119-206

有的插件页要连它 host 部分在 `127.0.0.1` 起的本地服务。桌面窗口里 `127.0.0.1` 就是本机；但 `magpie web` 的浏览器在**另一台机器**上，`127.0.0.1` 指向那台机器，帧就「refused to connect」。

`servePageService` 把服务挂到 `/_magpie/plugin/<token>/_magpie/service/<path>` 下，由本服务器反代到 `127.0.0.1:<port>`：

- 只有 `web` 模式才提供（桌面窗口里 `127.0.0.1` 本来就是服务的机器）。
- 强制加 `sandbox allow-scripts; frame-ancestors 'self'`，并把服务自己 CSP 里的 `'self'` 改写成「本服务器上这个服务的根 + ws/wss」（`serviceSelf`），因为服务眼里 `'self'` 是整个 `127.0.0.1:<port>`，在反代后要重新命名。
- 仍要过 `webGuard`（token 只发给已登录的 `/api`）和 allow list。

## 14. 浏览器模式与鉴权

@file internal/gui/web.go 272-418
@file internal/gui/web.go 621-623
@file internal/gui/apppage.go 1-80

`magpie web` 和应用的 Browser access 共用一套 guard：

- 启动链接里带 run key，浏览器拿它换一个 `HttpOnly`、`SameSite=Lax`、`Secure`（TLS 时）的 cookie，`MaxAge` 约 400 天。
- `webGuard` 校验 cookie/key；LazyCat 盒子上认盒子 ingress 的 `X-HC-User-ID/Role/Source`（且要 `ADMIN` + 来自浏览器的请求）。
- cookie 是 `SameSite=Lax`，同站点（同域不同端口、兄弟子域）会带上，所以还要 `webOwnPage` + net/http 的 `CrossOriginProtection`（`Sec-Fetch-Site` 同源或 none；没有 Fetch Metadata 的浏览器则看 Origin）来挡同站点的跨源写。
- `webServed` 把整条链拼起来：`closesWhenDraining(onePort(gateway.AllowGuard(gateway.ClientCertGuard(webHandler(...)))))`——页面的端口同时服务网关的客户端路由（`/v1/…`、`/mcp/…`），一个反代 location 就能同时喂页面和 agent。

桌面窗口的 `/api` 不走这套：它是进程内、无 cookie、无 key，靠 `noFramedAPI` 的来源头兜底。

## 15. 验证与边界

@file docs/subsystems/gui-shell.md 2821-2899
@file internal/gui/web_test.go 1-40
@file internal/gui/sessions_same_test.go 1-70
@file internal/gui/pluginpage_test.go 1-60
@file internal/gui/pluginpanel_test.go 1-40
@file internal/gui/web_oneport_test.go 1-40
@file internal/gui/tests/plugin-page.test.cjs 1-30
@file internal/gui/tests/web-app-standalone.test.cjs 1-30

三层验收：

- **Go 单测**守协议与安全边界：`TestWebGuard`（cookie/key/书签）、`TestSessionsSentOnceWhileTheSame`（同读：第二次带同 tag 回 `X-Magpie-Same` 且无 body，带别的 tag 回全量）、`TestPluginPageServedShutIn`（CSP）、`TestPluginPageNoAPI`（`Origin: null` 被挡）、`TestPluginPageReadsWhatItDeclared`（未声明的 read 回 403）、`TestWebOnePortServedHere/Elsewhere`（同端口既服务页面又服务网关）。
- **Playwright**（`internal/gui/tests/*.test.cjs`）在 Chromium 和 WebKit 里跑真实页面：`plugin-page.test.cjs` 验证沙箱帧、主题、options、声明的 read、坏页卡片；`web-app-standalone.test.cjs` 验证加到家屏幕后的安全区。`make test-ui` 跑全套，**CI 不跑**，改了 GUI 要本地跑并报结果。
- **权威文档**：`docs/subsystems/gui-shell.md` 的 Runtime path（第 63-75 行）和职责表，把每个子系统对应到源码文件。

边界总结：桌面窗口是「进程内 + 来源头」，没有鉴权；web 是「cookie + SameSite + Sec-Fetch + 可选 TLS/证书」；插件页是「沙箱帧 + token + postMessage + 声明式权限 + 服务端复核」；插件本地服务是「反代 + 重写 CSP + 同一套 guard」。四层的信任假设逐级收紧，读的时候要分清当前请求落在哪一层。
