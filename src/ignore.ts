import picomatch from 'picomatch';

type Matcher = (path: string) => boolean;

interface Rule {
  negated: boolean;
  /** Written with a trailing slash, so it only applies to directories. */
  dirOnly: boolean;
  match: Matcher;
}

const cache = new Map<string, Matcher>();

function glob(pattern: string): Matcher {
  let matcher = cache.get(pattern);
  if (!matcher) {
    matcher = picomatch(pattern, { dot: true });
    cache.set(pattern, matcher);
  }
  return matcher;
}

/** Compiles one pattern, written with gitignore syntax. */
function compile(pattern: string): Rule {
  let negated = false;
  let body = pattern.replace(/(?<!\\) +$/, '');
  if (body.startsWith('!')) {
    negated = true;
    body = body.slice(1);
  }
  // A trailing slash means "directories only" and doesn't count as a slash for anchoring.
  const dirOnly = body.endsWith('/');
  const anchored = body.replace(/\/$/, '').includes('/');
  body = body.replace(/\/$/, '').replace(/^\//, '');

  // `src/**` means everything inside src. Unlike in a plain glob, that is not src itself, so a
  // later `!src/keep.js` can still re-include a file.
  const inner = body.replace(/\/\*\*$/, '');
  const stem = inner === body ? body : `${inner}/*`;
  const candidates = anchored ? [stem, `${stem}/**`] : [`**/${stem}`, `**/${stem}/**`];
  const matchers = candidates.map(glob);
  return { negated, dirOnly, match: (path) => matchers.some((matcher) => matcher(path)) };
}

/** The patterns in a .gitignore file, without blank lines and comments. */
export function parseGitignore(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/**
 * Builds a predicate that reports whether a path is ignored. Patterns follow
 * gitignore syntax: `!` negates, a trailing slash means directories only, and
 * a pattern with a slash is anchored to the root. A path under an ignored
 * directory counts as ignored, as in git.
 */
export function createIgnoreMatcher(patterns: readonly string[]): (path: string, isDirectory?: boolean) => boolean {
  const rules = patterns.map(compile);

  const ignoredHere = (path: string, isDirectory: boolean): boolean => {
    let ignored = false;
    for (const rule of rules) {
      if (rule.dirOnly && !isDirectory) continue;
      if (rule.match(path)) ignored = !rule.negated;
    }
    return ignored;
  };

  return (path, isDirectory = false): boolean => {
    if (ignoredHere(path, isDirectory)) return true;
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      if (ignoredHere(path.slice(0, slash), true)) return true;
    }
    return false;
  };
}
