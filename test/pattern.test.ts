import { describe, expect, it } from 'vitest';
import { compileBytePattern, compilePattern, FOLDS_CASE, readPattern, toBytes } from '../src/pattern.js';

/** What a pattern matches on a disk that tells `A` from `a`, so that the answer is the same on every platform. Null when no path can match. */
const matches = (pattern: string, path: string): boolean | null => compilePattern(pattern, { ignoreCase: false })?.(path) ?? null;

describe('compilePattern', () => {
  it('anchors a pattern with a slash to the folder of its file', () => {
    expect(matches('/a.sh', 'a.sh')).toBe(true);
    expect(matches('/a.sh', 'scripts/a.sh')).toBe(false);
    expect(matches('/*.sh', 'deploy.sh')).toBe(true);
    expect(matches('/*.sh', 'scripts/deploy.sh')).toBe(false);
    expect(matches('scripts/*.sh', 'scripts/a.sh')).toBe(true);
    expect(matches('scripts/*.sh', 'scripts/deep/a.sh')).toBe(false);
    expect(matches('scripts/*.sh', 'tools/a.sh')).toBe(false);
  });

  it("matches a pattern without a slash against the file's name at any depth", () => {
    expect(matches('*.log', 'a.log')).toBe(true);
    expect(matches('*.log', 'deep/a.log')).toBe(true);
    expect(matches('*.log', 'a.logger')).toBe(false);
    expect(matches('a.sh', 'x/y/a.sh')).toBe(true);
    expect(matches('a.sh', 'x/y/b.sh')).toBe(false);
  });

  it("doesn't let a star cross a slash, and lets ** stand for folders", () => {
    expect(matches('src/*', 'src/a')).toBe(true);
    expect(matches('src/*', 'src/a/b')).toBe(false);
    expect(matches('src/**', 'src')).toBe(false);
    expect(matches('src/**', 'src/a')).toBe(true);
    expect(matches('src/**', 'src/a/b')).toBe(true);
    expect(matches('src/**/**', 'src')).toBe(false);
    expect(matches('src/**/**', 'src/a/b')).toBe(true);
    expect(matches('**/keep', 'keep')).toBe(true);
    expect(matches('**/keep', 'a/b/keep')).toBe(true);
    expect(matches('**/keep', 'a/keeper')).toBe(false);
    expect(matches('a/**/b', 'a/b')).toBe(true);
    expect(matches('a/**/b', 'a/x/y/b')).toBe(true);
    expect(matches('**/dist/**', 'a/dist/b/c')).toBe(true);
    expect(matches('**/dist/**', 'a/dist')).toBe(false);
  });

  it('reads a backslash as escaping whichever character follows, as git does', () => {
    expect(matches('a\\b.js', 'ab.js')).toBe(true);
    expect(matches('\\*.js', '*.js')).toBe(true);
    expect(matches('\\*.js', 'a.js')).toBe(false);
    expect(matches('\\[a\\].js', '[a].js')).toBe(true);
    expect(matches('\\[a\\].js', 'a.js')).toBe(false);
    expect(matches('\\a?', 'ab')).toBe(true);
  });

  it('reads `!` inside brackets as "anything but", as git does', () => {
    expect(matches('foo[!x]bar', 'foo-bar')).toBe(true);
    expect(matches('foo[!x]bar', 'fooxbar')).toBe(false);
    expect(matches('foo[^x]bar', 'foo-bar')).toBe(true);
    expect(matches('[!a-z]*.js', '12.js')).toBe(true);
    expect(matches('[!a-z]*.js', 'a12.js')).toBe(false);
    expect(matches('[]a].js', '].js')).toBe(true);
    expect(matches('[]a].js', 'a.js')).toBe(true);
    expect(matches('[[:digit:]]*.js', '12.js')).toBe(true);
    expect(matches('[[:digit:]]*.js', 'a12.js')).toBe(false);
  });

  it('reads braces and +(…) groups as ordinary characters, as git does', () => {
    expect(matches('*.{js,ts}', 'a.js')).toBe(false);
    expect(matches('*.{js,ts}', 'x.{js,ts}')).toBe(true);
    expect(matches('+(a|b).js', 'a.js')).toBe(false);
    expect(matches('+(a|b).js', '+(a|b).js')).toBe(true);
  });

  it('reads parentheses, a vertical bar and an exclamation mark as text, as git does', () => {
    expect(matches('(paren).js', '(paren).js')).toBe(true);
    expect(matches('(paren).js', 'paren.js')).toBe(false);
    expect(matches('(a|b).js', 'a.js')).toBe(false);
    expect(matches('(a|b).js', 'b.js')).toBe(false);
    expect(matches('src/x|y.js', 'y.js')).toBe(false);
    expect(matches('a|b.js', 'a|b.js')).toBe(true);
    expect(matches('\\!important.js', '!important.js')).toBe(true);
    expect(matches('\\!important.js', 'important.js')).toBe(false);
    expect(matches('x\\!y.js', 'xy.js')).toBe(false);
    expect(matches('a!b.js', 'a!b.js')).toBe(true);
  });

  it('does not turn adjacent literal backslash and pipe into regex alternation', () => {
    expect(matches('/\\\\|Ä*.*', 'Ä.js')).toBe(false);
    expect(matches('/\\\\|Ä*.*', '\\|Ä.js')).toBe(true);
    expect(matches('/\\\\|Ä*.*', 'deep/\\|Ä.js')).toBe(false);
  });

  it('keeps plus signs literal after bracket expressions and wildcards', () => {
    for (const pattern of ['/[ab]+??/', '/[ab]\\+??/']) {
      expect(matches(pattern, 'abc')).toBe(false);
      expect(matches(pattern, 'abbc')).toBe(false);
      expect(matches(pattern, 'a+bc')).toBe(true);
    }
    expect(matches('/[^][]+??/', 'src')).toBe(false);
    expect(matches('/[^][]+??/', 's+rc')).toBe(true);
    expect(matches('/?+??/', 'a+bc')).toBe(true);
    expect(matches('/?+??/', 'abc')).toBe(false);
  });

  it('reads a run of stars as git does: `**` where it stands for folders on its own, one `*` anywhere else', () => {
    expect(matches('***', 'src/a.js')).toBe(true);
    expect(matches('a/***/b', 'a/b')).toBe(true);
    expect(matches('a/***/b', 'a/x/b')).toBe(true);
    expect(matches('a***b', 'ab')).toBe(true);
    expect(matches('a***b', 'a/x/b')).toBe(false);
    expect(matches('a**/b', 'a/x/b')).toBe(false);
  });

  it("lets `**/**` take everything, where `abc/**` still leaves abc itself out", () => {
    expect(matches('**/**', 'a')).toBe(true);
    expect(matches('**/**', 'a/b/c')).toBe(true);
    expect(matches('abc/**/**', 'abc')).toBe(false);
    expect(matches('abc/****', 'abc')).toBe(false);
  });

  it('reads a bracket expression as git does: a backwards range meets its first byte, and a backslash escapes a byte', () => {
    expect(matches('[z-a].js', 'z.js')).toBe(true);
    expect(matches('[z-a].js', 'a.js')).toBe(false);
    expect(matches('[!z-a].js', 'a.js')).toBe(true);
    expect(matches('[a--z].js', 'a.js')).toBe(true);
    // The dash after a backwards range is that range's end, so a second one is needed for a dash of its own.
    expect(matches('[a--z].js', '-.js')).toBe(false);
    expect(matches('[a---z].js', '-.js')).toBe(true);
    expect(matches('[a--z].js', 'b.js')).toBe(false);
    expect(matches('[\\d].js', 'd.js')).toBe(true);
    expect(matches('[\\d].js', '5.js')).toBe(false);
    expect(matches('[\\n].js', 'n.js')).toBe(true);
    expect(matches('[a-\\]].js', 'a.js')).toBe(true);
    expect(matches('[]a].js', '].js')).toBe(true);
    expect(matches('[!]a].js', 'b.js')).toBe(true);
    expect(matches('[!]a].js', 'a.js')).toBe(false);
    expect(matches('[/]a.js', '/a.js')).toBe(false);
    expect(matches('a[.-0]b.js', 'a.b.js')).toBe(true);
    // The range covers the slash too, and a bracket expression never meets one.
    expect(matches('a[.-0]b.js', 'a/b.js')).toBe(false);
  });

  it('reads the named classes of a bracket expression as git does', () => {
    expect(matches('[[:alpha:]].js', 'a.js')).toBe(true);
    expect(matches('[[:alpha:]].js', '5.js')).toBe(false);
    expect(matches('[[:digit:]].js', '5.js')).toBe(true);
    expect(matches('[[:punct:]].js', '-.js')).toBe(true);
    expect(matches('[[:punct:]].js', '_.js')).toBe(true);
    expect(matches('[[:punct:]].js', 'a.js')).toBe(false);
    expect(matches('[[:space:]].js', ' .js')).toBe(true);
    expect(matches('[[:xdigit:]x].js', 'x.js')).toBe(true);
    // A dash after a class is an ordinary byte, and doesn't start a range.
    expect(matches('[[:digit:]-].js', '-.js')).toBe(true);
    expect(matches('[[:digit:]-].js', 'a.js')).toBe(false);
  });

  it("returns null for a bracket that never closes or names a class git doesn't know", () => {
    for (const dead of ['[', '[a', 'x[a-b', '[!', '[]', 'a[x.js', '[[:alpha:]', '[[:alpha:]y.js', '[a\\]', '[[:foo:]]', '[[:word:]]', '[[:ALPHA:]]', 'x[a[:b:].js', '[a[:b:]]']) {
      expect(compilePattern(dead, { ignoreCase: false }), JSON.stringify(dead)).toBeNull();
    }
  });

  it("reads `[:` without its closing colon as ordinary bytes, as git does", () => {
    expect(matches('[[:].js', '[.js')).toBe(true);
    expect(matches('[[:].js', ':.js')).toBe(true);
    expect(matches('[:].js', ':.js')).toBe(true);
    expect(matches('[:].js', 'a.js')).toBe(false);
    expect(matches('x[a[:]y.js', 'xay.js')).toBe(true);
    expect(matches('x[a[:]y.js', 'x[y.js')).toBe(true);
    expect(matches('x[a[:]y.js', 'xby.js')).toBe(false);
  });

  it('reads a pattern as bytes, as git does, so that `?` and a bracket meet one byte', () => {
    expect(matches('?.js', 'é.js')).toBe(false);
    expect(matches('[!a].js', 'é.js')).toBe(false);
    expect(matches('[é].js', 'é.js')).toBe(false);
    expect(matches('é.js', 'é.js')).toBe(true);
    expect(matches('é*.js', 'é.js')).toBe(true);
    expect(matches('*é.js', 'aé.js')).toBe(true);
  });

  it('returns null for a pattern that no path can match', () => {
    for (const dead of ['', '/', '//', '//x', 'a//b', './a.js', 'a\\', 'a/b\\', '\\', `${'x/'.repeat(3000)}y`]) {
      expect(compilePattern(dead, { ignoreCase: false }), JSON.stringify(dead)).toBeNull();
    }
    // A pattern is read up to a NUL byte, as C reads a string.
    expect(matches('abc\0def', 'abc')).toBe(true);
    expect(matches('abc\0def', 'abcdef')).toBe(false);
  });

  it('reads a doubled backslash as an escaped backslash, which a name on Linux or macOS can hold', () => {
    expect(matches('a\\\\b', 'a\\b')).toBe(true);
    expect(matches('a\\\\b', 'ab')).toBe(false);
  });

  it("folds letter case where the file system can't tell `A` from `a`", () => {
    expect(compilePattern('*.SH', { ignoreCase: true })!('a.sh')).toBe(true);
    expect(compilePattern('*.SH', { ignoreCase: false })!('a.sh')).toBe(false);
    // Left out, it follows the platform, as git does.
    expect(compilePattern('*.SH')!('a.sh')).toBe(FOLDS_CASE);
  });

  it('folds letter case the way git does: ASCII letters outside brackets and escapes only', () => {
    const folded = (pattern: string, path: string): boolean | null => compilePattern(pattern, { ignoreCase: true })?.(path) ?? null;
    expect(folded('[A-Z].js', 'a.js')).toBe(true);
    expect(folded('[a-z].js', 'A.js')).toBe(true);
    expect(folded('[[:upper:]].js', 'a.js')).toBe(true);
    expect(folded('[[:lower:]].js', 'A.js')).toBe(true);
    // Git compares the bytes of a bracket as written against a lowercased path, so a capital on its own meets nothing.
    expect(folded('[Q].js', 'Q.js')).toBe(false);
    expect(folded('[Q].js', 'q.js')).toBe(false);
    expect(folded('[!Q].js', 'Q.js')).toBe(true);
    expect(folded('[.Q].js', 'q.js')).toBe(false);
    expect(folded('[QQ]', 'q')).toBe(false);
    expect(folded('\\Q.js', 'Q.js')).toBe(false);
    // Only ASCII letters are folded, as in the C locale.
    expect(folded('é.js', 'É.js')).toBe(false);
  });

  it("declines a name too long for the number of stars in the pattern", () => {
    // The glob library's work grows as 2^stars times the length of the name, and it took minutes on a crafted pair.
    expect(matches('*a*a*z', 'aazaz')).toBe(true);
    expect(matches('*a*a*z', `${'a'.repeat(30)}z`)).toBe(true);
    expect(matches('*a*a*z', `${'a'.repeat(60)}z`)).toBe(false);
    expect(matches('*a*a*a*a*z', `${'a'.repeat(10)}z`)).toBe(true);
    expect(matches('*a*a*a*a*z', `${'a'.repeat(20)}z`)).toBe(false);
  });

  it('declines a path too deep for the number of ** in the pattern', () => {
    const pattern = '**/a/**/a/**/a/**/a/b';
    expect(matches(pattern, `${'a/'.repeat(4)}b`)).toBe(true);
    expect(matches(pattern, `${'a/'.repeat(50)}b`)).toBe(false);
  });
});

describe('toBytes', () => {
  it('writes a path as the bytes of its UTF-8 text, as git reads a pattern', () => {
    expect(toBytes('a/b/é.js', { ignoreCase: false })).toBe(`a/b/${String.fromCharCode(0xc3, 0xa9)}.js`);
    expect(toBytes('a/b.js', { ignoreCase: false })).toBe('a/b.js');
  });

  it('folds the letter case of ASCII letters where asked, and comes back as it is where that changes nothing', () => {
    expect(toBytes('Src/A-B.js', { ignoreCase: true })).toBe('src/a-b.js');
    expect(toBytes('src/a-b.js', { ignoreCase: true })).toBe('src/a-b.js');
    expect(toBytes('Ä.js', { ignoreCase: true })).toBe(toBytes('Ä.js', { ignoreCase: false }));
  });

  it('is what the matchers ask about, so that many can share it', () => {
    const path = 'Docs/README.md';
    const patterns = ['*.md', 'readme.*', 'docs/**', '[r]*.md', '[R]*.md'];
    for (const pattern of patterns) {
      expect(compileBytePattern(pattern, { ignoreCase: true })!(toBytes(path, { ignoreCase: true })), pattern).toBe(
        compilePattern(pattern, { ignoreCase: true })!(path),
      );
    }
  });
});

describe('readPattern', () => {
  it('reads the pattern and whether a leading ! negates it', () => {
    expect(readPattern('dist')).toEqual({ negative: false, pattern: 'dist' });
    expect(readPattern('!dist/')).toEqual({ negative: true, pattern: 'dist/' });
    expect(readPattern('\\!dist')).toEqual({ negative: false, pattern: '\\!dist' });
  });

  it('drops the spaces at the end, unless a backslash escapes one', () => {
    expect(readPattern('dist   ')).toEqual({ negative: false, pattern: 'dist' });
    expect(readPattern('a\\ ')).toEqual({ negative: false, pattern: 'a\\ ' });
    expect(readPattern('  a b ')).toEqual({ negative: false, pattern: '  a b' });
  });

  it('returns null when nothing is left', () => {
    for (const empty of ['', '   ', '!', '!   ']) expect(readPattern(empty)).toBeNull();
  });
});
