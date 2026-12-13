import MarkdownIt from 'markdown-it';
import type { Directive, Section, VsrDocument } from './types.ts';
import { parseDocument } from './parse.ts';
import { locatorLabel } from './locate.ts';

const md = new MarkdownIt({ html: false, linkify: true, breaks: false });

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function commandUri(command: string, args: unknown[]): string {
  return `command:${command}?${encodeURIComponent(JSON.stringify(args))}`;
}

function locationLabel(path: string, start?: number, end?: number): string {
  if (!start) return path;
  return end && end !== start ? `${path}:${start}-${end}` : `${path}:${start}`;
}

function renderDirective(dir: Directive): string {
  switch (dir.kind) {
    case 'file': {
      if (!dir.location) return `<div class="dir dir-bad">@file ${escapeHtml(dir.text)}</div>`;
      const loc = dir.location;
      const label = loc.start
        ? locationLabel(loc.path, loc.start, loc.end)
        : `${loc.path} ${loc.locator ? locatorLabel(loc.locator) : ''}`.trim();
      const arg = { relPath: loc.path, start: loc.start, end: loc.end, locator: loc.locator };
      return `<a class="loc" href="${commandUri('vsr.openLocation', [arg])}">${escapeHtml(label)}</a>`;
    }
    case 'ask':
      return `<div class="ask"><span class="tag">问</span> ${escapeHtml(dir.text)}</div>`;
    case 'answer':
      return `<div class="answer"><span class="tag ok">答</span> ${escapeHtml(dir.text)}</div>`;
    case 'note':
      return `<div class="note"><span class="tag">记</span> ${escapeHtml(dir.text)}</div>`;
    case 'learn':
      return `<div class="learn"><span class="tag">学</span> ${escapeHtml(dir.text)}</div>`;
    case 'habit':
      return `<div class="habit"><span class="tag">习</span> ${escapeHtml(dir.text)}</div>`;
    case 'tag':
      return `<span class="chip">#${escapeHtml(dir.text)}</span>`;
    case 'status':
      return `<span class="chip status">${escapeHtml(dir.text)}</span>`;
    default:
      return '';
  }
}

function renderSection(section: Section): string {
  const order = section.order ? `${section.order}. ` : '';
  const locs = section.directives.filter((d) => d.kind === 'file');
  const rest = section.directives.filter((d) => d.kind !== 'file');
  const prose = section.prose.join('\n');

  const parts: string[] = [];
  parts.push(`<section class="step">`);
  parts.push(`<h3>${escapeHtml(order + section.title)}</h3>`);
  if (locs.length) {
    parts.push(`<div class="locs">${locs.map((d) => renderDirective(d)).join('')}</div>`);
  }
  if (prose.trim()) {
    parts.push(`<div class="prose">${md.render(prose)}</div>`);
  }
  for (const dir of rest) {
    parts.push(renderDirective(dir));
  }
  parts.push(`</section>`);
  return parts.join('\n');
}

/** 把整份文档渲染成阅读视图 HTML */
export function renderDocument(text: string): string {
  const doc: VsrDocument = parseDocument(text);
  const meta = doc.meta;
  // 只留有信息量的元数据：kind/id/title 与标题重复，不上屏
  const metaRows = Object.entries(meta)
    .filter(([k]) => !['vsr', 'kind', 'id', 'title'].includes(k))
    .map(([k, v]) => `<span class="chip">${escapeHtml(k)}: ${escapeHtml(String(v))}</span>`)
    .join(' ');

  const steps = doc.sections.filter((s) => s.level >= 2);
  const body = steps.length
    ? steps.map(renderSection).join('\n')
    : `<div class="prose">${md.render(text)}</div>`;

  return `
<header class="head">
  <h1>${escapeHtml(doc.title)}</h1>
  <div class="meta">${metaRows}</div>
</header>
${body}
`;
}
