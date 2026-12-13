import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFlowDoc, flowFileName, flowSteps } from '../src/core/flow.ts';
import { parseDocument } from '../src/core/parse.ts';

const PLAN = `---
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
@learn 先看入口，再看实现。
@habit 每个仓库先读 README。

## 2. 调度

@file src/core/scheduler.ts:20-140
@note 调度器在这里。
`;

test('flowSteps 按步骤归并 @file/@note/@learn/@habit', () => {
  const doc = parseDocument(PLAN);
  const steps = flowSteps(doc);
  assert.equal(steps.length, 2);
  assert.deepEqual(steps[0].locations[0], { path: 'src/index.ts', start: 1, end: 60 });
  assert.deepEqual(steps[0].why, ['从这里开始。']);
  assert.deepEqual(steps[0].learn, ['先看入口，再看实现。']);
  assert.deepEqual(steps[0].habit, ['每个仓库先读 README。']);
  assert.deepEqual(steps[1].learn, []);
});

test('buildFlowDoc 输出总览表、可点击 @file、学习目标与自检', () => {
  const doc = parseDocument(PLAN);
  const md = buildFlowDoc(doc, { group: 'demo-group', date: '2026-12-13' });
  assert.match(md, /^# 示例阅读顺序 · 完整阅读流程/m);
  assert.match(md, /## 路线总览/);
  assert.match(md, /\| 1 \| 入口 \| 1 处 \| 先看入口，再看实现。 \|/);
  assert.match(md, /## 阅读流程/);
  assert.match(md, /### 1\. 入口/);
  assert.match(md, /@file src\/index\.ts 1-60/);
  assert.match(md, /@file src\/core\/scheduler\.ts 20-140/);
  assert.match(md, /\*\*能学到什么\*\*/);
  assert.match(md, /\*\*可以养成的习惯\*\*/);
  assert.match(md, /- \[ \] 第 1 步读完/);
  assert.match(md, /学习目标覆盖率：1\/2 步写了 `@learn`/);
  assert.match(md, /demo-group/);
});

test('没有 @learn 的步骤明确写「还没写」，不编造', () => {
  const md = buildFlowDoc(parseDocument(PLAN));
  assert.match(md, /这一步还没写 `@learn`/);
  assert.match(md, /能学到什么\*\*\n\n- 这一步还没写/);
});

test('flowFileName 用 front-matter 的 id 或标题', () => {
  assert.equal(flowFileName(parseDocument(PLAN)), 'demo-flow.md');
  const noId = parseDocument('---\ntitle: 我的 计划\n---\n\n## 1. x\n');
  assert.equal(flowFileName(noId), '我的-计划-flow.md');
});

test('表格里的竖线被转义，不拆坏表格', () => {
  const doc = parseDocument('## 1. a\n\n@learn x | y\n');
  const md = buildFlowDoc(doc);
  assert.match(md, /x \\\| y/);
});

test('生成物保留定位器，不会退化成只有路径', () => {
  const doc = parseDocument(`# t

## 1. 类

@file src/a.ts @class Foo
@note 按类名定位。

## 2. 正则

@file src/b.ts @regex "func \\w+" block
@note 按正则定位。

## 3. 片段

@file src/c.ts @text "unique snippet"
@note 按片段定位。
`);
  const md = buildFlowDoc(doc);
  assert.ok(md.includes('@file src/a.ts @class Foo'));
  assert.ok(md.includes('@file src/b.ts @regex "func \\w+" block'));
  assert.ok(md.includes('@file src/c.ts @text "unique snippet"'));
  assert.doesNotMatch(md, /@file src\/a\.ts\n/);
});
