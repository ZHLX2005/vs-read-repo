import type { SourceLocation } from './types.ts';
import { normalizePath, parseDocument } from './parse.ts';

export interface NewEntry {
  /** 展示用标题，通常是 "path:line" */
  title: string;
  location?: SourceLocation;
  question?: string;
  note?: string;
  answer?: string;
  timestamp?: string;
}

function locSuffix(loc?: SourceLocation): string {
  if (!loc) return '';
  if (loc.start === undefined) return '';
  return loc.end && loc.end !== loc.start ? `:${loc.start}-${loc.end}` : `:${loc.start}`;
}

export function formatLocation(loc: SourceLocation): string {
  return `${normalizePath(loc.path)}${locSuffix(loc)}`;
}

function frontMatter(lines: (string | undefined)[], kind: 'plan' | 'notes', meta: { id: string; title: string; date?: string }): string {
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
@ask 这个仓库的最小可运行路径是什么？

## 2. 核心入口

@file src/index.ts 1-60
@note 从这里进入主干流程。
`;
}

/** 新建批注文档骨架 */
export function notesTemplate(meta: { id: string; title: string; date?: string }): string {
  return `${frontMatter([], 'notes', meta)}
# ${meta.title}

> 每条批注一个 \`##\` 小节，顺序即提问顺序。\`@ask\` 是问题，\`@answer\` 是 AI 或人工的回答。
`;
}

function nextEntryOrder(text: string): number {
  const doc = parseDocument(text);
  const orders = doc.sections.filter((s) => s.level >= 2).map((s) => s.order ?? 0);
  return orders.length ? Math.max(...orders) + 1 : 1;
}

/** 往批注文档尾部追加一条新批注（小节） */
export function appendEntry(text: string, entry: NewEntry): string {
  const order = nextEntryOrder(text);
  const stamp = entry.timestamp ? ` · ${entry.timestamp}` : '';
  const lines: string[] = ['', `## ${order}. ${entry.title}${stamp}`];
  if (entry.location) lines.push(`@file ${formatLocation(entry.location)}`);
  if (entry.note) lines.push(`@note ${entry.note.replace(/\n/g, ' ')}`);
  if (entry.question) lines.push(`@ask ${entry.question.replace(/\n/g, ' ')}`);
  if (entry.answer) lines.push(`@answer ${entry.answer.replace(/\n/g, ' ')}`);
  const body = text.endsWith('\n') ? text : `${text}\n`;
  return `${body}${lines.join('\n')}\n`;
}

/**
 * 给第 index 个二级小节回填答案。
 * index 是小节在文档中的序号（0 基，对应解析出来的 level>=2 小节顺序）。
 */
export function appendAnswer(text: string, index: number, answer: string): string {
  const lines = text.split(/\r?\n/);
  const doc = parseDocument(text);
  const targets = doc.sections.filter((s) => s.level >= 2);
  const target = targets[index];
  if (!target) throw new Error(`找不到第 ${index + 1} 条批注`);

  const bodyStart = target.line;
  let insertAt = lines.length;
  for (let i = bodyStart; i < lines.length; i += 1) {
    if (/^[ \t]{0,3}#{1,6}[ \t]+/.test(lines[i])) {
      insertAt = i;
      break;
    }
  }
  const answerLines = answer
    .split(/\r?\n/)
    .map((l, idx) => (idx === 0 ? `@answer ${l}` : `  ${l}`));
  lines.splice(insertAt, 0, ...answerLines);
  return lines.join('\n');
}

/** 导入外部（AI 生成）内容：缺 front-matter 就补一份 */
export function ensureFrontMatter(text: string, meta: { id: string; title: string; kind: 'plan' | 'notes'; date?: string }): string {
  if (/^\s*---\s*\r?\n/.test(text)) return text;
  return `${frontMatter([], meta.kind, meta)}\n${text}`;
}

/**
 * 导入阅读计划时清掉 AI 自己写的提问/回答：
 * 提问与批注由读者自己维护，AI 只负责排顺序。返回清理后的文本与被删掉的行数。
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
