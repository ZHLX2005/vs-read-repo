import type { VsrDocument } from './types.ts';

export interface ContextDoc {
  /** 相对工作区根目录的 posix 路径 */
  relPath: string;
  /** 原始文本（含 front-matter） */
  text: string;
  doc: VsrDocument;
}

/** 把整个阅读仓库拼成一份可以直接喂给 AI 的上下文 */
export function buildAiContext(docs: ContextDoc[]): string {
  const parts: string[] = [
    '# 阅读仓库上下文',
    '',
    '下面是我在读一个开源项目时留下的阅读计划（Markdown + VSR DSL 指令）。',
    '',
  ];
  for (const { relPath, text } of docs) {
    parts.push(`---`, '', `<!-- source: ${relPath} -->`, '', text.trim(), '');
  }
  return parts.join('\n');
}
