/** VSR DSL —— 阅读仓库的纯数据模型。核心层不依赖 vscode，便于单测。 */

export type DirectiveKind = 'file' | 'ask' | 'answer' | 'note' | 'tag' | 'status' | 'learn' | 'habit';

export interface Directive {
  kind: DirectiveKind;
  /** 去掉指令名后的载荷原文（`@file` 里是路径部分，见 location） */
  text: string;
  /** `@file` 解析出的定位信息 */
  location?: SourceLocation;
  /** 源文件中的 1 基行号 */
  line: number;
  /** 原始整行 */
  raw: string;
}

export interface SourceLocation {
  /** 工作区相对路径，posix 分隔符；`*` 表示在工作区里搜 */
  path: string;
  /** 1 基起始行 */
  start?: number;
  /** 1 基结束行 */
  end?: number;
  /** 行号漂移时用「按内容找」的定位器；打开时才算出行号 */
  locator?: Locator;
}

/** 定位器：不写死行号，打开文件时按内容找范围（借自 file-ref-tags 的定位思路） */
export type LocatorKind = 'class' | 'regex' | 'text';

export interface Locator {
  kind: LocatorKind;
  /** class 名、正则原文，或要匹配的代码片段 */
  value: string;
  /** 命中后是否扩到整个块（花括号 / 缩进）；class 默认 true */
  block?: boolean;
}

export interface Section {
  /** 标题原文（去掉序号前缀） */
  title: string;
  /** 标题里的显式序号，如 "## 3. 标题" → 3 */
  order?: number;
  /** 标题层级 */
  level: number;
  /** 源文件 1 基行号 */
  line: number;
  /** 标题之后、正文之前的空行数（用于回填定位） */
  bodyStart: number;
  directives: Directive[];
  /** 非指令的正文行 */
  prose: string[];
}

/** 文档类型：阅读计划 / 我自己的批注与提问 / 阅读批注（AI 生成的源码解析） */
export type DocKind = 'plan' | 'notes' | 'reading' | 'unknown';

export interface VsrDocument {
  /** 绝对路径（读盘时给出） */
  filePath: string;
  /** front-matter 键值 */
  meta: Record<string, unknown>;
  /** front-matter 原文（不含分隔符） */
  frontMatterRaw: string;
  kind: DocKind;
  title: string;
  sections: Section[];
  /** 全部 @file 指令（文档链接用） */
  locations: Directive[];
  /** 全部 @ask 指令 */
  questions: Directive[];
}

export interface DocSummary {
  filePath: string;
  /** 相对工作区根目录的 posix 路径 */
  relPath: string;
  title: string;
  kind: DocKind;
  stepCount: number;
  questionCount: number;
  answeredCount: number;
}
