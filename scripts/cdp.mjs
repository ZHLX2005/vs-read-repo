// 连到正在跑的 VS Code（扩展开发宿主），拿到 workbench 页面。
// Playwright 不在项目依赖里：先找本地 node_modules，找不到就找本机常用的那个工具目录。
const CANDIDATES = [
  'playwright',
  'file:///D:/a_js/js_proj/nx-kv/.tool/playwright/node_modules/playwright/index.mjs',
];

export async function connectWorkbench(port = 9333) {
  let chromium = null;
  let lastError = null;
  for (const spec of CANDIDATES) {
    try {
      ({ chromium } = await import(spec));
      break;
    } catch (err) {
      lastError = err;
    }
  }
  if (!chromium) {
    throw new Error(`找不到 playwright：${lastError?.message}`);
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = browser
    .contexts()
    .flatMap((c) => c.pages())
    .find((p) => p.url().includes('workbench.html'));
  if (!page) throw new Error('CDP 里没有 workbench 页面，VS Code 是否带 --remote-debugging-port 启动？');
  return { browser, page };
}
