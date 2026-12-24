import { parse, type ParserOptions } from '@babel/parser';
import { commandProblem, isPosixShell, NPM_SHIMS } from '../commands.js';
import { clip, diagnostic } from '../diagnostic.js';
import { analyzeScript, type ShellFinding } from '../shell.js';
import type { Diagnostic, RuleId } from '../types.js';

/** The small part of Babel's AST that this file relies on. */
interface AstNode {
  type: string;
  start: number;
  end: number;
  loc?: { start: { line: number; column: number } };
  [key: string]: any;
}

interface Binding {
  module: string;
  name: string;
}

interface Bindings {
  named(name: string): Binding | undefined;
  namespace(name: string): string | undefined;
  hasLocal(name: string): boolean;
}
type KnownBinding = { module: string; name: string | null };
interface LocalBinding {
  declaration?: KnownBinding;
  init?: AstNode;
  member?: string;
  ambiguous?: boolean;
}
interface LexicalScope {
  parent: LexicalScope | null;
  kind: 'program' | 'function' | 'block';
  locals: Map<string, LocalBinding>;
}
/** The `shell` option of a child_process call. `unknown` when its value isn't written out in the call. */
type ShellOption = true | string | 'decided per platform' | 'unknown' | undefined;

const JS: ParserOptions['plugins'][] = [['jsx'], ['decorators-legacy', 'jsx'], ['flow', 'jsx']];
const TS: ParserOptions['plugins'][] = [['typescript'], ['typescript', 'decorators-legacy'], ['typescript', 'decorators']];
const TSX: ParserOptions['plugins'][] = [['typescript', 'jsx'], ['typescript', 'jsx', 'decorators-legacy'], ['typescript', 'jsx', 'decorators']];
/** Plugin sets to try, in order, for each file extension. A file with decorators needs its own set. */
const PLUGINS: Record<string, ParserOptions['plugins'][]> = {
  '.js': JS,
  '.mjs': JS,
  '.cjs': JS,
  '.jsx': [['jsx'], ['decorators-legacy', 'jsx']],
  '.ts': TS,
  '.mts': TS,
  '.cts': TS,
  '.tsx': TSX,
  // Single-file components. Which set fits is decided per file, from the script tag's `lang`.
  '.vue': JS,
  '.svelte': JS,
  '.astro': TS,
};
const COMPONENT = new Set(['.vue', '.svelte', '.astro']);
const SCRIPT_TAG = /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/g;
const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

const TEST_FOLDER =
  /(?:^|\/)(?:tests?|__tests__|testdata|test-data|test-utils|test-helpers|__fixtures__|fixtures?|__mocks__|e2e|spec|testing|integrations?|test-d|__test-d__|benchmarks?|examples?|demos?|playgrounds?|[\w.-]*[-_.]tests?|[a-z0-9]+Tests?)\//;
const TEST_SUFFIX = /(?:\.(?:test|spec|vitest|e2e)|[-.]test-d|[-_]test)\.[cm]?[jt]sx?$/i;
/** Folders, and file names, that hold code written for one platform other than Windows. */
const OTHER_PLATFORM_FOLDER = /(?:^|\/)(?:linux|mac|macos|darwin|posix|unix|bsd|wayland|x11)\//i;
const OTHER_PLATFORM_NAME = /^(?:[Ll]inux|[Mm]ac(?:[Oo][Ss])?|[Dd]arwin|[Pp]osix|[Uu]nix|[Ww]ayland|[Bb][Ss][Dd])(?=[A-Z0-9]|[._-]|$)/;
/** A file that matches neither of these can't produce a source finding, so it doesn't need parsing. */
const MAYBE_FINDING =
  /['"`](?:node:)?(?:child_process|fs(?:\/promises)?)['"`]|['"`]\/(?:tmp|var|dev|usr|bin|sbin|etc|opt|proc|sys|root)(?:\/|['"`])|['"`]~\/|process\s*\.\s*env\s*(?:\.\s*PATH\b|\[\s*['"]PATH['"])/i;
/** Names that are written in capitals and so are matched case by case. */
const MAYBE_FINDING_NAMED = /\bHOME\b/;
/** An object key that names a platform, as written or quoted: `{ linux: …, win32: … }`. */
const PLATFORM_KEY = /^(?:'|")?(?:linux|mac|macos|darwin|win32|windows|posix|unix|freebsd|openbsd|aix|sunos)(?:'|")?$/i;
/** Names a condition uses when it tells platforms apart: process.platform, isWindows, os.platform()… */
const PLATFORM_MENTION =
  /platform|win32|\bwindows(?:_nt)?\b|is_window\b|[a-z_.](?:win32|win|windows|linux|mac|darwin|posix|unix)\b|\b(?:linux|darwin|macos|mac|posix|unix)\b/i;
/** `path.posix` and `path.win32` are path helpers, not platform checks. */
const PATH_HELPER = /\bpath\s*\.\s*(?:posix|win32)\b/g;
/** Rules about commands that only exist on Windows. In code that only runs there, those commands are right. */
const WINDOWS_ONLY = new Set<RuleId>(['windows-command', 'windows-script']);
/** Where code runs, as far as the conditions around it say. `nowhere` is code that no platform reaches. */
type Runs = 'anywhere' | 'windows' | 'elsewhere' | 'unknown' | 'nowhere';
/** Platforms as bits: 1 is Windows and 2 is every other platform. */
const ON_WINDOWS = 1;
const ON_OTHERS = 2;
const EVERYWHERE = ON_WINDOWS | ON_OTHERS;
/** The platforms code can run on: from the ones it certainly runs on to the ones it can. */
type Reach = [number, number];
/**
 * What a condition says about platforms: where it holds, and where it fails. `[0, EVERYWHERE]`
 * for both is a condition that can't be read.
 */
interface Condition {
  holds: Reach;
  fails: Reach;
}
/** Node types that hold a function body. */
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod', 'ClassMethod', 'ClassPrivateMethod']);
const ANYWHERE: Reach = [0, EVERYWHERE];
const UNREADABLE: Condition = { holds: ANYWHERE, fails: ANYWHERE };
/** A condition that holds exactly on these platforms. */
const holdsOn = (platforms: number): Condition => {
  const fails = EVERYWHERE & ~platforms;
  return { holds: [platforms, platforms], fails: [fails, fails] };
};
const both = (a: Condition, b: Condition): Condition => ({
  holds: [a.holds[0] & b.holds[0], a.holds[1] & b.holds[1]],
  fails: [a.fails[0] | b.fails[0], a.fails[1] | b.fails[1]],
});
const either = (a: Condition, b: Condition): Condition => ({
  holds: [a.holds[0] | b.holds[0], a.holds[1] | b.holds[1]],
  fails: [a.fails[0] & b.fails[0], a.fails[1] & b.fails[1]],
});
/** Where a branch runs. What can run anywhere may, what can only run somewhere else never runs on Windows. */
const runsOn = ([least, most]: Reach): Runs =>
  most === 0 ? 'nowhere' : least === 0 && most === EVERYWHERE ? 'unknown' : most === EVERYWHERE ? 'anywhere' : most === ON_WINDOWS ? 'windows' : 'elsewhere';
/** A value compared with the platform: `process.platform === "win32"`, `platform.startsWith("win")`. */
const WINDOWS_NAME = /^['"]?(?:win|win32|windows|windows_nt)['"]?$/i;
const OTHER_NAME = /^['"]?(?:linux|darwin|mac|macos|posix|unix|freebsd|openbsd|netbsd|aix|sunos|android|cygwin)['"]?$/i;
/** A flag that holds the answer: `isWindows`, `isMac`. */
const WINDOWS_FLAG = /^(?:is[_]?windows(?:nt)?|is[_]?win32|is[_]?win|is_window|windows|win32|on[_]?windows)$/i;
const OTHER_FLAG = /^(?:is[_]?(?:linux|mac|macos|darwin|posix|unix|bsd|freebsd|android|ios)|(?:linux|darwin|macos|posix|unix|bsd|android))$/i;

const SKIPPED_KEYS = new Set([
  'loc',
  'range',
  'extra',
  'start',
  'end',
  'leadingComments',
  'trailingComments',
  'innerComments',
  'comments',
  'errors',
  'tokens',
]);
/** Wrappers that hold the value in `argument`, `expression` or `callee`. */
const UNWRAPPER = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'TSNonNullExpression',
  'TSInstantiationExpression',
  'TypeCastExpression',
  'ParenthesizedExpression',
  'ChainExpression',
]);
const CHILD_PROCESS = 'child_process';
const FILE_SYSTEM = new Set(['fs', 'fs/promises']);
const SPAWNERS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);
const POSIX_PATH = /^\/(?:tmp|var\/(?:tmp|folders|log|run|lib|cache)|dev|usr|bin|sbin|etc|opt|proc|sys|root)(?:\/|$)|^~\//;
const PATH_ON_ENV = /process\s*\.\s*env\s*(?:\.\s*path\b|\[\s*['"]path['"]\s*\])/i;

export function isSourceFile(path: string): boolean {
  if (path.endsWith('.d.ts')) return false;
  const dot = path.lastIndexOf('.');
  return dot !== -1 && Object.hasOwn(PLUGINS, path.slice(dot).toLowerCase());
}

/**
 * The script of a single-file component, with the template blanked out. Each
 * blanked character is replaced by a space and line breaks are kept, so every
 * position in the result is the position in the file.
 */
function componentScript(extension: string, file: string): { code: string; typescript: boolean } | null {
  const code = file.split('');
  const blank = (from: number, to: number): void => {
    for (let i = Math.max(0, from); i < Math.min(to, code.length); i++) if (code[i] !== '\n') code[i] = ' ';
  };
  let typescript = extension === '.astro';
  let found = false;

  // Astro's front matter, between two --- lines at the top, is TypeScript.
  const matter = FRONT_MATTER.exec(file);
  if (matter && matter.index === 0) {
    found = true;
    const start = matter[0].indexOf('\n') + 1;
    let closing = start + matter[1]!.length;
    blank(0, start);
    while (file[closing] === '\r' || file[closing] === '\n') closing++;
    blank(closing, matter[0].length);
  }

  for (const match of file.matchAll(SCRIPT_TAG)) {
    const content = match.index + match[0].indexOf('>') + 1;
    found = true;
    if (/\blang\s*=\s*["']?tsx?\b/i.test(match[1] ?? '')) typescript = true;
    blank(match.index, content);
    blank(content + match[2]!.length, match.index + match[0].length);
  }
  return found ? { code: code.join(''), typescript } : null;
}

/** Reports whether a file holds tests, their fixtures, or example and benchmark code. */
export function isTestFile(path: string): boolean {
  return TEST_FOLDER.test(path) || TEST_SUFFIX.test(path);
}

/** Reports whether a file is named for a platform other than Windows, such as `mac/sign.ts` or `LinuxUpdater.ts`. */
export function isForOtherPlatform(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return OTHER_PLATFORM_FOLDER.test(path) || OTHER_PLATFORM_NAME.test(name);
}

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as AstNode).type === 'string';
}

function unwrap(expression: AstNode | null | undefined): AstNode | null {
  let node = expression ?? null;
  while (node && UNWRAPPER.has(node.type)) node = (node.argument ?? node.expression ?? node.callee ?? null) as AstNode | null;
  return node;
}

function normalizeModule(name: string): string {
  return name.replace(/^node:/, '');
}

/** When `init` imports a module (import, require or await import), returns its name. */
function requireModule(init: AstNode | null | undefined, bindings: Bindings): string | null {
  const awaited = unwrap(init);
  const call = awaited?.type === 'AwaitExpression' ? unwrap(awaited.argument) : awaited;
  if (!call || call.type !== 'CallExpression') return null;
  const argument: AstNode | undefined = call.arguments?.[0];
  if (!argument || argument.type !== 'StringLiteral') return null;
  const callee = unwrap(call.callee);
  if (callee?.type === 'Import') return String(argument.value);
  if (callee?.type === 'Identifier' && callee.name === 'require' && !bindings.hasLocal('require')) return String(argument.value);
  return null;
}

/** For `promisify(exec)`, the child_process function it wraps. */
function promisified(init: AstNode | null | undefined, bindings: Bindings): Binding | null {
  const call = unwrap(init);
  if (!call || call.type !== 'CallExpression') return null;
  const wrapper = resolveCallee(call.callee, bindings);
  if (wrapper?.module !== 'util' || wrapper.name !== 'promisify') return null;
  const argument = unwrap(call.arguments?.[0]);
  if (!argument || argument.type !== 'Identifier') return null;
  const inner = bindings.named(argument.name);
  return inner?.module === CHILD_PROCESS ? inner : null;
}

function propertyName(property: AstNode, computed: boolean): string | null {
  if (computed) return property.type === 'StringLiteral' ? String(property.value) : null;
  return property.type === 'Identifier' ? property.name : null;
}

function moduleOf(object: AstNode | null | undefined, bindings: Bindings): string | null {
  const node = unwrap(object);
  if (!node) return null;
  if (node.type === 'Identifier') {
    const namespace = bindings.namespace(node.name);
    if (namespace) return namespace;
    // `import { promises as fsp } from 'fs'` binds the promise API under a name of its own.
    const named = bindings.named(node.name);
    return named?.module === 'fs' && named.name === 'promises' ? 'fs/promises' : null;
  }
  // `fs.promises` and `require('fs').promises`
  const member = node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression';
  if (member && propertyName(node.property, node.computed === true) === 'promises') {
    return moduleOf(node.object, bindings) === 'fs' ? 'fs/promises' : null;
  }
  const required = requireModule(node, bindings);
  return required === null ? null : normalizeModule(required);
}

function resolveCallee(callee: AstNode | null | undefined, bindings: Bindings): Binding | null {
  const node = unwrap(callee);
  if (!node) return null;
  if (node.type === 'Identifier') return bindings.named(node.name) ?? null;
  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return null;
  const module = moduleOf(node.object, bindings);
  if (!module) return null;
  const name = propertyName(node.property, node.computed === true);
  return name === null ? null : { module, name };
}

/** Binding patterns, including shadowing parameters, are declarations rather than references. */
function declaredNames(pattern: AstNode | null | undefined): string[] {
  if (!pattern) return [];
  const names: string[] = [];
  const todo: AstNode[] = [pattern];
  while (todo.length) {
    const node = todo.pop()!;
    if (node.type === 'Identifier') names.push(node.name);
    else if (node.type === 'AssignmentPattern') todo.push(node.left);
    else if (node.type === 'RestElement') todo.push(node.argument);
    else if (node.type === 'TSParameterProperty') todo.push(node.parameter);
    else if (node.type === 'ArrayPattern') {
      for (const element of node.elements ?? []) if (element) todo.push(element);
    } else if (node.type === 'ObjectPattern') {
      for (const property of node.properties ?? []) {
        if (property.type === 'RestElement') todo.push(property.argument);
        else if (property.type === 'ObjectProperty') todo.push(property.value);
      }
    }
  }
  return names;
}

function staticString(expression: AstNode | null | undefined): { text: string; dynamic: boolean } | null {
  const node = unwrap(expression);
  if (!node) return null;
  switch (node.type) {
    case 'StringLiteral':
      return { text: String(node.value), dynamic: false };
    case 'TemplateLiteral': {
      const quasis: AstNode[] = node.quasis ?? [];
      return {
        text: quasis.map((quasi) => String(quasi.value?.cooked ?? '')).join('…'),
        dynamic: (node.expressions ?? []).length > 0,
      };
    }
    case 'BinaryExpression': {
      if (node.operator !== '+') return null;
      // The parser reads a chain of + without going deeper each time, so this doesn't either.
      const rest: AstNode[] = [];
      let first: AstNode = node;
      while (first.type === 'BinaryExpression' && first.operator === '+') {
        rest.push(first.right);
        const left = unwrap(first.left);
        if (!left) return null;
        first = left;
      }
      let text = '';
      let dynamic = false;
      for (const part of [first, ...rest.reverse()]) {
        const piece = staticString(part);
        if (piece) {
          text += piece.text;
          dynamic = dynamic || piece.dynamic;
        } else {
          // A part that isn't a string, such as `file` in 'cat ' + file, can be anything, like ${…} in a template.
          text += '…';
          dynamic = true;
        }
      }
      return { text, dynamic };
    }
    default:
      return null;
  }
}

function staticArray(expression: AstNode | null | undefined): string[] | null {
  const node = unwrap(expression);
  if (!node || node.type !== 'ArrayExpression') return null;
  const values: string[] = [];
  for (const element of node.elements ?? []) {
    const item = staticString(element);
    if (!item) return null;
    values.push(item.text);
  }
  return values;
}

function shellOption(expression: AstNode | null | undefined, text: string): ShellOption {
  const node = unwrap(expression);
  if (!node || node.type !== 'ObjectExpression') return undefined;
  for (const property of node.properties ?? []) {
    if (property.type !== 'ObjectProperty' || propertyName(property.key, property.computed === true) !== 'shell') continue;
    const value = unwrap(property.value);
    if (value?.type === 'BooleanLiteral') return value.value === true ? true : undefined;
    if (value?.type === 'StringLiteral') return String(value.value);
    // `shell: process.platform === 'win32'` leaves the decision to the code, so we stay out of it.
    if (value && /platform/i.test(text.slice(value.start, value.end))) return 'decided per platform';
    // `shell: isWindows` or `shell: process.env.ComSpec` comes to the same thing through a variable.
    return 'unknown';
  }
  return undefined;
}

function isCmdShim(command: string): boolean {
  const normalized = command.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  if (/\.(?:exe|com)$/i.test(base)) return false;
  return /\.(?:cmd|bat)$/i.test(base) || NPM_SHIMS.has(base.toLowerCase()) || normalized.includes('/.bin/');
}

/** Lints one JavaScript or TypeScript file. */
export function lintSource(path: string, file: string, incomplete?: () => void): Diagnostic[] {
  const extension = path.slice(path.lastIndexOf('.')).toLowerCase();
  let attempts = PLUGINS[extension];
  // For a component, only the script is code. It takes the plugin set its `lang` asks for.
  if (attempts && COMPONENT.has(extension)) {
    const script = componentScript(extension, file);
    if (!script) return [];
    attempts = script.typescript ? TSX : JS;
    file = script.code;
  }
  const text = file;
  if (!attempts || !(MAYBE_FINDING.test(text) || MAYBE_FINDING_NAMED.test(text))) return [];

  let program: AstNode | null = null;
  for (const plugins of attempts) {
    try {
      program = parse(text, {
        sourceType: 'unambiguous',
        plugins,
        errorRecovery: true,
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        allowImportExportEverywhere: true,
        allowSuperOutsideMethod: true,
      }) as unknown as AstNode;
      break;
    } catch (error) {
      // Try the next plugin set, for example Flow for a .js file that isn't plain JavaScript.
      // Anything but a syntax error, such as running out of stack, would defeat that one too.
      if (!(error instanceof SyntaxError)) { incomplete?.(); return []; }
    }
  }
  if (!program) { incomplete?.(); return []; }
  if (Array.isArray(program.errors) && program.errors.length) incomplete?.();

  const parents = new Map<AstNode, AstNode | null>();
  const walk = (root: unknown, rootParent: AstNode | null, visit: (node: AstNode) => void): void => {
    // An explicit stack, because the parser accepts trees deeper than the call stack can recurse over.
    const pending: unknown[] = [root];
    const owners: (AstNode | null)[] = [rootParent];
    while (pending.length > 0) {
      const current = pending.pop()!;
      const owner = owners.pop()!;
      if (Array.isArray(current)) {
        for (let index = current.length - 1; index >= 0; index--) {
          pending.push(current[index]);
          owners.push(owner);
        }
      } else if (isNode(current)) {
        parents.set(current, owner);
        visit(current);
        const keys = Object.keys(current);
        for (let index = keys.length - 1; index >= 0; index--) {
          const key = keys[index]!;
          if (SKIPPED_KEYS.has(key)) continue;
          pending.push(current[key]);
          owners.push(current);
        }
      }
    }
  };
  const slice = (node: AstNode | null | undefined): string => (node ? text.slice(node.start, node.end) : '');

  // Resolve names in lexical scopes. A binding declared in a nested scope cannot
  // leak out of it; unknown locals shadow known outer imports. Reassigned aliases
  // are deliberately left unknown rather than pretending to perform data-flow.
  const top: LexicalScope = { parent: null, kind: 'program', locals: new Map() };
  const scopes = new Map<AstNode, LexicalScope>();
  const blockScopes = new Set(['BlockStatement', 'CatchClause', 'ForStatement', 'ForInStatement',
    'ForOfStatement', 'SwitchStatement', 'ClassDeclaration', 'ClassExpression', 'StaticBlock', 'TSModuleBlock', 'WithStatement']);
  const lookup = (scope: LexicalScope, name: string): LocalBinding | undefined => {
    for (let current: LexicalScope | null = scope; current; current = current.parent) {
      const record = current.locals.get(name);
      if (record) return record;
    }
    return undefined;
  };
  const declare = (scope: LexicalScope, name: string, binding: LocalBinding = {}): void => {
    const prior = scope.locals.get(name);
    if (prior) prior.ambiguous = true;
    else scope.locals.set(name, binding);
  };
  const declarePattern = (scope: LexicalScope, pattern: AstNode | null | undefined): void => {
    for (const name of declaredNames(pattern)) declare(scope, name);
  };
  const functionScope = (scope: LexicalScope): LexicalScope => {
    while (scope.kind === 'block' && scope.parent) scope = scope.parent;
    return scope;
  };
  walk(program, null, (node) => {
    const parent = parents.get(node);
    const outer = parent ? scopes.get(parent) ?? top : top;
    const scope: LexicalScope = FUNCTIONS.has(node.type)
      ? { parent: outer, kind: 'function', locals: new Map() }
      : blockScopes.has(node.type)
        ? { parent: outer, kind: 'block', locals: new Map() }
        : outer;
    scopes.set(node, scope);

    if (FUNCTIONS.has(node.type)) {
      if (node.type === 'FunctionDeclaration' && node.id) declarePattern(outer, node.id);
      else if (node.type === 'FunctionExpression' && node.id) declarePattern(scope, node.id);
      for (const parameter of node.params ?? []) declarePattern(scope, parameter);
      return;
    }
    if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      if (node.id) {
        if (node.type === 'ClassDeclaration') declarePattern(outer, node.id);
        declarePattern(scope, node.id);
      }
      return;
    }
    if (node.type === 'CatchClause') { declarePattern(scope, node.param); return; }
    if (node.type === 'ImportDeclaration') {
      const module = normalizeModule(String(node.source?.value ?? ''));
      for (const specifier of node.specifiers ?? []) {
        if (node.importKind === 'type' || node.importKind === 'typeof' || specifier.importKind === 'type' || specifier.importKind === 'typeof') {
          declare(scope, specifier.local.name);
        } else if (specifier.type === 'ImportSpecifier') {
          declare(scope, specifier.local.name, { declaration: { module, name: propertyName(specifier.imported, false) } });
        } else {
          declare(scope, specifier.local.name, { declaration: { module, name: null } });
        }
      }
      return;
    }
    if (node.type === 'TSImportEqualsDeclaration') {
      const reference = node.moduleReference;
      const source = reference?.type === 'TSExternalModuleReference' ? reference.expression : reference;
      if (node.id?.type === 'Identifier') {
        const known = source?.type === 'StringLiteral' && node.importKind !== 'type'
          ? { declaration: { module: normalizeModule(String(source.value)), name: null } } : {};
        declare(scope, node.id.name, known);
      }
      return;
    }
    if (node.type === 'VariableDeclarator') {
      const where = parent?.type === 'VariableDeclaration' && parent.kind === 'var' ? functionScope(scope) : scope;
      const init = isNode(node.init) ? node.init : undefined;
      if (node.id?.type === 'Identifier') { declare(where, node.id.name, init ? { init } : {}); return; }
      // The simple destructuring form is provable when its initializer resolves to a module.
      if (node.id?.type === 'ObjectPattern') {
        for (const property of node.id.properties ?? []) {
          const member = property.type === 'ObjectProperty' ? propertyName(property.key, property.computed === true) : null;
          if (init && member !== null && property.value?.type === 'Identifier') {
            declare(where, property.value.name, { init, member });
          } else declarePattern(where, property.type === 'RestElement' ? property.argument : property.value);
        }
      } else declarePattern(where, node.id);
    }
  });

  // Mark mutations only after all declarations exist (hoisting and shadowing
  // are visible even if the declaration appears later in the file).
  walk(program, null, (node) => {
    const target = node.type === 'AssignmentExpression' ? node.left
      : node.type === 'UpdateExpression' ? node.argument
      : (node.type === 'ForInStatement' || node.type === 'ForOfStatement') && node.left?.type !== 'VariableDeclaration' ? node.left : null;
    if (!target) return;
    const scope = scopes.get(node) ?? top;
    const left = unwrap(target);
    const names = declaredNames(left);
    // A namespace object may have been patched by an assignment. Do not assume
    // its original module members after a direct property mutation.
    if (left?.type === 'MemberExpression' && left.object?.type === 'Identifier') names.push(left.object.name);
    for (const name of names) {
      const binding = lookup(scope, name);
      if (binding) binding.ambiguous = true;
    }
  });

  const resolved = new Map<LocalBinding, KnownBinding | null>();
  const resolving = new Set<LocalBinding>();
  const bindingsAt = (node: AstNode): Bindings => {
    const scope = scopes.get(node) ?? top;
    const resolveName = (name: string): KnownBinding | null => {
      const binding = lookup(scope, name);
      if (!binding || binding.ambiguous || resolving.has(binding) || resolving.size >= 128) return null;
      if (resolved.has(binding)) return resolved.get(binding) ?? null;
      if (binding.declaration) return binding.declaration;
      if (!binding.init) return null;
      resolving.add(binding);
      try {
        const context = bindingsAt(binding.init);
        let known: KnownBinding | null = null;
        if (binding.member !== undefined) {
          const module = moduleOf(binding.init, context);
          if (module) known = { module, name: binding.member };
        } else {
          const wrapped = promisified(binding.init, context) ?? resolveCallee(binding.init, context);
          if (wrapped) known = wrapped;
          else {
            const module = moduleOf(binding.init, context);
            if (module) known = { module, name: null };
          }
        }
        resolved.set(binding, known);
        return known;
      } finally { resolving.delete(binding); }
    };
    return {
      named: name => {
        const known = resolveName(name);
        return known && known.name !== null ? { module: known.module, name: known.name } : undefined;
      },
      namespace: name => {
        const known = resolveName(name);
        return known && known.name === null ? known.module : undefined;
      },
      hasLocal: name => lookup(scope, name) !== undefined,
    };
  };

  // Tests and example code run where they are known to work, and code written for another platform
  // never runs on Windows, so both are left alone. spawn-cmd is the exception: it fails everywhere.
  const leaveAlone = isTestFile(path) || isForOtherPlatform(path);
  const lines = text.split(/\r?\n/);
  const disabledOn = (line: number, rule: string): boolean => {
    const silenced = (source: string | undefined, kind: RegExp): boolean => {
      if (!source) return false;
      const match = /winlint-disable-(next-)?line\b\s*([^\n*]*)/.exec(source);
      return match !== null && kind.test(match[1] ?? '') && (match[2]!.trim() === '' || match[2]!.split(/[\s,]+/).includes(rule));
    };
    // A `disable-next-line` comment on the line before, or a `disable-line` comment on the finding's own line.
    return silenced(lines[line - 2], /^next-$/) || silenced(lines[line - 1], /^$/);
  };

  // For reading conditions: comments are blanked out, because a mention of a platform in one
  // says nothing about the code, and path.posix is a path helper, not a platform check.
  const blanked = text.split('');
  for (const comment of (program.comments ?? []) as AstNode[]) {
    for (let i = comment.start; i < comment.end; i++) if (blanked[i] !== '\n') blanked[i] = ' ';
  }
  const code = blanked.join('');
  const read = (node: AstNode): string => code.slice(node.start, node.end).replace(PATH_HELPER, '');
  const codeSlice = (node: AstNode | null | undefined): string => (node ? read(node) : '');

  const diagnostics: Diagnostic[] = [];
  // The nodes that already carry a finding, so that one call isn't reported twice for the same text.
  const reported = new WeakSet<AstNode>();
  const report = (rule: RuleId, message: string, node: AstNode, suggestion?: string): void => {
    if (leaveAlone && rule !== 'spawn-cmd') return;
    // A template literal is reported at its backtick.
    const located = node.type === 'TemplateElement' ? (parents.get(node) ?? node) : node;
    // Code that no platform reaches has no problem, and in code that only runs on
    // Windows, a Windows-only command is the right one to use.
    const runs = whereItRuns(node);
    if (runs === 'nowhere' || (WINDOWS_ONLY.has(rule) && runs === 'windows')) return;
    const line = located.loc?.start.line;
    const column = located.loc?.start.column;
    if (line !== undefined && disabledOn(line, rule)) return;
    reported.add(node);
    diagnostics.push(
      diagnostic(rule, message, { file: path, line, column: column === undefined ? undefined : column + 1 }, {
        suggestion,
        evidence: clip(slice(located)),
      }),
    );
  };
  const reportShell = (findings: ShellFinding[], node: AstNode): void => {
    for (const finding of findings) report(finding.rule, finding.message, node, finding.suggestion);
  };

  const mentionsPlatform = new WeakMap<AstNode, boolean>();
  const mentions = (part: unknown): boolean => {
    if (!isNode(part)) return false;
    let result = mentionsPlatform.get(part);
    if (result === undefined) {
      result = PLATFORM_MENTION.test(read(part));
      mentionsPlatform.set(part, result);
    }
    return result;
  };
  // For deciding whether a function was written with platforms in mind, a comment counts as well as
  // code. For reading a condition it doesn't: a mention of a platform in one says nothing about the code.
  const platformAware = (part: unknown): boolean => isNode(part) && PLATFORM_MENTION.test(text.slice(part.start, part.end).replace(PATH_HELPER, ''));

  /** Reads a simple condition: one that isn't built from others with `!`, `&&` or `||`. */
  const simpleCondition = (node: AstNode): Condition => {
    let text = read(node).replace(/\s+/g, '');
    // Peel brackets round the whole condition, as in `(isWindows)`.
    let opened = 0;
    while (text.startsWith('(')) {
      opened++;
      text = text.slice(1);
    }
    for (; opened > 0 && text.endsWith(')'); opened--) text = text.slice(0, -1);
    const named = (name: string): number | undefined => (WINDOWS_NAME.test(name) ? ON_WINDOWS : OTHER_NAME.test(name) ? ON_OTHERS : undefined);
    // Something that holds the platform: `process.platform`, `os.type()`, `flags.isWindows`.
    const holder = '(?:[\\w$]+\\.)*[\\w$]+(?:\\(\\))?';
    const compared = new RegExp(`^${holder}(===|==|!==|!=)(['"])([^'"]+)\\2$`).exec(text);
    const reversed = new RegExp(`^(['"])([^'"]+)\\1(===|==|!==|!=)${holder}$`).exec(text);
    const part = new RegExp(`^${holder}\\.(?:startsWith|includes)\\((['"])([^'"]+)\\1\\)?$`).exec(text);
    const alone = /^(['"])([^'"]+)\1$/.exec(text);
    const flag = text.split('.').pop()!;
    let platforms: number | undefined;
    if (compared) platforms = named(compared[3]!);
    else if (reversed) platforms = named(reversed[2]!);
    else if (part) platforms = named(part[2]!);
    else if (alone) platforms = named(alone[2]!);
    else if (/^\[[^\]]*\]\.includes\((?:[\w$]+\.)*[\w$]+\)$/.test(text)) {
      // `['win32', 'darwin'].includes(process.platform)`
      platforms = 0;
      for (const item of text.slice(1, text.indexOf(']')).split(',')) {
        const one = /^(['"])([^'"]+)\1$/.exec(item);
        const ofOne = one ? named(one[2]!) : undefined;
        if (ofOne === undefined) {
          platforms = undefined;
          break;
        }
        platforms |= ofOne;
      }
    } else if (/^\/\^win[^/]*\/[a-z]*\.test\((?:[\w$]+\.)*[\w$]+\)$/i.test(text)) platforms = ON_WINDOWS;
    else if (/^(?:[\w$]+\.)*[\w$]+$/.test(text)) platforms = WINDOWS_FLAG.test(flag) ? ON_WINDOWS : OTHER_FLAG.test(flag) ? ON_OTHERS : undefined;
    // `!==` and `!=` hold everywhere but on the platform named.
    const negative = compared ? compared[1] === '!==' || compared[1] === '!=' : reversed?.[3] === '!==' || reversed?.[3] === '!=';
    return platforms === undefined ? UNREADABLE : holdsOn(negative ? (EVERYWHERE & ~platforms) : platforms);
  };

  /** Reads a condition: where does it hold, and where does it fail? */
  const conditionOf = (test: AstNode): Condition => {
    const node = unwrap(test);
    if (!node) return UNREADABLE;
    if (node.type === 'UnaryExpression' && node.operator === '!') {
      const inner = conditionOf(node.argument as AstNode);
      return { holds: inner.fails, fails: inner.holds };
    }
    if (node.type === 'LogicalExpression' && node.operator === '&&') return both(conditionOf(node.left as AstNode), conditionOf(node.right as AstNode));
    if (node.type === 'LogicalExpression' && node.operator === '||') return either(conditionOf(node.left as AstNode), conditionOf(node.right as AstNode));
    return simpleCondition(node);
  };

  const isExit = (node: AstNode): boolean =>
    node.type === 'ReturnStatement' || node.type === 'ThrowStatement' || (node.type === 'CallExpression' && /^process\s*\.\s*exit\s*\(/.test(codeSlice(node)));
  const skipsRest = (node: AstNode): boolean => isExit(node) || node.type === 'BreakStatement' || node.type === 'ContinueStatement';

  /**
   * True when nothing after the statement runs in the same block: it returns, throws,
   * exits the process or, unless `leaving` is given, breaks out of the block.
   */
  const leaves = (statement: unknown, leaving: (node: AstNode) => boolean = skipsRest): boolean => {
    const node = unwrap(statement as AstNode | null);
    if (!node) return false;
    if (node.type === 'ExpressionStatement') return leaves(node.expression, leaving);
    // `if (a) return; else if (b) return;` leaves when both of its branches do.
    if (node.type === 'IfStatement') return leaves(node.consequent, leaving) && !!node.alternate && leaves(node.alternate, leaving);
    if (node.type === 'BlockStatement') return leaves(node.body?.[node.body.length - 1], leaving);
    return leaving(node);
  };

  /**
   * What an earlier statement in a block says about the statements after it. When
   * one of its branches leaves on some platforms, the rest runs on the others: after
   * `if (isWindows) process.exit()` they run off Windows. `null` when the statement
   * says nothing, `unknown` when it does in a way that can't be read.
   */
  const afterStatement = (statement: AstNode): Runs | null => {
    const expression = statement.type === 'ExpressionStatement' ? (unwrap(statement.expression) ?? statement) : statement;
    // `isWindows || process.exit()` leaves the rest to run where isWindows holds, and `isWindows && process.exit()` where it fails.
    if (expression.type === 'LogicalExpression') {
      if (!mentions(expression.left) || !leaves(expression.right)) return null;
      const condition = conditionOf(expression.left as AstNode);
      return runsOn(expression.operator === '||' ? condition.holds : condition.fails);
    }
    if (expression.type === 'IfStatement') {
      // An exit that has nothing to do with the platform says nothing.
      if (!mentions(expression.test)) return null;
      const thenLeaves = leaves(expression.consequent);
      const elseLeaves = !!expression.alternate && leaves(expression.alternate);
      if (!(thenLeaves || elseLeaves)) return null;
      const condition = conditionOf(expression.test as AstNode);
      // The rest runs where the branch that leaves doesn't.
      if (thenLeaves && elseLeaves) return 'nowhere';
      return runsOn(thenLeaves ? condition.fails : condition.holds);
    }
    // From which platforms a switch that says something about them leaves through one of its cases can't be told.
    const leavesFromCase = (expression.cases ?? []).some((one: AstNode) => (one.consequent ?? []).some((part: AstNode) => leaves(part, isExit)));
    const aboutPlatforms = mentions(expression.discriminant) || (expression.cases ?? []).some((one: AstNode) => mentions(one.test));
    return expression.type === 'SwitchStatement' && leavesFromCase && aboutPlatforms ? 'unknown' : null;
  };

  /**
   * Where the code around a node runs, as far as the conditions around it say.
   * An `if`, ternary, `&&`, switch or test filter on the platform decides it, and
   * so does an earlier statement in the same block that leaves for one platform.
   */
  const workOut = (node: AstNode): Runs => {
    let switchCase: AstNode | null = null;
    let inFunction = false;
    for (let child = node, parent = parents.get(node) ?? null; parent; child = parent, parent = parents.get(parent) ?? null) {
      if (parent.type === 'SwitchCase') switchCase = parent;
      if (parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') {
        if (child === parent.test || !mentions(parent.test)) continue;
        // One branch runs where the condition holds and the other where it fails.
        const condition = conditionOf(parent.test as AstNode);
        return runsOn(child === parent.consequent ? condition.holds : condition.fails);
      }

      if (parent.type === 'LogicalExpression') {
        // `a && b` runs b where a holds, `a || b` where it fails.
        if (child !== parent.right || !mentions(parent.left)) continue;
        const condition = conditionOf(parent.left as AstNode);
        return runsOn(parent.operator === '||' ? condition.fails : condition.holds);
      }

      // `{ linux: () => ['/usr/bin/x'], win32: () => […] }`: the key says which platform the value is for.
      if ((parent.type === 'ObjectProperty' || parent.type === 'ObjectMethod') && parent.key !== child && PLATFORM_KEY.test(codeSlice(parent.key))) {
        return WINDOWS_NAME.test(codeSlice(parent.key)) ? 'windows' : 'elsewhere';
      }

      // `test.runIf(isWindows)(() => { … })` and `it.skipIf(!isMac)(…)`
      if ((parent.type === 'CallExpression' || parent.type === 'OptionalCallExpression') && /\.(?:runIf|skipIf)\s*\(/.test(slice(parent.callee))) {
        const inner = unwrap(parent.callee);
        const member = inner?.type === 'CallExpression' ? unwrap(inner.callee) : null;
        const isMember = member !== null && (member.type === 'MemberExpression' || member.type === 'OptionalMemberExpression');
        const method = isMember ? propertyName(member.property, member.computed === true) : null;
        const condition = inner?.type === 'CallExpression' ? unwrap(inner.arguments?.[0]) : null;
        if (method !== 'runIf' && method !== 'skipIf') continue;
        // A filter that has nothing to do with the platform says nothing.
        if (!condition || !mentions(condition)) continue;
        const filter = conditionOf(condition);
        // runIf(x) runs where x holds and skipIf(x) where it fails.
        return runsOn(method === 'runIf' ? filter.holds : filter.fails);
      }

      if (parent.type === 'SwitchStatement' && mentions(parent.discriminant)) {
        // Only a `case` that names a platform says which one.
        const test = switchCase?.test;
        return isNode(test) ? runsOn(conditionOf(test).holds) : 'unknown';
      }

      // What an earlier statement in the same block leaves to the ones after it. What leaves a block
      // outside the function around the node doesn't reach into the function.
      if (!inFunction && (parent.type === 'BlockStatement' || parent.type === 'Program') && Array.isArray(parent.body)) {
        const statements = parent.body as AstNode[];
        for (let index = statements.indexOf(child) - 1; index >= 0; index--) {
          const after = afterStatement(statements[index]!);
          if (after !== null) return after;
        }
      }

      if (FUNCTIONS.has(parent.type)) {
        inFunction = true;
        // A function that says anything about platforms may only be called on some of them.
        if (platformAware(parent.body)) return 'unknown';
      }
    }
    return 'anywhere';
  };

  const known = new WeakMap<AstNode, Runs>();
  const whereItRuns = (node: AstNode): Runs => {
    let runs = known.get(node);
    if (runs === undefined) known.set(node, (runs = workOut(node)));
    return runs;
  };

  /** True when a finding about how things break on Windows doesn't apply to the code around a node. */
  const platformGuarded = (node: AstNode): boolean => {
    const runs = whereItRuns(node);
    return runs !== 'windows' && runs !== 'anywhere';
  };

  const mentionsHome = (part: unknown): boolean => isNode(part) && /\bHOME\b/.test(slice(part));

  /**
   * True when the code around a `process.env.HOME` copes with it being
   * undefined: a `||` or `??` fallback, or a condition that tests it. Setting
   * or deleting it doesn't depend on it either.
   */
  const homeIsHandled = (node: AstNode): boolean => {
    // True while nothing but wrappers and member accesses stand between the reference and its parent.
    let direct = true;
    for (let child = node, parent = parents.get(node) ?? null; parent; child = parent, parent = parents.get(parent) ?? null) {
      // Wrappers and member accesses keep referring to the same value.
      if (UNWRAPPER.has(parent.type)) continue;
      if ((parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') && parent.object === child) continue;
      if ((parent.type === 'AssignmentExpression' && parent.left === child) || parent.type === 'UnaryExpression') return true;
      if (parent.type === 'LogicalExpression') {
        // `HOME || fallback` and `HOME ?? fallback` cope with it. A `||` around a larger expression, such as
        // `PM2_HOME || path.join(HOME, '.pm2')`, says nothing about HOME.
        if (direct && (parent.operator === '||' || parent.operator === '??')) return true;
        // `process.env.HOME && …` tests it first.
        if (parent.operator === '&&' && mentionsHome(parent.left)) return true;
      }
      direct = false;
      if ((parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') && mentionsHome(parent.test)) return true;
    }
    return false;
  };

  const isModuleSpecifier = (node: AstNode, parent: AstNode | null): boolean => {
    if (!parent) return false;
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'TSImportType', 'ImportExpression'].includes(parent.type)) return true;
    if (parent.type === 'CallExpression' || parent.type === 'OptionalCallExpression') {
      const callee = unwrap(parent.callee);
      return parent.arguments?.[0] === node && (callee?.type === 'Import' || (callee?.type === 'Identifier' && callee.name === 'require'));
    }
    return false;
  };

  const isProcessEnv = (node: AstNode | null): boolean => {
    if (!node || (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression')) return false;
    const env = propertyName(node.property, node.computed === true) === 'env';
    const object = unwrap(node.object);
    if (object?.type === 'Identifier') return env && object.name === 'process';
    // `globalThis.process.env` and `window.process.env`
    if (!object || (object.type !== 'MemberExpression' && object.type !== 'OptionalMemberExpression')) return false;
    const holder = unwrap(object.object);
    return (
      env &&
      propertyName(object.property, object.computed === true) === 'process' &&
      holder?.type === 'Identifier' &&
      ['globalThis', 'window', 'global'].includes(holder.name)
    );
  };

  // `split(':')` or `split(/:/)`
  const splitsOnColon = (argument: AstNode | undefined): boolean =>
    argument?.type === 'StringLiteral' ? argument.value === ':' : argument?.type === 'RegExpLiteral' ? argument.pattern === ':' : false;

  // The call an argument belongs to, when it already has a finding of its own.
  const reportedCall = (parent: AstNode | null): boolean => {
    const owner = parent?.type === 'ArrayExpression' ? (parents.get(parent) ?? null) : parent;
    return owner !== null && reported.has(owner);
  };

  const checkSpawner = (node: AstNode, name: string): void => {
    const file = staticString(node.arguments?.[0]);
    if (!file) return;
    // The options can also be the second argument, as in spawn(command, options). With a third
    // argument present they can't be, whatever the second one is.
    const second = node.arguments?.[1];
    const third = node.arguments?.[2];
    const optionsSecond = unwrap(second)?.type === 'ObjectExpression';
    const unclear = third === undefined && second !== undefined && !optionsSecond && unwrap(second)?.type !== 'ArrayExpression';
    const args = second === undefined || optionsSecond || unclear ? [] : (staticArray(second) ?? []);
    const optionsNode = optionsSecond ? second : third;
    // An options object that isn't written out in the call could hold anything.
    const optionsUnknown = optionsNode !== undefined && unwrap(optionsNode)?.type !== 'ObjectExpression';
    const shell = optionsUnknown ? 'unknown' : unclear ? undefined : shellOption(optionsNode, text);
    if (shell === 'decided per platform' || shell === 'unknown') return;
    const guarded = platformGuarded(node);

    if (!guarded) {
      if (!file.dynamic && isPosixShell(file.text)) {
        report('spawn-shell', `${name}() starts "${file.text}", a POSIX shell that Windows doesn't have.`, node, 'Run the command without a shell, or keep the call behind a process.platform check.');
        return;
      }
      if (typeof shell === 'string' && isPosixShell(shell)) {
        report('spawn-shell', `shell: "${shell}" names a POSIX shell that Windows doesn't have.`, node, 'Leave the option out to use the platform default, or keep the call behind a process.platform check.');
        return;
      }
    }
    if (shell !== undefined) {
      if (!guarded) reportShell(analyzeScript([file.text, ...args].join(' '), { where: `${name}() with a shell runs it in cmd.exe` }), node);
      return;
    }
    if (guarded) {
      // Code that never runs on Windows can only trip over a command that exists nowhere else.
      if (whereItRuns(node) !== 'elsewhere') return;
      const problem = !unclear && !file.dynamic ? commandProblem(file.text, args, `${name}() looks the command up on PATH`, [], 'direct') : null;
      if (problem && WINDOWS_ONLY.has(problem.rule)) report(problem.rule, problem.message, node, problem.suggestion);
      return;
    }

    if (!unclear && !file.dynamic && isCmdShim(file.text)) {
      const base = file.text.replace(/\\/g, '/').split('/').pop() ?? file.text;
      const what = /\.(?:cmd|bat)$/i.test(base) ? `"${base}" is a batch file` : `"${base}" is installed as "${base}.cmd" on Windows`;
      report(
        'spawn-cmd',
        `${name}() can't start it there: ${what}, and Node refuses to launch .cmd and .bat files without a shell.`,
        node,
        // Node 24 warns against passing arguments together with a shell, because they are only concatenated.
        args.length > 0
          ? "Run the package's JavaScript entry point with process.execPath, or pass { shell: true } with the whole command as one string. Node 24 warns against arguments together with a shell."
          : "Pass { shell: true }, or run the package's JavaScript entry point with process.execPath.",
      );
      return;
    }
    const problem = commandProblem(file.text, args, `${name}() looks the command up on PATH`, [], 'direct');
    if (problem) report(problem.rule, problem.message, node, problem.suggestion);
  };

  walk(program, null, (node) => {
    const parent = parents.get(node) ?? null;

    if (node.type === 'StringLiteral' || (node.type === 'TemplateElement' && parent?.quasis?.[0] === node)) {
      const value: unknown = node.type === 'StringLiteral' ? node.value : node.value?.cooked;
      // A string with a * or a space in it is a pattern or a sentence, not a path, and a lone "~/" is a prefix being tested.
      // An argument of a call that already has a finding has been dealt with.
      if (
        !leaveAlone &&
        typeof value === 'string' &&
        POSIX_PATH.test(value) &&
        value !== '~/' &&
        !/[*\s]/.test(value) &&
        !isModuleSpecifier(node, parent) &&
        !reportedCall(parent) &&
        !platformGuarded(node)
      ) {
        report('posix-path', `"${clip(value, 60)}" is a POSIX path that Windows doesn't have.`, node, 'Use os.tmpdir() and the other os and path helpers.');
      }
      return;
    }

    if (node.type === 'ObjectPattern') {
      // `const { HOME } = process.env`, or as a parameter: `function f({ HOME } = process.env)`
      const init = parent?.type === 'VariableDeclarator' ? parent.init : parent?.type === 'AssignmentPattern' ? parent.right : undefined;
      if (isProcessEnv(unwrap(init))) {
        for (const property of node.properties ?? []) {
          // `const { HOME = os.homedir() } = process.env` copes with it being undefined.
          const fallsBack = property.type === 'ObjectProperty' && property.value?.type === 'AssignmentPattern';
          if (!fallsBack && property.type === 'ObjectProperty' && propertyName(property.key, property.computed === true) === 'HOME' && !platformGuarded(node)) {
            report('home-env', 'process.env.HOME is undefined on Windows.', property, 'Use os.homedir().');
          }
        }
      }
      return;
    }

    if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
      if (
        propertyName(node.property, node.computed === true) === 'HOME' &&
        isProcessEnv(unwrap(node.object)) &&
        !platformGuarded(node) &&
        !homeIsHandled(node)
      ) {
        report('home-env', 'process.env.HOME is undefined on Windows.', node, 'Use os.homedir().');
      }
      return;
    }

    if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression') return;

    const callee = unwrap(node.callee);
    if (callee && (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression')) {
      const object = unwrap(callee.object);
      const first = node.arguments?.[0];
      if (
        object &&
        ['split', 'join'].includes(propertyName(callee.property, callee.computed === true) ?? '') &&
        splitsOnColon(first) &&
        PATH_ON_ENV.test(slice(object)) &&
        !platformGuarded(node)
      ) {
        report('path-delimiter', "process.env.PATH is split with ':', but Windows separates PATH entries with ';'.", node, 'Use path.delimiter.');
        return;
      }
    }

    const target = resolveCallee(node.callee, bindingsAt(node));
    if (!target) return;
    const args = node.arguments ?? [];

    if (target.module === CHILD_PROCESS && (target.name === 'exec' || target.name === 'execSync')) {
      const command = staticString(args[0]);
      if (!command) return;
      const findings = analyzeScript(command.text, { where: `${target.name}() runs its command in cmd.exe` });
      // Code that never runs on Windows can only trip over a command that exists nowhere else. When the
      // platform logic around the call can't be read, there is nothing to say either way.
      const runs = whereItRuns(node);
      reportShell(
        runs === 'elsewhere' ? findings.filter((finding) => WINDOWS_ONLY.has(finding.rule)) : runs === 'windows' || runs === 'anywhere' ? findings : [],
        node,
      );
    } else if (target.module === CHILD_PROCESS && SPAWNERS.has(target.name)) {
      checkSpawner(node, target.name);
    } else if (
      FILE_SYSTEM.has(target.module) &&
      (target.name === 'symlink' || target.name === 'symlinkSync') &&
      // fs.symlink(target, link, callback): the callback stands where the type would.
      (args.length < 3 || ['ArrowFunctionExpression', 'FunctionExpression'].includes(unwrap(args[2])?.type ?? '')) &&
      !platformGuarded(node)
    ) {
      report(
        'symlink-type',
        `${target.name}() has no type argument. On Windows the default type only works with admin rights.`,
        node,
        'Pass "junction" for directories or "file" for files; POSIX systems ignore the argument.',
      );
    }
  });

  return diagnostics;
}
