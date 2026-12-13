# magpie · 阅读组

这个目录是 Read Repo 文档库里的一个**项目组**（组名 `magpie`），对应仓库
[`yetone/magpie`](https://github.com/yetone/magpie)（Go）。组目录内部与内嵌的
`.vs-read-repo/` 同构：

```
magpie/
  plans/*.md       阅读计划（有序步骤，@file 指向 magpie 仓库里的代码位置）
  readings/*.md    阅读批注（AI 生成的源码解析）
  notes/*.md       我自己的批注与提问（插件不写这里）
```

## 怎么读

1. 用 VS Code 打开 magpie 仓库（工作区名 `magpie` 与组名相同，插件会自动绑定）；
2. 命令面板 → 「Read Repo: 选择文档库目录」，选本仓库的 `docs` 目录
   （选择只记在 magpie 工作区，重开仍在，不影响别的仓库）；
3. 侧栏三棵树：「阅读计划」按顺序点着跳，「阅读批注」看源码解析，
   「批注与提问」放你自己记的内容。

## 四个主题

| 主题 | 计划 | 阅读批注 |
| --- | --- | --- |
| 插件系统（内置插件 + 社区插件） | [`plans/plugin-system.md`](plans/plugin-system.md) | [`readings/plugin-system.md`](readings/plugin-system.md) |
| UI 与后端通讯（Wails + JSON API） | [`plans/ui-backend.md`](plans/ui-backend.md) | [`readings/ui-backend.md`](readings/ui-backend.md) |
| 社区插件宿主 host.js（Node.js / Bun 开发逻辑） | [`plans/host-js.md`](plans/host-js.md) | [`readings/host-js.md`](readings/host-js.md) |
| 插件宿主：沙箱、生命周期与起作用的点位 | [`plans/host-sandbox.md`](plans/host-sandbox.md) | [`readings/host-sandbox.md`](readings/host-sandbox.md) |

主题说明分别在 [`plugin-system.md`](plugin-system.md)、[`ui-backend.md`](ui-backend.md)、
[`host-js.md`](host-js.md) 与 [`host-sandbox.md`](host-sandbox.md)。

> 「沙箱」那一篇先给结论：magpie **没有**对插件代码做操作系统级沙箱，插件以当前用户身份
> 跑在普通 Bun 子进程里；它做的是「影响半径约束」——进程树、全局对象改写、协议上限、
> 定期替换。唯一名副其实的沙箱是插件页面 iframe，且不覆盖同一包的请求钩子。

## 生成「完整阅读流程」

侧栏「阅读计划」里每份计划那一行右侧有一个 📖 按钮：点它会把这份计划展开成一份
`export/<id>-flow.md`，包含路线总览表、每一步的「读这些 / 为什么先读 / 能学到什么 /
可以养成什么习惯」以及自检勾选框。计划里的 `@learn` / `@habit` 就是这两栏的来源；
没写也不会编造，只会提示「这一步还没写」。

所有 `@file` 路径都相对 magpie 仓库根目录，行号锚定 HEAD `3e5d6c01`；magpie 迭代快，
对不上时用 `@note` 里的符号名去搜。
