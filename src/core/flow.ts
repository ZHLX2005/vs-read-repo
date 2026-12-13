/**
 * 「增强阅读文档」生成器——纯函数，不依赖 vscode，便于单测。
 *
 * 输入是解析好的阅读计划，输出一份可以直接阅读的 Markdown：
 *  - 完整阅读流程（路线总览表 + 按顺序的每一步）；
 *  - 每一步：读哪些位置、为什么先读、能学到什么、可以养成什么习惯、自检勾选框；
 *  - 位置写成 `@file 路径 行号`：文档放在阅读仓库里，编辑器的 DocumentLink
 *    会把它变成可点击的跳转（与阅读计划里的写法完全一致）。
 *
 * 这份文档写到 export/ 下；`export/` 不参与文档列表，不会被当成计划或批注。
 */
import type { Section, VsrDocument } from './types.ts';
import { sectionLocations } from './parse.ts';

export interface FlowMeta {
  /** 当前项目组名（文档库模式），说明这份流程属于哪个项目 */
  group?: string;
  /** 生成时间 */
  date?: string;
}

/** 一步里按指令类型归并出的内容 */
export interface FlowStep {
  order?: number;
  title: string;
  line: number;
  locations: { path: string; start?: number; end?: number }[];
  /** @note：为什么先读 */
  why: string[];
  /** @learn：能学到什么 */
  learn: string[];
  /** @habit：可以养成什么习惯 */
  habit: string[];
  /** 正文段落 */
  prose: string[];
}

function texts(section: Section, kind: 'note' | 'learn' | 'habit'): string[] {
  return section.directives
    .filter((d) => d.kind === kind && d.text.trim())
    .map((d) => d.text.trim());
}

/** 把解析后的文档拆成「每一步」的结构，供生成器与测试共用 */
export function flowSteps(doc: VsrDocument): FlowStep[] {
  return doc.sections
    .filter((s) => s.level >= 2 && (s.title || s.directives.length))
    .map((s) => ({
      order: s.order,
      title: s.title || '（未命名步骤）',
      line: s.line,
      locations: sectionLocations(s),
      why: texts(s, 'note'),
      learn: texts(s, 'learn'),
      habit: texts(s, 'habit'),
      prose: s.prose.map((p) => p.trim()).filter(Boolean),
    }));
}

function fileLine(loc: { path: string; start?: number; end?: number }): string {
  if (!loc.start) return `@file ${loc.path}`;
  const range = loc.end && loc.end !== loc.start ? `${loc.start}-${loc.end}` : `${loc.start}`;
  return `@file ${loc.path} ${range}`;
}

function oneLine(list: string[]): string {
  return list.join(' ').replace(/\s+/g, ' ').trim();
}

function stepName(step: FlowStep, index: number): string {
  return `${step.order ?? index + 1}. ${step.title}`;
}

/** 表格单元格里的 `|` 要转义，否则会把表格拆坏 */
function cell(s: string): string {
  return s.replace(/\|/g, '\\|');
}

/**
 * 生成增强阅读文档。
 *
 * 没有 `@learn` / `@habit` 的老计划也能生成：对应小节会明确写「还没写」，
 * 而不是留空或编造内容。
 */
export function buildFlowDoc(doc: VsrDocument, meta: FlowMeta = {}): string {
  const steps = flowSteps(doc);
  const totalLocations = steps.reduce((n, s) => n + s.locations.length, 0);
  const learned = steps.filter((s) => s.learn.length).length;
  const out: string[] = [];

  const repo = typeof doc.meta.repo === 'string' ? doc.meta.repo : '';
  const group = meta.group || '';

  out.push(`# ${doc.title} · 完整阅读流程`, '');
  out.push(
    [
      repo ? `仓库 \`${repo}\`` : '',
      group ? `项目组 \`${group}\`` : '',
      `共 ${steps.length} 步`,
      `${totalLocations} 处代码定位`,
      meta.date ? `生成于 ${meta.date}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    '',
  );
  out.push(
    '> 这份文档由 Read Repo 从阅读计划生成：把整条路线摊开，并写清每一步**能学到什么**、**可以养成什么习惯**。',
    '> 位置写成 `@file 路径 行号`，在编辑器里点一下就能跳到对应代码；计划更新后重新生成即可。',
    '',
  );

  out.push('## 路线总览', '');
  out.push('| # | 步骤 | 定位 | 这一步能学到 |');
  out.push('| --- | --- | --- | --- |');
  steps.forEach((s, i) => {
    const learn = s.learn.length ? cell(oneLine(s.learn)) : '—';
    out.push(`| ${s.order ?? i + 1} | ${cell(s.title)} | ${s.locations.length} 处 | ${learn} |`);
  });
  out.push('');

  out.push('## 怎么用这份文档', '');
  out.push(
    '1. **按顺序读**：从第 1 步往下，不跳读；每一步的「读这些」就是该打开的位置。',
    '2. **先读代码，再看解释**：代码永远比说明可靠，说明只提示「该看什么」。',
    '3. **读完自检**：每步末尾有勾选框。勾不上，说明这一步还没读透，回去看「能学到什么」。',
    '4. **边读边问**：卡住的地方用 `Read Repo: 对当前文件提问` 记进「批注与提问」，再复制给 AI。',
    '5. **改计划**：这份文档是生成物；要改顺序或补学习目标，改 `plans/` 里的原计划再重新生成。',
    '',
  );
  out.push(
    `> 学习目标覆盖率：${learned}/${steps.length} 步写了 \`@learn\`。` +
      (learned < steps.length ? '没写的步骤只列「读什么」和「为什么先读」。' : ''),
    '',
  );

  out.push('## 阅读流程', '');

  steps.forEach((s, i) => {
    out.push(`### ${stepName(s, i)}`, '');

    if (s.locations.length) {
      out.push('**读这些**（点下面的 `@file` 行跳到代码）', '');
      for (const loc of s.locations) out.push(fileLine(loc));
      out.push('');
    } else {
      out.push('**读这些**：这一步还没有 `@file` 定位。', '');
    }

    if (s.why.length) {
      out.push('**为什么先读这一步**', '');
      for (const t of s.why) out.push(`- ${t.replace(/\n/g, ' ')}`);
      out.push('');
    }

    out.push('**能学到什么**', '');
    if (s.learn.length) {
      for (const t of s.learn) {
        const lines = t.split('\n');
        out.push(`- ${lines[0]}`);
        for (const extra of lines.slice(1)) out.push(`  ${extra}`);
      }
    } else {
      out.push('- 这一步还没写 `@learn`：读的时候自己补一句「我学到了什么」。');
    }
    out.push('');

    if (s.habit.length) {
      out.push('**可以养成的习惯**', '');
      for (const t of s.habit) {
        const lines = t.split('\n');
        out.push(`- ${lines[0]}`);
        for (const extra of lines.slice(1)) out.push(`  ${extra}`);
      }
      out.push('');
    }

    if (s.prose.length) {
      out.push('**展开**', '');
      for (const p of s.prose) out.push(p, '');
    }

    out.push(`- [ ] 第 ${s.order ?? i + 1} 步读完，能用自己的话复述「能学到什么」`, '');
  });

  out.push('## 读完之后的验收', '');
  out.push(
    '- [ ] 不看笔记，能画出这套机制的调用链（谁调用谁、数据怎么流）。',
    '- [ ] 能指出至少一个「设计取舍」：为什么这样做，而不是另一种更直觉的写法。',
    '- [ ] 能说出至少一个「失败边界」：出错时会发生什么、谁负责兜底。',
    '- [ ] 把仍然答不上的问题记进「批注与提问」，并回填 AI 的回答。',
    '',
  );

  return out.join('\n');
}

/** 生成物文件名：`<计划 id 或标题>-flow.md` */
export function flowFileName(doc: VsrDocument): string {
  const raw =
    (typeof doc.meta.id === 'string' && doc.meta.id.trim()) ||
    doc.title ||
    'plan';
  const slug = raw
    .trim()
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return `${slug || 'plan'}-flow.md`;
}
