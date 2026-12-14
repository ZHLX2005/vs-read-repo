# magpie · 阅读组

这个目录是 Read Repo 文档库里的一个**项目组**（组名 `magpie`），对应仓库
[`yetone/magpie`](https://github.com/yetone/magpie)（Go）。

组目录内部与内嵌的 `.vs-read-repo/` 同构：

```
magpie/
  plans/*.md       阅读计划（有序步骤，@file 指向 magpie 仓库里的代码位置）
  readings/*.md    配套的源码解析（旧版目录：仍读入 AI 上下文，侧栏不再单独成树）
  export/*.md      生成的「完整阅读流程」等派生文档（不参与列表）
```

## 怎么读

1. 用 VS Code 打开 magpie 仓库（工作区名 `magpie` 与组名相同，插件会自动绑定）；
2. 命令面板 → 「Read Repo: 选择文档库目录」，选本仓库的 `docs` 目录
   （选择只记在 magpie 工作区，重开仍在，不影响别的仓库）；
3. 侧栏只有一棵「阅读计划」树：展开步骤按顺序点着跳，每份计划右侧的 📖 按钮生成「完整阅读流程」。

## 四个主题

只回答三类问题：**跨语言和插件中心到底有几层**、**Go 导入了哪些包**、**运行时提供了什么**、
**一次请求里哪些是加载时就处理好的**。

| 主题 | 计划 | 源码解析 |
| --- | --- | --- |
| **插件中心与跨语言边界**：内置插件 / 社区插件 / moejs / UI 插件四层，各自的信任级别与失败半径 | [`plans/01-plugin-center.md`](plans/01-plugin-center.md) | [`readings/01-plugin-center.md`](readings/01-plugin-center.md) |
| **Go 依赖**：29 个直接依赖逐个说清「提供什么对象 / 本质是什么 / magpie 用在哪」 | [`plans/02-go-packages.md`](plans/02-go-packages.md) | [`readings/02-go-packages.md`](readings/02-go-packages.md) |
| **运行时提供了什么**：四个 Core 服务、五个网关扩展点、PluginInput、moejs 全局、window.magpie、iframe 权限 | [`plans/03-runtime-surface.md`](plans/03-runtime-surface.md) | [`readings/03-runtime-surface.md`](readings/03-runtime-surface.md) |
| **一次请求的完整生命周期**：加载期只做注册与接线，编译/起进程/读文件全部推迟到第一次用到 | [`plans/04-one-request.md`](plans/04-one-request.md) | [`readings/04-one-request.md`](readings/04-one-request.md) |

## 一句话结论

- **「插件」在 magpie 里是四层东西**：内置插件（编译进二进制）、社区插件（Bun 子进程）、
  moejs（进程内的纯 Go JS 引擎）、UI 插件（同作用域页面 / 沙箱 iframe）。它们没有统一基类，
  只有约定与协议。
- **没有操作系统级沙箱**。社区插件以当前用户身份跑在普通子进程里；真正存在的是一套
  「影响半径约束」（进程树、协议上限、定期替换）。唯一名副其实的沙箱是插件页面 iframe。
- **加载期很轻**：14 个 `init` 注册 Manifest → `Settle`/`Refresh` → 执行每个开着的 `Apply`
  → 网关接线。Bun 下载、JS 编译、子进程启动全部在「第一次需要」时发生。

## 生成「完整阅读流程」

侧栏「阅读计划」里每份计划那一行右侧有一个 📖 按钮：点它会把这份计划展开成一份
`export/<id>-flow.md`，包含路线总览表、每一步的「读这些 / 为什么先读 / 能学到什么 /
可以养成什么习惯」以及自检勾选框。

所有 `@file` 路径都相对 magpie 仓库根目录，四篇文档的行号统一锚定 HEAD `6a9b0c26`，
可以互换；magpie 迭代快，对不上时用 `@note` 里的符号名去搜。核对命令：

```bash
node scripts/line-ref.mjs --check --dir docs/magpie/plans --dir docs/magpie/readings --root <magpie 仓库>
```

## 旧文档去哪了

上一版按「一个追问一篇」拆成了九组（插件系统、UI 后端、host.js、沙箱、Bun、startOn、
host.js 与 host.go、前端框架、moejs）。内容仍然有效，但同一个问题要在三四个文件里找答案。
现在按用户真正问的三类问题重组成四篇，旧文件在 git 历史里（`f6d1870` 及更早）可随时取回。
