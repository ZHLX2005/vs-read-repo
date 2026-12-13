import * as vscode from 'vscode';
import { EXPORT_FOLDER, RepoStore } from './storage/store.ts';
import { PlansTreeProvider } from './views/plansTree.ts';
import { NotesTreeProvider } from './views/notesTree.ts';
import { ReadingViewPanel } from './views/readingView.ts';
import { VsrDocumentLinkProvider } from './providers/documentLinks.ts';
import { buildAiContext, buildOpenQuestionContext, collectOpenQuestions } from './core/context.ts';
import { appendAnswer, appendEntry, ensureFrontMatter, notesTemplate, planTemplate, validateDoc } from './core/edit.ts';
import { planPrompt } from './core/spec.ts';

export function activate(context: vscode.ExtensionContext): void {
  const store = new RepoStore();
  const plans = new PlansTreeProvider(store);
  const notes = new NotesTreeProvider(store);

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('vsr.plans', plans),
    vscode.window.registerTreeDataProvider('vsr.notes', notes),
    vscode.languages.registerDocumentLinkProvider(
      { scheme: 'file' },
      new VsrDocumentLinkProvider(store),
    ),
  );

  const refreshAll = () => {
    plans.refresh();
    notes.refresh();
  };

  const root = store.rootUri;
  if (root) {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, '**/*.md'),
    );
    watcher.onDidCreate(() => refreshAll());
    watcher.onDidChange(() => refreshAll());
    watcher.onDidDelete(() => refreshAll());
    context.subscriptions.push(watcher);
  }

  const register = (name: string, fn: (...args: any[]) => unknown) =>
    context.subscriptions.push(vscode.commands.registerCommand(name, fn));

  register('vsr.init', async () => {
    await store.init();
    refreshAll();
    vscode.window.showInformationMessage('阅读仓库已初始化');
  });

  register('vsr.newPlan', async () => {
    const title = await vscode.window.showInputBox({ prompt: '阅读计划标题', placeHolder: '例如：deepseek-harness 阅读顺序' });
    if (!title) return;
    const repo = await vscode.window.showInputBox({ prompt: '仓库名（可留空）', placeHolder: '例如：deepseek-harness' });
    await store.init();
    const id = slugify(title);
    const uri = store.docUri('plans', `${id}.md`);
    if (!uri) return;
    const date = new Date().toISOString().slice(0, 10);
    await store.write(uri, planTemplate({ id, title, repo: repo || undefined, date }));
    refreshAll();
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
  });

  register('vsr.promptForPlan', async () => {
    const folder = store.workspaceFolder;
    if (!folder) {
      vscode.window.showWarningMessage('请先打开一个工作区');
      return;
    }
    const limit = vscode.workspace.getConfiguration('vsr').get<number>('planPromptFileLimit') ?? 400;
    const uris = await vscode.workspace.findFiles('**/*', '**/{node_modules,.git,dist,build,out,target,.next,vendor}/**', limit + 1);
    const fileList = uris
      .map((u) => vscode.workspace.asRelativePath(u, false).replace(/\\/g, '/'))
      .filter((p) => !p.includes('/.'))
      .sort();
    const extra = vscode.workspace.getConfiguration('vsr').get<string>('planPromptExtra') ?? '';
    const prompt = planPrompt({
      repoName: folder.name,
      fileList,
      extra,
      maxFiles: limit,
    });
    await vscode.env.clipboard.writeText(prompt);
    vscode.window.showInformationMessage(`规划提示词已复制（含 ${Math.min(fileList.length, limit)} 个文件）`);
  });

  register('vsr.importPlan', async () => {
    const text = await vscode.env.clipboard.readText();
    if (!text.trim()) {
      vscode.window.showWarningMessage('剪贴板是空的');
      return;
    }
    const title = await vscode.window.showInputBox({ prompt: '这份计划叫什么？', value: 'AI 阅读顺序' });
    if (!title) return;
    const id = slugify(title);
    const date = new Date().toISOString().slice(0, 10);
    const content = ensureFrontMatter(text, { id, title, kind: 'plan', date });
    const check = validateDoc(content);
    if (!check.ok) {
      const answer = await vscode.window.showWarningMessage(
        `导入内容有问题：${check.problems.join('；')}`,
        '仍然导入',
        '取消',
      );
      if (answer !== '仍然导入') return;
    }
    await store.init();
    const uri = store.docUri('plans', `${id}.md`);
    if (!uri) return;
    await store.write(uri, content);
    refreshAll();
    vscode.window.showInformationMessage(`已导入 ${check.steps} 个步骤 / ${check.locations} 处定位`);
  });

  register('vsr.addAnnotation', async (arg?: { relPath?: string }) => {
    const editor = vscode.window.activeTextEditor;
    if (!editor && !arg?.relPath) {
      vscode.window.showWarningMessage('先打开一个文件');
      return;
    }
    const relPath = arg?.relPath ?? vscode.workspace.asRelativePath(editor!.document.uri, false).replace(/\\/g, '/');
    const selection = editor ? editor.selection : undefined;
    const start = selection && !selection.isEmpty ? selection.start.line + 1 : undefined;
    const end = selection && !selection.isEmpty ? selection.end.line + 1 : undefined;
    const note = await vscode.window.showInputBox({ prompt: `对 ${relPath} 记一句什么？`, placeHolder: '这条代码为什么值得注意' });
    if (note === undefined) return;
    await appendToNotes(store, relPath, start, end, { note, question: undefined });
  });

  register('vsr.askAboutFile', async (arg?: { relPath?: string }) => {
    const editor = vscode.window.activeTextEditor;
    if (!editor && !arg?.relPath) {
      vscode.window.showWarningMessage('先打开一个文件');
      return;
    }
    const relPath = arg?.relPath ?? vscode.workspace.asRelativePath(editor!.document.uri, false).replace(/\\/g, '/');
    const selection = editor ? editor.selection : undefined;
    const start = selection && !selection.isEmpty ? selection.start.line + 1 : undefined;
    const end = selection && !selection.isEmpty ? selection.end.line + 1 : undefined;
    const question = await vscode.window.showInputBox({ prompt: `想问 ${relPath} 的什么？`, placeHolder: '这个函数什么时候会被调用？' });
    if (!question) return;
    await appendToNotes(store, relPath, start, end, { note: undefined, question });
  });

  register('vsr.applyAnswer', async () => {
    const docs = await store.listDocs();
    const open = collectOpenQuestions(docs);
    if (!open.length) {
      vscode.window.showInformationMessage('没有待回答的问题');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      open.map((q, i) => ({
        label: `${i + 1}. ${q.question}`,
        description: q.location ? `${q.location.path}${q.location.start ? `:${q.location.start}` : ''}` : q.docRelPath,
        detail: `来源：${q.docRelPath}`,
        q,
      })),
      { title: '选一条要回填的问题', matchOnDescription: true, matchOnDetail: true },
    );
    if (!picked) return;
    const mode = await vscode.window.showQuickPick(['手动输入回答', '从剪贴板粘贴回答'], { title: '回答怎么给？' });
    if (!mode) return;
    let answer: string | undefined;
    if (mode === '手动输入回答') {
      answer = await vscode.window.showInputBox({ prompt: 'AI 的回答', placeHolder: '粘贴或输入回答' });
    } else {
      answer = await vscode.env.clipboard.readText();
    }
    if (!answer?.trim()) return;

    const doc = docs.find((d) => d.relPath === picked.q.docRelPath);
    if (!doc) return;
    const uri = store.absUri(doc.relPath);
    if (!uri) return;
    const text = await store.read(uri);
    await store.write(uri, appendAnswer(text, picked.q.sectionIndex, answer.trim()));
    refreshAll();
    vscode.window.showInformationMessage('回答已回填');
  });

  register('vsr.copyAiContext', async () => {
    const docs = await store.listDocs();
    if (!docs.length) {
      vscode.window.showWarningMessage('阅读仓库还是空的');
      return;
    }
    await vscode.env.clipboard.writeText(buildAiContext(docs));
    vscode.window.showInformationMessage(`已复制 ${docs.length} 份文档的 AI 上下文`);
  });

  register('vsr.copyOpenQuestions', async () => {
    const docs = await store.listDocs();
    const open = collectOpenQuestions(docs);
    if (!open.length) {
      vscode.window.showInformationMessage('没有待回答的问题');
      return;
    }
    await vscode.env.clipboard.writeText(buildOpenQuestionContext(docs));
    vscode.window.showInformationMessage(`已复制 ${open.length} 个待回答问题`);
  });

  register('vsr.openLocation', async (arg: { relPath: string; start?: number; end?: number }) => {
    if (!arg?.relPath) return;
    const uri = store.absUri(arg.relPath);
    if (!uri) return;
    let doc: vscode.TextDocument;
    try {
      doc = await vscode.workspace.openTextDocument(uri);
    } catch {
      vscode.window.showWarningMessage(`找不到文件：${arg.relPath}`);
      return;
    }
    const editor = await vscode.window.showTextDocument(doc, { preview: true });
    if (arg.start) {
      const start = new vscode.Position(Math.max(arg.start - 1, 0), 0);
      const end = new vscode.Position(Math.max((arg.end ?? arg.start) - 1, 0), 0);
      editor.selection = new vscode.Selection(start, end);
      editor.revealRange(new vscode.Range(start, end), vscode.TextEditorRevealType.InCenter);
    }
  });

  register('vsr.openReadingView', async (relPath?: string) => {
    const docs = await store.listDocs();
    const plans = docs.filter((d) => d.doc.kind === 'plan');
    const target = relPath ?? plans[0]?.relPath;
    if (!target) {
      vscode.window.showWarningMessage('还没有阅读计划');
      return;
    }
    await ReadingViewPanel.show(context, store, target);
  });

  register('vsr.openNotesAt', async (relPath: string, line?: number) => {
    const uri = store.absUri(relPath);
    if (!uri) return;
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc, { preview: true });
    if (line) {
      const pos = new vscode.Position(Math.max(line - 1, 0), 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    }
  });

  register('vsr.exportMarkdown', async () => {
    const docs = await store.listDocs();
    if (!docs.length) {
      vscode.window.showWarningMessage('阅读仓库还是空的');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      docs.map((d) => ({ label: d.doc.title, description: d.relPath, d })),
      { title: '导出哪一份？' },
    );
    if (!picked) return;
    const plain = toPlainMarkdown(picked.d.text);
    const uri = store.docUri(EXPORT_FOLDER, `${slugify(picked.d.doc.title)}.md`);
    if (!uri) return;
    await store.write(uri, plain);
    refreshAll();
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    vscode.window.showInformationMessage('已导出为纯 Markdown');
  });

  register('vsr.revealInExplorer', async (arg?: { relPath?: string }) => {
    const relPath = arg?.relPath;
    if (!relPath) return;
    const uri = store.absUri(relPath);
    if (!uri) return;
    await vscode.commands.executeCommand('revealInExplorer', uri);
  });

  register('vsr.refresh', () => refreshAll());
}

async function appendToNotes(
  store: RepoStore,
  relPath: string,
  start: number | undefined,
  end: number | undefined,
  body: { note?: string; question?: string },
): Promise<void> {
  await store.init();
  const uri = store.notesUriFor(relPath);
  if (!uri) return;
  const exists = await store.exists(uri);
  const title = relPath;
  let text: string;
  if (exists) {
    text = await store.read(uri);
  } else {
    const id = slugify(relPath);
    text = notesTemplate({ id, title, date: new Date().toISOString().slice(0, 10) });
  }
  const loc = { path: relPath, start, end };
  const label = start ? `${relPath}:${start}${end && end !== start ? `-${end}` : ''}` : relPath;
  const now = new Date();
  const stamp = `${now.toISOString().slice(0, 10)} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  await store.write(uri, appendEntry(text, { title: label, location: loc, note: body.note, question: body.question, timestamp: stamp }));
  vscode.window.showInformationMessage(`已记入 ${relPath}`);
  vscode.commands.executeCommand('workbench.view.extension.vsr');
}

export function slugify(input: string): string {
  return (
    input
      .trim()
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .toLowerCase() || 'doc'
  );
}

/** 去掉 front-matter，把指令行转成人类可读的纯 Markdown */
export function toPlainMarkdown(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inFrontMatter = false;
  let frontMatterDone = false;
  for (const line of lines) {
    if (!frontMatterDone && line.trim() === '---') {
      if (inFrontMatter) {
        frontMatterDone = true;
        continue;
      }
      inFrontMatter = true;
      continue;
    }
    if (inFrontMatter && !frontMatterDone) continue;
    const m = /^[ \t]*@(file|ask|answer|note|tag|status)[ \t]*(.*)$/.exec(line);
    if (m) {
      const [kind, payload] = [m[1], m[2]];
      const prefix =
        kind === 'file' ? '📄' : kind === 'ask' ? '❓' : kind === 'answer' ? '💬' : kind === 'note' ? '📝' : '•';
      out.push(`${prefix} ${payload}`);
      continue;
    }
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
