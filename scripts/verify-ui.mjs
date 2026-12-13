// UI 实测：驱动真实 VS Code（扩展开发宿主）跑一遍主流程并截图。
//
// 1) 用隔离 profile 启动 VS Code：
//    code --extensionDevelopmentPath=<项目> --user-data-dir=<临时目录> \
//         --extensions-dir=<临时目录> --remote-debugging-port=9333 <样例工作区>
// 2) node scripts/verify-ui.mjs [输出目录] [cdp端口]
//
// 截图落在输出目录；命令的落盘结果直接打印（对照工作区里的 .vs-read-repo/）。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectWorkbench } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] || path.join(ROOT, '.tool', 'shots');
const PORT = process.argv[3] || '9333';
const WORKSPACE = process.argv[4] || path.join(ROOT, '.tool', 'sample-workspace');

mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log('[verify]', ...a);
const setClipboard = (text) =>
  execFileSync('powershell', ['-NoProfile', '-Command', `Set-Clipboard -Value @'\n${text}\n'@`], { encoding: 'utf8' });
/** 读剪贴板：先把控制台输出编码切到 UTF-8，否则中文会被按 GBK 解码成乱码 */
const getClipboard = () =>
  execFileSync(
    'powershell',
    ['-NoProfile', '-Command', '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw'],
    { encoding: 'utf8' },
  );

const { browser, page } = await connectWorkbench(PORT);

const shot = async (name) => {
  await page.screenshot({ path: path.join(OUT, name) });
  log('shot ->', name);
};

/** 打开命令面板执行命令。keepSelection=true 时不先按 Escape（Escape 会清掉编辑器选区） */
async function palette(text, { keepSelection = false } = {}) {
  if (!keepSelection) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(900);
  await page.keyboard.type(text, { delay: 50 });
  await page.waitForTimeout(1500);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(2000);
}

await page.waitForSelector('.monaco-workbench', { timeout: 60000 });
await page.waitForTimeout(4000);
// 关掉首次启动的 Welcome 遮罩（会拦截点击）
await page.evaluate(() => document.querySelectorAll('.onboarding-a-overlay').forEach((n) => n.remove())).catch(() => {});

// 1) 侧栏
const planRow = page.locator('.pane .monaco-list-row').filter({ hasText: '阅读顺序' }).first();
if ((await planRow.count()) === 0) {
  const activity = page.locator('.activitybar .action-item a[aria-label*="Read Repo" i]').first();
  await activity.click();
  await page.waitForTimeout(2500);
}
await shot('01-sidebar.png');

// 2) 展开步骤 → 点定位条目 → 跳到代码行
const locRow = page.locator('.pane .monaco-list-row').filter({ hasText: 'L1-8' }).first();
if ((await locRow.count()) === 0) {
  await page.locator('.pane .monaco-list-row').filter({ hasText: '怎么跑起来' }).first().click();
  await page.waitForTimeout(1500);
}
await page.locator('.pane .monaco-list-row').filter({ hasText: 'L1-8' }).first().click();
await page.waitForTimeout(2500);
const activeTab = page.locator('.tabs-container .tab[aria-selected="true"]');
log('active tab:', (await activeTab.first().innerText()).replace(/\s+/g, ' '));
await shot('02-jump-to-code.png');

// 3) 跳到按类名定位的步骤 → 选中整段类 → 复制定位器（@class）
const classChild = page.locator('.pane .monaco-list-row').filter({ hasText: /^src\/core\/parser\.ts/ }).first();
if ((await classChild.count()) === 0) {
  await page.locator('.pane .monaco-list-row').filter({ hasText: '解析层' }).first().click();
  await page.waitForTimeout(1500);
}
// 定位条目是步骤的子行（以路径开头），点它才会跳到代码
await page.locator('.pane .monaco-list-row').filter({ hasText: /^src\/core\/parser\.ts/ }).first().click();
await page.waitForTimeout(2000);
// 打开的应当是 parser.ts；Ctrl+A 全选（首行是 class 声明 → @class）
const openTab = await page.locator('.tabs-container .tab[aria-selected="true"]').first().innerText();
log('active tab after locator jump:', openTab.replace(/\s+/g, ' '));
// 焦点还在侧栏上：先点进编辑器再全选
await page.locator('.monaco-editor .view-lines').first().click();
await page.waitForTimeout(500);
await page.keyboard.press('Control+A');
await page.waitForTimeout(600);
await palette('复制选中代码的定位器', { keepSelection: true });
await page.waitForTimeout(1200);
const clip = getClipboard().trim();
log('locator on clipboard:', JSON.stringify(clip));
log('locator is @class Parser:', clip === '@file src/core/parser.ts @class Parser');
await shot('03-copy-locator.png');

// 4) 复制 AI 上下文
await palette('复制 AI 上下文');
await page.waitForTimeout(2000);
await shot('04-copy-context.png');

// 5) 阅读视图
await palette('打开阅读视图');
await page.waitForTimeout(3000);
await shot('05-reading-view.png');

// 6) 导入阅读计划（剪贴板里放一份带定位器的计划）
const plan = `---
vsr: 1
kind: plan
id: imported-demo
title: 导入测试计划
---

# 导入测试计划

## 1. 从剪贴板导入

@file src/index.ts 1-2
@note 这份计划是模拟 AI 输出、直接粘贴导入的。

## 2. 按类名定位

@file src/core/parser.ts @class Parser
@note 导入后应当出现在侧栏的计划树里，点击按类名算出行号。`;
setClipboard(plan);
await palette('导入阅读计划');
await page.waitForTimeout(1200);
await page.keyboard.type('导入测试计划', { delay: 50 });
await page.waitForTimeout(600);
await page.keyboard.press('Enter');
await page.waitForTimeout(2500);
const imported = path.join(WORKSPACE, '.vs-read-repo', 'plans', '导入测试计划.md');
log('imported file exists:', existsSync(imported));
await shot('06-import-plan.png');

// 7) 带问题生成阅读计划提示词
await palette('带着问题生成阅读计划提示词');
await page.waitForTimeout(1200);
await page.keyboard.type('这个仓库的最小可运行示例在哪？', { delay: 40 });
await page.waitForTimeout(600);
await page.keyboard.press('Enter');
await page.waitForTimeout(2000);
const questionClip = getClipboard();
log('question prompt has question:', questionClip.includes('这个仓库的最小可运行示例在哪'));
log('question prompt has DSL:', questionClip.includes('@class Foo'));
await shot('07-question-prompt.png');

// 8) 导出纯 Markdown
await palette('导出');
await page.waitForTimeout(1500);
await page.keyboard.type('导入测试计划', { delay: 40 });
await page.waitForTimeout(900);
await page.keyboard.press('Enter');
await page.waitForTimeout(2500);
const exportDir = path.join(WORKSPACE, '.vs-read-repo', 'export');
log('export dir:', existsSync(exportDir) ? readdirSync(exportDir) : 'missing');
await shot('08-export-markdown.png');

// 9) 复制规划提示词
await palette('复制规划提示词');
await page.waitForTimeout(2500);
await shot('09-plan-prompt.png');

// 10) 定位器没命中：提示而不是静默跳到文件头
const stalePlan = path.join(WORKSPACE, '.vs-read-repo', 'plans', '定位器失效测试.md');
mkdirSync(path.dirname(stalePlan), { recursive: true });
writeFileSync(
  stalePlan,
  `---\nvsr: 1\nkind: plan\nid: stale\ntitle: 定位器失效测试\n---\n\n# 定位器失效测试\n\n## 1. 不存在的类\n\n@file src/core/parser.ts @class Nope\n@note 类名对不上时应提示并回退。\n`,
);
await palette('刷新');
await page.waitForTimeout(1500);
const staleStep = page.locator('.pane .monaco-list-row').filter({ hasText: '不存在的类' }).first();
if ((await staleStep.count()) === 0) {
  await page.locator('.pane .monaco-list-row').filter({ hasText: '定位器失效测试' }).first().click();
  await page.waitForTimeout(1000);
}
const staleChild = page.locator('.pane .monaco-list-row').filter({ hasText: 'src/core/parser.ts@class Nope' }).first();
if ((await staleChild.count()) === 0) {
  await page.locator('.pane .monaco-list-row').filter({ hasText: '不存在的类' }).first().click();
  await page.waitForTimeout(1200);
}
await page.locator('.pane .monaco-list-row').filter({ hasText: 'src/core/parser.ts@class Nope' }).first().click();
await page.waitForTimeout(1500);
const toast = await page.evaluate(() => document.querySelector('.notifications-toasts')?.innerText ?? '');
log('stale locator warning:', JSON.stringify(toast.trim()));
log('stale locator warns:', /没有命中/.test(toast));
await shot('10-stale-locator.png');

await browser.close();
log('done ->', OUT);
process.exit(0);
