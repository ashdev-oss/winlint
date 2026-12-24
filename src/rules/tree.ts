import { clip, diagnostic } from '../diagnostic.js';
import { isLfProtected, type AttributeFiles } from '../gitattributes.js';
import type { Diagnostic, FileEntry } from '../types.js';

export interface TreeOptions {
  maxPathLength: number;
  /** Every .gitattributes in the repository, by directory. Empty when there are none. */
  attributes: AttributeFiles;
}

const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\..*)?$/i;
const FORBIDDEN_CHARS = /[<>:"|?*\\\u0000-\u001f]/;

/** The longest name that NTFS, ext4 and APFS all take. */
const LONGEST_NAME = 255;

/** Describes why Windows can't create one segment of a path, or returns null if it can. */
export function invalidSegment(segment: string): string | null {
  if (FORBIDDEN_CHARS.test(segment)) return 'contains a character Windows forbids in file names (< > : " | ? *, backslash, or control characters)';
  if (/[. ]$/.test(segment)) return 'ends with a dot or a space, which Windows strips from file names';
  if (RESERVED_NAME.test(segment)) return 'is a reserved device name on Windows';
  if (segment.length > LONGEST_NAME) return `has ${segment.length} characters, and no file system takes a name longer than ${LONGEST_NAME}`;
  return null;
}

export function checkTree(files: readonly FileEntry[], options: TreeOptions): Diagnostic[] {
  return [
    ...checkCaseCollisions(files),
    ...checkFilenames(files, options.maxPathLength),
    ...checkSymlinks(files),
    ...checkShellScripts(files, options.attributes),
  ];
}

function checkCaseCollisions(files: readonly FileEntry[]): Diagnostic[] {
  const groups = new Map<string, FileEntry[]>();
  for (const file of files) {
    // The whole path counts: `Utils/a.js` and `utils/a.js` also end up as one file.
    const key = file.path.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(file);
    else groups.set(key, [file]);
  }

  const diagnostics: Diagnostic[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const paths = group.map((file) => file.path).sort();
    const names = paths.map((path) => `\`${path}\``);
    const lost = paths.length === 2 ? 'one is lost' : 'all but one are lost';
    const message =
      paths.length === 2
        ? `${names[0]} differs from ${names[1]} only by letter case. Windows and macOS checkouts can hold only one of them, so ${lost} on checkout.`
        : `${names.join(', ')} differ only by letter case. Windows and macOS checkouts can hold only one of them, so ${lost} on checkout.`;
    diagnostics.push(
      diagnostic('case-collision', message, { file: paths[0]! }, {
        suggestion: 'Rename the files so that they differ by more than case.',
        evidence: paths.join('  |  '),
      }),
    );
  }

  // A file can also be in the way of a folder that differs from it only by letter case: `docs` and `Docs/a.md`.
  const byKey = new Map(files.map((file) => [file.path.toLowerCase(), file.path]));
  const reported = new Set<string>();
  for (const file of files) {
    for (let slash = file.path.indexOf('/'); slash !== -1; slash = file.path.indexOf('/', slash + 1)) {
      const folder = file.path.slice(0, slash);
      const inTheWay = byKey.get(folder.toLowerCase());
      if (inTheWay === undefined || inTheWay === folder) continue;
      const pair = [inTheWay, folder].sort().join('\n');
      if (reported.has(pair)) continue;
      reported.add(pair);
      diagnostics.push(
        diagnostic(
          'case-collision',
          `\`${inTheWay}\` differs from the folder \`${folder}\` only by letter case. Windows and macOS checkouts can hold either the file or the folder, not both, so \`${folder}\` can't be created on checkout.`,
          { file: inTheWay },
          { suggestion: 'Rename the file or the folder so that they differ by more than case.', evidence: `${inTheWay}  |  ${folder}/` },
        ),
      );
    }
  }
  // Distinct spelling of a directory is a portability problem even if its child names differ.
  const directorySpellings = new Map<string, Map<string, string>>();
  for (const file of files) {
    for (let slash = file.path.indexOf('/'); slash !== -1; slash = file.path.indexOf('/', slash + 1)) {
      const prefix = file.path.slice(0, slash);
      const key = prefix.toLowerCase();
      const variants = directorySpellings.get(key) ?? new Map<string, string>();
      if (!variants.has(prefix)) variants.set(prefix, file.path);
      directorySpellings.set(key, variants);
    }
  }
  for (const variants of directorySpellings.values()) {
    const names = [...variants.keys()].sort();
    if (names.length < 2) continue;
    // A child collision is already enough to identify this problem; avoid redundant diagnostics.
    const prior = diagnostics.some(d => d.evidence?.split('  |  ').some(p => names.some(name => p.startsWith(name + '/'))) &&
      names.every(name => d.evidence?.split('  |  ').some(p => p.startsWith(name + '/'))));
    if (prior) continue;
    diagnostics.push(diagnostic('directory-case-merge',
      `Directory spellings ${names.map(name => '\x60' + name + '\x60').join(', ')} differ only by case. A case-insensitive checkout merges them.`,
      { file: variants.get(names[0]!)! },
      { suggestion: 'Choose one spelling consistently for the directory and its imports.', evidence: names.join('  |  ') }));
  }
  return diagnostics;
}

function checkFilenames(files: readonly FileEntry[], maxPathLength: number): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const file of files) {
    const invalid = file.path.split('/').find((segment) => invalidSegment(segment) !== null);
    if (invalid !== undefined) {
      diagnostics.push(
        diagnostic(
          'invalid-filename',
          // A name that is too long to quote: it is cut, and its length is given by the reason.
          `\`${file.path}\` can't be checked out on Windows: "${clip(invalid, 40)}" ${invalidSegment(invalid)}.`,
          { file: file.path },
          {
            suggestion:
              'Rename the file or directory. Test fixtures that need such names belong behind an ignore pattern.',
          },
        ),
      );
      continue;
    }
    if (file.path.length > maxPathLength) {
      diagnostics.push(
        diagnostic(
          'long-path',
          `\`${file.path}\` is ${file.path.length} characters long. Windows limits paths to 260 characters including the drive and the checkout folder, so this file can fail to check out.`,
          { file: file.path },
          { suggestion: 'Shorten the path, or tell Windows users to run "git config core.longpaths true".' },
        ),
      );
    }
  }
  return diagnostics;
}

function checkSymlinks(files: readonly FileEntry[]): Diagnostic[] {
  return files
    .filter((file) => file.mode === '120000')
    .map((file) =>
      diagnostic(
        'symlink',
        `\`${file.path}\` is a symlink. Without Developer Mode or admin rights, Git checks it out on Windows as a plain text file holding the target path.`,
        { file: file.path },
        { suggestion: 'Avoid symlinks in the repository, or tell Windows users to turn on Developer Mode before they clone: Git decides then whether it can create symlinks.' },
      ),
    );
}

function checkShellScripts(files: readonly FileEntry[], attributes: AttributeFiles): Diagnostic[] {
  return files
    .filter((file) => file.path.endsWith('.sh'))
    .filter((file) => !isLfProtected(file.path, attributes))
    .map((file) =>
      diagnostic(
        'crlf-shell-script',
        `"${file.path}" isn't forced to LF by .gitattributes. Git on Windows defaults to core.autocrlf=true, so the file is checked out with CRLF line endings and Git Bash fails on it.`,
        { file: file.path },
        { suggestion: 'Add "*.sh text eol=lf" to .gitattributes.' },
      ),
    );
}
