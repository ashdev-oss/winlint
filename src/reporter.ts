import path from 'node:path';
import type { RuleArea } from './rules.js';
import { RULES } from './rules.js';
import type { Diagnostic, LintResult, Severity } from './types.js';

export type Format = 'text' | 'json' | 'github';

export interface ReportOptions {
  /** Whether to use colors. */
  color?: boolean;
  /** Leave out warnings and info findings. */
  quiet?: boolean;
}

const SYMBOL: Record<Severity, string> = { error: '✖', warning: '⚠', info: 'ℹ' };
const COLOR: Record<Severity, string> = { error: '31', warning: '33', info: '36' };
const AREA_TITLE: Record<RuleArea, string> = {
  shell: 'Shell commands, in npm scripts and in strings handed to child_process',
  tree: 'The repository file list',
  source: 'JavaScript and TypeScript source',
  ci: 'Continuous integration',
};

function shown(result: LintResult, options: ReportOptions): Diagnostic[] {
  return options.quiet ? result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error') : result.diagnostics;
}

function count(total: number, singular: string, plural = `${singular}s`): string {
  return `${total} ${total === 1 ? singular : plural}`;
}

/**
 * Writes control characters in a visible form. Tracked file names come from the repository, and a
 * terminal would otherwise carry out an escape sequence hidden in one, or split a name at a line break.
 */
export function plainText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

export function formatText(result: LintResult, options: ReportOptions = {}): string {
  const color = options.color === true;
  const paint = (code: string, text: string): string => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const diagnostics = shown(result, options);
  const out: string[] = [];

  for (const diagnostic of diagnostics) {
    const where = plainText(
      [diagnostic.location.file, diagnostic.location.line, diagnostic.location.column].filter((part) => part !== undefined).join(':'),
    );
    const script = diagnostic.location.script === undefined ? '' : plainText(`  scripts.${diagnostic.location.script}`);
    out.push('');
    out.push(paint('1', where) + paint('2', script));
    out.push(`  ${paint(COLOR[diagnostic.severity], `${SYMBOL[diagnostic.severity]} ${diagnostic.rule}`)}`);
    out.push(`    ${plainText(diagnostic.message)}`);
    if (diagnostic.evidence) out.push(paint('2', `    ${plainText(diagnostic.evidence)}`));
    if (diagnostic.suggestion) out.push(paint('32', `    → ${plainText(diagnostic.suggestion)}`));
  }

  out.push('');
  // The summary takes its colour from the worst finding, not from the one that happens to sort first.
  const tone = result.counts.error > 0 ? COLOR.error : result.counts.warning > 0 ? COLOR.warning : COLOR.info;
  if (diagnostics.length === 0) {
    const checked = paint('2', ` (checked ${count(result.filesChecked, 'file')})`);
    const hidden = [count(result.counts.warning, 'warning'), count(result.counts.info, 'info finding', 'info findings')]
      .filter((part) => !part.startsWith('0 '))
      .join(' and ');
    // With --quiet, a clean sheet means no errors: warnings and info findings are still hidden from it.
    const incomplete = result.coverage.issues.length > 0;
    const noProblems = result.baseline ? 'No new problems found' : 'No problems found';
    out.push(incomplete ? 'No findings in checked content; scan incomplete' + checked : hidden ? paint('32', '✔ No errors') + paint('2', `${checked}; ${hidden} hidden`) : paint('32', `✔ ${noProblems}`) + checked);
  } else {
    const errors = count(result.counts.error, 'error');
    const warnings = count(result.counts.warning, 'warning');
    const infos = count(result.counts.info, 'info');
    const summary = [errors, warnings, infos].filter((part) => !part.startsWith('0 ')).join(', ');
    const files = new Set(diagnostics.map((diagnostic) => diagnostic.location.file)).size;
    out.push(paint(tone, summary) + ` in ${count(files, 'file')} (checked ${count(result.filesChecked, 'file')})`);
  }
  if (result.sourceKind === 'filesystem') {
    const failedGit = result.coverage.issues.some(issue => issue.reason === 'git-inventory-failed');
    out.push(paint('2', failedGit
      ? 'Git repository inventory could not be listed; filesystem fallback is incomplete.'
      : 'Not a git repository with staged files, so the directory was scanned instead of the index.'));
  }
  if (result.unreadable > 0) {
    out.push(paint('2', `${count(result.unreadable, 'file')} in the file list couldn't be read, so ${result.unreadable === 1 ? 'its' : 'their'} contents weren't checked.`));
  }
  if (result.coverage.excluded) out.push(`Intentionally excluded ${count(result.coverage.excluded, 'file')} from content checks.`);
  if (result.baseline) out.push(`Baseline suppressed ${count(result.baseline.suppressed, 'finding')}.`);
  if (result.coverage.issues.length) {
    out.push(`Incomplete scan: ${count(result.coverage.issues.length, 'coverage issue')}. `);
    for (const issue of result.coverage.issues) out.push(`  ${plainText(issue.file)}: ${issue.reason}`);
  }
  return `${out.join('\n')}\n`;
}

/** Workflow commands that GitHub Actions turns into annotations on the commit or pull request. */
export function formatGithub(result: LintResult, options: ReportOptions = {}): string {
  const escapeProperty = (text: string): string => text.replace(/%/g, '%25').replace(/:/g, '%3A').replace(/,/g, '%2C').replace(/\r/g, '').replace(/\n/g, '%0A');
  const escapeData = (text: string): string => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

  // GitHub matches `file` against the repository, so a folder inside one is named by its path from the repository root.
  const inside = result.repository === null ? '' : path.relative(result.repository, result.root).split(path.sep).join('/');
  const folder = inside === '' || inside.startsWith('..') ? '' : `${inside}/`;

  const lines = shown(result, options).map((diagnostic) => {
    const properties = [`file=${escapeProperty(folder + diagnostic.location.file)}`];
    if (diagnostic.location.line !== undefined) properties.push(`line=${diagnostic.location.line}`);
    if (diagnostic.location.column !== undefined) properties.push(`col=${diagnostic.location.column}`);
    properties.push(`title=${escapeProperty(`winlint: ${diagnostic.rule}`)}`);
    const script = diagnostic.location.script === undefined ? '' : ` (script "${diagnostic.location.script}")`;
    const fix = diagnostic.suggestion ? ` Fix: ${diagnostic.suggestion}` : '';
    const level = diagnostic.severity === 'info' ? 'notice' : diagnostic.severity;
    return `::${level} ${properties.join(',')}::${escapeData(`${diagnostic.location.file}${script}.${diagnostic.message}${fix}`)}`;
  });
  for (const issue of result.coverage.issues) lines.push(`::warning title=winlint%3A incomplete scan,file=${escapeProperty(folder + issue.file)}::${escapeData(issue.reason)}`);
  if (result.baseline) lines.push(`::notice title=winlint%3A baseline::Suppressed ${result.baseline.suppressed} known findings`);
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

export function formatJson(result: LintResult): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}

export function formatRules(): string {
  const out: string[] = [];
  const width = Math.max(...RULES.map((rule) => rule.id.length));
  for (const area of ['shell', 'tree', 'source', 'ci'] as const) {
    out.push('');
    out.push(AREA_TITLE[area]);
    for (const rule of RULES.filter((item) => item.area === area)) {
      out.push(`  ${rule.id.padEnd(width)}  ${rule.severity.padEnd(7)}  ${rule.description}`);
    }
  }
  return `${out.join('\n').trim()}\n`;
}
