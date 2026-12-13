import { clip } from './diagnostic.js';
import { commandProblem } from './commands.js';
import type { RuleId } from './types.js';

export interface Word {
  /** The text with its quotes removed. */
  value: string;
  raw: string;
  /** Written with single or double quotes. */
  quoted: boolean;
  singleQuoted: boolean;
  hasSubstitution: boolean;
  hasVariable: boolean;
  hasWindowsVariable: boolean;
}

export interface Redirect {
  op: string;
  target: string;
}

export type Token =
  | ({ type: 'word'; start: number } & Word)
  | { type: 'redirect' | 'operator' | 'comment'; value: string; start: number };

export interface SimpleCommand {
  words: Word[];
  redirects: Redirect[];
  /** The command's own text, trimmed. */
  raw: string;
  /** The operator that ended it: '', '&&', '||', '|', ';', '&', '(', ')' or a newline. */
  terminator: string;
}

export interface ParsedScript {
  commands: SimpleCommand[];
  substitutions: number;
  semicolons: number;
  /** Line breaks that have another command after them. */
  newlines: number;
  backgrounds: number;
  bashRedirects: number;
  comments: number;
  subshells: number;
}

export interface ShellContext {
  /** Explains which shell runs the command on Windows, e.g. "npm runs this script in cmd.exe". */
  where: string;
  /** True when a wrapper such as cross-env-shell already deals with quoting and environment variables. */
  lenient?: boolean;
}

export interface ShellFinding {
  rule: RuleId;
  message: string;
  suggestion?: string;
  evidence: string;
}

const OPERATOR_CHARS = new Set(['&', '|', ';', '(', ')', '<', '>', '\n']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Commands that only run another command. The first three are in the command table. */
const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'command', 'time', 'exec', 'builtin']);
const SHELL_KEYWORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'for',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  'function',
  '[[',
  '[',
  'test',
  'declare',
  'local',
  'trap',
  'wait',
  'return',
  'shift',
]);
const CROSS_ENV = new Set(['cross-env', 'cross-env-shell']);
const RUNNERS = new Set(['npx', 'npm', 'yarn', 'pnpm']);

function isSpace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\r';
}

/** Returns the index just past the parenthesis that closes the one at `open`. */
function skipBalanced(script: string, open: number): number {
  let depth = 0;
  for (let i = open; i < script.length; i++) {
    const char = script[i]!;
    if (char === "'" || char === '"') {
      const close = script.indexOf(char, i + 1);
      i = close === -1 ? script.length : close;
    } else if (char === '(') {
      depth++;
    } else if (char === ')' && --depth === 0) {
      return i + 1;
    }
  }
  return script.length;
}

/** Returns the index just past the variable reference that starts with the `$` at `dollar`. */
function skipVariable(script: string, dollar: number): number {
  const next = script[dollar + 1];
  if (next === undefined) return dollar + 1;
  if (next === '{') {
    const close = script.indexOf('}', dollar + 2);
    return close === -1 ? script.length : close + 1;
  }
  if (/[A-Za-z_]/.test(next)) {
    let i = dollar + 2;
    while (i < script.length && /[A-Za-z0-9_]/.test(script[i]!)) i++;
    return i;
  }
  return dollar + 2;
}

/** Whether the `$` at `dollar` starts a variable or a special parameter, rather than being an ordinary character. */
function startsVariable(script: string, dollar: number): boolean {
  const next = script[dollar + 1];
  return next !== undefined && /[A-Za-z0-9_{(@*#?!-]/.test(next);
}

function readWord(script: string, start: number): Token & { type: 'word' } {
  const length = script.length;
  let i = start;
  let value = '';
  let singleQuoted = false;
  let doubleQuoted = false;
  let hasSubstitution = false;
  let hasVariable = false;
  let hasWindowsVariable = false;

  while (i < length) {
    const char = script[i]!;
    if (isSpace(char) || OPERATOR_CHARS.has(char)) break;

    if (char === "'") {
      const close = script.indexOf("'", i + 1);
      singleQuoted = true;
      value += script.slice(i + 1, close === -1 ? length : close);
      i = close === -1 ? length : close + 1;
    } else if (char === '"') {
      doubleQuoted = true;
      i++;
      while (i < length && script[i] !== '"') {
        const inner = script[i]!;
        if (inner === '\\' && i + 1 < length) {
          value += script[i + 1]!;
          i += 2;
        } else if (inner === '`') {
          const close = script.indexOf('`', i + 1);
          hasSubstitution = true;
          value += '…';
          i = close === -1 ? length : close + 1;
        } else if (inner === '$' && script[i + 1] === '(') {
          i = skipBalanced(script, i + 1);
          hasSubstitution = true;
          value += '…';
        } else if (inner === '$' && startsVariable(script, i)) {
          i = skipVariable(script, i);
          hasVariable = true;
          value += '…';
        } else {
          value += inner;
          i++;
        }
      }
      if (i < length) i++;
    } else if (char === '`') {
      const close = script.indexOf('`', i + 1);
      hasSubstitution = true;
      value += script.slice(i + 1, close === -1 ? length : close);
      i = close === -1 ? length : close + 1;
    } else if (char === '$' && script[i + 1] === '(') {
      i = skipBalanced(script, i + 1);
      hasSubstitution = true;
      value += '…';
    } else if (char === '$' && startsVariable(script, i)) {
      i = skipVariable(script, i);
      hasVariable = true;
      value += '…';
    } else if (char === '\\' && i + 1 < length) {
      value += script[i + 1]!;
      i += 2;
    } else if (char === '%') {
      const close = script.indexOf('%', i + 1);
      const body = close === -1 ? '' : script.slice(i + 1, close);
      // %VAR% holds a name. Anything else between two %, such as printf's %s or a date's %Y, is ordinary text.
      if (/^\w+$/.test(body) && /[A-Za-z]/.test(body)) {
        hasWindowsVariable = true;
        value += script.slice(i, close + 1);
        i = close + 1;
      } else {
        value += char;
        i++;
      }
    } else {
      value += char;
      i++;
    }
  }

  return { type: 'word', value, raw: script.slice(start, i), start, quoted: singleQuoted || doubleQuoted, singleQuoted, hasSubstitution, hasVariable, hasWindowsVariable };
}

/** Matches a redirection such as >, >>, 2>, 2>&1, < or the bash-only &> at the given index. */
function matchRedirect(script: string, index: number): string | null {
  const match = /^(?:\d*(?:>&|<&|>>|>|<)\d*|&>>?)/.exec(script.slice(index, index + 5));
  return match ? match[0] : null;
}

export function tokenize(script: string): Token[] {
  const tokens: Token[] = [];
  const length = script.length;
  let i = 0;

  while (i < length) {
    const char = script[i]!;
    if (isSpace(char)) {
      i++;
    } else if (char === '\\' && script[i + 1] === '\n') {
      i += 2;
    } else if (char === '#') {
      let end = i;
      while (end < length && script[end] !== '\n') end++;
      tokens.push({ type: 'comment', value: script.slice(i, end), start: i });
      i = end;
    } else {
      const redirect = matchRedirect(script, i);
      if (redirect) {
        tokens.push({ type: 'redirect', value: redirect, start: i });
        i += redirect.length;
      } else if (OPERATOR_CHARS.has(char)) {
        const value =
          char === '&' && script[i + 1] === '&' ? '&&' : char === '|' && script[i + 1] === '|' ? '||' : char;
        tokens.push({ type: 'operator', value, start: i });
        i += value.length;
      } else {
        const word = readWord(script, i);
        tokens.push(word);
        i += word.raw.length;
      }
    }
  }

  return tokens;
}

export function parseScript(script: string): ParsedScript {
  const tokens = tokenize(script);
  const parsed: ParsedScript = {
    commands: [],
    substitutions: 0,
    semicolons: 0,
    newlines: 0,
    backgrounds: 0,
    bashRedirects: 0,
    comments: 0,
    subshells: 0,
  };
  let words: Word[] = [];
  let redirects: Redirect[] = [];
  let start = -1;
  let pendingNewlines = 0;

  const flush = (end: number, terminator: string): void => {
    if (start === -1) return;
    parsed.commands.push({ words, redirects, raw: script.slice(start, end).trim(), terminator });
    words = [];
    redirects = [];
    start = -1;
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.type === 'word' || token.type === 'redirect') {
      // A line break matters only when another command follows it.
      parsed.newlines += pendingNewlines;
      pendingNewlines = 0;
      if (start === -1) start = token.start;
      if (token.type === 'word') {
        if (token.hasSubstitution) parsed.substitutions++;
        words.push(token);
      } else {
        if (token.value.startsWith('&') || /^\d*>&$/.test(token.value)) parsed.bashRedirects++;
        const target = tokens[i + 1];
        redirects.push({ op: token.value, target: target && target.type === 'word' ? target.value : '' });
        if (target && target.type === 'word') i++;
      }
    } else if (token.type === 'comment') {
      parsed.comments++;
    } else {
      if (token.value === '(') parsed.subshells++;
      if (token.value === ';') parsed.semicolons++;
      if (token.value === '\n') pendingNewlines++;
      if (token.value === '&') parsed.backgrounds++;
      flush(token.start, token.value);
    }
  }
  flush(script.length, '');

  return parsed;
}

type Push = (rule: RuleId, message: string, suggestion: string, evidence: string) => void;

function analyzeCommand(command: SimpleCommand, context: ShellContext, push: Push): void {
  const words = command.words;
  const lenient = context.lenient === true;
  const peek = (offset: number): string => words[offset]?.value ?? '';
  // The command's arguments, which some commands only misbehave with when unquoted.
  const argsOf = (index: number): { args: string[]; quoted: boolean[] } => ({
    args: words.slice(index + 1).map((word) => word.value),
    quoted: words.slice(index + 1).map((word) => word.quoted),
  });
  let i = 0;
  let envHandled = lenient;

  for (;;) {
    const value = peek(i);
    if (WRAPPERS.has(value)) {
      const { args, quoted } = argsOf(i);
      const problem = commandProblem(value, args, context.where, quoted);
      if (problem) push(problem.rule, problem.message, problem.suggestion, command.raw);
      if (value === 'time') {
        push(
          'shell-construct',
          'Prefixing a command with `time` is shell syntax that cmd.exe lacks. Its own `time` asks for a new time to be typed, so the command never runs.',
          'Drop `time`, or time the step in a Node script.',
          command.raw,
        );
      }
      if (value === 'env') envHandled = true;
      i++;
    } else if (CROSS_ENV.has(value)) {
      i++;
      if (value === 'cross-env') {
        envHandled = true;
        continue;
      }
      // cross-env-shell takes the rest as one shell string that it quotes itself.
      const inner = words.slice(i).map((word) => word.value).join(' ');
      for (const finding of analyzeScript(inner, { where: context.where, lenient: true })) {
        push(finding.rule, finding.message, finding.suggestion ?? '', command.raw);
      }
      return;
    } else if (RUNNERS.has(value) && CROSS_ENV.has(peek(i + 1))) {
      // "npx cross-env …": the next turn of the loop handles cross-env.
      i++;
    } else {
      break;
    }
  }

  const wrapperEnd = i;
  while (i < words.length - 1 && ASSIGNMENT.test(words[i]!.value)) i++;
  const commandWord = words[i];
  if (!commandWord) return;

  if (!envHandled && i > wrapperEnd) {
    const assignments = words.slice(wrapperEnd, i).map((word) => word.raw).join(' ');
    push(
      'inline-env',
      `Setting variables inline (${assignments}) doesn't work in cmd.exe.`,
      `Prefix the command with cross-env: "cross-env ${assignments} ${commandWord.value} …".`,
      command.raw,
    );
  }

  const keyword = commandWord.value;
  if (SHELL_KEYWORDS.has(keyword) || (keyword === 'set' && peek(i + 1).startsWith('-'))) {
    push('shell-construct', `\`${keyword}\` is POSIX shell syntax that cmd.exe doesn't understand.`, 'Move the logic into a Node script.', command.raw);
  } else {
    const { args, quoted } = argsOf(i);
    const problem = commandProblem(keyword, args, context.where, quoted);
    if (problem) push(problem.rule, problem.message, problem.suggestion, command.raw);
  }

  if (!lenient) {
    const variable = command.words.find((word) => word.hasVariable);
    if (variable) {
      push('shell-variable', "`$VAR` isn't expanded in cmd.exe, so it reaches the command as literal text on Windows.", 'Use cross-env-shell, or pass the value from a Node script.', variable.raw);
    }
    const windowsVariable = command.words.find((word) => word.hasWindowsVariable);
    if (windowsVariable) {
      push('windows-variable', "`%VAR%` isn't expanded by POSIX shells, so it reaches the command as literal text on macOS and Linux.", 'Use cross-env-shell, or pass the value from a Node script.', windowsVariable.raw);
    }
    const quoted = command.words.find((word) => word.singleQuoted);
    if (quoted) {
      push('single-quotes', 'cmd.exe treats single quotes as ordinary characters, so quoting with them breaks on Windows.', 'Use double quotes.', quoted.raw);
    }
  }

  // winlint-disable-next-line posix-path
  const home = command.words.find((word) => word.value === '~' || word.value.startsWith('~/'));
  if (home) {
    push('tilde-path', "`~` isn't expanded in cmd.exe, so the path stays literal on Windows.", 'Pass an absolute path computed in Node (os.homedir()) instead of a home-relative one.', home.raw);
  }

  for (const redirect of command.redirects) {
    // winlint-disable-next-line posix-path
    if (redirect.target.startsWith('/dev/')) {
      push('redirect-dev-null', `"${redirect.op} ${redirect.target}" has no equivalent in cmd.exe.`, 'Drop the redirect, or move the logic into a Node script.', command.raw);
    }
  }
}

/** Finds what breaks when a shell command line runs in cmd.exe on Windows. */
export function analyzeScript(script: string, context: ShellContext): ShellFinding[] {
  const parsed = parseScript(script);
  const findings: ShellFinding[] = [];
  const push: Push = (rule, message, suggestion, evidence) => {
    findings.push({ rule, message, suggestion, evidence: clip(evidence) });
  };

  if (parsed.substitutions > 0) {
    const word = parsed.commands.flatMap((command) => command.words).find((item) => item.hasSubstitution);
    push(
      'shell-substitution',
      "Command substitution ($(...) or backticks) doesn't work in cmd.exe.",
      'Move the logic into a Node script, or use cross-env-shell if it only sets variables.',
      word?.raw ?? script,
    );
  }
  if (parsed.semicolons > 0) {
    push('semicolon', "`;` doesn't separate commands in cmd.exe.", 'Join commands with &&, or split them into separate scripts.', script);
  }
  if (parsed.newlines > 0) {
    push(
      'semicolon',
      "A line break doesn't start a new command in cmd.exe: only the first line runs, and the rest is dropped.",
      'Join commands with &&, or split them into separate scripts.',
      script.replace(/\r?\n/g, ' ⏎ '),
    );
  }
  if (parsed.backgrounds > 0) {
    push(
      'background-operator',
      'A single `&` runs the command in the background on macOS and Linux, but runs commands one after another in cmd.exe.',
      'Use npm-run-all (run-p) when commands must run in parallel.',
      script,
    );
  }
  if (parsed.bashRedirects > 0) {
    push('shell-construct', "`&>` is a bash-only redirect; cmd.exe doesn't support it.", 'Use separate > and 2> redirects, or drop them.', script);
  }
  if (parsed.subshells > 0) {
    push('shell-construct', "Grouping commands with ( and ) isn't supported in cmd.exe.", 'Move the logic into a Node script.', script);
  }
  if (parsed.comments > 0) {
    push('shell-construct', "`#` doesn't start a comment in cmd.exe; the text is passed to the command as an argument.", 'Remove the comment and document the script elsewhere.', script);
  }
  for (const command of parsed.commands) analyzeCommand(command, context, push);

  return findings;
}
