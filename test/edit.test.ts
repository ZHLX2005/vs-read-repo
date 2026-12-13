import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureFrontMatter, planTemplate, validateDoc } from '../src/core/edit.ts';
import { parseDocument } from '../src/core/parse.ts';

test('planTemplate 产出可解析的计划', () => {
  const text = planTemplate({ id: 'demo', title: '示例', repo: 'demo-repo', date: '2026-12-13' });
  const doc = parseDocument(text);
  assert.equal(doc.kind, 'plan');
  assert.equal(doc.title, '示例');
  assert.ok(doc.locations.length >= 1);
});

test('planTemplate 不再写 @ask，并示范定位器', () => {
  const text = planTemplate({ id: 'demo', title: '示例' });
  assert.doesNotMatch(text, /@ask|@answer/);
  assert.match(text, /@class App/);
  const doc = parseDocument(text);
  assert.equal(doc.questions.length, 0);
  assert.equal(doc.locations.length, 2);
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
