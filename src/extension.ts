import * as vscode from 'vscode';
import { EXPORT_FOLDER, RepoStore } from './storage/store.ts';
import { PlansTreeProvider } from './views/plansTree.ts';
import { NotesTreeProvider } from './views/notesTree.ts';
import { ReadingViewPanel } from './views/readingView.ts';
import { VsrDocumentLinkProvider } from './providers/documentLinks.ts';
import { buildAiContext, buildOpenQuestionContext, collectOpenQuestions } from './core/context.ts';
import { appendAnswer, appendEntry, ensureFrontMatter, notesTemplate, planTemplate, stripAiQuestions, validateDoc } from './core/edit.ts';
import { planPrompt } from './core/spec.ts';
import { toPlainMarkdown } from './core/export.ts';
import { buildFlowDoc, flowFileName } from './core/flow.ts';

export function activate(context: vscode.ExtensionContext): void {
  const store = new RepoStore(context.workspaceState);
  const plans = new PlansTreeProvider(store);
  // 「批注与提问」只放我自己写的；AI 生成的源码解析在「阅读批注」
  const notes = new NotesTreeProvider(store, {
    kind: 'notes',
    emptyLabel: '还没有批注',
    emptyHint: '选中代码 → 对当前文件提问',
    emptyCommand: 'vsr.askAboutFile',
  });
  const readings = new NotesTreeProvider(store, {
    kind: 'reading',
    emptyLabel: '还没有阅读批注',
    emptyHint: 'AI 生成的源码解析放 readings/',
  });

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('vsr.plans', plans),
    vscode.window.registerTreeDataProvider('vsr.notes', notes),
    vscode.window.registerTreeDataProvider('vsr.readings', readings),
    vscode.languages.registerDocumentLinkProvider(
      { scheme: 'file' },
      new VsrDocumentLinkProvider(store),
    ),
  );

  const refreshAll = () => {
    plans.refresh();
    notes.refresh();
    readings.refresh();
  };

  // 文档库模式：状态栏显示当前绑定的组，点一下切换（多选，不用手输）
  const groupStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  groupStatus.command = 'vsr.selectGroup';
  context.subscriptions.push(groupStatus);
  const syncGroupStatus = () => {
    if (!store.libraryMode) {
      groupStatus.hide();
      return;
    }
    const group = store.group;
    groupStatus.text = group ? `$(library) ${group}` : '$(library) 选择项目组';
    groupStatus.tooltip = group ? `当前项目组：${group}（点击切换）` : '还没有绑定项目组（点击选择）';
    groupStatus.show();
  };

  // 文档库模式的开关键，菜单/命令的 when 条件用得到
  const syncLibraryContext = () =>
    vscode.commands.executeCommand('setContext', 'vsr.libraryMode', store.libraryMode);

  // 阅读仓库根目录会随「绑定组 / 切换模式」变化，watcher 跟着重建
  let watcher: vscode.FileSystemWatcher | undefined;
  const retargetWatcher = () => {
    watcher?.dispose();
    watcher = undefined;
    const root = store.rootUri;
    if (!root) return;
    watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*.md'));
    watcher.onDidCreate(() => refreshAll());
    watcher.onDidChange(() => refreshAll());
    watcher.onDidDelete(() => refreshAll());
    context.subscriptions.push(watcher);
  };

  // 文档库模式：启动时自动绑定组，并在组名变化时刷新两棵树
  const autoBind = async (announce: boolean) => {
    await syncLibraryContext();
    if (!store.libraryMode) {
      syncGroupStatus();
      return;
    }
    const { group, reason } = await store.autoBindGroup();
    retargetWatcher();
    refreshAll();
    syncGroupStatus();
    if (announce && group) {
      const why = reason === 'name' ? '按工作区名自动绑定' : '已绑定唯一项目组';
      vscode.window.showInformationMessage(`Read Repo：${why}「${group}」`);
    }
  };
  void autoBind(false);
  retargetWatcher();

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
      // 隐藏目录（含阅读仓库自己）与点文件不喂给 AI
      .filter((p) => !p.split('/').some((seg) => seg.startsWith('.')))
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
    // 提问与批注由读者自己维护：AI 生成计划时顺手写的 @ask / @answer 一律丢掉
    const stripped = stripAiQuestions(text);
    const content = ensureFrontMatter(stripped.text, { id, title, kind: 'plan', date });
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
    const ignored = stripped.removed ? `，已忽略 AI 写的 ${stripped.removed} 行提问/回答` : '';
    vscode.window.showInformationMessage(`已导入 ${check.steps} 个步骤 / ${check.locations} 处定位${ignored}`);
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

  /**
   * 计划行上的按钮：把这份计划展开成「完整阅读流程」Markdown（每步能学到什么、
   * 能养成什么习惯），写到 export/ 并打开。参数既可以是树条目（取 id 里的
   * relPath），也可以是直接传进来的 relPath。
   */
  register('vsr.openFlowDoc', async (arg?: { id?: string; relPath?: string } | string) => {
    const fromItem = typeof arg === 'object' && arg ? arg.id : undefined;
    const relPath =
      typeof arg === 'string'
        ? arg
        : arg?.relPath ??
          (fromItem?.startsWith('plan:') ? fromItem.slice('plan:'.length) : undefined);
    const docs = await store.listDocs();
    const plans = docs.filter((d) => d.doc.kind === 'plan');
    let plan = relPath ? plans.find((d) => d.relPath === relPath) : undefined;
    if (!plan && !relPath) {
      // 标题栏按钮没带参数：只有一份计划就直接用，多份让用户挑
      if (plans.length === 1) plan = plans[0];
      else if (plans.length > 1) {
        const picked = await vscode.window.showQuickPick(
          plans.map((p) => ({
            label: p.doc.title,
            description: `${p.doc.sections.filter((s) => s.level >= 2).length} 步`,
            p,
          })),
          { title: '生成哪份计划的完整阅读流程？' },
        );
        plan = picked?.p;
      }
    }
    if (!plan) {
      vscode.window.showWarningMessage('没找到这份阅读计划，先刷新一下「阅读计划」树');
      return;
    }
    // 不调 store.init()：生成流程文档不该顺带建 notes/ 等目录，store.write 会自己建 export/
    const date = new Date().toISOString().slice(0, 10);
    const markdown = buildFlowDoc(plan.doc, { group: store.group, date });
    const uri = store.docUri(EXPORT_FOLDER, flowFileName(plan.doc));
    if (!uri) return;
    await store.write(uri, markdown);
    refreshAll();
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, { preview: true });
    const steps = plan.doc.sections.filter((s) => s.level >= 2).length;
    vscode.window.showInformationMessage(
      `已生成「${plan.doc.title}」的完整阅读流程（${steps} 步）→ ${vscode.workspace.asRelativePath(uri)}`,
    );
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

  register('vsr.chooseLibraryDir', async () => {
    const picked = await vscode.window.showOpenDialog({
      title: '选择文档库目录（第一层每个子目录是一个项目组）',
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '用这个目录',
    });
    if (!picked?.length) return;
    await store.setLibraryDir(picked[0].fsPath);
    // 换了目录，之前绑定的组名多半不再适用，先解绑再按规则重绑
    await store.bindGroup(undefined);
    await autoBind(false);
    const groups = await store.listGroups();
    if (!groups.length) {
      vscode.window.showInformationMessage('已记住这个文档库目录；里面还没有项目组，可以先用「初始化文档库」建一个');
      return;
    }
    if (!store.group) {
      // 多组又不同名：直接让用户挑一个，省一步
      await vscode.commands.executeCommand('vsr.selectGroup');
      return;
    }
    vscode.window.showInformationMessage(`已记住文档库目录，当前项目组「${store.group}」`);
  });

  register('vsr.selectGroup', async () => {
    if (!store.libraryMode) {
      const answer = await vscode.window.showWarningMessage(
        '还没有指定文档库目录：每个工作区单独选一次即可（记住后重开仍在）',
        '选择文档库目录',
      );
      if (answer) await vscode.commands.executeCommand('vsr.chooseLibraryDir');
      return;
    }
    const groups = await store.listGroups();
    if (!groups.length) {
      vscode.window.showWarningMessage('文档库里还没有项目组：每个子目录就是一个组');
      return;
    }
    const current = store.group;
    const picked = await vscode.window.showQuickPick(
      groups.map((g) => ({ label: g.name, description: g.name === current ? '当前' : '' })),
      { title: '绑定哪个项目组？', matchOnDescription: true },
    );
    if (!picked) return;
    await store.bindGroup(picked.label);
    retargetWatcher();
    refreshAll();
    syncGroupStatus();
    vscode.window.showInformationMessage(`已绑定项目组「${picked.label}」`);
  });

  register('vsr.initLibrary', async () => {
    if (!store.libraryMode) {
      const answer = await vscode.window.showWarningMessage(
        '还没有指定文档库目录：先选一个目录（每个工作区单独选一次）',
        '选择文档库目录',
      );
      if (answer) await vscode.commands.executeCommand('vsr.chooseLibraryDir');
      return;
    }
    await store.initLibrary();
    const groups = await store.listGroups();
    if (!groups.length) {
      const name = await vscode.window.showInputBox({ prompt: '先建一个项目组（目录名，例如 magpie）', placeHolder: 'magpie' });
      if (name) await store.bindGroup(name);
    }
    await store.init();
    await syncLibraryContext();
    retargetWatcher();
    refreshAll();
    syncGroupStatus();
    vscode.window.showInformationMessage('文档库已初始化');
  });

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (!e.affectsConfiguration('vsr.libraryDir')) return;
      await autoBind(true);
    }),
  );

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
