export interface Position {
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
}

/** Removes the byte-order mark that some Windows editors put in front of a file. */
export function withoutByteOrderMark(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Finds where each key under the top-level "scripts" object starts in a
 * package.json file, so findings can point at the line they came from.
 */
export function scriptKeyPositions(text: string): Map<string, Position> {
  const positions = new Map<string, Position>();
  const length = text.length;
  const path: string[] = [];
  let i = 0;

  const skipSpace = (): void => {
    while (i < length && /\s/.test(text[i]!)) i++;
  };
  // Reads the string that starts at `i`, which must be a double quote.
  const readString = (): string => {
    let raw = '"';
    i++;
    while (i < length && text[i] !== '"') {
      if (text[i] === '\\' && i + 1 < length) {
        raw += text[i]! + text[i + 1]!;
        i += 2;
      } else {
        raw += text[i++]!;
      }
    }
    i++;
    return JSON.parse(`${raw}"`) as string;
  };
  // Script keys are visited in increasing source-offset order. Track position with
  // a single monotonic cursor instead of rescanning the entire prefix for every key.
  let positionCursor = 0;
  let line = 1;
  let lineStart = 0;
  const positionOf = (offset: number): Position => {
    while (positionCursor < offset) {
      if (text[positionCursor] === '\n') { line++; lineStart = positionCursor + 1; }
      positionCursor++;
    }
    return { line, column: offset - lineStart + 1 };
  };

  const value = (): void => {
    skipSpace();
    const char = text[i];
    if (char === '"') {
      readString();
    } else if (char === '{') {
      object();
    } else if (char === '[') {
      array();
    } else {
      while (i < length && !/[,\]}]/.test(text[i]!)) i++;
    }
  };
  const array = (): void => {
    i++;
    skipSpace();
    while (i < length && text[i] !== ']') {
      value();
      skipSpace();
      if (text[i] === ',') i++;
      skipSpace();
    }
    i++;
  };
  const object = (): void => {
    i++;
    skipSpace();
    while (i < length && text[i] !== '}') {
      const keyStart = i;
      const key = readString();
      skipSpace();
      if (text[i] === ':') i++;
      path.push(key);
      if (path.length === 2 && path[0] === 'scripts') positions.set(key, positionOf(keyStart));
      value();
      path.pop();
      skipSpace();
      if (text[i] === ',') i++;
      skipSpace();
    }
    i++;
  };

  try {
    value();
  } catch {
    // The caller already parsed the file with JSON.parse, so a failure here
    // only costs line numbers.
  }
  return positions;
}
