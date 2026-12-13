/** VSR DSL 规范：既是给 AI 的语法说明，也是 README 里的同一份定义。 */
export const DSL_SPEC = `## VSR DSL 语法（必须严格遵守）

文档是 Markdown + 少量行首指令。行首指令只能出现在行首，格式为 \`@关键字 载荷\`。

| 指令 | 含义 | 示例 |
| --- | --- | --- |
| \`@file\` | 定位到工作区里的文件与行号 | \`@file src/core/parse.ts 12-40\` |
| \`@file\` 定位器 | 行号会漂移时按内容定位（打开时算行号） | \`@file src/a.ts @class Foo\`、\`@file src/a.ts @regex "func \\w+Handle"\`、\`@file src/a.ts @text "unique snippet"\` |
| \`@note\` | 这一步要记住的要点 | \`@note 这里是唯一的调度入口\` |
| \`@learn\` | 这一步能学到什么（可省略） | \`@learn Go 的接口是隐式实现的\` |
| \`@habit\` | 这一步可以养成什么习惯（可省略） | \`@habit 先读测试再看实现\` |
| \`@tag\` | 自由标签 | \`@tag 性能\` |
| \`@status\` | 状态标记 | \`@status answered\` |
| \`@ask\` / \`@answer\` | 旧版批注指令：仍能解析，但新计划不要再写 | — |

行号写法有三种等价形式：\`src/a.ts:12\`、\`src/a.ts 12\`、\`src/a.ts 12-40\`，也支持 \`@file path=src/a.ts line=12-40\`。

行号会漂移时，可以改用**按内容定位**（打开时再算行号，上游代码挪几行也不失效）：

- \`@file src/a.ts @class Foo\`：类 / 结构体 / 接口 / 枚举的整个块；同名多处时写 \`@class Foo 120\` 从第 120 行往后找。
- \`@file src/a.ts @regex "func \\w+Handle"\`：正则命中的那一行；加 \`block\` 扩到花括号块。
- \`@file src/a.ts @text "a globally unique snippet"\`：一段全局唯一的代码片段，可跨行。

结构约定：

- 一级标题是文档标题；二级标题（\`## 1. 标题\`）是一个**步骤**，序号即顺序。
- 一个步骤里可以出现多个 \`@file\`，表示这一步要读这几处。
- 不认识的行首指令按普通正文处理。`;

interface PlanPromptOpts {
  repoName: string;
  fileList: string[];
  extra?: string;
  maxFiles?: number;
}

/** 计划提示词共用的开头与输出要求（「直接规划」与「带问题规划」只差中间一段） */
function planPromptBody(opts: PlanPromptOpts, task: string): string {
  const files = opts.fileList.slice(0, opts.maxFiles ?? 400);
  const truncated = opts.fileList.length > files.length ? `\n（其余 ${opts.fileList.length - files.length} 个文件已省略）` : '';
  return `${task}

仓库：${opts.repoName}

仓库文件清单：
${files.join('\n')}${truncated}

输出要求：
- 严格使用下面的 Markdown + VSR DSL 格式，不要输出解释性文字、不要用代码块包裹。
- 步骤数量控制在 8-15 个，每步聚焦一个主题，不要贪多。
- 每步至少一个 \`@file\`。行号可能漂移时，优先用定位器 \`@class Foo\` / \`@regex "…"\` / \`@text "唯一片段"\`，
  打开时会按内容重新算行号；确定不会变的位置再写行号。
- 每步写一条 \`@note\` 说明"这处为什么值得先读"。
- 每步**尽量**写一条 \`@learn\`（这一步能学到什么）和一条 \`@habit\`（可以养成什么阅读习惯）；
  它们用来生成「增强阅读文档」，读者也会自己补充。
- **不要写 \`@ask\` / \`@answer\`**：新计划只排阅读顺序，需要讲解就写成正文段落。

${DSL_SPEC}

输出示例：
---
vsr: 1
kind: plan
id: ${opts.repoName}-onboarding
title: ${opts.repoName} 阅读顺序
---

# ${opts.repoName} 阅读顺序

## 1. 快速上手

@file README.md 1-60
@note 先建立整体印象：项目解决什么问题、怎么跑起来。
@learn 读大型项目先看入口与构建方式，而不是一头扎进核心目录。
@habit 每读一个新仓库，先把 README 与 main 跑通再读实现。

## 2. 核心入口

@file src/main.go @class Server
@note 主流程从这里开始；类名定位，代码上下挪动也不失效。
@learn 先找「谁创建了谁」，再看单个函数。
@habit 读入口时顺手画出对象生命周期。
${opts.extra ? `\n额外要求：\n${opts.extra}\n` : ''}`;
}

export function planPrompt(opts: PlanPromptOpts): string {
  return planPromptBody(
    opts,
    `你是一位资深技术导师，要帮我制定一个「大型开源项目的阅读顺序」。

请你先在心里排出一个由浅入深的阅读顺序（从"怎么跑起来"到"核心抽象"到"关键实现"），然后输出阅读计划。`,
  );
}

/**
 * 带问题的阅读计划：读者有一个具体问题，让 AI 用「一份完整阅读计划」来回答它。
 * 这是提问的唯一出口——不再有「批注 → 回填」那条链。
 */
export function questionPrompt(opts: PlanPromptOpts & { question: string }): string {
  return planPromptBody(
    opts,
    `你是一位资深技术导师。我有一个关于这个仓库的具体问题，请你**用一份完整的阅读计划来回答它**：
把「要弄懂这个问题，应该按什么顺序读哪些代码」排成一条路线，读者照着读完就能自己得出答案。

我的问题：${opts.question.trim()}

计划要求：每一步都要直接服务于这个问题；读完最后一步，问题应当被回答清楚。`,
  );
}
