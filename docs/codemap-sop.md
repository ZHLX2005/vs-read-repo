# codemap 目录级语义地图 SOP：给任意源码仓库生成可重算的目录地图

> **一句话**：用 `scripts/codemap.mjs` 把源码仓库的目录结构镜像到 `expri/<仓库名>/`，每个目录一份
> `<目录名>.codemap.txt`——AUTO 段是脚本算出的事实（文件清单、导出符号、上游依赖、下游引用者、关键配置），
> AI 段是中文语义解读（一句话定位、目录职责、上下游语义、阅读建议）；AI 段由多个 subagent 分片并发填写。
>
> 本文是任务 #16（magpie 首跑）的**标准化版本**：把当时的一次性做法收敛成任何人/任何 agent 可复跑的五步流程。
> 用法速查在 `docs/codemap.md`，本文只讲「按什么顺序做、做到什么算完」。

## 0. 适用与不适用

**判据**：读一个目录多、文件多的陌生仓库前，先建坐标系；单文件脚本、只需要 README 的小项目不必做——codemap 是地图，不是正文。

| | |
| --- | --- |
| **适用** | 读一个**目录多、文件多**的陌生仓库前，先建坐标系：每个目录依赖谁、谁在用它、哪些文件是关键旋钮。语言不限（脚本已解析 Go / JS-TS / Python / Rust 的 import、导出符号与常见配置）。 |
| **不适用** | 单文件脚本、只需要 README 的小项目；以及「想代替读源码」——codemap 是地图，不是正文。 |
| **终点** | `node scripts/codemap.mjs check --out <输出目录> --strict` 报 0 问题，且 `manifest.json` 里所有含源码目录 `filled: true`。 |

## 1. 前置条件

- 源码仓库在本机可读（**不要改源码仓库**，流程只读它）。
- 输出目录固定放本仓库的 `expri/<仓库名>/`（历史约定，便于和阅读计划一起提交）。
- 能在本仓库根目录执行 `node scripts/codemap.mjs`；脚本无第三方依赖。
- 先记录源码仓库的 **HEAD**（`git -C <源码仓库> rev-parse --short HEAD`）。codemap 锚定这个时刻，README 里要写。

## 2. 五步 SOP

### 第 1 步 · 摸底并定忽略清单

```bash
# 目录总数 / 含源码目录数（先知道工作量）
node scripts/codemap.mjs stats --src <源码仓库> [--ignore <前缀>]...

# 机器可读目录清单，用来分片和估算
node scripts/codemap.mjs manifest --src <源码仓库> --json > <临时目录>/manifest.json

git -C <源码仓库> rev-parse --short HEAD
```

看一遍 `manifest` 输出里的目录名，把**噪声目录**加进 `--ignore`：

- 第三方/生成物：`vendor`、`third_party`、`node_modules`、`dist`、`generated`；
- 静态资源：`assets`、`public`、`screenshots`、图标/图片目录；
- 存档/夹具：`testdata` 里的大块历史快照、`sessions`、脱敏样本。

判断标准只有一条：**这个目录里的文件读了对理解系统结构没有增量**。拿不准就保留（`--keep` 可在默认忽略规则下强行保留）。
忽略清单要原样写进产物 README，保证复跑一致。

### 第 2 步 · build：镜像目录树 + 生成 AUTO 段

```bash
node scripts/codemap.mjs build --src <源码仓库> --out expri/<仓库名> \
  --ignore third_party --ignore site/public          # 换成第 1 步定下的清单
```

产出结构：

```text
expri/<仓库名>/
  manifest.json                 每个目录一条：files / langs / upstream / downstream / configs / hasSource / filled
  root.codemap.txt              仓库根
  <dir>/<dir>.codemap.txt       每个目录一份（默认命名，可用 --name 改模板）
  <dir>/<subdir>/…              目录结构原样镜像
```

- 首次 build 时 AI 段是模板，含 `【待填】` 占位。
- **重跑 build 只重算 AUTO 段，已填的 AI 段原样保留**——这是增量维护的基础。
- 内置默认忽略：`.git`、`node_modules`、`dist`、`out`、`target`、`vendor`、`.venv`、`coverage`、`.idea`、`.vscode`、`.cache` 等（`--no-default-ignore` 可关掉）。
- 源码目录被删除后重跑 build **不会**清理旧 codemap，需要按新 manifest 手动删除，避免地图里留下幽灵目录。

### 第 3 步 · 分派 subagent 并发填 AI 段

**分片**：按顶层目录/子系统切，每片 30–60 个目录（约 15–25 个含源码目录）；一个目录**只能**分给一个 subagent（`fill` 会整段覆盖 AI，重复分派 = 后写覆盖前写）。

**每个 subagent 的固定契约**（照抄进 prompt）：

1. 只读：该目录的 `<目录名>.codemap.txt` 的 **AUTO 段**，以及目录内的主要源码文件（看文件头注释、包声明、导出符号、配置）；需要上下游语义时再顺着 AUTO 段给的路径读一两个相邻目录。
2. 只写 AI 段的四节，中文，不要改 AUTO 段、不要动别的目录：
   - `## 一句话定位`：这个目录是什么、**不做什么**（边界）；
   - `## 目录职责`：文件分组各自干什么，哪些是**关键旋钮**（配置、入口、对外接口）；
   - `## 上下游语义`：上游（它依赖谁）在本项目里扮演什么角色，下游（谁引用它）拿它做什么；
   - `## 阅读建议`：先读哪个文件、再读哪个、注意什么。
3. 不写：文件清单（AUTO 已有）、行号（会漂移）、源码原文摘抄；定位用**文件名/符号名**。
4. 输出：每个目录一个临时 md 文件（或一段可粘贴正文），**不要直接编辑 codemap 文件**。

**回写**（只用脚本，保证分段标记不被破坏）：

```bash
node scripts/codemap.mjs fill --out expri/<仓库名> --dir internal/plugin,internal/pluginrt \
  --text <临时目录>/internal-plugin.md
# 根目录写 --dir .
```

并发建议 5–8 个 subagent；每片完成后立即回写并跑一次 `check`，不要等全部写完再排错。

### 第 4 步 · 收口校验

```bash
# 1) 重跑 build：刷新 AUTO 与 manifest（AI 段保留），让 manifest.filled 变成真实值
node scripts/codemap.mjs build --src <源码仓库> --out expri/<仓库名> --ignore ...

# 2) 严格检查：分段完整 + 所有含源码目录的 AI 段已填
node scripts/codemap.mjs check --out expri/<仓库名> --strict

# 3) 若改过 scripts/codemap.mjs 或测试，跑本仓库全量验证
npm run verify
```

- `check` 不带 `--strict` 只查结构与分段；`--strict` 才把「含源码但 AI 段仍是【待填】」列为问题。
- 目测抽 3 份：最大的源码目录、一个纯资源目录、仓库根——看四节是否像人话、是否复述了 AUTO 段。

### 第 5 步 · 交付

1. 写 `expri/<仓库名>/README.md`：源仓库地址与 HEAD、忽略清单、覆盖范围（目录数/源码目录数）、怎么重建（build / fill / check 三条命令）、定位约定（符号名优先于行号）。
2. 提交（不 bump version、不打 tag）：codemap 产物 + 脚本 + 测试 + `docs/codemap.md`（若同步更新）一起进一个 commit，说明里写清目录数、源码目录数、并发方式、校验结果。
3. 需要把结果登记进文档库时，按 nx-kv 的 ref 流程挂到本仓库（`docs ref add --owner repo --repo vs-read-repo`），正文即本文。

## 3. AI 段写作标准（rubric）

| 小节 | 必须回答 | 不合格信号 |
| --- | --- | --- |
| 一句话定位 | 是什么 + 边界（不负责什么） | 「本目录包含若干文件」这类空话 |
| 目录职责 | 文件分组 + 关键旋钮（配置/入口/接口） | 照抄 AUTO 的文件清单表 |
| 上下游语义 | 上游角色 + 下游用途（不是只列目录名） | 只把 AUTO 的 upstream/downstream 抄一遍 |
| 阅读建议 | 首读文件 + 阅读顺序 + 陷阱 | 「建议从第一个文件开始读」 |

长度 4–12 行为宜；能一句话说清就不要展开；资源/testdata 目录允许更短（说清「是什么的夹具/什么资源」即可）。

## 4. 验收清单

- [ ] `stats`/`manifest` 的目录数、含源码目录数已记入 `expri/<仓库名>/README.md`
- [ ] 每个目录恰有一份 `<目录名>.codemap.txt`；根目录是 `root.codemap.txt`
- [ ] 每份都含 `<!-- AUTO:BEGIN/END -->` 与 `<!-- AI:BEGIN/END -->` 且顺序正确
- [ ] `check --strict` 输出「问题 0 个」
- [ ] 重跑 build 后 `manifest.json` 中 `hasSource: true` 的条目全部 `filled: true`
- [ ] 忽略清单只含噪声目录，且与 README 一致
- [ ] 分片互不重叠；每片写完后 `check` 通过
- [ ] README 记录了源码 HEAD 与三条重建命令

## 5. 已知坑

1. **`manifest.filled` 是 build 时刻的快照**。`fill` 不会更新 manifest：magpie 首跑产物就是 manifest 05:56 生成、AI 段 06:08 才写完，manifest 里 366 条全是 `filled: false`（文件其实是填好的）。分派剩余目录前必须**先重跑 build 再读 manifest**；判断完成度以 `check --strict` 为准。
2. **AI 段含 `【待填】` 即视为未填**（`filled: false`）。subagent 写正文时不要把占位符留在里面。
3. **`fill` 整段覆盖 AI**，一个目录只能有一个 owner；分片重复 = 静默覆盖。
4. **`fill` 依赖分段标记**。手改 codemap 破坏 `AUTO/AI` 标记后，`fill` 会报「文件分段损坏」并退出，不会静默写坏。
5. **`--dir` 是镜像目录的相对路径**（如 `internal/plugin`），不是源码绝对路径；仓库根写 `.`，可逗号分隔多个。
6. **忽略规则**：无 `*` 视为路径前缀，含 `*` 按段通配；`--keep` **优先于任何忽略规则**（含默认清单与显式 `--ignore`）。符号链接目录不会进入地图（避免成环）。
7. **源码 HEAD 会漂移**：README 记 HEAD，文档里用符号名/文件名定位（与本仓库 `@file` 定位器同一思路），少写行号。
8. **删除的目录不会被 build 清理**：重建前对比新旧 manifest，手动删除多余镜像目录。
9. **构建耗时与仓库体积成正比**：大仓库 `stats`/`build` 可能数分钟，优先用 `--ignore` 砍掉大块噪声再跑。

## 6. 首跑案例：magpie

| 项 | 值 |
| --- | --- |
| 源码仓库 | `D:\a_other\nxkvrepo\magpie`（Yetone/magpie，Go + JS） |
| 锚定 HEAD | `6e7acb5ee` |
| 目录数 / 含源码目录数 | 366 / 210 |
| 忽略清单 | `third_party`、`site/public`、`internal/sessions`、`internal/gui/assets`、`internal/gui/testdata` |
| 填写方式 | 7 个 subagent 分片并发，按 AUTO 段 + 文件头撰写四节 |
| 校验 | `check --strict` 0 问题（366/366 有 AI 段） |
| 产物提交 | `f1806ef` feat(codemap): magpie 目录级语义地图——366 份 codemap + 生成脚本 |

这次首跑暴露的唯一口径问题是坑 1（manifest.filled 过期），标准流程已把「fill 后重跑 build」写进第 4 步。

## 7. 任务 #16 原文 → SOP 动作对照

| 原始要求 | 落在哪 |
| --- | --- |
| 脚本快速提取所有目录结构，生成相同的目录结构 | 第 2 步 `build`（镜像目录树） |
| 每个目录生成一个 txt 文件 | 第 2 步产物 `<目录名>.codemap.txt`（`--name` 可改） |
| 用精准语言描述该目录文件的作用与关键配置（中文） | 第 3 步 + 第 3 节 rubric（职责/关键旋钮） |
| 这个包在项目中的上下游、依赖什么、被用在哪些地方 | AUTO 段「上游依赖 / 下游引用者」+ AI 段「上下游语义」 |
| 语义化定位 codemap | 整篇（AUTO 事实 + AI 语义） |
| 输出到 `expri`，给 magpie 生成 | 第 2 步 `--out expri/magpie`；案例见第 6 节 |
| 不需要特别精准，多派 subagent 并发负责不同目录 | 第 3 步分片规则（每片 30–60 目录、5–8 并发） |

## 8. 脚本坐标（本仓库）

@file scripts/codemap.mjs @regex "function cmdBuild"
@file scripts/codemap.mjs @regex "function cmdFill"
@file scripts/codemap.mjs @regex "function cmdCheck"
@file test/codemap.test.ts @regex "test\('build 镜像源码目录"
@note `build` 负责镜像与 AUTO、`fill` 只写 AI 段、`check --strict` 是完成度判据；三者就是这条 SOP 的执行面。
@learn 把一次性任务沉淀成 SOP 的关键是：可复跑的命令、可判定的验收、以及把踩过的坑写进流程而不是留在记忆里。
