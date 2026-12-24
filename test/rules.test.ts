import { describe, expect, it } from 'vitest';
import { checkWorkflows } from '../src/rules/ci.js';
import { checkPackageJson } from '../src/rules/scripts.js';
import { checkTree, invalidSegment } from '../src/rules/tree.js';
import { collectGitattributes } from '../src/gitattributes.js';
import type { FileEntry } from '../src/types.js';

const entry = (path: string, mode = '100644'): FileEntry => ({ path, mode });
const noAttributes = new Map();
const check = (files: FileEntry[], attributes: string | null = null, maxPathLength = 200): string[] =>
  checkTree(files, {
    maxPathLength,
    attributes: attributes === null ? noAttributes : collectGitattributes([{ path: '.gitattributes', text: attributes }]),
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

  it("isn't put off by the byte-order mark some Windows editors add", () => {
    // Editors count columns from the first real character, so the mark doesn't move the finding.
    const [diagnostic] = checkPackageJson('package.json', '﻿{"scripts":{"clean":"rm -rf dist"}}');
    expect([diagnostic?.rule, diagnostic?.location.line, diagnostic?.location.column]).toEqual(['posix-command', 1, 13]);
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
      attributes: noAttributes,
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

  it('flags two paths that differ only by the case of a folder', () => {
    const diagnostics = checkTree([entry('Utils/a.js'), entry('utils/a.js'), entry('Src/b.js'), entry('src/c.js')], {
      maxPathLength: 200,
      attributes: noAttributes,
    });
    expect(diagnostics.map((diagnostic) => [diagnostic.rule, diagnostic.location.file])).toEqual([['case-collision', 'Utils/a.js'], ['directory-case-merge', 'Src/b.js']]);
    expect(diagnostics[0]?.message).toBe(
      '`Utils/a.js` differs from `utils/a.js` only by letter case. Windows and macOS checkouts can hold only one of them, so one is lost on checkout.',
    );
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

  it('flags a file that is in the way of a folder differing from it only by case', () => {
    // A checkout can hold `docs` or the folder `Docs`, not both.
    expect(check([entry('docs'), entry('Docs/a.md'), entry('Docs/b.md'), entry('Docs/deep/c.md')])).toEqual(['case-collision']);
    expect(check([entry('src/Utils'), entry('src/utils/a.js')])).toEqual(['case-collision']);
    expect(check([entry('docs'), entry('docs/a.md'), entry('other/Docs/a.md')])).toEqual([]);
    const [diagnostic] = checkTree([entry('docs'), entry('Docs/a.md')], { maxPathLength: 200, attributes: noAttributes });
    expect(diagnostic?.message).toMatch(/^`docs` differs from the folder `Docs` only by letter case\./);
  });

  it('flags a name longer than any file system takes', () => {
    // NTFS, ext4 and APFS all refuse a name from 255 characters on: no setting lets one out.
    expect(check([entry(`${'a'.repeat(256)}.js`)])).toEqual(['invalid-filename']);
    expect(check([entry(`src/${'b'.repeat(300)}/c.js`)]).length).toBe(1);
    expect(check([entry('c'.repeat(255))])).toEqual(['long-path']);
    expect(invalidSegment('d'.repeat(255))).toBeNull();
    expect(invalidSegment('d'.repeat(256))).toMatch(/no file system takes a name longer than 255/);
  });

  it('flags shell scripts unless .gitattributes forces LF', () => {
    expect(check([entry('scripts/build.sh')])).toEqual(['crlf-shell-script']);
    expect(check([entry('scripts/build.sh')], '*.sh text eol=lf')).toEqual([]);
    expect(check([entry('scripts/build.sh')], '* text=auto eol=lf')).toEqual([]);
    expect(check([entry('scripts/build.sh')], '*.sh binary')).toEqual([]);
    expect(check([entry('scripts/build.sh')], 'scripts/** text eol=lf')).toEqual([]);
    expect(check([entry('scripts/build.sh')], '*.sh text=auto')).toEqual(['crlf-shell-script']);
    expect(check([entry('scripts/build.sh')], '*.png binary')).toEqual(['crlf-shell-script']);
    // Each attribute is decided by the last line that sets it, as git does: `text` alone leaves `eol=lf` standing.
    expect(check([entry('scripts/build.sh')], '*.sh text eol=lf\n*.sh text')).toEqual([]);
    expect(check([entry('scripts/build.sh')], '*.sh text eol=lf\n*.sh !eol')).toEqual(['crlf-shell-script']);
    expect(check([entry('scripts/build.sh')], '*.sh text\n*.sh eol=lf')).toEqual([]);
    // A line holding something git cannot read is dropped whole.
    expect(check([entry('scripts/build.sh')], '*.sh text eol=lf # keep unix')).toEqual(['crlf-shell-script']);
    // A leading slash anchors the pattern to the folder of the file.
    expect(check([entry('scripts/build.sh')], '/*.sh text eol=lf')).toEqual(['crlf-shell-script']);
    expect(check([entry('build.sh'), entry('scripts/build.sh')], '"*.sh" text eol=lf')).toEqual([]);
  });

  it('only looks at .sh files for line endings', () => {
    expect(check([entry('scripts/build.bash'), entry('bin/cli')])).toEqual([]);
  });

  it('reads .gitattributes in subfolders, where the nearest wins', () => {
    const attributes = collectGitattributes([
      { path: '.gitattributes', text: '*.sh eol=lf' },
      { path: 'scripts/.gitattributes', text: '*.sh eol=crlf' },
      { path: 'tools/.gitattributes', text: '*.sh -text' },
    ]);
    const files = ['scripts/build.sh', 'scripts/sub/deploy.sh', 'tools/release.sh', 'other.sh'].map((path) => entry(path));
    const flagged = checkTree(files, { maxPathLength: 200, attributes }).map((diagnostic) => diagnostic.location.file);
    expect(flagged).toEqual(['scripts/build.sh', 'scripts/sub/deploy.sh']);
  });

  it('anchors a pattern with a slash to the folder of its .gitattributes', () => {
    const attributes = collectGitattributes([{ path: 'scripts/.gitattributes', text: 'bin/*.sh text eol=lf' }]);
    const files = ['scripts/bin/x.sh', 'scripts/x.sh'].map((path) => entry(path));
    const flagged = checkTree(files, { maxPathLength: 200, attributes }).map((diagnostic) => diagnostic.location.file);
    expect(flagged).toEqual(['scripts/x.sh']);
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
    expect(checkWorkflows([{ path: '.github/workflows/ci.yml', text: 'runs-on: [self-hosted, windows, x64]' }])).toBeNull();
  });

  it("knows every label GitHub lists for Windows, and a self-hosted one that says windows", () => {
    for (const label of ['windows-latest', 'windows-2025', 'windows-2025-vs2026', 'windows-2022', 'windows-11-arm', 'windows-11-vs2026-arm', 'windows', '"Windows"', "'windows-2022'"]) {
      expect(checkWorkflows([{ path: '.github/workflows/ci.yml', text: `jobs:\n  test:\n    runs-on: ${label}\n` }]), label).toBeNull();
    }
    expect(checkWorkflows([{ path: '.github/workflows/ci.yml', text: 'jobs:\n  test:\n    runs-on:\n      - self-hosted\n      - windows\n' }])).toBeNull();
  });

  it('follows a label that a matrix fills in', () => {
    const inline = 'jobs:\n  test:\n    runs-on: ${{ matrix.os }}\nstrategy:\n  matrix:\n    os: [ubuntu-latest, windows-2022]\n';
    const listed = 'jobs:\n  test:\n    runs-on: ${{ matrix.os }}\nstrategy:\n  matrix:\n    os:\n      - ubuntu-latest\n      - macos-latest\n      - windows-11-arm\n';
    expect(checkWorkflows([{ path: '.github/workflows/ci.yml', text: inline }])).toBeNull();
    expect(checkWorkflows([{ path: '.github/workflows/ci.yml', text: listed }])).toBeNull();
    expect(checkWorkflows([{ path: '.github/workflows/ci.yml', text: listed.replace('      - windows-11-arm\n', '') }])?.rule).toBe('ci-windows');
  });

  it("isn't put off by a job or a comment that merely mentions Windows", () => {
    const named = 'jobs:\n  build-windows:\n    name: Build for Windows\n    runs-on: ubuntu-latest\n';
    const namedMatrix = 'jobs:\n  test:\n    name: Windows with shard ${{ matrix.shard }}\n    runs-on: ubuntu-latest\n';
    const commented = 'jobs:\n  test:\n    # runs-on: windows-latest\n    runs-on: ubuntu-latest\n';
    const matrixComment = 'jobs:\n  test:\n    runs-on: ${{ matrix.os }}\nstrategy:\n  matrix:\n    # os: [ubuntu-latest, windows-latest]\n    os: [ubuntu-latest]\n';
    const condition = "jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n        if: runner.os == 'Windows'\n";
    for (const text of [named, namedMatrix, commented, matrixComment, condition]) {
      expect(checkWorkflows([{ path: '.github/workflows/ci.yml', text }])?.rule, text).toBe('ci-windows');
    }
  });

  it('follows a reusable workflow, from either side', () => {
    // A job that calls another workflow has no `runs-on` of its own: it says which runner it wants through the workflow's inputs.
    const caller = 'jobs:\n  test:\n    uses: ./.github/workflows/test.yml\n    with:\n      os: windows-latest\n  lint:\n    runs-on: ubuntu-latest\n';
    const callee = 'on:\n  workflow_call:\n    inputs:\n      os:\n        type: string\njobs:\n  test:\n    runs-on: ${{ inputs.os }}\n';
    expect(checkWorkflows([{ path: '.github/workflows/nightly.yml', text: caller }])).toBeNull();
    expect(checkWorkflows([{ path: '.github/workflows/test.yml', text: callee }])).toBeNull();
    // A step that uses an action brings no runner with it.
    const action = 'jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          os: windows-latest\n';
    expect(checkWorkflows([{ path: '.github/workflows/ci.yml', text: action }])?.rule).toBe('ci-windows');
  });

  it('reports when no workflow runs on Windows', () => {
    const diagnostic = checkWorkflows([{ path: '.github/workflows/ci.yml', text: linuxOnly }]);
    expect(diagnostic?.rule).toBe('ci-windows');
    expect(diagnostic?.severity).toBe('info');
  });
});
