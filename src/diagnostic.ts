import { defaultSeverity } from './rules.js';
import type { Diagnostic, Location, RuleId } from './types.js';

export function diagnostic(
  rule: RuleId,
  message: string,
  location: Location,
  extra: { suggestion?: string; evidence?: string } = {},
): Diagnostic {
  const result: Diagnostic = { rule, severity: defaultSeverity(rule), message, location };
  if (extra.suggestion) result.suggestion = extra.suggestion;
  if (extra.evidence !== undefined) result.evidence = extra.evidence;
  return result;
}

/** Shortens text for display, keeping it on one line. */
export function clip(text: string, max = 100): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
