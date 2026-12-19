import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { withoutByteOrderMark } from './json.js';
import { createIgnoreMatcher, parseGitignore } from './ignore.js';
import type { FileEntry, FileSource } from './types.js';

const run = promisify(execFile);
const SKIPPED_DIRS = new Set(['node_modules', '.git']);

function reader(root: string): FileSource['readFile'] {
  return (file) =>
    readFile(path.join(root, file), 'utf8').then(
      (text) => withoutByteOrderMark(text),
      () => null,
    );
}

/** Lists the files in git's index, or returns null when the directory isn't a git repository. */
export async function gitFileSource(root: string): Promise<FileSource | null> {
  let stdout: string;
  try {
    const result = await run('git', ['ls-files', '--stage', '-z'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      windowsHide: true,
    });
    stdout = String(result.stdout);
  } catch {
    return null;
  }
  // An empty index usually means "nothing staged yet", so let the walk take over.
  if (stdout.trim() === '') return null;

  const files: FileEntry[] = [];
  const settled = new Set<string>();
  // A file that is in the middle of a merge conflict is listed once per side, at stages 1 to 3.
  const conflicted = new Map<string, FileEntry>();
  for (const record of stdout.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab === -1) continue;
    const [mode = '', , stage = '0'] = record.slice(0, tab).split(' ');
    const file: FileEntry = { path: record.slice(tab + 1), mode };
    if (stage === '0') {
      files.push(file);
      settled.add(file.path);
    } else {
      conflicted.set(file.path, file);
    }
  }
  // Only the settled form is a file. One that has no settled form yet is still looked at, once.
  for (const [path, file] of conflicted) {
    if (!settled.has(path)) files.push(file);
  }
  return { kind: 'git', files, readFile: reader(root) };
}

/**
 * The root of the git repository around `folder`, or null outside a repository. It is written the
 * way `folder` is: git prints the full form of a path, while `folder` may have been given through
 * a symbolic link or one of Windows' short names, so the root is found by walking up from it.
 */
export async function repositoryRoot(folder: string): Promise<string | null> {
  try {
    const result = await run('git', ['rev-parse', '--show-toplevel'], { cwd: folder, encoding: 'utf8', windowsHide: true });
    const below = path.relative(await realpath(path.resolve(result.stdout.trim())), await realpath(folder));
    if (path.isAbsolute(below) || below === '..' || below.startsWith(`..${path.sep}`)) return null;
    return path.resolve(folder, ...Array(below === '' ? 0 : below.split(path.sep).length).fill('..'));
  } catch {
    return null;
  }
}

/**
 * Lists the files on disk, skipping node_modules, .git and whatever the root
 * .gitignore excludes.
 */
export async function walkFileSource(root: string): Promise<FileSource> {
  const files: FileEntry[] = [];
  const gitignore = await readFile(path.join(root, '.gitignore'), 'utf8').catch(() => null);
  const isIgnored = createIgnoreMatcher(gitignore === null ? [] : parseGitignore(gitignore));

  const visit = async (relative: string): Promise<void> => {
    // A folder that can't be listed is skipped. Windows has several, such as junctions into system folders.
    const entries = await readdir(relative ? path.join(root, relative) : root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!isIgnored(child, true)) await visit(child);
      } else if (!isIgnored(child)) {
        files.push({ path: child, mode: entry.isSymbolicLink() ? '120000' : '100644' });
      }
    }
  };
  await visit('');

  return { kind: 'filesystem', files, readFile: reader(root) };
}

export async function loadFileSource(root: string): Promise<FileSource> {
  return (await gitFileSource(root)) ?? walkFileSource(root);
}

/** Reports whether the path exists and is a directory, through a junction or symbolic link too. */
export async function isDirectory(directory: string): Promise<boolean> {
  try {
    return (await stat(directory)).isDirectory();
  } catch {
    return false;
  }
}
