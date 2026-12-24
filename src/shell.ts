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
  /** The word the target was written as. */
  word: Word | null;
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
  /** Line breaks. cmd.exe runs the first line of a script and drops the rest. */
  newlines: number;
  backgrounds: number;
  bashRedirects: number;
  comments: number;
  subshells: number;
}

export interface ShellContext {
  /** Explains which shell runs the command on Windows, e.g. "npm runs this script in cmd.exe". */
  where: string;
  /** True when a wrapper such as cross-env has already seen to `$VAR` references. */
  variablesHandled?: boolean;
}

export interface ShellFinding {
  rule: RuleId;
  message: string;
  suggestion?: string;
  evidence: string;
}

const OPERATOR_CHARS = new Set(['&', '|', ';', '(', ')', '<', '>', '\n']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Commands that only run another command. `sudo` and `env` are in the command table, like the POSIX-only ones. */
const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'command', 'time', 'exec', 'builtin']);
/** The rest of `if` when cmd.exe wrote it, as in `if not exist`, `if "%CI%"=="true"` or `if errorlevel 1`. */
const CMD_CONDITION = /^(?:(?:not\s+)?(?:exist|defined|errorlevel)\b|["']?%[^%\s]*%["']?\s*(?:==?|[a-z]{2,3}\b))/i;
/** The rest of `for` when cmd.exe wrote it, as in `for %i in (a b)` or `for /f …`. */
const CMD_FOR = /^%+\w+\s+in\b|^\/[fdrl]\b/i;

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

/**
 * Returns the index just past the `%NAME%` reference that starts with the `%` at `at`, or -1 when
 * the text up to the next `%` isn't a name. `%VAR%` holds a name of at least two characters;
 * anything else between two `%`, such as a percent-encoding (%20), printf's %s or a date's %Y, is ordinary text.
 */
function skipWindowsVariable(script: string, at: number): number {
  const close = script.indexOf('%', at + 1);
  return close !== -1 && /^[A-Za-z_][A-Za-z0-9_]+$/.test(script.slice(at + 1, close)) ? close + 1 : -1;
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
        } else if (inner === '%') {
          // cmd.exe expands %VAR% inside double quotes too.
          const end = skipWindowsVariable(script, i);
          if (end === -1) {
            value += inner;
            i++;
          } else {
            hasWindowsVariable = true;
            value += script.slice(i, end);
            i = end;
          }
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
      const end = skipWindowsVariable(script, i);
      if (end === -1) {
        value += char;
        i++;
      } else {
        hasWindowsVariable = true;
        value += script.slice(i, end);
        i = end;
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

/** True for a command that cmd.exe wrote, such as `if not exist x y` or `for %i in (a b) do …`, and POSIX shells reject. */
function isCmdSyntax(words: Word[]): boolean {
  const [first, ...rest] = words;
  const text = rest.map((word) => word.value).join(' ');
  return (first?.value === 'if' && CMD_CONDITION.test(text)) || (first?.value === 'for' && CMD_FOR.test(text));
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
  // Every line break counts, even one inside quotes or after a backslash: cmd.exe stops at the first.
  // The end of the script isn't counted, so a line break that only ends the last line is no finding.
  // Counted by hand: with /\s+$/, a long run of whitespace was walked again from each of its characters.
  const content = script.trimEnd();
  let newlines = 0;
  for (let i = 0; i < content.length; i++) if (content[i] === '\n') newlines++;
  const parsed: ParsedScript = {
    commands: [],
    substitutions: 0,
    semicolons: 0,
    newlines,
    backgrounds: 0,
    bashRedirects: 0,
    comments: 0,
    subshells: 0,
  };
  let words: Word[] = [];
  let redirects: Redirect[] = [];
  let start = -1;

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
      if (start === -1) start = token.start;
      if (token.type === 'word') {
        if (token.hasSubstitution) parsed.substitutions++;
        words.push(token);
      } else {
        if (token.value.startsWith('&') || /^\d*>&$/.test(token.value)) parsed.bashRedirects++;
        const target = tokens[i + 1];
        redirects.push({ op: token.value, target: target && target.type === 'word' ? target.value : '', word: target && target.type === 'word' ? target : null });
        if (target && target.type === 'word') i++;
      }
    } else if (token.type === 'comment') {
      parsed.comments++;
    } else {
      if (token.value === '(') parsed.subshells++;
      if (token.value === ';') parsed.semicolons++;
      if (token.value === '&') parsed.backgrounds++;
      flush(token.start, token.value);
    }
  }
  flush(script.length, '');

  return parsed;
}

type Push = (rule: RuleId, message: string, suggestion: string, evidence: string) => void;

const MAX_WRAPPER_DEPTH = 8;
const CONCURRENTLY_FLAGS = new Set(['-k', '--kill-others', '--kill-others-on-fail', '--kill-others-on-success',
  '-r', '--raw', '--no-color', '--group', '--handle-input']);
const CONCURRENTLY_VALUES = new Set(['-n', '--names', '-c', '--prefix-colors', '-p', '--prefix', '-s', '--success',
  '-m', '--max-processes', '--timestamp-format', '--restart-tries', '--restart-delay', '--kill-timeout',
  '--kill-signal', '--default-input-target', '--hide']);

/** Only known positional literal commands, never labels/option values. An unknown
 * option makes the interpretation uncertain, so skip nested analysis entirely.
 */
function concurrentlyCommands(words: readonly Word[], commandIndex: number): Word[] {
  let index = commandIndex;
  if (words[index]?.value === 'npx') {
    index++;
    // These npx options do not take a value; do not guess about others.
    while (['-y', '--yes', '--no'].includes(words[index]?.value ?? '')) index++;
    if (words[index]?.value === '--') index++;
  }
  if (words[index]?.value !== 'concurrently') return [];
  const commands: Word[] = [];
  let positional = false;
  for (let at = index + 1; at < words.length; at++) {
    const word = words[at]!;
    if (!positional && word.value === '--' && !word.quoted) { positional = true; continue; }
    if (!positional && word.value.startsWith('-') && !word.quoted) {
      const eq = word.value.indexOf('=');
      const name = eq === -1 ? word.value : word.value.slice(0, eq);
      if (CONCURRENTLY_FLAGS.has(name)) {
        if (eq !== -1 && !['true', 'false'].includes(word.value.slice(eq + 1))) return [];
        continue;
      }
      if (CONCURRENTLY_VALUES.has(name)) {
        if (eq === -1) {
          const optionValue = words[++at];
          if (!optionValue || (!optionValue.quoted && optionValue.value.startsWith('-'))) return [];
        }
        continue;
      }
      return [];
    }
    // The outer shell may already expand dynamic values. Stay conservative; the
    // ordinary around-command checks still account for those variables/quotes.
    if (word.quoted && !word.singleQuoted && word.raw.startsWith('"') && word.raw.endsWith('"')
      && !word.hasVariable && !word.hasWindowsVariable && !word.hasSubstitution) commands.push(word);
  }
  return commands;
}

function analyzeCommand(command: SimpleCommand, context: ShellContext, push: Push, depth: number): void {
  const words = command.words;
  const peek = (offset: number): string => words[offset]?.value ?? '';
  // The command's arguments, which some commands only misbehave with when unquoted.
  const argsOf = (index: number): { args: string[]; quoted: boolean[] } => ({
    args: words.slice(index + 1).map((word) => word.value),
    quoted: words.slice(index + 1).map((word) => word.quoted),
  });
  // What breaks in the variables, quotes and redirects around the command, whatever it is.
  // Redirect targets count as words: `> $OUT` breaks the same way as an argument does.
  const checkAround = (variablesHandled: boolean, skip: Word | undefined): void => {
    const all = [...words.filter((word) => word !== skip), ...command.redirects.flatMap((redirect) => (redirect.word ? [redirect.word] : []))];
    const variable = all.find((word) => word.hasVariable);
    if (variable && !variablesHandled) {
      push('shell-variable', "`$VAR` isn't expanded in cmd.exe, so it reaches the command as literal text on Windows.", 'Use cross-env-shell, or pass the value from a Node script.', variable.raw);
    }
    const windowsVariable = all.find((word) => word.hasWindowsVariable);
    if (windowsVariable) {
      push(
        'windows-variable',
        "`%VAR%` isn't expanded by POSIX shells, so it reaches the command as literal text on macOS and Linux.",
        'Write it as $VAR through cross-env-shell, or pass the value from a Node script.',
        windowsVariable.raw,
      );
    }
    const quoted = all.find((word) => word.singleQuoted);
    if (quoted) {
      push('single-quotes', 'cmd.exe treats single quotes as ordinary characters, so quoting with them breaks on Windows.', 'Use double quotes.', quoted.raw);
    }
    // winlint-disable-next-line posix-path
    const home = all.find((word) => word.value === '~' || word.value.startsWith('~/'));
    if (home) {
      push('tilde-path', "`~` isn't expanded in cmd.exe, so the path stays literal on Windows.", 'Pass an absolute path computed in Node (os.homedir()) instead of a home-relative one.', home.raw);
    }
    for (const redirect of command.redirects) {
      // winlint-disable-next-line posix-path
      if (redirect.target.startsWith('/dev/')) {
        push('redirect-dev-null', `"${redirect.op} ${redirect.target}" has no equivalent in cmd.exe.`, 'Drop the redirect, or move the logic into a Node script.', command.raw);
      }
    }
  };

  let i = 0;
  let envHandled = context.variablesHandled === true;
  let variablesHandled = envHandled;
  let takesShellString = false;

  for (;;) {
    const value = peek(i);
    if (WRAPPERS.has(value)) {
      // None of them looks at its arguments: each is a command that Windows lacks, or `time`.
      // Copying the rest of the line for every wrapper in a row made that grow with its square.
      const problem = commandProblem(value, [], context.where);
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
    } else if (RUNNERS.has(value)) {
      // "npx -y cross-env …": options may stand between the two.
      let next = i + 1;
      while (peek(next).startsWith('-')) next++;
      if (!CROSS_ENV.has(peek(next))) break;
      i = next;
    } else if (CROSS_ENV.has(value)) {
      // Both turn $VAR into %VAR% on Windows, and both set variables written in front of the command.
      // cross-env-shell also takes a quoted string for one shell script, which the shell itself runs.
      envHandled = true;
      variablesHandled = true;
      takesShellString = value === 'cross-env-shell';
      i++;
    } else {
      break;
    }
  }

  const wrapperEnd = i;
  const shellString = takesShellString ? words[i] : undefined;
  if (shellString && shellString.quoted && !shellString.singleQuoted && shellString.value.includes(' ')) {
    // The string is a script of its own, and is checked as one below. Here only what surrounds it is.
    const parts = parseScript(shellString.value).commands[0]?.words ?? [];
    let setters = 0;
    while (setters < parts.length && ASSIGNMENT.test(parts[setters]!.value)) setters++;
    if (setters > 0) {
      const variables = parts.slice(0, setters).map((word) => word.raw).join(' ');
      const rest = parts.slice(setters).map((word) => word.raw).join(' ');
      push(
        'inline-env',
        `"${clip(shellString.value, 60)}" sets variables inside the quotes. cross-env-shell takes the whole string for the value and runs nothing, on any platform.`,
        `Write them outside the quotes: cross-env-shell ${variables} ${rest ? `"${rest}"` : '<command>'}.`,
        command.raw,
      );
    }
    for (const finding of depth < MAX_WRAPPER_DEPTH ? analyzeScriptAtDepth(shellString.value, { where: context.where, variablesHandled: true }, depth + 1) : []) {
      push(finding.rule, finding.message, finding.suggestion ?? '', command.raw);
    }
    checkAround(true, shellString);
    return;
  }

  while (i < words.length && ASSIGNMENT.test(words[i]!.value)) i++;
  const commandWord = words[i];

  if (!envHandled && i > wrapperEnd) {
    const assignments = words.slice(wrapperEnd, i).map((word) => word.raw).join(' ');
    if (commandWord) {
      push(
        'inline-env',
        `Setting variables inline (${assignments}) doesn't work in cmd.exe.`,
        `Prefix the command with cross-env: "cross-env ${assignments} ${commandWord.value} …".`,
        command.raw,
      );
    } else {
      // On its own, it sets nothing that outlives the script anywhere, and cmd.exe takes the name for a command.
      push('inline-env', `"${assignments}" on its own fails in cmd.exe, which takes the name for a command.`, 'Drop it, or write "cross-env" in front of the command it was meant for.', command.raw);
    }
  }

  if (commandWord) {
    const keyword = commandWord.value;
    if (depth < MAX_WRAPPER_DEPTH) {
      for (const nested of concurrentlyCommands(words, i)) {
        for (const finding of analyzeScriptAtDepth(nested.value,
          { where: 'concurrently runs its child command in the platform shell' }, depth + 1)) {
          push(finding.rule, finding.message, finding.suggestion ?? '', nested.raw);
        }
      }
    }
    const rest = words.slice(i + 1).map((word) => word.value);
    const head = (count: number): string => [keyword, ...rest.slice(0, count)].join(' ');
    if (isCmdSyntax(words.slice(i))) {
      // Reported once, here: the words after it belong to the construct, and are neither keywords nor stray variables.
      // The condition is named, or the head of the loop up to `in`.
      const shown = keyword === 'for' ? Math.min(rest.indexOf('in') + 1, 5) || 1 : 2;
      push(
        'windows-command',
        `\`${head(shown)}\` is cmd.exe syntax: cmd.exe runs it, but POSIX shells stop with a syntax error.`,
        `Move the ${keyword === 'for' ? 'loop' : 'condition'} into a Node script.`,
        command.raw,
      );
      return;
    }
    if (keyword === 'set' && ASSIGNMENT.test(peek(i + 1))) {
      push(
        'windows-variable',
        `\`set ${peek(i + 1)}\` sets a variable in cmd.exe. In POSIX shells \`set\` only sets positional parameters, so the variable stays unset on macOS and Linux.`,
        `Use "cross-env ${peek(i + 1)} <command>", which works in every shell.`,
        command.raw,
      );
    } else if (SHELL_KEYWORDS.has(keyword) || (keyword === 'set' && peek(i + 1).startsWith('-'))) {
      push('shell-construct', `\`${keyword}\` is POSIX shell syntax that cmd.exe doesn't understand.`, 'Move the logic into a Node script.', command.raw);
    } else {
      const { args, quoted } = argsOf(i);
      const problem = commandProblem(keyword, args, context.where, quoted);
      if (problem) push(problem.rule, problem.message, problem.suggestion, command.raw);
    }
  }

  checkAround(variablesHandled, undefined);
}

/** Finds what breaks when a shell command line runs in cmd.exe on Windows. */
export function analyzeScript(script: string, context: ShellContext): ShellFinding[] {
  return analyzeScriptAtDepth(script, context, 0);
}

function analyzeScriptAtDepth(script: string, context: ShellContext, depth: number): ShellFinding[] {
  const parsed = parseScript(script);
  const findings: ShellFinding[] = [];
  const push: Push = (rule, message, suggestion, evidence) => {
    findings.push({ rule, message, suggestion, evidence: clip(evidence) });
  };

  if (parsed.substitutions > 0) {
    const word = parsed.commands.flatMap((command) => command.words).find((item) => item.hasSubstitution);
    push('shell-substitution', "Command substitution ($(...) or backticks) doesn't work in cmd.exe.", 'Move the logic into a Node script.', word?.raw ?? script);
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
  // The parentheses of cmd.exe's `for %i in (a b)` belong to a loop that is reported as Windows-only.
  const cmdAt = parsed.commands.findIndex((command) => isCmdSyntax(command.words));
  if (parsed.subshells > 0 && cmdAt === -1) {
    push('shell-construct', "Grouping commands with ( and ) isn't supported in cmd.exe.", 'Move the logic into a Node script.', script);
  }
  if (parsed.comments > 0) {
    push('shell-construct', "`#` doesn't start a comment in cmd.exe; the text is passed to the command as an argument.", 'Remove the comment and document the script elsewhere.', script);
  }
  // After a construct cmd.exe wrote, such as `if not exist x y || z`, the rest belongs to the construct.
  for (const [index, command] of parsed.commands.entries()) {
    if (cmdAt !== -1 && index > cmdAt) break;
    analyzeCommand(command, context, push, depth);
  }

  return findings;
}
