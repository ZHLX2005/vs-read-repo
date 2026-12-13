import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendAnswer, appendEntry, ensureFrontMatter, notesTemplate, planTemplate, validateDoc } from '../src/core/edit.ts';
import { parseDocument } from '../src/core/parse.ts';

test('planTemplate 产出可解析的计划', () => {
  const text = planTemplate({ id: 'demo', title: '示例', repo: 'demo-repo', date: '2026-12-13' });
  const doc = parseDocument(text);
  assert.equal(doc.kind, 'plan');
  assert.equal(doc.title, '示例');
  assert.ok(doc.locations.length >= 1);
});

test('appendEntry 按顺序追加批注并编号', () => {
  let text = notesTemplate({ id: 'n', title: '批注', date: '2026-12-13' });
  text = appendEntry(text, { title: 'src/a.ts:3', location: { path: 'src/a.ts', start: 3 }, question: '为什么？', timestamp: '2026-12-13 10:00' });
  text = appendEntry(text, { title: 'src/b.ts:9', location: { path: 'src/b.ts', start: 9 }, question: '还有呢？' });
  const doc = parseDocument(text);
  const steps = doc.sections.filter((s) => s.level === 2);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].order, 1);
  assert.equal(steps[1].order, 2);
  assert.equal(doc.questions.length, 2);
  assert.equal(doc.questions[0].text, '为什么？');
});

test('appendAnswer 把回答插到对应小节里', () => {
  let text = notesTemplate({ id: 'n', title: '批注', date: '2026-12-13' });
  text = appendEntry(text, { title: 'src/a.ts:3', location: { path: 'src/a.ts', start: 3 }, question: '问题一' });
  text = appendEntry(text, { title: 'src/b.ts:9', location: { path: 'src/b.ts', start: 9 }, question: '问题二' });
  text = appendAnswer(text, 1, '这是回答二');
  const doc = parseDocument(text);
  const steps = doc.sections.filter((s) => s.level === 2);
  assert.equal(steps[1].directives.find((d) => d.kind === 'answer')?.text, '这是回答二');
  assert.equal(steps[0].directives.find((d) => d.kind === 'answer'), undefined);
});

test('ensureFrontMatter 补头不覆盖已有头', () => {
  const withHead = '---\nkind: plan\n---\n\n# x';
  assert.equal(ensureFrontMatter(withHead, { id: 'a', title: 'b', kind: 'plan' }), withHead);
  const added = ensureFrontMatter('# x', { id: 'a', title: 'b', kind: 'plan', date: '2026-12-13' });
  assert.match(added, /^---\n/);
  assert.match(added, /kind: plan/);
});

test('validateDoc 报出没有步骤的文档', () => {
  const bad = validateDoc('随便一段话');
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.length >= 1);
  const good = validateDoc('---\nkind: plan\n---\n\n# t\n\n## 1. 步骤\n\n@file a.ts 1-2');
  assert.equal(good.ok, true);
  assert.equal(good.steps, 1);
  assert.equal(good.locations, 1);
});
