import * as vscode from 'vscode';
import { locatorLabel } from '../core/locate.ts';
import type { Locator, SourceLocation } from '../core/types.ts';

export interface LocationArg {
  relPath: string;
  start?: number;
  end?: number;
  locator?: Locator;
}

/** 定位条目：点击即跳到文件与行（写了定位器就按内容算行号） */
export function locationItem(loc: SourceLocation, label?: string): vscode.TreeItem {
  const arg: LocationArg = { relPath: loc.path, start: loc.start, end: loc.end, locator: loc.locator };
  const range = loc.start
    ? loc.end && loc.end !== loc.start
      ? `L${loc.start}-${loc.end}`
      : `L${loc.start}`
    : loc.locator
      ? locatorLabel(loc.locator)
      : '';
  const item = new vscode.TreeItem(label ?? loc.path, vscode.TreeItemCollapsibleState.None);
  item.description = range;
  item.tooltip = new vscode.MarkdownString(`${loc.path}${range ? ` · ${range}` : ''}`);
  item.command = { command: 'vsr.openLocation', title: '跳转到代码位置', arguments: [arg] };
  item.iconPath = new vscode.ThemeIcon('symbol-file');
  item.contextValue = 'vsr.location';
  return item;
}

export function fileIcon(): vscode.ThemeIcon {
  return new vscode.ThemeIcon('symbol-file');
}
