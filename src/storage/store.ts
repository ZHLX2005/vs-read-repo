import * as vscode from 'vscode';
import * as path from 'path';
import type { ContextDoc } from '../core/context.ts';
import { parseDocument } from '../core/parse.ts';

/** 阅读仓库目录里的文档：plans/ 是阅读计划，notes/ 是批注与提问 */
export const DOC_FOLDERS = ['plans', 'notes'] as const;
export type DocFolder = (typeof DOC_FOLDERS)[number];
/** 导出目录只写不读，不参与文档列表 */
export const EXPORT_FOLDER = 'export';

export class RepoStore {

  get workspaceFolder(): vscode.WorkspaceFolder | undefined {
    return vscode.workspace.workspaceFolders?.[0];
  }

  get rootDirName(): string {
    return vscode.workspace.getConfiguration('vsr').get<string>('rootDir') || '.vs-read-repo';
  }

  /** 阅读仓库根目录 */
  get rootUri(): vscode.Uri | undefined {
    const folder = this.workspaceFolder;
    if (!folder) return undefined;
    return vscode.Uri.joinPath(folder.uri, this.rootDirName);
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

  /** 读出全部文档（plans + notes），已解析 */
  async listDocs(): Promise<ContextDoc[]> {
    const out: ContextDoc[] = [];
    for (const folder of DOC_FOLDERS) {
      for (const uri of await this.listDocUris(folder)) {
        try {
          const text = await this.read(uri);
          out.push({
            relPath: this.relPath(uri),
            text,
            doc: parseDocument(text, uri.fsPath),
          });
        } catch {
          // 单个文件读失败不拖垮整棵树
        }
      }
    }
    return out;
  }

  /** 相对工作区根目录的 posix 路径 */
  relPath(uri: vscode.Uri): string {
    const folder = this.workspaceFolder;
    if (!folder) return uri.path.replace(/^\//, '');
    const rel = path.relative(folder.uri.fsPath, uri.fsPath);
    return rel.replace(/\\/g, '/');
  }

  /** 工作区相对路径 → 绝对 Uri */
  absUri(relPath: string): vscode.Uri | undefined {
    const folder = this.workspaceFolder;
    if (!folder) return undefined;
    return vscode.Uri.file(path.resolve(folder.uri.fsPath, relPath));
  }

  /** 初始化阅读仓库目录与说明文件 */
  async init(): Promise<vscode.Uri> {
    const root = this.rootUri;
    if (!root) throw new Error('没有打开工作区');
    for (const folder of DOC_FOLDERS) {
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(root, folder));
    }
    const readme = vscode.Uri.joinPath(root, 'README.md');
    if (!(await this.exists(readme))) {
      await this.write(readme, REPO_README);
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
  notes/*.md         批注与提问（每个被读的文件一份，条目按提问顺序追加）
\`\`\`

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
@ask 最小可运行示例在哪？
\`\`\`

指令表：

| 指令 | 含义 |
| --- | --- |
| \`@file <路径> [行号]\` | 定位文件与行号，可点击跳转 |
| \`@note <文本>\` | 要点 |
| \`@ask <问题>\` | 提问（会被收集成 AI 上下文） |
| \`@answer <回答>\` | 回答 |
| \`@tag <标签>\` | 自由标签 |
| \`@status <状态>\` | 状态标记 |

行号写法：\`a.ts:12\`、\`a.ts 12\`、\`a.ts 12-40\` 等价。

## 常见用法

1. 命令面板 → 「Read Repo: 复制「AI 规划阅读顺序」提示词」→ 粘给 AI → AI 吐出计划 Markdown
2. 命令面板 → 「Read Repo: 从剪贴板导入阅读计划」→ 侧栏出现有序步骤，点任意条目跳到代码行
3. 读代码时选中一段 → 「Read Repo: 对当前文件提问」→ 提问按顺序记进 \`notes/\`
4. 命令面板 → 「Read Repo: 复制 AI 上下文（整个阅读仓库）」→ 整个目录喂给 AI
5. 拿到回答后 → 「Read Repo: 回填 AI 回答」→ 回答写回对应条目
`;
