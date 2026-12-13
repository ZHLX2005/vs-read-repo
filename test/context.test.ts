import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAiContext } from '../src/core/context.ts';
import { parseDocument } from '../src/core/parse.ts';

function doc(relPath: string, text: string) {
  return { relPath, text, doc: parseDocument(text) };
}

const PLAN = `---
vsr: 1
kind: plan
title: 批注
---

# 计划

## 1. 入口

@file src/a.ts 3-9
@note 先看入口。
`;

test('AI 上下文包含每份文档的正文与来源', () => {
  const ctx = buildAiContext([doc('plans/a.md', PLAN)]);
  assert.match(ctx, /阅读仓库上下文/);
  assert.match(ctx, /source: plans\/a\.md/);
  assert.match(ctx, /@file src\/a\.ts 3-9/);
  assert.match(ctx, /先看入口。/);
});

test('多份文档按顺序拼接，每份都带来源注释', () => {
  const ctx = buildAiContext([doc('plans/a.md', PLAN), doc('plans/b.md', PLAN)]);
  assert.equal(ctx.match(/<!-- source:/g)?.length, 2);
  assert.match(ctx, /plans\/a\.md[\s\S]*plans\/b\.md/);
});
