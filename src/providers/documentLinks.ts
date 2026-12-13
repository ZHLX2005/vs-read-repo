import * as vscode from 'vscode';
import { locatorLabel } from '../core/locate.ts';
import { parseFilePayload } from '../core/parse.ts';
import type { RepoStore } from '../storage/store.ts';

const FILE_DIRECTIVE_RE = /^[ \t]*@file[ \t]+(.*)$/;

/** 让 `.md` 里的 `@file 路径:行号` 可以直接点击跳转 */
export class VsrDocumentLinkProvider implements vscode.DocumentLinkProvider {
  private readonly store: RepoStore;

  constructor(store: RepoStore) {
    this.store = store;
  }

  async provideDocumentLinks(document: vscode.TextDocument): Promise<vscode.DocumentLink[]> {
    const root = this.store.rootUri;
    if (!root) return [];
    if (!document.uri.fsPath.startsWith(root.fsPath)) return [];

    const links: vscode.DocumentLink[] = [];
    const lines = document.getText().split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const m = FILE_DIRECTIVE_RE.exec(lines[i]);
      if (!m) continue;
      const payload = m[1];
      const loc = parseFilePayload(payload);
      if (!loc?.path) continue;
      if (!payload.includes(loc.path)) continue;
      const startChar = lines[i].indexOf(loc.path, lines[i].indexOf('@file'));
      if (startChar < 0) continue;
      const range = new vscode.Range(
        new vscode.Position(i, startChar),
        new vscode.Position(i, startChar + loc.path.length),
      );
      const args = [{ relPath: loc.path, start: loc.start, end: loc.end, locator: loc.locator }];
      const link = new vscode.DocumentLink(range, vscode.Uri.parse(`command:vsr.openLocation?${encodeURIComponent(JSON.stringify(args))}`));
      link.tooltip = loc.locator
        ? `按 ${locatorLabel(loc.locator)} 跳转到 ${loc.path}`
        : loc.start
          ? `跳转到 ${loc.path}:${loc.start}`
          : `跳转到 ${loc.path}`;
      links.push(link);
    }
    return links;
  }
}
