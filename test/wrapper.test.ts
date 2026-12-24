import { describe, expect, it } from 'vitest';
import { analyzeScript } from '../src/shell.js';
const rules = (script: string) => analyzeScript(script, { where: 'npm runs this script in cmd.exe' }).map(d => d.rule);
describe('literal concurrently subcommands', () => {
  it('detects a POSIX inline assignment inside a double-quoted concurrently command', () => {
    expect(rules('concurrently -k "NODE_ENV=development node server.js" "vite"')).toContain('inline-env');
    expect(rules('concurrently -k "cross-env NODE_ENV=development node server.js" "vite"')).not.toContain('inline-env');
  });
  it('does not interpret names or prefixes supplied as option values as shell commands', () => {
    expect(rules('concurrently --names "NODE_ENV=display only" -p "rm label" "node server.js" "vite"')).toEqual([]);
  });
  it('does not parse arbitrary unknown wrapper options or ordinary quoted arguments', () => {
    expect(rules('concurrently --unknown "NODE_ENV=display only" "vite"')).toEqual([]);
    expect(rules('node app.js "NODE_ENV=display only"')).toEqual([]);
  });
  it('handles explicit option boundaries, npx and multiple literal commands', () => {
    expect(rules('npx --yes concurrently -- "NODE_ENV=test node app.js" "rm -rf dist"')).toEqual(expect.arrayContaining(['inline-env','posix-command']));
  });
});
