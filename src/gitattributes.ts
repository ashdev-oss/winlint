import { compileBytePattern, readPattern, toBytes, type PatternOptions } from './pattern.js';

export interface AttrLine {
  negative: boolean;
  pattern: string;
  attrs: string[];
}

/** Git reads an attribute as `name`, `-name`, `!name` or `name=value`. Its name is made of letters, digits, `_`, `.` and `-`. */
const ATTRIBUTE = /^(-|!)?([A-Za-z0-9_.][A-Za-z0-9_.-]*)(=\S*)?$/;
const MACRO = /^\[attr\]([A-Za-z0-9_.][A-Za-z0-9_.-]*)$/;
/** Git's built-in macro: `binary` stands for `-text -diff`. */
const BINARY = ['-text', '-diff'];

/** Reads a pattern in C-style quotes, such as `"a b\tc"`, and the text that follows it. Null when the quote never closes. */
function unquote(text: string): { pattern: string; rest: string } | null {
  let pattern = '';
  for (let i = 1; i < text.length; i++) {
    const char = text[i]!;
    if (char === '"') return { pattern, rest: text.slice(i + 1) };
    if (char === '\\') {
      const next = text[++i];
      if (next === undefined) break;
      pattern += next === 't' ? '\t' : next === 'n' ? '\n' : next === 'r' ? '\r' : next;
    } else {
      pattern += char;
    }
  }
  return null;
}

export function parseGitattributes(text: string): AttrLine[] {
  const lines: AttrLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const quoted = line.startsWith('"') ? unquote(line) : null;
    const unquoted = quoted ?? (() => {
      const end = line.search(/\s/);
      return end === -1 ? { pattern: line, rest: '' } : { pattern: line.slice(0, end), rest: line.slice(end) };
    })();
    const attrs = unquoted.rest.split(/\s+/).filter(Boolean);
    // A quote that never closes, or an attribute git can't read such as `# comment` after the real ones, loses the whole line.
    if ((line.startsWith('"') && quoted === null) || !attrs.every((attr) => ATTRIBUTE.test(attr))) continue;
    const read = readPattern(unquoted.pattern);
    if (!read) continue;
    lines.push({ negative: read.negative, pattern: read.pattern, attrs });
  }
  return lines;
}

/**
 * The .gitattributes files of a repository, keyed by the directory they apply
 * to ('' for the root's own) and ordered from the root down, so that a nearer
 * file can override a further one, as in git.
 */
export type AttributeFiles = ReadonlyMap<string, AttrLine[]>;

const FILE_NAME = '.gitattributes';

export function collectGitattributes(files: readonly { path: string; text: string }[]): AttributeFiles {
  const byDepth = [...files].sort((a, b) => a.path.length - b.path.length);
  return new Map(byDepth.map((file) => [file.path.slice(0, file.path.length - FILE_NAME.length), parseGitattributes(file.text)]));
}

/** The state an attribute is in, as in gitattributes(5): 'set', 'unset', 'unspecified', or its value. */
type State = string;

/** Reads one attribute into its name and its state. */
function readAttribute(attr: string): { name: string; state: State } | null {
  const [, mark = '', name = '', value = ''] = ATTRIBUTE.exec(attr) ?? [];
  if (!name) return null;
  return {
    name,
    state: mark === '-' ? 'unset' : mark === '!' ? 'unspecified' : value ? value.slice(1) : 'set',
  };
}

/**
 * Reports whether the attributes keep a file's line endings untouched on Windows, either by
 * switching off text conversion or by fixing the line endings to LF.
 *
 * The attributes are read the way git reads them. Each attribute takes the state of the last
 * line that sets it, not of the last line that matches. That goes for a macro as well: it
 * spreads its own attributes only where it is set, as if they were written on that line, so
 * they win over the lines above it and lose to the lines below.
 */
export function isLfProtected(file: string, attributes: AttributeFiles, options: PatternOptions = {}): boolean {
  const macros = new Map<string, readonly string[]>([['binary', BINARY]]);
  const matched: AttrLine[] = [];

  for (const [directory, lines] of attributes) {
    // As in git, a file only applies to the paths under it. Their path is written out once for all of its lines.
    if (directory !== '' && !file.startsWith(directory)) continue;
    const relative = toBytes(directory === '' ? file : file.slice(directory.length), options);
    for (const line of lines) {
      // Git reads a macro only from the root's own file, and ignores a negative pattern.
      const macro = MACRO.exec(line.pattern);
      if (macro) {
        if (directory === '') macros.set(macro[1]!, line.attrs);
      } else if (!line.negative && compileBytePattern(line.pattern, options)?.(relative)) {
        matched.push(line);
      }
    }
  }

  // What each attribute ends up as.
  const states = new Map<string, State>();
  const read = (attrs: readonly string[]): void => {
    // Git reads a line's attributes from the last to the first.
    for (let i = attrs.length - 1; i >= 0; i--) {
      const attribute = readAttribute(attrs[i]!);
      if (!attribute) continue;
      // The first value met is the one from the last line that sets the attribute, because the lines are read backwards below.
      if (states.has(attribute.name)) continue;
      states.set(attribute.name, attribute.state);
      if (attribute.state === 'set') read(macros.get(attribute.name) ?? []);
    }
  };
  // The files are ordered from the root down, so reading backwards is reading from the last line to the first.
  for (let i = matched.length - 1; i >= 0; i--) read(matched[i]!.attrs);

  // With Git for Windows' defaults, a text file comes out with CRLF unless conversion is off or the file is told to end in LF.
  return states.get('text') === 'unset' || states.get('eol') === 'lf';
}
