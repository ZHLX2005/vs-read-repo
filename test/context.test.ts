import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAiContext, buildOpenQuestionContext, collectOpenQuestions } from '../src/core/context.ts';
import { parseDocument } from '../src/core/parse.ts';
import { notesTemplate, appendEntry, appendAnswer } from '../src/core/edit.ts';

function doc(relPath: string, text: string) {
  return { relPath, text, doc: parseDocument(text) };
}

test('未回答的问题被收集，回答后不再算', () => {
  let text = notesTemplate({ id: 'n', title: '批注' });
  text = appendEntry(text, { title: 'src/a.ts:3', location: { path: 'src/a.ts', start: 3 }, question: '问题一' });
  text = appendEntry(text, { title: 'src/b.ts:9', location: { path: 'src/b.ts', start: 9 }, question: '问题二' });
  const docs = [doc('notes/a.md', text)];
  let open = collectOpenQuestions(docs);
  assert.equal(open.length, 2);
  assert.equal(open[0].question, '问题一');
  assert.deepEqual(open[1].location, { path: 'src/b.ts', start: 9 });

  text = appendAnswer(text, 0, '回答一');
  docs[0].text = text;
  docs[0].doc = parseDocument(text);
  open = collectOpenQuestions(docs);
  assert.equal(open.length, 1);
  assert.equal(open[0].question, '问题二');
});

test('AI 上下文包含文档正文与待回答问题', () => {
  const text = appendEntry(
    notesTemplate({ id: 'n', title: '批注' }),
    { title: 'src/a.ts:3', location: { path: 'src/a.ts', start: 3 }, question: '为什么这么写？' },
  );
  const ctx = buildAiContext([doc('notes/a.md', text)]);
  assert.match(ctx, /阅读仓库上下文/);
  assert.match(ctx, /为什么这么写？/);
  assert.match(ctx, /待回答的问题/);
  assert.match(ctx, /src\/a\.ts/);
});

test('只要未回答问题时上下文里带上问题清单', () => {
  const text = appendEntry(
    notesTemplate({ id: 'n', title: '批注' }),
    { title: 'src/a.ts:3', location: { path: 'src/a.ts', start: 3 }, question: '问题一' },
  );
  const ctx = buildOpenQuestionContext([doc('notes/a.md', text)]);
  assert.match(ctx, /1\. 问题一/);
});
