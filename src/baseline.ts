import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { WinlintError } from './config.js';
import type { Diagnostic, LintResult } from './types.js';

export const MAX_BASELINE_BYTES = 16 * 1024 * 1024;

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

/** Produce a loadable canonical baseline or fail before writing any bytes. Allow for
 * Windows PowerShell 5.1's UTF-16LE BOM, CRLF conversion and an extra final line.
 */
export function serializeBaseline(baseline: Baseline): string {
  const text = JSON.stringify(parseBaseline(baseline), null, 2) + '\n';
  const windowsBytes = Buffer.byteLength(text.replace(/\n/g, '\r\n'), 'utf16le') + 6;
  if (Buffer.byteLength(text, 'utf8') + 5 > MAX_BASELINE_BYTES || windowsBytes > MAX_BASELINE_BYTES) {
    throw new WinlintError('Baseline is too large for a guaranteed round-trip (16 MiB input limit). Split the scan scope.');
  }
  return text;
}

function decodeBaseline(bytes: Buffer): string {
  const utf16le = bytes[0] === 0xff && bytes[1] === 0xfe;
  const utf16be = bytes[0] === 0xfe && bytes[1] === 0xff;
  const encoding = utf16le ? 'utf-16le' : utf16be ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new WinlintError('Invalid baseline text encoding. Use UTF-8 or BOM-marked UTF-16.'); }
}

export async function loadBaseline(file: string): Promise<Baseline> {
  try {
    // Check before open to avoid blocking on a special file. Check the opened handle
    // again and read at most its original size + one byte, even if it is replaced/grows.
    const initial = await stat(file);
    if (!initial.isFile() || initial.size > MAX_BASELINE_BYTES) throw new WinlintError('Baseline must be a regular file of no more than 16 MiB.');
    const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_BASELINE_BYTES) throw new WinlintError('Baseline must be a regular file of no more than 16 MiB.');
      const buffer = Buffer.alloc(info.size + 1);
      let used = 0;
      while (used < buffer.length) {
        const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used);
        if (bytesRead === 0) break;
        used += bytesRead;
      }
      if (used !== info.size) throw new WinlintError('Baseline changed size while being read; retry from a stable file.');
      const text = decodeBaseline(buffer.subarray(0, used));
      let value: unknown;
      try { value = JSON.parse(text); } catch { throw new WinlintError('Invalid baseline JSON.'); }
      return parseBaseline(value);
    } finally { await handle.close(); }
  } catch (error) {
    if (error instanceof WinlintError) throw error;
    throw new WinlintError('Could not read baseline: ' + (error instanceof Error ? error.message : String(error)));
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
