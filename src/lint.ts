import path from 'node:path';
import { loadConfig, WinlintError } from './config.js';
import { isDirectory, loadFileSource, repositoryRoot } from './files.js';
import { createIgnoreMatcher } from './ignore.js';
import { collectGitattributes } from './gitattributes.js';
import { defaultSeverity, isRuleId, normalizeLevel } from './rules.js';
import { checkWorkflows, isWorkflow } from './rules/ci.js';
import { checkPackageJson, isPackageJson } from './rules/scripts.js';
import { isSourceFile, isTestFile, lintSource } from './rules/source.js';
import { checkTree } from './rules/tree.js';
import type { Diagnostic, FileSource, LintOptions, LintResult, RuleId, RuleLevel, Severity } from './types.js';

export const DEFAULT_MAX_PATH_LENGTH = 200;
/** Files larger than this are listed but their content isn't parsed. */
const MAX_PARSED_SIZE = 2 * 1024 * 1024;
const CONCURRENCY = 16;

async function readAll(source: FileSource, files: readonly string[]): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < files.length) {
      const file = files[next++]!;
      const text = await source.readFile(file);
      if (text !== null) texts.set(file, text);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker));
  return texts;
}

/** Checks options that came from code rather than from the command line, where the types can't help. */
function checkOptions(options: LintOptions): void {
  if (options.ignore !== undefined && (!Array.isArray(options.ignore) || options.ignore.some((pattern) => typeof pattern !== 'string'))) {
    throw new WinlintError('options.ignore must be an array of globs.');
  }
  const length = options.maxPathLength;
  if (length !== undefined && (typeof length !== 'number' || !Number.isInteger(length) || length <= 0)) {
    throw new WinlintError('options.maxPathLength must be a positive whole number.');
  }
  for (const [id, level] of Object.entries(options.rules ?? {})) {
    if (!isRuleId(id)) throw new WinlintError(`options.rules has no rule named "${id}". Run "winlint --list-rules" to see every rule.`);
    if (!normalizeLevel(level)) throw new WinlintError(`options.rules.${id} must be "error", "warning", "info" or "off".`);
  }
}

/** Lints a project. Throws a WinlintError for a missing directory or an invalid config. */
export async function lint(cwd: string = process.cwd(), options: LintOptions = {}): Promise<LintResult> {
  const root = path.resolve(cwd);
  checkOptions(options);
  if (!(await isDirectory(root))) {
    throw new WinlintError(`Not a directory: ${root}`);
  }

  const { config } = await loadConfig(root, options.configPath);
  const source = options.source ?? (await loadFileSource(root));
  // A submodule is a folder on disk but one line in git's list. Nothing reads it, yet its name belongs to the tree rules.
  const listed = source.files.filter((file) => !/(^|\/)node_modules\//.test(file.path));
  const files = listed.filter((file) => file.mode !== '160000');
  const levels: Partial<Record<RuleId, RuleLevel>> = { ...config.rules, ...options.rules };
  const isIgnored = createIgnoreMatcher([...(config.ignore ?? []), ...(options.ignore ?? [])]);
  const maxPathLength = options.maxPathLength ?? config.maxPathLength ?? DEFAULT_MAX_PATH_LENGTH;

  const inspectable = files.filter((file) => isPackageJson(file.path) || isSourceFile(file.path) || isWorkflow(file.path));
  // Git reads a .gitattributes from the working tree, staged or not, and so does winlint: the root
  // file, and the ones in the folders above shell scripts, which are the only files they decide about.
  const folders = new Set(['']);
  for (const file of files) {
    for (let slash = file.path.endsWith('.sh') ? file.path.indexOf('/') : -1; slash !== -1; slash = file.path.indexOf('/', slash + 1)) {
      folders.add(file.path.slice(0, slash + 1));
    }
  }
  const attributePaths = [...folders].map((folder) => `${folder}.gitattributes`);
  const texts = await readAll(source, [...attributePaths, ...inspectable.map((file) => file.path)]);
  const attributes = collectGitattributes(
    attributePaths.flatMap((path) => {
      const text = texts.get(path);
      return text === undefined ? [] : [{ path, text }];
    }),
  );

  const diagnostics: Diagnostic[] = checkTree(listed, { maxPathLength, attributes });
  const workflows: { path: string; text: string }[] = [];
  let filesChecked = 0;
  let unreadable = 0;

  for (const file of inspectable) {
    const text = texts.get(file.path);
    // A package.json under a test folder is a fixture: its scripts are data, not commands anyone runs.
    if (isPackageJson(file.path) && isTestFile(file.path)) continue;
    if (text === undefined) {
      // Listed, but gone from the working tree or not readable.
      unreadable++;
      continue;
    }
    filesChecked++;
    if (isPackageJson(file.path)) diagnostics.push(...checkPackageJson(file.path, text));
    else if (isWorkflow(file.path)) workflows.push({ path: file.path, text });
    else if (text.length <= MAX_PARSED_SIZE) diagnostics.push(...lintSource(file.path, text));
  }
  const ci = checkWorkflows(workflows);
  if (ci) diagnostics.push(ci);

  const kept = diagnostics
    .filter((diagnostic): boolean => {
      const level = levels[diagnostic.rule] ?? defaultSeverity(diagnostic.rule);
      if (level === 'off' || isIgnored(diagnostic.location.file)) return false;
      const script = diagnostic.location.script === undefined ? undefined : config.scripts?.[diagnostic.location.script];
      return !(script === 'off' || (Array.isArray(script) && script.includes(diagnostic.rule)));
    })
    .map((diagnostic) => ({ ...diagnostic, severity: (levels[diagnostic.rule] ?? defaultSeverity(diagnostic.rule)) as Severity }));

  // Plain text order, so that the output is the same whatever locale the machine has.
  const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  kept.sort(
    (a, b) =>
      byText(a.location.file, b.location.file) ||
      (a.location.line ?? 0) - (b.location.line ?? 0) ||
      (a.location.column ?? 0) - (b.location.column ?? 0) ||
      byText(a.location.script ?? '', b.location.script ?? '') ||
      byText(a.rule, b.rule),
  );

  const counts: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  for (const diagnostic of kept) counts[diagnostic.severity]++;

  return {
    root,
    repository: source.kind === 'git' ? await repositoryRoot(root) : null,
    sourceKind: source.kind,
    filesChecked,
    unreadable,
    diagnostics: kept,
    counts,
  };
}
