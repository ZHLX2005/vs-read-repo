---
vsr: 1
kind: reading
id: magpie-moejs-analysis
title: magpie 怎么用 github.com/MoeForge/moejs（源码解析）
created: 2026-12-13
---

# magpie 怎么用 github.com/MoeForge/moejs（源码解析）

> 对象：yetone/magpie（Go + JavaScript），HEAD 6a9b0c26。路径相对仓库根目录。
> 这份是 `plans/moejs.md` 的配套解析，回答一个问题：**magpie 把 `github.com/MoeForge/moejs`
> 这个纯 Go 的 JavaScript 引擎用在了哪里、怎么用、为什么要这么用。**
> 行号锚定 HEAD；符号名比行号可靠。九篇文档现在都锚定同一个 HEAD，行号可以互换使用。

## 1. 一句话概括与四个调用面

@file go.mod 1-6
@file internal/jsmod/jsmod.go 1-5
@file internal/middleware/middleware.go 1-14
@file internal/agentplug/agentplug.go 1-19
@file internal/coderun/script.go 1-14

magpie 是 Go 写的桌面应用 + 网关，它需要跑**别人用 JavaScript 写的插件**（OpenCode 的 npm 插件、社区中间件、agent 接线模块）。这些代码分两处执行：**进程内**（moejs）与**子进程**（Bun）。moejs 负责进程内的那一半：

| 调用面 | 包 | 进程 | 模块怎么来 | 运行时怎么来 |
| --- | --- | --- | --- | --- |
| 网关中间件（`onRequest`/`onAccount`/`onProvider`/`onEvent`/`onResponse`、`strategies`、`onUsage`） | `internal/middleware` | magpie 自己 | `jsmod.Compile` → 一个 `*moejs.Module` | 每个中间件一个 `sync.Pool`，每请求借一个 |
| agent 插件（`agent` 导出、`connect`、`own`） | `internal/agentplug` | magpie 自己 | `jsmod.Compile` | 每个 agent 一个，长期持有 |
| `run_code` 脚本（MCP 路由器的 code mode） | `internal/coderun` + `internal/gateway` | `magpie run-code-helper` 子进程 | 脚本是字符串，`CompileScript` | 每个脚本一个，用完即弃 |
| 浏览器 `run` 脚本 | `internal/gateway/browser_run.go` | 同上 | 同上（前面拼一段 prelude） | 同上 |

`internal/jsmod` 是前两处唯一的编译入口；后两处不碰 `jsmod`，因为它们跑的不是「插件模块」，而是「一段脚本」。

## 2. 依赖的形状：直接依赖、间接依赖、以及编进二进制的数据

@file go.mod 1-6
@file go.mod 37-39
@file main.go 18-23
@file main_test.go 9-35

- `go.mod:6` 是直接依赖 `github.com/MoeForge/moejs v0.1.0`；`go.mod:39` 是它自己的 Base64 依赖 `moego`，以 `// indirect` 出现——magpie 的代码从不直接 import moego。
- moejs 把 Intl 的 CLDR、Unicode Character Database、ICU 与 V8 的测试材料编进**每一个**引用它的二进制，并要求程序携带它 `THIRD_PARTY_NOTICES` 的第 1–4 节。magpie 用 `go:embed THIRD_PARTY_NOTICES` 把这份文本塞进二进制（`main.go:18-23`），再用 `TestNoticesFollowMoejs` 从 `go.mod` 里读出 moejs 版本，检查文本里有没有 `THIRD_PARTY_NOTICES at <版本>,` 和四节的标题——版本对不上就红。
- 这意味着「升级 moejs」在 magpie 里不是一个 `go get` 的事，而是「`go get` + 换一份 notices 文本」。测试把这两步钉在一起。

## 3. 为什么是 moejs 而不是 Bun：仓库里唯一的理由

@file docs/subsystems/gateway-middleware.md 3
@file docs/reference.md 1769-1775
@file site/public/docs/plugins.html 899-905

三处文字几乎逐字相同，且都只给一个理由：中间件坐在**每个请求和每个流式事件**上，一次回复要流几千个事件；一个事件的钩子约**一微秒**，而「a round trip to Bun would cost tens」（几十微秒）。往返一次就把预算花光了，所以中间件必须在**网关自己的进程里**跑。

同一段文字还列出了 moejs 这边的**代价**，这也是「沙箱」的实际边界：

- 没有定时器（裸运行时没有 `setTimeout`）；
- 没有 `fetch`；
- 没有 Node API；
- `import` 只能是插件旁边的文件（没有 `node_modules`）。

仓库里**没有**任何一句比较 moejs 与 Sobek、goja、quickjs、v8go 的快慢，也没有说「为什么是 moejs 而不是别的纯 Go 引擎」。写文档时只能引用「在进程内 + 够快」这两条；引擎 README 的 benchmark 是 moejs 自己的说法，不是 magpie 的选型理由。

## 4. 编译：jsmod.Compile + moejs.Link

@file internal/jsmod/jsmod.go 16-56

`Compile(root, file, what)` 做三件事：

1. `os.ReadFile(file)` + `moejs.Compile(file, string(src))` 编译入口模块；
2. `moejs.Link(entry, resolver)` 把 `import` 链接起来。resolver 只接受 `./` 与 `../` 开头的 specifier，别的直接报错：`"x" imports only files beside it; bundle packages into it`；
3. 解析出的路径 `filepath.Clean` 之后必须落在 `root` 之内，否则 `"…" is outside the plugin`。

`what` 只是错误文案里的名词（`"a middleware"` / `"an agent plugin"`）。`root` 在调用方算：中间件是 `filepath.Dir(file)`，若插件是目录则用 `plugin.Target(spec)`（`internal/middleware/middleware.go:200-204`）；agent 插件同理（`internal/agentplug/agentplug.go:456-460`）。

**为什么必须打包**：`internal/jsmod` 的注释写得很直白——「there is no node_modules here, so a package is bundled into the module」。这不是遗漏，是设计：依赖解析从运行时挪到了发布时，代价由插件作者承担，换来的是「运行时不需要文件系统、不需要网络、不需要包管理器」。

两个调用方都套了一层 `plugin.OnPath(...)`：用户自己的插件如果此刻读不出来（网络盘掉了、macOS 没给权限），就用**上一次成功编译的模块**，而不是让整个中间件列表消失。`OnPath` 的定义在 `internal/plugin/pathread.go:203-208`，语义是「最多等 `pathWait`，同一时刻只跑一个读，读不回来就返回上一次的答案」。

## 5. 中间件：Module / Runtime / Run 三层

@file internal/middleware/middleware.go 67-97
@file internal/middleware/middleware.go 245-304
@file internal/middleware/run.go 55-79

```
mw      = 一个编译好的中间件：mod *moejs.Module + 5 个 moejs.Hook + sync.Pool + 计数器
inst    = 一个运行时：rt *moejs.Runtime + timer + done chan + armed/fired
Run     = 一个请求：每个中间件一个 inst、一个 ctx、一个 out 标记
set     = 此刻生效的一批 mw（plugins.json 的顺序）
```

`newInst()` 的顺序值得记：

1. `moejs.NewRuntime(moejs.Options{})` —— **默认选项**。按引擎的语义，这意味着内建对象是「全进程构建一次、深度冻结、所有 runtime 共享」，没有 `Importer`（所以 `import()` 会 reject），`eval` 受默认长度上限约束。
2. `SetGlobal("console", …)` —— 五个方法都转成 `moejs.NativeFunc`，写进 magpie 的日志。
3. `arm(loadLimit)` → `rt.Load(m.mod)` → `disarm()` —— **加载本身也有 15 秒上限**。

`put()` 在归还前做两件事：`in.run = nil`、`rt.ReleaseCallData()`。前者断开「这个运行时正在服务哪个请求」，后者把调用数据放掉（见第 11 节）。

## 6. 热加载：stamp + 每秒最多比对一次

@file internal/middleware/middleware.go 99-116
@file internal/middleware/middleware.go 118-142
@file internal/middleware/middleware.go 169-195

`stamp()` = `plugin.ListStamp()`（`plugins.json` 的指纹）+ 每个中间件文件的 `path:ModTime:Size`。`current()` 的节流用的是 `nextCheck` 的 CAS：`now < n` 或 CAS 失败就直接返回旧的 `set`，所以并发请求里只有一个会真的去 `stamp()`。指纹变了才 `load()`。

`load()` 里失败的中间件**不进 list，只进 errs**（`map[spec]string`），并 `log.Printf` 一行。`States()` 把这些错误作为 `State.Error` 交给 Plugins 页面。所以「一个插件写错了」的影响半径是「它自己不可用」，不是「整批中间件不可用」。

## 7. 钩子查找与「空模块不算中间件」

@file internal/middleware/middleware.go 358-371
@file internal/middleware/points.go 140-159
@file internal/middleware/middleware.go 219-243

`hook(name)` 接受两种导出形状：`export function onRequest` 与 `export default { onRequest }`。两次 `mod.Hook` 之后都要 `rt.Has(h)` 确认真的是函数（`Hook` 只保证「这个名字存在」，不保证可调用）。

`member(n)` 是三层版本，给 `strategies` 用：`strategies.<name>`、`strategies.<name>.order`，每个再分「具名导出」与「默认导出」两种。

`compile` 的最后一道闸：五个钩子 + `strategies` + `onUsage` 一个都没有 → `errors.New("exports none of onRequest, onAccount, onProvider, onEvent, onResponse, strategies and onUsage")`。

`events` 导出（字符串数组）用来限定 `onEvent` 关心哪些事件名；不写就是全部。

## 8. 一次调用：ParseJSON → Call → AppendJSON

@file internal/middleware/run.go 236-277
@file internal/middleware/middleware.go 336-356

```go
v, _ := in.rt.ParseJSON(data)      // 请求体 → JS 值
res, err := in.call(h, limit, v, ctx)
b, _ := in.rt.AppendJSON(nil, res) // JS 值 → 字节
```

返回值三态：

| 返回 | 含义 | 代码 |
| --- | --- | --- |
| `undefined` | 不改，输入原样继续 | `res.IsUndefined()` → `nil, nil` |
| `null` | 丢掉（仅 onEvent/onResponse 合法） | `res.IsNull()` → `errDropped` |
| 对象 | 新内容 | `AppendJSON` |
| 其它 | 错误 | `returned neither an object, null nor undefined` |

`call()` 里 `moejs.PromiseResult(v)` 把 async 钩子的 promise 当场结算：裸运行时没有定时器，没有东西可等，所以 `Call` 返回时 promise 必然已结算；`PromiseFulfilled` 取结果，`PromiseRejected` 报 `rejected: …`，其余报 `returned a promise that never settled`。

## 9. 超时：四个上限与 Interrupt/disarm 时序

@file internal/middleware/middleware.go 58-65
@file internal/middleware/middleware.go 306-335
@file internal/middleware/late_interrupt_test.go 12-24

| 常量 | 值 | 用在哪 |
| --- | --- | --- |
| `requestLimit` | 15s | onRequest / onProvider / onAccount |
| `responseLimit` | 5s | onResponse（整条回复） |
| `eventLimit` | 1s | onEvent（单个流事件） |
| `loadLimit` | 15s | `rt.Load`，以及策略运行时首次借用 |

注释解释了为什么给这么宽：它们是墙钟，机器忙时钩子还要排队等 CPU；被截断的钩子会让上游的 prompt cache 整个失效，一次 miss 按整段输入计费。实测数据也写在注释里（Windows 32 线程、64 个忙进程：6MB body 的 history-trim 中位 118ms、最慢 1.4s）。

时序是这套代码里最容易读错的地方：

1. `arm(d)`：`armed=true, fired=false`，新建 `done`，`timer.Reset(d)`。
2. 到点，timer 的回调拿 `in.mu`，若 `armed` 则 `fired=true` 并 `rt.Interrupt(errTimeout)`，然后**关掉 `done`**。
3. `disarm()`：`timer.Stop()` 返回 false（回调已经开始了）时，`<-in.done` **等回调说完**；然后若 `fired` 就 `rt.ClearInterrupt()`。

为什么必须等：`Stop()` 不等待已经跑起来的回调，而引擎会把「没有代码在跑时落下的中断」留给**下一次调用**——那颗迟到的中断会打断一个还有自己时间的调用（#3742）。`TestLateInterruptSparesTheNextCall` 用 `synctest` 把这个瞬间钉住：回调卡在 `close(begun)` 之后、`f()` 之前，此时下一个调用 arm 并执行，必须成功。

## 10. 超时之后：坐出本请求

@file internal/middleware/run.go 108-142
@file internal/middleware/run.go 169-191
@file internal/middleware/busy_test.go 56-100

`apply` 收到 `errTimeout` 就把 `r.out[i] = true`；之后 `Request`/`Tried`/`Account`/`event`/`finish` 都会跳过 `r.out[i]` 为真的中间件。`acquire` 里「加载超时」做同样处理，注释给了理由：否则「每个后续钩子和事件都会重新加载一次、再等满 `loadLimit`」。

一次回复几千个事件 × 15 秒 = 一个坏插件能把请求拖成几小时，这就是这条规则存在的算术理由。

## 11. 内存：ReleaseCallData 放在哪

@file internal/middleware/run.go 94-106
@file internal/middleware/middleware.go 300-304
@file internal/middleware/middleware_test.go 496-529

运行时是「本请求的」，直到回复流完才还池；长回复可能几分钟，期间它一直攥着请求体（注释：#3383，7MB body 占约 10MB）。所以：

- `letGo()` 在 `Request`/`Tried`/`Account` 返回时调 `rt.ReleaseCallData()`——放掉输入与派生值，**保留 `ctx` 与 `ctx.state`**，因为后面的 `onEvent` 还要读；
- `put()` 归还前再放一次；
- 注释明确说「不在每个 onEvent 之后放」：事件很小，钩子一次回复要跑上千次，每次都放不划算。

`TestStreamingRequestHoldsNoBody` 用堆测量钉住这条：流式请求结束后，运行时里不该还留着 body 的量级。

## 12. `ctx` 与 `reject`：一段 JSON + 几个 Go 函数

@file internal/middleware/run.go 108-162
@file internal/middleware/account.go 23-93

`acquire` 拼 `ctx` 的方式很直接：

```go
b := info 去掉最后的 "}" + `,"options":` + m.options + `,"state":{}}`
ctx, _ := in.rt.ParseJSON(b)
realm := in.rt.Realm()
realm.SetV(ctx, realm.KeyFromGoString("reject"), in.rt.Function("reject", 2, r.reject))
```

`r.reject` 读两个参数：状态码（只接受 400–599，否则用默认 403）与消息；只记第一次（`if r.rejected == nil`）。`Request` 每次钩子返回后检查 `r.rejected != nil`，有就提前返回。

`onAccount` 的 `ctx.account` 只有 `{ref, provider, name, kind, model}`——**没有邮箱、登录名、id**；`ref` 是 `accountRef(m.name, a)` 算出来的。`onProvider` 挂 `ctx.provider`（`gwmw.To`），`onResponse` 挂 `ctx.status`。都是同一个 `ctx` 对象上换字段。

## 13. 流式：Wrap 的三种模式与「没改就原样透传」

@file internal/middleware/run.go 279-296
@file internal/middleware/run.go 298-341
@file internal/middleware/run.go 427-457

`Wrap` 先看有没有中间件声明 `onEvent`/`onResponse`；都没有就直接返回原 writer。`decide(first)` 按 `Content-Encoding`、`Content-Type`、首字节判模式：

| 模式 | 条件 | 行为 |
| --- | --- | --- |
| `asIs` | 有 Content-Encoding（非 identity）、非 JSON 非 SSE、或没有对应钩子 | 原样写 |
| `stream` | `text/event-stream`，或空 CT 且首字节是 `event:`/`data:` | 按空行切事件，逐个 `onEvent` |
| `whole` | CT 含 `json` | 先缓冲，`finish` 时整体 `onResponse` |

`Write` 的循环里先处理注释行（`": keepalive"` 与空行）：**立刻转发**，不等下一个事件（#2402：代理在模型静默推理时以为连接死了）。然后 `eventEnd` 找 `\n\n` 或 `\r\n\r\n`，`splitEvent` 找唯一一行 `data:` 且以 `{` 开头（`data: [DONE]` 不算 JSON，直接透传）。全都没改就写原始字节——这是性能预算真正兑现的地方。

## 14. 策略与 onUsage：一个模块一个「点」运行时

@file internal/middleware/points.go 1-20
@file internal/middleware/points.go 79-106
@file internal/middleware/points.go 161-186
@file internal/middleware/points.go 226-291

`strategies` 与 `onUsage` 不借用请求的运行时，而是共享**模块自己的一个**运行时（`points.in`），用 `sem chan struct{}(1)` 保证同一时刻只有一个调用。原因写在包注释里：策略要能读到 onUsage 刚记下的东西（比如它看到的延迟）。

`take(wait)` 有界等待：`wait<=0` 就阻塞拿；否则先试一次非阻塞，失败再 `time.NewTimer(wait)` 等。`give()` 先 `ReleaseCallData()` 再放信号量——注意顺序：先放数据，再让别人进来。

`order()` 的输入输出都是 JSON：`seatJSON` 数组进，`[]*float64` 出，并且**校验是座位的一个排列**（每个元素是整数、在范围内、不重复），否则 `returned %s, not an order of its %d seats`。`strategyLimit` 5 秒，超时/抛错/不是排列 → 按原顺序（fail open），计一次失败。

## 15. agent 插件：有状态，所以不池化

@file internal/agentplug/agentplug.go 320-340
@file internal/agentplug/agentplug.go 454-510
@file internal/agentplug/agentplug.go 799-836
@file internal/agentplug/agentplug.go 873-898

`Agent` 结构体里一个 `rt`、一把 `mu`、两个 hook（`connect`、`own`）。`Compile` 的流程：`jsmod.Compile` → `NewRuntime` → `SetGlobal("console", …)` → `limit(loadLimit, Load)` → `Export("agent")` → `Unmarshal` 成 `Desc` → `check()` → 找 `connect`/`own`。

`call` 与中间件不同：入参是 `FromGo(in)`（Go map），不是 JSON 字节；出参仍是 `AppendJSON`。`limit()` 是第 9 节时序的简化版：`afterFunc` 里 `Interrupt`，`fn()` 返回后若 `Stop()` 失败就 `<-interrupted` 再 `ClearInterrupt()`。注释记了 #3727：不清的话，下一次 `connect` 会被上一次的中断打到，直到模块被重新加载。

## 16. run_code：另一个进程里的 moejs

@file internal/gateway/hub_code.go 18-28
@file internal/gateway/hub_code.go 233-247
@file internal/coderun/script.go 30-52
@file internal/coderun/helper.go 17-40
@file internal/coderun/helper.go 80-153

`run_code` 的脚本不是插件模块，而是「一个 async 函数的函数体」。整条链：

1. `hubCodeRun` 收集工具名与技能，调 `coderun.Run(ctx, exe, Script{…}, Limits{…}, call)`；
2. `coderun.Run` 把 `Script + Limits` 作为一行 JSON 写到 helper 的 stdin，然后读 stdout 上的 `said` 消息（工具调用 / 结果 / 停止原因）；
3. helper 是 `magpie run-code-helper`——`cli.Main` 第一件事就分流（`internal/cli/main.go:274-278`）；
4. helper 里 `script()` 建运行时、装全局、跑脚本；工具调用通过 stdin/stdout 回到网关执行，结果再写回去。

为什么另起进程，注释说得很清楚：moejs 能在内建函数里按时中断、按内存上限停止，但**一个漏检查的内建函数会一直跑到结束**——在 magpie 自己的进程里，那就是把 magpie 的内存或一个核带走。所以脚本进程可以被整体杀掉：网关在 `Wait + grace` 后 `Kill`；helper 自己的堆监视器超限时 `os.Exit(overHeap=3)`，网关读到 exit 3 就说「it used more than N MB of memory」（#8781 的边角：堆监视器和解释器同时到限，Done 可能只写了一半）。

浏览器 `run` 是同一套，只是前面拼一段 `browserRunPrelude`，把 `browser.<action>(args)` 变成一次工具调用。

## 17. 脚本运行时的选项与装上去的全局

@file internal/coderun/script.go 107-114
@file internal/coderun/script.go 116-142
@file internal/coderun/script.go 152-207
@file internal/coderun/script.go 290-330
@file internal/coderun/script.go 412-450

```go
vm := moejs.NewRuntime(moejs.Options{
    MutableIntrinsics: true,   // 脚本可以改自己的内建对象（只影响它自己）
    MaxDynamicSource:  -1,     // eval / Function 不限长（技能 code.js 要动态编译）
    MemoryLimit:       int64(min(lim.Heap, 1<<62)),
})
```

装上去的全局只有四类：

| 全局 | 实现 | 说明 |
| --- | --- | --- |
| `console` | 五个方法都是 `moejs.NativeFunc` | 写进 `logs`，超出 `lim.Max` 的部分丢弃但仍计数 |
| `tools` | `Proxy` 包 `__magpieTools` | 取不到的名字当成「问路由器」——服务器列表可能在列出来之后变过 |
| `skills` | `__magpieSkillSrc` 按需给源码 | 每个技能的 `code.js` 在第一次调用时编译 |
| `args` | `ParseJSON` | 脚本读 `args.xxx` |

脚本用 `moejs.CompileScript("code.js", wrapped(code))` 编译、`RunScript` 执行，`wrapped` 是 `(async () => { … })().then(__magpieDone, __magpieFail)`。工具调用返回的 promise 由宿主在**同一个 goroutine** 上结算（`for pending > 0 || !settled` 那个循环），因为运行时只能一个 goroutine 用。

`value()` 把工具结果转成脚本看得见的值：`structuredContent` 优先，否则 text（是 JSON 就 parse），`isError` 就抛。`show()`/`scriptError()` 负责把 JS 值变成人话（Error 取 stack/message，其余按 JSON，函数和 Symbol 写 `null`）。

## 18. 引擎的线程契约如何反过来改了网关

@file internal/gateway/middleware.go 160-167
@file internal/gateway/middleware_test.go 188-192
@file internal/middleware/run.go 108-142

引擎的规则：**一个 Runtime 同一时间只能被一个 goroutine 使用**，只有 `Interrupt`/`ClearInterrupt` 例外。这条规则一路浮上来，变成了 magpie 的架构约束：

- 中间件的 `Run` 没有锁，靠「一个请求一个 runtime」保证互斥；
- magpie 自己的请求（线程标题、路由器分类器、搜索与视觉替身）会**借用**当前请求的上下文去问模型；如果它们也走中间件，就会有多个 goroutine 同时用一个 runtime——#3695 的事故就是 `concurrent map read and map write` 把网关打挂（`TestImagesDescribedWithoutTheAgentsMiddleware` 复现：最多四张图同时描述）；
- 修法是 `ownAsk`：magpie 自己的请求把中间件从 ctx 上摘掉（`internal/gateway/middleware.go:160-167`）。

## 19. 上限与验证地图

@file internal/middleware/points.go 45-62
@file internal/coderun/script.go 30-52
@file internal/gateway/hub_code.go 51-60
@file docs/subsystems/plugin-runtime.md 234-243
@file internal/middleware/points_test.go 330-343
@file internal/gateway/hub_code_test.go 252-264

| 层 | 上限 | 命令 |
| --- | --- | --- |
| 中间件钩子 | 15s / 5s / 1s / 15s（加载） | `go test ./internal/middleware/` |
| 策略 / onUsage | 5s / 1s，队列 1024 行 | `go test ./internal/middleware/ -run 'Points\|Strategies\|OnUsage'` |
| agent 插件 | 1s（加载）、1s（connect） | `go test ./internal/agentplug/` |
| run_code 脚本 | 50s、100 次调用、8 并发、512MB、单次结果 40000 字节 | `go test ./internal/gateway/ -run HubCode`、`go test ./internal/coderun/` |
| 浏览器脚本 | 100s、60 次调用、1 并发、256MB、30000 字节 | 同上（`browser_run.go`） |
| notices 一致性 | `go.mod` 的版本 | `go test .`（仓库根） |

`internal/coderun/helper_test.go` 的 `TestMain` 有个技巧：当测试二进制以 helper 身份启动时，按 `MAGPIE_CODERUN_STAND_IN` 模拟「堆超限被杀」或「Done 只写了一半」，从而在不起真进程的情况下验证网关侧的文案。

## 20. 读这份代码最容易搞错的四件事

@file internal/jsmod/jsmod.go 16-56
@file internal/middleware/middleware.go 264
@file internal/middleware/run.go 169-191
@file internal/agentplug/agentplug.go 873-898

1. **moejs 不是「另一个 Bun」**。它没有定时器、没有 `fetch`、没有 Node API、没有 `node_modules`；它只跑纯 JS 模块，能力全部由宿主用 `SetGlobal` 装上。
2. **`NewRuntime(moejs.Options{})` 是默认选项**，不是「随便给个空配置」。默认意味着内建对象全进程共享且冻结、`import()` 会 reject、`eval` 有默认长度上限——这些都是行为，不是缺省值。
3. **超时不等于中断**。`Interrupt` 只是「让下一次检查抛异常」，真正难的是「中断和下一个调用之间不能串味」；`disarm` 的 `<-in.done` 与 `ClearInterrupt` 就是为这件事存在的（#3742、#3727）。
4. **同一个引擎，两种进程模型**。中间件与 agent 插件在 magpie 进程内（快、但不能被整体杀掉）；`run_code` 在 helper 进程里（慢一点、但可以被整体杀掉）。选哪一种，看这段代码能不能被信任到「不会拖垮宿主」。
