import { diagnostic } from '../diagnostic.js';
import { isLfProtected, type AttrLine } from '../gitattributes.js';
import type { Diagnostic, FileEntry } from '../types.js';

export interface TreeOptions {
  maxPathLength: number;
  /** The root .gitattributes, or null when the repository has none. */
  attributes: AttrLine[] | null;
}

const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\..*)?$/i;
const FORBIDDEN_CHARS = /[<>:"|?*\u0000-\u001f]/;

/** Describes why Windows can't create one segment of a path, or returns null if it can. */
export function invalidSegment(segment: string): string | null {
  if (FORBIDDEN_CHARS.test(segment)) return 'contains a character Windows forbids in file names (< > : " | ? *)';
  if (/[. ]$/.test(segment)) return 'ends with a dot or a space, which Windows strips from file names';
  if (RESERVED_NAME.test(segment)) return 'is a reserved device name on Windows';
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
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    const key = `${file.path.slice(0, file.path.length - name.length)}${name.toLowerCase()}`;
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
          `\`${file.path}\` can't be checked out on Windows: "${invalid}" ${invalidSegment(invalid)}.`,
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
        { suggestion: 'Avoid symlinks in the repository, or tell Windows users to enable Developer Mode.' },
      ),
    );
}

function checkShellScripts(files: readonly FileEntry[], attributes: AttrLine[] | null): Diagnostic[] {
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
