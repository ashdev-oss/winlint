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
    expect(parsed.commands[0]?.redirects.map(({ op, target }) => ({ op, target }))).toEqual([
      { op: '>', target: '/dev/null' }, // winlint-disable-line posix-path
      { op: '2>&1', target: '' },
    ]);
    expect(parsed.commands[0]?.redirects[0]?.word?.value).toBe('/dev/null'); // winlint-disable-line posix-path
    expect(parsed.bashRedirects).toBe(0);
  });

  it('counts the shell-only constructs', () => {
    const parsed = parseScript('a; b & (c) # note');
    expect(parsed).toMatchObject({ semicolons: 1, backgrounds: 1, subshells: 1, comments: 1 });
  });

  it('counts every line break, wherever it comes', () => {
    // cmd.exe stops at the first one, even after a backslash or inside quotes.
    expect(parseScript('echo one\n').newlines).toBe(0);
    expect(parseScript('echo one\necho two').newlines).toBe(1);
    expect(parseScript('eslint . && \\\n  tsc').newlines).toBe(1);
    expect(parseScript('node -e "a +\n b"').newlines).toBe(1);
    expect(parseScript('a\r\nb\r\nc').newlines).toBe(2);
    // Only ones that end a line in the middle count: whitespace at the very end breaks nothing off.
    expect(parseScript('echo one\n\n').newlines).toBe(0);
    expect(parseScript('echo one \t\n  ').newlines).toBe(0);
    expect(parseScript('echo one\n \necho two\n').newlines).toBe(2);
    // Counted in one pass: a long run of whitespace took minutes to look at with a regular expression.
    expect(parseScript(`echo one${' \t'.repeat(100_000)}\necho two`).newlines).toBe(1);
  });
});

describe('analyzeScript: portable scripts', () => {
  it.each([
    'tsc -p tsconfig.json',
    'node ./scripts/build.js',
    'rimraf dist && tsc',
    'cross-env NODE_ENV=test jest',
    'npx cross-env FOO=bar node x.js',
    'cross-env-shell FOO=bar "node x.js"',
    'cross-env-shell "node -e \\"console.log(1 + 2)\\""',
    'npm run build -- --watch',
    'jest --coverage 2>&1',
    'echo "hello world" && vite build',
    'curl -sSf https://example.com | tar -xz',
    'git status && npm publish',
    'mkdir docs',
    'echo done',
    'find "text" file.txt',
    'timeout /t 10',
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

  it.each(['jest || true', 'exec node x.js', 'nohup node x.js &', 'command -v node', 'eval "npm install"', 'unset FOO'])(
    'flags a shell built-in that cmd.exe lacks in %j',
    (script) => {
      expect(rules(script)).toContain('posix-command');
    },
  );

  it.each(['make build', 'wget https://example.com/x', 'zip -r out.zip dist', 'python3 scripts/x.py', 'rsync -a src/ dest/', 'openssl rand -hex 16'])(
    'flags a tool missing on Windows in %j',
    (script) => {
      expect(rules(script)).toEqual(['missing-on-windows']);
    },
  );

  it.each([
    'find . -name "*.js" -delete',
    'mkdir -p docs && node x.js',
    'mkdir -pv dist',
    'timeout 10 npm test',
    'timeout --foreground 5 npm test',
    'timeout -k 5 10 npm test',
    'echo -n "building" && tsc',
    'date +%Y-%m-%d',
  ])('flags a command that behaves differently on Windows in %j', (script) => {
    expect(rules(script)).toContain('differs-on-windows');
  });

  it.each([
    'del /s /q dist',
    'start http://localhost:3000',
    'taskkill /F /IM node.exe',
    'cmd /c echo hi',
    'copy a.txt b.txt',
    'findstr /s "text" *.txt',
    'attrib +r file.txt',
    'netsh interface show interface',
    'schtasks /query',
    'systeminfo',
    'ver',
  ])('flags a Windows-only command in %j', (script) => {
    expect(rules(script)).toContain('windows-command');
  });

  it('flags scripts that run a shell script', () => {
    expect(rules('./scripts/build.sh')).toEqual(['shell-script']);
    expect(rules('bash scripts/build.sh')).toEqual(['posix-command']);
  });

  it('flags scripts that run a Windows-only script', () => {
    expect(rules('scripts/build.ps1')).toEqual(['windows-script']);
    expect(rules('.\\deploy.bat')).toEqual(['windows-script']);
    expect(rules('node_modules/.bin/tool.cmd')).toEqual(['windows-script']);
  });

  it("flags a command called through a path with forward slashes, which cmd.exe can't run", () => {
    // cmd.exe answers "'node_modules' is not recognized as an internal or external command".
    expect(rules('node_modules/.bin/tsc --version')).toEqual(['slash-command']);
    expect(rules('./scripts/build')).toEqual(['slash-command']);
    expect(rules('../../node_modules/.bin/jest')).toEqual(['slash-command']);
    const [finding] = analyzeScript('node_modules/.bin/tsc --version', { where: WHERE });
    expect(finding?.message).toContain("fails with \"'node_modules' is not recognized\"");
    expect(finding?.suggestion).toBe('Call the tool by its name (`tsc`): npm puts every node_modules/.bin folder on the PATH.');
    // A file run through its shebang is told how to run it through node or tsx instead.
    const suggestionOf = (script: string): string | undefined => analyzeScript(script, { where: WHERE })[0]?.suggestion;
    expect(suggestionOf('scripts/build.ts')).toBe('Run the file through tsx instead of through its shebang: `tsx scripts/build.ts` works in every shell.');
    expect(suggestionOf('./scripts/build.js')).toBe('Run the file through node instead of through its shebang: `node scripts/build.js` works in every shell.');
    expect(suggestionOf('./gradlew test')).toBe('Move the step into a Node script.');
    // A path with a drive letter cmd.exe does run.
    expect(rules('C:/tools/eslint.cmd --version')).toEqual(['windows-script']);
    expect(rules('.\\scripts\\build')).toEqual([]);
    // A path that is an argument is fine in both shells.
    expect(rules('node ./scripts/build.js')).toEqual([]);
  });

  it('judges a command given by an absolute POSIX path', () => {
    expect(rules('/bin/sh -c "echo hi"')).toEqual(['posix-command']);
    expect(rules('/usr/bin/env node x.js')).toEqual(['posix-command']);
    expect(rules('/usr/bin/python3 x.py')).toEqual(['missing-on-windows']);
    // A program that isn't known is still in a folder Windows doesn't have.
    expect(rules('/opt/tools/pack --all')).toEqual(['posix-path']);
    expect(rules('/bin/ls -la')).toEqual(['posix-command']);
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

  it.each([
    "date +%Y-%m-%d",
    "printf '%s\\n' hello",
    'echo 50%-60%',
    "node -e \"console.log('%d', 1)\"",
    'npx cowsay 100%',
    'curl -sSLO https://github.com/org/repo/releases/download/v1.0.0/My%20App%20Setup.exe',
    'git log --pretty=format:%h%x00',
  ])("doesn't mistake the % in %j for a Windows variable", (script) => {
    expect(rules(script)).not.toContain('windows-variable');
  });

  it('finds %VAR% inside double quotes, where cmd.exe expands it too', () => {
    expect(rules('echo "%APPDATA%"')).toEqual(['windows-variable']);
    expect(rules('echo %CI% %NODE_ENV%')).toEqual(['windows-variable']);
  });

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
    // After a backslash, cmd.exe runs the first line and drops the rest without a word.
    expect(rules('echo one \\\n&& echo two')).toEqual(['semicolon']);
    expect(rules('node -e "console.log(1 +\n 2)"')).toEqual(['semicolon']);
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

  it("tells cmd's set from the POSIX one", () => {
    // In cmd.exe it sets a variable; in a POSIX shell it only sets positional parameters.
    expect(rules('set NODE_ENV=production && node x.js')).toEqual(['windows-variable']);
    expect(rules('set -e && npm test')).toEqual(['shell-construct']);
  });

  it('reports a variable set on its own', () => {
    // cmd.exe answers "'NODE_ENV' is not recognized as an internal or external command".
    expect(rules('NODE_ENV=production')).toEqual(['inline-env']);
    expect(rules('A=1 B=2')).toEqual(['inline-env']);
  });

  it('reports cmd.exe syntax as Windows-only, once', () => {
    expect(rules('if not exist node_modules npm install')).toEqual(['windows-command']);
    expect(rules('for %i in (a b) do echo %i')).toEqual(['windows-command']);
    expect(rules('if "%NODE_ENV%"=="production" node x.js')).toEqual(['windows-command']);
    const [condition] = analyzeScript('if not exist node_modules npm install', { where: WHERE });
    expect(condition?.message).toBe('`if not exist` is cmd.exe syntax: cmd.exe runs it, but POSIX shells stop with a syntax error.');
    // A POSIX `if` is still reported the other way round.
    expect(rules('if [ -f x ]; then node x.js; fi')).toContain('shell-construct');
  });

  it('flags home-relative paths', () => {
    expect(rules('cd ~/project && npm test')).toEqual(['tilde-path']);
    expect(rules('cp ~/.npmrc .')).toEqual(['posix-command', 'tilde-path']);
  });

  it('flags redirects to /dev', () => {
    expect(rules('node x.js > /dev/null 2>&1')).toEqual(['redirect-dev-null']);
  });

  it('checks redirect targets as it checks arguments', () => {
    expect(rules('node x.js > $OUT')).toEqual(['shell-variable']);
    expect(rules('node x.js > ~/out.txt')).toEqual(['tilde-path']);
    expect(rules("node x.js 2> 'err.log'")).toEqual(['single-quotes']);
    expect(rules('node x.js > out.log 2>&1')).toEqual([]);
  });

  it('gives cross-env-shell credit for $VAR and for variables set outside its quotes, and for nothing else', () => {
    // Checked on Windows with cross-env 7.0.3. It hands the string to cmd.exe, which keeps single quotes
    // and expands %VAR%, and it takes the whole string for the value when a variable is set inside it.
    expect(rules('cross-env-shell GREETING=Hi "echo $GREETING && echo done"')).toEqual([]);
    expect(rules('cross-env-shell "rm -rf $BUILD_DIR"')).toEqual(['posix-command']);
    expect(rules("cross-env-shell \"node -e 'console.log(1)'\"")).toEqual(['single-quotes']);
    expect(rules('cross-env-shell "echo %APPDATA%"')).toEqual(['windows-variable']);
    const [inside] = analyzeScript('cross-env-shell "FOO=bar node x.js"', { where: WHERE });
    expect([inside?.rule, inside?.suggestion]).toEqual(['inline-env', 'Write them outside the quotes: cross-env-shell FOO=bar "node x.js".']);
    expect(rules('npx -y cross-env-shell "rm -rf dist"')).toEqual(['posix-command']);
  });

  it("doesn't blame $VAR that cross-env has seen to", () => {
    expect(rules('cross-env FOO=$BAR node -p process.env.FOO')).toEqual([]);
    expect(rules('echo $HOME')).toEqual(['shell-variable']);
  });

  it('keeps checking commands after cross-env', () => {
    expect(rules('cross-env NODE_ENV=test rm -rf dist')).toEqual(['posix-command']);
  });

  it('checks the redirect of a command that has nothing else to check', () => {
    expect(rules('exec < /dev/tty && git cz --hook || true')).toEqual(['posix-command', 'redirect-dev-null', 'posix-command']);
  });

  // At this size, work that grows with the square of the line runs into the test's time limit.
  it("doesn't choke on a script made of the same wrapper words thousands of times", () => {
    for (const wrapper of ['env', 'nohup', 'cross-env-shell', 'npx -y cross-env-shell']) {
      // Each POSIX wrapper is reported; the cross-env-shell ones hand the line on and report nothing.
      expect(rules(`${wrapper} `.repeat(20_000))).toHaveLength(wrapper.includes('cross-env-shell') ? 0 : 20_000);
    }
    expect(rules(`${'cross-env-shell '.repeat(2000)}"rm -rf dist"`)).toEqual(['posix-command']);
  });
});

describe('analyzeScript: messages', () => {
  it('says which shell runs the script', () => {
    const [finding] = analyzeScript('rm -rf dist', { where: WHERE });
    expect(finding?.message).toBe("`rm` doesn't exist on Windows, where npm runs this script in cmd.exe.");
    expect(finding?.evidence).toBe('rm -rf dist');
  });
});
