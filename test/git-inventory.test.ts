import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import { lint } from '../src/lint.js';

const roots: string[] = [];
async function project() {
  const root = await mkdtemp(path.join(tmpdir(), 'winlint-inventory-'));
  roots.push(root);
  await writeFile(path.join(root, 'package.json'), '{"name":"test-fixture"}');
  return root;
}
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function run(args: string[]) {
  let stdout = '', stderr = '';
  const out = new Writable({ write(chunk, _enc, next) { stdout += String(chunk); next(); } });
  const err = new Writable({ write(chunk, _enc, next) { stderr += String(chunk); next(); } });
  return { code: await main(args, { out, err }), stdout, stderr };
}
describe('Git inventory failure is not a complete scan', () => {
  it('discloses corrupt index, fails strict and refuses a baseline even with broad exclusions', async () => {
    const root = await project();
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', 'package.json'], { cwd: root });
    await writeFile(path.join(root, '.git', 'index'), Buffer.from('invalid index'));
    expect(spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root }).status).toBe(0);
    expect(spawnSync('git', ['ls-files', '--stage'], { cwd: root }).status).not.toBe(0);
    const checked = await run(['--json', '--require-complete-scan', root]);
    expect(checked.code).toBe(2);
    expect(JSON.parse(checked.stdout).coverage.issues).toContainEqual({ file: '.', reason: 'git-inventory-failed' });
    const skipped = await run(['--json', '--require-complete-scan', '--ignore', '*', root]);
    expect(skipped.code).toBe(2);
    expect((await run(['--create-baseline', root])).code).toBe(2);
    expect((await run([root])).stdout).toContain('Git repository inventory could not be listed');
  });
  it('still permits a loose directory or valid empty Git index', async () => {
    const root = await project();
    expect((await lint(root)).coverage.issues).toEqual([]);
    execFileSync('git', ['init', '-q'], { cwd: root });
    expect((await lint(root)).coverage.issues).toEqual([]);
  });
});
