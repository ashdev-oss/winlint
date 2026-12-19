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

/**
 * Shortens text for display, keeping it on one line. Only as much as can be shown is flattened:
 * evidence can be a long command line, and a line can have a finding for every word on it.
 */
export function clip(text: string, max = 100): string {
  for (let window = max * 4; ; window *= 2) {
    const whole = window >= text.length;
    const flat = (whole ? text : text.slice(0, window)).replace(/\s+/g, ' ').trim();
    // A window that ends in whitespace shows all it has; what follows the window is cut off.
    if (flat.length > max || (flat.length >= max && !whole)) return `${flat.slice(0, max - 1)}…`;
    if (whole) return flat;
  }
}
