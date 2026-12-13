import { describe, expect, it } from 'vitest';
import { createIgnoreMatcher, parseGitignore } from '../src/ignore.js';

/** Returns the paths that the patterns ignore. A path ending in a slash stands for a directory. */
const hits = (patterns: string[], paths: string[]): string[] => {
  const isIgnored = createIgnoreMatcher(patterns);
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
  });

  it("can't re-include a file under an ignored directory, as in git", () => {
    expect(hits(['docs', '!docs/keep.md'], ['docs/drop.md', 'docs/keep.md'])).toEqual(['docs/drop.md', 'docs/keep.md']);
  });

  it("doesn't let /** cover the folder itself, so a file can be re-included, as in git", () => {
    expect(hits(['src/**', '!src/a.js'], ['src', 'src/a.js', 'src/b.js', 'src/deep/c.js'])).toEqual(['src/b.js', 'src/deep/c.js']);
    expect(hits(['**/out/**', '!out/keep.js'], ['out', 'out/keep.js', 'out/drop.js', 'a/out/x.js'])).toEqual(['out/drop.js', 'a/out/x.js']);
    expect(hits(['src/**'], ['src/a.js', 'src/deep/c.js'])).toEqual(['src/a.js', 'src/deep/c.js']);
  });

  it('matches dotfiles', () => {
    expect(hits(['.cache'], ['.cache/x', 'src/.cache/x'])).toEqual(['.cache/x', 'src/.cache/x']);
  });
});

describe('parseGitignore', () => {
  it('drops blank lines and comments', () => {
    expect(parseGitignore('\nnode_modules\r\n# build output\n  dist/  \n')).toEqual(['node_modules', 'dist/']);
  });
});
