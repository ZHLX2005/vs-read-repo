import * as vscode from 'vscode';
import type { RepoStore } from '../storage/store.ts';
import { renderDocument } from '../core/render.ts';
import { buildAiContext } from '../core/context.ts';
import { parseDocument } from '../core/parse.ts';

const panels = new Map<string, ReadingViewPanel>();

async function titleOf(store: RepoStore, relPath: string): Promise<string> {
  const uri = store.absUri(relPath);
  if (!uri) return relPath;
  try {
    return parseDocument(await store.read(uri)).title;
  } catch {
    return relPath.split('/').pop() ?? relPath;
  }
}

export class ReadingViewPanel {
  private readonly disposables: vscode.Disposable[] = [];

  private readonly panel: vscode.WebviewPanel;
  private readonly store: RepoStore;
  private readonly relPath: string;

  private constructor(panel: vscode.WebviewPanel, store: RepoStore, relPath: string) {
    this.panel = panel;
    this.store = store;
    this.relPath = relPath;
    this.panel.webview.onDidReceiveMessage(
      (msg) => this.onMessage(msg),
      null,
      this.disposables,
    );
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
  }

  static async show(context: vscode.ExtensionContext, store: RepoStore, relPath: string): Promise<void> {
    const existing = panels.get(relPath);
    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Active);
      await existing.refresh();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'vsr.readingView',
      `阅读视图 · ${await titleOf(store, relPath)}`,
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      { enableScripts: true, enableCommandUris: true, retainContextWhenHidden: true },
    );
    const view = new ReadingViewPanel(panel, store, relPath);
    panels.set(relPath, view);
    context.subscriptions.push({ dispose: () => view.dispose() });
    await view.refresh();
  }

  async refresh(): Promise<void> {
    const text = await this.readText();
    this.panel.webview.html = this.html(text);
  }

  private async readText(): Promise<string> {
    const uri = this.store.absUri(this.relPath);
    if (!uri) return '';
    try {
      return await this.store.read(uri);
    } catch {
      return `# 读不到 ${this.relPath}`;
    }
  }

  private async onMessage(msg: { type?: string }): Promise<void> {
    if (msg.type === 'refresh') {
      await this.refresh();
      return;
    }
    if (msg.type === 'openSource') {
      const uri = this.store.absUri(this.relPath);
      if (!uri) return;
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc, { preview: true });
      return;
    }
    if (msg.type === 'copyContext') {
      const docs = await this.store.listDocs();
      await vscode.env.clipboard.writeText(buildAiContext(docs));
      vscode.window.showInformationMessage(`AI 上下文已复制（${docs.length} 份文档）`);
    }
  }

  private html(text: string): string {
    const body = renderDocument(text);
    return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<title>${this.relPath}</title>
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 0 24px 48px; line-height: 1.7; }
  .head { position: sticky; top: 0; background: var(--vscode-editor-background); padding: 16px 0 8px; border-bottom: 1px solid var(--vscode-panel-border); }
  .head h1 { font-size: 20px; margin: 0 0 8px; }
  .toolbar { display: flex; gap: 8px; padding: 12px 0 4px; }
  .toolbar button { font-family: var(--vscode-font-family); font-size: 12px; color: var(--vscode-button-foreground, #fff);
    background: var(--vscode-button-background, #0e639c); border: 1px solid var(--vscode-contrastBorder, transparent);
    border-radius: 4px; padding: 5px 12px; cursor: pointer; }
  .toolbar button:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
  .toolbar .spacer { flex: 1; }
  .meta { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { font-size: 12px; padding: 1px 8px; border-radius: 10px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .step { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 12px 16px; margin: 16px 0; }
  .step h3 { margin: 0 0 8px; font-size: 16px; }
  .locs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
  .loc { font-family: var(--vscode-editor-font-family); font-size: 12px; padding: 2px 8px; border-radius: 4px;
         background: var(--vscode-textCodeBlock-background); color: var(--vscode-textLink-foreground); text-decoration: none; }
  .loc:hover { text-decoration: underline; }
  .ask, .answer, .note { border-left: 3px solid var(--vscode-panel-border); padding: 4px 10px; margin: 8px 0; background: var(--vscode-textBlockQuote-background); }
  .ask { border-left-color: var(--vscode-charts-yellow); }
  .answer { border-left-color: var(--vscode-charts-green); }
  .tag { font-size: 12px; padding: 0 6px; border-radius: 3px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); margin-right: 6px; }
  .tag.ok { background: var(--vscode-charts-green); color: var(--vscode-editor-background); }
  .prose p { margin: 6px 0; }
  .prose code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); padding: 1px 4px; border-radius: 3px; }
</style>
</head>
<body>
<div class="toolbar">
  <button id="copy">复制 AI 上下文</button>
  <button id="open">打开原文</button>
  <button id="refresh">刷新</button>
  <span class="spacer"></span>
</div>
${body}
<script>
  const vscode = acquireVsCodeApi();
  for (const [id, type] of [['copy', 'copyContext'], ['open', 'openSource'], ['refresh', 'refresh']]) {
    document.getElementById(id).addEventListener('click', () => vscode.postMessage({ type }));
  }
</script>
</body>
</html>`;
  }

  dispose(): void {
    for (const d of this.disposables) {
      try {
        d.dispose();
      } catch {
        // 忽略释放期异常
      }
    }
    panels.delete(this.relPath);
  }
}
