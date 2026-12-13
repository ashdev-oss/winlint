import { describe, expect, it } from 'vitest';
import { analyzeScript, parseScript, tokenize } from '../src/shell.js';
import type { RuleId } from '../src/types.js';

const WHERE = 'npm runs this script in cmd.exe';
const rules = (script: string): RuleId[] => analyzeScript(script, { where: WHERE }).map((finding) => finding.rule);
const words = (script: string): string[] =>
  tokenize(script)
    .filter((token) => token.type === 'word')
    .map((token) => token.value);

describe('tokenize', () => {
  it('keeps quoted text together and strips the double quotes', () => {
    expect(words('node -e "console.log(1 + 2)"')).toEqual(['node', '-e', 'console.log(1 + 2)']);
  });

  it('treats redirections as their own tokens', () => {
    expect(tokenize('node x.js > /dev/null 2>&1').map((token) => token.type)).toEqual([
      'word',
      'word',
      'redirect',
      'word',
      'redirect',
    ]);
  });

  it('recognizes comments only at the start of a word', () => {
    expect(tokenize('tsc # compile').map((token) => token.type)).toEqual(['word', 'comment']);
    expect(words('echo a#b')).toEqual(['echo', 'a#b']);
  });

  it("doesn't treat an & inside quotes as an operator", () => {
    expect(words('curl "http://example.com/?a=1&b=2"')).toEqual(['curl', 'http://example.com/?a=1&b=2']);
  });
});

describe('parseScript', () => {
  it('splits commands at operators and keeps the operators out of the text', () => {
    const parsed = parseScript('rimraf dist && tsc -p . || echo failed');
    expect(parsed.commands.map((command) => command.raw)).toEqual(['rimraf dist', 'tsc -p .', 'echo failed']);
    expect(parsed.commands.map((command) => command.terminator)).toEqual(['&&', '||', '']);
  });

  it('attaches each redirection to its target', () => {
    const parsed = parseScript('node x.js > /dev/null 2>&1');
    expect(parsed.commands[0]?.redirects).toEqual([
      { op: '>', target: '/dev/null' }, // winlint-disable-line
      { op: '2>&1', target: '' },
    ]);
    expect(parsed.bashRedirects).toBe(0);
  });

  it('counts the shell-only constructs', () => {
    const parsed = parseScript('a; b & (c) # note');
    expect(parsed).toMatchObject({ semicolons: 1, backgrounds: 1, subshells: 1, comments: 1 });
  });
});

describe('analyzeScript: portable scripts', () => {
  it.each([
    'tsc -p tsconfig.json',
    'node ./scripts/build.js',
    'rimraf dist && tsc',
    'cross-env NODE_ENV=test jest',
    'npx cross-env FOO=bar node x.js',
    'cross-env-shell "FOO=bar node x.js"',
    'cross-env-shell "node -e \\"console.log(1 + 2)\\""',
    'npm run build -- --watch',
    'node_modules/.bin/tsc',
    'jest --coverage 2>&1',
    'echo "hello world" && vite build',
    'curl -sSf https://example.com | tar -xz',
    'git status && npm publish',
    'mkdir docs',
    'echo done',
    'find "text" file.txt',
    'NODE_ENV=production',
  ])('accepts %j', (script) => {
    expect(rules(script)).toEqual([]);
  });
});

describe('analyzeScript: commands', () => {
  it.each([
    'rm -rf dist',
    'cp -r docs public',
    'bash scripts/build.sh',
    'cat coverage/lcov.info',
    'chmod +x bin/cli.js',
    'export FOO=bar && node x.js',
    'sleep 2 && npm test',
    'ls -la',
    'touch x',
    'sudo npm install',
    'open http://localhost:3000',
  ])('flags a POSIX-only command in %j', (script) => {
    expect(rules(script)).toContain('posix-command');
  });

  it.each(['make build', 'wget https://example.com/x', 'zip -r out.zip dist', 'python3 scripts/x.py'])(
    'flags a tool missing on Windows in %j',
    (script) => {
      expect(rules(script)).toEqual(['missing-on-windows']);
    },
  );

  it.each([
    'find . -name "*.js" -delete',
    'mkdir -p docs && node x.js',
    'timeout 10 npm test',
    'echo -n "building" && tsc',
    'date +%Y-%m-%d',
  ])('flags a command that behaves differently on Windows in %j', (script) => {
    expect(rules(script)).toContain('differs-on-windows');
  });

  it.each(['del /s /q dist', 'start http://localhost:3000', 'taskkill /F /IM node.exe', 'cmd /c echo hi', 'copy a.txt b.txt'])(
    'flags a Windows-only command in %j',
    (script) => {
      expect(rules(script)).toContain('windows-command');
    },
  );

  it('flags scripts that run a shell script', () => {
    expect(rules('./scripts/build.sh')).toEqual(['shell-script']);
    expect(rules('bash scripts/build.sh')).toEqual(['posix-command']);
  });

  it('flags scripts that run a Windows-only script', () => {
    expect(rules('scripts/build.ps1')).toEqual(['windows-script']);
    expect(rules('.\\deploy.bat')).toEqual(['windows-script']);
    expect(rules('node_modules/.bin/tool.cmd')).toEqual(['windows-script']);
  });

  it("doesn't judge commands given by path", () => {
    expect(rules('./scripts/build')).toEqual([]);
  });
});

describe('analyzeScript: shell syntax', () => {
  it('flags inline environment variables and names cross-env as the fix', () => {
    const findings = analyzeScript('NODE_ENV=test jest', { where: WHERE });
    expect(findings.map((finding) => finding.rule)).toEqual(['inline-env']);
    expect(findings[0]?.suggestion).toContain('cross-env NODE_ENV=test jest');
  });

  it('flags command substitution', () => {
    expect(rules('echo $(git rev-parse HEAD)')).toContain('shell-substitution');
    expect(rules('echo `date`')).toContain('shell-substitution');
    expect(rules('echo "v$(node -p 1)"')).toContain('shell-substitution');
  });

  it('flags $VAR and %VAR% references', () => {
    expect(rules('node x.js --sha=$npm_package_version')).toContain('shell-variable');
    expect(rules('echo ${HOME}')).toContain('shell-variable');
    expect(rules('echo %APPDATA%')).toEqual(['windows-variable']);
  });

  it.each(["date +%Y-%m-%d", "printf '%s\\n' hello", 'echo 50%-60%', "node -e \"console.log('%d', 1)\"", 'npx cowsay 100%'])(
    "doesn't mistake the % in %j for a Windows variable",
    (script) => {
      expect(rules(script)).not.toContain('windows-variable');
    },
  );

  it("doesn't take a $ that starts no variable for one", () => {
    expect(rules('eslint --ignore "\\.test\\.(ts|js)$"')).toEqual([]);
    // Inside double quotes a backslash only escapes the next character, so "\." reaches the tool as ".".
    expect(words('eslint --ignore "\\.ts$/" x')).toEqual(['eslint', '--ignore', '.ts$/', 'x']);
    expect(rules('echo $/')).toEqual([]);
    expect(rules('echo "$1"')).toEqual(['shell-variable']);
    expect(rules('echo "$HOME"')).toEqual(['shell-variable']);
  });

  it("doesn't judge find without arguments to go on", () => {
    expect(rules('find')).toEqual([]);
    expect(rules('find . -name x')).toEqual(['differs-on-windows']);
  });

  it('reports a line break, after which cmd.exe drops the rest of the script', () => {
    const findings = analyzeScript('echo one\necho two', { where: WHERE });
    expect(findings.map((finding) => finding.rule)).toEqual(['semicolon']);
    expect(findings[0]?.message).toMatch(/line break/);
    expect(findings[0]?.evidence).toBe('echo one ⏎ echo two');
    expect(rules('echo one\n')).toEqual([]);
  });

  it('flags timing a command, which cmd.exe cannot do', () => {
    expect(rules('time npm run build')).toEqual(['shell-construct']);
  });

  it('flags single quotes', () => {
    expect(rules("node -e 'console.log(1)'")).toEqual(['single-quotes']);
  });

  it('flags semicolons and background operators', () => {
    expect(rules('tsc; node x.js')).toEqual(['semicolon']);
    expect(rules('npm run watch & npm run serve')).toEqual(['background-operator']);
  });

  it('flags POSIX shell constructs', () => {
    expect(rules('if [ -f x ]; then node x.js; fi')).toContain('shell-construct');
    expect(rules('for f in *.js; do echo $f; done')).toContain('shell-construct');
    expect(rules('set -e && npm test')).toContain('shell-construct');
    expect(rules('tsc # compile')).toEqual(['shell-construct']);
    expect(rules('(cd dist && npm pack)')).toContain('shell-construct');
    expect(rules('cmd 2>&1 &> out.log')).toContain('shell-construct');
  });

  it("doesn't confuse cmd's set with the POSIX one", () => {
    expect(rules('set X=1 && echo %X%')).toEqual(['windows-variable']);
  });

  it('flags home-relative paths', () => {
    expect(rules('cd ~/project && npm test')).toEqual(['tilde-path']);
    expect(rules('cp ~/.npmrc .')).toEqual(['posix-command', 'tilde-path']);
  });

  it('flags redirects to /dev', () => {
    expect(rules('node x.js > /dev/null 2>&1')).toEqual(['redirect-dev-null']);
  });

  it('lets cross-env-shell deal with quoting and variables but still checks commands', () => {
    expect(rules("cross-env-shell \"FOO=bar node -e 'console.log(1)'\"")).toEqual([]);
    expect(rules('cross-env-shell "rm -rf $BUILD_DIR"')).toEqual(['posix-command']);
  });

  it('keeps checking commands after cross-env', () => {
    expect(rules('cross-env NODE_ENV=test rm -rf dist')).toEqual(['posix-command']);
  });
});

describe('analyzeScript: messages', () => {
  it('says which shell runs the script', () => {
    const [finding] = analyzeScript('rm -rf dist', { where: WHERE });
    expect(finding?.message).toBe("`rm` doesn't exist on Windows, where npm runs this script in cmd.exe.");
    expect(finding?.evidence).toBe('rm -rf dist');
  });
});
