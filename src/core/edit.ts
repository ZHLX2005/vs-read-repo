import { parseDocument } from './parse.ts';

function frontMatter(lines: (string | undefined)[], kind: 'plan', meta: { id: string; title: string; date?: string }): string {
  const body = [
    '---',
    'vsr: 1',
    `kind: ${kind}`,
    `id: ${meta.id}`,
    `title: ${meta.title}`,
    ...(meta.date ? [`created: ${meta.date}`] : []),
    '---',
    '',
  ];
  for (const l of lines) if (l !== undefined) body.push(l);
  return body.join('\n');
}

/** 新建阅读计划骨架 */
export function planTemplate(meta: { id: string; title: string; repo?: string; date?: string }): string {
  const fm = frontMatter(
    meta.repo ? [`repo: ${meta.repo}`] : [],
    'plan',
    meta,
  );

  return `${fm}
# ${meta.title}

> 顺序阅读：按下面的小节从上到下。每一节用 \`@file\` 指出该读的文件与行号。

## 1. 先读哪里

@file README.md 1-40
@note 说明这个仓库解决什么问题、怎么跑起来。
@learn 读大型项目先看入口与构建方式，而不是一头扎进核心目录。
@habit 每读一个新仓库，先把 README 与 main 跑通再读实现。

## 2. 核心入口

@file src/index.ts @class App
@note 从这里进入主干流程；用类名定位，代码挪动也不失效。
`;
}

/** 导入外部（AI 生成）内容：缺 front-matter 就补一份 */
export function ensureFrontMatter(text: string, meta: { id: string; title: string; kind: 'plan'; date?: string }): string {
  if (/^\s*---\s*\r?\n/.test(text)) return text;
  return `${frontMatter([], meta.kind, meta)}\n${text}`;
}

/**
 * 导入阅读计划时清掉 AI 自己写的提问/回答：
 * 新计划只排阅读顺序，需要讲解就写正文。返回清理后的文本与被删掉的行数。
 * 只删整行指令（含其缩进续行），正文里提到 @ask 不受影响。
 */
export function stripAiQuestions(text: string): { text: string; removed: number } {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let removed = 0;
  let dropping = false;
  for (const line of lines) {
    const m = /^[ \t]*@(ask|answer)\b/.exec(line);
    if (m) {
      dropping = true;
      removed += 1;
      continue;
    }
    // 被删指令的缩进续行一起删掉
    if (dropping && /^[ \t]{2,}\S/.test(line)) {
      removed += 1;
      continue;
    }
    dropping = false;
    out.push(line);
  }
  return { text: out.join('\n'), removed };
}

/** 校验导入内容：统计可识别的指令 */
export function validateDoc(text: string): { ok: boolean; steps: number; locations: number; questions: number; problems: string[] } {
  const doc = parseDocument(text);
  const problems: string[] = [];
  if (!doc.sections.some((s) => s.level >= 2 && s.title)) problems.push('没有找到任何 `##` 步骤小节');
  for (const loc of doc.locations) {
    if (!loc.location?.path) problems.push('存在无法解析的 @file 指令');
  }
  return {
    ok: problems.length === 0,
    steps: doc.sections.filter((s) => s.level >= 2).length,
    locations: doc.locations.length,
    questions: doc.questions.length,
    problems,
  };
}
