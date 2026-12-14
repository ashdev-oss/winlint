import { describe, expect, it } from 'vitest';
import { isSourceFile, lintSource } from '../src/rules/source.js';

const code = (...lines: string[]): string => lines.join('\n');
const lint = (source: string, file = 'src/example.ts'): string[] => lintSource(file, source).map((diagnostic) => diagnostic.rule);

describe('isSourceFile', () => {
  it('recognises JavaScript and TypeScript, but not declarations', () => {
    expect(['a.js', 'a.mjs', 'a.cjs', 'a.jsx', 'a.ts', 'a.tsx', 'a.mts', 'deep/a.TS'].every(isSourceFile)).toBe(true);
    expect(['a.d.ts', 'a.json', 'a.md', 'a.tsx.bak', 'Makefile'].some(isSourceFile)).toBe(false);
  });
});

describe('lintSource: exec and execSync', () => {
  it('flags POSIX commands in the string', () => {
    expect(lint(code("import { execSync } from 'node:child_process';", "execSync('rm -rf dist');"))).toEqual(['posix-command']);
  });

  it('follows require and default imports', () => {
    expect(lint(code("const { exec } = require('child_process');", "exec('cp -r assets dist');"), 'src/build.js')).toEqual(['posix-command']);
    expect(lint(code("import cp from 'child_process';", "cp.execSync('bash scripts/build.sh');"))).toEqual(['posix-command']);
    expect(lint(code("import { execSync as run } from 'child_process';", "run('cat x');"))).toEqual(['posix-command']);
  });

  it('follows promisify and TypeScript import-equals', () => {
    expect(
      lint(code("import { exec } from 'child_process';", "import { promisify } from 'util';", 'const run = promisify(exec);', "await run('rm -rf build');")),
    ).toEqual(['posix-command']);
    expect(
      lint(code("import util from 'node:util';", "const { execFile } = await import('node:child_process');", 'const run = util.promisify(execFile);', "await run('npm', ['install']);")),
    ).toEqual(['spawn-cmd']);
    expect(lint("import cp = require('child_process');\ncp.execSync('rm -rf x');")).toEqual(['posix-command']);
    expect(lint(code("import { promisify } from 'util';", 'const run = promisify(readFile);', "await run('/tmp/x');"))).toEqual(['posix-path']);
  });

  it('reads template literals and concatenated strings', () => {
    expect(lint(code("import { exec } from 'child_process';", 'exec(`rm -rf ${dir}`);'))).toEqual(['posix-command']);
    expect(lint(code("import { exec } from 'child_process';", "exec('rm' + ' -rf dist');"))).toEqual(['posix-command']);
    expect(lint(code("import { exec } from 'child_process';", "exec('rm -rf dist') as any;"))).toEqual(['posix-command']);
  });

  it('ignores functions that merely share the name', () => {
    expect(lint(code("pool.exec('rm -rf x');", "sql.execSync('select 1');", "import { exec } from 'reinstall';", "exec('rm -rf x');"))).toEqual([]);
  });

  it('reports where the call is', () => {
    const [diagnostic] = lintSource('src/build.js', code("import { execSync } from 'child_process';", "execSync('cp -r a b');"));
    expect(diagnostic?.location).toEqual({ file: 'src/build.js', line: 2, column: 1 });
    expect(diagnostic?.evidence).toBe("execSync('cp -r a b')");
  });
});

describe('lintSource: spawn and execFile', () => {
  it('flags starting a POSIX shell', () => {
    expect(lint(code("import { spawn, execFile } from 'child_process';", "spawn('sh', ['-c', command]);", "execFile('bash', ['x.sh']);"))).toEqual([
      'spawn-shell',
      'spawn-shell',
    ]);
    expect(lint(code("import { spawnSync } from 'child_process';", "spawnSync('cmd', ['/c', 'dir'], { shell: 'bash' });"))).toContain('spawn-shell');
  });

  it('leaves shells alone behind a platform check', () => {
    expect(lint(code("import { spawn } from 'child_process';", "if (process.platform !== 'win32') spawn('sh', ['-c', command]);"))).toEqual([]);
    expect(
      lint(code("import { spawn } from 'child_process';", "const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';")),
    ).toEqual([]);
  });

  it('analyses the command line when a shell is used', () => {
    expect(lint(code("import { spawnSync } from 'child_process';", "spawnSync('rm', ['-rf', 'dist'], { shell: true });"))).toEqual(['posix-command']);
  });

  it('flags commands that Windows has no binary for when no shell is used', () => {
    expect(lint(code("import { spawn } from 'child_process';", "spawn('rm', ['-rf', dir]);"))).toEqual(['posix-command']);
    expect(lint(code("import { spawn } from 'child_process';", "spawn('git', ['status']);"))).toEqual([]);
  });

  it('flags npm shims launched without a shell', () => {
    expect(lint(code("import { execFile } from 'child_process';", "execFile('npm', ['install']);"))).toEqual(['spawn-cmd']);
    expect(lint(code("import { spawn } from 'child_process';", "spawn('node_modules/.bin/tsc', ['--version']);"))).toEqual(['spawn-cmd']);
    expect(lint(code("import { spawn } from 'child_process';", "spawn('scripts/build.cmd');"))).toEqual(['spawn-cmd']);
  });

  it('accepts shims with a shell and real executables without one', () => {
    expect(lint(code("import { spawn } from 'child_process';", "spawn('npm', ['install'], { shell: true });"))).toEqual([]);
    expect(lint(code("import { spawn } from 'child_process';", "spawn(process.execPath, [script]);", "spawn('tools/build.exe');"))).toEqual([]);
  });

  it('accepts the options as the second argument', () => {
    expect(lint(code("import { spawn, execFileSync } from 'child_process';", "spawn('npm', { shell: true });", "execFileSync('npm', { shell: true });"))).toEqual([]);
  });

  it("stays out when a variable could be the options or the arguments", () => {
    expect(lint(code("import { spawn } from 'child_process';", "spawn('npm', options);", "spawn('npm', args);"))).toEqual([]);
    expect(lint(code("import { spawn } from 'child_process';", "spawn('rm', options);"))).toEqual(['posix-command']);
  });

  it('still reports a shim when a third argument rules the options out of the second place', () => {
    expect(lint(code("import { execFileSync } from 'child_process';", "execFileSync('npm', args, { encoding: 'utf8' });"))).toEqual(['spawn-cmd']);
    expect(lint(code("import { spawn } from 'child_process';", "spawn('node_modules/.bin/tsc', args, { cwd });"))).toEqual(['spawn-cmd']);
  });

  it("stays out when the options or the shell value isn't written out in the call", () => {
    expect(lint(code("import { spawn } from 'child_process';", "spawn('npm', ['install'], options);", "spawn('npm', ['install'], { shell: isWindows });", "spawn('pnpm', ['install'], { shell: process.env.ComSpec });"))).toEqual([]);
    expect(lint(code("import { spawn } from 'child_process';", "spawn('npm', ['install'], { shell: false });"))).toEqual(['spawn-cmd']);
  });
});

describe('lintSource: what a second review found', () => {
  it('parses files that use decorators', () => {
    const nest = code("import { execSync } from 'child_process';", '@Injectable()', 'export class BuildService {', "  clean(): void { execSync('rm -rf dist'); }", '}');
    expect(lint(nest, 'src/build.service.ts')).toEqual(['posix-command']);
    expect(lint(nest.replace('@Injectable()', '@Injectable() @Log()'), 'src/build.ts')).toEqual(['posix-command']);
    const lit = code("import { execSync } from 'child_process';", 'class Card extends HTMLElement {', "  connectedCallback() { execSync('rm -rf dist'); }", '}', 'customElements.define("x", Card);');
    expect(lint(lit, 'src/card.js')).toEqual(['posix-command']);
  });

  it('lets a disable-line comment cover its own line only', () => {
    const sameLine = lintSource('src/a.ts', code('const a = process.env.HOME; // winlint-disable-line', 'const b = process.env.HOME;'));
    expect(sameLine.map((diagnostic) => diagnostic.location.line)).toEqual([2]);
    const nextLine = lintSource('src/a.ts', code('const a = process.env.HOME; // winlint-disable-next-line', 'const b = process.env.HOME;'));
    expect(nextLine.map((diagnostic) => diagnostic.location.line)).toEqual([1]);
  });

  it('leaves symlink and PATH code alone behind a platform check', () => {
    expect(lint(code("import fs from 'node:fs';", "if (process.platform !== 'win32') fs.symlinkSync(target, link);", "if (process.platform !== 'win32') dirs = process.env.PATH.split(':');"))).toEqual([]);
  });

  it('reports fs.symlink(target, link, callback), which has no type either', () => {
    expect(lint(code("import fs from 'node:fs';", 'fs.symlink(target, link, (error) => { if (error) throw error; });'))).toEqual(['symlink-type']);
  });

  it("doesn't take a sentence, or a lone ~/ prefix, for a path", () => {
    expect(lint(code("const message = '/etc/logrotate.d does not exist on this system';"))).toEqual([]);
    expect(lint(code("if (p.startsWith('~/')) return join(home, p.slice(2));"))).toEqual([]);
    expect(lint(code("const config = '~/config.json';"))).toEqual(['posix-path']);
  });

  it('leaves a path alone under a key that names another platform', () => {
    expect(
      lint(code('const executables = {', "  win32: () => [path.win32.join(dir, 'pwsh.exe')],", "  darwin: () => ['/usr/local/microsoft/powershell/7/pwsh'],", "  linux: () => ['/opt/microsoft/powershell/7/pwsh'],", '};')),
    ).toEqual([]);
  });

  it('judges HOME by whether the code copes with it being undefined', () => {
    const handled = [
      "import os from 'node:os';",
      'const { HOME = os.homedir() } = process.env;',
      'process.env.HOME && console.log(process.env.HOME.length);',
      "process.env.HOME = 'somewhere';",
      'delete process.env.HOME;',
      "const fallback = opts.home || path.join(process.env.USERPROFILE, '.app');",
    ];
    expect(lint(code(...handled))).toEqual([]);
    // `PM2_HOME || path.join(HOME, '.pm2')` reaches HOME on Windows whenever PM2_HOME is unset.
    expect(lint(code("const home = opts.home || path.join(process.env.HOME, '.pm2');"))).toEqual(['home-env']);
    expect(lint(code('const other = process.env.HOME && other;'))).toEqual([]);
  });

  it('reads a command built from a string and a variable, and a function taken off require', () => {
    expect(lint(code("import { execSync } from 'child_process';", "execSync('cat ' + file);"))).toEqual(['posix-command']);
    expect(lint(code("import { exec } from 'child_process';", "exec('cd ' + repo + ';' + command);"))).toEqual(['semicolon']);
    expect(lint(code("const execSync = require('child_process').execSync;", "execSync('rm -rf dist');"), 'src/build.js')).toEqual(['posix-command']);
    // The command still has to start with something known.
    expect(lint(code("import { execSync } from 'child_process';", 'execSync(command);', 'execSync(prefix + " rm -rf dist");'))).toEqual([]);
  });
});

describe('lintSource: paths and environment', () => {
  it('flags hard-coded POSIX paths', () => {
    expect(lint(code("import { writeFileSync } from 'node:fs';", "writeFileSync('/tmp/out.json', data);"))).toEqual(['posix-path']);
    expect(lint(code('const socket = `/var/run/app.sock`;'))).toEqual(['posix-path']);
  });

  it('leaves routes, module specifiers and platform-specific code alone', () => {
    expect(
      lint(
        code(
          "import config from '/etc/config';",
          "app.get('/home', handler);",
          "app.get('/health', handler);",
          "const dir = process.platform === 'linux' ? '/proc/self' : '.';",
          "const dir2 = process.platform === 'win32' ? '.' : '/proc/self';",
        ),
      ),
    ).toEqual([]);
  });

  it('flags process.env.HOME but not other variables', () => {
    expect(lint(code('const home = process.env.HOME;'))).toEqual(['home-env']);
    expect(lint(code("const home = process.env['HOME'];"))).toEqual(['home-env']);
    expect(lint(code('const home = process.env.USERPROFILE;'))).toEqual([]);
  });

  it("leaves HOME alone when the code copes with it being undefined", () => {
    expect(
      lint(
        code(
          "import os from 'node:os';",
          'const a = process.env.HOME || os.homedir();',
          'const b = process.env.HOME ?? os.homedir();',
          'const c = process.env.HOME ? process.env.HOME : os.homedir();',
          'const d = process.env.USERPROFILE || process.env.HOME;',
          'if (process.env.HOME) console.log(process.env.HOME.length);',
        ),
      ),
    ).toEqual([]);
    expect(lint(code('const x = process.env.HOME?.length ?? 0;'))).toEqual([]);
    expect(lint(code('const x = process.env.HOME?.length;'))).toEqual(['home-env']);
  });

  it('finds HOME taken by destructuring', () => {
    expect(lint(code('const { HOME } = process.env;'))).toEqual(['home-env']);
    expect(lint(code('const { HOME: home, USERPROFILE } = process.env;'))).toEqual(['home-env']);
    expect(lint(code('const { USERPROFILE } = process.env;'))).toEqual([]);
    expect(lint(code('const { HOME } = other;'))).toEqual([]);
  });

  it("flags splitting PATH on ':'", () => {
    expect(lint(code("process.env.PATH.split(':');"))).toEqual(['path-delimiter']);
    expect(lint(code("(process.env.PATH ?? '').join(':');"))).toEqual(['path-delimiter']);
    expect(lint(code("process.env.PATH.split(path.delimiter);"))).toEqual([]);
  });

  it('flags fs.symlink without a type', () => {
    expect(lint(code("import fs from 'node:fs';", 'fs.symlinkSync(target, link);'))).toEqual(['symlink-type']);
    expect(lint(code("import { promises as fsp } from 'fs';", 'fsp.symlink(target, link);'))).toEqual(['symlink-type']);
    expect(lint(code("const fs = await import('node:fs');", 'fs.promises.symlink(target, link);'))).toEqual(['symlink-type']);
  });

  it('accepts fs.symlink with a type and unrelated methods of the same name', () => {
    expect(lint(code("import fs from 'node:fs';", "fs.symlinkSync(target, link, 'junction');", "fs.symlink(target, link, 'file');", 'graph.symlink(a, b);'))).toEqual([]);
  });
});

describe('lintSource: housekeeping', () => {
  it('stays out of tests, where such paths are fixtures', () => {
    expect(lint(code("const fixture = '/usr/local/bin/node';"), 'src/path.test.ts')).toEqual([]);
    expect(lint(code("const fixture = '/usr/local/bin/node';"), 'test/path.ts')).toEqual([]);
    expect(lint(code("const fixture = '/usr/local/bin/node';"), 'src/__fixtures__/paths.js')).toEqual([]);
    expect(lint(code("const fixture = '/usr/local/bin/node';"), 'src/path.ts')).toEqual(['posix-path']);
  });

  it("doesn't take a lone ~ for a path", () => {
    expect(lint(code('const indent = "~";'))).toEqual([]);
  });

  it('recognises platform checks that go through a constant or an enclosing function', () => {
    expect(lint(code('const isWindows = process.platform === "win32";', "if (isWindows) execFileSync('taskkill', ['/F']);", "import { execFileSync } from 'child_process';"))).toEqual([]);
    expect(
      lint(code('function linuxPaths() {', "  if (process.platform === 'linux') log('linux');", "  return ['/usr/local/bin', '/opt/app'];", '}')),
    ).toEqual([]);
  });

  it('leaves the shell decision to code that makes it per platform', () => {
    expect(
      lint(code("import { execFileSync } from 'child_process';", "execFileSync('pnpm', args, { shell: process.platform === 'win32' });")),
    ).toEqual([]);
  });

  it('leaves exec alone behind a platform check', () => {
    expect(
      lint(
        code(
          "import { execSync } from 'child_process';",
          "if (process.platform === 'win32') { execSync('cls'); }",
          "if (process.platform !== 'win32') execSync('rm -rf dist');",
        ),
      ),
    ).toEqual([]);
  });

  it('leaves tests alone that run or skip themselves per platform', () => {
    expect(
      lint(
        code(
          "import { test } from 'vitest';",
          "import { execSync } from 'child_process';",
          "test.runIf(isWindows)(() => { execSync('powershell -File x.ps1'); });",
        ),
      ),
    ).toEqual([]);
  });

  it('honours disable comments', () => {
    expect(
      lint(code('// winlint-disable-next-line home-env', 'const home = process.env.HOME;', 'const other = process.env.HOME; // winlint-disable-line')),
    ).toEqual([]);
    expect(lint(code('// winlint-disable-next-line posix-path', 'const home = process.env.HOME;'))).toEqual(['home-env']);
  });

  it('handles TypeScript syntax', () => {
    expect(lint(code('const id = <T,>(value: T): T => value;', "execSync('rm -rf dist');", "import { execSync } from 'child_process';"))).toEqual([
      'posix-command',
    ]);
    expect(lint("export const view = <T,>(items: T[]) => <ul>{items.length}</ul>;", 'src/view.tsx')).toEqual([]);
  });

  it('ignores files it cannot parse', () => {
    expect(lint('this is ( not valid javascript @@@ %%')).toEqual([]);
  });

  it("parses a file whose only clue is a lone POSIX path", () => {
    expect(lint(code("const socket = '/tmp';"))).toEqual(['posix-path']);
    expect(lint(code("const config = '~/config.json';"))).toEqual(['posix-path']);
    expect(lint(code('const route = "/api/users";'))).toEqual([]);
    expect(lint(code('const home = HOME;'))).toEqual([]);
  });

  it('stays out of tests, fixtures, examples and benchmarks, except for spawn-cmd', () => {
    const source = code("import { execSync, execFile } from 'child_process';", "execSync('rm -rf dist');", "const socket = '/tmp/x';", "execFile('npm', ['install']);");
    const places = [
      'src/a.test.ts',
      'src/a.spec.ts',
      'test-d/a.test-d.ts',
      'src/log-viewer-test.ts',
      'benchmarks/run.js',
      'examples/demo/index.js',
      'integrationTests/flows/x.ts',
      'packages/api-tests/x.ts',
      'scripts/test-utils/setup.ts',
    ];
    for (const file of places) expect(lint(source, file), file).toEqual(['spawn-cmd']);
    expect(lint(source, 'src/regular.ts')).toEqual(['posix-command', 'posix-path', 'spawn-cmd']);
  });

  it('stays out of code written for another platform, except for spawn-cmd', () => {
    expect(lint(code("import { execSync } from 'child_process';", "execSync('/usr/bin/security -i x');"), 'packages/app/src/codeSign/mac/macCodeSign.ts')).toEqual([]);
    expect(lint(code("execSync('open x');"), 'src/LinuxUpdater.ts')).toEqual([]);
    expect(lint(code("execSync('open x');"), 'src/PosixShellUtils.ts')).toEqual([]);
    expect(lint(code("const { HOME } = process.env;"), 'src/wayland/display.ts')).toEqual([]);
    expect(lint(code("import { execFile } from 'child_process';", "execFile('npm', ['install']);"), 'src/mac/install.ts')).toEqual(['spawn-cmd']);
    // A name that merely begins like a platform word belongs to an ordinary file.
    for (const file of ['src/MachineHelper.ts', 'src/macros.ts', 'src/unixify.ts', 'src/windows/registry.ts']) {
      expect(lint(code("const socket = '/tmp/x';"), file), file).toEqual(['posix-path']);
    }
  });

  it("doesn't take a pattern for a path", () => {
    expect(lint(code("const ignore = '/tmp/**/*';"))).toEqual([]);
    expect(lint(code("const ignore = ['/etc/hosts', 'x*'];"))).toEqual(['posix-path']);
  });

  it("doesn't judge find without arguments to go on", () => {
    expect(lint(code("import { spawn } from 'child_process';", "spawn('find', args);"))).toEqual([]);
    expect(lint(code("import { spawn } from 'child_process';", "spawn('find', ['.', '-name', 'x']);"))).toEqual(['differs-on-windows']);
  });

  it('reads a long chain of + without running out of stack', () => {
    const chain = Array.from({ length: 20000 }, () => "'a'").join(' + ');
    expect(lint(code("import { exec } from 'child_process';", `exec('rm -rf dist + ' + ${chain});`))).toEqual(['posix-command']);
  });
});
