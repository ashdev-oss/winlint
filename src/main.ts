import type { Writable } from 'node:stream';
import { HELP, VERSION, parseArgs } from './args.js';
import { WinlintError } from './config.js';
import { applyBaseline, createBaseline, loadBaseline, serializeBaseline } from './baseline.js';
import { lint } from './lint.js';
import { formatGithub, formatJson, formatRules, formatText } from './reporter.js';

export interface StandardStreams {
  out: Writable;
  err: Writable;
}

/** Runs the command line once and returns its exit code. Kept apart from the entry point so that tests can call it. */
export async function main(argv: readonly string[], io: StandardStreams = { out: process.stdout, err: process.stderr }): Promise<number> {
  const parsed = parseArgs(argv);
  if ('error' in parsed) {
    io.err.write(`winlint: ${parsed.error}\n\n${HELP}`);
    return 2;
  }
  const { options } = parsed;
  if (options.help) {
    io.out.write(HELP);
    return 0;
  }
  if (options.version) {
    io.out.write(`${VERSION}\n`);
    return 0;
  }
  if (options.listRules) {
    io.out.write(formatRules());
    return 0;
  }

  let result;
  try {
    result = await lint(options.path, {
      configPath: options.configPath,
      ignore: options.ignore,
      rules: options.rules,
      maxPathLength: options.maxPathLength,
    });
    if (options.createBaseline) {
      io.out.write(serializeBaseline(createBaseline(result)));
      return 0;
    }
    if (options.baselinePath) result = applyBaseline(result, await loadBaseline(options.baselinePath));
  } catch (error) {
    const message = error instanceof WinlintError ? error.message : error instanceof Error ? error.message : String(error);
    io.err.write(`winlint: ${message}\n`);
    return 2;
  }

  const report = { color: options.color, quiet: options.quiet };
  io.out.write(options.format === 'json' ? formatJson(result) : options.format === 'github' ? formatGithub(result, report) : formatText(result, report));

  if (options.requireCompleteScan && result.coverage.issues.length) {
    io.err.write('winlint: Incomplete scan; see coverage issues in the report.\n');
    return 2;
  }
  if (result.counts.error > 0) return 1;
  if (options.maxWarnings !== undefined && result.counts.warning > options.maxWarnings) {
    const warnings = result.counts.warning;
    io.err.write(`winlint: ${warnings} ${warnings === 1 ? 'warning exceeds' : 'warnings exceed'} the limit of ${options.maxWarnings}.\n`);
    return 1;
  }
  return 0;
}
