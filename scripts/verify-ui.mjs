// UI 实测：驱动真实 VS Code（扩展开发宿主）跑一遍主流程并截图。
//
// 1) 用隔离 profile 启动 VS Code：
//    code --extensionDevelopmentPath=<项目> --user-data-dir=<临时目录> \
//         --extensions-dir=<临时目录> --remote-debugging-port=9333 <样例工作区>
// 2) node scripts/verify-ui.mjs [输出目录] [cdp端口]
//
// 截图落在输出目录；命令的落盘结果直接打印（对照工作区里的 .vs-read-repo/）。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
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

const { browser, page } = await connectWorkbench(PORT);

const shot = async (name) => {
  await page.screenshot({ path: path.join(OUT, name) });
  log('shot ->', name);
};

async function palette(text) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(900);
  await page.keyboard.type(text, { delay: 50 });
  await page.waitForTimeout(1500);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(2000);
}

await page.waitForSelector('.monaco-workbench', { timeout: 60000 });
await page.waitForTimeout(4000);

// 1) 侧栏
const planRow = page.locator('.pane .monaco-list-row').filter({ hasText: '阅读顺序' }).first();
if ((await planRow.count()) === 0) {
  await page.click('a[aria-label*="Read Repo" i]');
  await page.waitForTimeout(2500);
}
await shot('01-sidebar.png');

// 2) 展开步骤 → 点定位条目 → 跳到代码行
await page.locator('.pane .monaco-list-row').filter({ hasText: '怎么跑起来' }).first().click();
await page.waitForTimeout(1500);
await page.locator('.pane .monaco-list-row').filter({ hasText: 'L1-8' }).first().click();
await page.waitForTimeout(2500);
const activeTab = page.locator('.tabs-container .tab[aria-selected="true"]');
log('active tab:', (await activeTab.first().innerText()).replace(/\s+/g, ' '));
await shot('02-jump-to-code.png');

// 提问要的是「当前文本编辑器」：若焦点停在 webview 上，先把文本编辑器点回前台
const textTab = page.locator('.tabs-container .tab').filter({ hasText: 'README.md' }).first();
if ((await activeTab.first().innerText()).includes('阅读视图')) {
  await textTab.click();
  await page.waitForTimeout(1500);
}

// 3) 对当前文件提问 → 落盘
await palette('对当前文件提问');
await page.waitForTimeout(1200);
await page.keyboard.type('这个仓库的最小可运行示例在哪？', { delay: 40 });
await page.waitForTimeout(600);
await page.keyboard.press('Enter');
await page.waitForTimeout(2500);
await shot('03-ask-question.png');
const notesFile = path.join(WORKSPACE, '.vs-read-repo', 'notes', 'README.md.md');
log('notes file exists:', existsSync(notesFile));
if (existsSync(notesFile)) log(readFileSync(notesFile, 'utf8'));

// 4) 复制 AI 上下文
await palette('复制 AI 上下文');
await page.waitForTimeout(2000);
await shot('04-copy-context.png');

// 5) 阅读视图
await palette('打开阅读视图');
await page.waitForTimeout(3000);
await shot('05-reading-view.png');

// 6) 导入阅读计划（剪贴板里放一份 AI 风格的计划）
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

## 2. 第二步

@file src/core/parser.ts 1-3
@note 导入后应当出现在侧栏的计划树里。
@ask 导入校验通过了没有？`;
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

// 7) 回填 AI 回答
await palette('回填 AI 回答');
await page.waitForTimeout(1500);
await page.keyboard.type('导入校验通过了没有', { delay: 40 });
await page.waitForTimeout(900);
await page.keyboard.press('Enter');
await page.waitForTimeout(1500);
await page.keyboard.type('手动输入回答', { delay: 40 });
await page.waitForTimeout(900);
await page.keyboard.press('Enter');
await page.waitForTimeout(1500);
await page.keyboard.type('通过了：两个步骤和两个 @file 都解析出来了。', { delay: 30 });
await page.waitForTimeout(600);
await page.keyboard.press('Enter');
await page.waitForTimeout(2500);
if (existsSync(imported)) log('answer written:', readFileSync(imported, 'utf8').includes('@answer 通过了'));
await shot('07-apply-answer.png');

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

await browser.close();
log('done ->', OUT);
process.exit(0);
