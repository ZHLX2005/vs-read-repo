/** 导出：去掉 front-matter，把指令行转成人类可读的纯 Markdown */

const DIRECTIVE_RE = /^[ \t]*@(file|ask|answer|note|tag|status|learn|habit)[ \t]*(.*)$/;

const PREFIX: Record<string, string> = {
  file: '📄',
  ask: '❓',
  answer: '💬',
  note: '📝',
  tag: '•',
  status: '•',
  learn: '🎓',
  habit: '🔁',
};

export function toPlainMarkdown(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inFrontMatter = false;
  let frontMatterDone = false;
  for (const line of lines) {
    if (!frontMatterDone && line.trim() === '---') {
      if (inFrontMatter) {
        frontMatterDone = true;
        continue;
      }
      inFrontMatter = true;
      continue;
    }
    if (inFrontMatter && !frontMatterDone) continue;
    const m = DIRECTIVE_RE.exec(line);
    if (m) {
      out.push(`${PREFIX[m[1]] ?? '•'} ${m[2]}`);
      continue;
    }
    out.push(line);
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}
