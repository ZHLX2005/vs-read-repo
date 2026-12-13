/** VSR DSL 规范：既是给 AI 的语法说明，也是 README 里的同一份定义。 */
export const DSL_SPEC = `## VSR DSL 语法（必须严格遵守）

文档是 Markdown + 少量行首指令。行首指令只能出现在行首，格式为 \`@关键字 载荷\`。

| 指令 | 含义 | 示例 |
| --- | --- | --- |
| \`@file\` | 定位到工作区里的文件与行号 | \`@file src/core/parse.ts 12-40\` |
| \`@note\` | 这一步要记住的要点 | \`@note 这里是唯一的调度入口\` |
| \`@learn\` | 这一步能学到什么（可省略） | \`@learn Go 的接口是隐式实现的\` |
| \`@habit\` | 这一步可以养成什么习惯（可省略） | \`@habit 先读测试再看实现\` |
| \`@ask\` | 读者提出的问题（由读者自己维护，AI 不要生成） | \`@ask 这个重试次数从哪来？\` |
| \`@answer\` | 读者/AI 对提问的回答（由读者维护） | \`@answer 来自配置项 retry.max\` |
| \`@tag\` | 自由标签 | \`@tag 性能\` |
| \`@status\` | 状态标记 | \`@status answered\` |

行号写法有三种等价形式：\`src/a.ts:12\`、\`src/a.ts 12\`、\`src/a.ts 12-40\`，也支持 \`@file path=src/a.ts line=12-40\`。

结构约定：

- 一级标题是文档标题；二级标题（\`## 1. 标题\`）是一个**步骤 / 一条批注**，序号即顺序。
- 一个步骤里可以出现多个 \`@file\`，表示这一步要读这几处。
- \`@ask\` 与 \`@answer\` 成对出现：提问在前，回答在后。
- 不认识的行首指令按普通正文处理。`;

export function planPrompt(opts: {
  repoName: string;
  fileList: string[];
  extra?: string;
  maxFiles?: number;
}): string {
  const files = opts.fileList.slice(0, opts.maxFiles ?? 400);
  const truncated = opts.fileList.length > files.length ? `\n（其余 ${opts.fileList.length - files.length} 个文件已省略）` : '';
  return `你是一位资深技术导师，要帮我制定一个「大型开源项目的阅读顺序」。

仓库：${opts.repoName}

仓库文件清单：
${files.join('\n')}${truncated}

请你先在心里排出一个由浅入深的阅读顺序（从"怎么跑起来"到"核心抽象"到"关键实现"），然后输出阅读计划。

输出要求：
- 严格使用下面的 Markdown + VSR DSL 格式，不要输出解释性文字、不要用代码块包裹。
- 步骤数量控制在 8-15 个，每步聚焦一个主题，不要贪多。
- 每步至少一个 \`@file\`，行号要尽量精确到关键函数/类的范围。
- 每步写一条 \`@note\` 说明"这处为什么值得先读"。
- 每步**尽量**写一条 \`@learn\`（这一步能学到什么）和一条 \`@habit\`（可以养成什么阅读习惯）；
  它们用来生成「增强阅读文档」，读者也会自己补充。
- **不要写 \`@ask\` / \`@answer\`**：提问和批注由读者自己维护，你只负责排阅读顺序。
- 如果确实有需要展开讲解的内容，写成正文段落即可，不要以提问形式出现。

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
${opts.extra ? `\n额外要求：\n${opts.extra}\n` : ''}`;
}

export function answerPrompt(opts: { questions: string[]; context: string }): string {
  return `下面是某个开源项目的阅读记录，里面有我提出的问题（按提问顺序排列）和相关文件位置。

${opts.context}

请回答下面每一个问题，答案要具体、能落到文件与行号上；如果答案需要引用代码，请贴出关键片段并标明来源文件与行号。

问题清单：
${opts.questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}

回答格式：先按问题序号逐条回答，每条开头写 \`## <序号>. <问题>\`，然后写正文。最后不要重复问题清单。`;
}
