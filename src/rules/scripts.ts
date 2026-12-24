import { diagnostic } from '../diagnostic.js';
import { scriptKeyPositions, withoutByteOrderMark } from '../json.js';
import { analyzeScript } from '../shell.js';
import type { Diagnostic } from '../types.js';

export function isPackageJson(path: string): boolean {
  return path === 'package.json' || path.endsWith('/package.json');
}

/** Lints the scripts of one package.json file. */
export function checkPackageJson(path: string, text: string, incomplete?: () => void): Diagnostic[] {
  // Editors measure columns from the first real character, so the mark is left out of the positions too.
  const plain = withoutByteOrderMark(text);
  let manifest: unknown;
  try {
    manifest = JSON.parse(plain);
  } catch {
    incomplete?.();
    return [];
  }
  const scripts = (manifest as { scripts?: unknown } | null)?.scripts;
  if (scripts === null || typeof scripts !== 'object') return [];

  const positions = scriptKeyPositions(plain);
  const diagnostics: Diagnostic[] = [];
  for (const [name, command] of Object.entries(scripts as Record<string, unknown>)) {
    // Some projects keep notes as scripts named "//…". They never run.
    if (typeof command !== 'string' || name.startsWith('//')) continue;
    const position = positions.get(name);
    for (const finding of analyzeScript(command, { where: 'npm runs this script in cmd.exe' })) {
      diagnostics.push(
        diagnostic(
          finding.rule,
          finding.message,
          { file: path, script: name, line: position?.line, column: position?.column },
          { suggestion: finding.suggestion, evidence: finding.evidence },
        ),
      );
    }
  }
  return diagnostics;
}
