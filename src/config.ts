import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { withoutByteOrderMark } from './json.js';
import { readProjectFile } from './files.js';
import { isRuleId, normalizeLevel } from './rules.js';
import type { RuleId, RuleOverrides } from './types.js';

export interface Config {
  /** Globs of files to skip. */
  ignore?: string[];
  /** Rule levels, overriding the defaults. */
  rules?: RuleOverrides;
  /** Flag tracked paths longer than this many characters. */
  maxPathLength?: number;
  /** Package-script policy. "default" audits portability across default npm shells;
   * "custom" explicitly opts out of package scripts (not child_process source checks). */
  scriptShell?: 'default' | 'custom';
  /** Per npm script: "off" silences every rule for it, and a list of rule ids silences those rules. */
  scripts?: Record<string, RuleId[] | 'off'>;
}

export const CONFIG_FILE = '.winlintrc.json';

/** A problem with how winlint was invoked or configured, as opposed to a finding in the project. */
export class WinlintError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WinlintError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates a parsed configuration object. `where` names the file it came from. */
export function parseConfig(value: unknown, where: string): Config {
  if (!isRecord(value)) throw new WinlintError(`${where} must contain a JSON object.`);
  for (const key of Object.keys(value)) {
    if (!['ignore', 'rules', 'maxPathLength', 'scripts', 'scriptShell'].includes(key)) {
      throw new WinlintError(`${where}: unknown option "${key}".`);
    }
  }

  const config: Config = {};

  if (value.ignore !== undefined) {
    if (!Array.isArray(value.ignore) || !value.ignore.every((item) => typeof item === 'string')) {
      throw new WinlintError(`${where}: "ignore" must be an array of globs.`);
    }
    config.ignore = value.ignore as string[];
  }

  if (value.maxPathLength !== undefined) {
    const length = value.maxPathLength;
    if (typeof length !== 'number' || !Number.isInteger(length) || length <= 0) {
      throw new WinlintError(`${where}: "maxPathLength" must be a positive whole number.`);
    }
    config.maxPathLength = length;
  }

  if (value.scriptShell !== undefined) {
    if (value.scriptShell !== 'default' && value.scriptShell !== 'custom') throw new WinlintError(where + ': "scriptShell" must be "default" or "custom".');
    config.scriptShell = value.scriptShell;
  }

  if (value.rules !== undefined) {
    if (!isRecord(value.rules)) throw new WinlintError(`${where}: "rules" must be an object.`);
    const rules: RuleOverrides = {};
    for (const [id, level] of Object.entries(value.rules)) {
      if (!isRuleId(id)) {
        throw new WinlintError(`${where}: "rules" has no rule named "${id}". Run "winlint --list-rules" to see every rule.`);
      }
      const normalized = normalizeLevel(level);
      if (!normalized) throw new WinlintError(`${where}: rule "${id}" must be "error", "warning", "info" or "off".`);
      rules[id] = normalized;
    }
    config.rules = rules;
  }

  if (value.scripts !== undefined) {
    if (!isRecord(value.scripts)) throw new WinlintError(`${where}: "scripts" must be an object.`);
    const scripts: Record<string, RuleId[] | 'off'> = {};
    for (const [name, setting] of Object.entries(value.scripts)) {
      if (setting === 'off') {
        scripts[name] = 'off';
        continue;
      }
      if (!Array.isArray(setting) || !setting.every(isRuleId)) {
        throw new WinlintError(`${where}: scripts.${name} must be "off" or an array of rule names.`);
      }
      scripts[name] = setting;
    }
    config.scripts = scripts;
  }

  return config;
}

/** Reads the config file, if any. The explicit path is used when given, even if it doesn't exist. */
export async function loadConfig(root: string, explicit?: string): Promise<{ config: Config; path: string | null }> {
  const file = path.resolve(explicit ?? path.join(root, CONFIG_FILE));
  const safe = explicit ? null : await readProjectFile(root, CONFIG_FILE);
  if (safe && 'reason' in safe && safe.reason !== 'missing') throw new WinlintError(`Couldn't safely read ${file}: ${safe.reason}`);
  const text = safe ? ('text' in safe ? safe.text : null) : await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    // Only a missing file means "no config". A file that is there but can't be read is a problem worth hearing about.
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw new WinlintError(error.code === 'EISDIR' ? `${file} is a folder, not a config file.` : `Couldn't read ${file}: ${error.message}`);
  });
  if (text === null) {
    if (explicit) throw new WinlintError(`Config file not found: ${file}`);
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(withoutByteOrderMark(text));
    } catch (error) {
      throw new WinlintError(`${file} isn't valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { config: parseConfig(parsed, file), path: file };
  }

  const manifestResult = await readProjectFile(root, 'package.json');
  if (!('text' in manifestResult)) return { config: {}, path: null };
  const manifest = manifestResult.text;
  let key: unknown;
  try {
    key = (JSON.parse(withoutByteOrderMark(manifest)) as { winlint?: unknown } | null)?.winlint;
  } catch {
    return { config: {}, path: null };
  }
  if (key === undefined) return { config: {}, path: null };
  return { config: parseConfig(key, 'package.json ("winlint" key)'), path: path.join(root, 'package.json') };
}
