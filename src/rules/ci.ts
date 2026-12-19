import { diagnostic } from '../diagnostic.js';
import type { Diagnostic } from '../types.js';

export function isWorkflow(path: string): boolean {
  return /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path);
}

/** A runner label that runs on Windows: one of GitHub's own (`windows-latest`, `windows-2025`, `windows-11-arm`…) or a self-hosted one that says windows. */
const WINDOWS_LABEL = /^windows(?:-[\w.-]+)?$/i;
const EXPRESSION = /\$\{\{.*\}\}/;
/** The same label wherever else a workflow writes it on its own, as a whole item: in a matrix, or as an input given to a workflow it calls. Not the word inside a job's name. */
const WINDOWS_LABEL_WRITTEN = /(?:^|\[|\]|,|\(|:|-)[ \t]*["']?windows(?:-[\w.-]+)?(?=[ \t]*(?:$|\]|,|"|'|}|#))/i;
/** A job that calls another workflow, which brings its own `runs-on`. */
const CALLS_WORKFLOW = /^\s+uses:\s*\S+\.ya?ml\s*$/;

const unquote = (label: string): string => label.trim().replace(/^["']|["']$/g, '');

/** The lines of a workflow without what follows an unquoted `#`, which YAML takes for a comment. */
function withoutComments(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.replace(/(^|\s)#.*$/, ''));
}

/** Every runner label the workflow's `runs-on` names, whether it names one, lists them in brackets, or lists them on the lines below. */
function runnerLabels(lines: readonly string[]): string[] {
  const labels: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    const match = /^\s*runs-on\s*:\s*(.*)$/.exec(lines[at]!);
    if (!match) continue;
    const value = match[1]!.trim();
    if (value !== '') {
      labels.push(...(value.startsWith('[') ? value.slice(1, -1).split(',') : [value]).map(unquote));
      continue;
    }
    for (let next = at + 1; next < lines.length; next++) {
      const item = /^\s+-\s+(.*)$/.exec(lines[next]!);
      if (!item) break;
      labels.push(unquote(item[1]!));
    }
  }
  return labels;
}

/** Reports when a repository has GitHub Actions workflows but never runs one on Windows. */
export function checkWorkflows(workflows: readonly { path: string; text: string }[]): Diagnostic | null {
  if (workflows.length === 0) return null;

  const runsOnWindows = (text: string): boolean => {
    const lines = withoutComments(text);
    const labels = runnerLabels(lines);
    if (labels.some((label) => WINDOWS_LABEL.test(label))) return true;
    // A label filled in from outside, such as `${{ inputs.os }}`, can be a Windows one: that can't be told from here.
    if (labels.some((label) => EXPRESSION.test(label) && !label.includes('matrix.'))) return true;
    const written = lines.some((line) => WINDOWS_LABEL_WRITTEN.test(line));
    // A label filled in from a matrix of this file is a Windows one wherever the matrix names it.
    if (labels.length === 0 || labels.some((label) => EXPRESSION.test(label))) return written;
    // The jobs that call another workflow hand their runner over to it, and say which one they want.
    return written && lines.some((line) => CALLS_WORKFLOW.test(line));
  };
  if (workflows.some((workflow) => runsOnWindows(workflow.text))) return null;
  return diagnostic(
    'ci-windows',
    'None of the GitHub Actions workflows runs on a Windows runner, so Windows breakage goes unnoticed until a user reports it.',
    { file: workflows[0]!.path },
    { suggestion: 'Add windows-latest to the matrix of at least one workflow.' },
  );
}
