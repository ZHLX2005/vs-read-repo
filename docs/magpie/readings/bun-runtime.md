---
vsr: 1
kind: reading
id: magpie-bun-runtime-analysis
title: magpie：Bun 运行时与 UI 插件（源码解析）
created: 2026-12-13
---

# magpie：Bun 运行时与 UI 插件（源码解析）

> 对象：yetone/magpie（Go + JavaScript），HEAD 6a9b0c26。路径相对仓库根目录。
> 这份是 `plans/bun-runtime.md` 的配套解析，回答四个问题：为什么选 Bun、Bun 与 Node 的
> 差别、Bun 在 Go 里怎么用、UI 插件怎么实现。行号锚定 HEAD；符号名比行号可靠。
> 九篇文档现在都锚定同一个 HEAD，行号可以互换使用。

## 1. 一句话概括与证据分级

@file internal/plugin/store.go 1-17
@file docs/subsystems/provider-plugins.md 7-14

`internal/plugin` 包的第一句注释是定位：「Package plugin runs OpenCode's provider plugins for magpie」。magpie 不自己实现那些订阅，而是跑社区给 OpenCode 写的 npm 插件；Go 侧 `internal/plugin` 负责安装、启动、协议，Bun 侧 `host.js` 负责 `import()` 插件并实现 OpenCode 的 `PluginInput`/hooks。

「为什么是 Bun」这个问题，仓库里的证据分三级，必须分开写：

| 级别 | 内容 | 出处 |
| --- | --- | --- |
| 文档明说 | Bun 直接跑 TypeScript，入口可以写 `index.ts` | `site/public/docs/plugins.html:273` |
| 文档明说 | 插件是 npm 包，用 `bun add --ignore-scripts` 安装，与 OpenCode 一致 | 同上 `:277`，`store.go:1225` |
| 结构推断 | Go 桌面应用不能要求用户装 Node，运行时必须能自下载、可校验、单文件落地 | `bun.go:33-53`、`bun.go:278-357` |
| 反面证据 | 热路径上的 JS（网关中间件）故意**不**跑 Bun，跑 Go 里的 moejs，理由是「一次到 Bun 的往返要几十微秒」 | `gateway-middleware.md:3`、`reference.md:1769-1775`；引擎的用法见 [`moejs.md`](moejs.md) |

仓库里**没有**「Bun 更快/更小」「OpenCode 本身跑在 Bun 上」这类话。`opencode_discover_test.go:268` 里的「under node」说的是 magpie 自己写的 `opencode_models.js` 在测试里用 node 跑，不是 OpenCode 的运行时。写文档时不要把这句读成「OpenCode 跑在 Node 上」。

## 2. 包边界：谁跑谁的代码

@file internal/plugin/host.js 1-27
@file internal/plugin/host.go 55-88

`host.js` 顶部 27 行是协议规范：`{id, method, params}` 请求；`{id, result}` / `{id, error}` 回复；`fetch` 先 `head` 再若干 `chunk`（base64）再 `result: null`；`abort`/`credit` 两个控制消息；`log`/`toast`/`auth` 等主动事件。

Go 侧 `message` struct 是这些形状的并集（`ID`/`Result`/`Error`/`Event`/`Status`/`Headers`/`Data` 加事件字段）。`ID == 0` 一律当事件。

这条边界的意义：**插件代码永远不编进 magpie 的二进制**，所以插件可以用任意 npm 依赖、任意 TS 语法，magpie 升级也不必重编插件；代价是协议、流控、取消、上限都得自己写。

## 3. Bun 与 Node（一）：仓库里被 Bun 逼出来的六个补丁

@file internal/plugin/systemca.go 18-52
@file internal/netproxy/bridge.go 290-321
@file internal/plugin/host.js 440-461
@file internal/plugin/host.js 578-591
@file internal/plugin/host.js 978-1008
@file internal/plugin/store.go 120-127

通用对比表没有意义，能验证的是「因为运行时是 Bun，这个仓库不得不做什么」：

| 差别 | 后果 | 补丁 |
| --- | --- | --- |
| Bun 只信自带的根证书，不信系统库 | 公司代理/VPN 后面 `bun add` 报 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`，插件请求报 `self signed certificate in certificate chain` | `caEnv` 注入 `NODE_USE_SYSTEM_CA=1`（Bun 1.4.2 起支持）和 `NODE_EXTRA_CA_CERTS` |
| Bun 只吃 `http://`/`https://` 代理 | `socks5://` 代理下每次 registry 请求都 `UnsupportedProxyProtocol`（#1409） | `netproxy.ForBun` 把 SOCKS5 桥成 HTTP，`EnvForBun` 在启动 Bun 前改环境 |
| Bun 的 `*_PROXY` 只读一次，fetch 没有「跳过代理」选项 | 一个 provider 配了 `direct` 也走代理 | 启动时改名成 `MAGPIE_*_PROXY`，每个 fetch 由 `via`（AsyncLocalStorage）决定用哪个 |
| Bun 跟任意重定向，只丢 Authorization/Cookie | `x-api-key`、`x-goog-api-key` 会漏给 `Location` 指向的第三方 | host.js 自己实现「只跟同源重定向」 |
| Bun 的 `node:http2` 直连，无视代理 | Cursor 插件走 `node:http2`，聊天全部绕过代理（#1035） | 包一层 `http2.connect`，用 `createConnection` 走隧道 |
| Bun 在 Windows 上会把短 `package.json` 写在长的上面而不截断 | 之后每次 `bun add` 都 `failed to read/parse package.json`（plugins#405） | `mendPackageJSON` 每次 bun 命令前后砍掉尾巴，坏文件另存 `.broken` |

## 4. Bun 与 Node（二）：Node 兼容层的真实使用面

@file internal/plugin/host.js 29-40
@file internal/plugin/host.js 672-722
@file internal/plugin/host.js 2164-2194
@file internal/plugin/pi.js 1-29

host.js 的 import 全是 `node:` 模块：`async_hooks`（AsyncLocalStorage 传账号/代理作用域）、`crypto`、`dns`、`fs`、`http2`、`net`、`os`、`path`、`readline`、`stream`、`tls`、`url`。插件代码按 Node 写就能跑——这是「OpenCode 插件不改就能用」的前提。

两处能看出 Bun 与 Node 的**行为差异**（不是 API 差异）：

- **错误文案**：Bun 的 TLS 失败只说 `unable to get issuer certificate`，连接断开只说 `The socket connection was closed unexpectedly… pass verbose: true`。`throwTLS`/`closedSaid` 把主机名补进去，否则用户会以为是厂商拒绝账号。
- **模块缓存**：`withFiles` 先看 `require.cache` 存不存在；Bun 不一定有，没有就退化成「看文件夹里所有文件」。注释写得很直白：「No list, when Bun has no require.cache」。

## 5. Bun 从哪来：固定版本 + 每平台校验和

@file internal/plugin/bun.go 33-53
@file internal/plugin/bun.go 74-114

```go
const BunVersion = "1.4.2"   // 下载的默认版，也是允许的最老版
var bunSums = map[string]string{ … }  // 各平台 zip 的 SHA-256
```

- `BunVersion` 是**下限**不是上限：`bunState.usable` 判据是「不早于 `BunVersion` 且不在 `Bad` 里」，更新的版本会被 `CheckBun` 收进来。
- 注释明确要求：改 `BunVersion` 时同步改 `bunSums`、`testenv.MinBun`（`internal/testenv/bun.go:14`，`TestMinBunIsBunVersion` 会在不一致时失败）、CI 的 `bun-version`（`.github/workflows/test.yml:124` 现在是 `1.4.2`）。
- `bunTargetFor`：x64 的 Linux/Windows 用 baseline（不带 AVX2 也能跑），arm64 没有 baseline；musl Linux 用 musl 构建；Android 单独一套；darwin 只用普通构建。
- 校验和的作用不是防篡改，而是「GitHub release 打不开时还能走镜像，镜像来的包仍按官方 SHA-256 验」。

## 6. 下载与解包：三个真实坑

@file internal/plugin/bun.go 278-357
@file internal/plugin/bun.go 359-405
@file internal/plugin/bun.go 407-440
@file internal/plugin/bunready.go 1-20

1. **代理切 HTTP/2 流**：`getURLFrom` 在连接断开时改用 HTTP/1.1 重试（`netproxy.AgainOverHTTP1`），因为几十 MB 的 zip 在会切流的代理上每次 HTTP/2 都断。
2. **慢链路会停一分钟又继续**：`downloadStall = 60s` 只看「下一个字节等多久」，不设总时长上限（#5572）。
3. **下载占锁会拖垮全进程**：早先的实现在持锁状态下等下载，导致所有插件请求零字节、无日志、路由组不 failover（#6735）。现在下载在后台，每个 Bun 只跑一个（`fetchBun`），调用方等 10s 拿 `BunNotReadyError`，网关切下一个成员。

解包细节：zip 落盘到临时文件（不读进内存，注释记了 512MiB 容器 RSS 涨 ~65MB 的事故）；边下边算 SHA-256；只取 `bun.exe`/`bun` 一个文件，写 `.part` 再 rename。

## 7. 版本状态机：state.json 四个字段

@file internal/plugin/bunupdate.go 31-43
@file internal/plugin/bunupdate.go 45-59
@file internal/plugin/bunupdate.go 91-105
@file internal/plugin/bunupdate.go 194-254
@file internal/plugin/bunupdate.go 256-304
@file internal/plugin/bunupdate.go 306-327

```go
type bunState struct {
    Current  string    // 现在用的，"" 表示 BunVersion
    Previous string    // 留着回退的
    Bad      []string  // 试过不行、别再用的
    Checked  time.Time // 上次检查时间
}
```

`CheckBun` 的判据：比现在新 && `usable` && 发布满 `bunSettle`（48h，躲开刚发就炸的版本）。流程是下载 → `tryBun` 冒烟 → 写 state → 如果宿主没在服务请求就 `Restart()`。失败进 `Bad` 并从磁盘删掉；`fallBack` 回到 `Previous`（没有就用 `BunVersion`）。`pruneBuns` 只留 Current、Previous。

`bunRoot()` 有一个细节：musl Linux 下目录是 `bun/musl/`，因为同一个版本号在 glibc 和 musl 下是不同的构建，一个容器换了基础镜像后不能复用另一个的二进制和 state（#1877）。

`KeepBunUpdated` 启动后 2 分钟第一次查，之后每 `bunEvery`（6 小时）一次，只在「有插件要跑且 Bun 已在手」时才查。

## 8. 等待与降级：BunNotReadyError 与 bunFromPath

@file internal/plugin/bunready.go 34-76
@file internal/plugin/bunready.go 78-99
@file internal/plugin/bunready.go 197-230
@file internal/plugin/bunready.go 251-295
@file internal/plugin/bunupdate.go 169-192

- `bunReadyWait = 10s`：`hostBun` 从下载开始算，超过就返回 `BunNotReadyError`，文案分「还在下（带已下时长）」和「下失败（带原因）」两种。
- `bunRetryGap = 1min`：失败后一分钟内不再重试，避免每个请求都触发一次下载。
- `bunSayGap = 30s`：同一条「未就绪」日志最多 30 秒一条。
- 下载失败时 `bunFromPath` 兜底：PATH 上的 `bun`、`~/.bun/bin/bun`，要求版本不早于 `BunVersion`、不在 `Bad`、通过 `tryBun`，然后复制成 `magpie-bun`。注释的立场很清楚：「magpie's checksummed build stays the one used whenever it can be had; the user's own Bun is better than no plugins.」
- `tryBun` 只测宿主真正依赖的三件事：`--version` 说得对、`node:async_hooks` 的 AsyncLocalStorage 能用、`fetch` 和 `fs` 在。

## 9. bunCommand：一个函数配齐所有环境

@file internal/plugin/bun.go 442-462
@file internal/plugin/host.go 2537-2562
@file internal/plugin/systemca.go 42-52

```go
var bunCommand = func(ctx, bun, dir string, args ...string) *exec.Cmd {
    cmd := command(ctx, bun, args...)
    cmd.Dir = dir
    e := dlEnv()                                  // 默认：下载用代理
    if len(args) > 0 && args[0] == "run" { e = env() }  // 宿主：magpie 的代理
    cmd.Env = append(netproxy.EnvForBun(e), "BUN_INSTALL_CACHE_DIR="+installCacheDir())
    cmd.Env = append(cmd.Env, caEnv(cmd.Env, dir)...)
    cmd.Env = append(cmd.Env, registryEnvFor(ctx, cmd.Env)...)
    return cmd
}
```

`bun run`（宿主）和 `bun add`（安装）用**两套不同的代理**：前者是插件替用户发给厂商的，后者是 magpie 自己下载包的。`hostEnv` 再补一层：把 `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` 改名为 `MAGPIE_*`（Bun 只读一次，改名后由 host.js 每个 fetch 自己决定），加 `MAGPIE_ADDR` 和 `MAGPIE_EXE`。

`registryEnvFor` 只在 Bun 自己找不到 registry 时补 `BUN_CONFIG_REGISTRY`/`NPM_CONFIG_REGISTRY`；「国内镜像」开关打开时指向 npmmirror。

## 10. 三种调用形态

@file internal/plugin/store.go 104-118
@file internal/plugin/store.go 1224-1236
@file internal/plugin/dist.go 462-471
@file internal/plugin/host.go 1319-1331
@file internal/plugin/host.go 1364-1369

| 形态 | 命令 | 锁/超时 | 说明 |
| --- | --- | --- | --- |
| 装包 | `bun add --ignore-scripts <spec>` | `installMu` 串行 | 不跑 `postinstall`，和 OpenCode 一致；失败会 `dropBroken` 后重试一次 |
| 更新/修锁 | `bun update --ignore-scripts …` | 同上 | `mendDist` 在每次 bun 命令前把锁拉回 `package.json` |
| 长驻宿主 | `bun run --preload opens.js host-<hash>.js` | 无（生命周期由 host.go 管） | stdin/stdout 是协议通道 |
| 冒烟测试 | `bun -e <script>` | 30s | 只用于 `tryBun` |

`startOn` 在拉起之前还做两件与 Bun 无关但必须先做的事：`catalog.Seed()`（先用内置模型目录，别卡 models.dev）和 `seenStampParts()`（记插件文件时间戳，用于判断要不要重启）。

## 11. host.js 落盘与 preload 纪律

@file internal/plugin/host.go 1105-1128
@file internal/plugin/opens.js 1-20
@file internal/plugin/opens.js 151-165
@file internal/plugin/opens.js 183-196

`hostScript` 把 `go:embed` 进来的 `host.js` 写到 `plugin-host/host-<sha256 前 6 字节>.js`：同名同内容直接复用；写入时如果 Windows 因为另一个实例已经打开而拒绝 rename，就再读一次比对内容。这样升级天然生效，也不会读到半份文件。

`--preload opens.js` 在插件代码之前跑：

- 包 `Bun.spawn`/`spawnSync`，拒绝「打开空目标」的命令（`cmd /c start "" ""`、`explorer` 空路径、`open ""`、`xdg-open ""`），改成跑一个立即结束的空程序，并在 stderr 说明。事故背景：Windows 上资源管理器每 10 秒弹到 `plugin-work`。
- `withPreload` 给插件自己起的 Bun 脚本也补 `--preload`，让纪律递归生效（`bun -e`、`bun file.js`、`bun run file.js` 三种形态）。

## 12. init 契约与上限表

@file internal/plugin/host.go 1456-1502
@file internal/plugin/host.js 4592-4608
@file internal/plugin/host.go 172-234

`init` 是唯一不可取消的调用。Go 侧一次交清：`authPath`、`modelsDevPath`、`piPath`、`directory`、`config`、`prefer`、`options`、插件清单、`loadMillis`/`listMillis`、`lineMax`、`heavy`。

Go 侧定义的上限（子进程通过 init 和每条消息得知）：

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `streamWindow` | 512 KiB | 单个 fetch 的信用窗口 |
| `streamBudget` | 64 MiB | 所有 fetch 的窗口之和 |
| `maxFrame` | 64 KiB | 单帧上限 |
| `frameOverhead` | 2048 | 每帧的额外记账 |
| `rpcReserve` | 64 | 给普通 RPC 预留的调用槽 |
| `streamLimit()` | 128 | 同时流式调用数 = 64MiB / 512KiB |
| `callLimit()` | 192 | 全部调用槽 = 128 + 64 |
| `maxWireLine` | 32 MiB | 单行上限 |
| `maxHeadBytes` / `maxHeadEntries` | 64 KiB / 256 | head 信封上限 |
| `streamWait` | 1 min | 等不到窗口时最多等多久 |

## 13. UI 插件（一）：两套东西，先分开

@file internal/pluginrt/pluginrt.go 1-11
@file internal/plugin/page.go 15-32
@file internal/pluginrt/pluginrt.go 70-85
@file docs/subsystems/plugin-runtime.md 295-300

| | 内置插件 | 社区插件页面 |
| --- | --- | --- |
| 注册 | `pluginrt.Register(Manifest)`，`plugins/all` 导入全部 | `package.json` 的 `magpie.page` |
| 跑在哪 | 与 app.js 同一作用域，无沙箱 | `sandbox="allow-scripts"` 的 iframe，独立 origin |
| 怎么画 | `ctx.slots.add("page", {html, mount, …})` 直接插 DOM | iframe 加载 `/_magpie/plugin/<token>/…` |
| 怎么通信 | 直接调函数（`magpie.call`） | `postMessage` + 白名单 |
| 要不要 Bun | 不要 | 不要（除非声明了 `service`，页面背后有本地服务） |

`page.go` 的 `WindowSpec.Hooks` 注释是关键的边界提醒：同一个包的**请求钩子**跑在页面沙箱之外，「they can read local files whatever its Reads are」。也就是说：页面安全 ≠ 插件安全。

## 14. UI 插件（二）：kernel.js 的注册、插槽、错误边界

@file internal/gui/assets/kernel.js 1-18
@file internal/gui/assets/kernel.js 20-58
@file internal/gui/assets/kernel.js 60-125
@file internal/gui/assets/kernel.js 226-274
@file internal/gui/assets/index.html 782-803

```js
magpie.plugin("redact", (ctx) => {
  ctx.slots.add("page", { key: "masking", title: "Masking", html: `…`,
    open() {…}, refresh() {…}, reload() {…}, leave() {…} });
});
```

- `add()` 校验 key 格式、不许重复、不许和已有 `view-<key>` 撞名，然后把 `<main class="view">` 插到 `<template data-slot="page">` 前面。
- `start()` 在 app.js 装配完后统一 mount；之后窗口用 `magpie.call(key, hook, …)` 调钩子。
- `run()` 是错误边界：钩子抛异常或 promise 失败，把这一页换成「This page stopped working / Try again」，其他页面照常；`retry()` 把 markup 放回去、重新 mount、重跑出错的钩子。
- `ui` 是画界面的 kit：`el`/`button`/`toggle`/`menu`/`row`/`form`；`form` 直接吃 Go 侧 `pluginrt.SchemaOf` 生成的 JSON Schema（boolean→开关，enum→菜单，number→带范围的输入框）。
- 加载顺序由 `TestBuiltinClientsLoaded` 钉死：kernel.js → 各插件 client.js → app.js → 各插件 page.js → start.js；CSS 必须在 `<head>`；所有资源带 `?v=<hash>`。

## 15. UI 插件（三）：社区页面的 token、CSP、越界检查

@file internal/plugin/page.go 34-56
@file internal/gui/pluginpage.go 31-44
@file internal/gui/pluginpage.go 139-222
@file internal/gui/pluginpage.go 247-273
@file internal/plugin/page_test.go 14-72

链路：

1. `plugin.Window(target)` 解析 `magpie.page`/`magpie.panels`/`magpie.actions`/`magpie.permissions`。`PageSpec.File` 必须是包内 `.html`，`Icon` 必须在页面文件夹里，`Replaces` 只能是 `Replaceable` 里的四个，`Service` 只能是 `{port, option}`。
2. `windowParts()` 给每个页面算 `key = "plugin-" + ShortName`（冲突加 `-2`），token = `pageToken(spec)` = `HMAC-SHA256(本次进程随机密钥, spec)[:16]` 的十六进制，32 个字符。
3. `servePluginPage` 用 `hmac.Equal` 找 token 对应的目录，`plugin.FileIn` 保证文件在文件夹内（`../`、绝对路径、符号链接、非 HTML 全部拒绝）。
4. `pagePolicy` 返回 CSP：`sandbox allow-scripts`、`default-src 'none'`、`script-src <自己文件夹> <内联哈希>`、`style-src <自己文件夹> 'unsafe-inline'`、`img-src <自己文件夹> data:`、`connect-src 'none'`、`frame-src/worker-src/object-src/form-action/base-uri 'none'`、`frame-ancestors 'self'`。

`page_test.go` 把越界场景测全了：`../package.json`、符号链接到文件夹外、别的插件 token、全零 token、`package.json` 冒充 HTML、不存在的文件——全都不给。CSP 断言里专门检查「没有 `allow-same-origin`、没有 `'unsafe-eval'`」。

## 16. UI 插件（四）：postMessage 白名单与 apiFramed

@file internal/gui/assets/pluginpages.js 1-31
@file internal/gui/assets/pluginpages.js 89-114
@file internal/gui/assets/pluginpages.js 151-224
@file internal/gui/pagebridge.js 1-45
@file internal/gui/pluginpage.go 468-485

窗口侧 `pluginpages.js`：

- 造 iframe：`sandbox="allow-scripts"`、`referrerpolicy="no-referrer"`、`allow=""`、`src=framed(url)`（`magpie web` 下补 `_o=<window origin>`）。
- `HELLO_MS = 10s`：页面必须在 10 秒内发 `hello`，否则当它坏了。
- `IDLE_MS = 10min`：读者离开 10 分钟后释放 frame（连同它的脚本、定时器、连接），除非 `keepAlive`。
- 消息入口先校验 `ev.source === frame.contentWindow`（panel 同理），再校验 `m.magpie === 1` 和 `typeof m.method === "string"`。
- `answer()` 的 switch 是白名单：`hello`、`theme`、`options.get`、`options.set`、`read`（先查 `e.reads` 是否包含，再交给 `/api/plugin-pages/read`）、`plugin.open`、`asset`、`text.copy`、`image.copy`、`image.save`。

页面侧 `pagebridge.js` 是页面唯一能用的 API：`magpie.ready`、`magpie.theme`、`onTheme`、`options.get/set`、`read`、`copy`、`image.copy/save`、`openPlugin`、`context`、`service`、`onAction`、`visible`、`onVisibility`。它还用 `:where()` 注入一套零权重的样式，让没写样式的页面看起来像窗口的一部分。

`apiFramed` 是 `/api` 的门：`Origin: null`（沙箱 frame 的 fetch）、`Sec-Fetch-Dest` 是 frame/iframe/embed/object、跨站子资源，一律拒。桌面窗口的 `/api` 没有 key，这道检查就是它的全部防护。

## 17. 一个页面 manifest 的四种入口

@file internal/gui/pluginpage.go 491-521
@file internal/gui/assets/pluginpages.js 355-377
@file internal/gui/assets/pluginpages.js 425-474
@file internal/gui/pageservice.go 17-40
@file internal/gui/testdata/page-plugin/package.json 1-9

| 入口 | manifest | 运行时 |
| --- | --- | --- |
| 独立页面 | `magpie.page {title, file, icon}` | 侧栏 Plugins 组里的一个页签，或顶替一个内置页 |
| 面板 | `magpie.panels [{slot, file, title}]`，最多 8 个 | 塞进 magpie 自己的页面（agents/usage/settings/provider），高度由 `size` 上报，上限 2400px |
| 菜单项 | `magpie.actions [{id, menu, title}]`，最多 8 个，id 匹配 `^[a-z0-9][a-z0-9-]{0,39}$` | provider/agent 行菜单里加一项，点了打开页面并告诉它 `{id, provider\|agent}` |
| 本地服务 | `magpie.page.service {port, option}` | 页面背后跑在 `127.0.0.1` 的 HTTP 服务；`magpie web` 下经服务器转发（`_magpie/service/`） |

`internal/gui/testdata/page-plugin` 是最小示例：`magpie-usage-glance`，只声明 `usage:summary` 一个读权限，`page/index.html` + `page/icon.svg`。测试用它验证「只读声明过的、只服务自己文件夹」。

## 18. 验证地图

@file docs/subsystems/plugin-runtime.md 525-579
@file internal/gui/pluginpage_test.go 99-154
@file internal/gui/builtins_test.go 243-295

| 层 | 命令/测试 | 覆盖什么 |
| --- | --- | --- |
| Bun 这条线 | `go test ./internal/plugin/ -run 'Bun\|Host'` | 下载、校验、状态机、降级、musl、Windows 加载失败 |
| 内置插件页面 | `TestBuiltinClientsLoaded`、`TestWindowPanels`、`TestWindowActions` | 加载顺序、manifest 解析 |
| 内置插件 UI | `plugin-page.test.cjs` 等（Chromium/WebKit × 四语言 × 1100/420） | 真实浏览器里的页面 |
| 社区插件页面 | `TestPluginPageServedShutIn`、`TestPluginPageReadsWhatItDeclared`、`TestPluginPageNoAPI`、`TestPluginPageStartsItsHost`、`TestPluginPageService*` | CSP、越界、读权限、`apiFramed`、本地服务 |
| 版本同步 | `testenv.MinBun`（`internal/testenv/bun.go:14`）、`TestMinBunIsBunVersion`（`bunupdate_test.go:127`）、`.github/workflows/test.yml:124` | 与 `BunVersion` 一致，不一致直接失败 |

## 19. 读这份代码最容易搞错的四件事

@file internal/plugin/bun.go 33-53
@file internal/plugin/host.js 1719-1721
@file internal/plugin/page.go 29-31
@file internal/pluginrt/pluginrt.go 216-252

1. **`BunVersion` 是下限不是上限**。名字像「固定版本」，实际是「最老可用版本」；`CheckBun` 会收更新的。
2. **「Bun 直接跑 TS」是文档明说的能力，不是 magpie 的转译**。`INDEX_FILES` 把 `index.ts`/`index.tsx` 排在前面，是因为运行时自己会处理，不是 magpie 编译。
3. **页面沙箱不覆盖插件本身**。同一个包的请求钩子跑在沙箱外，能读本地文件；`magpie.permissions` 只约束页面能读 magpie 的什么。
4. **内置插件和社区插件是两套生命周期**。内置插件走 `Reconcile`（先关后开、服务依赖、失败不影响其他）；社区页面走 manifest 解析 + token + iframe，两者唯一的共同点是都出现在侧栏。
