# magpie codemap

给 [`yetone/magpie`](https://github.com/yetone/magpie)（Go）生成的**目录级语义地图**。
源仓库：`D:\a_other\nxkvrepo\magpie`。生成工具：`scripts/codemap.mjs`。

## 是什么

这里把 magpie 的目录结构**镜像**过来，每个目录放一个 `<目录名>.codemap.txt`，分两段：

- `AUTO:BEGIN/END`：脚本自动算的事实 —— 文件清单（按文件头分组）、行数、导出符号、
  **上游依赖**（本目录 import 了谁）、**下游引用者**（谁 import 了本目录）、关键配置项。
  源码变了直接重跑 build 刷新，不会覆盖 AI 段。
- `AI:BEGIN/END`：中文解读 —— 这个目录在项目里干什么、上下游各自扮演什么角色、
  关键配置、先读哪个文件。由 AI 分目录并发填写，`build` 重算时原样保留。

`manifest.json` 是机器可读版：每个目录一条，含 `files / langs / upstream / downstream /
thirdParty / configs / filled`，供「哪个目录还没写」和分派任务用。

## 为什么

读一个大仓库时，AI 缺的不是代码，是「这个目录在项目里的位置」：它依赖谁、谁在用它、
哪些文件是关键旋钮。codemap 让 AI 先有坐标系，再进细节。

## 怎么重建

```bash
# 生成（AI 段保留）
node scripts/codemap.mjs build --src <magpie 仓库> --out expri/magpie \
  --ignore third_party --ignore site/public --ignore internal/sessions \
  --ignore internal/gui/assets --ignore internal/gui/testdata

# AI 段填写（不碰 AUTO 段）
node scripts/codemap.mjs fill --out expri/magpie --dir internal/plugin --text 说明.md

# 一致性检查（--strict 会报哪些含源码目录的 AI 段还没填）
node scripts/codemap.mjs check --out expri/magpie --strict
```

## 覆盖范围

跳过第三方资源/会话存档/静态图片等噪声目录；仓库根 + 365 个子目录，共 366 份 codemap，
AI 段全部填完（含 210 个源码目录 + 156 个文档/资源/testdata 目录）。
`node scripts/codemap.mjs check --out expri/magpie --strict` 报 0 问题。

magpie 迭代很快；本目录树锚定生成时刻的 HEAD（`6e7acb5ee`）。符号名用 `@class` 之类
定位器去源码里搜，比行号稳。
