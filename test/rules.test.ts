import { describe, expect, it } from 'vitest';
import { checkWorkflows } from '../src/rules/ci.js';
import { checkPackageJson } from '../src/rules/scripts.js';
import { checkTree, invalidSegment } from '../src/rules/tree.js';
import { parseGitattributes } from '../src/gitattributes.js';
import type { FileEntry } from '../src/types.js';

const entry = (path: string, mode = '100644'): FileEntry => ({ path, mode });
const check = (files: FileEntry[], attributes: string | null = null, maxPathLength = 200): string[] =>
  checkTree(files, {
    maxPathLength,
    attributes: attributes === null ? null : parseGitattributes(attributes),
  }).map((diagnostic) => diagnostic.rule);

describe('checkPackageJson', () => {
  it('lints each script and points at its line', () => {
    const manifest = JSON.stringify({ name: 'demo', scripts: { build: 'tsc', clean: 'rm -rf dist' } }, null, 2);
    const diagnostics = checkPackageJson('package.json', manifest);
    expect(diagnostics.map((diagnostic) => [diagnostic.rule, diagnostic.location.script])).toEqual([['posix-command', 'clean']]);
    expect(diagnostics[0]?.location).toEqual({ file: 'package.json', script: 'clean', line: 5, column: 5 });
  });

  it('ignores files it cannot parse or that have no scripts', () => {
    expect(checkPackageJson('package.json', '{ not json')).toEqual([]);
    expect(checkPackageJson('package.json', JSON.stringify({ name: 'demo' }))).toEqual([]);
    expect(checkPackageJson('package.json', JSON.stringify({ scripts: { broken: 42 } }))).toEqual([]);
  });

  it('ignores scripts named as comments, which never run', () => {
    const manifest = JSON.stringify({ scripts: { '//notes': 'we do not use this hook; see build instead', build: 'rm -rf dist' } });
    expect(checkPackageJson('package.json', manifest).map((diagnostic) => [diagnostic.rule, diagnostic.location.script])).toEqual([
      ['posix-command', 'build'],
    ]);
  });
});

describe('invalidSegment', () => {
  it.each(['a:b.txt', 'what?.md', 'a|b', 'trailing.', 'trailing ', 'CON', 'nul.txt', 'com1.log', 'LPT9.js', 'aux.json', 'conin$'])(
    'rejects %j',
    (segment) => {
      expect(invalidSegment(segment)).not.toBeNull();
    },
  );

  it.each(['.gitignore', 'CONSOLE.txt', 'com10.txt', 'a.b.c', 'normal-file.ts', 'CMakeLists.txt', 'not-a-device.rs'])(
    'accepts %j',
    (segment) => {
      expect(invalidSegment(segment)).toBeNull();
    },
  );
});

describe('checkTree', () => {
  it('accepts an ordinary file list', () => {
    expect(check([entry('package.json'), entry('src/index.ts', '100755'), entry('.github/workflows/ci.yml')])).toEqual([]);
  });

  it('flags two files that differ only by case', () => {
    const diagnostics = checkTree([entry('src/Utils.js'), entry('src/index.ts'), entry('src/utils.js')], {
      maxPathLength: 200,
      attributes: null,
    });
    expect(diagnostics.map((diagnostic) => diagnostic.rule)).toEqual(['case-collision']);
    expect(diagnostics[0]?.message).toBe(
      '`src/Utils.js` differs from `src/utils.js` only by letter case. Windows and macOS checkouts can hold only one of them, so one is lost on checkout.',
    );
    expect(diagnostics[0]?.location.file).toBe('src/Utils.js');
  });

  it('groups a three-way collision into one finding', () => {
    const diagnostics = check([entry('docs/README.md'), entry('docs/readme.md'), entry('docs/ReadMe.MD')]);
    expect(diagnostics).toEqual(['case-collision']);
  });

  it("doesn't confuse files with the same name in different folders", () => {
    expect(check([entry('src/a.js'), entry('lib/A.js')])).toEqual([]);
  });

  it.each(['a:b.txt', 'what?.md', 'src/nul.txt', 'docs/readme.', 'aux.json'])('flags the name %j', (path) => {
    expect(check([entry(path)])).toEqual(['invalid-filename']);
  });

  it('flags long paths only past the limit', () => {
    const short = `src/${'a'.repeat(193)}.ts`;
    const long = `src/${'a'.repeat(194)}.ts`;
    expect(short).toHaveLength(200);
    expect(check([entry(short)])).toEqual([]);
    expect(check([entry(long)])).toEqual(['long-path']);
    expect(check([entry(long)], null, 400)).toEqual([]);
  });

  it('flags symlinks', () => {
    expect(check([entry('docs', '120000'), entry('bin/cli', '100755')])).toEqual(['symlink']);
  });

  it('flags shell scripts unless .gitattributes forces LF', () => {
    expect(check([entry('scripts/build.sh')])).toEqual(['crlf-shell-script']);
    expect(check([entry('scripts/build.sh')], '*.sh text eol=lf')).toEqual([]);
    expect(check([entry('scripts/build.sh')], '* text=auto eol=lf')).toEqual([]);
    expect(check([entry('scripts/build.sh')], '*.sh binary')).toEqual([]);
    expect(check([entry('scripts/build.sh')], 'scripts/** text eol=lf')).toEqual([]);
    expect(check([entry('scripts/build.sh')], '*.sh text=auto')).toEqual(['crlf-shell-script']);
    expect(check([entry('scripts/build.sh')], '*.png binary')).toEqual(['crlf-shell-script']);
    expect(check([entry('scripts/build.sh')], '*.sh text eol=lf\n*.sh text')).toEqual(['crlf-shell-script']);
    expect(check([entry('scripts/build.sh')], '*.sh text\n*.sh eol=lf')).toEqual([]);
  });

  it('only looks at .sh files for line endings', () => {
    expect(check([entry('scripts/build.bash'), entry('bin/cli')])).toEqual([]);
  });
});

describe('checkWorkflows', () => {
  const linuxOnly = 'jobs:\n  test:\n    runs-on: ubuntu-latest\n';
  const matrix = 'strategy:\n  matrix:\n    os: [ubuntu-latest, windows-latest]\n';

  it('stays quiet without workflows', () => {
    expect(checkWorkflows([])).toBeNull();
  });

  it('stays quiet when a workflow names a Windows runner', () => {
    expect(checkWorkflows([{ path: '.github/workflows/ci.yml', text: matrix }])).toBeNull();
    expect(checkWorkflows([{ path: '.github/workflows/a.yml', text: linuxOnly }, { path: '.github/workflows/b.yml', text: 'runs-on: windows-2025' }])).toBeNull();
  });

  it('reports when no workflow runs on Windows', () => {
    const diagnostic = checkWorkflows([{ path: '.github/workflows/ci.yml', text: linuxOnly }]);
    expect(diagnostic?.rule).toBe('ci-windows');
    expect(diagnostic?.severity).toBe('info');
  });
});
