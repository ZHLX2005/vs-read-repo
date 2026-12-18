// codemap.mjs 自测：用 node --test 直接测脚本的四个子命令。
// 不依赖 magpie 仓库：在临时目录里造一棵最小源码树，跑完整 build → fill → check → manifest 闭环。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'codemap.mjs');

function run(...args: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function makeFixture() {
  const base = mkdtempSync(path.join(tmpdir(), 'codemap-test-'));
  const src = path.join(base, 'src');
  const out = path.join(base, 'out');
  const note = path.join(base, 'note.md');
  mkdirSync(path.join(src, 'pkgA'), { recursive: true });
  mkdirSync(path.join(src, 'pkgB'), { recursive: true });
  writeFileSync(path.join(src, 'go.mod'), 'module example.com/demo\n\ngo 1.24\n\nrequire github.com/x/y v1.0.0\n');
  writeFileSync(path.join(src, 'main.go'), 'package main\n\nimport "example.com/demo/pkgA"\n\nfunc main() { pkgA.Hello() }\n');
  writeFileSync(path.join(src, 'pkgA', 'a.go'), 'package pkgA\n\nimport "example.com/demo/pkgB"\n\n// Hello says hello.\nfunc Hello() { pkgB.World() }\n');
  writeFileSync(path.join(src, 'pkgB', 'b.go'), 'package pkgB\n\n// World prints.\nfunc World() {}\n');
  writeFileSync(note, '## 一句话定位\n\n测试说明。\n');
  return { base, src, out, note };
}

test('build 镜像源码目录，且每份 codemap 含 AUTO/AI 两段', () => {
  const { src, out } = makeFixture();
  const r = run('build', '--src', src, '--out', out, '--quiet');
  assert.equal(r.code, 0, r.err);
  assert(existsSync(path.join(out, 'root.codemap.txt')));
  assert(existsSync(path.join(out, 'pkgA', 'pkgA.codemap.txt')));
  assert(existsSync(path.join(out, 'pkgB', 'pkgB.codemap.txt')));
  for (const f of ['root.codemap.txt', 'pkgA/pkgA.codemap.txt', 'pkgB/pkgB.codemap.txt']) {
    const text = readFileSync(path.join(out, f), 'utf8');
    assert.match(text, /<!-- AUTO:BEGIN -->/);
    assert.match(text, /<!-- AI:BEGIN -->/);
    assert.match(text, /【待填】/);
  }
  const rootDoc = readFileSync(path.join(out, 'root.codemap.txt'), 'utf8');
  assert.match(rootDoc, /module example\.com\/demo/);
  const aDoc = readFileSync(path.join(out, 'pkgA', 'pkgA.codemap.txt'), 'utf8');
  assert.match(aDoc, /pkgB/); // 上游被解析
});

test('fill 只写 AI 段，AUTO 段逐字不变', () => {
  const { src, out, note } = makeFixture();
  assert.equal(run('build', '--src', src, '--out', out, '--quiet').code, 0);
  const file = path.join(out, 'pkgA', 'pkgA.codemap.txt');
  const before = readFileSync(file, 'utf8');
  const autoBefore = before.slice(before.indexOf('<!-- AUTO:BEGIN -->'), before.indexOf('<!-- AUTO:END -->'));
  const r = run('fill', '--out', out, '--dir', 'pkgA', '--text', note);
  assert.equal(r.code, 0, r.err);
  const after = readFileSync(file, 'utf8');
  const autoAfter = after.slice(after.indexOf('<!-- AUTO:BEGIN -->'), after.indexOf('<!-- AUTO:END -->'));
  assert.equal(autoAfter, autoBefore);
  assert.match(after, /测试说明。/);
  assert.doesNotMatch(after, /【待填】/);
});

test('fill 缺参数报用法而不是静默成功', () => {
  const r = run('fill', '--out', 'x');
  assert.equal(r.code, 2);
  assert.match(r.err, /用法/);
});

test('check --strict 区分已填/未填', () => {
  const { src, out, note } = makeFixture();
  assert.equal(run('build', '--src', src, '--out', out, '--quiet').code, 0);
  const bad = run('check', '--out', out, '--strict');
  assert.equal(bad.code, 1);
  assert.match(bad.out + bad.err, /AI 段未填写/);
  assert.equal(run('fill', '--out', out, '--dir', 'pkgA,pkgB,.', '--text', note).code, 0);
  const good = run('check', '--out', out, '--strict');
  assert.equal(good.code, 0, good.err);
  assert.match(good.out, /问题 0 个/);
});

test('rebuild 保留 AI 段，同时刷新 AUTO 段', () => {
  const { src, out, note } = makeFixture();
  assert.equal(run('build', '--src', src, '--out', out, '--quiet').code, 0);
  assert.equal(run('fill', '--out', out, '--dir', 'pkgA', '--text', note).code, 0);
  // 源码变了：新增一个导出符号
  writeFileSync(path.join(src, 'pkgA', 'extra.go'), 'package pkgA\n\n// Extra does more.\nfunc Extra() {}\n');
  const r = run('build', '--src', src, '--out', out, '--quiet');
  assert.equal(r.code, 0, r.err);
  const doc = readFileSync(path.join(out, 'pkgA', 'pkgA.codemap.txt'), 'utf8');
  assert.match(doc, /测试说明。/);
  assert.doesNotMatch(doc, /【待填】/);
  assert.match(doc, /extra\.go/);
});

test('manifest 输出机器可读清单，含上下游字段', () => {
  const { src } = makeFixture();
  const r = run('manifest', '--src', src, '--json');
  assert.equal(r.code, 0, r.err);
  const m = JSON.parse(r.out);
  assert.equal(m.repo, 'src');
  const pkgA = m.dirs.find((d: { dir: string }) => d.dir === 'pkgA');
  const root = m.dirs.find((d: { dir: string }) => d.dir === '.');
  assert(pkgA && root);
  assert(pkgA.upstream.includes('pkgB'));
  assert(pkgA.downstream.some((d: string) => d.includes('pkgA')) || root.upstream.includes('pkgA'));
  assert.equal(pkgA.hasSource, true);
});

test('ignore / keep 参数控制目录范围', () => {
  const { src, out } = makeFixture();
  const r = run('build', '--src', src, '--out', out, '--ignore', 'pkgB', '--quiet');
  assert.equal(r.code, 0, r.err);
  assert(!existsSync(path.join(out, 'pkgB', 'b.codemap.txt')));
  assert(existsSync(path.join(out, 'pkgA', 'pkgA.codemap.txt')));
});
