import * as vscode from 'vscode';
import type { RepoStore } from '../storage/store.ts';
import { locationItem } from './items.ts';
import type { Directive, DocKind, SourceLocation } from '../core/types.ts';

type Node =
  | { type: 'doc'; relPath: string }
  | { type: 'entry'; relPath: string; line: number };

interface TreeOptions {
  /** 只列这个类型的文档（目录决定类型，见 store 的 FOLDER_KIND） */
  kind: DocKind;
  /** 没有文档时的占位文案 */
  emptyLabel: string;
  /** 占位条目点一下执行什么命令（留空则不可点） */
  emptyCommand?: string;
  /** 占位条目的补充说明 */
  emptyHint?: string;
}

/**
 * 「批注与提问」与「阅读批注」共用一棵树：结构完全一样，只是列的文档类型不同。
 *  - notes   → 我自己记的批注与提问（提问在前，回答在后）
 *  - reading → AI 生成的源码解析（@note 为主，不算我的提问）
 */
export class NotesTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly emitter = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly nodes = new Map<string, Node>();

  private readonly store: RepoStore;
  private readonly options: TreeOptions;

  constructor(store: RepoStore, options: TreeOptions = { kind: 'notes', emptyLabel: '还没有批注' }) {
    this.store = store;
    this.options = options;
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
    const docsOfKind = docs.filter((d) => d.doc.kind === this.options.kind);

    if (!element) {
      if (!docsOfKind.length) {
        const empty = new vscode.TreeItem(this.options.emptyLabel, vscode.TreeItemCollapsibleState.None);
        if (this.options.emptyCommand) {
          empty.command = { command: this.options.emptyCommand, title: this.options.emptyLabel };
          empty.iconPath = new vscode.ThemeIcon('comment-discussion');
        } else {
          empty.iconPath = new vscode.ThemeIcon('info');
        }
        if (this.options.emptyHint) empty.description = this.options.emptyHint;
        return [empty];
      }
      return docsOfKind.map((d) => {
        const asks = d.doc.questions.length;
        const answers = d.doc.sections.flatMap((s) => s.directives.filter((x) => x.kind === 'answer')).length;
        const id = `${this.options.kind}:${d.relPath}`;
        this.nodes.set(id, { type: 'doc', relPath: d.relPath });
        const item = new vscode.TreeItem(d.doc.title, vscode.TreeItemCollapsibleState.Expanded);
        item.description = asks || answers ? `${asks} 问 / ${answers} 答` : `${d.doc.sections.filter((s) => s.level >= 2).length} 节`;
        item.tooltip = new vscode.MarkdownString(`${d.relPath}`);
        item.iconPath = new vscode.ThemeIcon(this.options.kind === 'reading' ? 'book' : 'comment-discussion');
        item.id = id;
        item.contextValue = this.options.kind === 'reading' ? 'vsr.readingDoc' : 'vsr.notesDoc';
        return item;
      });
    }

    if (!node) return [];
    const doc = docsOfKind.find((d) => d.relPath === node.relPath);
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
