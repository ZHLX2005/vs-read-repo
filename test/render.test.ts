import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDocument } from '../src/core/render.ts';

const SAMPLE = `---
vsr: 1
kind: plan
title: 渲染示例
---

# 渲染示例

## 1. 入口

@file src/index.ts 1-60
@note 先看入口。
@ask 入口怎么被调用？
`;

test('阅读视图渲染出定位链接与问答块', () => {
  const html = renderDocument(SAMPLE);
  assert.match(html, /<h1>渲染示例<\/h1>/);
  assert.match(html, /class="loc"/);
  assert.match(html, /src\/index\.ts/);
  assert.match(html, /class="ask"/);
  assert.match(html, /入口怎么被调用？/);
  assert.match(html, /command:vsr\.openLocation/);
});

test('渲染会转义 HTML', () => {
  const html = renderDocument('## 1. <script>alert(1)</script>\n\n@note <b>x</b>');
  assert.doesNotMatch(html, /<script>/);
});
