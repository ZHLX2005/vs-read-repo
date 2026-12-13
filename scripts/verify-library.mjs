// 文档库模式实测：驱动真实 VS Code（扩展开发宿主）验证「按组绑定」。
//
// 做法：脚本自己在临时目录造一个文档库（magpie/ 与 other-repo/ 两个组）和
// 一个名为 magpie 的工作区（settings 里把 vsr.libraryDir 指过去），再连上
// 已经在跑的扩展开发宿主，依次验证：
//   1) 按工作区名自动绑定 magpie 组，侧栏只出现 magpie 组的计划；
//   2) 「选择项目组」切到 other-repo 后侧栏换成它的计划，切回 magpie 复原；
//   3) 点定位条目能跳到工作区里的代码行。
//
// 用法：
//   1) code --extensionDevelopmentPath=<项目> --user-data-dir=<临时> \
//           --extensions-dir=<临时> --remote-debugging-port=9333 \
//           --disable-workspace-trust <这里打印的工作区路径>
//   2) node scripts/verify-library.mjs [输出目录] [cdp端口] [工作区路径]
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectWorkbench } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] || path.join(ROOT, '.tool', 'shots-lib');
const PORT = process.argv[3] || '9333';
mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log('[verify-library]', ...a);

const PLAN = (title, step, file, line) => `---
vsr: 1
kind: plan
id: p
title: ${title}
---

# ${title}

## 1. ${step}

@file ${file} ${line}
@note 样例。
`;

// 造文档库 + 工作区；返回工作区路径
export function makeFixture() {
  const base = mkdtempSync(path.join(tmpdir(), 'vsr-lib-e2e-'));
  const libroot = path.join(base, 'libroot');
  for (const g of ['magpie', 'other-repo']) {
    mkdirSync(path.join(libroot, g, 'plans'), { recursive: true });
    mkdirSync(path.join(libroot, g, 'notes'), { recursive: true });
  }
  writeFileSync(path.join(libroot, 'magpie', 'plans', 'plugin-system.md'), PLAN('插件系统阅读顺序', '先看入口', 'src/index.ts', '1-3'));
  writeFileSync(path.join(libroot, 'other-repo', 'plans', 'other.md'), PLAN('另一个仓库的阅读顺序', '别的入口', 'src/index.ts', '1-2'));

  const ws = path.join(base, 'magpie');
  mkdirSync(path.join(ws, 'src'), { recursive: true });
  mkdirSync(path.join(ws, '.vscode'), { recursive: true });
  writeFileSync(path.join(ws, 'README.md'), '# magpie (sample)\n');
  writeFileSync(path.join(ws, 'src', 'index.ts'), 'export function main(): void {\n  console.log("hi");\n}\n');
  writeFileSync(path.join(ws, '.vscode', 'settings.json'), JSON.stringify({ 'vsr.libraryDir': libroot }, null, 2));
  return ws;
}

const ws = process.argv[4] || makeFixture();
log('workspace:', ws);

const { browser, page } = await connectWorkbench(PORT);
const shot = async (n) => { await page.screenshot({ path: path.join(OUT, n) }); log('shot ->', n); };

await page.waitForSelector('.monaco-workbench', { timeout: 60000 });
await page.waitForTimeout(2500);
// 关掉首次启动的 Welcome 遮罩（拦截点击）
await page.evaluate(() => document.querySelectorAll('.onboarding-a-overlay').forEach((n) => n.remove())).catch(() => {});

// 打开 Read Repo 活动栏容器（已经打开就别再点，免得点关）
const alreadyOpen = await page.locator('.pane .monaco-list-row').filter({ hasText: '阅读顺序' }).count();
if (!alreadyOpen) {
  const item = page.locator('.activitybar .action-item a[aria-label*="Read Repo" i]').first();
  if (await item.count()) { await item.click(); await page.waitForTimeout(2500); }
}

async function rows() {
  return (await page.locator('.pane .monaco-list-row').allInnerTexts()).filter((t) => !t.includes('还没有批注'));
}
async function pickGroup(name) {
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(700);
  await page.keyboard.type('选择项目组', { delay: 35 });
  await page.waitForTimeout(1000);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);
  const item = page.locator('.quick-input-list .monaco-list-row').filter({ hasText: name }).first();
  await item.waitFor({ timeout: 8000 });
  await item.click();
  await page.waitForTimeout(1800);
}

const problems = [];
const check = (cond, msg) => { if (!cond) problems.push(msg); log(cond ? 'ok ' : 'FAIL ', msg); };

const initial = await rows();
log('initial rows:', JSON.stringify(initial));
await shot('01-initial.png');
check(initial.some((t) => t.includes('插件系统阅读顺序')), '自动绑定 magpie 组，显示其计划');
check(!initial.some((t) => t.includes('另一个仓库的阅读顺序')), '不显示 other-repo 组的计划');

await pickGroup('other-repo');
const afterOther = await rows();
await shot('02-other-repo.png');
check(afterOther.some((t) => t.includes('另一个仓库的阅读顺序')), '切到 other-repo 后显示其计划');
check(!afterOther.some((t) => t.includes('插件系统阅读顺序')), '切到 other-repo 后隐藏 magpie 计划');

await pickGroup('magpie');
const afterMagpie = await rows();
await shot('03-back-magpie.png');
check(afterMagpie.some((t) => t.includes('插件系统阅读顺序')), '切回 magpie 后恢复其计划');

// 点定位条目 → 跳代码
const step = page.locator('.pane .monaco-list-row').filter({ hasText: '先看入口' }).first();
await step.click();
await page.waitForTimeout(1000);
const loc = page.locator('.pane .monaco-list-row').filter({ hasText: 'src/index.ts' }).last();
await loc.click();
await page.waitForTimeout(2000);
const active = (await page.locator('.tabs-container .tab.active').innerText().catch(() => '')).replace(/\s+/g, ' ');
await shot('04-jump.png');
check(/index\.ts/.test(active), `点定位跳到代码（当前标签：${active}）`);

await browser.close();
log(problems.length ? `PROBLEMS: ${problems.join(' | ')}` : 'ALL OK');
process.exit(problems.length ? 1 : 0);
