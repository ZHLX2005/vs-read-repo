import * as vscode from 'vscode';
import * as path from 'path';
import type { ContextDoc } from '../core/context.ts';
import { parseDocument } from '../core/parse.ts';
import type { DocKind } from '../core/types.ts';
import { groupsFromEntries, LIBRARY_README, pickLibraryDir, resolveBinding, type AutoBindReason, type DirEntry, type GroupInfo } from '../core/library.ts';

/** 绑定组存放的 workspaceState 键 */
const BOUND_GROUP_KEY = 'vsr.boundGroup';
/** 本工作区选定的文档库目录（命令「选择文档库目录」写入，不碰全局设置） */
const LIBRARY_DIR_KEY = 'vsr.libraryDir';

/** 阅读仓库目录里的文档：plans/ 是阅读计划，notes/ 是我自己的批注与提问，readings/ 是 AI 生成的阅读批注 */
export const DOC_FOLDERS = ['plans', 'notes', 'readings'] as const;
export type DocFolder = (typeof DOC_FOLDERS)[number];
/** 导出目录只写不读，不参与文档列表 */
export const EXPORT_FOLDER = 'export';

/** 目录决定文档类型：同一个目录里的文件类型一致，front-matter 只作独立阅读时的标注 */
const FOLDER_KIND: Record<DocFolder, DocKind> = {
  plans: 'plan',
  notes: 'notes',
  readings: 'reading',
};

export class RepoStore {

  private readonly state?: vscode.Memento;
  private boundGroup: string | undefined;

  constructor(state?: vscode.Memento) {
    this.state = state;
    this.boundGroup = state?.get<string>(BOUND_GROUP_KEY);
  }

  get workspaceFolder(): vscode.WorkspaceFolder | undefined {
    return vscode.workspace.workspaceFolders?.[0];
  }

  get rootDirName(): string {
    return vscode.workspace.getConfiguration('vsr').get<string>('rootDir') || '.vs-read-repo';
  }

  /**
   * 文档库根目录，按优先级取：
   *  1. 本工作区用命令选过的目录（workspaceState，重开窗口仍在）；
   *  2. 工作区 / 文件夹设置里的 vsr.libraryDir（随仓库走，可进 Git）；
   *  3. 用户级（全局）设置一律不认——它会影响所有仓库，正是「别给我添乱」要避免的。
   */
  get libraryDir(): string {
    return this.libraryDirInfo().dir;
  }

  private libraryDirInfo(): { dir: string; ignoredGlobal?: string } {
    const inspected = vscode.workspace.getConfiguration('vsr').inspect<string>('libraryDir');
    return pickLibraryDir({
      picked: this.state?.get<string>(LIBRARY_DIR_KEY),
      workspaceFolder: inspected?.workspaceFolderValue,
      workspace: inspected?.workspaceValue,
      global: inspected?.globalValue,
    });
  }

  /** 用户级设置里那个被忽略的 vsr.libraryDir（有值时用来提示一次） */
  get ignoredGlobalLibraryDir(): string | undefined {
    return this.libraryDirInfo().ignoredGlobal;
  }

  get libraryMode(): boolean {
    return this.libraryDir.trim() !== '';
  }

  /** 记住本工作区要用的文档库目录；传 undefined 清除 */
  async setLibraryDir(dir: string | undefined): Promise<void> {
    await this.state?.update(LIBRARY_DIR_KEY, dir);
  }

  /** 文档库根目录的绝对 Uri（未设置或没有工作区时为 undefined） */
  get libraryRootUri(): vscode.Uri | undefined {
    const dir = this.libraryDir.trim();
    if (!dir) return undefined;
    if (path.isAbsolute(dir)) return vscode.Uri.file(dir);
    const folder = this.workspaceFolder;
    if (!folder) return undefined;
    return vscode.Uri.joinPath(folder.uri, dir);
  }

  /** 当前绑定的项目组名 */
  get group(): string | undefined {
    return this.boundGroup;
  }

  /** 绑定的项目组目录 Uri（文档库模式下才有效） */
  get groupUri(): vscode.Uri | undefined {
    const root = this.libraryRootUri;
    if (!root || !this.boundGroup) return undefined;
    return vscode.Uri.joinPath(root, this.boundGroup);
  }

  /** 阅读仓库根目录：文档库模式指向绑定的组，否则是工作区内的 rootDir */
  get rootUri(): vscode.Uri | undefined {
    if (this.libraryMode) return this.groupUri;
    const folder = this.workspaceFolder;
    if (!folder) return undefined;
    return vscode.Uri.joinPath(folder.uri, this.rootDirName);
  }

  /** 列出文档库里的项目组 */
  async listGroups(): Promise<GroupInfo[]> {
    const root = this.libraryRootUri;
    if (!root) return [];
    try {
      const entries = await vscode.workspace.fs.readDirectory(root);
      return groupsFromEntries(entries.map(([name, type]) => ({ name, kind: type === vscode.FileType.Directory ? 'dir' : 'file' } satisfies DirEntry)));
    } catch {
      return [];
    }
  }

  /** 绑定一个组并记住；传 undefined 解绑 */
  async bindGroup(name: string | undefined): Promise<void> {
    this.boundGroup = name;
    await this.state?.update(BOUND_GROUP_KEY, name);
  }

  /**
   * 文档库模式下自动绑定：同名组 → 唯一组；否则保留当前（若仍存在）。
   * 返回绑定的组名与原因，供调用方决定是否提示用户选择。
   */
  async autoBindGroup(): Promise<{ group?: string; reason: AutoBindReason }> {
    if (!this.libraryMode) return { reason: 'none' };
    const r = await resolveBinding({
      listGroups: () => this.listGroups(),
      workspaceName: this.workspaceFolder?.name ?? '',
      current: this.boundGroup,
    });
    if (r.changed) await this.bindGroup(r.group);
    return { group: r.group, reason: r.reason };
  }

  docUri(folder: DocFolder | typeof EXPORT_FOLDER, name: string): vscode.Uri | undefined {
    const root = this.rootUri;
    if (!root) return undefined;
    return vscode.Uri.joinPath(root, folder, name);
  }

  async exists(uri: vscode.Uri): Promise<boolean> {
    try {
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch {
      return false;
    }
  }

  async read(uri: vscode.Uri): Promise<string> {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return new TextDecoder('utf-8').decode(bytes);
  }

  async write(uri: vscode.Uri, text: string): Promise<void> {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
  }

  async listDocUris(folder: DocFolder): Promise<vscode.Uri[]> {
    const root = this.rootUri;
    if (!root) return [];
    const dir = vscode.Uri.joinPath(root, folder);
    try {
      const entries = await vscode.workspace.fs.readDirectory(dir);
      return entries
        .filter(([name, type]) => type === vscode.FileType.File && name.endsWith('.md'))
        .map(([name]) => vscode.Uri.joinPath(dir, name));
    } catch {
      return [];
    }
  }

  /** 读出全部文档（plans + notes + readings），已解析；类型以所在目录为准 */
  async listDocs(): Promise<ContextDoc[]> {
    const out: ContextDoc[] = [];
    for (const folder of DOC_FOLDERS) {
      for (const uri of await this.listDocUris(folder)) {
        try {
          const text = await this.read(uri);
          out.push({
            relPath: this.relPath(uri),
            text,
            doc: parseDocument(text, uri.fsPath, FOLDER_KIND[folder]),
          });
        } catch {
          // 单个文件读失败不拖垮整棵树
        }
      }
    }
    return out;
  }

  /**
   * 文档的标识路径：在工作区内给相对路径；文档库模式下文档可能在工作区外，
   * 这时给绝对路径（posix）。两种都能被 absUri 解析回原 Uri。
   */
  relPath(uri: vscode.Uri): string {
    const folder = this.workspaceFolder;
    if (!folder) return uri.fsPath.replace(/\\/g, '/');
    const rel = path.relative(folder.uri.fsPath, uri.fsPath);
    // 文档库模式：组目录常在别的盘/别的目录，相对路径会是 ../.. 一串；
    // 直接给绝对路径更清楚，且 absUri 仍能解析（path.resolve 遇绝对路径原样返回）
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return uri.fsPath.replace(/\\/g, '/');
    return rel.replace(/\\/g, '/');
  }

  /** 工作区相对路径 → 绝对 Uri（绝对路径原样返回，文档库模式下的文档也走这里） */
  absUri(relPath: string): vscode.Uri | undefined {
    if (path.isAbsolute(relPath)) return vscode.Uri.file(relPath);
    const folder = this.workspaceFolder;
    if (!folder) return undefined;
    return vscode.Uri.file(path.resolve(folder.uri.fsPath, relPath));
  }

  /** 初始化阅读仓库目录与说明文件 */
  async init(): Promise<vscode.Uri> {
    const root = this.rootUri;
    if (!root) {
      throw new Error(this.libraryMode ? '还没有绑定项目组：先在设置里填文档库目录，再选一个组' : '没有打开工作区');
    }
    for (const folder of DOC_FOLDERS) {
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(root, folder));
    }
    const readme = vscode.Uri.joinPath(root, 'README.md');
    if (!(await this.exists(readme))) {
      await this.write(readme, REPO_README);
    }
    return root;
  }

  /** 初始化文档库根目录与说明文件（不创建任何组） */
  async initLibrary(): Promise<vscode.Uri> {
    const root = this.libraryRootUri;
    if (!root) throw new Error('没有设置文档库目录');
    await vscode.workspace.fs.createDirectory(root);
    const readme = vscode.Uri.joinPath(root, 'README.md');
    if (!(await this.exists(readme))) {
      await this.write(readme, LIBRARY_README);
    }
    return root;
  }

  /** 文件路径 → 批注文档 Uri（每个文件一份批注，条目按时间追加） */
  notesUriFor(relFilePath: string): vscode.Uri | undefined {
    const slug = relFilePath.replace(/\\/g, '/').replace(/[^a-zA-Z0-9._-]+/g, '__');
    return this.docUri('notes', `${slug}.md`);
  }
}

export const REPO_README = `# 阅读仓库（Read Repo）

这个目录是 **Read Repo** 扩展的全部数据落盘位置。没有任何数据库、没有隐藏状态，
每个文件都是普通 Markdown，可以直接读、可以进 Git、可以交给任意 AI。

\`\`\`
.vs-read-repo/
  README.md          本文件
  plans/*.md         阅读计划（有序步骤，@file 指向代码位置）
  notes/*.md         我自己的批注与提问（每个被读的文件一份，条目按提问顺序追加）
  readings/*.md      AI 生成的阅读批注（源码解析，只读参考，不算我的提问）
\`\`\`

三个目录分工明确：\`plans/\` 与 \`readings/\` 放 AI 生成的内容（计划、源码解析），
而 \`notes/\` **只放你自己记的批注和提问**——侧栏「批注与提问」树只列它。

## 文档格式

文档 = Markdown + 行首指令（VSR DSL）：

\`\`\`markdown
---
vsr: 1
kind: plan
id: myrepo-onboarding
title: myrepo 阅读顺序
---

# myrepo 阅读顺序

## 1. 怎么跑起来

@file README.md 1-40
@note 先建立整体印象。
\`\`\`

指令表：

| 指令 | 含义 |
| --- | --- |
| \`@file <路径> [行号]\` | 定位文件与行号，可点击跳转 |
| \`@note <文本>\` | 要点 |
| \`@ask <问题>\` | 我自己的提问（会被收集成 AI 上下文） |
| \`@answer <回答>\` | 回答 |
| \`@tag <标签>\` | 自由标签 |
| \`@status <状态>\` | 状态标记 |

行号写法：\`a.ts:12\`、\`a.ts 12\`、\`a.ts 12-40\` 等价。

## 常见用法

1. 命令面板 → 「Read Repo: 复制「AI 规划阅读顺序」提示词」→ 粘给 AI → AI 吐出计划 Markdown
   （AI 只排顺序，\`@ask\` / \`@answer\` 由你自己写；导入时 AI 顺手写的那两行会被丢掉）
2. 命令面板 → 「Read Repo: 从剪贴板导入阅读计划」→ 侧栏出现有序步骤，点任意条目跳到代码行
3. 读代码时选中一段 → 「Read Repo: 对当前文件提问」→ 提问按顺序记进 \`notes/\`
4. 命令面板 → 「Read Repo: 复制 AI 上下文（整个阅读仓库）」→ 整个目录喂给 AI
5. 拿到回答后 → 「Read Repo: 回填 AI 回答」→ 回答写回对应条目
`;
