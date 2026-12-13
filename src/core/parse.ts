import { parse as parseYaml } from 'yaml';
import type { Directive, DirectiveKind, DocKind, Section, SourceLocation, VsrDocument } from './types.ts';

const DIRECTIVE_RE = /^[ \t]*@([a-zA-Z][a-zA-Z0-9_-]*)[ \t]*(.*)$/;
const HEADING_RE = /^[ \t]{0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const KNOWN_KINDS: DirectiveKind[] = ['file', 'ask', 'answer', 'note', 'tag', 'status', 'learn', 'habit'];

/** `@ask`/`@answer`/`@note`/`@learn`/`@habit` 之后缩进 2 空格以上的行算载荷续行 */
const CONTINUATION_RE = /^[ \t]{2,}\S/;

export function splitFrontMatter(text: string): { frontMatterRaw: string; body: string; bodyStartLine: number } {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') {
    return { frontMatterRaw: '', body: text, bodyStartLine: 1 };
  }
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      return {
        frontMatterRaw: lines.slice(1, i).join('\n'),
        body: lines.slice(i + 1).join('\n'),
        bodyStartLine: i + 2,
      };
    }
  }
  // 没有闭合的 ---：整体当正文，避免吃掉整个文件
  return { frontMatterRaw: '', body: text, bodyStartLine: 1 };
}

export function parseFrontMatter(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const value = parseYaml(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 按引号切分载荷，`"a b.ts" 12` → ['a b.ts', '12'] */
export function tokenize(payload: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (const ch of payload) {
    if (ch === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && (ch === ' ' || ch === '\t')) {
      if (cur) out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function parseRange(text: string): { start?: number; end?: number } {
  const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(text.trim());
  if (!m) return {};
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : undefined;
  return { start, end };
}

/** 解析 `@file` 载荷。支持 `path.ts:12-40`、`path.ts 12-40`、`path=path.ts line=12-40` */
export function parseFilePayload(payload: string): SourceLocation | null {
  const trimmed = payload.trim();
  if (!trimmed) return null;

  const kv = /(^|\s)path=(\S+|"[^"]*")/i.exec(trimmed);
  if (kv) {
    const path = kv[2].replace(/^"|"$/g, '');
    const lineMatch = /(^|\s)line=(\d+(?:\s*-\s*\d+)?)/i.exec(trimmed);
    const range = lineMatch ? parseRange(lineMatch[2]) : {};
    return withRange({ path: normalizePath(path) }, range);
  }

  const tokens = tokenize(trimmed);
  if (!tokens.length) return null;
  let path = tokens[0];
  let range: { start?: number; end?: number } = {};

  const inline = /^(.*?):(\d+)(?:\s*-\s*(\d+))?$/.exec(path);
  if (inline && !/^[A-Za-z]:$/.test(inline[1].slice(-2))) {
    path = inline[1];
    range = { start: Number(inline[2]), end: inline[3] ? Number(inline[3]) : undefined };
  } else if (tokens[1]) {
    const r = parseRange(tokens[1]);
    if (r.start !== undefined) range = r;
  }
  return withRange({ path: normalizePath(path) }, range);
}

/** 只在有值时才带上 start/end，避免下游看到一堆 undefined 键 */
function withRange(loc: SourceLocation, range: { start?: number; end?: number }): SourceLocation {
  const out: SourceLocation = { path: loc.path };
  if (range.start !== undefined) out.start = range.start;
  if (range.end !== undefined) out.end = range.end;
  return out;
}

export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').trim();
}

/**
 * 文档类型：目录是权威（plans/notes/readings 各管一类），front-matter 只在
 * 脱离目录单独读（没有 hintKind）时作标注。这样老文档就算还写着 kind: notes，
 * 放进 readings/ 后也不会再出现在「批注与提问」里。
 */
export function docKind(raw: unknown, hintKind?: DocKind): DocKind {
  if (hintKind && hintKind !== 'unknown') return hintKind;
  if (raw === 'plan' || raw === 'notes' || raw === 'reading') return raw;
  return 'unknown';
}

export function parseDirective(kind: DirectiveKind, payload: string, line: number, raw: string): Directive {
  const dir: Directive = { kind, text: payload.trim(), line, raw };
  if (kind === 'file') {
    const loc = parseFilePayload(payload);
    if (loc) dir.location = loc;
  }
  return dir;
}

export function parseDocument(text: string, filePath = '', hintKind?: DocKind): VsrDocument {
  const { frontMatterRaw, body, bodyStartLine } = splitFrontMatter(text);
  const meta = parseFrontMatter(frontMatterRaw);
  const lines = body.split(/\r?\n/);

  const sections: Section[] = [];
  let current: Section | null = null;
  let pending: Directive | null = null;

  const startSection = (level: number, headingText: string, line: number) => {
    const orderMatch = /^\s*(\d+)\s*[.、)）:：-]\s*(.*)$/.exec(headingText);
    const section: Section = {
      title: (orderMatch ? orderMatch[2] : headingText).trim() || headingText.trim(),
      order: orderMatch ? Number(orderMatch[1]) : undefined,
      level,
      line,
      bodyStart: line + 1,
      directives: [],
      prose: [],
    };
    sections.push(section);
    current = section;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const lineNo = bodyStartLine + i;

    const heading = HEADING_RE.exec(raw);
    if (heading) {
      pending = null;
      startSection(heading[1].length, heading[2], lineNo);
      continue;
    }

    const m = DIRECTIVE_RE.exec(raw);
    if (m && KNOWN_KINDS.includes(m[1].toLowerCase() as DirectiveKind)) {
      const dir = parseDirective(m[1].toLowerCase() as DirectiveKind, m[2], lineNo, raw);
      if (!current) startSection(1, '', lineNo);
      current!.directives.push(dir);
      pending = dir;
      continue;
    }

    if (pending && CONTINUATION_RE.test(raw) && !raw.trimStart().startsWith('#')) {
      pending.text = pending.text ? `${pending.text}\n${raw.trim()}` : raw.trim();
      continue;
    }

    pending = null;
    if (!current) startSection(1, '', lineNo);
    if (raw.trim()) current!.prose.push(raw.trim());
  }

  const locations = sections.flatMap((s) => s.directives.filter((d) => d.kind === 'file'));
  const questions = sections.flatMap((s) => s.directives.filter((d) => d.kind === 'ask'));

  const kind = docKind(meta.kind, hintKind);
  const title =
    (typeof meta.title === 'string' && meta.title.trim()) ||
    sections.find((s) => s.level === 1 && s.title)?.title ||
    (filePath ? filePath.split(/[\\/]/).pop() ?? filePath : '未命名文档');

  return { filePath, meta, frontMatterRaw, kind, title, sections, locations, questions };
}

/** 文档里所有 `@file` 指令的定位（去重前） */
export function collectLocations(doc: VsrDocument): SourceLocation[] {
  return doc.locations.map((d) => d.location).filter((l): l is SourceLocation => Boolean(l));
}

/** 某节里的定位 */
export function sectionLocations(section: Section): SourceLocation[] {
  return section.directives.filter((d) => d.kind === 'file' && d.location).map((d) => d.location!);
}
