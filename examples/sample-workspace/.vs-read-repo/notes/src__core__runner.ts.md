---
vsr: 1
kind: notes
id: src__core__runner.ts
title: src/core/runner.ts
created: 2026-12-13
---

# src/core/runner.ts

> 每条批注一个 `##` 小节，顺序即提问顺序。

## 1. src/core/runner.ts:1-6 · 2026-12-13 14:20
@file src/core/runner.ts 1-6
@note 这里直接 import 了 parser，依赖方向很清楚。
@ask 为什么这里用 async 但没有任何 await？

## 2. src/core/runner.ts:5-6 · 2026-12-13 14:26
@file src/core/runner.ts 5-6
@note 返回值类型是 Promise<string[]>，但内部没有异步动作。
