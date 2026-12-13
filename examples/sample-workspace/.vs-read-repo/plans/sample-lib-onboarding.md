---
vsr: 1
kind: plan
id: sample-lib-onboarding
title: sample-lib 阅读顺序
repo: sample-lib
created: 2026-12-13
---

# sample-lib 阅读顺序

> 顺序阅读：按下面的小节从上到下。

## 1. 怎么跑起来

@file README.md 1-8
@note 先建立整体印象：这是个解析 + 调度的小库。
@ask 最小可运行示例在哪？

## 2. 解析层

@file src/core/parser.ts 1-3
@note 解析只有一行 split，看懂整个数据流。

## 3. 调度层

@file src/core/runner.ts 1-6
@note 调度层决定输入怎么进、输出怎么出。
@ask 为什么这里用 async 但没有任何 await？
