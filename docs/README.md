# Read Repo 文档库

这个目录是 **Read Repo** 的「文档库」：把多个项目的阅读计划集中放一处，
插件按**项目组**切换，而不是每个仓库各存一份。

## 布局

```
<文档库根目录>/
  magpie/                 ← 项目组（第一层每个目录就是一个组）
    plans/                ← 阅读计划（有序步骤，@file 指向代码位置）
      plugin-system.md
      ui-backend.md
      host-js.md
      host-sandbox.md
      bun-runtime.md
    readings/             ← 阅读批注：AI 生成的源码解析
      plugin-system.md
      ui-backend.md
      host-js.md
      host-sandbox.md
      bun-runtime.md
    notes/                ← 我自己的批注与提问（只有你手写的内容）
    export/               ← 生成的「完整阅读流程」等派生文档（不参与列表）
  other-repo/
    plans/
    readings/
    notes/
```

三个目录的分工是这次刻意分开的：

- `plans/` 放 AI 生成的阅读计划；
- `readings/` 放 AI 生成的源码解析（侧栏「阅读批注」树）；
- `notes/` **只放你自己记的批注和提问**（侧栏「批注与提问」树）；
- `export/` 放生成的派生文档（如「完整阅读流程」），不参与三棵树。

这样侧栏不会被 AI 写的东西塞满，你的提问和批注始终只有你自己维护的那几条。

## 怎么用

1. 命令面板 → 「Read Repo: 选择文档库目录」，选这个目录。
   选择**只记在当前工作区**（工作区状态里），重开窗口仍在，也不会影响你打开的其他仓库。
   想让配置随仓库提交，也可以在该仓库的 `.vscode/settings.json` 里写 `vsr.libraryDir`；
   想所有仓库共用一份文档库，就把 `vsr.libraryDir` 写进**用户设置**（全局生效）。
   优先级：工作区选择 > 工作区设置 > 用户（全局）设置。
2. 用 VS Code 打开要读的仓库（工作区名最好与组名一致，如 `magpie`），
   插件会自动绑定同名组；
3. 组名不一致、或有多个组时，点状态栏的组名 / 命令「Read Repo: 选择项目组」
   从列表里挑一个即可，不用手输。

组目录内部与内嵌的 `.vs-read-repo/` 完全同构，已有的计划可以直接搬进来。
