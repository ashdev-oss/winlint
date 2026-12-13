import type { RuleId } from './types.js';

export type CommandKind = 'posix' | 'missing-on-windows' | 'windows';

export interface CommandInfo {
  /** Omit for commands that exist on Windows but behave differently there. */
  kind?: CommandKind;
  fix: string;
  /** For commands without a kind: true when these arguments are the ones that break on Windows. `quoted` says which arguments were quoted. */
  check?: (args: readonly string[], quoted: readonly boolean[]) => boolean;
  /** Why those arguments break on Windows. */
  note?: string;
}

export interface CommandProblem {
  rule: RuleId;
  message: string;
  suggestion: string;
}

const NODE = 'Move this step into a Node script.';
const SHX = (name: string) => `Use "shx ${name}" (npm package shx) or the matching Node fs API.`;
const hasFlag =
  (...flags: string[]) =>
  (args: readonly string[]) =>
    args.some((arg) => flags.includes(arg));

function group(kind: CommandKind, fixes: Record<string, string>): [string, CommandInfo][] {
  return Object.entries(fixes).map(([name, fix]) => [name, { kind, fix }]);
}

const POSIX_ONLY: Record<string, string> = {
  rm: 'Use "rimraf <path>", "shx rm <path>" or fs.rmSync(path, { recursive: true, force: true }).',
  cp: 'Use "cpy-cli", "shx cp" or fs.cpSync().',
  mv: 'Use "shx mv" or fs.renameSync().',
  ln: 'Use fs.symlinkSync() and pass "junction" as the type on Windows.',
  chmod: 'Drop it (Windows has no permission bits) or use "shx chmod".',
  chown: 'Drop it; Windows has no chown.',
  touch: 'Use "shx touch" or fs.writeFileSync(path, "").',
  cat: SHX('cat'),
  head: SHX('head'),
  tail: SHX('tail'),
  sed: SHX('sed'),
  awk: NODE,
  grep: SHX('grep'),
  egrep: SHX('grep'),
  fgrep: SHX('grep'),
  which: 'Use the "which" npm package.',
  xargs: NODE,
  tr: NODE,
  cut: NODE,
  wc: NODE,
  printf: 'Use "echo" or a Node script (console.log).',
  mktemp: 'Use fs.mkdtempSync(path.join(os.tmpdir(), "prefix-")).',
  readlink: 'Use fs.readlinkSync().',
  realpath: 'Use fs.realpathSync().',
  dirname: "Use Node's path.dirname().",
  basename: "Use Node's path.basename().",
  export: 'Use "cross-env FOO=bar <command>".',
  env: 'Use "cross-env FOO=bar <command>".',
  sudo: 'An npm script should never need root; document the prerequisite instead.',
  open: 'Use the "open" npm package.',
  'xdg-open': 'Use the "open" npm package.',
  sh: 'Port the logic to Node, or document Git Bash or WSL as a requirement.',
  bash: 'Port the logic to Node, or document Git Bash or WSL as a requirement.',
  zsh: 'Port the logic to Node, or document Git Bash or WSL as a requirement.',
  dash: 'Port the logic to Node, or document Git Bash or WSL as a requirement.',
  ksh: 'Port the logic to Node, or document Git Bash or WSL as a requirement.',
  source: 'Port the logic to Node.',
  sleep: 'Use a Node script with setTimeout, or the "wait-on" package.',
  lsof: NODE,
  fuser: NODE,
  pkill: NODE,
  pgrep: NODE,
  kill: NODE,
  ps: NODE,
  uname: NODE,
  nproc: NODE,
  seq: NODE,
  tee: NODE,
  yes: NODE,
  diff: NODE,
  patch: NODE,
  gzip: 'Use "tar" (built into Windows 10 1803+) or a Node compression library.',
  gunzip: 'Use "tar" (built into Windows 10 1803+) or a Node compression library.',
  bzip2: 'Use "tar" (built into Windows 10 1803+) or a Node compression library.',
  xz: 'Use "tar" (built into Windows 10 1803+) or a Node compression library.',
  md5sum: "Use Node's crypto module.",
  sha1sum: "Use Node's crypto module.",
  sha256sum: "Use Node's crypto module.",
  shasum: "Use Node's crypto module.",
  stat: 'Use fs.statSync().',
  df: NODE,
  du: 'Use fs.readdirSync() with fs.statSync(), or a Node disk-usage package.',
  free: NODE,
  ls: 'Use fs.readdirSync().',
  pwd: 'Use process.cwd().',
  cygpath: 'Avoid Git-Bash-only tools in scripts that other people run.',
  brew: 'Document how to install prerequisites on each platform in the README.',
  'apt-get': 'Document how to install prerequisites on each platform in the README.',
  apt: 'Document how to install prerequisites on each platform in the README.',
  yum: 'Document how to install prerequisites on each platform in the README.',
  dnf: 'Document how to install prerequisites on each platform in the README.',
  pacman: 'Document how to install prerequisites on each platform in the README.',
  snap: 'Document how to install prerequisites on each platform in the README.',
  defaults: NODE,
  say: NODE,
  pbcopy: NODE,
  pbpaste: NODE,
  osascript: NODE,
  launchctl: NODE,
  sw_vers: NODE,
  ifconfig: NODE,
};

const MISSING_ON_WINDOWS: Record<string, string> = {
  make: 'Turn the target into an npm script.',
  gmake: 'Turn the target into an npm script.',
  wget: 'Use "curl", which is built into Windows 10 1803+.',
  zip: 'Use "tar" (built into Windows 10 1803+) or a Node zip library.',
  unzip: 'Use "tar" (built into Windows 10 1803+) or a Node zip library.',
  python: 'Document it as a prerequisite; on Windows "python" may just open the Microsoft Store.',
  python3: 'Document it as a prerequisite; on Windows "python" may just open the Microsoft Store.',
  pip: 'Document it as a prerequisite; on Windows "python" may just open the Microsoft Store.',
  pip3: 'Document it as a prerequisite; on Windows "python" may just open the Microsoft Store.',
};

const WINDOWS_ONLY: Record<string, string> = {
  start: 'Use the "open" npm package.',
  cmd: NODE,
  powershell: 'Use "pwsh" (available on every platform) if PowerShell is really needed.',
  del: 'Use "rimraf <path>", "shx rm <path>" or fs.rmSync(path, { recursive: true, force: true }).',
  erase: 'Use "rimraf <path>", "shx rm <path>" or fs.rmSync(path, { recursive: true, force: true }).',
  copy: 'Use "cpy-cli", "shx cp" or fs.cpSync().',
  move: 'Use "shx mv" or fs.renameSync().',
  ren: 'Use "shx mv" or fs.renameSync().',
  xcopy: 'Use "cpy-cli", "shx cp" or fs.cpSync().',
  robocopy: 'Use "cpy-cli", "shx cp" or fs.cpSync().',
  taskkill: NODE,
  tasklist: NODE,
  where: 'Use the "which" npm package.',
  type: 'Use "shx cat" or fs.readFileSync().',
  cls: NODE,
  ipconfig: NODE,
  notepad: NODE,
  msbuild: 'Document it as a prerequisite.',
  winget: 'Document how to install prerequisites on each platform in the README.',
  choco: 'Document how to install prerequisites on each platform in the README.',
  scoop: 'Document how to install prerequisites on each platform in the README.',
  call: 'Use "npm run <script>" to call another script.',
  pause: NODE,
  choice: NODE,
  forfiles: 'Use a glob library (fast-glob, globby) or the Node fs API.',
  icacls: NODE,
};

/** Commands that npm installs as ".cmd" shims on Windows. */
export const NPM_SHIMS = new Set(['npm', 'npx', 'yarn', 'pnpm', 'corepack']);

export const COMMANDS: ReadonlyMap<string, CommandInfo> = new Map<string, CommandInfo>([
  ...group('posix', POSIX_ONLY),
  ...group('missing-on-windows', MISSING_ON_WINDOWS),
  ...group('windows', WINDOWS_ONLY),
  [
    'find',
    {
      fix: 'Use a glob library (fast-glob, globby) or the Node fs API.',
      note: 'Windows ships a different "find" (a text-search tool), so POSIX "find" arguments fail there.',
      // Windows "find" takes a quoted string first, as in find "text" file.txt. Without arguments to
      // go on, there is nothing to say.
      check: (args, quoted) => args.length > 0 && !(quoted[0] === true && !args.some((arg) => arg.startsWith('-'))),
    },
  ],
  [
    'mkdir',
    {
      fix: 'Use "mkdirp" or fs.mkdirSync(path, { recursive: true }).',
      note: '"mkdir -p" has no equivalent in cmd.exe.',
      check: hasFlag('-p', '--parents'),
    },
  ],
  [
    'rmdir',
    {
      fix: 'Use fs.rmSync(path, { recursive: true, force: true }).',
      note: '"rmdir -p" has no equivalent in cmd.exe.',
      check: hasFlag('-p', '--parents'),
    },
  ],
  [
    'timeout',
    {
      fix: 'Implement the time limit in Node.',
      note: 'Windows "timeout" is a pause command; the coreutils "timeout" runs a command with a time limit.',
      check: (args) => /^\d+(\.\d+)?[smhd]?$/.test(args[0] ?? ''),
    },
  ],
  [
    'date',
    {
      fix: 'Format dates in Node instead.',
      note: 'Windows "date" doesn\'t accept a +"format" argument.',
      check: (args) => args.some((arg) => arg.startsWith('+')),
    },
  ],
  [
    'echo',
    {
      fix: 'Drop the flag; cmd.exe prints it literally.',
      note: 'cmd.exe doesn\'t support "echo -n" or "echo -e".',
      check: (args) => /^-[neE]+$/.test(args[0] ?? ''),
    },
  ],
]);

const KIND_RULE: Record<CommandKind, RuleId> = {
  posix: 'posix-command',
  'missing-on-windows': 'missing-on-windows',
  windows: 'windows-command',
};

/** Reports how a bare command name (with its arguments) misbehaves on another platform. */
export function commandProblem(
  command: string,
  args: readonly string[],
  where: string,
  quoted: readonly boolean[] = [],
): CommandProblem | null {
  const normalized = command.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  const lower = base.toLowerCase();

  if (/\.(sh|bash)$/.test(lower)) {
    return {
      rule: 'shell-script',
      message: `"${base}" is a POSIX shell script, and Windows has no POSIX shell by default.`,
      suggestion: 'Port the script to Node, or document Git Bash or WSL as a requirement.',
    };
  }
  if (/\.(cmd|bat)$/.test(lower)) {
    return {
      rule: 'windows-script',
      message: `"${base}" is a Windows batch file, so it can't run on macOS or Linux.`,
      suggestion: 'Move the logic into a Node script.',
    };
  }
  if (/\.ps1$/.test(lower)) {
    return {
      rule: 'windows-script',
      message: `"${base}" is a PowerShell script, which isn't preinstalled on macOS or Linux.`,
      suggestion: 'Move the logic into a Node script, or document pwsh as a requirement.',
    };
  }
  // A path such as scripts/build or ./tools/x: the platform resolves it, so we can't tell.
  if (normalized !== base) return null;

  const info = COMMANDS.get(lower);
  if (!info) return null;

  if (info.kind) {
    const message =
      info.kind === 'posix'
        ? `\`${command}\` doesn't exist on Windows, where ${where}.`
        : info.kind === 'windows'
          ? `\`${command}\` only exists on Windows, so this step fails on macOS and Linux.`
          : `\`${command}\` isn't installed on Windows by default, so this step fails there unless it's installed.`;
    return { rule: KIND_RULE[info.kind], message, suggestion: info.fix };
  }
  if (info.check?.(args, quoted)) {
    return { rule: 'differs-on-windows', message: info.note ?? `"${command}" behaves differently on Windows.`, suggestion: info.fix };
  }
  return null;
}

export function isPosixShell(name: string): boolean {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? name;
  return /^(?:sh|bash|dash|zsh|ksh|ash)(?:\.exe)?$/.test(base);
}
