import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripAiQuestions, validateDoc } from '../src/core/edit.ts';
import { planPrompt, questionPrompt } from '../src/core/spec.ts';
import { parseDocument } from '../src/core/parse.ts';
import { pickLibraryDir } from '../src/core/library.ts';

const AI_PLAN = `# demo 阅读顺序

## 1. 入口

@file README.md 1-40
@note 先建立整体印象。
@ask 这个项目怎么跑起来？
@answer 直接 npm start。

## 2. 核心

@file src/index.ts 1-60
@note 主干在这里。
`;

test('stripAiQuestions 去掉 @ask/@answer 与它们的缩进续行', () => {
  const { text, removed } = stripAiQuestions(AI_PLAN);
  assert.equal(removed, 2);
  assert.doesNotMatch(text, /@ask/);
  assert.doesNotMatch(text, /@answer/);
  assert.match(text, /@file README\.md 1-40/);
  const doc = parseDocument(text);
  assert.equal(doc.questions.length, 0);
  assert.equal(doc.locations.length, 2);
});

test('stripAiQuestions 连缩进续行一起删', () => {
  const src = '## 1. x\n\n@ask 第一行\n  第二行\n@note 保留\n';
  const { text, removed } = stripAiQuestions(src);
  assert.equal(removed, 2);
  assert.doesNotMatch(text, /第二行/);
  assert.match(text, /@note 保留/);
});

test('stripAiQuestions 不误删正文里提到的 @ask', () => {
  const src = '## 1. x\n\n这里讲 `@ask` 指令怎么用。\n';
  const { text, removed } = stripAiQuestions(src);
  assert.equal(removed, 0);
  assert.match(text, /`@ask` 指令/);
});

test('stripAiQuestions 后的计划仍能通过导入校验', () => {
  const { text } = stripAiQuestions(AI_PLAN);
  const check = validateDoc(text);
  assert.equal(check.ok, true);
  assert.equal(check.steps, 2);
  assert.equal(check.questions, 0);
});

test('规划提示词不再要求 AI 写提问，并示范定位器', () => {
  const prompt = planPrompt({ repoName: 'demo', fileList: ['README.md', 'src/index.ts'] });
  assert.match(prompt, /不要写/);
  assert.match(prompt, /新计划只排阅读顺序/);
  assert.doesNotMatch(prompt, /追加 `@ask`/);
  assert.match(prompt, /@class Foo/);
  // 示例本身也不能带 @ask
  const example = prompt.slice(prompt.indexOf('输出示例'));
  assert.doesNotMatch(example, /^@ask/m);
});

test('阅读批注里的 @ask 不算我的待回答提问', () => {
  const reading = `---
vsr: 1
kind: reading
title: 源码解析
---

# 源码解析

## 1. 机制

@file a.ts 1-10
@ask AI 顺手写的问题
`;
  // 旧文档仍能解析出 @ask（不把整行当正文），只是侧栏不再有提问树
  const doc = parseDocument(reading, '', 'reading');
  assert.equal(doc.kind, 'reading');
  assert.equal(doc.questions.length, 1);
});

test('带问题的提示词要求 AI 用完整阅读计划回答，且不写 @ask', () => {
  const prompt = questionPrompt({
    repoName: 'demo',
    question: '插件是怎么被加载的？',
    fileList: ['README.md', 'src/plugin.ts'],
  });
  assert.match(prompt, /插件是怎么被加载的？/);
  assert.match(prompt, /用一份完整的阅读计划来回答/);
  assert.match(prompt, /@class/);
  assert.doesNotMatch(prompt, /^@ask/m);
  // 提示词里的 @file 示例应当是合法定位器写法
  assert.match(prompt, /@file src\/main\.go @class Server/);
});

test('目录推断的 kind 优先于 front-matter；没有目录提示时才看 front-matter', () => {
  const noMeta = '## 1. x\n\n@file a.ts 1-2\n';
  assert.equal(parseDocument(noMeta, '', 'reading').kind, 'reading');
  assert.equal(parseDocument(noMeta, '', 'notes').kind, 'notes');
  // 老文档还写着 kind: notes，但放进 readings/ 后以目录为准
  const stale = '---\nkind: notes\n---\n\n## 1. x\n';
  assert.equal(parseDocument(stale, '', 'reading').kind, 'reading');
  // 单独读（没有目录提示）时 front-matter 生效
  assert.equal(parseDocument('---\nkind: reading\n---\n\n## 1. x\n').kind, 'reading');
  assert.equal(parseDocument('---\nkind: plan\n---\n\n## 1. x\n').kind, 'plan');
});

test('pickLibraryDir：工作区选择 > 工作区设置 > 全局（全局也能用）', () => {
  assert.deepEqual(pickLibraryDir({ picked: 'D:/lib', workspaceFolder: 'D:/ws', global: 'D:/g' }), { dir: 'D:/lib' });
  assert.deepEqual(pickLibraryDir({ workspaceFolder: 'D:/ws', global: 'D:/g' }), { dir: 'D:/ws' });
  assert.deepEqual(pickLibraryDir({ workspace: 'D:/ws' }), { dir: 'D:/ws' });
  assert.deepEqual(pickLibraryDir({ global: 'D:/g' }), { dir: 'D:/g' });
  assert.deepEqual(pickLibraryDir({}), { dir: '' });
  assert.deepEqual(pickLibraryDir({ picked: '  ', global: '  ' }), { dir: '' });
});
