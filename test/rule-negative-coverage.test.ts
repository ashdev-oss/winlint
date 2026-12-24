import { expect, it } from 'vitest';
import { RULES } from '../src/rules.js';
import { checkPackageJson } from '../src/rules/scripts.js';
import { lintSource } from '../src/rules/source.js';
import { checkTree } from '../src/rules/tree.js';
import { checkWorkflows } from '../src/rules/ci.js';
import { collectGitattributes } from '../src/gitattributes.js';
import type { Diagnostic, RuleId } from '../src/types.js';

const script = (command: string) => checkPackageJson('package.json', JSON.stringify({ scripts: { build: command } }));
const source = (text: string) => lintSource('src/app.ts', text);
const tree = (...paths: string[]) => checkTree(paths.map(path => ({ path, mode: '100644' })), { maxPathLength: 200, attributes: new Map() });
/** A relevant non-trigger for every advertised rule. Not an exhaustive false-positive rate. */
const negatives: Record<RuleId, () => Diagnostic[]> = {
  'posix-command': () => script('rimraf dist'),
  'missing-on-windows': () => script('node scripts/build.js'),
  'differs-on-windows': () => script('node -e "require(\'fs\').mkdirSync(\'dist\',{recursive:true})"'),
  'windows-command': () => script('rimraf dist'),
  'shell-script': () => script('node scripts/build.js'),
  'windows-script': () => script('node scripts/build.js'),
  'slash-command': () => script('tsc --noEmit'),
  'inline-env': () => script('cross-env NODE_ENV=test vitest'),
  'shell-substitution': () => script('node scripts/get-version.js'),
  'shell-variable': () => script('cross-env-shell FOO=bar "echo $FOO"'),
  'windows-variable': () => script('node scripts/read-env.js'),
  'single-quotes': () => script('node -e "console.log(1)"'),
  'semicolon': () => script('tsc && node scripts/build.js'),
  'background-operator': () => script('npm-run-all --parallel watch serve'),
  'shell-construct': () => script('node scripts/build.js'),
  'tilde-path': () => script('node scripts/home.js'),
  'redirect-dev-null': () => script('node scripts/log-sink.js'),
  'case-collision': () => tree('src/Utils.js', 'lib/utils.js'),
  'directory-case-merge': () => tree('Docs/a.md', 'Docs/b.md'),
  'invalid-filename': () => tree('src/console.txt', 'src/COM10.log'),
  'long-path': () => tree('src/' + 'a'.repeat(80) + '.js'),
  'symlink': () => tree('src/app.js'),
  'crlf-shell-script': () => checkTree([{ path: 'build.sh', mode: '100644' }],
    { maxPathLength: 200, attributes: collectGitattributes([{ path: '.gitattributes', text: '*.sh text eol=lf' }]) }),
  'spawn-shell': () => source("import { spawn } from 'node:child_process'; if (process.platform !== 'win32') spawn('sh', ['-c', command]);"),
  'spawn-cmd': () => source("import { spawn } from 'node:child_process'; spawn(process.execPath, ['worker.js']);"),
  'posix-path': () => source("import { tmpdir } from 'node:os'; import path from 'node:path'; const out = path.join(tmpdir(), 'out.json');"),
  'home-env': () => source("import { homedir } from 'node:os'; const home = process.env.HOME ?? homedir();"),
  'path-delimiter': () => source("import path from 'node:path'; process.env.PATH.split(path.delimiter);"),
  'symlink-type': () => source("import fs from 'node:fs'; fs.symlinkSync(target, link, 'file');"),
  'ci-windows': () => { const found = checkWorkflows([{ path: '.github/workflows/ci.yml', text: 'jobs:\n  test:\n    runs-on: windows-latest' }]); return found ? [found] : []; },
};
it('has one negative case for every rule and none triggers its named rule', () => {
  expect(Object.keys(negatives).sort()).toEqual(RULES.map(r => r.id).sort());
  for (const rule of RULES) expect(negatives[rule.id]().map(d => d.rule), rule.id).not.toContain(rule.id);
});
