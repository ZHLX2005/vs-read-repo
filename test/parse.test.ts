import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDocument, parseFilePayload, splitFrontMatter } from '../src/core/parse.ts';

const SAMPLE = `---
vsr: 1
kind: plan
id: demo
title: 示例阅读顺序
repo: demo
---

# 示例阅读顺序

## 1. 入口

@file src/index.ts 1-60
@note 从这里开始。
@ask 这个入口怎么被调用？

## 2. 调度

@file src/core/scheduler.ts:20-140
@note 调度器在这里。
`;

test('front-matter 被拆出来并解析成 meta', () => {
  const { frontMatterRaw, body } = splitFrontMatter(SAMPLE);
  assert.match(frontMatterRaw, /kind: plan/);
  assert.doesNotMatch(body, /^---/);
  const doc = parseDocument(SAMPLE);
  assert.equal(doc.kind, 'plan');
  assert.equal(doc.title, '示例阅读顺序');
  assert.equal(doc.meta.repo, 'demo');
});

test('二级标题变成有序步骤', () => {
  const doc = parseDocument(SAMPLE);
  const steps = doc.sections.filter((s) => s.level === 2);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].order, 1);
  assert.equal(steps[0].title, '入口');
  assert.equal(steps[1].order, 2);
});

test('@file 解析出路径与行号', () => {
  const doc = parseDocument(SAMPLE);
  const locs = doc.locations.map((d) => d.location);
  assert.deepEqual(locs[0], { path: 'src/index.ts', start: 1, end: 60 });
  assert.deepEqual(locs[1], { path: 'src/core/scheduler.ts', start: 20, end: 140 });
});

test('@file 定位器进入 location.locator', () => {
  const doc = parseDocument('## 1. x\n\n@file src/a.ts @class Foo\n');
  const loc = doc.locations[0].location;
  assert.equal(loc?.path, 'src/a.ts');
  assert.deepEqual(loc?.locator, { kind: 'class', value: 'Foo', block: true });
  assert.equal(loc?.start, undefined);
});

test('三种行号写法等价', () => {
  assert.deepEqual(parseFilePayload('a.ts:12'), { path: 'a.ts', start: 12 });
  assert.deepEqual(parseFilePayload('a.ts 12'), { path: 'a.ts', start: 12 });
  assert.deepEqual(parseFilePayload('a.ts 12-40'), { path: 'a.ts', start: 12, end: 40 });
  assert.deepEqual(parseFilePayload('a.ts:12-40'), { path: 'a.ts', start: 12, end: 40 });
  assert.deepEqual(parseFilePayload('path=a.ts line=12-40'), { path: 'a.ts', start: 12, end: 40 });
  assert.deepEqual(parseFilePayload('"my dir/a b.ts" 3'), { path: 'my dir/a b.ts', start: 3 });
  assert.deepEqual(parseFilePayload('a.ts'), { path: 'a.ts' });
});

test('Windows 反斜杠被归一成 posix', () => {
  assert.deepEqual(parseFilePayload('src\\core\\a.ts 4'), { path: 'src/core/a.ts', start: 4 });
});

test('@ask 被收集，@note 留在正文', () => {
  const doc = parseDocument(SAMPLE);
  assert.equal(doc.questions.length, 1);
  assert.equal(doc.questions[0].text, '这个入口怎么被调用？');
  const step = doc.sections.filter((s) => s.level === 2)[0];
  assert.equal(step.prose.length, 0);
});

test('缩进续行接到上一条指令', () => {
  const doc = parseDocument(['@ask 第一行', '  第二行'].join('\n'));
  assert.equal(doc.questions[0].text, '第一行\n第二行');
});

test('未知指令按正文处理', () => {
  const doc = parseDocument('@unknown 随便写的东西');
  assert.equal(doc.questions.length, 0);
  assert.equal(doc.sections[0].prose[0], '@unknown 随便写的东西');
});

test('坏 front-matter 不会吃掉正文', () => {
  const doc = parseDocument('---\nkind: plan\n\n# 标题\n\n正文');
  assert.equal(doc.kind, 'unknown');
  assert.ok(doc.sections.some((s) => s.title === '标题'));
});
