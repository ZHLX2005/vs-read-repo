#!/usr/bin/env node
// codemap —— 给「读源码」生成目录语义地图（codemap）。
//
// 做什么：
//   1. 把一个源码仓库的目录结构原样搬过来（镜像），跳过不关心的目录；
//   2. 在每个目录里放一个 `<目录名>.codemap.txt`，里面分两段：
//        AUTO 段：脚本自动算出来的事实——文件清单、导出符号、上游依赖、下游引用者、关键配置；
//        AI   段：留给人（或 AI）补的一段中文说明——这个目录在项目里负责什么、语义定位。
//      AUTO 段可以反复重算（源码变了就刷新），AI 段永远保留。
//   3. 顺带产出一份 manifest.json：每个目录一条，含上游/下游/文件清单，
//      方便把「哪个目录交给谁写」这件事变成可分发的清单。
//
// 用法：
//   node scripts/codemap.mjs build    --src <源码仓库> --out <输出目录> [--ignore <前缀>] [--keep <前缀>]
//   node scripts/codemap.mjs fill     --out <输出目录> --dir <目录> --text <中文说明.md>
//   node scripts/codemap.mjs check    --out <输出目录> [--strict]
//   node scripts/codemap.mjs manifest --src <源码仓库> [--out <输出目录>] [--json]
//   node scripts/codemap.mjs stats    --src <源码仓库> [--ignore <前缀>]
//
// 参数：
//   --src      源码仓库根目录（必填，build/manifest/stats 需要）
//   --out      输出目录（build/check 需要）
//   --ignore   额外忽略的目录（相对 --src 的路径前缀，可重复；支持 * 通配）
//   --keep     强行保留的目录（覆盖默认忽略规则，可重复）
//   --no-default-ignore  关掉内置的默认忽略清单
//   --name     codemap 文件名模板，默认 `<目录名>.codemap.txt`
//   --json     机器可读输出
//   --quiet    只报错误
//
// 为什么要有它：读一个大仓库时，AI 真正缺的不是代码，而是「这个目录在项目里的位置」——
// 它依赖谁、谁在用它、里面哪些文件是关键旋钮。这份 map 让 AI 先有坐标系，再进细节。
import {
  readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync,
  openSync, readSync, closeSync, fstatSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 内置忽略：这些目录基本不是「源码」，进 map 只会稀释注意力
const DEFAULT_IGNORE = [
  '.git', '.hg', '.svn', 'node_modules', 'dist', 'out', 'target', 'vendor',
  '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.output', 'coverage',
  '.idea', '.vscode', '.gradle', '.mypy_cache', '.pytest_cache', '.turbo',
  '.tool', '.cache',
];

const SOURCE_EXT = new Set([
  '.go', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte',
  '.py', '.rs', '.java', '.kt', '.swift', '.c', '.h', '.cc', '.cpp', '.hpp',
  '.cs', '.rb', '.php', '.sh', '.bash', '.zsh', '.ps1', '.sql', '.lua',
]);

const CONFIG_EXT = new Set([
  '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.conf', '.cfg', '.env',
]);

const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.pdf', '.zip',
  '.gz', '.tar', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp3', '.mp4',
  '.wasm', '.so', '.dll', '.dylib', '.exe', '.bin', '.db', '.sqlite', '.pyc',
]);

const MARK_AUTO_BEGIN = '<!-- AUTO:BEGIN -->';
const MARK_AUTO_END = '<!-- AUTO:END -->';
const MARK_AI_BEGIN = '<!-- AI:BEGIN -->';
const MARK_AI_END = '<!-- AI:END -->';
const TODO = '【待填】';

function usage(code = 2) {
  console.error(`用法:
  node scripts/codemap.mjs build    --src <源码仓库> --out <输出目录> [--ignore <前缀>] [--keep <前缀>]
  node scripts/codemap.mjs fill     --out <输出目录> --dir <目录> --text <中文说明.md>
  node scripts/codemap.mjs check    --out <输出目录> [--strict]
  node scripts/codemap.mjs manifest --src <源码仓库> [--json]
  node scripts/codemap.mjs stats    --src <源码仓库>

--ignore / --keep 相对 --src 的路径前缀，可重复；--keep 覆盖内置忽略规则。`);
  process.exit(code);
}

/* ------------------------------------------------------------------ 路径与忽略 */

function globToRegExp(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
  return new RegExp(`^${escaped}$`);
}

function makeMatcher(patterns) {
  const regexes = patterns.filter((p) => p.includes('*')).map(globToRegExp);
  const prefixes = patterns.filter((p) => !p.includes('*'));
  return (rel) => {
    const p = rel.replace(/\\/g, '/');
    if (prefixes.some((pre) => p === pre || p.startsWith(`${pre}/`))) return true;
    return regexes.some((re) => re.test(p) || p.split('/').some((seg) => re.test(seg)));
  };
}

function makeKeeper(patterns) {
  if (!patterns.length) return () => false;
  const prefixes = patterns.map((p) => p.replace(/\\/g, '/').replace(/\/$/, ''));
  return (rel) => {
    const p = rel.replace(/\\/g, '/');
    return prefixes.some((pre) => p === pre || p.startsWith(`${pre}/`));
  };
}

/* ------------------------------------------------------------ 目录 / 文件采集 */

function listDirs(root, { ignore, keep }) {
  const out = [];
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    const abs = rel ? path.join(root, rel) : root;
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue; // 符号链接不进 map，避免成环
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (!keep(childRel) && ignore(childRel)) continue;
      out.push(childRel);
      stack.push(childRel);
    }
  }
  return out.sort();
}

function listFiles(dirAbs) {
  let entries = [];
  try {
    entries = readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .sort();
}

function fileKind(name) {
  const ext = path.extname(name).toLowerCase();
  if (/(^|[._-])test(s)?[._-]/.test(name) || /\.(test|spec)\.[a-z]+$/i.test(name)) return '测试';
  if (name === 'go.mod' || name === 'go.sum' || name === 'package.json' || name === 'tsconfig.json'
    || name === 'Makefile' || name === 'Dockerfile' || name === '.env' || name.startsWith('.env.')
    || name.endsWith('.toml') || name.endsWith('.yaml') || name.endsWith('.yml')) return '配置';
  if (name.endsWith('.md') || name.endsWith('.txt') || name.endsWith('.rst')) return '文档';
  if (SOURCE_EXT.has(ext)) return '源码';
  if (BINARY_EXT.has(ext)) return '资源';
  if (CONFIG_EXT.has(ext)) return '配置';
  return '其他';
}

/* ---------------------------------------------------------------- 语言解析 */

/** 取文件开头的注释块（文件级说明） */
function leadingNote(text) {
  if (!text) return '';
  const lines = text.split(/\r?\n/);
  const notes = [];
  for (const line of lines.slice(0, 60)) {
    const t = line.trim();
    if (!t) {
      if (notes.length) break;
      continue;
    }
    if (t.startsWith('//')) notes.push(t.replace(/^\/\/\s?/, ''));
    else if (t.startsWith('/*')) {
      const inner = t.replace(/^\/\*\s*/, '').replace(/\*\/\s*$/, '');
      if (inner) notes.push(inner);
      break;
    } else if (t.startsWith('#!')) continue;
    else break;
  }
  const picked = notes.filter((n) => n && !/^(go:build|\+build)/.test(n));
  return picked.length ? picked.join(' ') : '';
}

const GO_IMPORT_BLOCK = /^\s*import\s*\(([\s\S]*?)\)/gm;
const GO_IMPORT_ONE = /^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/gm;
const GO_IMPORT_IN_BLOCK = /"([^"]+)"/g;

function parseGoImports(text) {
  const imports = new Set();
  let m;
  GO_IMPORT_BLOCK.lastIndex = 0;
  while ((m = GO_IMPORT_BLOCK.exec(text))) {
    let im;
    GO_IMPORT_IN_BLOCK.lastIndex = 0;
    while ((im = GO_IMPORT_IN_BLOCK.exec(m[1]))) imports.add(im[1]);
  }
  GO_IMPORT_ONE.lastIndex = 0;
  while ((m = GO_IMPORT_ONE.exec(text))) imports.add(m[1]);
  return [...imports];
}

const GO_DECL = /^func\s+(?:\(\s*\w+\s+\*?[\w.]+\s*\)\s*)?([A-Z]\w*)\s*\(|^type\s+([A-Z]\w*)\b|^var\s+([A-Z]\w*)\b|^const\s+([A-Z]\w*)\b/gm;
const GO_DECL_BLOCK = /^(?:var|const|type)\s*\(([\s\S]*?)\)/gm;

/** 抽出 Go 的导出符号 + 文档注释 */
function parseGoSymbols(text) {
  const symbols = [];
  if (!text) return symbols;
  const lines = text.split(/\r?\n/);
  let pending = [];
  const flush = () => { pending = []; };
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('//')) {
      pending.push(t.replace(/^\/\/\s?/, ''));
      continue;
    }
    if (!t) { flush(); continue; }
    GO_DECL.lastIndex = 0;
    const m = GO_DECL.exec(line);
    if (m) {
      const name = m[1] || m[2] || m[3] || m[4];
      if (name && !name.startsWith('Test')) {
        symbols.push({ name, doc: pending.find((p) => p && !p.startsWith('nolint')) || '' });
      }
      flush();
      continue;
    }
    GO_DECL_BLOCK.lastIndex = 0;
    const bm = GO_DECL_BLOCK.exec(line);
    if (bm) {
      for (const raw of bm[1].split(/\r?\n/)) {
        const nm = /^\s*([A-Z]\w*)\b/.exec(raw);
        if (nm && !nm[1].startsWith('Test')) symbols.push({ name: nm[1], doc: '' });
      }
      flush();
      continue;
    }
    flush();
  }
  return symbols;
}

function parseGoPackage(text) {
  const m = /^package\s+(\w+)/m.exec(text || '');
  return m ? m[1] : '';
}

const JS_IMPORT = /(?:^|\s)import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
const JS_REQUIRE = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/gm;
const JS_DYNAMIC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm;
const JS_EXPORT = /^export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;

function parseJsImports(text) {
  const set = new Set();
  if (!text) return [];
  for (const re of [JS_IMPORT, JS_REQUIRE, JS_DYNAMIC]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) set.add(m[1]);
  }
  return [...set];
}

function parseJsExports(text) {
  const out = [];
  if (!text) return out;
  JS_EXPORT.lastIndex = 0;
  let m;
  while ((m = JS_EXPORT.exec(text))) out.push({ name: m[1], doc: '' });
  return out;
}

const PY_IMPORT = /^\s*(?:from\s+([.\w]+)\s+import|import\s+([.\w]+))/gm;
const RS_USE = /^\s*(?:pub\s+)?use\s+([A-Za-z_][\w:]*)/gm;

function parsePyImports(text) {
  const set = new Set();
  if (!text) return [];
  PY_IMPORT.lastIndex = 0;
  let m;
  while ((m = PY_IMPORT.exec(text))) set.add(m[1] || m[2]);
  return [...set];
}

function parseRsImports(text) {
  const set = new Set();
  if (!text) return [];
  RS_USE.lastIndex = 0;
  let m;
  while ((m = RS_USE.exec(text))) set.add(m[1]);
  return [...set];
}

/* ---------------------------------------------------------------- 配置解析 */

function parseGoMod(text) {
  const out = { module: '', go: '', require: [], indirect: [] };
  if (!text) return out;
  const mod = /^module\s+(\S+)/m.exec(text);
  if (mod) out.module = mod[1];
  const go = /^go\s+(\S+)/m.exec(text);
  if (go) out.go = go[1];
  const block = /require\s*\(([\s\S]*?)\)/.exec(text);
  const lines = block ? block[1].split(/\r?\n/) : [];
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    const im = /^([^\s]+)\s+([^\s]+)(\s+\/\/\s*indirect)?/.exec(t);
    if (!im) continue;
    (im[3] ? out.indirect : out.require).push(`${im[1]} ${im[2]}`);
  }
  const single = /^require\s+(\S+)\s+(\S+)/m.exec(text);
  if (single && !out.require.length && !out.indirect.length) out.require.push(`${single[1]} ${single[2]}`);
  return out;
}

function parsePackageJson(text) {
  const out = {};
  if (!text) return out;
  try {
    const j = JSON.parse(text);
    out.name = j.name || '';
    out.type = j.type || '';
    out.scripts = Object.keys(j.scripts || {});
    out.deps = Object.keys(j.dependencies || {});
    out.devDeps = Object.keys(j.devDependencies || {});
    out.bin = typeof j.bin === 'string' ? [j.bin] : Object.keys(j.bin || {});
    out.workspaces = Array.isArray(j.workspaces) ? j.workspaces : (j.workspaces ? Object.keys(j.workspaces) : []);
  } catch {
    out.parseError = true;
  }
  return out;
}

function parseTsConfig(text) {
  const out = {};
  if (!text) return out;
  try {
    const clean = text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const j = JSON.parse(clean);
    const co = j.compilerOptions || {};
    out.compilerOptions = co;
    out.include = j.include || [];
    out.exclude = j.exclude || [];
  } catch {
    out.parseError = true;
  }
  return out;
}

function parseYamlKeys(text) {
  if (!text) return [];
  const keys = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const m = /^([A-Za-z_][\w.-]*)\s*:/.exec(raw);
    if (m) keys.push(m[1]);
  }
  return [...new Set(keys)];
}

function parseTomlSections(text) {
  if (!text) return [];
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*\[([^\]]+)\]/.exec(raw);
    if (m) out.push(m[1]);
  }
  return out;
}

function parseMakefileTargets(text) {
  if (!text) return [];
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith('\t')) continue;
    const m = /^([A-Za-z0-9_.\-/]+)\s*:(?!=)/.exec(raw);
    if (m) out.push(m[1]);
  }
  return out;
}

/** 从目录里的配置文件抽出「关键配置」条目 */
function collectConfig(files) {
  const items = [];
  for (const f of files) {
    const name = f.name;
    const lower = name.toLowerCase();
    if (lower === 'go.mod') {
      const p = parseGoMod(f.text);
      const lines = [`module ${p.module}`, `go ${p.go}`];
      if (p.require.length) lines.push(`直接依赖 ${p.require.length} 个：${p.require.slice(0, 12).join('、')}`);
      if (p.indirect.length) lines.push(`间接依赖 ${p.indirect.length} 个`);
      items.push({ file: name, lines });
    } else if (lower === 'package.json') {
      const p = parsePackageJson(f.text);
      const lines = [];
      if (p.name) lines.push(`name: ${p.name}`);
      if (p.type) lines.push(`type: ${p.type}`);
      if (p.scripts.length) lines.push(`scripts: ${p.scripts.join('、')}`);
      if (p.deps.length) lines.push(`dependencies: ${p.deps.join('、')}`);
      if (p.devDeps.length) lines.push(`devDependencies: ${p.devDeps.join('、')}`);
      if (p.bin && p.bin.length) lines.push(`bin: ${p.bin.join('、')}`);
      if (p.workspaces && p.workspaces.length) lines.push(`workspaces: ${p.workspaces.join('、')}`);
      items.push({ file: name, lines });
    } else if (lower.startsWith('tsconfig')) {
      const p = parseTsConfig(f.text);
      const lines = [];
      if (p.compilerOptions) {
        for (const [k, v] of Object.entries(p.compilerOptions)) {
          lines.push(`${k}: ${JSON.stringify(v)}`);
        }
      }
      if (p.include && p.include.length) lines.push(`include: ${JSON.stringify(p.include)}`);
      items.push({ file: name, lines });
    } else if (lower === 'makefile') {
      const t = parseMakefileTargets(f.text);
      items.push({ file: name, lines: t.length ? [`targets: ${t.join('、')}`] : [] });
    } else if (lower === 'dockerfile') {
      const lines = (f.text || '').split(/\r?\n/).filter((l) => /^(FROM|ENTRYPOINT|CMD|EXPOSE)/i.test(l.trim()));
      items.push({ file: name, lines });
    } else if (/\.ya?ml$/.test(lower)) {
      const keys = parseYamlKeys(f.text);
      items.push({ file: name, lines: keys.length ? [`顶层键: ${keys.join('、')}`] : [] });
    } else if (/\.toml$/.test(lower)) {
      const secs = parseTomlSections(f.text);
      items.push({ file: name, lines: secs.length ? [`段落: ${secs.join('、')}`] : [] });
    } else if (lower.startsWith('.env')) {
      const keys = (f.text || '').split(/\r?\n/).map((l) => /^\s*([A-Za-z_][\w]*)\s*=/.exec(l)).filter(Boolean).map((m) => m[1]);
      items.push({ file: name, lines: keys.length ? [`环境变量: ${keys.join('、')}`] : [] });
    }
  }
  return items;
}

/* ------------------------------------------------------------------ 分析主体 */

function analyze(src, opts) {
  const dirs = listDirs(src, opts);
  const allDirs = ['', ...dirs];
  const dirSet = new Set(dirs);
  const modulePath = (() => {
    try {
      const m = /^module\s+(\S+)/m.exec(readFileSync(path.join(src, 'go.mod'), 'utf8'));
      return m ? m[1] : '';
    } catch { return ''; }
  })();

  const info = new Map();
  for (const rel of allDirs) {
    const abs = path.join(src, rel);
    const names = listFiles(abs);
    const files = [];
    const syms = [];
    const langs = new Set();
    const goImports = new Set();
    const jsImports = new Set();
    const pyImports = new Set();
    const rsImports = new Set();
    let goPackage = '';

    // 一次遍历：行数、摘要、导入、导出符号一起算，避免每个文件读两遍
    for (const name of names) {
      const ext = path.extname(name).toLowerCase();
      const isText = !BINARY_EXT.has(ext);
      const fd = isText ? openSync(path.join(abs, name), 'r') : null;
      let text = null;
      let lines = null;
      if (fd !== null) {
        try {
          const size = fstatSync(fd).size;
          const cap = Math.min(size, 32 * 1024);
          const head = Buffer.alloc(cap);
          readSync(fd, head, 0, cap, 0);
          let total = 0;
          let hasNull = false;
          for (let off = 0; off < size; off += 64 * 1024) {
            const chunk = Buffer.alloc(Math.min(64 * 1024, size - off));
            readSync(fd, chunk, 0, chunk.length, off);
            if (chunk.includes(0)) { hasNull = true; break; }
            for (let i = 0; i < chunk.length; i += 1) if (chunk[i] === 10) total += 1;
          }
          if (!hasNull) {
            text = head.toString('utf8');
            lines = total + (size > 0 ? 1 : 0);
          }
        } catch { text = null; lines = null; }
        finally { closeSync(fd); }
      }
      files.push({ name, ext, kind: fileKind(name), lines, text, note: leadingNote(text) });
      if (text === null) continue;
      if (ext === '.go') {
        langs.add('go');
        goPackage = goPackage || parseGoPackage(text);
        for (const i of parseGoImports(text)) goImports.add(i);
        syms.push(...parseGoSymbols(text));
      } else if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte'].includes(ext)) {
        langs.add('js');
        for (const i of parseJsImports(text)) jsImports.add(i);
        syms.push(...parseJsExports(text));
      } else if (ext === '.py') {
        langs.add('py');
        for (const i of parsePyImports(text)) pyImports.add(i);
      } else if (ext === '.rs') {
        langs.add('rs');
        for (const i of parseRsImports(text)) rsImports.add(i);
      }
    }
    info.set(rel, {
      dir: rel, abs, files,
      goImports, jsImports, pyImports, rsImports,
      goSymbols: syms, jsSymbols: syms, goPackage, langs,
    });
  }


  // 目录归属：把导入解析成「上游目录」
  const nearestDir = (relPath) => {
    let cur = relPath;
    while (cur) {
      if (dirSet.has(cur)) return cur;
      const idx = cur.lastIndexOf('/');
      if (idx < 0) return '';
      cur = cur.slice(0, idx);
    }
    return '';
  };

  const edges = new Map(); // dir -> Map(upstreamDir -> Set(importPath))
  const thirdParty = new Map(); // dir -> Set(importPath)

  for (const d of info.values()) {
    const up = new Map();
    const tp = new Set();
    const link = (target, via) => {
      if (!target) return;
      if (!up.has(target)) up.set(target, new Set());
      up.get(target).add(via);
    };

    for (const imp of d.goImports) {
      if (modulePath && imp.startsWith(`${modulePath}/`)) {
        link(nearestDir(imp.slice(modulePath.length + 1)), imp);
      } else if (!modulePath && imp.includes('/') && !imp.startsWith('.')) {
        tp.add(imp);
      } else if (!imp.includes('.')) {
        // 标准库
      } else {
        tp.add(imp);
      }
    }
    for (const imp of d.jsImports) {
      if (imp.startsWith('.')) {
        const abs = path.resolve(d.abs, imp);
        link(nearestDir(path.relative(src, abs).replace(/\\/g, '/')), imp);
      } else if (imp.startsWith('/') || /^[a-z]+:/i.test(imp)) {
        tp.add(imp);
      } else {
        tp.add(imp);
      }
    }
    for (const imp of d.pyImports) {
      if (imp.startsWith('.')) {
        const abs = path.resolve(d.abs, imp);
        link(nearestDir(path.relative(src, abs).replace(/\\/g, '/')), imp);
      } else {
        tp.add(imp);
      }
    }
    for (const imp of d.rsImports) {
      const parts = imp.split('::');
      if (parts[0] === 'crate' || parts[0] === 'super' || parts[0] === 'self') {
        link(nearestDir(parts.slice(1).join('/')), imp);
      } else {
        tp.add(imp);
      }
    }
    edges.set(d.dir, up);
    thirdParty.set(d.dir, tp);
  }

  // 反向边：谁在用我
  const downstream = new Map();
  for (const d of allDirs) downstream.set(d, []);
  for (const [from, up] of edges) {
    for (const [to] of up) {
      if (!downstream.has(to)) continue;
      if (to === from) continue;
      downstream.get(to).push(from);
    }
  }

  return { dirs: allDirs, dirSet, info, edges, downstream, thirdParty, modulePath };
}

/* -------------------------------------------------------------- 文本渲染 */

function groupFiles(files) {
  const rows = [];
  const tests = files.filter((f) => f.kind === '测试');
  const rest = files.filter((f) => f.kind !== '测试');
  const byStem = new Map();
  for (const f of rest) {
    const stem = f.name.replace(/\.[^.]+$/, '');
    const key = stem.split(/[._-]/)[0] || stem;
    if (!byStem.has(key)) byStem.set(key, []);
    byStem.get(key).push(f);
  }
  for (const [key, group] of [...byStem.entries()].sort((a, b) => b[1].length - a[1].length)) {
    if (group.length >= 4) {
      const total = group.reduce((n, f) => n + (f.lines || 0), 0);
      const sample = group.slice(0, 3).map((f) => f.name).join('、');
      rows.push({ label: `${key}*（${group.length} 个：${sample} …）`, lines: total, kind: group[0].kind, note: '' });
    } else {
      for (const f of group) rows.push({ label: f.name, lines: f.lines, kind: f.kind, note: f.note });
    }
  }
  if (tests.length) {
    const total = tests.reduce((n, f) => n + (f.lines || 0), 0);
    rows.push({ label: `测试文件（${tests.length} 个：${tests.slice(0, 3).map((f) => f.name).join('、')} …）`, lines: total, kind: '测试', note: '' });
  }
  return rows;
}

function truncate(s, n = 80) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

function renderAuto(dir, a) {
  const d = a.info.get(dir);
  const up = a.edges.get(dir) || new Map();
  const down = a.downstream.get(dir) || [];
  const tp = [...(a.thirdParty.get(dir) || [])].sort();
  const L = [];

  L.push(`## 目录清单`);
  const rows = groupFiles(d.files);
  if (!rows.length) {
    L.push('');
    L.push('（空目录，没有文件）');
  } else {
    L.push('');
    L.push('| 文件 | 行数 | 类别 | 文件头说明 |');
    L.push('| --- | ---: | --- | --- |');
    for (const r of rows.slice(0, 60)) {
      L.push(`| ${r.label} | ${r.lines === null ? '-' : r.lines} | ${r.kind} | ${truncate(r.note) || '-'} |`);
    }
    if (rows.length > 60) L.push(`| … 其余 ${rows.length - 60} 组 | | | |`);
  }

  const syms = d.goSymbols.length ? d.goSymbols : d.jsSymbols;
  const uniq = [];
  const seen = new Set();
  for (const s of syms) {
    if (seen.has(s.name)) continue;
    seen.add(s.name);
    uniq.push(s);
  }
  L.push('');
  L.push(`## 对外暴露的符号（${uniq.length} 个）`);
  if (uniq.length) {
    L.push('');
    for (const s of uniq.slice(0, 40)) {
      L.push(`- \`${s.name}\`${s.doc ? ` —— ${truncate(s.doc, 100)}` : ''}`);
    }
    if (uniq.length > 40) L.push(`- … 其余 ${uniq.length - 40} 个见源码`);
  } else {
    L.push('');
    L.push('（没有解析到导出符号）');
  }

  L.push('');
  L.push('## 上游依赖（本目录用到谁）');
  L.push('');
  if (up.size) {
    for (const [target, vias] of [...up.entries()].sort()) {
      L.push(`- \`${target}\` ← ${[...vias].slice(0, 3).map((v) => `\`${v}\``).join('、')}${vias.size > 3 ? ` 等 ${vias.size} 处` : ''}`);
    }
  } else {
    L.push('- （没有解析到项目内依赖）');
  }
  if (tp.length) {
    L.push('');
    L.push('外部依赖：');
    for (const t of tp.slice(0, 20)) L.push(`- \`${t}\``);
    if (tp.length > 20) L.push(`- … 另有 ${tp.length - 20} 个`);
  }

  L.push('');
  L.push('## 下游引用者（谁在用本目录）');
  L.push('');
  if (down.length) {
    for (const u of down.slice(0, 30)) L.push(`- \`${u}\``);
    if (down.length > 30) L.push(`- … 另有 ${down.length - 30} 个`);
  } else {
    L.push('- （项目内没有其他目录引用它；可能是入口、脚本或被外部调用）');
  }

  L.push('');
  L.push('## 关键配置');
  L.push('');
  const cfgs = collectConfig(d.files);
  if (cfgs.length) {
    for (const c of cfgs) {
      L.push(`**${c.file}**`);
      L.push('');
      for (const line of c.lines) L.push(`- ${line}`);
      L.push('');
    }
  } else {
    L.push('- （本目录没有配置文件）');
  }

  return `${L.join('\n').replace(/\n{3,}/g, '\n\n')}`;
}

function renderAiTemplate(dir, a) {
  const d = a.info.get(dir);
  if (!d) return `${TODO}这个目录在项目里负责什么（一句话，读者读完就知道该往哪儿看）。`;
  const up = [...(a.edges.get(dir) || new Map()).keys()];
  const down = a.downstream.get(dir) || [];
  const cfgNames = collectConfig(d.files).map((c) => c.file);
  const L = [];
  L.push('## 一句话定位');
  L.push('');
  L.push(`${TODO}这个目录在项目里负责什么（一句话，读者读完就知道该往哪儿看）。`);
  L.push('');
  L.push('## 目录职责');
  L.push('');
  L.push(`${TODO}这里有哪些文件、各自干什么、哪些是关键旋钮（改配置/改行为的地方）。`);
  if (cfgNames.length) {
    L.push('');
    L.push(`（本目录的配置文件：${cfgNames.join('、')}）`);
  }
  L.push('');
  L.push('## 上下游语义');
  L.push('');
  L.push(`${TODO}上游${up.length ? `（${up.slice(0, 5).map((u) => `\`${u}\``).join('、')}）` : ''}在本项目里扮演什么角色，本目录又是被谁${down.length ? `（${down.slice(0, 5).map((u) => `\`${u}\``).join('、')}）` : ''}拿来做什。`);
  L.push('');
  L.push('## 阅读建议');
  L.push('');
  L.push(`${TODO}先读哪个文件、再读哪个、注意什么。`);
  return L.join('\n');
}

function renderDoc(dir, a, name, aiText) {
  const d = a.info.get(dir) || { files: [], langs: new Set() };
  const depth = dir ? dir.split('/').length : 0;
  const title = dir ? `目录 codemap：${dir}` : `目录 codemap：${name}（仓库根）`;
  const head = [
    `# ${title}`,
    '',
    `> 源码仓库：${a.name}｜本目录在仓库中的层级：${depth === 0 ? '根' : `第 ${depth} 层`}｜文件数：${d.files.length}｜语言：${[...d.langs].join('/') || '无'}`,
    '>',
    '> 本文件分两段：`AUTO` 段由 `scripts/codemap.mjs` 算出来（可随时重算），`AI` 段是人/AI 写的中文解读（脚本不会覆盖）。',
    '',
  ].join('\n');
  const auto = `${MARK_AUTO_BEGIN}\n${renderAuto(dir, a)}\n${MARK_AUTO_END}`;
  const ai = `${MARK_AI_BEGIN}\n${aiText}\n${MARK_AI_END}`;
  return `${head}${auto}\n\n${ai}\n`;
}

function splitSections(text) {
  const autoStart = text.indexOf(MARK_AUTO_BEGIN);
  const autoEnd = text.indexOf(MARK_AUTO_END);
  const aiStart = text.indexOf(MARK_AI_BEGIN);
  const aiEnd = text.indexOf(MARK_AI_END);
  return {
    head: text.slice(0, autoStart === -1 ? 0 : autoStart),
    auto: autoStart !== -1 && autoEnd !== -1 ? text.slice(autoStart + MARK_AUTO_BEGIN.length, autoEnd) : null,
    ai: aiStart !== -1 && aiEnd !== -1 ? text.slice(aiStart + MARK_AI_BEGIN.length, aiEnd) : null,
  };
}

/* ------------------------------------------------------------------- 命令 */

function parseArgs(argv) {
  const args = { _: [], ignore: [], keep: [], dir: '', defaultIgnore: true };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--src') args.src = path.resolve(argv[++i]);
    else if (a === '--out') args.out = path.resolve(argv[++i]);
    else if (a === '--ignore') args.ignore.push(argv[++i].replace(/\\/g, '/'));
    else if (a === '--keep') args.keep.push(argv[++i].replace(/\\/g, '/'));
    else if (a === '--no-default-ignore') args.defaultIgnore = false;
    else if (a === '--name') args.name = argv[++i];
    else if (a === '--dir') args.dir += (args.dir ? ',' : '') + argv[++i];
    else if (a === '--text') args.text = argv[++i];
    else if (a === '--body') args.body = argv[++i];
    else if (a === '--json') args.json = true;
    else if (a === '--strict') args.strict = true;
    else if (a === '--quiet') args.quiet = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a.startsWith('--')) usage();
    else args._.push(a);
  }
  return args;
}

function codemapName(dir, nameTpl) {
  const base = dir ? dir.split('/').pop() : 'root';
  return (nameTpl || '<dir>.codemap.txt').replace('<dir>', base);
}

function cmdBuild(args) {
  if (!args.src || !args.out) usage();
  if (!existsSync(args.src)) {
    console.error(`源码目录不存在：${args.src}`);
    process.exit(2);
  }
  const ignore = makeMatcher(args.defaultIgnore ? [...DEFAULT_IGNORE, ...args.ignore] : args.ignore);
  const keep = makeKeeper(args.keep);
  const a = analyze(args.src, { ignore, keep });
  a.name = path.basename(args.src);

  const allDirs = a.dirs;
  let written = 0;
  let kept = 0;
  const manifest = [];

  for (const dir of allDirs) {
    const outDir = dir ? path.join(args.out, ...dir.split('/')) : args.out;
    mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, codemapName(dir, args.name));
    const rel = path.relative(args.out, file).replace(/\\/g, '/');
    const prev = existsSync(file) ? readFileSync(file, 'utf8') : null;
    const sections = prev ? splitSections(prev) : { ai: null };
    const aiText = sections.ai !== null && sections.ai.trim()
      ? sections.ai.trim()
      : renderAiTemplate(dir, a);
    if (prev && sections.ai !== null && sections.ai.trim()) kept += 1; else written += 1;
    writeFileSync(file, renderDoc(dir, a, a.name, aiText), 'utf8');

    const d = a.info.get(dir) || { files: [], langs: new Set() };
    manifest.push({
      dir: dir || '.',
      codemap: rel,
      files: d.files.map((f) => ({ name: f.name, ext: f.ext, lines: f.lines, kind: f.kind })),
      langs: [...d.langs],
      upstream: [...(a.edges.get(dir) || new Map()).keys()],
      downstream: a.downstream.get(dir) || [],
      thirdParty: [...(a.thirdParty.get(dir) || [])],
      configs: collectConfig(d.files).map((c) => c.file),
      hasSource: d.files.some((f) => f.kind === '源码'),
      filled: !!(sections.ai && sections.ai.trim() && !sections.ai.includes(TODO)),
    });
  }

  const manifestPath = path.join(args.out, 'manifest.json');
  writeFileSync(manifestPath, `${JSON.stringify({
    repo: a.name, root: args.src, generatedFrom: 'scripts/codemap.mjs',
    dirs: manifest,
  }, null, 2)}\n`, 'utf8');

  if (!args.quiet) {
    console.log(`已生成 ${allDirs.length} 个目录的 codemap（新增/重写 ${written}，保留 AI 段 ${kept}）`);
    console.log(`输出目录：${args.out}`);
    console.log(`清单：${manifestPath}`);
  }
  if (args.json) console.log(JSON.stringify({ dirs: allDirs.length, out: args.out }));
  return 0;
}

function cmdFill(args) {
  if (!args.out || !args.dir) usage();
  const rels = args.dir.split(',').map((s) => s.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, ''));
  const text = args.text ? readFileSync(path.resolve(args.text), 'utf8').trim()
    : (args.body || '').trim();
  if (!text) {
    console.error('没有提供说明文字（--text <文件> 或 --body "..."）');
    process.exit(2);
  }
  let count = 0;
  for (const rel of rels) {
    const absDir = rel === '.' ? args.out : path.join(args.out, ...rel.split('/'));
    if (!existsSync(absDir)) {
      console.error(`目录不存在：${absDir}`);
      process.exit(2);
    }
    for (const name of readdirSync(absDir)) {
      if (!name.endsWith('.codemap.txt')) continue;
      const file = path.join(absDir, name);
      const doc = readFileSync(file, 'utf8');
      const s = splitSections(doc);
      if (s.head === null || s.auto === null || s.ai === null) {
        console.error(`文件分段损坏：${file}`);
        process.exit(2);
      }
      writeFileSync(file, `${s.head}${MARK_AUTO_BEGIN}${s.auto}${MARK_AUTO_END}\n\n${MARK_AI_BEGIN}\n${text}\n${MARK_AI_END}\n`, 'utf8');
      count += 1;
    }
  }
  if (!count) {
    console.error(`目录下没有 codemap 文件：${args.dir}`);
    process.exit(2);
  }
  if (!args.quiet) console.log(`已写入 ${count} 个 codemap 的 AI 段：${args.dir}`);
  return 0;
}

function cmdCheck(args) {
  if (!args.out) usage();
  if (!existsSync(args.out)) {
    console.error(`输出目录不存在：${args.out}`);
    process.exit(2);
  }
  const manifestPath = path.join(args.out, 'manifest.json');
  let manifest = null;
  if (existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch { manifest = null; }
  }
  const dirs = manifest ? manifest.dirs.map((d) => d.dir) : [];
  const problems = [];
  let filled = 0;
  let withSource = 0;
  for (const d of manifest ? manifest.dirs : []) {
    const file = path.join(args.out, ...d.codemap.split('/'));
    if (!existsSync(file)) {
      problems.push(`缺 codemap：${d.codemap}`);
      continue;
    }
    const text = readFileSync(file, 'utf8');
    if (!text.includes(MARK_AUTO_BEGIN) || !text.includes(MARK_AI_BEGIN)) {
      problems.push(`分段标记缺失：${d.codemap}`);
    }
    const sections = splitSections(text);
    const hasTodo = (sections.ai || '').includes(TODO);
    if (d.hasSource) withSource += 1;
    if (!hasTodo && (sections.ai || '').trim()) filled += 1;
    else if (d.hasSource && args.strict) problems.push(`AI 段未填写：${d.codemap}`);
  }
  for (const p of problems) console.log(`✖ ${p}`);
  console.log(`\n共 ${dirs.length} 个目录；含源码目录 ${withSource} 个；AI 段已填写 ${filled} 个；问题 ${problems.length} 个`);
  process.exit(problems.length ? 1 : 0);
}

function cmdManifest(args) {
  if (!args.src) usage();
  const ignore = makeMatcher(args.defaultIgnore ? [...DEFAULT_IGNORE, ...args.ignore] : args.ignore);
  const keep = makeKeeper(args.keep);
  const a = analyze(args.src, { ignore, keep });
  a.name = path.basename(args.src);
  const dirs = a.dirs.map((dir) => {
    const d = a.info.get(dir) || { files: [], langs: new Set() };
    return {
      dir: dir || '.',
      files: d.files.map((f) => ({ name: f.name, ext: f.ext, lines: f.lines, kind: f.kind })),
      langs: [...d.langs],
      upstream: [...(a.edges.get(dir) || new Map()).keys()],
      downstream: a.downstream.get(dir) || [],
      thirdParty: [...(a.thirdParty.get(dir) || [])],
      hasSource: d.files.some((f) => f.kind === '源码'),
    };
  });
  if (args.json) {
    console.log(JSON.stringify({ repo: a.name, root: args.src, dirs }, null, 2));
    return 0;
  }
  const withSrc = dirs.filter((d) => d.hasSource);
  console.log(`目录 ${dirs.length} 个，其中有源码 ${withSrc.length} 个`);
  for (const d of dirs) {
    console.log(`${d.hasSource ? '●' : '○'} ${d.dir}  files=${d.files.length} up=${d.upstream.length} down=${d.downstream.length}`);
  }
  return 0;
}

function cmdStats(args) {
  if (!args.src) usage();
  const ignore = makeMatcher(args.defaultIgnore ? [...DEFAULT_IGNORE, ...args.ignore] : args.ignore);
  const keep = makeKeeper(args.keep);
  const a = analyze(args.src, { ignore, keep });
  const withSrc = a.dirs.filter((d) => a.info.get(d).files.some((f) => f.kind === '源码'));
  console.log(`目录 ${a.dirs.length} 个，其中有源码 ${withSrc.length} 个`);
  return 0;
}

const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('--') ? argv.shift() : 'build';
const args = parseArgs(argv);
if (args.help) usage(0);

let code = 0;
if (cmd === 'build') code = cmdBuild(args);
else if (cmd === 'fill') code = cmdFill(args);
else if (cmd === 'check') code = cmdCheck(args);
else if (cmd === 'manifest') code = cmdManifest(args);
else if (cmd === 'stats') code = cmdStats(args);
else usage();
process.exit(code);
