import type { RuleId, RuleLevel, Severity } from './types.js';

export type RuleArea = 'shell' | 'tree' | 'source' | 'ci';

export interface RuleMeta {
  id: RuleId;
  severity: Severity;
  area: RuleArea;
  description: string;
  fix: string;
}

export const RULES: readonly RuleMeta[] = [
  {
    id: 'posix-command',
    severity: 'error',
    area: 'shell',
    description: "A command that doesn't exist on Windows (rm, cp, bash, sed…)",
    fix: 'Use a Node-based replacement such as rimraf, shx or cross-env',
  },
  {
    id: 'missing-on-windows',
    severity: 'warning',
    area: 'shell',
    description: "A tool that isn't installed on Windows by default (make, wget, zip, python…)",
    fix: 'Document it as a prerequisite, or use a built-in alternative',
  },
  {
    id: 'differs-on-windows',
    severity: 'error',
    area: 'shell',
    description: 'A command that exists on Windows but takes different arguments (find, mkdir -p, timeout…)',
    fix: 'Use a Node API or a glob library instead',
  },
  {
    id: 'windows-command',
    severity: 'error',
    area: 'shell',
    description: 'A command, or shell syntax, that only exists on Windows (del, start, cmd, taskkill, `if exist`, `for %i in`…)',
    fix: 'Use a cross-platform equivalent such as the open package',
  },
  {
    id: 'shell-script',
    severity: 'error',
    area: 'shell',
    description: "Runs a POSIX shell script (.sh), which Windows can't execute",
    fix: 'Port the script to Node, or document Git Bash or WSL as a requirement',
  },
  {
    id: 'windows-script',
    severity: 'error',
    area: 'shell',
    description: 'Runs a Windows-only script (.cmd, .bat, .ps1)',
    fix: 'Move the logic into a Node script',
  },
  {
    id: 'slash-command',
    severity: 'error',
    area: 'shell',
    description: 'A command called through a path with forward slashes (./scripts/build, node_modules/.bin/tsc), which cmd.exe cannot run',
    fix: 'Call a tool npm installs by its name, and run a script with node',
  },
  {
    id: 'inline-env',
    severity: 'error',
    area: 'shell',
    description: "VAR=value command syntax, which cmd.exe doesn't understand",
    fix: 'Prefix the command with cross-env',
  },
  {
    id: 'shell-substitution',
    severity: 'error',
    area: 'shell',
    description: 'Command substitution: $(...) or backticks',
    fix: 'Move the logic into a Node script',
  },
  {
    id: 'shell-variable',
    severity: 'error',
    area: 'shell',
    description: '$VAR references, which cmd.exe doesn\'t expand',
    fix: 'Use cross-env-shell, or pass the value from a Node script',
  },
  {
    id: 'windows-variable',
    severity: 'error',
    area: 'shell',
    description: '`%VAR%` references and `set X=Y`, which POSIX shells don\'t understand',
    fix: 'Write it as $VAR through cross-env-shell, or pass the value from a Node script',
  },
  {
    id: 'single-quotes',
    severity: 'warning',
    area: 'shell',
    description: 'Single quotes, which cmd.exe treats as ordinary characters',
    fix: 'Use double quotes',
  },
  {
    id: 'semicolon',
    severity: 'error',
    area: 'shell',
    description: '; used to separate commands, which cmd.exe doesn\'t support',
    fix: 'Join commands with &&, or split them into separate scripts',
  },
  {
    id: 'background-operator',
    severity: 'warning',
    area: 'shell',
    description: 'A single &, which backgrounds on macOS and Linux but runs commands in order on Windows',
    fix: 'Use npm-run-all (run-p) when commands must run in parallel',
  },
  {
    id: 'shell-construct',
    severity: 'error',
    area: 'shell',
    description: 'POSIX shell syntax: if, for, set -e, subshells, # comments, &> redirects',
    fix: 'Move the logic into a Node script',
  },
  {
    id: 'tilde-path',
    severity: 'error',
    area: 'shell',
    // winlint-disable-next-line posix-path
    description: '~/ paths, which cmd.exe doesn\'t expand',
    fix: "Pass an absolute path computed in Node (os.homedir())",
  },
  {
    id: 'redirect-dev-null',
    severity: 'error',
    area: 'shell',
    description: 'Redirects to /dev/null and other /dev paths',
    fix: 'Drop the redirect, or move the logic into a Node script',
  },
  {
    id: 'case-collision',
    severity: 'error',
    area: 'tree',
    description: 'Two tracked paths that differ only by letter case',
    fix: 'Rename one of them; Windows and macOS checkouts can hold only one',
  },
  {
    id: 'directory-case-merge',
    severity: 'warning',
    area: 'tree',
    description: 'Differently cased directory names merge on case-insensitive filesystems',
    fix: 'Choose one spelling consistently for the directory and imports',
  },
  {
    id: 'invalid-filename',
    severity: 'error',
    area: 'tree',
    description: 'A tracked file name Windows can\'t create: reserved device names, trailing dots or spaces, or < > : " | ? *',
    fix: 'Rename the file',
  },
  {
    id: 'long-path',
    severity: 'warning',
    area: 'tree',
    description: "A tracked path close to Windows' 260-character limit",
    fix: 'Shorten the path, or tell Windows users to enable long paths',
  },
  {
    id: 'symlink',
    severity: 'warning',
    area: 'tree',
    description: 'A tracked symlink, which Windows checks out as a plain text file without Developer Mode',
    fix: 'Avoid symlinks in the repository, or document the requirement',
  },
  {
    id: 'crlf-shell-script',
    severity: 'warning',
    area: 'tree',
    description: 'A .sh file that .gitattributes doesn\'t force to LF, so Windows checkouts can turn it into CRLF',
    fix: 'Add "*.sh text eol=lf" to .gitattributes',
  },
  {
    id: 'spawn-shell',
    severity: 'error',
    area: 'source',
    description: "spawn or execFile of sh, bash or zsh, which Windows doesn't have",
    fix: 'Run commands without a shell, or keep the call behind a process.platform check',
  },
  {
    id: 'spawn-cmd',
    severity: 'error',
    area: 'source',
    description: 'spawn or execFile of a tool npm installs (npm, tsc, eslint, node_modules/.bin/*) without shell: true, which fails on Windows',
    fix: 'Pass { shell: true } with one command string, or run the JavaScript entry point with process.execPath',
  },
  {
    id: 'posix-path',
    severity: 'warning',
    area: 'source',
    description: 'A hard-coded POSIX path such as /tmp or /usr/share, outside tests',
    fix: 'Use os.tmpdir() and the other os and path helpers',
  },
  {
    id: 'home-env',
    severity: 'warning',
    area: 'source',
    description: 'process.env.HOME, which is undefined on Windows',
    fix: 'Use os.homedir()',
  },
  {
    id: 'path-delimiter',
    severity: 'warning',
    area: 'source',
    description: "process.env.PATH split or joined with ':', which is wrong on Windows",
    fix: 'Use path.delimiter',
  },
  {
    id: 'symlink-type',
    severity: 'warning',
    area: 'source',
    description: 'fs.symlink() without a type argument; on Windows the type decides whether it needs admin rights',
    fix: 'Pass "junction" for directories or "file" for files',
  },
  {
    id: 'ci-windows',
    severity: 'info',
    area: 'ci',
    description: 'GitHub Actions workflows exist, but none runs on a Windows runner',
    fix: 'Add windows-latest to the CI matrix',
  },
];

const DEFAULT_SEVERITY = new Map<RuleId, Severity>(RULES.map((rule) => [rule.id, rule.severity]));
const RULE_IDS: readonly string[] = RULES.map((rule) => rule.id);

export function defaultSeverity(rule: RuleId): Severity {
  return DEFAULT_SEVERITY.get(rule) ?? 'warning';
}

export function isRuleId(value: string): value is RuleId {
  return RULE_IDS.includes(value);
}

const LEVELS: readonly string[] = ['error', 'warning', 'info', 'off'];

export function normalizeLevel(value: unknown): RuleLevel | null {
  return typeof value === 'string' && LEVELS.includes(value) ? (value as RuleLevel) : null;
}
