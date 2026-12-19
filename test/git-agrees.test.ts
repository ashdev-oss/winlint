import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { collectGitattributes, isLfProtected } from '../src/gitattributes.js';
import { createIgnoreMatcher, parseGitignore } from '../src/ignore.js';

const run = promisify(execFile);
const created: string[] = [];

/** Runs git with the user's own configuration left out, so that its answer is git's and not a setting's. */
const git = async (args: readonly string[], cwd: string): Promise<string> => {
  const result = await run('git', ['-c', 'core.excludesFile=', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  return result.stdout;
};

const folder = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'winlint-git-'));
  created.push(root);
  return root;
};

/** Writes files, each of two LF lines, into a folder. */
const write = async (root: string, files: readonly string[]): Promise<void> => {
  for (const file of files) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, 'echo one\necho two\n');
  }
};

afterEach(async () => {
  await Promise.all(created.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('the reading of ignore patterns', () => {
  it("agrees with git on which files a .gitignore leaves out", async () => {
    // Names and patterns that only a reading of patterns equal to git's tells apart: text that is
    // syntax to a glob library, brackets read backwards, classes, and a name outside ASCII, which is two bytes.
    const files = [
      'a.js', 'a.log', 'b.tmp', 'dist/x.js', 'dist/keep/y.js', 'dist/keep/deep/z.js', 'dist/build/out.js', 'docs/a.md', 'docs/deep/c.md', 'src/a.ts',
      'src/test/b.spec.ts', 'src/keep/c.ts', 'test/fixtures/f.json', 'test/a.test.ts', 'packages/app/dist/c.js', 'foo-bar/baz.js', '12.js',
      '!important.js', 'important.js', '(paren).js', 'paren.js', '[weird].js', 'weird.js', 'x[z-a]y.js', 'xay.js', 'xdy.js', 'n.js', 'é.js', 'deep/n.js',
    ];
    const root = await folder();
    await write(root, files);
    await git(['init', '-q'], root);

    const sets = [
      ['dist'],
      ['dist/'],
      ['dist/*', '!dist/keep/'],
      ['dist/**', '!dist/keep/'],
      ['/dist'],
      ['*.log'],
      ['*.log', '!b.tmp'],
      ['/a.js'],
      ['**/keep'],
      ['src/**', '!src/keep/c.ts'],
      ['**/*.spec.ts'],
      ['packages/*/dist'],
      ['!*.log', '*.log'],
      ['*', '!*/', '!a.js'],
      ['/*', '!/src/', '/src/*'],
      ['test/*', '!test/fixtures/'],
      ['*.js', '!*.min.js'],
      ['*.{js,ts}'],
      ['./a.js'],
      ['//'],
      ['foo[!_-]bar'],
      ['\\a.js'],
      ['[!a]*.js'],
      ['\\!important.js'],
      ['(paren).js'],
      ['\\(paren\\).js'],
      ['[weird].js'],
      ['\\[weird\\].js'],
      ['x[z-a]y.js'],
      ['x[!z-a]y.js'],
      ['[\\d].js'],
      ['[[:alpha:]].js'],
      ['[[:digit:]].js'],
      ['[[:word:]]'],
      ['['],
      ['x[a-b'],
      ['**/**', '!a.js'],
      ['***'],
      ['a/***/**'],
      ['?.js'],
      ['???.js'],
      ['*é.js'],
      ['[!a].js'],
      ['*.js', '!*z*'],
    ];
    for (const patterns of sets) {
      const text = `${patterns.join('\n')}\n`;
      await writeFile(path.join(root, '.gitignore'), text);
      const ignored = (await git(['ls-files', '--others', '--ignored', '--exclude-standard', '-z'], root)).split('\0');
      const isIgnored = createIgnoreMatcher(parseGitignore(text));
      expect(files.filter((file) => isIgnored(file)), JSON.stringify(patterns)).toEqual(files.filter((file) => ignored.includes(file)));
    }
  });
});

describe('the reading of .gitattributes', () => {
  it("agrees with git on which files come out of a Windows-style checkout with LF", async () => {
    const files = ['a.sh', 'scripts/b.sh', 'scripts/deep/c.sh', 'readme.txt', '(paren).sh', '!important.sh', 'xay.sh', 'x5y.sh', 'é.sh'];
    const root = await folder();
    await write(root, files);
    await git(['init', '-q'], root);
    const out = await folder();

    const cases: [string | null, string | undefined][] = [
      [null, undefined],
      ['*.sh text eol=lf', undefined],
      ['/*.sh text eol=lf', undefined],
      ['*.sh text eol=lf # keep unix', undefined],
      ['*.sh eol=lf\n* text=auto', undefined],
      ['*.sh text eol=lf\n*.sh !eol', undefined],
      ['*.sh binary\n*.sh -binary', undefined],
      ['*.sh binary\n*.sh !binary', undefined],
      ['* text eol=lf\n*.sh binary\n*.sh !binary', undefined],
      ['"*.sh" text eol=lf', undefined],
      ['[attr]lf text eol=lf\n*.sh lf', undefined],
      ['[attr]lf text eol=lf\n*.sh lf\n*.sh -lf', undefined],
      ['[attr]n -text\n[attr]m text eol=lf\n[attr]p m n\n*.sh p', undefined],
      ['*.{sh,bash} text eol=lf', undefined],
      ['/ text eol=lf', undefined],
      ['*.sh text eol=lf', '*.sh !eol'],
      ['*.sh text eol=lf', '/b.sh eol=crlf'],
      [null, '*.sh text eol=lf'],
      ['(paren).sh text eol=lf', undefined],
      ['\\!important.sh text eol=lf', undefined],
      ['x[[:alpha:]]y.sh text eol=lf', undefined],
      ['x[[:digit:]]y.sh text eol=lf', undefined],
      ['?.sh text eol=lf', undefined],
      ['[ text eol=lf', undefined],
      ['[[:word:]] text eol=lf', undefined],
    ];
    for (const [index, [rootAttributes, nested]] of cases.entries()) {
      const name = JSON.stringify([rootAttributes, nested]);
      // A case without a file has to lose the one the case before left behind.
      for (const [file, text] of [
        ['.gitattributes', rootAttributes],
        ['scripts/.gitattributes', nested],
      ] as const) {
        if (text === null || text === undefined) await rm(path.join(root, file), { force: true });
        else await writeFile(path.join(root, file), text);
      }
      // The files are staged as they are, then checked out again the way Git for Windows does it by default.
      await git(['-c', 'core.autocrlf=true', 'add', '-A'], root);
      const checkout = path.join(out, `checkout-${index}`);
      await mkdir(checkout, { recursive: true });
      await git(['-c', 'core.autocrlf=true', 'checkout-index', '-f', '-a', `--prefix=${checkout.replaceAll('\\', '/')}/`], root);

      const sources = [
        ['.gitattributes', rootAttributes],
        ['scripts/.gitattributes', nested],
      ].filter((entry): entry is [string, string] => entry[1] !== null && entry[1] !== undefined);
      const attributes = collectGitattributes(sources.map(([file, text]) => ({ path: file, text })));
      for (const file of files) {
        const checkedOut = await readFile(path.join(checkout, file), 'utf8');
        expect(isLfProtected(file, attributes), `${name} ${file}`).toBe(!checkedOut.includes('\r\n'));
      }
    }
  });
});
