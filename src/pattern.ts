import picomatch from 'picomatch';

/** Reports whether a path matches. The path is written relative to the folder of the file the pattern comes from. */
export type PathMatcher = (path: string) => boolean;
/** Reports whether a path matches, when the path is written the way `toBytes` writes it. */
export type ByteMatcher = (bytes: string) => boolean;

export interface PatternOptions {
  /**
   * Folds letter case the way git does where the file system can't tell `A` from `a`: on Windows,
   * and on macOS unless the disk was formatted to tell them apart. Left out, it follows this platform.
   */
  ignoreCase?: boolean;
}

export const FOLDS_CASE = process.platform === 'win32' || process.platform === 'darwin';

/**
 * Drops the spaces at the end of a pattern. Git ignores them, unless a backslash escapes one.
 * Counted from the end: a regular expression for it walks a long run of spaces once per character.
 */
function withoutTrailingSpaces(pattern: string): string {
  let end = pattern.length;
  while (end > 0 && pattern[end - 1] === ' ' && pattern[end - 2] !== '\\') end--;
  return pattern.slice(0, end);
}

/** Reads the pattern out of a line of a .gitignore or .gitattributes file. A leading `!` negates it. Null when nothing is left. */
export function readPattern(line: string): { negative: boolean; pattern: string } | null {
  const body = withoutTrailingSpaces(line);
  if (body === '' || body === '!') return null;
  return body.startsWith('!') ? { negative: true, pattern: body.slice(1) } : { negative: false, pattern: body };
}

/** How much work a pattern may cost the glob library: stars inside one name, and `**` standing for folders. */
interface Cost {
  stars: number;
  globs: number;
}

// The glob library matches by backtracking. Its work grows with 2^stars times the length of the
// name, and with 2^(**) times the depth of the path. Measured with picomatch 4.0.7: a name of 60
// characters under 4 stars, of 30 under 5, and a path 40 deep under 4 `**` each took about 30 ms.
// One step beyond took seconds, and a few more took minutes. Past these limits the pattern is
// taken not to match. That works in the open, as a rule: a pattern that would leave a file out
// doesn't, so the file is looked at. Only a pattern that would let a file back in can then keep it out.
const NAME_BUDGET = 480;
const DEPTH_BUDGET = 640;
const LONGEST_PATH = 4096;

function tooCostly(cost: Cost, name: string): boolean {
  if (cost.stars < 2 && cost.globs === 0) return false;
  let longest = 0;
  let depth = 1;
  let length = 0;
  for (const char of name) {
    if (char === '/') {
      longest = Math.max(longest, length);
      length = 0;
      depth++;
    } else {
      length++;
    }
  }
  if (length > longest) longest = length;
  return (cost.stars > 1 && longest * 2 ** cost.stars > NAME_BUDGET) || (cost.globs > 0 && depth * 2 ** cost.globs > DEPTH_BUDGET);
}

function costOf(body: string): Cost {
  const cost: Cost = { stars: 0, globs: 0 };
  for (const segment of body.split('/')) {
    if (segment === '**') cost.globs++;
    else {
      let stars = 0;
      for (let i = 0; i < segment.length; i++) {
        if (segment[i] === '\\') i++;
        else if (segment[i] === '*') stars++;
      }
      cost.stars = Math.max(cost.stars, stars);
    }
  }
  return cost;
}

/** The byte at `index` of a pattern written as bytes, and 0 past the end, as C reads a string. */
function byteAt(text: string, index: number): number {
  return index < text.length ? text.charCodeAt(index) : 0;
}

/**
 * What the glob library reads as syntax where git reads text. Use singleton byte classes
 * for these literal characters rather than mixing backslash escapes with glob syntax.
 * Unescaped, only the second group is text to git: the others are its wildcards.
 */
const ESCAPED = new Set([...'*?[]\\()!|+"'].map((char) => char.charCodeAt(0)));
const TEXT = new Set([...'()!|+"'].map((char) => char.charCodeAt(0)));

/** The named classes git knows inside a bracket expression, as ranges of bytes. */
const NAMED: ReadonlyMap<string, readonly (readonly [number, number])[]> = new Map([
  ['alnum', [[0x30, 0x39], [0x41, 0x5a], [0x61, 0x7a]]],
  ['alpha', [[0x41, 0x5a], [0x61, 0x7a]]],
  ['blank', [[0x09, 0x09], [0x20, 0x20]]],
  ['cntrl', [[0x00, 0x1f], [0x7f, 0x7f]]],
  ['digit', [[0x30, 0x39]]],
  ['graph', [[0x21, 0x7e]]],
  ['lower', [[0x61, 0x7a]]],
  ['print', [[0x20, 0x7e]]],
  ['punct', [[0x21, 0x2f], [0x3a, 0x40], [0x5b, 0x60], [0x7b, 0x7e]]],
  ['space', [[0x09, 0x0d], [0x20, 0x20]]],
  ['upper', [[0x41, 0x5a]]],
  ['xdigit', [[0x30, 0x39], [0x41, 0x46], [0x61, 0x66]]],
]);

const hex = (code: number): string => `\\x${code.toString(16).padStart(2, '0')}`;

function addRange(set: Uint8Array, from: number, to: number, fold: boolean): void {
  for (let code = from; code <= to; code++) set[code] = 1;
  // Where git folds letter case it also meets a lowercase letter whose uppercase form is in the range,
  // so that `[A-Z]` meets `a`. A pattern's own letters inside brackets stay as written.
  if (!fold) return;
  for (let code = Math.max(from + 0x20, 0x61); code <= Math.min(to + 0x20, 0x7a); code++) set[code] = 1;
}

/** Writes the bytes a bracket expression meets as the character class the glob library hands on unchanged. */
function classOf(set: Uint8Array, negated: boolean): string {
  // A bracket expression never meets a slash, whichever way it is written.
  set[0x2f /* / */] = negated ? 1 : 0;
  let text = negated ? '[^' : '[';
  let start = -1;
  for (let code = 0; code <= 256; code++) {
    const inside = code < 256 && set[code] === 1;
    if (inside && start === -1) start = code;
    if (!inside && start !== -1) {
      text += start === code - 1 ? hex(start) : `${hex(start)}-${hex(code - 1)}`;
      start = -1;
    }
  }
  // An empty class is text to the glob library, and no byte is outside every byte.
  if (text === '[') return '[^\\x00-\\xff]';
  return `${text}]`;
}

/**
 * Reads the bracket expression that opens at `open` in a pattern written as bytes, the way git's
 * own matcher does, and tells where it closes and which bytes it meets. A backslash escapes the
 * byte after it; a dash makes a range from the byte before it unless that is a range's end, a
 * named class or nothing; `]` closes the expression unless it comes first. Null when no path can
 * match: git gives up on a bracket that never closes, or that names a class it doesn't know.
 */
function readBracket(pattern: string, open: number, fold: boolean): { close: number; text: string } | null {
  const set = new Uint8Array(256);
  let i = open + 1;
  const negated = pattern[i] === '!' || pattern[i] === '^';
  if (negated) i++;
  let previous = 0;
  let code = byteAt(pattern, i);
  for (;;) {
    if (code === 0) return null;
    if (code === 0x5c /* \ */) {
      code = byteAt(pattern, ++i);
      if (code === 0) return null;
      set[code] = 1;
    } else if (code === 0x2d /* - */ && previous !== 0 && byteAt(pattern, i + 1) !== 0 && byteAt(pattern, i + 1) !== 0x5d /* ] */) {
      code = byteAt(pattern, ++i);
      if (code === 0x5c /* \ */) {
        code = byteAt(pattern, ++i);
        if (code === 0) return null;
      }
      // A range written backwards, as in `[z-a]`, meets its first byte only: the one before the dash.
      if (previous <= code) addRange(set, previous, code, fold);
      code = 0;
    } else if (code === 0x5b /* [ */ && byteAt(pattern, i + 1) === 0x3a /* : */) {
      const close = pattern.indexOf(']', i + 2);
      if (close === -1) return null;
      // A name ends at the colon before the closing bracket, as in `[:alpha:]`.
      const named = pattern[close - 1] === ':' && close > i + 3;
      const ranges = named ? NAMED.get(pattern.slice(i + 2, close - 1)) : undefined;
      if (ranges) {
        for (const [from, to] of ranges) addRange(set, from, to, fold);
        i = close;
        code = 0;
      } else if (named) return null;
      // Without a closing colon, as in `[[:]`, the bracket is an ordinary byte.
      else set[0x5b] = 1;
    } else set[code] = 1;
    previous = code;
    code = byteAt(pattern, ++i);
    if (code === 0x5d /* ] */) return { close: i, text: classOf(set, negated) };
  }
}

/**
 * Rewrites a pattern as git reads it into one the glob library reads the same way. Git reads a
 * pattern as bytes, with the letter case of ASCII letters outside brackets and escapes folded
 * where the file system can't tell `A` from `a`. A backslash escapes whichever byte follows it.
 * Parentheses, a vertical bar, a plus, a leading `!` and a quote are syntax to the library and text to
 * git. A bracket expression is rebuilt from the bytes it meets, because the library reads `\d`
 * and a backwards range inside one differently. Null when no path can match.
 */
function asGlob(pattern: string, fold: boolean): string | null {
  let glob = '';
  for (let i = 0; i < pattern.length; i++) {
    let code = pattern.charCodeAt(i);
    if (code === 0x5c /* \ */) {
      code = byteAt(pattern, ++i);
      if (code === 0) return null;
      glob += ESCAPED.has(code) ? '[' + hex(code) + ']' : pattern[i];
      continue;
    }
    if (code === 0x2a /* * */) {
      let end = i;
      while (byteAt(pattern, end + 1) === 0x2a) end++;
      // A run of stars stands for folders on its own, at the start of the pattern or after a slash
      // and before one or the end, as one `**` in git. Anywhere else it is one `*`, however long.
      const atEnd = end + 1 === pattern.length;
      const followedBySlash = byteAt(pattern, end + 1) === 0x2f || (byteAt(pattern, end + 1) === 0x5c && byteAt(pattern, end + 2) === 0x2f);
      glob += end > i && (i === 0 || byteAt(pattern, i - 1) === 0x2f) && (atEnd || followedBySlash) ? '**' : '*';
      i = end;
      continue;
    }
    if (code === 0x5b /* [ */) {
      const bracket = readBracket(pattern, i, fold);
      if (!bracket) return null;
      glob += bracket.text;
      i = bracket.close;
      continue;
    }
    if (fold && code >= 0x41 && code <= 0x5a) code += 0x20;
    glob += TEXT.has(code) ? '[' + hex(code) + ']' : String.fromCharCode(code);
  }
  return glob;
}

function build(pattern: string, fold: boolean): ByteMatcher | null {
  // Git reads a pattern up to a NUL byte, as C reads a string.
  const end = pattern.indexOf('\0');
  if (end !== -1) pattern = pattern.slice(0, end);
  // A slash at the end only says "folders only", so it doesn't anchor the pattern.
  const anchored = pattern.slice(0, -1).includes('/');
  const body = pattern.replace(/^\//, '').replace(/\/$/, '');
  // Git reads `./x` and a lone `/` literally, and no path is written that way. Nor is a path
  // written with two slashes in a row, or with a second one after the one the pattern starts with.
  if (body === '' || body.startsWith('./') || body.startsWith('/') || body.includes('//')) return null;
  // Longer than any path a Unix system accepts. The glob library builds a regular expression from
  // the pattern, and past a few tens of thousands of characters that fails outright.
  if (body.length > LONGEST_PATH) return null;

  const bytes = bytesOf(body);
  // Git's patterns have no braces and no `+(a|b)` groups: it reads both as ordinary characters.
  // The library's matcher function takes a path for a match when its text equals the pattern's,
  // and by default it reads a bracket expression as its own text as well. So the regular
  // expression is built here and asked directly.
  const options = { dot: true, nobrace: true, noext: true, literalBrackets: false };
  const glob = asGlob(bytes, fold);
  if (glob === null || glob === '') return null;
  const regex = picomatch.makeRe(glob, options);
  // `abc/**` covers what's inside abc. The glob takes abc itself too; git doesn't. It goes for
  // `**/**` as well, which in git is a `**` of its own before another, and so takes everything.
  const inside = glob.replace(/(?:\/\*\*)+$/, '');
  const folderItself = inside !== glob && inside !== '' && inside !== '**' ? picomatch.makeRe(inside, options) : null;
  const cost = costOf(glob);

  return (path) => {
    const name = anchored ? path : path.slice(path.lastIndexOf('/') + 1);
    return !tooCostly(cost, name) && folderItself?.test(name) !== true && regex.test(name);
  };
}

/** A path's bytes: its UTF-8 text, read one byte to a character. A path of ASCII characters comes back as it is. */
function bytesOf(text: string): string {
  return /[^\x00-\x7f]/.test(text) ? Buffer.from(text, 'utf8').toString('latin1') : text;
}

/** Folds the letter case of ASCII letters, the only ones git folds: it lowercases with the C locale. */
function foldBytes(bytes: string): string {
  return bytes.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 0x20));
}

/**
 * Writes a path the way patterns are read, so that every matcher can ask about it: as the bytes
 * of its UTF-8 text, with the letter case of ASCII letters folded where git folds it. A path
 * comes back as it is where that changes nothing.
 */
export function toBytes(path: string, options: PatternOptions = {}): string {
  return options.ignoreCase ?? FOLDS_CASE ? foldBytes(bytesOf(path)) : bytesOf(path);
}

const cache = new Map<string, ByteMatcher | null>();

/**
 * Compiles a pattern written the way git writes them in .gitignore and .gitattributes: `*`, `?`
 * and `[...]` never cross a slash, `**` stands for any number of folders, a backslash escapes the
 * next byte, and a pattern with a slash is anchored to its folder while one without matches the
 * file's name at any depth. It asks about paths written the way `toBytes` writes them, which is
 * worth doing once where many patterns ask. Returns null for a pattern that no path can match.
 */
export function compileBytePattern(pattern: string, options: PatternOptions = {}): ByteMatcher | null {
  const fold = options.ignoreCase ?? FOLDS_CASE;
  const key = `${fold ? 'i' : 's'}${pattern}`;
  let matcher = cache.get(key);
  if (matcher === undefined) {
    matcher = build(pattern, fold);
    cache.set(key, matcher);
  }
  return matcher;
}

/** As `compileBytePattern`, for a path as it is written. It writes the path over for every call. */
export function compilePattern(pattern: string, options: PatternOptions = {}): PathMatcher | null {
  const matcher = compileBytePattern(pattern, options);
  return matcher && ((path) => matcher(toBytes(path, options)));
}
