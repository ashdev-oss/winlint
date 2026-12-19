# Changelog

winlint follows [Semantic Versioning](https://semver.org/). New rules are added in minor versions, because a new rule can report findings that a project didn't have before.

## 0.1.0 - 2026-12-14

First release. The source is on GitHub. The package isn't published to npm yet.

- 29 rules in four groups: npm scripts, the repository file list, JavaScript and TypeScript source, and continuous integration.
- In npm scripts, a command called through a path with forward slashes (`node_modules/.bin/tsc`) is reported: cmd.exe can't run it. So are cmd.exe's own `if exist`, `for %i in` and `set X=Y`, the shell built-ins `true`, `exec`, `nohup` and `command`, and a line break wherever it comes.
- `cross-env` and `cross-env-shell` get credit for what they do, which is `$VAR` and variables set in front of the command. Single quotes and `%VAR%` inside a `cross-env-shell` string are reported like anywhere else, and so is a variable set inside its quotes.
- In source files, winlint follows the `process.platform` checks around a call: code that only runs off Windows isn't reported for POSIX commands, and code that only runs on Windows isn't reported for Windows-only ones.
- The `<script>` block of `.vue` and `.svelte` files, and the front matter of `.astro` files, are linted too.
- Input that used to take minutes takes milliseconds: a script of thousands of wrapper words, a long run of whitespace, and patterns with many wildcards or many `**`.
- `spawn-cmd` covers the tools that npm installs as `.cmd` shims on Windows: `npm`, `npx`, `pnpm`, `yarn`, `tsc`, `eslint`, `jest`, `vitest` and others.
- Text, JSON and GitHub Actions output. `--format github` names files relative to the repository, so a folder inside a monorepo gets its annotations.
- Configuration through `.winlintrc.json` or the `"winlint"` key of `package.json`.
