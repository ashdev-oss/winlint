import { compileBytePattern, readPattern, toBytes, type ByteMatcher, type PatternOptions } from './pattern.js';

interface Rule {
  negated: boolean;
  /** Written with a trailing slash, so it only applies to directories. */
  dirOnly: boolean;
  match: ByteMatcher;
}

function compile(pattern: string, options: PatternOptions): Rule | null {
  const read = readPattern(pattern);
  if (!read) return null;
  const match = compileBytePattern(read.pattern, options);
  return match ? { negated: read.negative, dirOnly: read.pattern.endsWith('/'), match } : null;
}

/** The patterns in a .gitignore file, without blank lines and comments. Spaces at the start of a line count, as in git. */
export function parseGitignore(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line !== '' && !line.startsWith('#'));
}

/**
 * Builds a predicate that reports whether a path is ignored. Patterns follow
 * gitignore syntax: `!` negates, a trailing slash means directories only, and a
 * pattern with a slash is anchored to the root. As in git, the last pattern that
 * matches decides, and nothing below an excluded folder is looked at, unless a
 * later pattern lets the folder back in.
 */
export function createIgnoreMatcher(
  patterns: readonly string[],
  options: PatternOptions = {},
): (path: string, isDirectory?: boolean) => boolean {
  const rules = patterns.map((pattern) => compile(pattern, options)).filter((rule): rule is Rule => rule !== null);
  // What was decided about each folder so far. Every file below one asks about it.
  const folders = new Map<string, boolean>();

  const excluded = (path: string, isDirectory: boolean): boolean => {
    // Every rule asks about the same path, so it is written out for all of them once.
    const bytes = toBytes(path, options);
    let ignored = false;
    for (const rule of rules) {
      if (rule.dirOnly && !isDirectory) continue;
      if (rule.match(bytes)) ignored = !rule.negated;
    }
    return ignored;
  };

  return (path, isDirectory = false): boolean => {
    if (excluded(path, isDirectory)) return true;
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      const folder = path.slice(0, slash);
      let ignored = folders.get(folder);
      if (ignored === undefined) {
        ignored = excluded(folder, true);
        folders.set(folder, ignored);
      }
      if (ignored) return true;
    }
    return false;
  };
}
