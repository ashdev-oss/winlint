import { describe, expect, it } from 'vitest';
import { createIgnoreMatcher, parseGitignore } from '../src/ignore.js';

/** Returns the paths that the patterns ignore. A path ending in a slash stands for a directory. */
const hits = (patterns: string[], paths: string[]): string[] => {
  // Letter case is told apart, as on Linux, so that the answer is the same on every platform.
  const isIgnored = createIgnoreMatcher(patterns, { ignoreCase: false });
  return paths.filter((path) => isIgnored(path.replace(/\/$/, ''), path.endsWith('/')));
};

const docs = ['docs/a.md', 'docs/deep/c.md', 'a/docs/b.md'];

describe('createIgnoreMatcher', () => {
  it('ignores nothing without patterns', () => {
    expect(hits([], ['a.js', 'dist/a.js'])).toEqual([]);
  });

  it('matches a plain path and everything below it', () => {
    expect(hits(['test/fixtures'], ['test/fixtures', 'test/fixtures/a.json', 'test/fixtures/deep/b.json', 'test/other.js', 'src/test/fixtures/a.json'])).toEqual([
      'test/fixtures',
      'test/fixtures/a.json',
      'test/fixtures/deep/b.json',
    ]);
  });

  it('matches a name at any depth when the pattern has no slash', () => {
    expect(hits(['dist'], ['dist', 'dist/a.js', 'packages/app/dist/b.js', 'src/dist.ts'])).toEqual([
      'dist',
      'dist/a.js',
      'packages/app/dist/b.js',
    ]);
  });

  it('limits a pattern with a trailing slash to directories and their contents', () => {
    expect(hits(['build/'], ['build/', 'build/x.js', 'a/build/y.js', 'src/build.ts', 'lib/build/z.js'])).toEqual([
      'build/',
      'build/x.js',
      'a/build/y.js',
      'lib/build/z.js',
    ]);
  });

  it('anchors a pattern with a slash to the root', () => {
    expect(hits(['/docs'], docs)).toEqual(['docs/a.md', 'docs/deep/c.md']);
    expect(hits(['docs/*.md'], docs)).toEqual(['docs/a.md']);
  });

  it('expands wildcards without crossing slashes, and ** across them', () => {
    expect(hits(['*.log'], ['a.log', 'deep/a.log', 'a.logger'])).toEqual(['a.log', 'deep/a.log']);
    expect(hits(['logs/**/*.log'], ['logs/a.log', 'logs/deep/a.log', 'a/logs/a.log'])).toEqual(['logs/a.log', 'logs/deep/a.log']);
  });

  it('lets a later pattern undo an earlier one', () => {
    expect(hits(['docs/*.md', '!docs/keep.md'], ['docs/drop.md', 'docs/keep.md'])).toEqual(['docs/drop.md']);
    expect(hits(['!docs', 'docs'], docs)).toEqual(docs);
    expect(hits(['docs', '!docs'], docs)).toEqual([]);
  });

  it("can't re-include a file under an ignored directory, as in git", () => {
    expect(hits(['docs', '!docs/keep.md'], ['docs/drop.md', 'docs/keep.md'])).toEqual(['docs/drop.md', 'docs/keep.md']);
  });

  it("doesn't let /** cover the folder itself, so a file can be re-included, as in git", () => {
    expect(hits(['src/**', '!src/a.js'], ['src', 'src/a.js', 'src/b.js', 'src/deep/c.js'])).toEqual(['src/b.js', 'src/deep/c.js']);
    expect(hits(['**/out/**', '!out/keep.js'], ['out', 'out/keep.js', 'out/drop.js', 'a/out/x.js'])).toEqual(['out/drop.js', 'a/out/x.js']);
    expect(hits(['src/**'], ['src/a.js', 'src/deep/c.js'])).toEqual(['src/a.js', 'src/deep/c.js']);
  });

  it('lets a later pattern take a folder back in, as git does', () => {
    expect(hits(['dist/*', '!dist/keep/'], ['dist/x.js', 'dist/keep/y.js', 'dist/keep/deep/z.js', 'dist/build/out.js'])).toEqual([
      'dist/x.js',
      'dist/build/out.js',
    ]);
    expect(hits(['test/*', '!test/fixtures/'], ['test/a.test.ts', 'test/fixtures/f.json'])).toEqual(['test/a.test.ts']);
    // The idiom gitattributes' documentation shows for "everything but one folder".
    expect(hits(['/*', '!/src/', '/src/*', '!/src/keep/'], ['a.js', 'docs/a.md', 'src/a.ts', 'src/keep/x.js'])).toEqual(['a.js', 'docs/a.md', 'src/a.ts']);
    // A folder that /** covers stays out: what it holds can't be re-included through it.
    expect(hits(['src/**', '!src/keep/'], ['src/a.ts', 'src/keep/c.ts'])).toEqual(['src/a.ts', 'src/keep/c.ts']);
  });

  it('matches dotfiles', () => {
    expect(hits(['.cache'], ['.cache/x', 'src/.cache/x'])).toEqual(['.cache/x', 'src/.cache/x']);
  });

  it('reads braces and +(…) groups as ordinary characters, as git does', () => {
    expect(hits(['*.{js,ts}'], ['a.js', 'x.{js,ts}'])).toEqual(['x.{js,ts}']);
    expect(hits(['+(a|b).js'], ['a.js', '+(a|b).js'])).toEqual(['+(a|b).js']);
  });

  it("takes no notice of a pattern that no path can match, instead of failing", () => {
    expect(hits(['//', '/', './a.js', 'a\\\\b'], ['a.js', 'dist/a.js'])).toEqual([]);
  });

  it('folds letter case where the file system does, as git does', () => {
    const paths = ['a.log', 'x.LOG'];
    for (const [ignoreCase, expected] of [
      [true, paths],
      [false, ['x.LOG']],
    ] as const) {
      const isIgnored = createIgnoreMatcher(['*.LOG'], { ignoreCase });
      expect(paths.filter((path) => isIgnored(path)), `ignoreCase: ${ignoreCase}`).toEqual(expected);
    }
  });

  it("doesn't take long over a pattern with many stars, or with many **", () => {
    // Each of these took picomatch minutes before the matcher learned to decline them.
    expect(hits(['*a*a*a*a*z'], ['a'.repeat(255)])).toEqual([]);
    expect(hits(['**/a/**/a/**/a/**/a/**/a/**/a/**/a/b'], [`${'a/'.repeat(80)}c`])).toEqual([]);
  });

  it('decides about a folder once, however many files it holds', () => {
    const patterns = Array.from({ length: 100 }, (_, index) => `generated-${index}/**`);
    const isIgnored = createIgnoreMatcher(patterns, { ignoreCase: false });
    const files = Array.from({ length: 2000 }, (_, index) => `packages/pkg-${index % 10}/src/feature-${index % 5}/part-${index % 7}/file-${index}.ts`);
    const started = process.hrtime.bigint();
    expect(files.filter((file) => isIgnored(file))).toEqual([]);
    // With every file asking about each of its folders again, the same work took nine times longer.
    expect(Number(process.hrtime.bigint() - started) / 1e6).toBeLessThan(2000);
  });

  it('drops the spaces at the end of a pattern, as git does, unless a backslash escapes one', () => {
    expect(hits(['dist   '], ['dist', 'dist/a.js', 'distx'])).toEqual(['dist', 'dist/a.js']);
    expect(hits(['a\\ '], ['a ', 'a', 'a  '])).toEqual(['a ']);
    // Counted from the end: a long run of spaces took minutes to look at with a regular expression.
    expect(hits([`dist${' '.repeat(100_000)}x`], ['dist', 'distx'])).toEqual([]);
  });

  it('keeps the spaces at the start of a line, as git does', () => {
    expect(hits(['  dist'], ['dist/a.js', '  dist/a.js'])).toEqual(['  dist/a.js']);
  });

  it('ends a pattern where the rule for it would, for every short pattern of spaces, letters and backslashes', () => {
    const byRule = (pattern: string): string => pattern.replace(/(?<!\\) +$/, '');
    const paths = ['a', 'a ', 'a  ', ' a', 'aa', 'a\\', 'a/a', ' ', '  '];
    const outcome = (pattern: string): unknown => {
      try {
        return hits([pattern], paths);
      } catch {
        return 'throws';
      }
    };
    const letters = ['', ' ', 'a', '\\'];
    for (const one of letters) {
      for (const two of letters) {
        for (const three of letters) {
          for (const four of letters) {
            for (const five of letters) {
              const pattern = `${one}${two}${three}${four}${five}`;
              expect(outcome(pattern), JSON.stringify(pattern)).toEqual(outcome(byRule(pattern)));
            }
          }
        }
      }
    }
  });
});

describe('parseGitignore', () => {
  it('drops blank lines and comments, and keeps the spaces that count', () => {
    expect(parseGitignore('\nnode_modules\r\n# build output\n  dist/  \n\\#keep\n')).toEqual(['node_modules', '  dist/  ', '\\#keep']);
  });
});
