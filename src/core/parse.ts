import { parse as parseYaml } from 'yaml';
import type { Directive, DirectiveKind, DocKind, Locator, Section, SourceLocation, VsrDocument } from './types.ts';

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

/** 引号里的转义只认 \" \' \\ \n \t，其余原样（正则里的 \w、\d 不能被吃掉） */
function unescapeQuoted(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] !== '\\' || i + 1 >= s.length) {
      out += s[i];
      continue;
    }
    const n = s[i + 1];
    if (n === 'n') out += '\n';
    else if (n === 't') out += '\t';
    else if (n === '"' || n === "'" || n === '\\') out += n;
    else out += `\\${n}`;
    i += 1;
  }
  return out;
}

/**
 * 解析定位器（行号会漂移时用，不写死行号）：
 *  - `path.ts @class Foo`      类 / 结构体 / 接口的整个块
 *  - `path.ts @class Foo 12`   从第 12 行起找（同名类多时用）
 *  - `path.ts @regex "func \w+Handle"`  正则命中的一行，或 `@regex /…/`
 *  - `path.ts @regex "…" block`  命中后扩到花括号块
 *  - `path.ts @text "unique snippet"`   全局唯一代码片段（片段本身可含空格）
 *  - `path.ts @text "…" block`
 */
function parseLocatorPayload(payload: string): SourceLocation | null {
  // 只认前面带空白的 @class/@regex/@text，避免把路径里的 @（如 node_modules/@scope/pkg）当分隔符
  const m = /^(.*?)[ \t]+@(class|regex|text)\b[ \t]*(.*)$/i.exec(payload);
  if (!m) return null;
  const path = normalizePath(m[1].trim().replace(/^"(.*)"$/, '$1'));
  const kind = m[2].toLowerCase() as 'class' | 'regex' | 'text';
  const tail = m[3].trim();
  if (!path || !tail) return null;

  let value = '';
  let after = '';
  if (tail.startsWith('"') || tail.startsWith("'")) {
    const q = tail[0];
    let end = -1;
    for (let i = 1; i < tail.length; i += 1) {
      if (tail[i] === '\\') {
        i += 1;
        continue;
      }
      if (tail[i] === q) {
        end = i;
        break;
      }
    }
    if (end < 0) return null;
    value = unescapeQuoted(tail.slice(1, end));
    after = tail.slice(end + 1).trim();
  } else if (tail.startsWith('/')) {
    // 正则的 /…/ 写法：允许里面带空格，扫到收尾的 / 为止
    const end = tail.lastIndexOf('/');
    if (end <= 0) return null;
    value = tail.slice(1, end);
    after = tail.slice(end + 1).trim();
  } else {
    const parts = tail.split(/\s+/);
    value = parts[0];
    after = parts.slice(1).join(' ');
  }
  // 正则也接受 /…/ 写法
  if (kind === 'regex' && value.length > 1 && value.startsWith('/') && value.endsWith('/')) {
    value = value.slice(1, -1);
  }
  if (!value) return null;

  const locator: Locator = { kind, value };
  if (kind === 'class') locator.block = true;
  // class 之后的一个纯数字是「从第几行起找」
  const from = /^(\d+)\b/.exec(after);
  const start = from ? Number(from[1]) : undefined;
  if (from) after = after.slice(from[0].length).trim();
  if (/\bblock\b/i.test(after)) locator.block = true;
  const loc: SourceLocation = { path, locator };
  if (start !== undefined) loc.start = start;
  return loc;
}

/** 解析 `@file` 载荷。支持 `path.ts:12-40`、`path.ts 12-40`、`path=path.ts line=12-40`、
 *  `path.ts @class Foo`、`path.ts @regex "…"`、`path.ts @text "…"` */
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

  const located = parseLocatorPayload(trimmed);
  if (located) return located;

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
 * 脱离目录单独读（没有 hintKind）时作标注。notes / reading 是旧版目录留下的类型，
 * 现在只用来把旧文件归好类，侧栏不再按它们分树。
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
