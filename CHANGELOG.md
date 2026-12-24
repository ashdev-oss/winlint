# Changelog

winlint follows [Semantic Versioning](https://semver.org/). New rules are added in minor versions, because a new rule can report findings that a project didn't have before.

## 1.0.0 — release candidate (not yet published)

- Consolidate the v1 baseline and strict coverage contracts, package checks, shell
  policy, and directory spelling checks described in the RC1/RC2 development notes.
- Resolve child-process and filesystem bindings in lexical scopes without assuming
  shadowed, reassigned or directly patched module bindings still denote Node APIs.
- Analyze known, literal quoted concurrently commands while preserving option values
  and avoiding guesses about unknown options or dynamic arguments.
- Reject invalid UTF-8 inputs as incomplete, reject literal Windows-invalid separators,
  bound implicit file reads, and disable Git fsmonitor when listing project files.
- Fix Git pattern differential mismatches where adjacent escaped literal backslash and pipe could become an alternation, or a literal plus after a bracket expression could become a regex quantifier.
- Add a negative example for every rule, controlled representative platform checks,
  Node 26 LTS to the supported CI matrix, and include the security policy in the package.
- Document benchmark scope, support expectations and release checks.

## 1.0.0-rc.2 — unreleased successor candidate

- Preserve recognized Git inventory failures as incomplete coverage through filesystem fallback.
- Fix large baseline round-trip and Windows PowerShell 5.1 BOM/UTF-16 redirection compatibility; retain a bounded 16 MiB reader and refuse oversized generation.

## 1.0.0-rc.1 — unreleased candidate

- Disclose incomplete scan coverage, including unreadable, unsupported, unsafe and oversized inputs; strict mode can fail closed on incomplete coverage.
- Prevent implicit project file reads through symlinks beneath the selected scan root; bounded file reads.
- Support explicit custom package-script policy and flag uncertain project shell configuration without revealing its contents.
- Warn about directory spelling merges separately from file-name collisions.
- Support versioned baseline creation and multiset matching, including duplicate findings and severity changes.
- Add packed-install smoke tests, candidate validation guidance and security documentation.

## 0.1.0 - 2026-12-20

First release. The package is on npm as `winlint`, and the source is on GitHub.

- 29 rules in four groups: npm scripts, the repository file list, JavaScript and TypeScript source, and continuous integration.
- In npm scripts, a command called through a path with forward slashes (`node_modules/.bin/tsc`) is reported: cmd.exe can't run it. So are cmd.exe's own `if exist`, `for %i in` and `set X=Y`, the shell built-ins `true`, `exec`, `nohup` and `command`, and a line break wherever it comes.
- `cross-env` and `cross-env-shell` get credit for what they do, which is `$VAR` and variables set in front of the command. Single quotes and `%VAR%` inside a `cross-env-shell` string are reported like anywhere else, and so is a variable set inside its quotes.
- In source files, winlint follows the `process.platform` checks around a call: code that only runs off Windows isn't reported for POSIX commands, and code that only runs on Windows isn't reported for Windows-only ones.
- The `<script>` block of `.vue` and `.svelte` files, and the front matter of `.astro` files, are linted too.
- `ignore` patterns and `.gitattributes` are read the way git reads them, which was checked against git itself on thousands of generated patterns as well as by hand. A folder that a later pattern lets back in is looked at again. Each attribute is decided by the last line that sets it, a line git rejects (such as one with a comment after its attributes) is dropped, patterns in quotes are read, `[attr]` macros are followed, and letter case counts where the file system counts it. A bracket expression is read as git reads it: a range written backwards meets its first character, `\d` inside one is the letter `d`, and a bracket that never closes, or a class git doesn't know such as `[:word:]`, matches nothing. Parentheses, a vertical bar and a run of stars are text and wildcards as in git, and a name outside ASCII is matched byte for byte.
- In the file list, a file that is in the middle of a merge conflict counts once, the names of submodules are checked, a file in the way of a folder that differs only by letter case (`docs` and `Docs/`) is a `case-collision`, a name longer than 255 characters is an `invalid-filename`, and a `.gitattributes` in a subfolder counts before it is staged.
- `ci-windows` knows every Windows runner that GitHub lists, `windows-11-arm` among them, and a self-hosted `windows`. It follows a matrix and a workflow that calls another one, and a job merely named after Windows no longer keeps it quiet.
- A `--` that ends the command line no longer throws away the path given before it.
- Input that used to take minutes takes milliseconds: a script of thousands of wrapper words, a long run of whitespace, and patterns with many wildcards or many `**`.
- `spawn-cmd` covers the tools that npm installs as `.cmd` shims on Windows: `npm`, `npx`, `pnpm`, `yarn`, `tsc`, `eslint`, `jest`, `vitest` and others.
- Text, JSON and GitHub Actions output. `--format github` names files relative to the repository, so a folder inside a monorepo gets its annotations.
- For whoever changes how patterns are read, `npm run fuzz` checks it against git itself, on random `.gitignore` files.
- Configuration through `.winlintrc.json` or the `"winlint"` key of `package.json`.
