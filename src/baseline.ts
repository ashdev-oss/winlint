import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { MAX_INPUT_BYTES } from './files.js';
import { WinlintError } from './config.js';
import type { Diagnostic, LintResult } from './types.js';

export interface BaselineEntry { fingerprint: string; count: number }
export interface Baseline { schemaVersion: 1; entries: BaselineEntry[] }

/** Location-independent within a file so ordinary insertion of lines does not invalidate debt.
 * Counts (not sets) avoid suppressing additional identical findings. Severity and evidence are
 * included so edits and severity upgrades are re-reviewed.
 */
export function fingerprint(diagnostic: Diagnostic): string {
  return createHash('sha256').update(JSON.stringify([
    diagnostic.rule, diagnostic.severity, diagnostic.location.file, diagnostic.location.script ?? null,
    diagnostic.message, diagnostic.evidence ?? null,
  ])).digest('hex');
}

export function createBaseline(result: LintResult): Baseline {
  if (result.coverage.issues.length) throw new WinlintError('Cannot create a baseline from an incomplete scan.');
  if (result.baseline) throw new WinlintError('Cannot create a baseline from an already filtered scan.');
  const counts = new Map<string, number>();
  for (const d of result.diagnostics) {
    const key = fingerprint(d);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return { schemaVersion: 1, entries: [...counts.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([fingerprint, count]) => ({ fingerprint, count })) };
}

export function parseBaseline(value: unknown): Baseline {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new WinlintError('Invalid baseline: expected an object.');
  const { schemaVersion, entries } = value as Record<string, unknown>;
  if (schemaVersion !== 1 || !Array.isArray(entries)) throw new WinlintError('Invalid baseline: unsupported schema or missing entries.');
  const seen = new Set<string>();
  const validated: BaselineEntry[] = [];
  for (const item of entries) {
    const { fingerprint, count } = item ?? {};
    if (typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint) ||
      !Number.isSafeInteger(count) || count < 1 || seen.has(fingerprint)) throw new WinlintError('Invalid baseline entry.');
    seen.add(fingerprint);
    validated.push({ fingerprint, count });
  }
  return { schemaVersion: 1, entries: validated };
}

export async function loadBaseline(file: string): Promise<Baseline> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_INPUT_BYTES) throw new WinlintError('Baseline must be a regular file of no more than 2 MiB.');
    return parseBaseline(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    if (error instanceof WinlintError) throw error;
    throw new WinlintError(`Could not read baseline: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function applyBaseline(result: LintResult, input: Baseline): LintResult {
  if (result.baseline) throw new WinlintError("A baseline has already been applied.");
  const counts = { error: 0, warning: 0, info: 0 };
  const remaining = new Map(parseBaseline(input).entries.map(entry => [entry.fingerprint, entry.count]));
  const diagnostics = result.diagnostics.filter(d => {
    const key = fingerprint(d);
    const left = remaining.get(key) ?? 0;
    if (left > 0) { remaining.set(key, left - 1); return false; }
    counts[d.severity]++;
    return true;
  });
  return { ...result, diagnostics, counts, baseline: { suppressed: result.diagnostics.length - diagnostics.length } };
}
