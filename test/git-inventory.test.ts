import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
  it('does not hide a source directory by treating a literal plus as a regex quantifier', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'winlint-inventory-'));
    roots.push(root);
    execFileSync('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, '.gitignore'), '/[^][]+??/\n');
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'bad.js'), "import { execSync } from 'node:child_process'; execSync('rm -rf dist');");
    expect(spawnSync('git', ['-c', 'core.excludesFile=', 'check-ignore', 'src/bad.js'], { cwd: root }).status).toBe(1);
    const checked = await run(['--json', '--require-complete-scan', root]);
    expect(checked.code).toBe(1);
    const result = JSON.parse(checked.stdout);
    expect(result.coverage.issues).toEqual([]);
    expect(result.filesChecked).toBe(1);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ location: expect.objectContaining({ file: 'src/bad.js' }), rule: 'posix-command', severity: 'error' }));
  });
  it('still permits a loose directory or valid empty Git index', async () => {
    const root = await project();
    expect((await lint(root)).coverage.issues).toEqual([]);
    execFileSync('git', ['init', '-q'], { cwd: root });
    expect((await lint(root)).coverage.issues).toEqual([]);
  });
});
