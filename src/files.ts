import { execFile } from 'node:child_process';
import { readdir, realpath, stat, lstat, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { invalidSegment } from './rules/tree.js';
import { createIgnoreMatcher, parseGitignore } from './ignore.js';
import type { CoverageIssue, FileEntry, FileRead, FileSource } from './types.js';

const run = promisify(execFile);
const SKIPPED_DIRS = new Set(['node_modules', '.git']);

export const MAX_INPUT_BYTES = 2 * 1024 * 1024;

/** Conservative containment: no symlink components beneath the explicitly selected root.
 * These checks are not a security boundary against concurrent malicious file-system changes.
 */
export async function readProjectFile(root: string, file: string): Promise<FileRead> {
  try {
    if (path.isAbsolute(file)) return { reason: 'unsafe-path' };
    // Git paths are slash-separated even on Windows. Never reinterpret a literal
    // backslash, an alternate stream name or a reserved device as another file.
    if (process.platform === 'win32' && file.split('/').some(segment => invalidSegment(segment) !== null)) return { reason: 'unsafe-path' };
    const base = await realpath(root);
    const target = path.resolve(base, file);
    const relative = path.relative(base, target);
    if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) return { reason: 'unsafe-path' };
    let current = base;
    const parts = relative.split(path.sep);
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]!);
      const entry = await lstat(current);
      if (entry.isSymbolicLink()) return { reason: 'unsafe-path' };
      if (i < parts.length - 1 && !entry.isDirectory()) return { reason: 'unsafe-path' };
      if (i === parts.length - 1 && !entry.isFile()) return { reason: 'unsafe-path' };
    }
    const resolved = await realpath(target);
    const within = path.relative(base, resolved);
    if (path.isAbsolute(within) || within === '..' || within.startsWith('..' + path.sep)) return { reason: 'unsafe-path' };
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile()) return { reason: 'unsafe-path' };
      if (info.size > MAX_INPUT_BYTES) return { reason: 'too-large' };
      // Use a bounded read even when a file grows after stat.
      const buffer = Buffer.alloc(info.size + 1);
      let used = 0;
      while (used < buffer.length) {
        const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used);
        if (!bytesRead) break;
        used += bytesRead;
      }
      if (used !== info.size) return { reason: used > MAX_INPUT_BYTES ? 'too-large' : 'unreadable' };
      try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, used)) }; }
      catch { return { reason: 'invalid-encoding' }; }
    } finally { await handle.close(); }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { reason: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : code === 'ELOOP' ? 'unsafe-path' : 'unreadable' };
  }
}

function reader(root: string) {
  const readFileChecked = (file: string) => readProjectFile(root, file);
  const readFile = async (file: string) => {
    const result = await readFileChecked(file);
    return 'text' in result ? result.text : null;
  };
  return { readFile, readFileChecked };
}

/** Lists the files in git's index, or returns null when the directory isn't a git repository. */
export async function gitFileSource(root: string): Promise<FileSource | null> {
  let stdout: string;
  try {
    const result = await run('git', ['-c', 'core.fsmonitor=false', 'ls-files', '--stage', '-z'], {
      cwd: root,
      encoding: 'buffer',
      maxBuffer: 256 * 1024 * 1024,
      windowsHide: true,
    });
    stdout = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdout);
  } catch {
    // Distinguish a real repository whose index cannot be listed from a loose folder.
    // The fallback may still provide useful findings, but it cannot certify inventory completeness.
    if (await repositoryRoot(root)) {
      const fallback = await walkFileSource(root);
      return { ...fallback, coverageIssues: [...(fallback.coverageIssues ?? []), { file: '.', reason: 'git-inventory-failed' }] };
    }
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
  return { kind: 'git', files, ...reader(root) };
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
  const coverageIssues: CoverageIssue[] = [];
  const gitignore = await readProjectFile(root, '.gitignore');
  if ('reason' in gitignore && gitignore.reason !== 'missing') coverageIssues.push({ file: '.gitignore', reason: gitignore.reason });
  const isIgnored = createIgnoreMatcher('text' in gitignore ? parseGitignore(gitignore.text) : []);

  const visit = async (relative: string): Promise<void> => {
    // A folder that can't be listed is skipped. Windows has several, such as junctions into system folders.
    const entries = await readdir(relative ? path.join(root, relative) : root, { withFileTypes: true }).catch(() => {
      coverageIssues.push({ file: relative || '.', reason: 'unlisted-directory' });
      return [];
    });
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

  return { kind: 'filesystem', files, ...reader(root), coverageIssues };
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
