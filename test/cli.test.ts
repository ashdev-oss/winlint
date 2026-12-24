import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { parseArgs } from '../src/args.js';
import { main } from '../src/main.js';
import { RULES } from '../src/rules.js';
import { formatGithub, formatJson, formatRules, formatText } from '../src/reporter.js';
import type { LintResult } from '../src/types.js';

function parse(argv: string[]) {
  const parsed = parseArgs(argv);
  if ('error' in parsed) throw new Error(parsed.error);
  return parsed.options;
}

function error(argv: string[]): string {
  const parsed = parseArgs(argv);
  return 'error' in parsed ? parsed.error : '';
}

describe('parseArgs', () => {
  it('starts with sensible defaults', () => {
    expect(parse([])).toMatchObject({ path: '.', format: 'text', quiet: false, ignore: [], rules: {} });
  });

  it('takes one path', () => {
    expect(parse(['src'])).toMatchObject({ path: 'src' });
    expect(parse(['--quiet', 'src'])).toMatchObject({ path: 'src', quiet: true });
  });

  it('takes everything after -- as the path', () => {
    expect(parse(['--', '--weird'])).toMatchObject({ path: '--weird' });
    expect(parse(['--json', '--', '-'])).toMatchObject({ path: '-', format: 'json' });
    expect(error(['--', 'a', 'b'])).toMatch(/at most one path/);
    expect(error(['first', '--', 'second'])).toMatch(/at most one path/);
    // A `--` that ends the command line leaves the path alone.
    expect(parse(['--format', 'json', 'sub', '--'])).toMatchObject({ path: 'sub', format: 'json' });
    expect(parse(['--'])).toMatchObject({ path: '.' });
  });

  it('reads values given with = or as the next argument', () => {
    expect(
      parse([
        '--ignore',
        'a/**',
        '--ignore=b/**',
        '--rule',
        'long-path=off',
        '--rule=ci-windows=error',
        '--max-path-length=250',
        '--max-warnings',
        '5',
        '--format=json',
        '-c',
        'other.json',
      ]),
    ).toMatchObject({
      ignore: ['a/**', 'b/**'],
      rules: { 'long-path': 'off', 'ci-windows': 'error' },
      maxPathLength: 250,
      maxWarnings: 5,
      format: 'json',
      configPath: 'other.json',
    });
  });

  it('reads the flags', () => {
    expect(parse(['--json', '--quiet', '--no-color', '--list-rules'])).toMatchObject({
      format: 'json',
      quiet: true,
      color: false,
      listRules: true,
    });
    expect(parse(['--github', '--color'])).toMatchObject({ format: 'github', color: true });
    expect(parse(['-h']).help).toBe(true);
    expect(parse(['-v']).version).toBe(true);
  });

  it.each([
    [['--nope'], /Unknown option "--nope"/],
    [['-x'], /Unknown option "-x"/],
    [['a', 'b'], /at most one path/],
    [['--ignore'], /--ignore needs a value/],
    [['--rule', 'nonsense=off'], /no rule named "nonsense"/],
    [['--rule', 'long-path=maybe'], /must be "error", "warning", "info" or "off"/],
    [['--max-path-length', 'abc'], /positive whole number/],
    [['--max-path-length', '0'], /positive whole number/],
    [['--format', 'yaml'], /Unknown format "yaml"/],
    [['--quiet=yes'], /--quiet doesn't take a value/],
  ])('rejects %j', (argv, pattern) => {
    expect(error(argv as string[])).toMatch(pattern as RegExp);
  });
});

const sample: LintResult = {
  root: '/demo',
  repository: '/demo',
  sourceKind: 'git',
  filesChecked: 12,
  unreadable: 0,
  coverage: { issues: [], excluded: 0 },
  diagnostics: [
    {
      rule: 'posix-command',
      severity: 'error',
      message: "`rm` doesn't exist on Windows, where npm runs this script in cmd.exe.",
      suggestion: 'Use "rimraf <path>".',
      evidence: 'rm -rf dist',
      location: { file: 'package.json', line: 7, column: 5, script: 'clean' },
    },
    {
      rule: 'ci-windows',
      severity: 'info',
      message: 'None of the GitHub Actions workflows runs on a Windows runner.',
      location: { file: '.github/workflows/ci.yml' },
    },
  ],
  counts: { error: 1, warning: 0, info: 1 },
};

describe('formatText', () => {
  it('prints each finding with its location, message and fix', () => {
    const text = formatText(sample);
    expect(text).toContain('package.json:7:5  scripts.clean');
    expect(text).toContain('✖ posix-command');
    expect(text).toContain("    rm -rf dist");
    expect(text).toContain('    → Use "rimraf <path>".');
    expect(text).toContain('.github/workflows/ci.yml');
    expect(text).toContain('ℹ ci-windows');
    expect(text.trimEnd().endsWith('in 2 files (checked 12 files)')).toBe(true);
    expect(text).not.toContain('\x1b[');
  });

  it('leaves colors out unless asked', () => {
    expect(formatText(sample, { color: true })).toContain('\x1b[31m');
  });

  it('keeps quiet about everything but errors', () => {
    expect(formatText(sample, { quiet: true })).not.toContain('ci-windows');
  });

  it('says so when quiet mode hides findings, instead of claiming a clean run', () => {
    const warnings = {
      ...sample,
      diagnostics: [
        { rule: 'symlink' as const, severity: 'warning' as const, message: 'is a symlink', location: { file: 'docs' } },
        { rule: 'ci-windows' as const, severity: 'info' as const, message: 'no Windows runner', location: { file: '.github/workflows/ci.yml' } },
      ],
      counts: { error: 0, warning: 1, info: 1 },
    };
    const text = formatText(warnings, { quiet: true });
    expect(text).toContain('✔ No errors (checked 12 files); 1 warning and 1 info finding hidden');
    expect(text).not.toContain('No problems found');
    expect(formatText({ ...warnings, counts: { error: 0, warning: 3, info: 0 } }, { quiet: true })).toContain('; 3 warnings hidden');
  });

  it('colors the summary by the worst finding, not the first', () => {
    const warningFirst = {
      ...sample,
      diagnostics: [
        { rule: 'symlink' as const, severity: 'warning' as const, message: 'is a symlink', location: { file: 'aaa' } },
        ...sample.diagnostics,
      ],
      counts: { error: 1, warning: 1, info: 1 },
    };
    expect(formatText(warningFirst, { color: true })).toContain('\x1b[31m1 error, 1 warning, 1 info\x1b[0m in 3 files');
  });

  it("doesn't let control characters in a tracked name reach the terminal", () => {
    const trapped = {
      ...sample,
      diagnostics: [
        {
          rule: 'invalid-filename' as const,
          severity: 'error' as const,
          message: 'can\'t be checked out',
          location: { file: 'bad\x1b[31mname\nline.txt' },
        },
      ],
    };
    const text = formatText(trapped);
    expect(text).toContain('bad\\x1b[31mname\\x0aline.txt');
    // The name stays on one line of output, without anything a terminal would act on.
    expect(text).not.toContain('\x1b');
    expect(text).not.toContain('\r');
    expect(text.trimEnd().split('\n')[1]).toBe('bad\\x1b[31mname\\x0aline.txt');
  });

  it('celebrates a clean run', () => {
    const clean = { ...sample, diagnostics: [], counts: { error: 0, warning: 0, info: 0 } };
    expect(formatText(clean)).toContain('✔ No problems found (checked 12 files)');
  });

  it('mentions when it scanned a directory instead of a git index', () => {
    expect(formatText({ ...sample, sourceKind: 'filesystem' })).toContain('Not a git repository');
  });
});

describe('formatGithub', () => {
  it('writes workflow commands', () => {
    const lines = formatGithub(sample).trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      "::error file=package.json,line=7,col=5,title=winlint%3A posix-command::package.json (script \"clean\").`rm` doesn't exist on Windows, where npm runs this script in cmd.exe. Fix: Use \"rimraf <path>\".",
    );
    expect(lines[1]).toMatch(/^::notice file=\.github\/workflows\/ci\.yml,title=winlint%3A ci-windows::/);
  });

  it('prints nothing when there is nothing to report', () => {
    expect(formatGithub({ ...sample, diagnostics: [] })).toBe('');
  });

  it('names files from the repository root when the linted folder lies inside a repository', () => {
    const inside = { ...sample, root: path.join('/repo', 'packages', 'app'), repository: '/repo' };
    expect(formatGithub(inside)).toContain('::error file=packages/app/package.json,line=7,');
    expect(formatGithub(inside)).toContain('::notice file=packages/app/.github/workflows/ci.yml,');
    // The report itself still describes the finding by the name it has in the linted folder.
    expect(formatGithub(inside)).toContain('::package.json (script "clean").');
    // Without a repository to go by, files stay relative to the folder that was linted.
    expect(formatGithub({ ...inside, repository: null })).toContain('::error file=package.json,line=7,');
  });
});

describe('formatJson', () => {
  it('round-trips the result', () => {
    expect(JSON.parse(formatJson(sample))).toEqual(sample);
  });
});

describe('formatRules', () => {
  it('lists every rule under its area', () => {
    const text = formatRules();
    // One line per rule, plus one title for each of the four areas. Areas are separated by blank lines.
    expect(text.trimEnd().split('\n').filter((line) => line !== '')).toHaveLength(RULES.length + 4);
    expect(text).toContain('posix-command');
    expect(text).toContain('ci-windows');
    expect(text).toContain('The repository file list');
  });
});

describe('main', () => {
  const created: string[] = [];

  /** A stream that keeps what was written to it. */
  function capture(): { stream: Writable; text: () => string } {
    let text = '';
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        text += String(chunk);
        callback();
      },
    });
    return { stream, text: () => text };
  }

  /** Creates a project directory, without git, from a map of file names to contents. */
  async function project(files: Record<string, string>): Promise<string> {
    const root = await mkdtemp(path.join(tmpdir(), 'winlint-cli-'));
    created.push(root);
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(root, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    return root;
  }

  async function run(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const out = capture();
    const err = capture();
    const code = await main(argv, { out: out.stream, err: err.stream });
    return { code, stdout: out.text(), stderr: err.text() };
  }

  afterEach(async () => {
    await Promise.all(created.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  });

  it('exits with 0 and reports to stdout when a project is clean', async () => {
    const root = await project({ 'package.json': '{"scripts":{"build":"tsc"}}' });
    const result = await run([root]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('✔ No problems found (checked 1 file)');
    expect(result.stderr).toBe('');
  });

  it('exits with 1 when there are errors', async () => {
    const root = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}' });
    const result = await run([root]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('✖ posix-command');
    expect(result.stdout).toContain('1 error in 1 file (checked 1 file)');
    expect(result.stderr).toBe('');
  });

  // Three full runs, and starting git is slow on some machines.
  it('lets warnings through until they pass the limit', { timeout: 20_000 }, async () => {
    const root = await project({ 'package.json': '{"scripts":{"lint":"eslint . --rule \'no-console: 1\'"}}' });
    expect((await run([root])).code).toBe(0);
    expect((await run(['--max-warnings', '1', root])).code).toBe(0);
    const strict = await run(['--max-warnings', '0', root]);
    expect(strict.code).toBe(1);
    expect(strict.stderr).toBe('winlint: 1 warning exceeds the limit of 0.\n');
    // The limit never turns a warning into an error in the report itself.
    expect(strict.stdout).toContain('⚠ single-quotes');
  });

  it('prints JSON and GitHub annotations on stdout, and nothing else', async () => {
    const root = await project({ 'package.json': '{"scripts":{"clean":"rm -rf dist"}}' });
    const json = await run([root, '--format', 'json']);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stdout).counts).toEqual({ error: 1, warning: 0, info: 0 });
    expect(json.stderr).toBe('');
    const github = await run(['--github', root]);
    expect(github.stdout).toMatch(/^::error file=package\.json,line=1,col=\d+,title=winlint%3A posix-command::/);
  });

  it('exits with 2 and shows the help on stderr for a usage mistake', async () => {
    const result = await run(['--nope']);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/^winlint: Unknown option "--nope"/);
    expect(result.stderr).toContain('Usage');
    expect(result.stdout).toBe('');
  });

  it('exits with 2 for a missing directory and an invalid config, with a plain message', async () => {
    const missing = await run([path.join(tmpdir(), 'winlint-does-not-exist')]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toMatch(/^winlint: Not a directory: /);
    const root = await project({ 'package.json': '{}', '.winlintrc.json': '{ not json' });
    const broken = await run([root]);
    expect(broken.code).toBe(2);
    expect(broken.stderr).toMatch(/^winlint: .*\.winlintrc\.json isn't valid JSON/);
    expect(broken.stderr).not.toMatch(/\n\s+at /);
    const folder = await run(['--config', root, root]);
    expect(folder.code).toBe(2);
    expect(folder.stderr).toMatch(/is a folder, not a config file/);
  });

  it('prints the version and the rules without linting anything', async () => {
    expect((await run(['--version'])).stdout).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\n$/);
    const rules = await run(['--list-rules']);
    expect(rules.code).toBe(0);
    expect(rules.stdout).toContain('posix-command');
    expect((await run(['--help'])).stdout).toContain('Usage');
  });
});
