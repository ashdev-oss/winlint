# winlint

[![CI](https://github.com/ashdev-oss/winlint/actions/workflows/ci.yml/badge.svg)](https://github.com/ashdev-oss/winlint/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Lint a Node project for the things that break on Windows.**

winlint reads a repository and reports what will fail on a Windows machine: npm scripts that use `rm`, `cp` or `NODE_ENV=test`, files that can't be checked out there, hard-coded `/tmp` paths, `spawn()` calls that can't start `npm`, and more. Findings include suggested remedies; winlint does not rewrite project files.

It runs on every platform and it never executes your code, so maintainers on macOS and Linux can catch Windows breakage before a Windows user reports it.

## Quick start

```sh
npx winlint .
```

That's all. There is nothing to configure and nothing to install. Needs Node.js 22 or later. The supported CI matrix covers Node.js 22, 24 and 26 LTS on Windows, macOS and Linux. Other versions and unusual host environments are not guaranteed.

To keep a project clean, add it as a development dependency:

```sh
npm install --save-dev winlint
```

```json
{
  "scripts": {
    "lint:windows": "winlint"
  }
}
```

## Example

This is the real output of winlint 0.1.0 on [better-sqlite3](https://github.com/WiseLibs/better-sqlite3):

```text
deps/download.sh
  ⚠ crlf-shell-script
    "deps/download.sh" isn't forced to LF by .gitattributes. Git on Windows defaults to core.autocrlf=true, so the file is checked out with CRLF line endings and Git Bash fails on it.
    → Add "*.sh text eol=lf" to .gitattributes.

package.json:53:5  scripts.download
  ✖ posix-command
    `bash` doesn't exist on Windows, where npm runs this script in cmd.exe.
    bash ./deps/download.sh
    → Port the logic to Node, or document Git Bash or WSL as a requirement.

package.json:54:5  scripts.clean
  ✖ posix-command
    `rm` doesn't exist on Windows, where npm runs this script in cmd.exe.
    rm -rf node_modules build prebuilds
    → Use "rimraf <path>", "shx rm <path>" or fs.rmSync(path, { recursive: true, force: true }).

2 errors, 1 warning in 2 files (checked 70 files)
```

In a run over 28 popular open-source projects in December 2026, 23 had at least one error. A few of the findings:

| Project | What winlint found |
| --- | --- |
| NestJS | Five scripts call `./node_modules/.bin/lerna`, which cmd.exe can't start. `prepublishOnly` runs `pbcopy`, which only exists on macOS |
| drizzle-orm | `rm -f package.tgz`, `mv *.tgz package.tgz` and `(cd dist && …)` grouping in package scripts |
| Vite, Vitest, Astro | Inline variables in npm scripts, such as `CI=true pnpm test:ci`. cmd.exe fails on them: `'CI' is not recognized` |
| SvelteKit | A line break inside its `lint` script, so on Windows only the first command runs and ESLint never does. `spawnSync('pnpm', …)` and `execFile('pnpm', …)` in 5 places, which Node refuses to start there without a shell |
| pm2 | `process.env.HOME` in 6 places. It is undefined on Windows |
| rollup | 19 tracked symlinks, which Windows checks out as text files without Developer Mode |

## What it checks

winlint has 30 rules in four groups. Each has a default level: errors fail the run, warnings don't, and info findings are suggestions.

### npm scripts, and strings handed to `exec()`

npm runs scripts in `cmd.exe` on Windows and in `sh` everywhere else. These rules parse each script the way a shell would and report what the two disagree on.

| Rule | Level | What it catches |
| --- | --- | --- |
| `posix-command` | error | A command that doesn't exist on Windows: `rm`, `cp`, `bash`, `sed`, `open`, `sudo`, `true`… |
| `windows-command` | error | A command, or shell syntax, that only exists on Windows: `del`, `start`, `cmd`, `taskkill`, `if exist`, `for %i in`… |
| `differs-on-windows` | error | A command that exists on Windows but takes other arguments: `find . -name`, `mkdir -p`, `timeout 10`, `echo -n` |
| `missing-on-windows` | warning | A tool that isn't installed by default: `make`, `wget`, `zip`, `python` |
| `shell-script` | error | Runs a `.sh` file, which Windows can't execute |
| `windows-script` | error | Runs a `.cmd`, `.bat` or `.ps1` file, which macOS and Linux can't |
| `slash-command` | error | A command called through a path with forward slashes, `./scripts/build` or `node_modules/.bin/tsc`. cmd.exe takes the first folder for the command |
| `inline-env` | error | `NODE_ENV=test jest`. Use `cross-env` |
| `shell-substitution` | error | `$(...)` and backticks |
| `shell-variable` | error | `$VAR`, which cmd.exe doesn't expand |
| `windows-variable` | error | `%VAR%` and `set X=Y`, which POSIX shells don't understand |
| `single-quotes` | warning | `'quoted text'`, which cmd.exe passes through with the quotes |
| `semicolon` | error | `a; b` and line breaks. cmd.exe treats `;` as text and drops everything after the first line |
| `background-operator` | warning | `a & b`. Backgrounds on POSIX, runs in order on Windows |
| `shell-construct` | error | `if`, `for`, `set -e`, `( … )` grouping, `#` comments, `&>` redirects, `time` prefixes |
| `tilde-path` | error | `cd ~/project`, which cmd.exe doesn't expand |
| `redirect-dev-null` | error | `> /dev/null` |

`cross-env` and `cross-env-shell` are recognised. Both turn `$VAR` into `%VAR%` on Windows and set variables written in front of the command, so those aren't reported. `cross-env-shell` hands its string to `cmd.exe` there, so single quotes and `%VAR%` inside it are reported like anywhere else.

### The repository's file list

These rules look at what git tracks, so they work no matter which platform winlint runs on. A file that is in the middle of a merge conflict counts once, and the names of submodules are checked like file names.

| Rule | Level | What it catches |
| --- | --- | --- |
| `case-collision` | error | `src/Utils.js` and `src/utils.js`, or `Utils/a.js` and `utils/a.js`. Windows and macOS checkouts keep only one. Also a file in the way of a folder that differs only by case, such as `docs` and `Docs/` |
| `directory-case-merge` | warning | Directory spellings such as `Docs/a.md` and `docs/b.md` merge on case-insensitive checkouts without necessarily losing a file |
| `invalid-filename` | error | Names Windows can't create, including literal backslashes: `aux.json`, `nul.txt`, `what?.md`, `readme.`. Also names longer than 255 characters, which every file system refuses |
| `long-path` | warning | Paths over 200 characters, close to Windows' 260 limit |
| `symlink` | warning | Tracked symlinks, which become text files on Windows without Developer Mode |
| `crlf-shell-script` | warning | A `.sh` file that `.gitattributes` doesn't force to LF |

### JavaScript and TypeScript source

These rules parse code and resolve common lexical import and require bindings. They intentionally avoid guessing names that are shadowed, reassigned or dynamically supplied; interprocedural control/data flow and arbitrary wrapper functions are outside the supported analysis.

| Rule | Level | What it catches |
| --- | --- | --- |
| `spawn-shell` | error | `spawn('sh', …)` and `shell: 'bash'` |
| `spawn-cmd` | error | `spawn('npm', ['install'])` without `shell: true`. On Windows, npm installs `npm`, `tsc`, `eslint` and the like as `.cmd` shims, which Node refuses to start without a shell |
| `symlink-type` | warning | `fs.symlink(a, b)` without a type. The default needs admin rights on Windows |
| `posix-path` | warning | `'/tmp/out.json'`, `'/etc/hosts'`, `'~/config'` |
| `home-env` | warning | `process.env.HOME`, which is undefined on Windows |
| `path-delimiter` | warning | `process.env.PATH.split(':')`. Windows separates entries with `;` |

Commands inside `exec()` and `execSync()` are checked with the script rules above. Literal double-quoted child commands of `concurrently` (including the common npx form) are analysed when their options are understood; unknown options, dynamic arguments, and deep nesting are deliberately not guessed. So is the `<script>` block of a `.vue` or `.svelte` file, and the front matter of an `.astro` file.

winlint follows the platform checks around a call. A POSIX command inside `if (process.platform === 'win32')` is reported, because that code runs on Windows. The same command in the `else` branch isn't, and neither is `taskkill` in the first branch: on the platforms where that code runs, each is the right command. When it can't read a check, or when a function says something about platforms that the checks around the call don't settle, it stays out rather than guess.

winlint stays out of test files, fixtures, examples and benchmarks: by folder (`test/`, `__tests__/`, `fixtures/`, `benchmarks/`, `examples/`, `…-tests/`) or by name (`*.test.ts`, `*.spec.js`, `*-test.ts`). Tests usually run where they are known to work, and their fixtures hold such paths on purpose. It also stays out of code written for another platform, by folder (`mac/`, `linux/`, `posix/`) or by file name (`LinuxUpdater.ts`, `WaylandDisplayServer.ts`). The exception is `spawn-cmd`, which fails wherever the call runs. The same goes for a `package.json` inside a test folder: it is a fixture, and its scripts aren't linted.

### Continuous integration

| Rule | Level | What it catches |
| --- | --- | --- |
| `ci-windows` | info | GitHub Actions workflows, but none that runs on a Windows runner |

The rule reads the `runs-on` lines. It follows a matrix, and a workflow that calls another one and says which runner it wants.

Run `winlint --list-rules` to see the same list in your terminal.

## Configuration

winlint works without configuration. To change its behaviour, add a `.winlintrc.json` file to the project root, or a `"winlint"` key to `package.json`:

```json
{
  "ignore": ["test/fixtures/**", "website/**"],
  "rules": { "symlink": "off", "long-path": "info" },
  "scripts": { "deploy": "off", "docs": ["shell-script"] },
  "maxPathLength": 200
}
```

| Option | Meaning |
| --- | --- |
| `ignore` | Files to skip, in [gitignore syntax](https://git-scm.com/docs/gitignore). `!` negates and a trailing slash means directories |
| `rules` | Levels that override the defaults: `"error"`, `"warning"`, `"info"` or `"off"` |
| `scripts` | Per npm script: `"off"` silences every rule for it, and a list of rule names silences those |
| `maxPathLength` | Where the `long-path` rule starts |
| `scriptShell` | `"default"` explicitly audits npm scripts across the default shells; `"custom"` explicitly excludes manifest scripts from content checks (source checks remain active) |

Patterns in `ignore` and command-line options are merged with the config file.

`ignore` patterns are matched the way git matches them. So `dist/*` followed by `!dist/keep/` leaves what is inside `dist/keep` in, and on Windows and macOS letter case doesn't matter, as on their file systems. That goes for git's corners too: a pattern is read as bytes, and inside a bracket expression letter case counts as written, so there `[A-Z]` matches `a` while `[Q]` matches nothing, as it does for git.

### Silencing one line

In JavaScript and TypeScript files, a comment turns rules off for one line:

```js
// winlint-disable-next-line posix-path, home-env
const socket = '/var/run/app.sock';

const cache = '/var/cache/app'; // winlint-disable-line
```

Without rule names, the comment turns off every rule for that line.

## Command line

```text
winlint [options] [path]

Options
  -c, --config <file>        Config file to read (default: .winlintrc.json, then
                             the "winlint" key of package.json)
      --ignore <glob>        Skip files matching the glob (repeatable)
      --rule <id>=<level>    Set a rule to error, warning, info or off (repeatable)
      --max-path-length <n>  Flag paths longer than n characters (default: 200)
      --max-warnings <n>     Exit with 1 when there are more than n warnings
      --create-baseline      Write a baseline of current findings to stdout
      --baseline <file>      Report findings not covered by an existing baseline
      --require-complete-scan Exit with 2 if the in-scope scan was incomplete
      --format <format>      text (default), json or github
      --json                 Same as --format json
      --github               Same as --format github
      --quiet                Only show errors
      --no-color             Disable colors
      --list-rules           Print every rule and exit
  -h, --help                 Show this help
  -v, --version              Print the version
```

| Exit code | Meaning |
| --- | --- |
| 0 | No errors, and warnings within the limit |
| 1 | Errors found |
| 2 | Invalid usage, failed scan, or incomplete coverage with `--require-complete-scan` |

## Adopt it incrementally (baseline)

Existing repositories may have known portability debt. Generate a baseline only from
a complete scan, review it, and save it as a tracked file:

```sh
npx winlint . --create-baseline > winlint-baseline.json
npx winlint . --baseline winlint-baseline.json --require-complete-scan
```

The baseline records hashed finding identities and counts, not source text or line
numbers. An identical finding moved by ordinary line edits remains known; a duplicate
beyond the saved count or a changed severity/evidence is reported. Renaming a file or
changing a rule's message may also invalidate an old fingerprint. It cannot prove a
changed finding is the same underlying bug, and it cannot protect against an untrusted
modification of the baseline itself. Review baseline changes separately. In CI, use a
trusted baseline from your intended branch and pin the winlint version or lockfile.

Baseline creation writes only to stdout (your shell redirects it). It rejects incomplete
scans or a combined baseline/filter request. The loader accepts UTF-8 (with or without BOM), and BOM-marked UTF-16 including Windows PowerShell 5.1 redirection. Baselines are limited to 16 MiB; generation refuses a baseline too large for the supported encodings before writing any bytes. Split very large scans by package or directory. Ordinary scans do not change files.

## Scan coverage

The JSON report includes `coverage.issues` and `coverage.excluded`.
Text and GitHub formats report incomplete coverage too. Reasons include unreadable files,
unsafe linked paths, files over 2 MiB, source parse failures, invalid UTF-8, invalid package JSON,
unlisted directories, ambiguous project shell settings and Git inventory failures. A corrupted/unreadable index in a recognized Git worktree may trigger a fallback filesystem scan, but is always recorded as incomplete, even with broad exclusions. `--require-complete-scan`
returns exit code 2 for incomplete in-scope coverage; this gate does not prove
the rules detect every possible bug. Explicit exclusions, tests/fixtures and unsupported
file types are governed by the selected scope. The tool does not execute target source.

If a project or package `.npmrc` contains a `script-shell` assignment,
manifest script checks are marked uncertain by default, with no config values printed.
Set `scriptShell: "default"` if you still want default npm shell portability checks;
set `scriptShell: "custom"` when your documented shell requirement deliberately
excludes those checks. Global/user npm config, environment overrides, and a package
manager's full shell semantics are not emulated. Per-script exclusions remain available.


## Continuous integration

`--format github` prints [workflow commands](https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/workflow-commands-for-github-actions), so each finding shows up as an annotation on the commit or pull request:

```yaml
      - run: npx --no-install winlint . --format github --require-complete-scan --max-warnings 0
```

Install a pinned winlint development dependency and run `npm ci` first. Add the step to a job that already runs on `ubuntu-latest`. winlint finds Windows problems from any platform.

`--format github` names files relative to the repository, so the step can lint a folder inside a monorepo as well as the repository's root.

## How it decides what to lint

- **In a git repository**, winlint uses the index for names and modes, and reads the corresponding working-tree contents. This exposes names the current platform cannot create without pretending staged blobs and working tree are identical. Stage new files with `git add` to include them.
- **Elsewhere**, it walks the directory, skipping `node_modules`, `.git` and whatever the root `.gitignore` excludes.

## Limitations

- **Static only.** winlint reads files and runs nothing from your project. It can tell you that `rm` doesn't exist on Windows, not whether your tests pass there.
- **Shell and platform assumptions.** The default checks target default npm shells. Project-level shell declarations are disclosed as described above; set an explicit policy for Git Bash/WSL requirements. Environment/user overrides cannot be inferred reliably.
- **Recognising platform and binding checks is heuristic.** Code behind `if (process.platform === 'win32')`, a constant such as `isWindows`, `test.runIf(isWindows)(…)` or an enclosing function that mentions the platform is left alone. Anything more elaborate can produce a finding that doesn't apply to you. Silence it with a comment.
- **One thing about its patterns differs from git.** `.gitignore` and `.gitattributes` patterns are matched as git matches them. That was checked against git itself, on thousands of generated patterns as well as by hand. (`npm run fuzz` in a clone repeats it.) The difference: a pattern with many wildcards isn't matched against a long file name, because that can take minutes. At worst a file it would have left out is looked at, or one it would have let back in stays out.
- **No automatic fixes.** Findings suggest next steps; winlint does not edit source. Implicit file reads skip symlinks beneath the selected root. This is a conservative static scan, not a sandbox for concurrently modified hostile files. See [SECURITY.md](SECURITY.md).

## Use it from code

```js
import { lint } from 'winlint';

const result = await lint(process.cwd(), { ignore: ['test/fixtures/**'] });

console.log(result.counts); // { error: 2, warning: 1, info: 0 }
for (const finding of result.diagnostics) {
  console.log(finding.location.file, finding.rule, finding.message);
}
```

## Compatibility and support

Winlint 1.x keeps documented CLI flags, JSON report fields and public TypeScript
exports compatible within the major version. Breaking changes to those contracts require a major release. New rules may add
findings in minor releases; pin versions and review baseline changes separately.
Exit code 0 without strict coverage does not prove a complete scan; automated
checks should request `--require-complete-scan` when incomplete coverage must fail.

See [validation cases](docs/VALIDATION.md) for pinned examples and
[security guidance](SECURITY.md) before scanning an unfamiliar repository.
Bug reports, including false positives and missed findings, are welcome. Please
give the reported rule, a minimal redacted input, your OS, shell and Node version,
expected behavior and actual result. Don't include secrets, proprietary source
or sensitive diagnostic details.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to set things up and how to add a rule.

## License

[MIT](LICENSE)
