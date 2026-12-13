import * as vscode from 'vscode';
import type { RepoStore } from '../storage/store.ts';
import { sectionLocations } from '../core/parse.ts';
import { locatorLabel } from '../core/locate.ts';
import { locationItem } from './items.ts';
import type { SourceLocation } from '../core/types.ts';

/** 步骤行右侧的定位摘要：路径 + 行号，或路径 + 定位器 */
function describeLocation(loc: SourceLocation): string {
  if (!loc.start) return loc.locator ? `${loc.path} ${locatorLabel(loc.locator)}` : loc.path;
  const range = loc.end && loc.end !== loc.start ? `${loc.start}-${loc.end}` : `${loc.start}`;
  return `${loc.path}:${range}`;
}

type Node =
  | { type: 'plan'; relPath: string }
  | { type: 'step'; relPath: string; line: number };

export class PlansTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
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
    const plans = docs.filter((d) => d.doc.kind === 'plan');

    if (!element) {
      if (!plans.length) {
        const empty = new vscode.TreeItem('还没有阅读计划', vscode.TreeItemCollapsibleState.None);
        empty.description = '点这里复制「AI 规划阅读顺序」提示词';
        empty.iconPath = new vscode.ThemeIcon('lightbulb');
        empty.command = { command: 'vsr.promptForPlan', title: '复制规划提示词' };
        return [empty];
      }
      return plans.map((p) => {
        const steps = p.doc.sections.filter((s) => s.level >= 2);
        const id = `plan:${p.relPath}`;
        this.nodes.set(id, { type: 'plan', relPath: p.relPath });
        const item = new vscode.TreeItem(p.doc.title, vscode.TreeItemCollapsibleState.Expanded);
        item.description = `${steps.length} 步`;
        item.tooltip = new vscode.MarkdownString(`${p.relPath}\n\n${p.doc.title}`);
        item.iconPath = new vscode.ThemeIcon('book');
        item.id = id;
        item.contextValue = 'vsr.plan';
        return item;
      });
    }

    if (!node) return [];

    if (node.type === 'plan') {
      const plan = plans.find((p) => p.relPath === node.relPath);
      if (!plan) return [];
      return plan.doc.sections
        .filter((s) => s.level >= 2 && (s.title || s.directives.length))
        .map((section) => {
          const order = section.order ? `${section.order}. ` : '';
          const locs = sectionLocations(section);
          const id = `step:${node.relPath}:${section.line}`;
          this.nodes.set(id, { type: 'step', relPath: node.relPath, line: section.line });
          const item = new vscode.TreeItem(`${order}${section.title}`, vscode.TreeItemCollapsibleState.Collapsed);
          item.description = locs.length ? describeLocation(locs[0]) : `${section.directives.length} 条指令`;
          item.tooltip = new vscode.MarkdownString(
            [`**${order}${section.title}**`, '', ...locs.map((l) => `- \`${l.path}\``)].join('\n'),
          );
          item.iconPath = new vscode.ThemeIcon('list-ordered');
          item.id = id;
          item.contextValue = 'vsr.step';
          return item;
        });
    }

    // 步骤 → 定位条目
    const plan = plans.find((p) => p.relPath === node.relPath);
    const section = plan?.doc.sections.find((s) => s.line === node.line);
    if (!section) return [];
    return sectionLocations(section).map((loc) => locationItem(loc));
  }
}
