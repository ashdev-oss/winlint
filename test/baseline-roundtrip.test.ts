import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBaseline, loadBaseline, applyBaseline, serializeBaseline, MAX_BASELINE_BYTES } from '../src/baseline.js';
import type { LintResult, Diagnostic } from '../src/types.js';

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'winlint-baseline-roundtrip-'));
  roots.push(root);
  return path.join(root, 'baseline.json');
}
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

function result(size: number): LintResult {
  const diagnostics: Diagnostic[] = Array.from({length: size}, (_, i) => ({
    rule: 'posix-command', severity: 'error', location: { file: 'src/f' + i + '.js', line: 1 },
    message: 'known example', evidence: 'rm -rf dist',
  }));
  return { root: '.', repository: null, sourceKind: 'custom', filesChecked: size, unreadable: 0,
    counts: { error: size, warning: 0, info: 0 }, diagnostics, coverage: { issues: [], excluded: 0 } };
}
describe('baseline round-trip review regressions', () => {
  it('loads a baseline created for 20,000 distinct findings', async () => {
    const input = result(20_000);
    const expected = createBaseline(input);
    const file = await fixture();
    await writeFile(file, serializeBaseline(expected));
    expect(await loadBaseline(file)).toEqual(expected);
    expect(applyBaseline(input, await loadBaseline(file)).baseline?.suppressed).toBe(20_000);
  });
  it('accepts UTF-8 BOM and Windows PowerShell 5.1 UTF16LE+BOM output', async () => {
    const expected = createBaseline(result(2));
    const file = await fixture();
    const text = JSON.stringify(expected, null, 2) + '\n';
    await writeFile(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]));
    expect(await loadBaseline(file)).toEqual(expected);
    await writeFile(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text.replace(/\n/g, '\r\n'), 'utf16le')]));
    expect(await loadBaseline(file)).toEqual(expected);
  });

  it('round-trips a 20,000-entry generated baseline after PowerShell-style redirection', async () => {
    const expected = createBaseline(result(20_000));
    const file = await fixture();
    const data = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(serializeBaseline(expected).replace(/\n/g, '\r\n'), 'utf16le')]);
    expect(data.byteLength).toBeLessThanOrEqual(MAX_BASELINE_BYTES);
    await writeFile(file, data);
    expect((await loadBaseline(file)).entries.length).toBe(20_000);
  });
  it('fails explicitly before serializing a file beyond its cross-encoding limit and refuses oversized input', async () => {
    const big = { schemaVersion: 1 as const, entries: Array.from({ length: 72_000 }, (_, i) => ({
      fingerprint: i.toString(16).padStart(64, '0'), count: 1,
    })) };
    expect(() => serializeBaseline(big)).toThrow(/too large/);
    const file = await fixture();
    await writeFile(file, Buffer.alloc(MAX_BASELINE_BYTES + 1));
    await expect(loadBaseline(file)).rejects.toThrow(/16 MiB/);
  });
  it('accepts a valid JSON baseline exactly at the loader bound', async () => {
    const file = await fixture();
    const text = serializeBaseline(createBaseline(result(1)));
    await writeFile(file, Buffer.concat([Buffer.from(text), Buffer.alloc(MAX_BASELINE_BYTES - Buffer.byteLength(text), 0x20)]));
    expect((await loadBaseline(file)).entries).toHaveLength(1);
  });
});
