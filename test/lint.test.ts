import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { WinlintError } from '../src/config.js';
import { lint } from '../src/lint.js';
import { formatGithub, formatText } from '../src/reporter.js';
import type { FileSource, LintOptions } from '../src/types.js';

const run = promisify(execFile);
const created: string[] = [];

/** Creates a project directory from a map of file names to contents, and stages it in git unless told not to. */
async function project(files: Record<string, string>, options: { git?: boolean } = {}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'winlint-'));
  created.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  if (options.git !== false) {
    await run('git', ['init', '-q'], { cwd: root });
    await run('git', ['add', '-A'], { cwd: root });
  }
  return root;
}

const rulesIn = async (root: string, options: LintOptions = {}): Promise<string[]> =>
  (await lint(root, options)).diagnostics.map((diagnostic) => diagnostic.rule);

afterEach(async () => {
  await Promise.all(created.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('lint', () => {
  it('reads the file list from git and lints scripts and source', async () => {
    const root = await project({
      'package.json': JSON.stringify({ name: 'demo', scripts: { build: 'tsc', clean: 'rm -rf dist' } }, null, 2),
      'src/build.js': "import { execSync } from 'child_process';\nexecSync('cp -r a b');\n",
      'notes.txt': 'not inspected',
    });
    const result = await lint(root);
    expect(result.sourceKind).toBe('git');
    expect(result.filesChecked).toBe(2);
    expect(result.diagnostics.map((diagnostic) => [diagnostic.rule, diagnostic.location.file])).toEqual([
      ['posix-command', 'package.json'],
      ['posix-command', 'src/build.js'],
    ]);
    expect(result.counts).toEqual({ error: 2, warning: 0, info: 0 });
  });

  it('scans the directory when there is no git repository', async () => {
    const root = await project(
      { 'src/a.js': "const { execSync } = require('child_process');\nexecSync('rm -rf dist');\n" },
      { git: false },
    );
    const result = await lint(root);
    expect(result.sourceKind).toBe('filesystem');
    expect(result.diagnostics.map((diagnostic) => diagnostic.rule)).toEqual(['posix-command']);
  });

  it('scans the directory when a git repository has nothing staged', async () => {
    const root = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}' }, { git: false });
    await run('git', ['init', '-q'], { cwd: root });
    const result = await lint(root);
    expect(result.sourceKind).toBe('filesystem');
    expect(result.diagnostics.map((diagnostic) => diagnostic.rule)).toEqual(['posix-command']);
  });

  it('names the repository around the project, so that a folder inside one can be reported from its root', async () => {
    const root = await project({ 'packages/app/package.json': '{"scripts":{"clean":"rm -rf dist"}}' });
    expect((await lint(root)).repository).toBe(path.resolve(root));
    const folder = path.join(root, 'packages', 'app');
    const part = await lint(folder);
    expect(part.repository).toBe(path.resolve(root));
    expect(formatGithub(part)).toMatch(/^::error file=packages\/app\/package\.json,line=1,/);
    // A folder that lies in no repository has nothing to go by.
    const loose = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}' }, { git: false });
    expect((await lint(loose)).repository).toBeNull();
  });

  it('rejects a path that is not a directory', async () => {
    await expect(lint(path.join(tmpdir(), 'winlint-does-not-exist'))).rejects.toBeInstanceOf(WinlintError);
  });

  it('reads ignore patterns and rule levels from .winlintrc.json', async () => {
    const root = await project({
      'package.json': '{"scripts":{"clean":"rm -rf dist","docs":"sh docs.sh"}}',
      '.winlintrc.json': JSON.stringify({ ignore: ['docs/**'], rules: { 'posix-command': 'warning' } }),
      'docs/x.js': "const { execSync } = require('child_process');\nexecSync('rm -rf dist');\n",
    });
    const result = await lint(root);
    expect(result.diagnostics.map((diagnostic) => [diagnostic.rule, diagnostic.severity])).toEqual([
      ['posix-command', 'warning'],
      ['posix-command', 'warning'],
    ]);
  });

  it('reads the config from the "winlint" key of package.json', async () => {
    const root = await project({
      'package.json': JSON.stringify({ name: 'demo', scripts: { clean: 'rm -rf dist' }, winlint: { rules: { 'posix-command': 'off' } } }),
    });
    expect(await rulesIn(root)).toEqual([]);
  });

  it('takes options over the config file', async () => {
    const root = await project({
      'package.json': '{"scripts":{"clean":"rm -rf dist"}}',
      '.winlintrc.json': JSON.stringify({ rules: { 'posix-command': 'off' } }),
    });
    expect(await rulesIn(root, { rules: { 'posix-command': 'error' } })).toEqual(['posix-command']);
  });

  it('silences individual scripts from the config', async () => {
    const root = await project({
      'package.json': '{"scripts":{"clean":"rm -rf dist","deploy":"bash deploy.sh && cd ~"}}',
      '.winlintrc.json': JSON.stringify({ scripts: { clean: 'off', deploy: ['tilde-path'] } }),
    });
    expect(await rulesIn(root)).toEqual(['posix-command']);
  });

  it('rejects an invalid config with a helpful message', async () => {
    const root = await project({ 'package.json': '{}', '.winlintrc.json': '{"rules":{"nope":"off"}}' });
    await expect(lint(root)).rejects.toThrow(/no rule named "nope"/);
  });

  it('rejects a missing config file that was named explicitly', async () => {
    const root = await project({ 'package.json': '{}' });
    await expect(lint(root, { configPath: 'missing.json' })).rejects.toThrow(/Config file not found/);
  });

  it('takes a custom file source, which works for names the current platform cannot create', async () => {
    const source: FileSource = {
      kind: 'custom',
      files: [{ path: 'src/A.js', mode: '100644' }, { path: 'src/a.js', mode: '100644' }, { path: 'aux.txt', mode: '100644' }],
      readFile: async () => null,
    };
    const result = await lint('.', { source });
    expect(result.sourceKind).toBe('custom');
    expect(result.diagnostics.map((diagnostic) => diagnostic.rule)).toEqual(['invalid-filename', 'case-collision']);
  });

  it('checks the names of submodules with the tree rules, and reads nothing of them', async () => {
    const source: FileSource = {
      kind: 'custom',
      files: [
        { path: 'vendor/aux', mode: '160000' },
        { path: 'sub', mode: '160000' },
        { path: 'SUB', mode: '160000' },
        { path: 'src/a.js', mode: '100644' },
      ],
      // A submodule's path is a folder on disk; reading it as a file fails, which must not count against the run.
      readFile: async (file) => (file === 'src/a.js' ? '' : null),
    };
    const result = await lint('.', { source });
    expect(result.diagnostics.map((diagnostic) => [diagnostic.rule, diagnostic.location.file])).toEqual([
      ['case-collision', 'SUB'],
      ['invalid-filename', 'vendor/aux'],
    ]);
    expect(result.filesChecked).toBe(1);
    expect(result.unreadable).toBe(0);
  });

  it('lists a file that is in the middle of a merge conflict once', async () => {
    const root = await project({ 'shared.txt': 'one\ntwo\nthree\n' });
    const git = (args: string[]) =>
      run('git', ['-c', 'user.name=winlint', '-c', 'user.email=winlint@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root });
    await git(['commit', '-q', '-m', 'base']);
    await git(['checkout', '-q', '-b', 'side']);
    await writeFile(path.join(root, 'shared.txt'), 'one\nfrom side\nthree\n');
    await git(['commit', '-q', '-a', '-m', 'side']);
    await git(['checkout', '-q', '-']);
    await writeFile(path.join(root, 'shared.txt'), 'one\nfrom main\nthree\n');
    await git(['commit', '-q', '-a', '-m', 'main']);
    // The merge stops with a conflict, and git then lists the file three times in its index: once per side.
    await git(['merge', 'side']).catch(() => null);
    const index = await git(['ls-files', '--stage']);
    expect(index.stdout.trim().split('\n').filter((line) => line.endsWith('\tshared.txt'))).toHaveLength(3);
    const result = await lint(root);
    expect(result.sourceKind).toBe('git');
    expect(await rulesIn(root)).toEqual([]);
  });

  it('checks .sh line endings against .gitattributes', async () => {
    const bare = await project({ 'scripts/build.sh': '#!/bin/sh\nnpm run build\n' });
    expect(await rulesIn(bare)).toEqual(['crlf-shell-script']);
    const guarded = await project({ 'scripts/build.sh': '#!/bin/sh\n', '.gitattributes': '*.sh text eol=lf\n' });
    expect(await rulesIn(guarded)).toEqual([]);
  });

  it('reads .gitattributes in subfolders, where the nearest wins', async () => {
    const root = await project({
      '.gitattributes': '*.sh eol=lf\n',
      'scripts/.gitattributes': '*.sh eol=crlf\n',
      'scripts/build.sh': '#!/bin/sh\n',
      'tools/deploy.sh': '#!/bin/sh\n',
    });
    const result = await lint(root);
    expect(result.diagnostics.map((diagnostic) => [diagnostic.rule, diagnostic.location.file])).toEqual([['crlf-shell-script', 'scripts/build.sh']]);
  });

  it('reads the root .gitattributes from the working tree, staged or not', async () => {
    const root = await project({ 'scripts/build.sh': '#!/bin/sh\n' });
    expect(await rulesIn(root)).toEqual(['crlf-shell-script']);
    await writeFile(path.join(root, '.gitattributes'), '*.sh text eol=lf\n');
    expect(await rulesIn(root)).toEqual([]);
  });

  it('reads a .gitattributes in a subfolder from the working tree too, staged or not', async () => {
    const root = await project({ 'scripts/build.sh': '#!/bin/sh\n', 'tools/deploy.sh': '#!/bin/sh\n', '.gitattributes': '*.sh eol=crlf\n' });
    expect((await lint(root)).diagnostics.map((diagnostic) => diagnostic.location.file)).toEqual(['scripts/build.sh', 'tools/deploy.sh']);
    await writeFile(path.join(root, 'scripts/.gitattributes'), '*.sh text eol=lf\n');
    expect((await lint(root)).diagnostics.map((diagnostic) => diagnostic.location.file)).toEqual(['tools/deploy.sh']);
  });

  it('lints a folder reached through a junction or symbolic link', async () => {
    const root = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}' }, { git: false });
    const link = `${root}-link`;
    created.push(link);
    await symlink(root, link, 'junction');
    expect((await lint(link)).diagnostics.map((diagnostic) => diagnostic.rule)).toEqual(['posix-command']);
  });

  it('rejects options that the command line would have rejected', async () => {
    const root = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}' });
    await expect(lint(root, { rules: { nope: 'off' } } as never)).rejects.toThrow(/no rule named "nope"/);
    await expect(lint(root, { rules: { 'posix-command': 'bogus' } } as never)).rejects.toThrow(/must be "error", "warning", "info" or "off"/);
    await expect(lint(root, { ignore: 'src/**' } as never)).rejects.toThrow(/options\.ignore must be an array/);
    await expect(lint(root, { maxPathLength: 0 })).rejects.toThrow(/positive whole number/);
  });

  it("isn't put off by a byte-order mark in the config or the manifest", async () => {
    const root = await project({
      'package.json': '﻿{"name":"demo","scripts":{"clean":"rm -rf dist"}}',
      '.winlintrc.json': '﻿{"rules":{"posix-command":"off"}}',
    });
    expect(await rulesIn(root)).toEqual([]);
  });

  it('skips a folder it is not allowed to list, instead of failing the whole run', async (context) => {
    const root = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}', 'locked/secret.txt': 'x' }, { git: false });
    const locked = path.join(root, 'locked');
    const windows = process.platform === 'win32';
    // Root can read anything, so there is nothing to test there.
    if (!windows && process.getuid?.() === 0) {
      context.skip();
      return;
    }
    if (windows) await run('icacls', [locked, '/deny', `${process.env.USERNAME}:(OI)(CI)(RX)`]);
    else await chmod(locked, 0o000);
    try {
      const result = await lint(root);
      expect(result.diagnostics.map((diagnostic) => diagnostic.rule)).toEqual(['posix-command']);
    } finally {
      if (windows) await run('icacls', [locked, '/remove:d', String(process.env.USERNAME)]).catch(() => undefined);
      else await chmod(locked, 0o755);
    }
  });

  it('says when a listed file could not be read', async () => {
    const root = await project({ 'package.json': '{}', 'src/gone.js': "execSync('rm -rf dist');\n" });
    await rm(path.join(root, 'src/gone.js'));
    const result = await lint(root);
    expect(result.unreadable).toBe(1);
    expect(result.filesChecked).toBe(1);
    expect(formatText(result)).toContain("1 file in the file list couldn't be read, so its contents weren't checked.");
  });

  it('leaves fixture packages alone', async () => {
    const root = await project({
      'package.json': '{"name":"demo","scripts":{"clean":"rm -rf dist"}}',
      'test/fixtures/app/package.json': '{"scripts":{"build":"rm -rf dist","lint":"mkdir -p x"}}',
    });
    const result = await lint(root);
    expect(result.diagnostics.map((diagnostic) => [diagnostic.rule, diagnostic.location.file])).toEqual([['posix-command', 'package.json']]);
    expect(result.filesChecked).toBe(1);
  });

  it('suggests a Windows CI runner, as an info finding', async () => {
    const root = await project({ '.github/workflows/ci.yml': 'jobs:\n  test:\n    runs-on: ubuntu-latest\n' });
    const result = await lint(root);
    expect(result.diagnostics.map((diagnostic) => [diagnostic.rule, diagnostic.severity])).toEqual([['ci-windows', 'info']]);
    expect(result.counts).toEqual({ error: 0, warning: 0, info: 1 });
  });

  it('finds the same problems in a workspace package', async () => {
    const root = await project({ 'packages/core/package.json': '{"scripts":{"test":"NODE_ENV=test jest"}}' });
    const result = await lint(root);
    expect(result.diagnostics.map((diagnostic) => [diagnostic.location.file, diagnostic.rule])).toEqual([
      ['packages/core/package.json', 'inline-env'],
    ]);
  });

  it('applies maxPathLength', async () => {
    const root = await project({ [`src/${'a'.repeat(80)}.ts`]: '' });
    expect(await rulesIn(root)).toEqual([]);
    expect(await rulesIn(root, { maxPathLength: 50 })).toEqual(['long-path']);
  });
});
