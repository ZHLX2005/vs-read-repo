import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFilePayload } from '../src/core/parse.ts';
import { countOccurrences, locatorLabel, resolveLocator, suggestLocator } from '../src/core/locate.ts';

const TS = `// header
export class Alpha {
  one() {
    return 1
  }
}

export class Beta {
  two() {
    return 2
  }
}

export function handleThing() {
  return 3
}

const unique = "the one and only"
`;

test('@class 解析出定位器并默认扩到整个块', () => {
  assert.deepEqual(parseFilePayload('src/a.ts @class Alpha'), {
    path: 'src/a.ts',
    locator: { kind: 'class', value: 'Alpha', block: true },
  });
});

test('@class 带起始行', () => {
  assert.deepEqual(parseFilePayload('src/a.ts @class Beta 8'), {
    path: 'src/a.ts',
    start: 8,
    locator: { kind: 'class', value: 'Beta', block: true },
  });
});

test('@regex 带引号与 block', () => {
  assert.deepEqual(parseFilePayload('src/a.ts @regex "func \\\\w+Handle" block'), {
    path: 'src/a.ts',
    locator: { kind: 'regex', value: 'func \\w+Handle', block: true },
  });
});

test('@regex 的 /…/ 写法', () => {
  const loc = parseFilePayload('src/a.ts @regex /return \\d+/');
  assert.equal(loc?.locator?.kind, 'regex');
  assert.equal(loc?.locator?.value, 'return \\d+');
});

test('@text 保留片段里的空格，可跨行', () => {
  assert.deepEqual(parseFilePayload('src/a.ts @text "const unique = \\"x\\""'), {
    path: 'src/a.ts',
    locator: { kind: 'text', value: 'const unique = "x"' },
  });
});

test('普通行号写法仍然解析成行号', () => {
  assert.deepEqual(parseFilePayload('a.ts 12-40'), { path: 'a.ts', start: 12, end: 40 });
  assert.equal(parseFilePayload('a.ts 12-40')?.locator, undefined);
});

test('解析 @class 的整个块', () => {
  const loc = parseFilePayload('a.ts @class Alpha')!;
  assert.deepEqual(resolveLocator(TS, loc.locator!), { start: 2, end: 6 });
});

test('同名类从起始行往后找', () => {
  const text = `class Dup {\n  a() {}\n}\nclass Dup {\n  b() {}\n}\n`;
  const loc = parseFilePayload('a.ts @class Dup 4')!;
  assert.deepEqual(resolveLocator(text, loc.locator!, loc.start), { start: 4, end: 6 });
});

test('@regex 命中一行；加 block 扩到块', () => {
  const one = parseFilePayload('a.ts @regex "handleThing"')!;
  assert.deepEqual(resolveLocator(TS, one.locator!), { start: 14, end: 14 });
  const blk = parseFilePayload('a.ts @regex "handleThing" block')!;
  assert.deepEqual(resolveLocator(TS, blk.locator!), { start: 14, end: 16 });
});

test('@text 找到跨行片段', () => {
  const text = 'a\nb\nconst s = `x\ny`\nd\n';
  const loc = parseFilePayload('a.ts @text "`x\\ny`"')!;
  assert.deepEqual(resolveLocator(text, loc.locator!), { start: 3, end: 4 });
});

test('Python 风格：没有花括号时按缩进收块', () => {
  const py = `class Foo:\n    def a(self):\n        return 1\n\n    def b(self):\n        return 2\n\nclass Bar:\n    pass\n`;
  const loc = parseFilePayload('a.py @class Foo')!;
  assert.deepEqual(resolveLocator(py, loc.locator!), { start: 1, end: 6 });
});

test('找不到时返回 null', () => {
  const loc = parseFilePayload('a.ts @class Nope')!;
  assert.equal(resolveLocator(TS, loc.locator!), null);
});

test('坏正则返回 null，不抛', () => {
  const loc = parseFilePayload('a.ts @regex "("')!;
  assert.equal(resolveLocator(TS, loc.locator!), null);
});

test('路径里的 @scope 不会被当成定位器分隔符', () => {
  assert.deepEqual(parseFilePayload('node_modules/@scope/pkg/index.ts 3'), {
    path: 'node_modules/@scope/pkg/index.ts',
    start: 3,
  });
  const loc = parseFilePayload('node_modules/@scope/pkg/index.ts @class Foo');
  assert.equal(loc?.path, 'node_modules/@scope/pkg/index.ts');
  assert.deepEqual(loc?.locator, { kind: 'class', value: 'Foo', block: true });
});

test('带引号的路径也能接定位器', () => {
  const loc = parseFilePayload('"my dir/a b.ts" @class Foo');
  assert.equal(loc?.path, 'my dir/a b.ts');
  assert.equal(loc?.locator?.kind, 'class');
});

test('countOccurrences 数不重叠出现次数', () => {
  assert.equal(countOccurrences('aaaa', 'aa'), 2);
  assert.equal(countOccurrences('abc', 'z'), 0);
  assert.equal(countOccurrences('abc', ''), 0);
});

test('suggestLocator：选区首行是类声明 → @class', () => {
  const r = suggestLocator(TS, 2, 'export class Alpha {');
  assert.deepEqual(r?.locator, { kind: 'class', value: 'Alpha', block: true });
  assert.equal(r?.unique, true);
});

test('suggestLocator：Go 的 struct 也认', () => {
  const go = 'package x\n\ntype Server struct {\n\taddr string\n}\n';
  const r = suggestLocator(go, 3, 'type Server struct {');
  assert.deepEqual(r?.locator, { kind: 'class', value: 'Server', block: true });
});

test('suggestLocator：普通片段 → @text，并标出是否唯一', () => {
  const r = suggestLocator(TS, 9, '    return 1');
  assert.deepEqual(r?.locator, { kind: 'text', value: 'return 1' });
  assert.equal(r?.unique, true);
  const dup = suggestLocator(TS, 9, 'return');
  assert.equal(dup?.unique, false);
});

test('suggestLocator：空选区返回 null', () => {
  assert.equal(suggestLocator(TS, 1, '   '), null);
});

test('locatorLabel 生成可粘回计划的写法', () => {
  assert.equal(locatorLabel({ kind: 'class', value: 'Foo', block: true }), '@class Foo');
  assert.equal(locatorLabel({ kind: 'regex', value: 'func \\w+', block: true }), '@regex "func \\w+" block');
  assert.equal(locatorLabel({ kind: 'text', value: 'a b' }), '@text "a b"');
});
