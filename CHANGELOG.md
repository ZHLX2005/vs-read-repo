# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

### 新增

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
- 文档库组内主题从三个增至五个：`docs/magpie/README.md` 的主题表、`docs/README.md`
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

- **批注与提问只放你自己的内容**：AI 生成的源码解析改放 `readings/`，侧栏新增独立的
  「阅读批注」树。文档类型由所在目录决定（`plans/` / `notes/` / `readings/`），
  front-matter 的 `kind` 只在脱离目录单独读时作标注。
- **文档库目录可以按工作区记，也可以全局共用**：新增命令 `Read Repo: 选择文档库目录`，
  选择写进工作区状态，重开窗口仍在、不影响别的仓库。设置项 `vsr.libraryDir` 支持三级：
  工作区选择 > 工作区/文件夹设置 > 用户（全局）设置——全局配一次，所有仓库共用同一份文档库，
  各仓库按组名自动绑定互不串。
- **AI 只排阅读顺序**：规划提示词不再要求 AI 写 `@ask`，导入时清掉 AI 顺手写的
  `@ask` / `@answer`（连同缩进续行），并在提示里说明忽略了几行。
- 空状态条目可点击：计划树空 → 复制规划提示词；批注树空 → 对当前文件提问。
- `collectOpenQuestions` 只看 `notes/`：阅读批注里的提问不算「我的待回答」。

### 迁移

- 已有 `notes/` 里的源码解析：把文件移到 `readings/` 即可（`kind` 会按目录自动纠正）。
- 全局 `settings.json` 里的 `vsr.libraryDir`：继续有效（全局配一次所有仓库共用）；
  只想对某个仓库生效就写进该仓库的 `.vscode/settings.json`，或用命令按工作区选。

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
