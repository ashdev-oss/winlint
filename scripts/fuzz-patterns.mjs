// Checks the reading of ignore patterns against git itself, on random patterns.
//
// A .gitignore of random patterns is written into a scratch repository full of awkward file
// names, git is asked which files it ignores, winlint is asked the same, and every disagreement
// is printed. The patterns come from a seed, so that a failure can be replayed:
//
//   node scripts/fuzz-patterns.mjs [sets] [seed] [strict]
//
// The third argument asks git and winlint to count letter case, as on Linux. Left out, both
// follow the platform, as they do for a user. Needs `npm run build` first.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [sets, seed, third] = [Number(process.argv[2] ?? 300), Number(process.argv[3] ?? 1), process.argv[4]];
const strict = third === 'strict';
if (!Number.isInteger(sets) || sets < 1 || !Number.isInteger(seed)) {
  console.error('usage: node scripts/fuzz-patterns.mjs [sets] [seed] [strict]');
  process.exit(2);
}

let matcher;
try {
  matcher = await import(new URL('../dist/ignore.js', import.meta.url).href);
} catch (error) {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  console.error('dist/ignore.js is missing. Run `npm run build` first.');
  process.exit(2);
}

// A generator that repeats from the seed.
function generator(initial) {
  let state = initial >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
const random = generator(seed);
const pick = (items) => items[Math.floor(random() * items.length)];
const chance = (share) => random() < share;
const many = (max) => Math.floor(random() * (max + 1));

// Every character a pattern may hold. The ones a disk can't put in a name are there too: a
// pattern with one meets nothing, and git and winlint have to agree on that as well.
const CHARS = [...'abcmnoDEQZz059-_.^!\'~#=&%$+@()[]{} ;,éÄÃ€"<>:|*?\\/'];
const WORDS = ['a', 'b', 'ab', 'Ab', 'aB', 'AB', 'abc', 'abc.js', 'js', 'md', 'src', 'dist', 'build', 'deep', 'node_modules', 'README', 'readMe', 'x', 'y', 'xy', 'é', 'Ä', 'sub', 'pkg', 'index', 'a-b', 'a_b', 'a.b'];
const CLASSES = ['[:alpha:]', '[:digit:]', '[:upper:]', '[:lower:]', '[:punct:]', '[:space:]', '[:alnum:]', '[:xdigit:]', '[:blank:]', '[:cntrl:]', '[:print:]', '[:graph:]', '[:word:]', '[:foo:]', '[:ALPHA:]', '[:alpha]', '[: :]', '[[:alpha:]]', '[[.a.]]', '[[=a=]]', '[[:^alpha:]]', '[:alpha:][:digit:]', '[:alpha:]-z', 'a-[:alpha:]', '[[:alpha:]', '9[:alpha:]', '[:digit:]-a'];
const ESCAPABLE = [...'*?[]\\()!|".,;:^-adnrsstwxb0129é{}$#/ '];

function bracketItem() {
  switch (pick(['char', 'char', 'char', 'char', 'range', 'range', 'escape', 'class', 'open', 'close', 'dash', 'colon', 'space'])) {
    case 'char':
      return pick(CHARS);
    case 'range': {
      const pair = [pick([...'az09AZ-.]^_abcXY']), pick([...'az09AZ-.]^_abcXY'])];
      return chance(0.5) ? pair : pair.reverse();
    }
    case 'escape':
      return `\\${pick(ESCAPABLE)}`;
    case 'class':
      return pick(CLASSES);
    case 'open':
      return '[';
    case 'close':
      return ']';
    case 'dash':
      return '-';
    case 'colon':
      return ':';
    default:
      return ' ';
  }
}

function bracket() {
  let text = '[';
  if (chance(0.3)) text += pick(['!', '^']);
  for (let i = many(4); i > 0; i--) text += bracketItem();
  // Now and then the bracket is left open.
  if (chance(0.93)) text += ']';
  return text;
}

function piece() {
  switch (pick(['char', 'word', 'word', 'word', 'star', 'star', 'globstar', 'globstar', 'question', 'slash', 'escape', 'bracket', 'bracket', 'bracket', 'paren', 'brace', 'bar', 'bang', 'quote'])) {
    case 'char':
      return pick(CHARS);
    case 'word':
      return pick(WORDS);
    case 'star':
      return pick(['*', '*.*', '.*']);
    case 'globstar':
      return pick(['**', '**/', '/**', '/**/', '**/*', 'a/**', '**/a', 'src/**', '**/src/**', '***']);
    case 'question':
      return pick(['?', '??', '?*']);
    case 'slash':
      return '/';
    case 'escape':
      return `\\${pick(ESCAPABLE)}`;
    case 'bracket':
      return bracket();
    case 'paren':
      return pick(['(', ')', '(a)', '(a|b)', 'x(a)', ')(', '(a)*']);
    case 'brace':
      return pick(['{', '}', '{a,b}', '{a}', '{}', 'a{b}c']);
    case 'bar':
      return '|';
    case 'bang':
      return '!';
    default:
      return '"';
  }
}

function pattern() {
  let text = '';
  for (let i = 1 + many(4); i > 0; i--) text += piece();
  if (chance(0.15)) text = `/${text}`;
  if (chance(0.15)) text += '/';
  if (chance(0.2) && !text.startsWith('!')) text = `!${text}`;
  return text;
}

// Files with awkward names. No two differ only by letter case, as Windows and macOS can't hold both.
const files = [];
for (const char of [...'abcmnoDEQZz059-_.^!\'`~#=&%$+@()[]{} ;,éÄÃ€']) files.push(`x${char}y.js`);
files.push(
  'a.js', 'b.js', 'z.js', 'ab.js', 'Ab.js', 'aB.js', 'AB.js', 'abc.js', 'AbC.js', 'a.md', 'b.tmp', 'a.log', 'README.md', 'readMe.txt', 'x.js', 'y.js', 'xy.js', 'ba', 'bab', 'a-b.js',
  'a_b.js', 'a.b.c', 'a b.js', 'é.js', 'Ä.js', 'à.js', '€.js', '.hidden', '.env', '.a.js', '..foo', '.gitignore', 'src/.hidden',
  'src/a.js', 'src/b.js', 'src/ab.js', 'src/deep/c.js', 'src/deep/deeper/d.js', 'dist/x.js', 'dist/sub/y.js', 'a/dist/b.js', 'build/out.js', 'build/.env',
  'node_modules/pkg/index.js', 'A/B.js', 'A/c.js', 'a/b/c/d.js', 'ab/c.js', 'x[y/z.js', 'x]y/a.js', '(a)/b.js', 'é/à.js', 'é/x.js', 'x y/z.js', 'a/.b/c.js', 'x]y/ab.js/e.js', 'x]y/ab.js/x.js',
);

const folder = mkdtempSync(path.join(tmpdir(), 'winlint-fuzz-'));
try {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    writeFileSync(path.join(folder, file), 'x');
  }
  // The user's own git configuration is left out, so that the answer is git's and not a setting's.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (args) => execFileSync('git', ['-c', 'core.excludesFile=', ...(strict ? ['-c', 'core.ignorecase=false'] : []), ...args], { cwd: folder, encoding: 'utf8', env });
  git(['init', '-q']);
  const walk = (relative) => readdirSync(path.join(folder, relative), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(`${relative}${entry.name}/`) : [`${relative}${entry.name}`]));
  // `.gitignore` is rewritten for every set, so it is never compared.
  const compared = walk('').filter((file) => !file.startsWith('.git/') && file !== '.gitignore');
  const options = strict ? { ignoreCase: false } : {};

  console.log(`${sets} pattern sets, seed ${seed}, ${strict ? 'letter case counts' : 'letter case as the platform counts it'}: ${compared.length} files in the scratch repository`);
  let mismatches = 0;
  for (let i = 0; i < sets && mismatches < 25; i++) {
    const patterns = [];
    for (let n = 1 + many(3); n > 0; n--) patterns.push(pattern());
    const text = `${patterns.join('\n')}\n`;
    writeFileSync(path.join(folder, '.gitignore'), text);
    const byGit = new Set(git(['ls-files', '--others', '--ignored', '--exclude-standard', '-z']).split('\0').filter(Boolean));
    const isIgnored = matcher.createIgnoreMatcher(matcher.parseGitignore(text), options);
    const byWinlint = new Set(compared.filter((file) => isIgnored(file)));
    const wrong = compared.filter((file) => byGit.has(file) !== byWinlint.has(file));
    if (wrong.length === 0) continue;
    mismatches++;
    console.log(`MISMATCH, set ${i + 1}: ${JSON.stringify(patterns)}`);
    for (const file of wrong.slice(0, 8)) console.log(`    ${JSON.stringify(file)}: git ${byGit.has(file) ? 'ignores' : 'keeps'} it, winlint ${byWinlint.has(file) ? 'ignores' : 'keeps'} it`);
  }
  console.log(mismatches === 0 ? `No disagreement with git in ${sets} pattern sets.` : `${mismatches} of the pattern sets disagree with git.${mismatches === 25 ? ' Stopped at 25.' : ''}`);
  process.exitCode = mismatches === 0 ? 0 : 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
}
