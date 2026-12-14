---
vsr: 1
kind: reading
id: magpie-go-packages-analysis
title: magpie 的 Go 依赖：逐个包的落点与本质（源码解析）
created: 2026-12-14
---

# magpie 的 Go 依赖：逐个包的落点与本质（源码解析）

> 对象：yetone/magpie，HEAD 6a9b0c26。这份是 `plans/02-go-packages.md` 的配套解析。
> 数据来源：`go.mod` 的 require 段 + 全仓非测试 Go 文件的 import 统计。
> 一句话结论：**magpie 的直接依赖只有 29 个，可以逐个说清；90 多个 indirect 是它们拖进来的，不需要单独读。**

## 1. 依赖形状

@file go.mod 5-35
@file go.mod 37-45
@file go.mod 130-136

`go.mod:5-35` 是 29 个直接依赖，`go.mod:37-128` 是 90 个 indirect，`go.mod:130-136` 是 4 个 replace。直接依赖按用途分五组：

| 组 | 包 | 数量 |
| --- | --- | --- |
| JS 引擎 | `MoeForge/moejs` | 1 |
| 终端 UI | `charmbracelet/{bubbletea,bubbles,lipgloss}` | 3 |
| 桌面与平台 | `wailsapp/wails/v3`、`go-ole/go-ole`、`godbus/dbus/v5`、`tc-hib/winres`、`golang.org/x/sys` | 5 |
| 解析与序列化 | `tidwall/{gjson,jsonc}`、`pelletier/go-toml/v2`、`gopkg.in/yaml.v3`、`santhosh-tekuri/jsonschema/v6` | 5 |
| 单一功能 | moejs 之外：`klauspost/compress`、`coder/websocket`、`modernc.org/{sqlite,libc}`、`google/uuid`、`fsnotify`、`regexp2`、`uax29`、`h265`、`sigstore-go`、`x/{crypto,image,net,term,text}` | 15 |

引用次数（非测试文件，import 行数）最集中的几个：`tidwall/gjson` 154、`x/sys` 109、`wails` 74、`yaml.v3` 24、`klauspost/compress` 14、`go-toml/v2` 13。

## 2. moejs：引擎提供的对象

@file go.mod 6-6
@file internal/jsmod/jsmod.go 1-56
@file internal/middleware/middleware.go 263-291
@file internal/agentplug/agentplug.go 456-475
@file internal/coderun/script.go 111-140

| 对象 | 本质 |
| --- | --- |
| `moejs.Compile(name, src)` → `*Module` | 把 ES 模块编译成可执行的模块对象（不含运行时状态） |
| `moejs.Link(entry, resolver)` | 把 import 静态链起来；resolver 由宿主给 |
| `moejs.NewRuntime(Options)` → `*Runtime` | 一个独立的 JS 全局环境；**同一时间只能一个 goroutine 用** |
| `Runtime.Load(*Module)` | 在运行时里求值模块顶层 |
| `Module.Hook(name)` + `Runtime.Has/Call` | 按导出名取函数并调用 |
| `Runtime.SetGlobal(name, v)` | 装宿主能力（magpie 只装 console 等少数几个） |
| `Runtime.Interrupt(v)` / `ClearInterrupt()` | 唯一可以跨 goroutine 调的两个方法，超时靠它 |
| `moejs.Options` | 内建对象是否可变、时区、locale、动态代码长度、内存上限 |

magpie 的用法分两档：**插件模块**走 `jsmod.Compile`（带 Link、只允许相对路径），**一段脚本**走 `moejs.CompileScript`（run_code 与浏览器脚本）。

## 3. Wails：桌面外壳提供什么

@file internal/gui/app.go 1-30
@file internal/cli/gui_on.go 1-19
@file internal/gui/api.go 1-5

`application.App` 是进程级对象（事件、托盘、服务），`application.WebviewWindow` 是窗口，`events` 是窗口/应用事件常量。magpie 的 `internal/gui` 包注释把架构说得很直白：**UI 与 Go 之间是一条很小的 JSON API，由同一个 handler 同时提供静态资源与接口，所以没有绑定生成器、没有打包器。**

`gui_on.go` 里 `openApp` 是一个 var——测试可以替换它；`gui.Started = ownSignals` 表示「Wails 接管信号之后，退出走 OnShutdown」。这类小设计在 `internal/cli` 里很常见：凡是会启动进程/窗口的地方都做成可替换的 var。

## 4. gjson + jsonc：改别人的配置文件

@file internal/agent/agy.go 1-20
@file internal/agent/agy.go 225-240
@file internal/agent/liveagent.go 314-326
@file internal/agent/synced.go 105-125

`gjson` 是只读 JSON 查询：`gjson.GetBytes(raw, "a.b.c")` 返回 `Result`，字段缺失得到零值而不是错误。`jsonc` 把带注释/尾逗号的 JSONC 转成标准 JSON。

两者连用的典型形态（`internal/agent/agy.go`）：

```go
gjson.GetBytes(jsonc.ToJSONInPlace(raw), agyModels).ForEach(func(k, v gjson.Result) bool { … })
```

为什么不用 struct 反序列化：这些是**用户自己的**配置文件（Antigravity、Droid、LiveAgent 等 agent 的 settings.json），字段可能多、可能少、可能带注释；struct 一旦对不上就整份失败，而 gjson 只读它关心的那几个键。

`go-toml/v2` 的 `unstable.Parser` 是同一思路的 TOML 版：保留注释、按位置改 key（`internal/edit/toml.go`），因为 Codex 的 config.toml 是用户手写的，不能整体重排。

## 5. yaml.v3：为什么被 replace

@file third_party/yaml.v3/MAGPIE.md 1-20
@file internal/pluginrt/config.go 1-24

yaml.v3 提供 `Marshal`/`Unmarshal`，magpie 用它写 `plugins.yml`。replace 的原因写在 `MAGPIE.md` 里，两条：

1. emitter 的事件队列只在文档结束时释放，写 dsh 的模型路由时峰值约 24 MB；改成「写完就重置」。
2. 两个包级正则在 `init` 编译，改成 `sync.Once` 懒编译——magpie 的 `TestNoEagerPackageRegexps` 要求全树没有 eager 的包级正则。

这条测试本身值得注意：`lazyre_test.go` 里的 `TestNoEagerPackageRegexps` 用 AST 扫全仓，**把「启动延迟」变成了机器可检查的规则**。

## 6. 另外三个 replace：同一个主题

@file third_party/jsonschema/MAGPIE.md 1-15
@file third_party/clipboard/MAGPIE.md 1-15
@file third_party/govalidator/MAGPIE.md 1-19

| 副本 | 改了什么 | 省下 |
| --- | --- | --- |
| jsonschema v6.0.3 | metaschema 从 init 改到首次 Compile（`sync.Once`） | ~1.7 MB、~21,000 次分配/次启动 |
| clipboard v0.1.4 | unix 的 `init`（最多 8 次 `exec.LookPath`）改成首次读写时；Windows 的 DLL 改 lazy | ~130–160 ms/次（WSL2 下） |
| govalidator | 47 个包级正则 + 两个 map 改懒编译 | ~952 KB、~6,200 次分配/次 |

三个都不是功能修改，全是启动延迟。**magpie 的启动路径被当成一条硬指标在维护。**

## 7. 压缩：三个子包三种场景

@file internal/provider/codex_zstd.go 1-20
@file internal/usage/request_snapshot.go 1-15
@file internal/gui/web.go 1-30

- `zstd`：会话、请求快照、远程字典、脱敏记录——**落盘或跨机传输**用它，压缩比高。
- `gzhttp`：窗口静态资源的 HTTP 响应压缩，直接包一个 `http.Handler`，处理 `Content-Encoding`、ETag 后缀。
- `s2`：请求快照里更快的变体。

一个模块三个子包，分别对应「存储」「HTTP」「速度」三种取舍。

## 8. 平台 API：x/sys 的规模

@file internal/agent/applink_windows.go 1-20
@file internal/cli/backup_cmd.go 1-25
@file internal/netproxy/ssh.go 1-39
@file internal/provider/rename.go 378-396

`golang.org/x/sys` 是引用最多的平台依赖：72 个非测试文件 import `windows` 包，另有若干 `unix`。典型用法是 `windows.NewLazySystemDLL("kernel32.dll").NewProc(...)` 与 `windows.MessageBox`。

`x/term` 只做一件事：判断是不是终端（`term.IsTerminal`）、读密码（`term.ReadPassword`）。
`x/crypto` 两处：`ssh`（SOCKS5 over SSH 代理）与 `scrypt`（passkey）。
`x/net` 四种：`publicsuffix`（判断站点，`SiteOf`）、`dnsmessage`（Android 的 DNS）、`html`/`charset`（抓网页）、`http2`。
`x/text` 两种：`unicode/norm`（Claude 目录名归一化）、`width`（终端字符宽度）。
`x/image` 四种：`draw`（缩放）、`font`/`opentype`/`basicfont`（给截图或 artifact 加字）、`webp`、`vector`。

## 9. 四个小依赖的能力缺口

@file internal/provider/groupmatch.go 1-30
@file internal/provider/groupmatch.go 60-79
@file internal/pii/guard/tokenizer.go 1-19
@file internal/gateway/heic.go 1-35
@file internal/filememo/watch_fsnotify.go 1-20
@file internal/agent/obsidian.go 85-96

| 包 | 标准库为什么不够 | magpie 拿它做什么 |
| --- | --- | --- |
| `dlclark/regexp2` | Go 的 `regexp` 是 RE2，不支持 lookahead/backreference | 读用户写的 `re:` 路由规则（`(?-i)` 也要支持） |
| `clipperhouse/uax29` | `strings` 按码点切，不按字素簇 | PII 脱敏的分词（emoji、组合字符算一个） |
| `gen2brain/h265` | 标准库没有 HEIC 解码 | 用户粘贴的 HEIC 图片转成可发送的格式（纯 Go，因为 magpie 不带 cgo） |
| `fsnotify/fsnotify` | 标准库没有跨平台文件事件 | filememo 的底层（darwin 用 FSEvents，其他平台用它） |
| `google/uuid` | 标准库没有 UUID | Obsidian 的确定性模型空间（`NewSHA1`）、会话 id |

**每一个小依赖都对应一条明确的能力缺口**——这是判断「这个依赖该不该在」的最快标准。

## 10. 供应链与 Windows 资源

@file internal/update/attest.go 1-30
@file internal/update/attest.go 30-60
@file internal/clientapp/winexe.go 1-20

`sigstore-go` 校验 GitHub Actions 的构建来源证明：证书要链到 Fulcio、issuer 是 `token.actions.githubusercontent.com`、subject 是发布仓库的 `release.yml`、statement 的 subject 是文件的 digest。它与 ed25519 签名是两层：ed25519 离线可验、必过；attestation 在线，**失败分三种**——验证不过就拒绝安装，GitHub 404 也拒绝（说明没人构建过这些字节），网络不可达则放行但记日志。

`tc-hib/winres` 读写 Windows PE 资源，用来改自己 exe 的版本信息与图标（`exeApp`）。

## 11. SQLite：一个 blank import 的包装包

@file internal/sqlitedb/sqlitedb.go 1-41

`modernc.org/sqlite` 是纯 Go 的 SQLite，整个仓库只有 `internal/sqlitedb` import 它，而且是 `import _`。原因是 modernc 的 libc 会在第一次 getenv 时复制一份环境变量，遇到没有 `=` 的条目会打印 `TODOTODO` 并 `os.Exit(1)`。这个包的 `init` 在一切之前把环境洗干净，并把这件事写成包注释（#2327：某 DLP 工具注入的 dylib 在环境里留了半截路径）。

**blank import 的包装包 = 把某个库的启动期副作用收在一个文件里。**

## 12. WebSocket：context 优先

@file internal/gateway/artifacts_room.go 1-20
@file internal/gateway/artifacts_room.go 365-382

`coder/websocket` 的 API 是 `websocket.Accept(w, r, opts)` → `ws.Read(ctx)` / `ws.Write(ctx, typ, b)`。每次读写都要 ctx，所以超时与取消可以直接接上 Go 的体系，不需要自己维护一套 deadline。

## 13. 复核方法

@file go.mod 5-35

```bash
# 每个第三方包被多少非测试文件引用
grep -rhoE '"github\.com/[^"]+"|"gopkg\.in/[^"]+"|"modernc\.org/[^"]+"|"golang\.org/x/[^"]+"' \
  --include=*.go internal plugins main.go | grep -v 'yetone/magpie' | sort | uniq -c | sort -rn

# 某个包的具体落点
grep -rln '"github.com/tidwall/gjson"' --include=*.go internal | grep -v _test
```

写「项目用了哪些库」这类文档，末尾留一条可复跑的命令，才算证据而不是复述。
