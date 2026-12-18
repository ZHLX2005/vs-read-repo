# codemap · 给 magpie 生成目录级语义地图

功能脚本：`scripts/codemap.mjs`。产出：`expri/magpie/`（目录镜像 + AI 解读）。

要从零给另一个仓库跑一遍，按流程走：`docs/codemap-sop.md`（五步 SOP + 验收清单 + 已知坑）。

## 一条命令生成

```bash
node scripts/codemap.mjs build --src <magpie 仓库> --out expri/magpie \
  --ignore third_party --ignore site/public --ignore internal/sessions \
  --ignore internal/gui/assets --ignore internal/gui/testdata
```

输出结构镜像源仓库：

```text
expri/magpie/
  README.md                 本目录说明
  manifest.json             每个目录一条：files / langs / upstream / downstream / configs
  root.codemap.txt          仓库根
  <dir>/<dir>.codemap.txt   每个目录一份，分 AUTO / AI 两段
  <dir>/<subdir>/…          目录结构原样复制
```

## codemap 文件长什么样

每份 `<目录名>.codemap.txt` 分两段，边界是显式标记：

- `<!-- AUTO:BEGIN/END -->`：脚本算的事实 —— 文件清单（按文件名前缀合并）、导出符号、
  **上游依赖**（本目录 import 了谁，附真实 import path）、**下游引用者**（谁 import 了本目录）、
  关键配置（`go.mod` 的 module/依赖、`package.json` 的 scripts/deps、`Makefile` 的 target、
  `Dockerfile` 的 FROM/CMD、`tsconfig` 的 compilerOptions、yaml 顶层键等）。
- `<!-- AI:BEGIN/END -->`：中文解读 —— 一句话定位 / 目录职责 / 上下游语义 / 阅读建议。
  AI 用 `fill` 命令写入；`build` 重跑时只重算 AUTO 段，AI 段原样保留。

## 填 AI 段（给 AI / subagent 用）

```bash
node scripts/codemap.mjs fill --out expri/magpie --dir internal/plugin,internal/pluginrt \
  --text D:\Temp\my-notes.md
# 或者直接给正文
node scripts/codemap.mjs fill --out expri/magpie --dir internal/plugin --body "## 一句话定位…"
```

`--dir` 可接多个目录（逗号分隔）。只允许写 AI 段；脚本会校验分段标记，损坏的文件会报错而不是静默覆盖。

## 检查与状态

```bash
node scripts/codemap.mjs check --out expri/magpie           # 结构/分段完整性
node scripts/codemap.mjs check --out expri/magpie --strict  # 额外列出仍未填的源码目录
node scripts/codemap.mjs manifest --src <magpie 仓库> --json # 机器可读清单
node scripts/codemap.mjs stats --src <magpie 仓库>          # 目录/源码目录计数
```

`manifest.json` 里每条的 `hasSource` / `filled` 字段可以直接拿来分派「还剩哪些目录没人写」。

## 为什么这么做

读大仓库时 AI 不缺代码，缺的是**坐标系**：这个目录依赖谁、谁在用它、哪些文件是关键旋钮。
codemap 先给地图再给细节；AUTO 段可重算保证了源码迭代后不过期，AI 段人工/AI 撰写保证语义准确。

magpie 迭代快；本目录树锚定生成时的 HEAD。符号名比行号稳，定位用 `@class` / `@regex` 之类。
