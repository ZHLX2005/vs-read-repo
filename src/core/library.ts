/**
 * 文档库（library）——项目组发现与绑定的纯逻辑，不依赖 vscode，便于单测。
 *
 * 布局：文档库根目录的第一层每个子目录是一个「项目组」；组目录内部与内嵌
 * 阅读仓库同构（plans/ 放阅读计划，notes/ 放批注）。这样「绑定一个组」就等于
 * 「把阅读仓库的根指到某个组目录」，其余逻辑完全复用。
 */

export interface DirEntry {
  name: string;
  kind: 'dir' | 'file';
}

export interface GroupInfo {
  /** 目录名，即绑定值 */
  name: string;
}

/** 组名归一：忽略大小写、空格与下划线，统一成连字符，便于同名匹配 */
export function normalizeGroupName(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** 文档库第一层的目录就是项目组；隐藏目录、文件、重名都不算 */
export function groupsFromEntries(entries: DirEntry[]): GroupInfo[] {
  const seen = new Set<string>();
  const out: GroupInfo[] = [];
  for (const e of entries) {
    if (e.kind !== 'dir') continue;
    if (!e.name || e.name.startsWith('.')) continue;
    if (seen.has(e.name)) continue;
    seen.add(e.name);
    out.push({ name: e.name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** 按工作区名找同名组（归一后比较） */
export function matchGroup(groups: GroupInfo[], workspaceName: string): GroupInfo | undefined {
  const target = normalizeGroupName(workspaceName);
  if (!target) return undefined;
  return groups.find((g) => normalizeGroupName(g.name) === target);
}

export type AutoBindReason = 'name' | 'only' | 'ambiguous' | 'none';

/**
 * 自动绑定：同名组优先；否则只有一个组时绑它；多个组又不同名时留给用户选，
 * 不猜。这样「打开 magpie 仓库就自动看到 magpie 组」，而多个组并列时不会误绑。
 */
export function autoBind(
  groups: GroupInfo[],
  workspaceName: string,
): { group?: GroupInfo; reason: AutoBindReason } {
  const named = matchGroup(groups, workspaceName);
  if (named) return { group: named, reason: 'name' };
  if (groups.length === 1) return { group: groups[0], reason: 'only' };
  if (groups.length === 0) return { reason: 'none' };
  return { reason: 'ambiguous' };
}

/**
 * 纯逻辑的「发现 + 绑定」：注入列目录与「组是否仍存在」的判定，不依赖 vscode。
 *  - 已绑定的组仍在 → 保持不变；
 *  - 否则按 autoBind 规则挑；挑不到且原绑定已失效 → 解绑。
 * 返回最终绑定的组名与原因，调用方据此更新 UI 与提示。
 */
export async function resolveBinding(opts: {
  listGroups: () => Promise<GroupInfo[]>;
  workspaceName: string;
  current?: string;
}): Promise<{ group?: string; reason: AutoBindReason; changed: boolean }> {
  const groups = await opts.listGroups();
  if (opts.current && groups.some((g) => g.name === opts.current)) {
    return { group: opts.current, reason: 'name', changed: false };
  }
  const picked = autoBind(groups, opts.workspaceName);
  const next = picked.group?.name;
  return { group: next, reason: picked.reason, changed: next !== opts.current };
}

/**
 * 文档库目录的取值优先级（纯逻辑，便于单测）：
 *   1. 本工作区用命令选过的目录；
 *   2. 工作区 / 文件夹设置里的值（随仓库走）；
 *   3. 用户级（全局）设置一律不认——它会套用到所有仓库。
 * 返回实际生效的值，以及被忽略的全局值（有值时调用方提示一次）。
 */
export function pickLibraryDir(values: {
  picked?: string;
  workspaceFolder?: string;
  workspace?: string;
  global?: string;
}): { dir: string; ignoredGlobal?: string } {
  const norm = (v?: string) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const picked = norm(values.picked);
  if (picked) return { dir: picked };
  const local = norm(values.workspaceFolder) || norm(values.workspace);
  if (local) return { dir: local };
  const global = norm(values.global);
  return global ? { dir: '', ignoredGlobal: global } : { dir: '' };
}

/** 文档库根目录的说明文件 */
export const LIBRARY_README = `# Read Repo 文档库

这个目录是 **Read Repo** 的「文档库」：把多个项目的阅读计划集中放一处，
插件按**项目组**切换，而不是每个仓库各存一份。

## 布局

\`\`\`
<文档库根目录>/
  magpie/                 ← 项目组（第一层每个目录就是一个组）
    plans/                ← 阅读计划（有序步骤，@file 指向代码位置）
      plugin-system.md
      ui-backend.md
    notes/                ← 我自己的批注与提问
    readings/             ← AI 生成的阅读批注（源码解析）
  other-repo/
    plans/
    notes/
    readings/
\`\`\`

## 怎么用

1. 命令面板 → 「Read Repo: 选择文档库目录」选一次（每个工作区单独记，重开仍在，
   不会影响你打开的其他仓库；也可以写进该仓库的 \`vsr.libraryDir\` 设置随仓库提交）；
2. 用 VS Code 打开要读的仓库（工作区名最好与组名一致，如 \`magpie\`），
   插件会自动绑定同名组；
3. 组名不一致、或有多个组时，点状态栏的组名 / 命令「Read Repo: 选择项目组」
   从列表里挑一个即可，不用手输。

组目录内部与内嵌的 \`.vs-read-repo/\` 完全同构，已有的计划可以直接搬进来。
`;
