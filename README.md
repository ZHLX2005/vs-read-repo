# Read Repo（vs-read-repo）

给「读一个大型开源项目」这件事做的一套轻量工具：**AI 排阅读顺序 → 侧栏按顺序点着跳 → 卡住就带着问题再要一份计划 → 把整个文件夹喂给 AI**。

所有数据都是普通 Markdown 文件，落在工作区的 `.vs-read-repo/` 目录里。没有数据库、没有隐藏状态、可以进 Git、可以给任意 AI 读。

---

## 它长什么样

```
左侧活动栏  📖 Read Repo
└─ 阅读计划                            ← 只有这一棵树
   └─ deepseek-harness 阅读顺序        ← 一份计划
      ├─ 1. 怎么跑起来                  ← 一个步骤
      │  ├─ README.md:1-40             ← 点一下跳到那几行
      │  └─ src/cli.ts:1-60
      └─ 2. 核心调度器
         └─ src/core/scheduler.ts @class Scheduler   ← 按类名定位，行号漂移也不失效
```

## 为什么是「Markdown + 一点 DSL」

需求里两条同时成立：**语法要透明**（AI 能快速生成、人能一眼看懂），**文件要能单独读**（离开 VS Code 也读得懂）。

所以格式选的是 **Markdown + 行首指令**（叫 VSR DSL）：

- AI 会写 Markdown，不用教它新语法；指令就几条，一次说明就够。
- 文件在 GitHub / Obsidian / 任何编辑器里都是正常 Markdown，逐字可读。
- 想换工具链（自己写脚本、喂给别的 agent）时，格式不绑死在插件上。

没有引入 `.vsr` 这类私有扩展名，是刻意取舍：**私有扩展名会让人工编辑和第三方工具都变难**，而这里省下的那点"专业感"不值这个代价。

## VSR DSL

行首指令，格式 `@关键字 载荷`：

| 指令 | 含义 | 示例 |
| --- | --- | --- |
| `@file` | 定位文件与行号 | `@file src/core/parse.ts 12-40` |
| `@file` 定位器 | 行号会漂移时按内容定位 | `@file src/a.ts @class Foo`、`@file src/a.ts @regex "func \w+Handle"`、`@file src/a.ts @text "unique snippet"` |
| `@note` | 要点 / 为什么先读 | `@note 这里是唯一的调度入口` |
| `@learn` | 这一步能学到什么（可选） | `@learn Go 的接口是隐式实现的` |
| `@habit` | 可以养成什么习惯（可选） | `@habit 先读测试再看实现` |
| `@tag` | 自由标签 | `@tag 性能` |
| `@status` | 状态标记 | `@status answered` |
| `@ask` / `@answer` | 旧版批注指令：仍能解析，新计划不要再写 | — |

行号写法等价：`a.ts:12`、`a.ts 12`、`a.ts 12-40`，也支持 `@file path=a.ts line=12-40`。

### 按内容定位（借自 file-ref-tags 的思路）

行号会漂移，上游代码挪几行，写死行号的计划就整体失效。所以 `@file` 还可以写**定位器**，打开文件时按内容重新算行号：

- `@file src/a.ts @class Foo`：类 / 结构体 / 接口 / 枚举的**整个块**（花括号配对，Python 按缩进）；同名多处时写 `@class Foo 120` 从第 120 行往后找。
- `@file src/a.ts @regex "func \w+Handle"`：正则命中的那一行；加 `block` 扩到花括号块。也接受 `/…/` 写法。
- `@file src/a.ts @text "a globally unique snippet"`：一段全局唯一的代码片段，可跨行。

三种定位器和行号可以混用：一个步骤里有的 `@file` 写行号、有的写定位器都行。定位器没命中时不会静默失败——跳转会回退到起始行（如果有）并弹提示。

结构约定：

- 一级标题 = 文档标题；二级标题（`## 1. 标题`）= 一个步骤，**序号即顺序**。
- 一个步骤可以有多个 `@file`，表示这一步要读这几处。
- 不认识的行首指令按普通正文处理，AI 偶尔写错也不会把文件搞坏。

## 落盘结构

```
.vs-read-repo/
  README.md          目录说明（自动生成）
  plans/*.md         阅读计划，一份计划一个文件（AI 生成）
  export/*.md        导出的纯 Markdown / 生成的「完整阅读流程」
  notes/*.md         旧版遗留：批注与提问（仍读入 AI 上下文，侧栏不再单独列出）
  readings/*.md      旧版遗留：AI 生成的阅读批注（同上）
```

侧栏只有「阅读计划」一棵树：阅读计划是唯一的主角。旧版留下的 `notes/`、`readings/` 不会被删除，
也不会从 AI 上下文里消失，只是不再单独成树——专注在「排顺序、按顺序读」这一件事上。

## 文档库模式（多个项目集中放一处）

默认每个仓库各存一份 `.vs-read-repo/`。如果想把多个项目的阅读计划集中管理，就用**文档库模式**：

```
<文档库根目录>/
  magpie/               ← 第一层每个目录就是一个「项目组」
    plans/*.md
    export/*.md
  other-repo/
    plans/*.md
```

1. 命令面板 → `Read Repo: 选择文档库目录`，选这个目录，即进入文档库模式。
   选择只记在**当前工作区**（工作区状态），重开窗口仍在，不会影响你打开的其他仓库；
   也可以写进该仓库的 `.vscode/settings.json`（`vsr.libraryDir`）随仓库提交，
   或者写进**用户设置**让所有仓库共用一份文档库（按组自动绑定，互不串）。
   优先级：工作区选择 > 工作区设置 > 用户（全局）设置。
2. 打开某个仓库时，插件按**工作区名自动绑定同名组**（工作区叫 `magpie` 就绑 `magpie` 组）；
   只有一个组时直接绑它；多个组又不同名时不猜，留给你选。
3. 状态栏左侧显示当前项目组名，**点一下就切换**；也可以命令面板 → `Read Repo: 选择项目组`。
   切换后侧栏的「阅读计划」立刻换成该组的内容，`@file` 跳转仍然指向当前工作区的代码。
4. 组目录内部与内嵌的 `.vs-read-repo/` 完全同构，已有的计划直接搬进 `plans/` 即可。

这样「一个项目 = 一个组」：绑定哪个组，就只看哪个组的阅读计划，不用手输路径。

本仓库自带一个现成的文档库示例：`docs/` 就是一个文档库根目录，里面只有一个组 `magpie`
（`docs/magpie/plans/` 放阅读计划，`docs/magpie/readings/` 放配套的源码解析）。
想读 magpie 时，用 VS Code 打开 magpie 仓库，命令面板 → `选择文档库目录` 选本仓库的
`docs` 目录即可：工作区名 `magpie` 与组名相同，插件会自动绑定，侧栏直接列出九份计划（插件系统、UI 与后端、host.js、host-sandbox、bun-runtime，以及 startOn 解剖、host.js 与 host.go 的关系、前端框架与桌面端 Go、moejs 的用法）。

## 用法

1. **初始化**：命令面板 → `Read Repo: 初始化阅读仓库`。
2. **要一份阅读顺序**：命令面板 → `Read Repo: 复制「AI 规划阅读顺序」提示词`。
   提示词里带上了仓库的文件清单和 DSL 语法，并要求 AI **只排顺序、不要写 `@ask`/`@answer`**，粘给任意 AI 即可。
3. **有具体问题**：命令面板 → `Read Repo: 带着问题生成阅读计划提示词`，输入问题。
   AI 会用**一份完整阅读计划**回答它：每一步都指向为弄懂这个问题该读的代码，读完自然得出结论。
4. **导入 AI 的结果**：命令面板 → `Read Repo: 导入阅读计划`。
   导入前会校验（有没有步骤、`@file` 能不能解析），有问题会先告诉你；
   AI 顺手写的 `@ask`/`@answer` 会被丢掉，并告诉你忽略了几行。
5. **按顺序读**：左侧「阅读计划」展开步骤，点任意文件条目 → 直接跳到那一行（或定位器算出的范围）。
   也可以在阅读视图（`打开阅读视图`）里点带下划线的路径。
6. **写计划时不想数行号**：选中一段代码 → 右键 `Read Repo: 复制选中代码的定位器`，
   会得到 `@file path @class Foo` 或 `@file path @text "…"`，直接粘进计划。
7. **看完整路线**：侧栏「阅读计划」里每份计划那一行右侧有一个 📖 按钮
   （标题栏也有 `打开完整阅读流程`）。点它会生成一份 `export/<id>-flow.md` 并在编辑器里打开：
   路线总览表 + 每一步的「读这些 / 为什么先读 / **能学到什么** / **可以养成什么习惯** / 自检勾选框」。
   「能学到什么」来自计划里的 `@learn`，「习惯」来自 `@habit`；没写不会编造，会明确提示「这一步还没写」。
   这份文档是生成物，计划更新后重新生成即可。

另外：`.vs-read-repo/` 里的 `@file` 路径在编辑器里**可以直接点**（DocumentLink），不用回侧栏。

## 配置

| 配置项 | 默认 | 说明 |
| --- | --- | --- |
| `vsr.rootDir` | `.vs-read-repo` | 阅读仓库目录（相对工作区根目录）；文档库模式下不使用 |
| `vsr.libraryDir` | `""` | 文档库目录。用户设置（全局）、工作区设置、命令「选择文档库目录」三者都可用，优先级：工作区选择 > 工作区设置 > 全局 |
| `vsr.planPromptExtra` | `""` | 附加到规划提示词末尾的要求（阅读目标、偏好语言等） |
| `vsr.planPromptFileLimit` | `400` | 规划提示词里附带的文件清单条数上限 |

## 开发

```bash
npm install
npm run typecheck     # tsc --noEmit（strict）
npm run build         # esbuild 打包到 dist/extension.js
npm test              # node --test（核心层纯函数单测，不需要开 VS Code）
npm run verify        # typecheck + build + test
npm run package       # 打 VSIX（@vscode/vsce）
```

跑起来看：

```bash
code --extensionDevelopmentPath=. examples/sample-workspace
```

### 怎么让日常用的 VS Code 跑上最新代码

VS Code 里的 `local.vs-read-repo-0.1.0` 是**打包时复制进去的快照**，改了源码它不会自己更新。
`package.json` 的 `main` 指向 `dist/extension.js`，所以「最新版」= 用当前源码重新构建并覆盖进去：

```bash
npm run build
# 覆盖已安装的那份（版本号不变；路径按你的 VS Code 用户目录调整）
cp dist/extension.js ~/.vscode/extensions/local.vs-read-repo-0.1.0/dist/extension.js
cp package.json      ~/.vscode/extensions/local.vs-read-repo-0.1.0/package.json
```

然后命令面板 → `Developer: Reload Window`。改了 `contributes`（命令、视图、配置项）时**必须**
一起覆盖 `package.json`，否则新命令不会出现。

两个更省事的长期做法，任选其一：

1. **开发宿主**（推荐写代码时用）：`code --extensionDevelopmentPath=<本仓库> <要读的工作区>`。
   它直接跑仓库里的 `dist/extension.js`，改完 `npm run build` 后 `Reload Window` 即可，不用复制；
   每次启动都会以「开发中的扩展」身份加载，和已安装版本同时存在、互不覆盖。
2. **软链代替复制**：删掉 `~/.vscode/extensions/local.vs-read-repo-0.1.0/dist` 与
   `.../package.json`，用链接指回仓库（Windows 下 `dist` 用目录联接 `mklink /J`，
   `package.json` 用文件符号链接 `mklink`；本机已开开发者模式，文件符号链接不需要管理员权限），
   之后 `npm run build` 写的就是 VS Code 读的那份：

   ```powershell
   $ext = "$env:USERPROFILE\.vscode\extensions\local.vs-read-repo-0.1.0"
   Remove-Item -Recurse -Force "$ext\dist"
   Remove-Item -Force "$ext\package.json"
   cmd /c mklink /J "$ext\dist" "D:\a_js\app_ext\vs-read-repo\dist"
   cmd /c mklink "$ext\package.json" "D:\a_js\app_ext\vs-read-repo\package.json"
   ```

   注意 `dist/` 被 `.gitignore` 忽略，链接别提交。已安装目录里的 `media/`、`syntaxes/`
   仍是打包快照——改了这两个目录要手动复制一次。

`npm run watch` 会持续重建 `dist/extension.js`，但它**不会**帮你同步到已安装目录；
配合上面第 1 或第 2 种方式才真正做到「改完就生效」。

### 行号核对脚本

`scripts/line-ref.mjs` 是写文档时给 `@file` 标行号用的小工具，两种用法：

```bash
# 1) 打印「临时行号文件」，照着它抄行号（路径相对当前目录，行号右对齐）
node scripts/line-ref.mjs internal/plugin/host.go 1319 1340

# 2) 校验文档里的每个 @file：文件在、行号在范围内、start <= end、首尾行非空
node scripts/line-ref.mjs --check --dir docs/magpie/plans --dir docs/magpie/readings \
     --root <magpie 仓库根目录>
```

`--check` 有问题时以退出码 1 结束，可以直接放进提交前检查。`docs/magpie` 下的 16 份计划/解析
就是用它核对的。

### UI 实测脚本

`scripts/verify-ui.mjs` 用 CDP 驱动**真实 VS Code** 跑一遍主流程并截图
（点侧栏 → 展开步骤 → 跳到代码行 → 复制定位器 → 复制上下文 → 打开阅读视图 →
导入计划 → 带问题生成计划提示词 → 导出纯 Markdown → 复制规划提示词），
落盘结果直接打印出来对照 `.vs-read-repo/`。

```bash
# 1) 用隔离 profile 起 VS Code（别用自己的配置目录）
code --extensionDevelopmentPath=. \
     --user-data-dir=<临时目录>/user-data \
     --extensions-dir=<临时目录>/extensions \
     --remote-debugging-port=9333 \
     examples/sample-workspace

# 2) 另开一个终端跑脚本
node scripts/verify-ui.mjs .tool/shots
```

脚本依赖 Playwright，但不在项目依赖里：`scripts/cdp.mjs` 先找本地 `node_modules`，
找不到再读环境变量 `PLAYWRIGHT_PATH`（指向一个 playwright 的 `index.mjs`；Windows 下要给
`file:///D:/.../index.mjs` 这种 `file://` URL）。截图输出到
`node scripts/verify-ui.mjs <输出目录>` 指定的目录。

文档库模式另有一份 `scripts/verify-library.mjs`：它自己造一个含 `magpie/`、`other-repo/`
两个组的临时文档库和一个名为 `magpie` 的工作区，连上扩展开发宿主后验证「按工作区名自动绑定、
选择项目组切换、点定位跳代码」三件事。跑法同上，用它的工作区路径启动 VS Code：

```bash
# 先拿到脚本造好的工作区路径（脚本第 4 个参数没给时会临时造一个并打印）
node scripts/verify-library.mjs <输出目录> 9333 <工作区路径>
```

### 代码分层

```
src/core/      纯函数：解析、定位器求值、编辑、上下文、渲染。不 import vscode，可直接 node --test
src/storage/   落盘：读写 .vs-read-repo/
src/views/     侧栏树 + 阅读视图 webview
src/providers/ 文档链接（@file 可点击）
src/extension.ts 命令注册与装配
```

核心层不依赖 `vscode` 是有意的：解析和编辑逻辑是这个扩展最容易出错的部分，脱离 GUI 单测才跑得快。

## 已知边界

- 单工作区（多根工作区只取第一个根）。
- 定位器只在**已指明的文件**里求值；文件本身改名/搬家时不会去工作区里搜（`@class` 只解决行号漂移，不解决换文件）。
- `@class` 的块边界靠花括号配对（Python 等无花括号语言按缩进），遇到宏拼接的代码可能算不准，这时用 `@text` 或行号更稳。
- 插件不自带 AI 调用：它负责把上下文准备好、把回答收回来，AI 本身用你习惯的工具。
