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
      host-starton.md
      host-js-go.md
      ui-framework-go.md
      moejs.md
    readings/             ← 配套的源码解析（旧版目录：仍读入 AI 上下文，侧栏不再单独成树）
      plugin-system.md
      ui-backend.md
      host-js.md
      host-sandbox.md
      bun-runtime.md
      host-starton.md
      host-js-go.md
      ui-framework-go.md
      moejs.md
    export/               ← 生成的「完整阅读流程」等派生文档（不参与列表）
  other-repo/
    plans/
```

侧栏只有「阅读计划」一棵树：计划是主角，按顺序点着跳，每份计划都能展开成
「完整阅读流程」。`readings/` 是上一版留下的目录，里面的源码解析不会被删除，
也会一起进 AI 上下文，只是不再单独成树。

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
