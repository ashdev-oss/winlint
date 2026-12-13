import picomatch from 'picomatch';

export interface AttrLine {
  negative: boolean;
  pattern: string;
  attrs: string[];
}

type Matcher = (path: string) => boolean;

const cache = new Map<string, Matcher>();

/** Matches one .gitattributes pattern against the path it applies to. */
export function matchesAttribute(pattern: string, path: string): boolean {
  let matcher = cache.get(pattern);
  if (!matcher) {
    matcher = picomatch(pattern, { dot: true });
    cache.set(pattern, matcher);
  }
  return matcher(path);
}

export function parseGitattributes(text: string): AttrLine[] {
  const lines: AttrLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const [pattern = '', ...attrs] = line.split(/\s+/);
    const negative = pattern.startsWith('!');
    lines.push({ negative, pattern: negative ? pattern.slice(1) : pattern, attrs });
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

/**
 * Reports whether the attributes keep a file's line endings untouched on every
 * platform, either by forcing LF or by switching off text conversion.
 */
export function isLfProtected(file: string, attributes: AttributeFiles): boolean {
  let protectedBy: string | null = null;

  for (const [directory, lines] of attributes) {
    // As in git, a file only applies to the paths under it.
    if (directory !== '' && !file.startsWith(directory)) continue;
    const relative = directory === '' ? file : file.slice(directory.length);
    const basename = relative.slice(relative.lastIndexOf('/') + 1);

    // Git lets later lines override earlier ones, so the last relevant match wins.
    for (const line of lines) {
      const relevant = line.attrs.filter(
        (attr) => attr === 'text' || attr === '-text' || attr === 'binary' || attr.startsWith('text=') || attr.startsWith('eol='),
      );
      if (line.negative || relevant.length === 0 || line.pattern.startsWith('[attr]')) continue;
      // As in gitignore, a pattern with a slash is anchored to the file's directory and the others match the file name.
      const pattern = line.pattern.replace(/^\//, '');
      if (!matchesAttribute(pattern, pattern.includes('/') ? relative : basename)) continue;
      const safe = relevant.some((attr) => attr === '-text' || attr === 'binary' || attr === 'eol=lf');
      protectedBy = safe ? line.pattern : null;
    }
  }
  return protectedBy !== null;
}
