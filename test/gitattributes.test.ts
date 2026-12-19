import { describe, expect, it } from 'vitest';
import { collectGitattributes, isLfProtected, parseGitattributes } from '../src/gitattributes.js';

/** Reads .gitattributes files, given by path and text, the way git does on a disk that tells `A` from `a`. */
const lf = (file: string, sources: Record<string, string>): boolean =>
  isLfProtected(file, collectGitattributes(Object.entries(sources).map(([path, text]) => ({ path, text }))), { ignoreCase: false });

describe('parseGitattributes', () => {
  it('reads a line into its pattern and its attributes', () => {
    expect(parseGitattributes('*.sh   text  eol=lf\n')).toEqual([{ negative: false, pattern: '*.sh', attrs: ['text', 'eol=lf'] }]);
    expect(parseGitattributes('  /build/*.js  -text  \r\n')).toEqual([{ negative: false, pattern: '/build/*.js', attrs: ['-text'] }]);
  });

  it('reads a pattern in C-style quotes', () => {
    expect(parseGitattributes('"a b\\tc.sh" text eol=lf\n')).toEqual([{ negative: false, pattern: 'a b\tc.sh', attrs: ['text', 'eol=lf'] }]);
    expect(parseGitattributes('"*.sh" text eol=lf\n')).toEqual([{ negative: false, pattern: '*.sh', attrs: ['text', 'eol=lf'] }]);
  });

  it('drops a whole line that holds an attribute git cannot read', () => {
    // Git answers "# is not a valid attribute name" and leaves the line out.
    expect(parseGitattributes('*.sh text eol=lf # keep unix\n')).toEqual([]);
    expect(parseGitattributes('*.sh text: eol=lf\n')).toEqual([]);
    expect(parseGitattributes('"*.sh text eol=lf\n')).toEqual([]);
  });

  it('keeps the sign of a negative pattern, for the reader to pass over', () => {
    expect(parseGitattributes('!*.sh text eol=lf\n')).toEqual([{ negative: true, pattern: '*.sh', attrs: ['text', 'eol=lf'] }]);
  });

  it('skips comments and blank lines', () => {
    expect(parseGitattributes('# comment\n\n\t\n*.sh binary\n# *.sh text eol=lf\n')).toEqual([{ negative: false, pattern: '*.sh', attrs: ['binary'] }]);
  });

  it('keeps a macro line as it is written', () => {
    expect(parseGitattributes('[attr]lf text eol=lf\n*.sh lf\n')).toEqual([
      { negative: false, pattern: '[attr]lf', attrs: ['text', 'eol=lf'] },
      { negative: false, pattern: '*.sh', attrs: ['lf'] },
    ]);
  });
});

describe('isLfProtected', () => {
  it('reports a file as safe when conversion is off or LF is forced', () => {
    for (const text of ['*.sh text eol=lf', '*.sh eol=lf', '*.sh -text', '*.sh binary', '*.sh text=auto eol=lf', '* text eol=lf']) {
      expect(lf('a.sh', { '.gitattributes': text }), text).toBe(true);
    }
  });

  it('reports a file as at risk with nothing said, or with CRLF, or with text alone', () => {
    for (const text of ['', '*.sh text', '*.sh text=auto', '*.sh eol=crlf', '* text=auto', '*.png binary']) {
      expect(lf('a.sh', { '.gitattributes': text }), text).toBe(false);
    }
    expect(lf('a.sh', {})).toBe(false);
  });

  it('decides each attribute by the last line that sets it, as git does', () => {
    expect(lf('a.sh', { '.gitattributes': '*.sh eol=lf\n* text=auto' })).toBe(true);
    expect(lf('a.sh', { '.gitattributes': '*.sh text eol=lf\n*.sh text' })).toBe(true);
    expect(lf('a.sh', { '.gitattributes': '*.sh text\n*.sh eol=lf' })).toBe(true);
    expect(lf('a.sh', { '.gitattributes': '*.sh text eol=lf\n*.sh !eol' })).toBe(false);
    expect(lf('a.sh', { '.gitattributes': '*.sh text eol=lf\n*.sh !text' })).toBe(true);
    expect(lf('a.sh', { '.gitattributes': '*.sh eol=lf\n* !eol' })).toBe(false);
    expect(lf('a.sh', { '.gitattributes': '*.sh -text\n*.sh eol=crlf' })).toBe(true);
  });

  it('drops a line git cannot read, so that its attributes do not count', () => {
    expect(lf('a.sh', { '.gitattributes': '*.sh text eol=lf # keep unix' })).toBe(false);
    expect(lf('a.sh', { '.gitattributes': '*.sh text eol=lf # x\n*.bash text eol=lf' })).toBe(false);
    expect(lf('a.bash', { '.gitattributes': '*.sh text eol=lf # x\n*.bash text eol=lf' })).toBe(true);
  });

  it('anchors a pattern with a leading slash to the folder of its file', () => {
    const sources = { '.gitattributes': '/*.sh text eol=lf' };
    expect(lf('a.sh', sources)).toBe(true);
    expect(lf('scripts/deploy.sh', sources)).toBe(false);
    expect(lf('scripts/deploy.sh', { 'scripts/.gitattributes': '/*.sh text eol=lf' })).toBe(true);
    expect(lf('deploy.sh', { 'scripts/.gitattributes': '/*.sh text eol=lf' })).toBe(false);
  });

  it('matches a pattern without a slash against the name at any depth', () => {
    const sources = { '.gitattributes': 'deploy.sh text eol=lf' };
    expect(lf('deploy.sh', sources)).toBe(true);
    expect(lf('scripts/deploy.sh', sources)).toBe(true);
    expect(lf('scripts/release.sh', sources)).toBe(false);
  });

  it('lets a nearer .gitattributes override a further one', () => {
    const sources = { '.gitattributes': '*.sh text eol=lf', 'scripts/.gitattributes': '*.sh !eol', 'tools/.gitattributes': '*.sh -text' };
    expect(lf('a.sh', sources)).toBe(true);
    expect(lf('scripts/b.sh', sources)).toBe(false);
    expect(lf('scripts/deep/c.sh', sources)).toBe(false);
    expect(lf('tools/release.sh', sources)).toBe(true);
  });

  it('reads a pattern in C-style quotes', () => {
    expect(lf('a.sh', { '.gitattributes': '"*.sh" text eol=lf' })).toBe(true);
    expect(lf('a b\tc.sh', { '.gitattributes': '"a b\\tc.sh" text eol=lf' })).toBe(true);
    expect(lf('a.sh', { '.gitattributes': '"*.sh" text eol=crlf' })).toBe(false);
  });

  it('reads braces as ordinary characters, as git does', () => {
    expect(lf('a.sh', { '.gitattributes': '*.{sh,bash} text eol=lf' })).toBe(false);
    expect(lf('a.bash', { '.gitattributes': '*.{sh,bash} text eol=lf' })).toBe(false);
  });

  it("doesn't fail on a pattern that no path can match", () => {
    expect(lf('a.sh', { '.gitattributes': '/ text eol=lf' })).toBe(false);
    expect(lf('a.sh', { '.gitattributes': '// text eol=lf\n*.sh text eol=lf' })).toBe(true);
  });

  it('spreads a macro where its last line sets it, as git does', () => {
    // `binary` is a macro too: `-text -diff`.
    expect(lf('a.sh', { '.gitattributes': '*.sh binary\n*.sh !binary' })).toBe(false);
    expect(lf('a.sh', { '.gitattributes': '*.sh binary\n*.sh -binary' })).toBe(false);
    expect(lf('a.sh', { '.gitattributes': '* text eol=lf\n*.sh binary\n*.sh !binary' })).toBe(true);
    expect(lf('a.sh', { '.gitattributes': '[attr]m -text\n*.sh text\n*.sh m' })).toBe(true);
    expect(lf('a.sh', { '.gitattributes': '[attr]m -text\n*.sh m\n*.sh text' })).toBe(false);
    expect(lf('a.sh', { '.gitattributes': '[attr]lf text eol=lf\n*.sh lf' })).toBe(true);
    expect(lf('a.sh', { '.gitattributes': '[attr]lf text eol=lf\n*.sh lf\n*.sh -lf' })).toBe(false);
    expect(lf('a.sh', { '.gitattributes': '*.sh lf\n[attr]lf text eol=lf' })).toBe(true);
    expect(lf('a.sh', { '.gitattributes': '[attr]n -text\n[attr]m text eol=lf\n[attr]p m n\n*.sh p' })).toBe(true);
    expect(lf('a.sh', { '.gitattributes': '[attr]m -text\n[attr]n m\n*.sh n\n*.sh !n' })).toBe(false);
    // A macro that is part of itself doesn't take the reader round forever: one is read before it is spread.
    expect(lf('a.sh', { '.gitattributes': '[attr]m n text\n[attr]n m -text\n*.sh m' })).toBe(false);
  });

  it('reads a macro only from the root file, as git does', () => {
    expect(lf('scripts/b.sh', { 'scripts/.gitattributes': '[attr]lf text eol=lf\n*.sh lf' })).toBe(false);
    expect(lf('scripts/b.sh', { '.gitattributes': '[attr]lf text eol=lf', 'scripts/.gitattributes': '*.sh lf' })).toBe(true);
  });

  it('passes over a negative pattern, as git does', () => {
    expect(lf('a.sh', { '.gitattributes': '!*.sh text eol=lf' })).toBe(false);
    expect(lf('a.sh', { '.gitattributes': '*.sh text eol=lf\n!*.sh eol=crlf' })).toBe(true);
  });

  it("folds letter case where the file system can't tell `A` from `a`", () => {
    const attributes = collectGitattributes([{ path: '.gitattributes', text: '*.SH text eol=lf' }]);
    expect(isLfProtected('a.sh', attributes, { ignoreCase: true })).toBe(true);
    expect(isLfProtected('a.sh', attributes, { ignoreCase: false })).toBe(false);
  });
});
