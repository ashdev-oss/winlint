import path from 'node:path';
import { loadConfig, WinlintError } from './config.js';
import { isDirectory, loadFileSource } from './files.js';
import { createIgnoreMatcher } from './ignore.js';
import { parseGitattributes, type AttrLine } from './gitattributes.js';
import { defaultSeverity } from './rules.js';
import { checkWorkflows, isWorkflow } from './rules/ci.js';
import { checkPackageJson, isPackageJson } from './rules/scripts.js';
import { isSourceFile, lintSource } from './rules/source.js';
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

/** Lints a project. Throws a WinlintError for a missing directory or an invalid config. */
export async function lint(cwd: string = process.cwd(), options: LintOptions = {}): Promise<LintResult> {
  const root = path.resolve(cwd);
  if (!(await isDirectory(root))) {
    throw new WinlintError(`Not a directory: ${root}`);
  }

  const { config } = await loadConfig(root, options.configPath);
  const source = options.source ?? (await loadFileSource(root));
  const files = source.files.filter((file) => !/(^|\/)node_modules\//.test(file.path) && file.mode !== '160000');
  const levels: Partial<Record<RuleId, RuleLevel>> = { ...config.rules, ...options.rules };
  const isIgnored = createIgnoreMatcher([...(config.ignore ?? []), ...(options.ignore ?? [])]);
  const maxPathLength = options.maxPathLength ?? config.maxPathLength ?? DEFAULT_MAX_PATH_LENGTH;

  const inspectable = files.filter((file) => isPackageJson(file.path) || isSourceFile(file.path) || isWorkflow(file.path));
  const texts = await readAll(source, ['.gitattributes', ...inspectable.map((file) => file.path)]);
  const attributes = texts.has('.gitattributes') ? parseGitattributes(texts.get('.gitattributes')!) : null;

  const diagnostics: Diagnostic[] = checkTree(files, { maxPathLength, attributes });
  const workflows: { path: string; text: string }[] = [];
  let filesChecked = 0;

  for (const file of inspectable) {
    const text = texts.get(file.path);
    if (text === undefined) continue;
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

  kept.sort(
    (a, b) =>
      a.location.file.localeCompare(b.location.file) ||
      (a.location.line ?? 0) - (b.location.line ?? 0) ||
      (a.location.column ?? 0) - (b.location.column ?? 0) ||
      (a.location.script ?? '').localeCompare(b.location.script ?? '') ||
      a.rule.localeCompare(b.rule),
  );

  const counts: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  for (const diagnostic of kept) counts[diagnostic.severity]++;

  return { root, sourceKind: source.kind, filesChecked, diagnostics: kept, counts };
}
