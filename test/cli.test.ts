import { describe, expect, it } from 'vitest';
import { parseArgs } from '../src/args.js';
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
  sourceKind: 'git',
  filesChecked: 12,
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
