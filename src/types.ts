/** How serious a finding is. `info` findings never fail the run. */
export type Severity = 'error' | 'warning' | 'info';

export type RuleLevel = Severity | 'off';

export type RuleId =
  // Shell commands, in npm scripts and in strings handed to child_process
  | 'posix-command'
  | 'missing-on-windows'
  | 'differs-on-windows'
  | 'windows-command'
  | 'shell-script'
  | 'windows-script'
  | 'slash-command'
  | 'inline-env'
  | 'shell-substitution'
  | 'shell-variable'
  | 'windows-variable'
  | 'single-quotes'
  | 'semicolon'
  | 'background-operator'
  | 'shell-construct'
  | 'tilde-path'
  | 'redirect-dev-null'
  // The repository's file list
  | 'case-collision'
  | 'directory-case-merge'
  | 'invalid-filename'
  | 'long-path'
  | 'symlink'
  | 'crlf-shell-script'
  // JavaScript and TypeScript source
  | 'spawn-shell'
  | 'spawn-cmd'
  | 'posix-path'
  | 'home-env'
  | 'path-delimiter'
  | 'symlink-type'
  // Continuous integration
  | 'ci-windows';

export interface Location {
  /** Path relative to the project root, with forward slashes. */
  file: string;
  /** 1-based. */
  line?: number;
  /** 1-based. */
  column?: number;
  /** Name of the npm script, when the finding is in a package.json script. */
  script?: string;
}

export interface Diagnostic {
  rule: RuleId;
  severity: Severity;
  message: string;
  suggestion?: string;
  /** The offending text. */
  evidence?: string;
  location: Location;
}

export interface FileEntry {
  /** Path relative to the root, with forward slashes. */
  path: string;
  /** Git mode: 100644, 100755, 120000 (symlink) or 160000 (submodule). Empty when unknown. */
  mode: string;
}

/** Why a file (or a directory) could not be fully inspected. */
export type CoverageReason = 'unreadable' | 'unsafe-path' | 'too-large' | 'parse-failure' | 'invalid-json' | 'invalid-encoding' | 'unlisted-directory' | 'custom-script-shell' | 'git-inventory-failed';
export interface CoverageIssue { file: string; reason: CoverageReason }
export type FileRead = { text: string } | { reason: 'missing' | 'unreadable' | 'unsafe-path' | 'too-large' | 'invalid-encoding' };
export interface ScanCoverage { issues: CoverageIssue[]; excluded: number }

export interface FileSource {
  kind: 'git' | 'filesystem' | 'custom';
  files: FileEntry[];
  /** Returns the file's text, or null when it can't be read. */
  readFile(path: string): Promise<string | null>;
  /** Optional detailed status for integrations; built-in sources provide it. */
  readFileChecked?(path: string): Promise<FileRead>;
  coverageIssues?: CoverageIssue[];
}

export type RuleOverrides = Partial<Record<RuleId, RuleLevel>>;

export interface LintOptions {
  /** Path to a config file. Defaults to .winlintrc.json in the root, then to the "winlint" key of package.json. */
  configPath?: string;
  /** Globs of files to skip. Merged with the config file. */
  ignore?: string[];
  /** Rule levels. Merged over the config file. */
  rules?: RuleOverrides;
  /** Flag tracked paths longer than this many characters. Defaults to 200. */
  maxPathLength?: number;
  /** Where the file list and contents come from. Defaults to git, falling back to a directory walk. */
  source?: FileSource;
}

export interface LintResult {
  root: string;
  /** The root of the git repository that holds the linted folder, when it lies inside one. */
  repository: string | null;
  sourceKind: FileSource['kind'];
  /** Number of files whose content was inspected. */
  filesChecked: number;
  /** Files in the file list that exist but couldn't be read, for example because a permission is missing. */
  unreadable: number;
  diagnostics: Diagnostic[];
  counts: Record<Severity, number>;
  /** Coverage of files in the selected scope, not proof of absence of all platform bugs. */
  coverage: ScanCoverage;
  baseline?: { suppressed: number };
}
