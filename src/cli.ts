#!/usr/bin/env node
import { HELP, VERSION, parseArgs } from './args.js';
import { WinlintError } from './config.js';
import { lint } from './lint.js';
import { formatGithub, formatJson, formatRules, formatText } from './reporter.js';

async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if ('error' in parsed) {
    process.stderr.write(`winlint: ${parsed.error}\n\n${HELP}`);
    return 2;
  }
  const { options } = parsed;
  if (options.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (options.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (options.listRules) {
    process.stdout.write(formatRules());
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
  } catch (error) {
    const message = error instanceof WinlintError ? error.message : error instanceof Error ? error.message : String(error);
    process.stderr.write(`winlint: ${message}\n`);
    return 2;
  }

  const report = { color: options.color, quiet: options.quiet };
  process.stdout.write(
    options.format === 'json' ? formatJson(result) : options.format === 'github' ? formatGithub(result, report) : formatText(result, report),
  );

  if (result.counts.error > 0) return 1;
  if (options.maxWarnings !== undefined && result.counts.warning > options.maxWarnings) {
    process.stderr.write(`winlint: ${result.counts.warning} warnings exceed the limit of ${options.maxWarnings}.\n`);
    return 1;
  }
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
