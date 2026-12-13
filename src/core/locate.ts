/**
 * 定位器求值——纯函数，不依赖 vscode，便于单测。
 *
 * `@file` 除了写死行号，还可以写「按内容找」（借自 file-ref-tags 的定位思路）：
 *  - `@class Foo`  类 / 结构体 / 接口 / 枚举的整个块
 *  - `@regex "…"`  正则命中的一行（`block` 扩到花括号块）
 *  - `@text "…"`   一段全局唯一的代码片段（可跨行）
 *
 * 这样计划不会因为上游代码上下挪几行就整体失效：打开时按内容重新算行号。
 */
import type { Locator } from './types.ts';

export interface ResolvedRange {
  /** 1 基起始行 */
  start: number;
  /** 1 基结束行 */
  end: number;
}

/** 各语言里「块」的声明关键字，class 定位优先找这些行 */
const DECL = /(?:^|[^\w$])(class|interface|struct|enum|trait|impl|object|type|record|union)\s+([A-Za-z_$][\w$]*)/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 从 start 行（0 基）开始，按花括号配对找到块尾；找不到闭合就返回文件尾 */
function braceBlock(lines: string[], start: number): number {
  let depth = 0;
  let opened = false;
  for (let i = start; i < lines.length; i += 1) {
    const line = stripStringsAndComments(lines[i]);
    for (const ch of line) {
      if (ch === '{') {
        depth += 1;
        opened = true;
      } else if (ch === '}') {
        depth -= 1;
        if (opened && depth <= 0) return i;
      }
    }
  }
  return opened ? lines.length - 1 : start;
}

/** 没有花括号（Python 之类）：按缩进找块尾 */
function indentBlock(lines: string[], start: number): number {
  const base = indentOf(lines[start]);
  let last = start;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (!lines[i].trim()) continue;
    if (indentOf(lines[i]) <= base) break;
    last = i;
  }
  return last;
}

function indentOf(line: string): number {
  let n = 0;
  for (const ch of line) {
    if (ch === ' ') n += 1;
    else if (ch === '\t') n += 4;
    else break;
  }
  return n;
}

/** 去掉字符串与行注释，避免把字符串里的花括号算进去 */
function stripStringsAndComments(line: string): string {
  let out = '';
  let quote = '';
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && line[i + 1] === '/') break;
    if (ch === '#') break;
    out += ch;
  }
  return out;
}

/** 块尾：有花括号用花括号，否则按缩进 */
function blockEnd(lines: string[], start: number): number {
  const braces = braceBlock(lines, start);
  if (braces > start) return braces;
  return indentBlock(lines, start);
}

function findClass(lines: string[], name: string, from: number): number {
  const word = new RegExp(`(?:^|[^\\w$])${escapeRe(name)}(?:[^\\w$]|$)`);
  // 先找声明行（class Foo / struct Foo / interface Foo …），再退到任意出现
  for (let i = from; i < lines.length; i += 1) {
    const m = DECL.exec(lines[i]);
    if (m && m[2] === name) return i;
  }
  for (let i = from; i < lines.length; i += 1) {
    if (word.test(stripStringsAndComments(lines[i]))) return i;
  }
  return -1;
}

/**
 * 在文件内容里求一个定位器。from 是 1 基起始行（同名类多时从这行往后找）。
 * 找不到返回 null——调用方应回退到行号或提示。
 */
export function resolveLocator(text: string, locator: Locator, from = 1): ResolvedRange | null {
  const lines = text.split(/\r?\n/);
  const fromIdx = Math.max(0, Math.min(from - 1, lines.length));
  const startIdx = (() => {
    switch (locator.kind) {
      case 'class':
        return findClass(lines, locator.value, fromIdx);
      case 'regex': {
        let re: RegExp;
        try {
          re = new RegExp(locator.value, 'm');
        } catch {
          return -1;
        }
        // 逐行找，命中即止（'m' 的 ^/$ 才有意义，也便于算行号）
        for (let i = fromIdx; i < lines.length; i += 1) if (re.test(lines[i])) return i;
        return -1;
      }
      case 'text': {
        const offset = text.indexOf(locator.value, offsetOfLine(lines, fromIdx));
        return offset < 0 ? -1 : lineOfOffset(lines, offset);
      }
      default:
        return -1;
    }
  })();
  if (startIdx < 0) return null;

  let endIdx = startIdx;
  if (locator.kind === 'text') {
    // 片段本身跨了几行，就结束在几行之后
    const span = locator.value.split(/\r?\n/).length - 1;
    endIdx = Math.min(startIdx + span, lines.length - 1);
  }
  if (locator.block) endIdx = Math.max(endIdx, blockEnd(lines, startIdx));
  return { start: startIdx + 1, end: endIdx + 1 };
}

function offsetOfLine(lines: string[], idx: number): number {
  let n = 0;
  for (let i = 0; i < idx && i < lines.length; i += 1) n += lines[i].length + 1;
  return n;
}

function lineOfOffset(lines: string[], offset: number): number {
  let n = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const len = lines[i].length + 1;
    if (offset < n + len) return i;
    n += len;
  }
  return lines.length - 1;
}

/**
 * 把定位器值包成双引号写法。只转义会破坏解析的字符（`"` 与行尾/引号前的 `\`），
 * 正则里的 `\w`、`\d` 原样保留——否则生成物里会变成 `\\w`，人读着别扭。
 */
function quoteValue(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '"') out += '\\"';
    else if (ch === '\\' && (i === value.length - 1 || value[i + 1] === '"')) out += '\\\\';
    else out += ch;
  }
  return `"${out}"`;
}

/** 计划里给人看的写法：`path @class Foo` / `path @regex "…"` */
export function locatorLabel(locator: Locator): string {
  const at = `@${locator.kind} ${locator.kind === 'class' ? locator.value : quoteValue(locator.value)}`;
  return locator.block && locator.kind !== 'class' ? `${at} block` : at;
}

/** 片段在整段文本里出现几次（不重叠） */
export function countOccurrences(text: string, snippet: string): number {
  if (!snippet) return 0;
  let count = 0;
  let idx = text.indexOf(snippet);
  while (idx >= 0) {
    count += 1;
    idx = text.indexOf(snippet, idx + snippet.length);
  }
  return count;
}

/**
 * 从一段选中代码反推一个定位器（「复制选中代码的定位器」命令用）：
 *  - 选区首行是类/结构体/接口/枚举声明 → `@class Name`（扩到整块，最稳）；
 *  - 否则用选中的片段本身 → `@text "…"`，并检查它在文件里是否唯一。
 * 片段不唯一时仍然返回 `@text`，但 `unique=false`，调用方据此提示。
 */
export function suggestLocator(
  text: string,
  startLine: number,
  snippet: string,
): { locator: Locator; unique: boolean } | null {
  const lines = text.split(/\r?\n/);
  const first = lines[Math.max(0, startLine - 1)] ?? '';
  const decl = DECL.exec(stripStringsAndComments(first));
  if (decl) {
    return { locator: { kind: 'class', value: decl[2], block: true }, unique: true };
  }
  const trimmed = snippet.replace(/\r\n/g, '\n').trim();
  if (!trimmed) return null;
  const unique = countOccurrences(text.replace(/\r\n/g, '\n'), trimmed) === 1;
  return { locator: { kind: 'text', value: trimmed }, unique };
}
