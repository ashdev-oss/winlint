import { describe, expect, it } from 'vitest';
import { scriptKeyPositions } from '../src/json.js';

describe('script source coordinates', () => {
  it('preserves coordinates on a mixed multiline manifest with nested objects and escaped key names', () => {
    const source = '{\r\n  "x": {"scripts":{"unrelated":"a"}},\r\n  "scripts": {\n    "one":"node a",\n    "two\\"key": "node b"\r\n  }\n}';
    const positions = scriptKeyPositions(source);
    expect([...positions.entries()]).toEqual([
      ['one', { line: 4, column: 5 }],
      ['two"key', { line: 5, column: 5 }],
    ]);
  });
  it('finds all 18,000 script keys in a minified manifest and the same end offset', () => {
    const source = JSON.stringify({ scripts: Object.fromEntries(Array.from({ length: 18_000 }, (_, i) => ['s' + i, 'rm -rf dist'])) });
    const result = scriptKeyPositions(source);
    expect(result.size).toBe(18_000);
    expect(result.get('s0')).toEqual({ line: 1, column: source.indexOf('"s0"') + 1 });
    expect(result.get('s17999')).toEqual({ line: 1, column: source.indexOf('"s17999"') + 1 });
  });
});
