import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toPlainMarkdown } from '../src/core/export.ts';

const SRC = `---
vsr: 1
kind: plan
title: 示例
---

# 示例

## 1. 入口

@file src/index.ts 1-10
@note 这是入口。
@ask 怎么调用的？
@answer 从 main.js 调用。
`;

test('导出去掉 front-matter', () => {
  const out = toPlainMarkdown(SRC);
  assert.doesNotMatch(out, /kind: plan/);
  assert.doesNotMatch(out, /---/);
});

test('导出把指令行换成可读标记', () => {
  const out = toPlainMarkdown(SRC);
  assert.match(out, /📄 src\/index\.ts 1-10/);
  assert.match(out, /❓ 怎么调用的？/);
  assert.match(out, /💬 从 main\.js 调用。/);
  assert.match(out, /📝 这是入口。/);
});

test('导出保留标题结构', () => {
  const out = toPlainMarkdown(SRC);
  assert.match(out, /^# 示例/m);
  assert.match(out, /^## 1\. 入口/m);
});
