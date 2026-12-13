import type { SourceLocation, VsrDocument } from './types.ts';

export interface ContextDoc {
  /** 相对工作区根目录的 posix 路径 */
  relPath: string;
  /** 原始文本（含 front-matter） */
  text: string;
  doc: VsrDocument;
}

export interface OpenQuestion {
  docRelPath: string;
  /** 在该文档二级小节中的序号，0 基 */
  sectionIndex: number;
  sectionTitle: string;
  question: string;
  location?: SourceLocation;
}

/** 找出每个二级小节中尚未回答的 @ask（只看 notes：AI 生成的阅读批注不算我的提问） */
export function collectOpenQuestions(docs: ContextDoc[]): OpenQuestion[] {
  const out: OpenQuestion[] = [];
  for (const { relPath, doc } of docs) {
    if (doc.kind !== 'notes') continue;
    const sections = doc.sections.filter((s) => s.level >= 2);
    sections.forEach((section, sectionIndex) => {
      // 条目里的 @file 决定这条提问对应的代码位置
      const entryLoc = section.directives.find((d) => d.kind === 'file')?.location;
      let pending: { text: string; location?: SourceLocation } | null = null;
      for (const dir of section.directives) {
        if (dir.kind === 'ask') {
          pending = { text: dir.text, location: dir.location ?? entryLoc };
        } else if (dir.kind === 'answer' && pending) {
          pending = null;
        }
      }
      if (pending) {
        out.push({
          docRelPath: relPath,
          sectionIndex,
          sectionTitle: section.title,
          question: pending.text,
          location: pending.location,
        });
      }
    });
  }
  return out;
}

/** 把整个阅读仓库拼成一份可以直接喂给 AI 的上下文 */
export function buildAiContext(docs: ContextDoc[]): string {
  const parts: string[] = [
    '# 阅读仓库上下文',
    '',
    '下面是我在阅读一个开源项目时留下的记录（阅读计划 + 批注提问）。文件内容全部是 Markdown + VSR DSL 指令。',
    '',
  ];
  for (const { relPath, text } of docs) {
    parts.push(`---`, '', `<!-- source: ${relPath} -->`, '', text.trim(), '');
  }
  const open = collectOpenQuestions(docs);
  if (open.length) {
    parts.push('', '# 待回答的问题（按提问顺序）', '');
    open.forEach((q, i) => {
      const loc = q.location ? ` @file ${q.location.path}${q.location.start ? `:${q.location.start}` : ''}` : '';
      parts.push(`${i + 1}. ${q.question}  [来源: ${q.docRelPath}${loc}]`);
    });
  }
  return parts.join('\n');
}

/** 只给未回答的问题（附最小上下文） */
export function buildOpenQuestionContext(docs: ContextDoc[]): string {
  const open = collectOpenQuestions(docs);
  const parts = [
    '# 阅读提问清单',
    '',
    '我在读一个开源项目时按顺序提出了下面这些问题。请逐条回答，答案要落到具体文件与行号。',
    '',
  ];
  open.forEach((q, i) => {
    const loc = q.location ? ` @file ${q.location.path}${q.location.start ? `:${q.location.start}` : ''}` : '';
    parts.push(`${i + 1}. ${q.question}  [来源: ${q.docRelPath}${loc}]`);
  });
  parts.push('', '## 相关记录', '');
  for (const { relPath, text } of docs) {
    parts.push(`<!-- source: ${relPath} -->`, text.trim(), '');
  }
  return parts.join('\n');
}
