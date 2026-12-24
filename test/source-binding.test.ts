import { describe, expect, it } from 'vitest';
import { lintSource } from '../src/rules/source.js';

function results(source: string) {
  return lintSource('src/app.ts', source).map(d => [d.rule, d.location.line]);
}

describe('source bindings must identify the actual lexical callee', () => {
  it('does not mistake a parameter shadowing a child-process import for the import', () => {
    expect(results([
      "import { execSync } from 'node:child_process';",
      "function example(execSync: (s: string) => void) { execSync('rm -rf fake'); }",
      "execSync('rm -rf real');",
    ].join('\n'))).toEqual([['posix-command', 3]]);
  });
  it('does not let a function-local require binding leak to another function', () => {
    expect(results([
      "function real() { const { execSync } = require('node:child_process'); execSync('rm -rf real'); }",
      "function fake(execSync: (s: string) => void) { execSync('rm -rf fake'); }",
    ].join('\n'))).toEqual([['posix-command', 1]]);
  });
  it('does not treat a shadowed module namespace as the imported namespace', () => {
    expect(results([
      "const cp = require('node:child_process');",
      "function fake() { const cp = { execSync(_: string) {} }; cp.execSync('rm -rf fake'); }",
      "cp.execSync('rm -rf real');",
    ].join('\n'))).toEqual([['posix-command', 3]]);
  });
  it('does not assume a reassigned function remains the imported function', () => {
    expect(results([
      "let run = require('node:child_process').execSync;",
      "run = (value: string) => value;",
      "run('rm -rf fake');",
    ].join('\n'))).toEqual([]);
  });
  it('does not assume a locally supplied require function resolves Node modules', () => {
    expect(results([
      "function fake(require: (s: string) => any) {",
      "  const cp = require('node:child_process');",
      "  cp.execSync('rm -rf fake');",
      "}",
    ].join('\n'))).toEqual([]);
  });
  it('does not assume a directly patched module member remains the imported function', () => {
    expect(results([
      "const cp = require('node:child_process');",
      "cp.execSync = (value: string) => value;",
      "cp.execSync('rm -rf fake');",
    ].join('\n'))).toEqual([]);
  });
  it('preserves genuine outer bindings around block and catch scopes', () => {
    expect(results([
      "import { execSync } from 'node:child_process';",
      "{ const execSync = (s: string) => s; execSync('rm -rf fake'); }",
      "try {} catch (execSync) { execSync('rm -rf fake'); }",
      "execSync('rm -rf real');",
    ].join('\n'))).toEqual([['posix-command', 4]]);
  });
  it('still resolves an immutable alias of a genuine imported function', () => {
    expect(results([
      "import { execSync as run } from 'node:child_process';",
      "const alias = run;",
      "alias('rm -rf real');",
    ].join('\n'))).toEqual([['posix-command', 3]]);
  });
});
