import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HELP } from '../src/args.js';
import { checkWorkflows } from '../src/rules/ci.js';
import { lintSource } from '../src/rules/source.js';
import { checkPackageJson } from '../src/rules/scripts.js';
import { checkTree } from '../src/rules/tree.js';
import { RULES, defaultSeverity } from '../src/rules.js';
import type { RuleId, Severity } from '../src/types.js';

const file = (path: string, mode = '100644') => ({ path, mode });
const source = (text: string, path = 'src/example.ts') => lintSource(path, text);
const packageJson = (command: string) => checkPackageJson('package.json', JSON.stringify({ scripts: { build: command } }));
/** Every shell rule reaches the outside world as a finding on an npm script. */
const script = packageJson;
const tree = (...paths: string[]) => checkTree(paths.map((path) => file(path)), { maxPathLength: 200, attributes: new Map() });

/**
 * One way of triggering every rule. A rule without a sample fails this test,
 * so new rules have to prove that they can fire.
 */
const SAMPLES: Record<RuleId, () => { rule: RuleId; severity: Severity }[]> = {
  'posix-command': () => script('rm -rf dist'),
  'missing-on-windows': () => script('make build'),
  'differs-on-windows': () => script('mkdir -p docs'),
  'windows-command': () => script('del /q dist'),
  'shell-script': () => script('./scripts/build.sh'),
  'windows-script': () => packageJson('scripts\\deploy.bat'),
  'slash-command': () => script('node_modules/.bin/tsc'),
  'inline-env': () => packageJson('NODE_ENV=test jest'),
  'shell-substitution': () => script('echo $(git rev-parse HEAD)'),
  'shell-variable': () => script('node x.js --sha=$npm_package_version'),
  'windows-variable': () => script('echo %APPDATA%'),
  'single-quotes': () => script("node -e 'console.log(1)'"),
  'semicolon': () => script('tsc; node x.js'),
  'background-operator': () => script('npm run watch & npm run serve'),
  'shell-construct': () => script('set -e && npm test'),
  'tilde-path': () => script('cd ~/project && npm test'),
  'redirect-dev-null': () => script('node x.js > /dev/null'),
  'case-collision': () => tree('src/Utils.js', 'src/utils.js'),
  'directory-case-merge': () => tree('Docs/a.md', 'docs/b.md'),
  'invalid-filename': () => tree('src/nul.txt'),
  'long-path': () => tree(`src/${'a'.repeat(210)}.ts`),
  'symlink': () => checkTree([file('docs', '120000')], { maxPathLength: 200, attributes: new Map() }),
  'crlf-shell-script': () => tree('scripts/build.sh'),
  'spawn-shell': () => source("import { spawn } from 'child_process';\nspawn('sh', ['-c', command]);"),
  'spawn-cmd': () => source("import { execFile } from 'child_process';\nexecFile('npm', ['install']);"),
  'posix-path': () => source("writeFileSync('/tmp/out.json', data);"),
  'home-env': () => source('const home = process.env.HOME;'),
  'path-delimiter': () => source("process.env.PATH.split(':');"),
  'symlink-type': () => source("import fs from 'node:fs';\nfs.symlinkSync(target, link);"),
  'ci-windows': () => [checkWorkflows([{ path: '.github/workflows/ci.yml', text: 'runs-on: ubuntu-latest' }])!],
};

describe('rules', () => {
  it('has 30 rules', () => {
    expect(RULES).toHaveLength(30);
  });

  it('has unique ids', () => {
    expect(new Set(RULES.map((rule) => rule.id)).size).toBe(RULES.length);
  });

  it('has a sample that fires every rule', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(RULES.map((rule) => rule.id).sort());
    for (const [id, produce] of Object.entries(SAMPLES)) {
      const produced = produce();
      expect(produced.length, `${id} fired nothing`).toBeGreaterThan(0);
      expect(produced.map((diagnostic) => diagnostic.rule)).toContain(id);
    }
  });

  it('gives every sample the default level of its rule', () => {
    for (const [, produce] of Object.entries(SAMPLES)) {
      for (const diagnostic of produce()) {
        expect(diagnostic.severity, diagnostic.rule).toBe(defaultSeverity(diagnostic.rule));
      }
    }
  });

  it('documents every rule in the README', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    for (const rule of RULES) expect(readme, `${rule.id} is missing from README.md`).toContain(`\`${rule.id}\``);
  });

  it('describes the CLI options in the README exactly as they are', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const usage = HELP.split('Usage\n')[1]!.split('Exit codes')[0]!.trim();
    expect(readme).toContain(usage);
  });
});
