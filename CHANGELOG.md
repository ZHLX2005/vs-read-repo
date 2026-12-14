# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

### 变更

- **magpie 文档库按问题重组：九组专题 → 四篇**。旧的九组（插件系统、UI 后端、host.js、
  沙箱、Bun、startOn、host.js 与 host.go、前端框架、moejs）内容仍然有效，但同一个问题要在
  三四个文件里找答案。现在按用户真正问的三类问题重写成四篇，每篇「计划 + 源码解析」成对：
  - `plans|readings/01-plugin-center.md`：插件中心与跨语言边界——内置插件（编译进二进制）、
    社区插件（Bun 子进程）、moejs（进程内纯 Go 引擎）、UI 插件（同作用域 / 沙箱 iframe）
    四层，各自的信任级别、失败半径与「没有操作系统级沙箱」的实证。
  - `plans|readings/02-go-packages.md`：29 个直接依赖逐个说清「提供什么对象 / 本质是什么 /
    magpie 用在哪」，含 4 个 `replace` 到 `third_party/` 的启动延迟定制（yaml.v3、jsonschema、
    clipboard、govalidator），末尾附一条可复跑的 import 统计命令。
  - `plans|readings/03-runtime-surface.md`：运行时提供了什么——四个 Core 服务、五个网关扩展点
    （observer / router strategy / middleware / tool / budget，fail-open 与 fail-closed 的分界）、
    社区插件的 `PluginInput` 与七个钩子、moejs 只装 `console`、`window.magpie`、
    插件页面的三个只读权限，以及一张「怎么死」的上限表。
  - `plans|readings/04-one-request.md`：一次请求的完整生命周期——加载期只做「14 个 init 注册
    → Settle/Refresh → 执行 Apply → 网关接线」，编译 JS、下载 Bun、起子进程全部推迟到第一次
    用到；请求期从 `serveAgent` 到 `Run.End` 的每一步，含池化、超时与中断清理时序、流式三模式。
  372 处 `@file` 经 `line-ref --check` 全部通过（锚定 HEAD `6a9b0c26`）。
  旧文件在 git 历史（`f6d1870` 及更早）里可随时取回；`export/` 是生成物，已清空。

### 新增

- **按内容定位（定位器）**：`@file` 除了写行号，还可以写
  `@class Foo`（类 / 结构体 / 接口 / 枚举的整个块，同名多处时 `@class Foo 120` 从第 120 行往后找）、
  `@regex "func \w+Handle"`（命中一行，加 `block` 扩到花括号块）、
  `@text "唯一片段"`（可跨行）。打开文件时按内容重新算行号，上游代码挪几行计划也不失效；
  定位器没命中会回退到起始行并提示，不会静默跳到文件头。定位思路借自
  [`LiRenTech/file-ref-tags`](https://github.com/LiRenTech/file-ref-tags)（已克隆为参考仓库）。
- **命令「Read Repo: 复制选中代码的定位器」**：选中一段代码 → 得到 `@file path @class Foo`
  或 `@file path @text "…"`，直接粘进计划；片段在文件里不唯一时会提示。对应 file-ref-tags 的
  「添加片段引用」，但产出的是可写进计划的 DSL 片段而不是私有引用条目。
- **命令「Read Repo: 带着问题生成阅读计划提示词」**：有具体问题时，让 AI 用**一份完整阅读计划**
  来回答它——每一步都指向为弄懂这个问题该读的代码，读完自然得出结论。这是提问的唯一出口，
  取代了原来的「批注 → 回填」链。
- **moejs 依赖专题**：`docs/magpie/plans/moejs.md` + `readings/moejs.md` + 主题页 `moejs.md`，
  18 步回答「magpie 是怎么用 `github.com/MoeForge/moejs v0.1.0` 的」——四个调用面
  （网关中间件、agent 插件、`run_code` 与浏览器脚本）各自的编译/运行时形状；唯一的编译入口
  `internal/jsmod`（`moejs.Compile` + `moejs.Link`，import 只能是插件旁边的文件、没有
  `node_modules`）；中间件主线的 Module/Runtime/Run 三层与 `sync.Pool`；`Interrupt`/`disarm`
  的时序（#3742）与 agent 插件里同款问题的 #3727；`ReleaseCallData` 的时机（#3383）；
  `ctx` 的拼法与 `ctx.reject`；SSE 三种模式与「没改就原样透传」；`run_code` 为什么另起
  `magpie run-code-helper` 进程、以及它的全局面（`console`/`tools`/`skills`/`args`）；
  引擎「一个 Runtime 只能一个 goroutine 用」的契约如何反过来改了网关（#3695）。
  另说明 `go.mod` 的直接依赖与间接依赖形状，以及 `THIRD_PARTY_NOTICES` 如何被
  `TestNoticesFollowMoejs` 钉在 moejs 版本上。文档库组内主题从八个增至九个。
- **Bun 运行时与 UI 插件专题**：`docs/magpie/plans/bun-runtime.md` + `readings/bun-runtime.md`，
  19 步回答四个问题：magpie 为什么选 Bun（把「文档明说的 / 结构逼出来的 / 反面证据」
  分开写——文档只说 Bun 能直接跑 TypeScript、能当 npm 安装器；结构上 Go 桌面应用不能
  要求装 Node，所以要能自下载自校验；反面证据是网关中间件故意不跑 Bun，跑 Go 里的 moejs）、
  Bun 与 Node 在本仓库里观察得到的六处差别（证书、SOCKS 代理、`*_PROXY` 只读一次、
  重定向、http2、Windows 写文件，每处都带补丁和 issue 号）、Bun 在 Go 里怎么下载校验
  启动（固定版本 + 每平台 SHA-256 + 落盘校验 + 后台下载 + 有界等待 + PATH 兜底 +
  state.json 四字段状态机 + 48 小时观察期 + 回退位）、UI 插件的两套实现（内置插件
  同作用域 + 错误边界；社区页面随机 token + CSP + `sandbox="allow-scripts"` iframe +
  postMessage 白名单）。
- **沙箱专题阅读材料**：`docs/magpie/plans/host-sandbox.md` + `readings/host-sandbox.md`，
  17 步专讲 magpie 插件宿主的「沙箱、生命周期与起作用的点位」。先给出结论：magpie
  **没有**对插件代码做操作系统级沙箱（无 landlock/seccomp/AppContainer/受限令牌，
  无 Bun 权限参数，Windows job object 只设了随 job 关闭一起结束），插件以当前用户身份
  跑在普通 Bun 子进程里；真正存在的是四层「影响半径约束」——进程树、进程内全局对象改写、
  协议与资源上限、定期替换与优雅退休。逐个数了 `fetch`/`http2.connect`/`Bun.spawn`/
  `console` 的改写、`opens.js` preload、auth 文件的「读不到≠空」、钩子禁止清单、
  内存超界换宿主等点位，并指出唯一名副其实的沙箱是插件页面 iframe（且不覆盖同一包的
  请求钩子）。另标注一处文档口径不一致：`plugin-tools.md` 仍写「55s」，代码是 10 分钟。
- **三个针对性追问专题**（各配计划 + 源码解析，行号锚定 magpie HEAD `6a9b0c26`）：
  - `docs/magpie/plans/host-starton.md` + `readings/host-starton.md`：把 `internal/plugin/host.go`
    的 `startOn`（1319–1502）按函数体拆成结构体、启动准备、数据构建、四个 goroutine、
    `init` 与插件清单、记账、结束七个部分，18 步逐段对照源码与设计理由。
  - `docs/magpie/plans/host-js-go.md` + `readings/host-js-go.md`：回答 `host.js` 与 `host.go`
    的关系——同一条 JSON 行协议的两端，Go 管进程生死/配额/持久化，Bun 子进程管插件 import/
    请求发送/分帧，8 步读完协议定义到崩溃传播。
  - `docs/magpie/plans/ui-framework-go.md` + `readings/ui-framework-go.md`：回答前端用什么框架、
    桌面端为什么有 Go 文件——原生 JS（`app.js` 第一行「No framework」）+ Wails v3 把 Go 当宿主，
    页面 `go:embed` 进二进制，同一份 Go 二进制兼着网关、CLI、TUI，9 步读完。
- **`scripts/line-ref.mjs`：按行号标记源码的小工具**。两种用法：
  `node scripts/line-ref.mjs <文件> [起始行] [结束行]` 打印「临时行号文件」（`<行号>| <源码>`，
  行号右对齐）照着抄行号；`--check` 全量校验文档里的每个 `@file`（文件存在、行号在范围内、
  start ≤ end、首尾行非空），有问题以退出码 1 结束；`--dir` 可以重复给多个目录。
  用它把 `docs/magpie` 下 16 份计划/解析的 851 处 `@file` 全部核对通过，并修掉了一批
  写错的行号与首尾空行；`test/line-ref.test.ts` 覆盖打印格式与三种报错。
- **文档库组内主题从三个增至八个**：`docs/magpie/README.md` 的主题表、`docs/README.md`
  的目录树与根 `README.md` 的说明同步更新。
- **完整阅读流程文档**：侧栏「阅读计划」每份计划那一行右侧新增 📖 按钮（标题栏也有
  `Read Repo: 打开完整阅读流程`）。点它把计划展开成一份 `export/<id>-flow.md`：
  路线总览表 + 每一步的「读这些 / 为什么先读 / 能学到什么 / 可以养成什么习惯 / 自检勾选框」，
  生成后在编辑器里打开。`@file` 行可点击跳转；计划更新后重新生成即可。
- **DSL 新增 `@learn` / `@habit`**：分别是「这一步能学到什么」「可以养成什么习惯」。
  两个指令都可省略；没写时流程文档明确提示「这一步还没写」，不编造内容。
  规划提示词会**建议**（不强制）AI 顺手写这两条。
- **新的阅读材料**：`docs/magpie/plans/host-js.md` + `readings/host-js.md`，
  17 步专讲 magpie 社区插件宿主 `internal/plugin/host.js` 的 Node.js / Bun 开发逻辑
  （子进程协议、credit 流控、事件循环纪律、fetch 拦截、auth 文件并发、账号作用域、
  动态加载、zod→JSON Schema、主循环、内存回收）。
- 两份现有计划（plugin-system、ui-backend）的 15 步全部补上 `@learn` / `@habit`。

### 变更（破坏性）

- **侧栏只留「阅读计划」一棵树**：「批注与提问」与「阅读批注」两棵树连同
  `vsr.addAnnotation` / `vsr.askAboutFile` / `vsr.applyAnswer` / `vsr.copyOpenQuestions` /
  `vsr.openNotesAt` 五个命令一起删除。定位回到一件事：排阅读顺序、按顺序读。
  旧版留下的 `notes/`、`readings/` 目录**不会被删除**，仍会读进 AI 上下文，只是不再单独成树。
- **提问改走「让 AI 给一份阅读计划」**：删掉 `collectOpenQuestions` / `buildOpenQuestionContext` /
  `answerPrompt` / `notesTemplate` / `appendEntry` / `appendAnswer` / `notesUriFor`；
  `vsr.copyAiContext` 保留（阅读视图也用它），只输出仓库正文，不再附「待回答问题」清单。
- `@ask` / `@answer` 仍能被解析（老文档不会把这两行当正文），但新计划不再写；导入时仍会清掉
  AI 顺手写的这两行。`DocKind` 仍认 `notes` / `reading`，用于旧目录的归类。
- 导入命令标题从「从剪贴板导入阅读计划」统一为「导入阅读计划」。
- **文档库目录可以按工作区记，也可以全局共用**：新增命令 `Read Repo: 选择文档库目录`，
  选择写进工作区状态，重开窗口仍在、不影响别的仓库。设置项 `vsr.libraryDir` 支持三级：
  工作区选择 > 工作区/文件夹设置 > 用户（全局）设置——全局配一次，所有仓库共用同一份文档库，
  各仓库按组名自动绑定互不串。
- **AI 只排阅读顺序**：规划提示词不再要求 AI 写 `@ask`，导入时清掉 AI 顺手写的
  `@ask` / `@answer`（连同缩进续行），并在提示里说明忽略了几行。
- **magpie 文档行号统一重锚到 HEAD `6a9b0c26`**：参考仓库从 `3e5d6c01` 前进到 `6a9b0c26`
  （84 个文件变动）。逐条比对后只重算了源内容确实变了的 16 处引用（`docs/reference.md`、
  `internal/gui/api.go`、`internal/gwmw/gwmw.go`、`internal/gateway/gateway.go`），
  并用旧/新内容逐字节比对确认其余引用未受影响。
- 空状态条目可点击：计划树空 → 复制规划提示词。

### 迁移

- 侧栏少了两棵树：`notes/`、`readings/` 里的旧文件仍在盘上、仍进 AI 上下文；
  想继续看它们，直接在资源管理器里打开即可。要重新问问题，用
  「Read Repo: 带着问题生成阅读计划提示词」。
- 全局 `settings.json` 里的 `vsr.libraryDir`：继续有效（全局配一次所有仓库共用）；
  只想对某个仓库生效就写进该仓库的 `.vscode/settings.json`，或用命令按工作区选。
- 旧计划里的行号：可以原样保留；想防漂移，把 `@file a.ts 12-40` 改成
  `@file a.ts @class Foo` 之类的定位器（选中代码 → 复制定位器最省事）。

## [0.1.0] - 2026-12-13

首个原型版本。

### 新增

- **VSR DSL**：Markdown + 六条行首指令（`@file` / `@note` / `@ask` / `@answer` / `@tag` / `@status`），
  文档结构 = 一级标题做标题、二级标题做有序步骤。语法规范见 README。
- **透明落盘**：全部内容写进工作区 `.vs-read-repo/`（`plans/` 阅读计划、`notes/` 批注提问、`export/` 导出），
  纯 Markdown，无数据库、无隐藏状态。
- **侧栏**：
  - 「阅读计划」树：计划 → 步骤 → 文件位置，点条目直接跳到那一行。
  - 「批注与提问」树：按文件聚合的提问/回答，点问题跳回代码位置。
- **阅读视图**：webview 渲染整份计划，文件路径可点，问与答分色展示。
- **AI 闭环命令**：
  - `复制「AI 规划阅读顺序」提示词`（带仓库文件清单与 DSL 语法）
  - `从剪贴板导入阅读计划`（导入前校验步骤与指令）
  - `复制 AI 上下文（整个阅读仓库）` / `复制未回答的问题`
  - `回填 AI 回答`（回答写回原批注条目）
- **编辑器内跳转**：`@file` 路径在 Markdown 里以 DocumentLink 形式可点击。
- **命令**：对当前文件提问 / 添加批注、打开阅读视图、导出纯 Markdown、在资源管理器中显示。
- **语法高亮**：向 Markdown 注入 VSR DSL 的 TextMate 语法。

### 已知边界

- 单工作区（多根工作区只取第一个根）。
- 插件不内置 AI 调用，只负责准备上下文与回收回答。
