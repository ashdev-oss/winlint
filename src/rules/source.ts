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
  /** Local names bound to a single named import, such as `exec` in `import { exec } from 'child_process'`. */
  named: Map<string, Binding>;
  /** Local names bound to a whole module, such as `fs` in `import fs from 'node:fs'`. */
  namespaces: Map<string, string>;
}

/** The `shell` option of a child_process call. */
type ShellOption = true | string | 'decided per platform' | undefined;

/** Plugin sets to try, in order, for each file extension. */
const PLUGINS: Record<string, ParserOptions['plugins'][]> = {
  '.js': [['jsx'], ['flow', 'jsx']],
  '.mjs': [['jsx'], ['flow', 'jsx']],
  '.cjs': [['jsx'], ['flow', 'jsx']],
  '.jsx': [['jsx']],
  '.ts': [['typescript']],
  '.mts': [['typescript']],
  '.cts': [['typescript']],
  '.tsx': [['typescript', 'jsx']],
};

const TEST_FOLDER =
  /(?:^|\/)(?:tests?|__tests__|testdata|test-data|__fixtures__|fixtures?|__mocks__|e2e|spec|testing|integration)\//;
const TEST_SUFFIX = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
/** A file that matches none of this can't produce a source finding, so it doesn't need parsing. */
const MAYBE_FINDING =
  /['"`](?:node:)?(?:child_process|fs(?:\/promises)?)['"`]|['"`]\/(?:tmp|var|dev|usr|bin|sbin|etc|opt|proc|sys|root)\/|process\s*\.\s*env\s*(?:\.\s*(?:HOME|PATH)\b|\[\s*['"](?:HOME|PATH)['"])/i;
/** Names a condition uses when it tells platforms apart: process.platform, isWindows, os.platform()… */
const PLATFORM_MENTION =
  /platform|win32|\bwindows\b|[a-z_.](?:win32|win|windows|linux|mac|darwin|posix|unix)\b|\b(?:linux|darwin|macos|mac|posix|unix)\b/i;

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

/** Reports whether a file holds tests or their fixtures. */
export function isTestFile(path: string): boolean {
  return TEST_FOLDER.test(path) || TEST_SUFFIX.test(path);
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
function requireModule(init: AstNode | null | undefined): string | null {
  const awaited = unwrap(init);
  const call = awaited?.type === 'AwaitExpression' ? unwrap(awaited.argument) : awaited;
  if (!call || call.type !== 'CallExpression') return null;
  const argument: AstNode | undefined = call.arguments?.[0];
  if (!argument || argument.type !== 'StringLiteral') return null;
  const callee = unwrap(call.callee);
  if (callee?.type === 'Import') return String(argument.value);
  if (callee?.type === 'Identifier' && callee.name === 'require') return String(argument.value);
  return null;
}

function propertyName(property: AstNode, computed: boolean): string | null {
  if (computed) return property.type === 'StringLiteral' ? String(property.value) : null;
  return property.type === 'Identifier' ? property.name : null;
}

function moduleOf(object: AstNode | null | undefined, bindings: Bindings): string | null {
  const node = unwrap(object);
  if (!node) return null;
  if (node.type === 'Identifier') {
    const namespace = bindings.namespaces.get(node.name);
    if (namespace) return namespace;
    // `import { promises as fsp } from 'fs'` binds the promise API under a name of its own.
    const named = bindings.named.get(node.name);
    return named?.module === 'fs' && named.name === 'promises' ? 'fs/promises' : null;
  }
  // `fs.promises` and `require('fs').promises`
  const member = node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression';
  if (member && propertyName(node.property, node.computed === true) === 'promises') {
    return moduleOf(node.object, bindings) === 'fs' ? 'fs/promises' : null;
  }
  const required = requireModule(node);
  return required === null ? null : normalizeModule(required);
}

function resolveCallee(callee: AstNode | null | undefined, bindings: Bindings): Binding | null {
  const node = unwrap(callee);
  if (!node) return null;
  if (node.type === 'Identifier') return bindings.named.get(node.name) ?? null;
  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return null;
  const module = moduleOf(node.object, bindings);
  if (!module) return null;
  const name = propertyName(node.property, node.computed === true);
  return name === null ? null : { module, name };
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
      const left = staticString(node.left);
      const right = staticString(node.right);
      return left && right ? { text: left.text + right.text, dynamic: left.dynamic || right.dynamic } : null;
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
    if (value?.type === 'BooleanLiteral' && value.value === true) return true;
    if (value?.type === 'StringLiteral') return String(value.value);
    // `shell: process.platform === 'win32'` leaves the decision to the code, so we stay out of it.
    if (value && /platform/i.test(text.slice(value.start, value.end))) return 'decided per platform';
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
export function lintSource(path: string, text: string): Diagnostic[] {
  const attempts = PLUGINS[path.slice(path.lastIndexOf('.')).toLowerCase()];
  if (!attempts || !MAYBE_FINDING.test(text)) return [];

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
    } catch {
      // Try the next plugin set, for example Flow for a .js file that isn't plain JavaScript.
    }
  }
  if (!program) return [];

  const parents = new Map<AstNode, AstNode | null>();
  const walk = (node: unknown, parent: AstNode | null, visit: (node: AstNode) => void): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, parent, visit);
      return;
    }
    if (!isNode(node)) return;
    parents.set(node, parent);
    visit(node);
    for (const key of Object.keys(node)) {
      if (!SKIPPED_KEYS.has(key)) walk(node[key], node, visit);
    }
  };
  const slice = (node: AstNode | null | undefined): string => (node ? text.slice(node.start, node.end) : '');

  const bindings: Bindings = { named: new Map(), namespaces: new Map() };
  walk(program, null, (node) => {
    if (node.type === 'ImportDeclaration') {
      const module = normalizeModule(String(node.source?.value ?? ''));
      for (const specifier of node.specifiers ?? []) {
        if (specifier.type === 'ImportSpecifier') {
          bindings.named.set(specifier.local.name, { module, name: propertyName(specifier.imported, false) ?? '' });
        } else if (specifier.type === 'ImportDefaultSpecifier' || specifier.type === 'ImportNamespaceSpecifier') {
          bindings.namespaces.set(specifier.local.name, module);
        }
      }
    } else if (node.type === 'VariableDeclarator') {
      const required = requireModule(node.init);
      if (required === null) return;
      const module = normalizeModule(required);
      if (node.id?.type === 'Identifier') {
        bindings.namespaces.set(node.id.name, module);
      } else if (node.id?.type === 'ObjectPattern') {
        for (const property of node.id.properties ?? []) {
          const name = property.type === 'ObjectProperty' && property.value?.type === 'Identifier' ? propertyName(property.key, property.computed === true) : null;
          if (name !== null) bindings.named.set(property.value.name, { module, name });
        }
      }
    }
  });

  // Tests hold POSIX paths on purpose, as fixtures, so the one rule that guesses stays out of them.
  const checkPaths = !isTestFile(path);
  const lines = text.split(/\r?\n/);
  const disabledOn = (line: number, rule: string): boolean => {
    // The line before the finding, then the line of the finding itself.
    return [lines[line - 2], lines[line - 1]].some((source) => {
      if (!source) return false;
      const match = /winlint-disable-(?:next-)?line\b\s*([^\n*]*)/.exec(source);
      return match !== null && (match[1]!.trim() === '' || match[1]!.split(/[\s,]+/).includes(rule));
    });
  };

  const diagnostics: Diagnostic[] = [];
  const report = (rule: RuleId, message: string, node: AstNode, suggestion?: string): void => {
    const line = node.loc?.start.line;
    const column = node.loc?.start.column;
    if (line !== undefined && disabledOn(line, rule)) return;
    diagnostics.push(
      diagnostic(rule, message, { file: path, line, column: column === undefined ? undefined : column + 1 }, {
        suggestion,
        evidence: clip(slice(node)),
      }),
    );
  };
  const reportShell = (findings: ShellFinding[], node: AstNode): void => {
    for (const finding of findings) report(finding.rule, finding.message, node, finding.suggestion);
  };

  /**
   * True when the surrounding code already tells platforms apart: an `if`,
   * ternary, `&&` or switch on the platform, or an enclosing function that
   * mentions the platform anywhere.
   */
  const platformGuarded = (node: AstNode): boolean => {
    for (let parent = parents.get(node) ?? null; parent; parent = parents.get(parent) ?? null) {
      const condition =
        parent.type === 'IfStatement' || parent.type === 'ConditionalExpression'
          ? parent.test
          : parent.type === 'LogicalExpression'
            ? parent.left
            : parent.type === 'SwitchStatement'
              ? parent.discriminant
              : undefined;
      const mentions = (part: unknown): boolean => isNode(part) && PLATFORM_MENTION.test(slice(part));
      if (mentions(condition)) return true;
      // `test.runIf(isWindows)(() => { … })` and `it.skipIf(!isMac)(…)`
      if (
        (parent.type === 'CallExpression' || parent.type === 'OptionalCallExpression') &&
        /\.(?:runIf|skipIf)\s*\(/.test(slice(parent.callee)) &&
        PLATFORM_MENTION.test(slice(parent.callee))
      ) {
        return true;
      }
      if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod', 'ClassMethod'].includes(parent.type) && mentions(parent.body)) {
        return true;
      }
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
    const object = unwrap(node.object);
    return object?.type === 'Identifier' && object.name === 'process' && propertyName(node.property, node.computed === true) === 'env';
  };

  const checkSpawner = (node: AstNode, name: string): void => {
    const file = staticString(node.arguments?.[0]);
    if (!file) return;
    const args = staticArray(node.arguments?.[1]) ?? [];
    const shell = shellOption(node.arguments?.[2], text);
    if (shell === 'decided per platform') return;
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
    if (guarded) return;

    if (!file.dynamic && isCmdShim(file.text)) {
      const base = file.text.replace(/\\/g, '/').split('/').pop() ?? file.text;
      const what = /\.(?:cmd|bat)$/i.test(base) ? `"${base}" is a batch file` : `"${base}" is installed as "${base}.cmd" on Windows`;
      report(
        'spawn-cmd',
        `${name}() can't start it there: ${what}, and Node refuses to launch .cmd and .bat files without a shell.`,
        node,
        "Pass { shell: true }, or run the package's JavaScript entry point with process.execPath.",
      );
      return;
    }
    const problem = commandProblem(file.text, args, `${name}() looks the command up on PATH`);
    if (problem) report(problem.rule, problem.message, node, problem.suggestion);
  };

  walk(program, null, (node) => {
    const parent = parents.get(node) ?? null;

    if (node.type === 'StringLiteral' || (node.type === 'TemplateElement' && parent?.quasis?.[0] === node)) {
      const value: unknown = node.type === 'StringLiteral' ? node.value : node.value?.cooked;
      if (checkPaths && typeof value === 'string' && POSIX_PATH.test(value) && !isModuleSpecifier(node, parent) && !platformGuarded(node)) {
        report('posix-path', `"${clip(value, 60)}" is a POSIX path that Windows doesn't have.`, node, 'Use os.tmpdir() and the other os and path helpers.');
      }
      return;
    }

    if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
      if (propertyName(node.property, node.computed === true) === 'HOME' && isProcessEnv(unwrap(node.object)) && !platformGuarded(node)) {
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
        first?.type === 'StringLiteral' &&
        first.value === ':' &&
        PATH_ON_ENV.test(slice(object))
      ) {
        report('path-delimiter', "process.env.PATH is split with ':', but Windows separates PATH entries with ';'.", node, 'Use path.delimiter.');
        return;
      }
    }

    const target = resolveCallee(node.callee, bindings);
    if (!target) return;
    const args = node.arguments ?? [];

    if (target.module === CHILD_PROCESS && (target.name === 'exec' || target.name === 'execSync')) {
      if (platformGuarded(node)) return;
      const command = staticString(args[0]);
      if (command) reportShell(analyzeScript(command.text, { where: `${target.name}() runs its command in cmd.exe` }), node);
    } else if (target.module === CHILD_PROCESS && SPAWNERS.has(target.name)) {
      checkSpawner(node, target.name);
    } else if (
      FILE_SYSTEM.has(target.module) &&
      (target.name === 'symlink' || target.name === 'symlinkSync') &&
      args.length < 3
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
