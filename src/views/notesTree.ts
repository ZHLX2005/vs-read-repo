import * as vscode from 'vscode';
import type { RepoStore } from '../storage/store.ts';
import { locationItem } from './items.ts';
import type { Directive, SourceLocation } from '../core/types.ts';

type Node =
  | { type: 'doc'; relPath: string }
  | { type: 'entry'; relPath: string; line: number };

export class NotesTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly emitter = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly nodes = new Map<string, Node>();

  private readonly store: RepoStore;

  constructor(store: RepoStore) {
    this.store = store;
  }

  refresh(): void {
    this.nodes.clear();
    this.emitter.fire(undefined);
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    const node = element ? this.nodes.get(String(element.id)) : undefined;
    const docs = await this.store.listDocs();
    const notes = docs.filter((d) => d.doc.kind === 'notes');

    if (!element) {
      if (!notes.length) {
        const empty = new vscode.TreeItem('还没有批注', vscode.TreeItemCollapsibleState.None);
        empty.description = '在编辑器里选中代码 → 对当前文件提问';
        empty.iconPath = new vscode.ThemeIcon('info');
        return [empty];
      }
      return notes.map((d) => {
        const asks = d.doc.questions.length;
        const answers = d.doc.sections.flatMap((s) => s.directives.filter((x) => x.kind === 'answer')).length;
        const id = `notes:${d.relPath}`;
        this.nodes.set(id, { type: 'doc', relPath: d.relPath });
        const item = new vscode.TreeItem(d.doc.title, vscode.TreeItemCollapsibleState.Expanded);
        item.description = `${asks} 问 / ${answers} 答`;
        item.tooltip = new vscode.MarkdownString(`${d.relPath}`);
        item.iconPath = new vscode.ThemeIcon('comment-discussion');
        item.id = id;
        item.contextValue = 'vsr.notesDoc';
        return item;
      });
    }

    if (!node) return [];
    const doc = notes.find((d) => d.relPath === node.relPath);
    if (!doc) return [];

    if (node.type === 'doc') {
      return doc.doc.sections
        .filter((s) => s.level >= 2 && (s.title || s.directives.length))
        .map((section) => {
          const order = section.order ? `${section.order}. ` : '';
          const ask = section.directives.find((d) => d.kind === 'ask');
          const id = `entry:${node.relPath}:${section.line}`;
          this.nodes.set(id, { type: 'entry', relPath: node.relPath, line: section.line });
          const item = new vscode.TreeItem(`${order}${section.title}`, vscode.TreeItemCollapsibleState.Collapsed);
          item.description = ask ? ask.text : '';
          item.tooltip = new vscode.MarkdownString(
            [`**${order}${section.title}**`, '', ...section.directives.map((d) => `- \`@${d.kind}\` ${d.text}`)].join('\n'),
          );
          item.iconPath = new vscode.ThemeIcon(ask ? 'question' : 'note');
          item.id = id;
          item.contextValue = 'vsr.entry';
          return item;
        });
    }

    // 条目 → 具体指令
    const section = doc.doc.sections.find((s) => s.line === node.line);
    if (!section) return [];
    const entryLoc = section.directives.find((d) => d.kind === 'file')?.location;
    const items: vscode.TreeItem[] = [];
    for (const dir of section.directives) {
      const item = directiveItem(dir, entryLoc, node.relPath);
      if (item) items.push(item);
    }
    return items;
  }
}

function directiveItem(dir: Directive, entryLoc: SourceLocation | undefined, relPath: string): vscode.TreeItem | null {
  if (dir.kind === 'file' && dir.location) {
    return locationItem(dir.location, dir.location.path);
  }
  if (dir.kind === 'ask') {
    const item = new vscode.TreeItem(dir.text, vscode.TreeItemCollapsibleState.None);
    item.description = '待回答';
    item.iconPath = new vscode.ThemeIcon('question');
    item.tooltip = new vscode.MarkdownString(dir.text);
    item.contextValue = 'vsr.question';
    if (entryLoc) {
      item.command = {
        command: 'vsr.openLocation',
        title: '跳转到代码位置',
        arguments: [{ relPath: entryLoc.path, start: entryLoc.start, end: entryLoc.end }],
      };
    }
    return item;
  }
  if (dir.kind === 'answer') {
    const item = new vscode.TreeItem(dir.text, vscode.TreeItemCollapsibleState.None);
    item.description = '已回答';
    item.iconPath = new vscode.ThemeIcon('check');
    item.tooltip = new vscode.MarkdownString(dir.text);
    item.contextValue = 'vsr.answer';
    item.command = {
      command: 'vsr.openNotesAt',
      title: '打开批注文档',
      arguments: [relPath, dir.line],
    };
    return item;
  }
  if (dir.kind === 'note') {
    const item = new vscode.TreeItem(dir.text, vscode.TreeItemCollapsibleState.None);
    item.iconPath = new vscode.ThemeIcon('note');
    item.tooltip = new vscode.MarkdownString(dir.text);
    item.contextValue = 'vsr.note';
    return item;
  }
  return null;
}
