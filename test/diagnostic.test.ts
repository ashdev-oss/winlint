import { describe, expect, it } from 'vitest';
import { clip } from '../src/diagnostic.js';

describe('clip', () => {
  it('keeps short text, on one line', () => {
    expect(clip('rm -rf dist')).toBe('rm -rf dist');
    expect(clip('  rm -rf\n\t dist  ')).toBe('rm -rf dist');
    expect(clip('   ')).toBe('');
  });

  it('cuts text that is too long and marks the cut', () => {
    expect(clip('abcdefghij', 5)).toBe('abcd…');
    expect(clip('abcde', 5)).toBe('abcde');
    expect(clip('a b c d e', 5)).toBe('a b …');
    expect(clip('a'.repeat(100))).toBe('a'.repeat(100));
    expect(clip(`${'a'.repeat(100)} b`)).toBe(`${'a'.repeat(99)}…`);
    expect(clip('abcdefghij', 1)).toBe('…');
  });

  it('cuts where the whole line would be cut, wherever its breaks fall', () => {
    // The result of flattening the whole text first, which is what the cut has to agree with.
    const whole = (text: string, max: number): string => {
      const flat = text.replace(/\s+/g, ' ').trim();
      return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
    };
    let seed = 20261220;
    const next = (): number => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const alphabet = 'ab .\n\t';
    for (let round = 0; round < 4000; round++) {
      const length = Math.floor(next() * next() * 900);
      let text = '';
      for (let i = 0; i < length; i++) text += alphabet[Math.floor(next() * alphabet.length)];
      const max = [1, 2, 5, 60, 100][Math.floor(next() * 5)]!;
      expect(clip(text, max), JSON.stringify({ text, max })).toBe(whole(text, max));
    }
  });
});
