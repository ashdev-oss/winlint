import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lint } from '../src/lint.js';
import { invalidSegment } from '../src/rules/tree.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
describe('scan trust boundaries', () => {
  it('reports a literal backslash in a filename as incompatible with Windows', () => {
    expect(invalidSegment('part\\name.js')).not.toBeNull();
  });
  it('does not silently decode and certify non-UTF8 source', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'winlint-encoding-'));
    roots.push(root);
    await writeFile(path.join(root, 'package.json'), '{}');
    await writeFile(path.join(root, 'bad.js'), Buffer.concat([Buffer.from('// comment '), Buffer.from([0xc3, 0x28])]));
    const result = await lint(root);
    expect(result.coverage.issues).toContainEqual({ file: 'bad.js', reason: 'invalid-encoding' });
  });
});
