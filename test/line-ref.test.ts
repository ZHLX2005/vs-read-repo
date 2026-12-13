import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// scripts/line-ref.mjs 是写文档时核对 @file 行号的工具；这里只测它的两个对外行为：
// 打印「临时行号文件」的格式，以及 --check 能不能发现问题并以非零码退出。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'line-ref.mjs');

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'line-ref-'));
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(
    path.join(dir, 'src', 'a.ts'),
    ['// 1', '// 2', 'export function aa() {', '  return 1', '}', ''].join('\n'),
  );
  return dir;
}

function run(args: string[]): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', stdio: 'pipe' });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

test('line-ref 打印带行号的源码，行号右对齐', () => {
  const dir = fixture();
  const { code, out } = run([path.join(dir, 'src', 'a.ts'), '3', '5']);
  assert.equal(code, 0);
  assert.deepEqual(out.trimEnd().split('\n'), ['3| export function aa() {', '4|   return 1', '5| }']);
});

test('line-ref --check 通过时退出码 0，越界/缺文件时非零并指出位置', () => {
  const dir = fixture();
  const good = path.join(dir, 'good.md');
  writeFileSync(
    good,
    ['# good', '', '## 1. ok', '', '@file src/a.ts 3-5', '@file src/a.ts @class aa', ''].join('\n'),
  );
  const ok = run(['--check', good, '--root', dir]);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /全部通过/);

  const bad = path.join(dir, 'bad.md');
  writeFileSync(
    bad,
    ['# bad', '', '## 1. bad', '', '@file src/a.ts 3-99', '@file src/none.ts 1-1', ''].join('\n'),
  );
  const fail = run(['--check', bad, '--root', dir]);
  assert.equal(fail.code, 1, fail.out);
  assert.match(fail.out, /超出文件行数/);
  assert.match(fail.out, /文件不存在/);
});

test('line-ref --check 把结束行是空行的引用也报出来', () => {
  const dir = fixture();
  const doc = path.join(dir, 'blank.md');
  writeFileSync(doc, ['# blank', '', '## 1. b', '', '@file src/a.ts 3-6', ''].join('\n'));
  const { code, out } = run(['--check', doc, '--root', dir]);
  assert.equal(code, 1, out);
  assert.match(out, /结束行是空行/);
});
