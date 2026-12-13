import * as vscode from 'vscode';
import { EXPORT_FOLDER, RepoStore } from './storage/store.ts';
import { PlansTreeProvider } from './views/plansTree.ts';
import { ReadingViewPanel } from './views/readingView.ts';
import { VsrDocumentLinkProvider } from './providers/documentLinks.ts';
import { buildAiContext } from './core/context.ts';
import { ensureFrontMatter, planTemplate, stripAiQuestions, validateDoc } from './core/edit.ts';
import { planPrompt, questionPrompt } from './core/spec.ts';
import { locatorLabel, resolveLocator, suggestLocator } from './core/locate.ts';
import type { Locator } from './core/types.ts';
import { toPlainMarkdown } from './core/export.ts';
import { buildFlowDoc, flowFileName } from './core/flow.ts';

export function activate(context: vscode.ExtensionContext): void {
  const store = new RepoStore(context.workspaceState);
  const plans = new PlansTreeProvider(store);

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('vsr.plans', plans),
    vscode.languages.registerDocumentLinkProvider(
      { scheme: 'file' },
      new VsrDocumentLinkProvider(store),
    ),
  );

  const refreshAll = () => {
    plans.refresh();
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

  /**
   * 带着问题要一份阅读计划：提问不再走「批注 → 回填」那条链，而是直接把问题
   * 交给 AI，让它产出一份完整的阅读计划（每步都有 @file），导入后即可按序读。
   */
  register('vsr.askForPlan', async () => {
    const folder = store.workspaceFolder;
    if (!folder) {
      vscode.window.showWarningMessage('请先打开一个工作区');
      return;
    }
    const question = await vscode.window.showInputBox({
      prompt: '你想弄明白什么？',
      placeHolder: '例如：插件是怎么被宿主加载并限制权限的？',
    });
    if (!question?.trim()) return;
    const limit = vscode.workspace.getConfiguration('vsr').get<number>('planPromptFileLimit') ?? 400;
    const uris = await vscode.workspace.findFiles('**/*', '**/{node_modules,.git,dist,build,out,target,.next,vendor}/**', limit + 1);
    const fileList = uris
      .map((u) => vscode.workspace.asRelativePath(u, false).replace(/\\/g, '/'))
      .filter((p) => !p.split('/').some((seg) => seg.startsWith('.')))
      .sort();
    const extra = vscode.workspace.getConfiguration('vsr').get<string>('planPromptExtra') ?? '';
    const prompt = questionPrompt({
      repoName: folder.name,
      question: question.trim(),
      fileList,
      extra,
      maxFiles: limit,
    });
    await vscode.env.clipboard.writeText(prompt);
    vscode.window.showInformationMessage('已复制「带问题」的阅读计划提示词；AI 回复后走「导入阅读计划」');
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

  /** 把选中代码变成一个可粘进计划的定位器：`@class Foo` 或 `@text "…"` */
  register('vsr.copyLocator', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('先打开一个文件');
      return;
    }
    const relPath = vscode.workspace.asRelativePath(editor.document.uri, false).replace(/\\/g, '/');
    const selection = editor.selection;
    if (selection.isEmpty) {
      vscode.window.showWarningMessage('先选中要定位的代码');
      return;
    }
    const text = editor.document.getText();
    const startLine = selection.start.line + 1;
    const picked = editor.document.getText(selection);
    const suggestion = suggestLocator(text, startLine, picked);
    if (!suggestion) {
      vscode.window.showWarningMessage('没能在选区里找出可复用的定位器（试试选中一整段类/函数）');
      return;
    }
    const snippet = `@file ${relPath} ${locatorLabel(suggestion.locator)}`;
    await vscode.env.clipboard.writeText(snippet);
    vscode.window.showInformationMessage(
      suggestion.unique
        ? `已复制定位器：${snippet}`
        : `已复制定位器：${snippet}（这段代码在文件里不唯一，可能需要改用 @class 或更长的片段）`,
    );
  });

  register('vsr.openLocation', async (arg: { relPath: string; start?: number; end?: number; locator?: Locator }) => {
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
    let start = arg.start;
    let end = arg.end;
    if (arg.locator) {
      const resolved = resolveLocator(doc.getText(), arg.locator, arg.start);
      if (resolved) {
        start = resolved.start;
        end = resolved.end;
      } else {
        vscode.window.showWarningMessage(
          `定位器 ${locatorLabel(arg.locator)} 在 ${arg.relPath} 里没有命中` + (arg.start ? `，回退到第 ${arg.start} 行` : ''),
        );
      }
    }
    if (start) {
      const startPos = new vscode.Position(Math.max(start - 1, 0), 0);
      const endPos = new vscode.Position(Math.max((end ?? start) - 1, 0), 0);
      editor.selection = new vscode.Selection(startPos, endPos);
      editor.revealRange(new vscode.Range(startPos, endPos), vscode.TextEditorRevealType.InCenter);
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
    // 不调 store.init()：生成流程文档不该顺带建 plans/ 等目录，store.write 会自己建 export/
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
