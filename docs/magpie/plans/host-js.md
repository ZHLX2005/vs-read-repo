---
vsr: 1
kind: plan
id: magpie-host-js
title: magpie 社区插件宿主 host.js 阅读顺序
repo: magpie
created: 2026-12-13
---

# magpie 社区插件宿主 host.js 阅读顺序

> 仓库 yetone/magpie（Go + JavaScript），锚定 HEAD 6a9b0c26。所有路径相对仓库根目录。
> 对象是社区插件宿主：Go 侧的 `internal/plugin/host.go`（2825 行）与 Bun 侧
> `internal/plugin/host.js`（4886 行）。这份计划专门讲 **Node.js / Bun 相关的开发逻辑**：
> 子进程协议、流控、事件循环纪律、fetch 拦截、auth 文件并发、动态加载、工具转换。
>
> 顺序设计：先看边界（谁跑在哪）→ 两侧的读写队列与上限 → credit 流控 → 事件循环纪律 →
> fetch 拦截与代理 → auth 文件 → 账号作用域 → 加载插件 → 网关钩子与工具 → 主循环 →
> 验收。

## 1. 边界：Go 是父进程，Bun 是子进程

@file internal/plugin/host.js 1-42
@file internal/plugin/host.go 55-95
@file internal/plugin/host.go 1332-1368
@note host.js 顶部的注释就是协议规范：一行一个 JSON；magpie → host 是 {id, method, params}，host 回 {id, result} 或 {id, error}；fetch 先回 head 再回 chunk（base64）；abort 取消，credit 归还额度。Go 侧用 stdin/stdout 两根管道接上，stderr 单独读走当日志。
@learn 跨语言子进程协作的最小契约可以只有「一行一个 JSON + 三种消息形状」，不需要 RPC 框架。
@habit 读任何子进程协议，先抄下它顶部的注释——那通常就是最准确的规范。

## 2. Go 侧的数据结构：host、call、五种状态

@file internal/plugin/host.go 108-180
@file internal/plugin/host.go 469-534
@file internal/plugin/host.go 627-660
@note call 是「一次调用」的全部状态：答案通道、流式队列、credit 窗口 window/owed、是否已发过 head、被放弃的原因 over。host 持有 cmd、in、一个写队列 out（容量由 callLimit 决定）和 calls map。ctrl 把 credit 合并、abort 只发一次。
@learn 把「一次请求」建模成一个带生命周期的对象，比散落的布尔标志好推理得多。
@habit 读并发代码先找「状态机 + 谁持有锁」，再读业务逻辑。

## 3. 启动：Bun 从哪来，host.js 怎么写盘

@file internal/plugin/host.go 1037-1131
@file internal/plugin/host.go 1266-1420
@file internal/plugin/bun.go 33-53
@file internal/plugin/bun.go 278-330
@note Bun 不在项目依赖里：BunVersion 固定、bunSums 带 SHA-256，首次需要才下载。host.js 通过 go:embed 编进二进制，启动时按内容哈希写到磁盘（hostScript），再用 bun run --preload opens.js host-<hash>.js 启动。--preload 的 opens.js 在插件代码之前跑，用来兜住插件对 stdout 的写入。
@learn 「把脚本按内容哈希落盘再执行」能让升级天然生效，也避免读到半份文件。
@habit 读启动路径，先问「二进制里带的是什么、运行时下载的是什么、为什么」。

## 4. 子进程 → 父进程：一条有序写队列

@file internal/plugin/host.js 42-155
@note 所有输出都走 outq：write 返回 false 时等 drain 再写下一条，绝不重复写；调用方可以取消自己的等待（行还没写就丢掉）；写失败或流关闭会让所有等待中的行一起失败，而不是永远挂着。lineFor 在序列化后按 wireLineMax 判断，超长时只让那一次调用失败（事件直接丢），不拖垮整个 host。
@learn Node 的 stdout 是异步的，`write()` 返回 false 只表示缓冲满，行其实已被接收——必须等 `drain` 再写。
@habit 写子进程输出前，先想清楚「父进程不读时会发生什么」。

## 5. 父进程 → 子进程：读行上限与快路径

@file internal/plugin/host.go 1634-1718
@file internal/plugin/host.go 1720-1814
@note read 用 128KiB 的 bufio 读，readLine 超过 maxWireLine 直接报错——子进程永不换行也不会让父进程无限分配。chunkFrame 是快路径：chunk 行是固定形状且 base64 不含需要转义的字符，于是用前缀/后缀切割代替 encoding/json 全量扫描。dispatch 按 id 分派：id==0 是事件（auth/log/toast/load/tag/usage/heavy），否则是某次调用的 head/chunk/答案。
@learn 热路径上「跳过通用解析器」是常见优化，但必须由写入方保证形状固定，并在慢路径上仍然校验。
@habit 读协议实现时，把「快路径」和「校验」分开看：优化不能省掉边界检查。

## 6. credit 流控：两侧各一半

@file internal/plugin/host.js 195-248
@file internal/plugin/host.js 4467-4580
@file internal/plugin/host.go 240-343
@file internal/plugin/host.go 2080-2096
@note 一个 fetch 起步拿到 streamWindow（512KiB）的额度；每帧花掉「帧字节 + frameOverhead（2048）」，读者读掉多少就 credit 回去多少。host.js 的 makeGate 负责「等额度」，fetchAs 负责「切帧 + base64 + 发送」；Go 侧 push 校验每帧不超过 maxFrame、head 只许一次且有信封上限，credit 把归还量合并后写给子进程。慢读者会在这里暂停上游，而不是让 host 无限缓存。
@learn 信用制（credit）比「读多少给多少」更完整：它把读者进度变成生产额度，双向都有上界。
@habit 设计流式接口，先把「窗口、帧大小、帧开销」三个数字定下来。

## 7. 事件循环纪律：任何等待都不能卡住别人

@file internal/plugin/host.js 426-450
@file internal/plugin/host.js 1361-1400
@file internal/plugin/auth_lock_async_test.go 19-85
@note inTime 给一步设上限：超时就抛 Late 并 abort 它自己的 controller，晚到的结果被丢弃。sleep 用 setTimeout，不用 Atomics.wait——注释里写着 Atomics.wait 曾让所有插件的请求、模型列表、签到一起冻结。lockAuth 等文件锁时用 sleep 轮询，锁超过 10 秒视为上一个 host 死掉留下的。
@learn 单线程运行时里，同步阻塞（哪怕是等锁）等于让所有并发请求一起停摆。
@habit 看到 JS 里的轮询等待，先确认它没有用同步原语。

## 8. fetch 拦截：插件以为在直接上网

@file internal/plugin/host.js 275-340
@file internal/plugin/host.js 447-470
@file internal/plugin/host.js 815-982
@note host.js 替换了 globalThis.fetch：先查「已迁走的登录」清单（movedIn），命中就直接拒绝；再删掉 magpie 自己的 x-magpie-* 头（unsaid），避免泄露给厂商；再叠加登录流程的 signal（whileSigningIn）；最后按 AsyncLocalStorage 里的 via 决定代理。Bun.spawn/spawnSync 也被包了一层：插件起的程序不能继承 host 的 stdin/stdout，默认工作目录改到 plugin-work/，并注入代理环境变量。
@learn 用 AsyncLocalStorage 传「当前请求的上下文」（代理、账号、登录 signal），比一路传参干净，也不会串到别的请求。
@habit 接第三方代码前，先把它「能碰到的全局对象」列一遍。

## 9. auth.json：缓存、原子写、跨进程锁

@file internal/plugin/host.js 1101-1300
@file internal/plugin/host.js 1370-1456
@note 读：readAuth 按 mtime+size+ino 缓存，最近 2 秒内还比对字节（文件系统时间戳精度不够）；读失败时沿用上一次好结果，绝不读成「没有登录」。写：writeDurable 先写临时文件、fsync、再 rename，rename 遇到 Windows 的 EPERM/EBUSY 会重试。跨进程用 plugin-auth.json.lock（O_EXCL 创建，10 秒过期），进程内用 authQueue 串行。坏文件先 keepBad 另存，再用 .bak 恢复。
@learn 「读不到 ≠ 空」是持久化数据最容易犯的错；崩溃可能留下全零文件。
@habit 写任何配置文件，都问「写到一半断电会怎样、两个进程同时写会怎样」。

## 10. 账号作用域：AsyncLocalStorage 与 keyFor

@file internal/plugin/host.js 1457-1530
@file internal/plugin/host.js 1556-1614
@file internal/plugin/host.js 1626-1719
@note 一个 provider 可以有多个账号：第一个存在 provider id 下，其余存 id#<slot>。scope 记录「这次请求是哪个 provider、哪个账号、开始时是否已登录」；keyFor 让插件用 provider id 写的 auth.set 落到当前账号上；inScope 负责进入作用域；settle 在保存后判断「这是不是同一个账号」，同一账号的重复登录会合并，避免列表里出现两行。makeClient 用 Proxy 兜底：插件问 client 要任何没实现的方法，都返回 {data: undefined}。
@learn 用 Proxy 做「宽容的 SDK 桩」，能让插件在宿主只实现一部分 API 时仍然可运行。
@habit 读多账号逻辑，先找「账号的键是什么、谁决定当前账号」。

## 11. 加载插件：入口规则、并行、config hook

@file internal/plugin/host.js 1719-1900
@file internal/plugin/host.js 2119-2160
@note loadPlugins 并行加载每个插件（一个慢/卡不拖住其他），每个插件有独立的加载超时；entries 按 OpenCode 的规则找入口（exports["./server"]、main、exports["."]、index.*），servers 从模块里取插件函数。只提供网关钩子的包（GatewayOnly）不需要 OpenCode 入口。config hook 串行执行，因为后一个可能基于前一个的配置。auths() 决定同一个 provider id 由哪个插件服务：后加载的覆盖先加载的，但第三方包不能从 @magpie-community 手里抢，除非用户在 prefer 里指定。
@learn 「并行加载、串行配置」是插件系统常见的折中：加载彼此独立，配置有顺序依赖。
@habit 读插件加载器，先看它怎么处理「加载失败」和「同名冲突」。

## 12. 网关钩子：能改什么、不能改什么

@file internal/plugin/host.js 1947-2118
@note gatewayBegin 依次跑每个插件的 onRequest，每个 hook 有自己的超时，整条链有总预算。返回值必须是合法 JSON 对象，并且**禁止**改 tools / tool_choice / function_call / functions / toolConfig / model / stream——网关已按 key 校验过 model，客户端也期待它请求的流式方式；改了就整次回滚。没有 hook 改过 body 时返回 unchanged，请求字节根本不过线。quiet 表示没有 hook 读回复，Go 侧就不必保留/解码回复。
@learn 给第三方钩子的「禁止清单」要写成代码里的显式校验，而不是文档里的约定。
@habit 设计钩子接口，先列「它可以改哪些字段」，其余一律拒绝。

## 13. 工具转换：zod → JSON Schema → MCP

@file internal/plugin/host.js 2196-2409
@note 插件的工具是 OpenCode 的 tool hook：{tool: {name: {description, args, execute}}}，args 是 zod shape 或 JSON Schema。jsonSchema 手写遍历 zod v3/v4 的内部结构（_def / _zod.def），转成 JSON Schema；读不懂的返回 {}（任意值）。runTool 先用 zod 解析参数（填默认值、拒绝错参），再在超时/取消下执行，最后把返回值转成 MCP content parts（text/image/audio/resource）。
@learn 把「校验」和「执行」分开：先 safeParse 再 execute，错误信息才能落到具体参数。
@habit 写工具适配层，先确认「参数从哪种 schema 来、失败怎么报」。

## 14. 主循环：一个 readline，四类消息

@file internal/plugin/host.js 4584-4620
@file internal/plugin/host.js 4750-4886
@note 主循环是 readline 逐行读 stdin：abort 和 credit 不进 pending 计数，直接处理；init 触发 loadPlugins 并 setReady；fetch 在读到消息时就登记 record（这样早到的 abort 也能停掉它），等 ready 后开始；登录步骤（authorize/callback/apiKey/importFiles）单独一组；其余 RPC 统一走 handlers 表。pending 计数到 0 且 stdin 已关闭才 exit(0)——正在续期或保存登录的 handler 不会被提前杀掉。
@learn 关停要「等手上的活干完」：pending 计数 + stdin close 是最小可用的优雅退出。
@habit 读常驻进程，先找它的退出条件。

## 15. 内存上界：watchHeavy 与自我回收

@file internal/plugin/host.js 404-419
@file internal/plugin/host.go 1553-1612
@file internal/plugin/host.go 559-605
@note 一个长期存活的插件宿主会被插件泄漏的内存慢慢撑大（注释里记了一个 783MiB 被 OOM killer 杀掉的案例）。做法不是「修插件」，而是给宿主设上界：host.js 每隔一段时间看 RSS，先强制一次 Bun.gc(true) 再看，仍超就发 {event:"heavy"}；Go 侧收到后 recycle：当前调用继续在旧 host 上跑完，之后的新调用起一个新 host，旧的等自己的活干完再退。上界取 heavyMB(512) 与「进程内存限制的一半」的较小值，且不低于 128MiB。
@learn 对不可信的第三方代码，「定期重启」比「要求它不泄漏」更现实；关键是重启时不能丢正在进行的请求。
@habit 设计长驻进程，先问「它会不会无限长大、长大之后怎么办」。

## 16. Node.js / Bun 惯用法速查（这份代码里反复出现的）

@file internal/plugin/host.js 29-40
@file internal/plugin/host.js 1958-1990
@file internal/plugin/host.js 2050-2060
@file internal/plugin/host.js 2170-2194
@file internal/plugin/host.js 2363-2409
@note 读 host.js 需要认得的几样东西：
  AsyncLocalStorage（node:async_hooks）——把「当前请求的代理 / 账号 / 登录 signal」隐式带到任意深的调用里；
  AbortController + AbortSignal.any/timeout——超时与多来源取消的组合，所有 fetch/hook/工具都靠它停；
  structuredClone——给每个钩子一份独立副本，一个钩子改了不串到别人；
  Proxy——makeClient 用它给没实现的 SDK 方法兜底返回 {data: undefined}；
  for await (const chunk of res.body)——Web Streams 的异步迭代，配 gate.take 做逐帧发送；
  require.cache——判断一个本地插件目录里哪些模块被加载过（withFiles），文件变了就重启 host；
  readline.createInterface({input: process.stdin})——主循环逐行读；
  Bun.spawn / Bun.gc / Bun.inspect——Bun 对 Node 的替换与补充。
@learn 这套代码没有用任何框架：Node 标准库 + AbortSignal + AsyncLocalStorage 就够搭一个安全的插件宿主。
@habit 读 JS 并发代码，先认出「取消（signal）」「上下文（ALS）」「隔离（clone）」三件套在哪。

## 17. 怎么验证

@file internal/plugin/host_test.go 266-397
@file internal/plugin/host_test.go 515-735
@file internal/plugin/host_test.go 1368-1447
@file internal/plugin/chunk_frame_test.go 1-94
@file internal/plugin/gateway_test.go 181-254
@file internal/plugin/fetch_closed_test.go 71-145
@file docs/subsystems/provider-plugins.md 299-344
@note 验收集中在 Go 侧：host_test.go 覆盖写失败唤醒、读行上限、head 信封、credit 边界、准入上限、取消；chunk_frame_test.go 守住快路径与慢路径一致；gateway_test.go 覆盖「钩子不能注册工具/改 model」和容量释放；fetch_closed_test.go 覆盖连接被重置时的报错归属。provider-plugins.md 的「Two plugins for one provider id」「A plugin that is slow or stuck」是这套机制的权威说明。
@learn 并发/流式代码的测试要盯「上限」和「取消」，而不是只看正常返回。
@habit 读完一个协议实现，去测试里找它最怕的那几个数字（窗口、帧大小、行上限）。
