import { createRequire } from 'node:module';
import { RULES } from './rules.js';
import type { Format } from './reporter.js';
import type { RuleId, RuleLevel } from './types.js';

export const VERSION = String(createRequire(import.meta.url)('../package.json').version);

export const HELP = `winlint ${VERSION} — lint a Node project for the things that break on Windows

Usage
  winlint [options] [path]

Options
  -c, --config <file>        Config file to read (default: .winlintrc.json, then
                             the "winlint" key of package.json)
      --ignore <glob>        Skip files matching the glob (repeatable)
      --rule <id>=<level>    Set a rule to error, warning, info or off (repeatable)
      --max-path-length <n>  Flag paths longer than n characters (default: 200)
      --max-warnings <n>     Exit with 1 when there are more than n warnings
      --create-baseline      Write a baseline of current findings to stdout
      --baseline <file>      Report findings not covered by an existing baseline
      --require-complete-scan Exit with 2 if the in-scope scan was incomplete
      --format <format>      text (default), json or github
      --json                 Same as --format json
      --github               Same as --format github
      --quiet                Only show errors
      --no-color             Disable colors
      --list-rules           Print every rule and exit
  -h, --help                 Show this help
  -v, --version              Print the version

Exit codes
  0  no errors, and warnings within the limit
  1  errors found
  2  invalid usage, failed scan or strict coverage failure
`;

export interface Options {
  path: string;
  configPath?: string;
  ignore: string[];
  rules: Partial<Record<RuleId, RuleLevel>>;
  maxPathLength?: number;
  maxWarnings?: number;
  baselinePath?: string;
  createBaseline: boolean;
  requireCompleteScan: boolean;
  format: Format;
  quiet: boolean;
  color: boolean;
  listRules: boolean;
  help: boolean;
  version: boolean;
}

export type ParseResult = { options: Options } | { error: string };

const VALUE_OPTIONS = new Set(['config', 'ignore', 'rule', 'max-path-length', 'max-warnings', 'format', 'baseline']);

function parseRule(text: string): { id: RuleId; level: RuleLevel } | { error: string } {
  const equals = text.indexOf('=');
  const id = equals === -1 ? '' : text.slice(0, equals);
  const level = equals === -1 ? '' : text.slice(equals + 1);
  const known = RULES.find((rule) => rule.id === id);
  if (!known) return { error: `--rule has no rule named "${id || text}". Run "winlint --list-rules" to see every rule.` };
  if (level !== 'error' && level !== 'warning' && level !== 'info' && level !== 'off') {
    return { error: `--rule ${id}= must be "error", "warning", "info" or "off", not "${level}".` };
  }
  return { id: known.id, level };
}

/** Turns command-line arguments into options, or describes the first mistake it finds. */
export function parseArgs(argv: readonly string[]): ParseResult {
  const options: Options = {
    path: '.',
    ignore: [],
    rules: {},
    format: 'text',
    quiet: false,
    color: process.stdout.isTTY === true && !process.env.NO_COLOR,
    listRules: false,
    createBaseline: false,
    requireCompleteScan: false,
    help: false,
    version: false,
  };
  let positional: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    let name: string;
    let value: string | undefined;

    if (arg === '--') {
      // Everything after -- is the path, even when it starts with a dash. A `--` that ends the
      // command line changes nothing: the path stays the one given before it.
      const rest = argv.slice(i + 1);
      if (rest.length > 1 || (rest.length === 1 && positional !== undefined)) return { error: 'Takes at most one path.' };
      if (rest.length === 1) positional = rest[0];
      break;
    } else if (arg === '-h') {
      name = 'help';
    } else if (arg === '-v') {
      name = 'version';
    } else if (arg === '-c') {
      name = 'config';
    } else if (arg.startsWith('--')) {
      const equals = arg.indexOf('=');
      name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
      value = equals === -1 ? undefined : arg.slice(equals + 1);
    } else if (arg.startsWith('-') && arg.length > 1) {
      return { error: `Unknown option "${arg}".` };
    } else {
      if (positional !== undefined) return { error: 'Takes at most one path. Put options before the path.' };
      positional = arg;
      continue;
    }

    if (name === 'json' || name === 'github') {
      if (value !== undefined) return { error: `--${name} doesn't take a value.` };
      options.format = name;
      continue;
    }

    if (VALUE_OPTIONS.has(name)) {
      if (value === undefined) {
        value = argv[++i];
        if (value === undefined) return { error: `--${name} needs a value.` };
      }
      switch (name) {
        case 'baseline':
          if (!value || value.startsWith('--')) return { error: '--baseline needs a file path.' };
          options.baselinePath = value;
          break;
        case 'config':
          options.configPath = value;
          break;
        case 'ignore':
          options.ignore.push(value);
          break;
        case 'format':
          if (value !== 'text' && value !== 'json' && value !== 'github') {
            return { error: `Unknown format "${value}". Use text, json or github.` };
          }
          options.format = value;
          break;
        case 'max-path-length':
          if (!/^\d+$/.test(value) || Number(value) === 0) {
            return { error: `--max-path-length needs a positive whole number, not "${value}".` };
          }
          options.maxPathLength = Number(value);
          break;
        case 'max-warnings':
          if (!/^\d+$/.test(value)) return { error: `--max-warnings needs a whole number, not "${value}".` };
          options.maxWarnings = Number(value);
          break;
        case 'rule': {
          const parsed = parseRule(value);
          if ('error' in parsed) return parsed;
          options.rules[parsed.id] = parsed.level;
          break;
        }
      }
      continue;
    }

    if (value !== undefined) return { error: `--${name} doesn't take a value.` };
    switch (name) {
      case 'create-baseline':
        options.createBaseline = true;
        break;
      case 'require-complete-scan':
        options.requireCompleteScan = true;
        break;
      case 'help':
        options.help = true;
        break;
      case 'version':
        options.version = true;
        break;
      case 'list-rules':
        options.listRules = true;
        break;
      case 'quiet':
        options.quiet = true;
        break;
      case 'color':
        options.color = true;
        break;
      case 'no-color':
        options.color = false;
        break;
      default:
        return { error: `Unknown option "--${name}". Run "winlint --help" to see every option.` };
    }
  }

  if (options.createBaseline && options.baselinePath) return { error: '--create-baseline cannot be used with --baseline.' };
  options.path = positional ?? '.';
  return { options };
}
