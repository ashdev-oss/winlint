import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { lint } from '../src/lint.js';
import { main } from '../src/main.js';
import { checkTree } from '../src/rules/tree.js';

const roots: string[] = [];
async function project(files: Record<string, string> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'winlint-maturity-'));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), text);
  }
  return root;
}
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function run(args: string[]) {
  let stdout = '', stderr = '';
  const out = new Writable({ write(chunk, _enc, next) { stdout += String(chunk); next(); } });
  const err = new Writable({ write(chunk, _enc, next) { stderr += String(chunk); next(); } });
  return { code: await main(args, { out, err }), stdout, stderr };
}

describe('maturity regression gates', () => {
  it('records rather than conceals malformed and oversized relevant files', async () => {
    const root = await project({
      'package.json': '{}',
      'malformed.js': "import { execSync } from 'node:child_process'; @@@",
      'large.js': "import { execSync } from 'node:child_process';\n" + ' '.repeat(2 * 1024 * 1024),
      'nested/package.json': '{"scripts":'
    });
    const result = await lint(root);
    expect(result.coverage.issues).toEqual(expect.arrayContaining([
      { file: 'malformed.js', reason: 'parse-failure' },
      { file: 'large.js', reason: 'too-large' },
      { file: 'nested/package.json', reason: 'invalid-json' }
    ]));
    const output = await run(['--json', '--require-complete-scan', root]);
    expect(output.code).toBe(2);
    expect(JSON.parse(output.stdout).coverage.issues).toHaveLength(3);
  });

  it('does not read a linked source outside the scan root', async (context) => {
    if (process.platform === 'win32') { context.skip(); return; }
    const outside = await project({ 'foreign.js': "import { execSync } from 'node:child_process';\nexecSync('rm -rf foreign');" });
    const root = await project({ 'package.json': '{}' });
    await symlink(path.join(outside, 'foreign.js'), path.join(root, 'linked.js'));
    const result = await lint(root);
    expect(result.diagnostics.map(d => d.rule)).toEqual(['symlink']);
    expect(result.coverage.issues).toContainEqual({ file: 'linked.js', reason: 'unsafe-path' });
  });

  it('flags differently-cased sibling directories even when filenames differ', () => {
    const files = [{ path: 'Docs/a.md', mode: '100644' }, { path: 'docs/b.md', mode: '100644' }];
    expect(checkTree(files, { maxPathLength: 200, attributes: new Map() }).some(d => d.rule === 'directory-case-merge' && d.severity === 'warning')).toBe(true);
  });

  it('discloses ambiguous project shell instead of claiming portable script results', async () => {
    const root = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}', '.npmrc': 'script-shell=/bin/bash\n' });
    const result = await lint(root);
    expect(result.diagnostics).toEqual([]);
    expect(result.coverage.issues).toContainEqual({ file: 'package.json', reason: 'custom-script-shell' });
    expect((await run(['--require-complete-scan', root])).code).toBe(2);
    await writeFile(path.join(root, '.winlintrc.json'), '{"scriptShell":"default"}');
    expect((await lint(root)).diagnostics[0]?.rule).toBe('posix-command');
    await writeFile(path.join(root, '.winlintrc.json'), '{"scriptShell":"custom"}');
    expect((await lint(root)).coverage).toEqual({ issues: [], excluded: 1 });
  });

  it('uses a baseline as a multiset and detects a newly duplicated finding', async () => {
    const root = await project({ 'code.js': "import { execSync } from 'node:child_process';\nexecSync('rm -rf dist');" });
    const generated = await run(['--create-baseline', root]);
    expect(generated.code).toBe(0);
    const file = path.join(root, 'baseline.json');
    await writeFile(file, generated.stdout);
    await writeFile(path.join(root, 'code.js'), "\nimport { execSync } from 'node:child_process';\nexecSync('rm -rf dist');\n");
    const unchanged = await run(['--baseline', file, '--json', root]);
    expect(unchanged.code).toBe(0);
    expect(JSON.parse(unchanged.stdout).baseline.suppressed).toBe(1);
    await writeFile(path.join(root, 'code.js'), "import { execSync } from 'node:child_process';\nexecSync('rm -rf dist');\nexecSync('rm -rf dist');");
    const duplicate = await run(['--baseline', file, '--json', root]);
    expect(duplicate.code).toBe(1);
    expect(JSON.parse(duplicate.stdout).counts.error).toBe(1);
  });
});

describe('trust and baseline edges', () => {
  it('cannot use a baseline to hide incomplete scan coverage', async () => {
    const root = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}' });
    const generated = await run(['--create-baseline', root]);
    expect(generated.code).toBe(0);
    const file = path.join(root, 'baseline.json');
    await writeFile(file, generated.stdout);
    await writeFile(path.join(root, 'bad.js'), "import { execSync } from 'node:child_process'; @@@");
    const result = await run(['--baseline', file, '--require-complete-scan', '--json', root]);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout).baseline.suppressed).toBe(1);
    expect(JSON.parse(result.stdout).coverage.issues).toContainEqual({ file: 'bad.js', reason: 'parse-failure' });
    expect((await run(['--create-baseline', root])).code).toBe(2);
  });

  it('does not let a weaker severity baseline suppress an upgraded finding', async () => {
    const root = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}' });
    const generated = await run(['--rule', 'posix-command=warning', '--create-baseline', root]);
    const file = path.join(root, 'baseline.json');
    await writeFile(file, generated.stdout);
    const result = await run(['--baseline', file, '--json', root]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).baseline.suppressed).toBe(0);
  });

  it('rejects malformed, unsupported, duplicate and invalid-count baselines', async () => {
    const root = await project({ 'package.json': '{}' });
    const file = path.join(root, 'baseline.json');
    for (const value of [
      '{ nope',
      JSON.stringify({ schemaVersion: 2, entries: [] }),
      JSON.stringify({ schemaVersion: 1, entries: [{ fingerprint: 'a'.repeat(64), count: -1 }] }),
      JSON.stringify({ schemaVersion: 1, entries: [{ fingerprint: 'a'.repeat(64), count: 1 }, { fingerprint: 'a'.repeat(64), count: 1 }] }),
    ]) {
      await writeFile(file, value);
      expect((await run(['--baseline', file, root])).code).toBe(2);
    }
    expect((await run(['--baseline', file, '--create-baseline', root])).code).toBe(2);
  });

  it('does not implicitly read a linked project config', async (context) => {
    if (process.platform === 'win32') { context.skip(); return; }
    const outside = await project({ '.winlintrc.json': '{"rules":{"posix-command":"off"}}' });
    const root = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}' });
    await symlink(path.join(outside, '.winlintrc.json'), path.join(root, '.winlintrc.json'));
    expect((await run([root])).code).toBe(2);
  });

  it('does not read intentionally excluded source or execute a target script', async () => {
    const root = await project({
      'package.json': JSON.stringify({ scripts: { postinstall: "node -e \"require('fs').writeFileSync('unexpected-marker','x')\"" } }),
      'notes/broken.js': "import { execSync } from 'node:child_process'; @@@",
      '.winlintrc.json': '{"ignore":["notes/**"]}',
    });
    const result = await run(['--require-complete-scan', '--json', root]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).coverage.excluded).toBe(1);
    const { access } = await import('node:fs/promises');
    await expect(access(path.join(root, 'unexpected-marker'))).rejects.toThrow();
  });
});
