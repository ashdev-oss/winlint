import { diagnostic } from '../diagnostic.js';
import type { Diagnostic } from '../types.js';

/** GitHub's Windows runners, and the plain `windows` label of a self-hosted one. */
const WINDOWS_RUNNER = /windows-(?:latest|\d{4})|[[,\s]windows\s*[\],]/;

export function isWorkflow(path: string): boolean {
  return /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path);
}

/** Reports when a repository has GitHub Actions workflows but never runs one on Windows. */
export function checkWorkflows(workflows: readonly { path: string; text: string }[]): Diagnostic | null {
  if (workflows.length === 0 || workflows.some((workflow) => WINDOWS_RUNNER.test(workflow.text))) return null;
  return diagnostic(
    'ci-windows',
    'None of the GitHub Actions workflows runs on a Windows runner, so Windows breakage goes unnoticed until a user reports it.',
    { file: workflows[0]!.path },
    { suggestion: 'Add windows-latest to the matrix of at least one workflow.' },
  );
}
