import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  autoBind,
  groupsFromEntries,
  matchGroup,
  normalizeGroupName,
  resolveBinding,
  type DirEntry,
  type GroupInfo,
} from '../src/core/library.ts';

const dir = (name: string): DirEntry => ({ name, kind: 'dir' });
const file = (name: string): DirEntry => ({ name, kind: 'file' });

test('normalizeGroupName 忽略大小写、空格与下划线', () => {
  assert.equal(normalizeGroupName('Magpie'), 'magpie');
  assert.equal(normalizeGroupName('  My_Repo '), 'my-repo');
  assert.equal(normalizeGroupName('a  b'), 'a-b');
  assert.equal(normalizeGroupName(''), '');
});

test('groupsFromEntries 只认第一层目录，跳过隐藏目录与文件', () => {
  const groups = groupsFromEntries([
    dir('magpie'),
    dir('other-repo'),
    file('README.md'),
    dir('.git'),
    dir('.hidden'),
  ]);
  assert.deepEqual(groups.map((g) => g.name), ['magpie', 'other-repo']);
});

test('groupsFromEntries 结果按名称排序且去重', () => {
  const groups = groupsFromEntries([dir('zeta'), dir('alpha'), dir('alpha')]);
  assert.deepEqual(groups.map((g) => g.name), ['alpha', 'zeta']);
});

test('matchGroup 按归一后的名字找组', () => {
  const groups = groupsFromEntries([dir('magpie'), dir('other')]);
  assert.equal(matchGroup(groups, 'Magpie')?.name, 'magpie');
  assert.equal(matchGroup(groups, 'MAGPIE')?.name, 'magpie');
  assert.equal(matchGroup(groups, 'nope'), undefined);
});

test('autoBind：同名组优先', () => {
  const groups = groupsFromEntries([dir('magpie'), dir('other')]);
  const r = autoBind(groups, 'magpie');
  assert.equal(r.reason, 'name');
  assert.equal(r.group?.name, 'magpie');
});

test('autoBind：不同名但只有一个组时绑它', () => {
  const groups = groupsFromEntries([dir('magpie')]);
  const r = autoBind(groups, 'some-checkout');
  assert.equal(r.reason, 'only');
  assert.equal(r.group?.name, 'magpie');
});

test('autoBind：多个组又不同名时不猜（ambiguous）', () => {
  const groups = groupsFromEntries([dir('magpie'), dir('other')]);
  const r = autoBind(groups, 'third');
  assert.equal(r.reason, 'ambiguous');
  assert.equal(r.group, undefined);
});

test('autoBind：没有组时 none', () => {
  const r = autoBind([], 'magpie');
  assert.equal(r.reason, 'none');
  assert.equal(r.group, undefined);
});

// ---- 用磁盘上的真实目录跑一遍「发现 + 绑定」----
// 临时目录里造 magpie/ 与 other-repo/ 两个组（连同 plans/），模拟真实读盘。

function listGroupsOnDisk(root: string): GroupInfo[] {
  const entries: DirEntry[] = readdirSync(root).map((name) => ({
    name,
    kind: statSync(path.join(root, name)).isDirectory() ? 'dir' : 'file',
  }));
  return groupsFromEntries(entries);
}

function makeLibrary(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'vsr-lib-'));
  for (const g of ['magpie', 'other-repo']) {
    mkdirSync(path.join(root, g, 'plans'), { recursive: true });
    mkdirSync(path.join(root, g, 'notes'), { recursive: true });
  }
  return root;
}

test('磁盘 fixture：发现 magpie 与 other-repo 两个组', () => {
  const root = makeLibrary();
  try {
    const groups = listGroupsOnDisk(root);
    assert.deepEqual(groups.map((g) => g.name), ['magpie', 'other-repo']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('磁盘 fixture：工作区名 magpie → 自动绑定 magpie 组', async () => {
  const root = makeLibrary();
  try {
    const r = await resolveBinding({ listGroups: () => Promise.resolve(listGroupsOnDisk(root)), workspaceName: 'magpie' });
    assert.equal(r.group, 'magpie');
    assert.equal(r.reason, 'name');
    assert.equal(r.changed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('磁盘 fixture：已绑定且仍在 → 不变', async () => {
  const root = makeLibrary();
  try {
    const r = await resolveBinding({
      listGroups: () => Promise.resolve(listGroupsOnDisk(root)),
      workspaceName: 'whatever',
      current: 'other-repo',
    });
    assert.equal(r.group, 'other-repo');
    assert.equal(r.changed, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('磁盘 fixture：工作区名不匹配且多组 → 不猜', async () => {
  const root = makeLibrary();
  try {
    const r = await resolveBinding({ listGroups: () => Promise.resolve(listGroupsOnDisk(root)), workspaceName: 'third' });
    assert.equal(r.group, undefined);
    assert.equal(r.reason, 'ambiguous');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
