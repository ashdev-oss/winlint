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

describe('lintSource: which branch of a platform check the code is in', () => {
  const isWindows = "const isWindows = process.platform === 'win32';";

  it('reports in the branch that only runs on Windows, and leaves the other alone', () => {
    expect(lint(code("import { execSync } from 'child_process';", 'if (process.platform === "win32") { execSync("ls -la"); }'))).toEqual(['posix-command']);
    expect(lint(code("import { execSync } from 'child_process';", 'if (process.platform !== "win32") { execSync("ls -la"); }'))).toEqual([]);
    expect(
      lint(code("import { execSync } from 'child_process';", 'if (process.platform === "win32") {', '  execSync("cls");', '} else {', "  execSync('rm -rf dist');", '}')),
    ).toEqual([]);
    expect(
      lint(code("import { execSync } from 'child_process';", 'if (process.platform === "win32") {', '  execSync("cls");', '} else {', '  execSync("ls -la");', '}')),
    ).toEqual([]);
    // A Windows-only command is right in the branch that runs there, and wrong in the other one.
    expect(
      lint(code("import { execSync } from 'child_process';", 'if (process.platform === "darwin") {', "  execSync('rm -rf dist');", '} else {', '  execSync("cls");', '}')),
    ).toEqual([]);
    expect(lint(code("import { execSync } from 'child_process';", 'if (process.platform === "darwin") {', '  execSync("cls");', '}'))).toEqual(['windows-command']);
    expect(lint(code("import { execSync, spawnSync } from 'child_process';", 'if (process.platform !== "win32") {', "  spawnSync('taskkill', ['/IM', 'node.exe']);", '}'))).toEqual(['windows-command']);
  });

  it('reads flags, other platforms and negations', () => {
    // Every case that expects nothing has a twin that differs only in the direction of the check.
    const run = "import { execSync } from 'child_process';";
    expect(lint(code(run, isWindows, 'isWindows && execSync("ls -la");'))).toEqual(['posix-command']);
    expect(lint(code(run, isWindows, '!isWindows && execSync("rm -rf dist");'))).toEqual([]);
    expect(lint(code(run, isWindows, 'isWindows && execSync("rm -rf dist");'))).toEqual(['posix-command']);
    expect(lint(code(run, isWindows, 'isWindows || execSync("rm -rf dist");'))).toEqual([]);
    const isMac = "const isMac = process.platform === 'darwin';";
    expect(lint(code(run, isMac, 'isMac && execSync("rm -rf dist");'))).toEqual([]);
    expect(lint(code(run, isMac, '!isMac && execSync("rm -rf dist");'))).toEqual(['posix-command']);
    const byType = "const isWindows = os.type() === 'Windows_NT';";
    expect(lint(code(run, byType, 'if (isWindows) { execSync("ls -la"); }'))).toEqual(['posix-command']);
    expect(lint(code(run, byType, 'if (!isWindows) { execSync("ls -la"); }'))).toEqual([]);
    expect(lint(code(run, "if ('win32' === process.platform) execSync('ls -la');"))).toEqual(['posix-command']);
    expect(lint(code(run, "if ('win32' !== process.platform) execSync('ls -la');"))).toEqual([]);
    expect(lint(code(run, "if (/^win/.test(process.platform)) execSync('ls -la');"))).toEqual(['posix-command']);
    expect(lint(code(run, "if (!(/^win/.test(process.platform))) execSync('ls -la');"))).toEqual([]);
    // Unanchored, it also matches "darwin". A check whose direction can't be read is left alone, whatever is in the branch.
    expect(lint(code(run, "if (/win/.test(process.platform)) execSync('ls -la');"))).toEqual([]);
    expect(lint(code(run, "if (/win/.test(process.platform)) execSync('cls');"))).toEqual([]);
    expect(lint(code(run, "if (process.platform.startsWith('win')) execSync('ls -la');"))).toEqual(['posix-command']);
    expect(lint(code(run, "if (process.platform.includes('darwin')) execSync('ls -la');"))).toEqual([]);
    // A name that doesn't say it's about the platform is no check at all.
    expect(lint(code(run, "if (isWindow) execSync('ls -la');"))).toEqual(['posix-command']);
  });

  it('leaves the rest of a block alone after an early exit for one platform', () => {
    const run = "import { execSync } from 'child_process';";
    expect(lint(code(run, isWindows, 'if (isWindows) process.exit(0);', "execSync('chmod +x bin/run');"))).toEqual([]);
    expect(lint(code(run, isWindows, 'if (!isWindows) return;', "execSync('chmod +x bin/run');"), 'src/setup.cjs')).toEqual(['posix-command']);
    expect(
      lint(code(run, isWindows, 'function install() {', '  if (isWindows) return;', "  execSync('chmod +x bin/run');", '}')),
    ).toEqual([]);
    expect(
      lint(code(run, isWindows, 'function install() {', '  if (!isWindows) return;', "  execSync('chmod +x bin/run');", '}')),
    ).toEqual(['posix-command']);
  });

  it('follows test filters and switch cases by direction', () => {
    const imports = ["import { test } from 'vitest';", "import { execSync } from 'child_process';", isWindows];
    expect(lint(code(...imports, "test.skipIf(isWindows)(() => { execSync('rm -rf dist'); });"))).toEqual([]);
    expect(lint(code(...imports, "test.runIf(isWindows)(() => { execSync('rm -rf dist'); });"))).toEqual(['posix-command']);
    expect(lint(code(...imports, "test.runIf(isWindows)(() => { execSync('taskkill /F'); });"))).toEqual([]);
    expect(lint(code(...imports, "test.runIf(!isWindows)(() => { execSync('taskkill /F'); });"))).toEqual(['windows-command']);
    expect(lint(code(...imports, "switch (process.platform) {", "  case 'win32':", "    execSync('ls -la');", '    break;', '  default:', "    execSync('rm -rf dist');", '}'))).toEqual(['posix-command']);
    expect(lint(code(...imports, "switch (process.platform) {", "  case 'linux':", "    execSync('rm -rf dist');", '    break;', '}'))).toEqual([]);
    expect(lint(code(...imports, "switch (process.platform) {", "  case 'linux':", "    execSync('taskkill /F');", '    break;', '}'))).toEqual(['windows-command']);
  });

  it("doesn't count a comment or a path helper as a platform check", () => {
    expect(
      lint(code("import { execSync } from 'child_process';", '// Runs on Windows and macOS', 'function build() {', '  path.posix.join(a, b);', "  execSync('rm -rf dist');", '}')),
    ).toEqual(['posix-command']);
  });

  it('reads conditions joined with && and ||', () => {
    const run = "import { execSync } from 'child_process';";
    const isMac = "const isMac = process.platform === 'darwin';";
    // `isWindows && verbose` only ever runs on Windows. Its else branch also runs elsewhere, when verbose is false.
    expect(lint(code(run, isWindows, 'if (isWindows && verbose) {', "  execSync('rm -rf dist');", '}'))).toEqual(['posix-command']);
    expect(lint(code(run, isWindows, 'if (isWindows && verbose) {', '  execSync("cls");', '}'))).toEqual([]);
    expect(lint(code(run, isWindows, 'if (isWindows && verbose) {', '  execSync("cls");', '} else {', '  execSync("ls -la");', '}'))).toEqual(['posix-command']);
    // `isWindows || isMac` runs on Windows too, so a Windows-only command in it fails on macOS.
    expect(lint(code(run, isWindows, isMac, 'if (isWindows || isMac) {', '  execSync("ls -la");', '}'))).toEqual(['posix-command']);
    expect(lint(code(run, isWindows, isMac, 'if (isWindows || isMac) {', '  execSync("taskkill /F");', '}'))).toEqual(['windows-command']);
    // `!isWindows && !isMac` holds on neither, so nothing in the branch ever runs.
    expect(lint(code(run, isWindows, isMac, 'if (!isWindows && !isMac) {', '  execSync("ls -la");', '  execSync("taskkill /F");', '}'))).toEqual([]);
    expect(lint(code(run, "if (['win32', 'darwin'].includes(process.platform)) {", '  execSync("ls -la");', '}'))).toEqual(['posix-command']);
    expect(lint(code(run, "if (['linux', 'darwin'].includes(process.platform)) {", '  execSync("ls -la");', '}'))).toEqual([]);
    expect(lint(code(run, "if (['linux', 'darwin'].includes(process.platform)) {", '  execSync("taskkill /F");', '}'))).toEqual(['windows-command']);
    // The platform named by an object key.
    expect(lint(code(run, 'const runners = {', "  linux: () => execSync('chmod +x run'),", "  win32: () => execSync('icacls run /grant Users:F'),", '};'))).toEqual([]);
    expect(lint(code(run, 'const runners = {', "  darwin: () => execSync('taskkill /F'),", '};'))).toEqual(['windows-command']);
  });

  it('follows each kind of early exit', () => {
    const run = "import { execSync } from 'child_process';";
    const chmod = "  execSync('chmod +x bin/run');";
    // A branch that leaves on Windows leaves the rest to run off it, and the other way round.
    expect(lint(code(run, isWindows, 'function build() {', '  if (isWindows) {', '    return;', '  }', chmod, '}'))).toEqual([]);
    expect(lint(code(run, isWindows, 'function build() {', '  if (!isWindows) {', '    return;', '  }', chmod, '}'))).toEqual(['posix-command']);
    expect(lint(code(run, isWindows, 'function build() {', '  if (isWindows) {', '    setup();', '  } else {', '    return;', '  }', "  execSync('cls');", '}'))).toEqual([]);
    expect(lint(code(run, isWindows, 'function build() {', '  if (isWindows) {', '    setup();', '  } else {', '    return;', '  }', "  execSync('rm -rf dist');", '}'))).toEqual(['posix-command']);
    expect(lint(code(run, isWindows, 'function build() {', '  if (isWindows) throw new Error("Windows only");', chmod, '}'))).toEqual([]);
    expect(lint(code(run, isWindows, 'function build() {', '  isWindows || process.exit(0);', chmod, '}'))).toEqual(['posix-command']);
    expect(lint(code(run, isWindows, 'function build() {', '  isWindows && process.exit(0);', chmod, '}'))).toEqual([]);
    expect(lint(code(run, "const isMac = process.platform === 'darwin';", 'if (isMac) return;', 'else if (process.platform === "win32") return;', "execSync('ls -la');"))).toEqual(['posix-command']);
    // An exit that has nothing to do with the platform says nothing.
    expect(lint(code(run, isWindows, 'function build(force) {', '  if (!force) return;', "  execSync('rm -rf dist');", '}'))).toEqual(['posix-command']);
    // A switch that leaves from some cases, or a condition that can't be read, leaves the rest unknown.
    expect(lint(code(run, 'function pick() {', '  switch (process.platform) {', "    case 'linux':", '      return 1;', "    case 'darwin':", '      return 2;', '  }', chmod, '}'))).toEqual([]);
    expect(lint(code(run, "if (/win/.test(process.platform)) process.exit(0);", "execSync('chmod +x bin/run');"))).toEqual([]);
    // None of these exits has anything to do with the platform.
    expect(lint(code(run, isWindows, "process.env.CI || process.exit(0);", "execSync('rm -rf dist');"))).toEqual(['posix-command']);
    expect(lint(code(run, isWindows, 'switch (kind) {', "  case 'a':", '    return;', '}', "execSync('rm -rf dist');"))).toEqual(['posix-command']);
    expect(lint(code(run, isWindows, 'switch (true) {', '  case isWindows:', '    return;', '}', "execSync('chmod +x bin/run');"))).toEqual([]);
    // The platform has to be named by the condition, not by a message or a comment elsewhere in the statement.
    expect(
      lint(code(run, 'if (args.help) {', '  console.log(`Usage: tool. --cpus works on Linux only`);', '  process.exit(0);', '}', 'function read(pid) {', "  return fs.readFileSync(`/proc/${pid}/status`, 'utf8');", '}')),
    ).toEqual(['posix-path']);
  });

  it("doesn't let an exit in one function decide for the ones declared after it", () => {
    const run = "import { execSync } from 'child_process';";
    const stop = (name: string): string[] =>
      lint(
        code(
          run,
          'async function stop(child) {',
          '  if (process.platform === "win32") {',
          `    await ${name}(child);`,
          '    return;',
          '  }',
          "  execSync('pkill -f node');",
          '}',
          `async function ${name}(child) {`,
          "  execSync('taskkill /T /F /PID ' + child.pid);",
          '}',
        ),
      );
    // Both functions are right as they are. The first decides by platform, and the second is only called on Windows.
    expect(stop('stopWindowsTree')).toEqual(['windows-command']);
    // Code at the top level does come after a top-level exit.
    expect(lint(code(run, 'if (process.platform === "win32") process.exit(0);', "execSync('chmod +x bin/run');"))).toEqual([]);
  });

  it('leaves alone a function that says in a comment which platform it is for', () => {
    expect(
      lint(code("import fs from 'node:fs';", 'function logHostInfo() {', '  try {', "    fs.readFileSync('/proc/cpuinfo', 'utf8');", '  } catch {', '    // Non-Linux host; ignore.', '  }', '}')),
    ).toEqual([]);
    // The comment has to be inside the function.
    expect(lint(code('// Non-Linux host; ignore.', "const info = fs.readFileSync('/proc/cpuinfo', 'utf8');"))).toEqual(['posix-path']);
  });

  it("doesn't take a test filter on something else for a platform check", () => {
    const imports = ["import { test } from 'vitest';", "import { execSync } from 'child_process';"];
    expect(lint(code(...imports, "test.runIf(!process.env.CI)(() => { execSync('rm -rf dist'); });"))).toEqual(['posix-command']);
    expect(lint(code(...imports, "const isMac = process.platform === 'darwin';", "test.skipIf(isMac)(() => { execSync('rm -rf dist'); });"))).toEqual(['posix-command']);
  });
});

describe('lintSource: what a fourth pass added', () => {
  it('checks the script block of a .vue file, at the positions of the file', () => {
    const vue = ['<template>', '  <p>{{ home }}</p>', '</template>', '', '<script lang="ts">', "import { execSync } from 'child_process';", '', 'const home = process.env.HOME;', "execSync('rm -rf dist');", '</script>'].join('\n');
    const diagnostics = lintSource('src/App.vue', vue);
    expect(diagnostics.map((diagnostic) => [diagnostic.rule, diagnostic.location.line, diagnostic.location.column])).toEqual([
      ['home-env', 8, 14],
      ['posix-command', 9, 1],
    ]);
    expect(diagnostics[1]?.evidence).toBe("execSync('rm -rf dist')");
  });

  it('checks a .svelte script and the front matter of an .astro file', () => {
    const svelte = ['<h1>Hi</h1>', '<script>', "import { execSync } from 'child_process';", "execSync('cp -r a b');", '</script>'].join('\n');
    expect(lint(svelte, 'src/App.svelte')).toEqual(['posix-command']);
    const astro = ['---', "import { execSync } from 'node:child_process';", 'const token: string = process.env.HOME;', '---', '<h1>{token}</h1>'].join('\n');
    expect(lint(astro, 'src/pages/index.astro')).toEqual(['home-env']);
    // The template is not code.
    expect(lint('<template>\n  <p>${process.env.HOME}</p>\n</template>\n', 'src/Plain.vue')).toEqual([]);
  });

  it('finds every source rule in the script block of a component', () => {
    const vue = (script: string): string => `<template>\n  <p>{{ out }}</p>\n</template>\n<script lang="ts">\n${script}\n</script>\n`;
    const rules = (script: string, file = 'src/App.vue'): string[] => lintSource(file, vue(script)).map((diagnostic) => diagnostic.rule);
    expect(rules("import { spawn } from 'child_process';\nspawn('sh', ['-c', command]);")).toEqual(['spawn-shell']);
    expect(rules("import { execFile } from 'child_process';\nexecFile('npm', ['install']);")).toEqual(['spawn-cmd']);
    expect(rules("import { writeFileSync } from 'node:fs';\nwriteFileSync('/tmp/out.json', data);")).toEqual(['posix-path']);
    expect(rules('const home = process.env.HOME;')).toEqual(['home-env']);
    expect(rules("process.env.PATH.split(':');")).toEqual(['path-delimiter']);
    expect(rules("import fs from 'node:fs';\nfs.symlinkSync(target, link);")).toEqual(['symlink-type']);
  });

  it('finds HOME and PATH in less common shapes', () => {
    expect(lint(code('const home = globalThis.process.env.HOME;'))).toEqual(['home-env']);
    expect(lint(code('const home = window.process.env.HOME;'))).toEqual(['home-env']);
    expect(lint(code('const other = globalThis.process.env.PATH.split(":");'))).toEqual(['path-delimiter']);
    expect(lint(code('function f({ HOME } = process.env) { return HOME; }'))).toEqual(['home-env']);
    expect(lint(code("import os from 'node:os';", 'function f({ HOME = os.homedir() } = process.env) { return HOME; }'))).toEqual([]);
    expect(lint(code('process.env.PATH.split(/:/);'))).toEqual(['path-delimiter']);
    expect(lint(code('process.env.PATH.split(/\\r?\\n/);'))).toEqual([]);
  });

  it('reports a template literal at its backtick', () => {
    const [diagnostic] = lintSource('src/build.js', "import { execSync } from 'child_process';\nconst dir = `/tmp/out`;\n");
    expect([diagnostic?.rule, diagnostic?.location]).toEqual(['posix-path', { file: 'src/build.js', line: 2, column: 13 }]);
  });

  it('flags tools that npm installs, started without a shell', () => {
    expect(lint(code("import { spawn } from 'child_process';", "spawn('tsc', ['--version']);", "spawn('eslint', ['.']);"))).toEqual(['spawn-cmd', 'spawn-cmd']);
    expect(lint(code("import { spawn } from 'child_process';", "spawn('git', ['status']);", "spawn('node', ['x.js']);", "spawn('C:/tools/eslint.exe');"))).toEqual([]);
  });

  it("doesn't suggest a form that Node 24 warns about when there are arguments", () => {
    const [withArguments] = lintSource('src/a.ts', "import { execFile } from 'child_process';\nexecFile('npm', ['install']);\n");
    expect(withArguments?.suggestion).toMatch(/one string/);
    const [without] = lintSource('src/a.ts', "import { execFile } from 'child_process';\nexecFile('npm');\n");
    expect(without?.suggestion).toBe("Pass { shell: true }, or run the package's JavaScript entry point with process.execPath.");
  });

  it('judges a program given by an absolute POSIX path, and reports a call once', () => {
    // A program by absolute path is judged by the last part of it, when that is known.
    expect(lint(code("import { execSync } from 'child_process';", "execSync('/bin/ls -la');"))).toEqual(['posix-command']);
    expect(lint(code("import { execSync } from 'child_process';", "execSync('/opt/tools/pack --all');"))).toEqual(['posix-path']);
    expect(lint(code("import { execSync } from 'child_process';", "execSync('/bin/sh -c \"rm -rf dist\"');"))).toEqual(['posix-command']);
    expect(lint(code("import { execSync } from 'child_process';", "execSync('/usr/bin/env node x.js');"))).toEqual(['posix-command']);
    expect(lint(code("import { spawn } from 'child_process';", "spawn('/bin/sh', ['-c', command]);"))).toEqual(['spawn-shell']);
    expect(lint(code("import { writeFileSync } from 'node:fs';", "writeFileSync('/tmp/out.json', data);"))).toEqual(['posix-path']);
    // Node looks a path up itself, so slashes in it are no problem for spawn without a shell. With a
    // shell, cmd.exe looks it up, and then they are.
    expect(lint(code("import { spawn, spawnSync } from 'child_process';", "spawn('./scripts/build');", "spawnSync('./node_modules/.bin/tsc', ['--version']);"))).toEqual([
      'spawn-cmd',
    ]);
    expect(lint(code("import { spawn } from 'child_process';", "spawn('./scripts/build', { shell: true });"))).toEqual(['slash-command']);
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
