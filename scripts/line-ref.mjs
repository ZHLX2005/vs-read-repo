#!/usr/bin/env node
// line-ref —— 给「按行号标记源码」这件事用的小工具。
//
// 两种用法：
//
//   1) 打印带行号的源码（临时行号文件），照着它写 @file 的行号：
//        node scripts/line-ref.mjs <文件> [起始行] [结束行]
//        node scripts/line-ref.mjs internal/plugin/host.go 1319 1340
//      路径相对当前目录，也可以给绝对路径。行号右对齐，格式 `<行号>| <源码>`，
//      与仓库里 docs/magpie 的核对方式一致。
//
//   2) 校验一份 VSR 文档里的每一个 @file（含 @class/@regex/@text 定位器）：
//        node scripts/line-ref.mjs --check <文档.md> --root <源码仓库根目录>
//      逐条检查：文件存在、行号在文件范围内、start <= end、首尾行不是空行。
//      有问题打印出来并以退出码 1 结束，可直接放进 CI 或提交前跑一遍。
//
// 为什么要有它：@file 的行号是人写的，源码一动就漂；先打印「临时行号文件」再抄，
// 比在编辑器里心算可靠；写完再用 --check 全量核一遍，错行号不会进文档。
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from '../src/core/parse.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function usage(code = 2) {
  console.error(`用法:
  node scripts/line-ref.mjs <文件> [起始行] [结束行]
  node scripts/line-ref.mjs --check <文档.md…> [--dir <目录>] [--root <源码仓库根目录>] [--quiet]

--root 缺省是当前目录；--dir 会把该目录下每个 .md 都查一遍，可重复给多个。
--check 逐条检查：文件存在、行号在范围内、start <= end、首尾行不是空行。`);
  process.exit(code);
}

function printLines(file, from, to) {
  if (!existsSync(file)) {
    console.error(`找不到文件：${file}`);
    process.exit(2);
  }
  if (!statSync(file).isFile()) {
    console.error(`不是文件：${file}`);
    process.exit(2);
  }
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const start = Math.max(1, Number(from) || 1);
  const end = Math.min(lines.length, Number(to) || lines.length);
  const width = String(end).length;
  for (let i = start; i <= end; i += 1) {
    console.log(`${String(i).padStart(width, ' ')}| ${lines[i - 1] ?? ''}`);
  }
  return 0;
}

/** 校验一份文档里的全部 @file 行号；返回问题列表 */
function checkDoc(docPath, root) {
  const problems = [];
  const text = readFileSync(docPath, 'utf8');
  const doc = parseDocument(text, path.resolve(docPath));
  const cache = new Map();
  const linesOf = (rel) => {
    if (!cache.has(rel)) {
      const abs = path.isAbsolute(rel) ? rel : path.join(root, rel);
      if (!existsSync(abs)) {
        cache.set(rel, null);
      } else {
        cache.set(rel, readFileSync(abs, 'utf8').split(/\r?\n/));
      }
    }
    return cache.get(rel);
  };

  for (const d of doc.locations) {
    const loc = d.location;
    if (!loc) continue;
    const where = `${path.relative(ROOT, docPath)}:${d.line}`;
    const lines = linesOf(loc.path);
    if (lines === null) {
      problems.push(`${where}  文件不存在：${loc.path}`);
      continue;
    }
    if (loc.locator) {
      // 定位器在打开时才求值；这里只确认文件在、值不为空
      if (!loc.locator.value) problems.push(`${where}  定位器为空：${loc.path} ${loc.locator.kind}`);
      continue;
    }
    if (loc.start === undefined) {
      problems.push(`${where}  既没有行号也没有定位器：${loc.path}`);
      continue;
    }
    const end = loc.end ?? loc.start;
    if (loc.start < 1 || end < loc.start) {
      problems.push(`${where}  行号区间非法：${loc.path} ${loc.start}-${end}`);
      continue;
    }
    if (end > lines.length) {
      problems.push(`${where}  超出文件行数（共 ${lines.length} 行）：${loc.path} ${loc.start}-${end}`);
      continue;
    }
    if (!lines[loc.start - 1]?.trim()) {
      problems.push(`${where}  起始行是空行：${loc.path} ${loc.start}`);
    }
    if (!lines[end - 1]?.trim()) {
      problems.push(`${where}  结束行是空行：${loc.path} ${end}`);
    }
  }
  return { doc, problems };
}

const argv = process.argv.slice(2);
if (!argv.length || argv[0] === '-h' || argv[0] === '--help') usage();

if (argv[0] === '--check') {
  const docs = [];
  let root = process.cwd();
  let quiet = false;
  const dirs = [];
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i] === '--root') root = path.resolve(argv[++i]);
    else if (argv[i] === '--quiet') quiet = true;
    else if (argv[i] === '--dir') dirs.push(path.resolve(argv[++i]));
    else docs.push(path.resolve(argv[i]));
  }
  if (dirs.length) {
    // --dir 下每个 .md 都查（plans/readings 一起跑时省得手写文件列表）；可重复给多个 --dir
    for (const dir of dirs) {
      for (const name of readdirSync(dir)) {
        if (name.endsWith('.md')) docs.push(path.join(dir, name));
      }
    }
  }
  if (!docs.length) usage();
  let bad = 0;
  let total = 0;
  for (const docPath of docs) {
    const { doc, problems } = checkDoc(docPath, root);
    total += doc.locations.length;
    bad += problems.length;
    if (!quiet || problems.length) {
      const rel = path.relative(ROOT, docPath);
      console.log(`${problems.length ? '✖' : '✔'} ${rel}  ${doc.locations.length} 处 @file，${problems.length} 处有问题`);
    }
    for (const p of problems) console.log(`  ${p}`);
  }
  console.log(bad ? `\n共 ${total} 处 @file，${bad} 处有问题` : `\n共 ${total} 处 @file，全部通过`);
  process.exit(bad ? 1 : 0);
}

const [file, from, to] = argv;
process.exit(printLines(path.resolve(file), from, to));
