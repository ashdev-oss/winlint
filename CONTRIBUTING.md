# Contributing to winlint

Thanks for helping. Bug reports, fixes and new rules are all welcome.

## Report a bug

Open an issue with:

- what you ran, and what happened
- the output of `winlint --json .`, trimmed to the findings that are wrong
- whether you were in a git repository, and which platform you're on

False positives matter as much as crashes. If winlint reports something that works on Windows, or misses something that doesn't, that's a bug.

## Set up

winlint needs Node.js 22 or later.

```sh
git clone https://github.com/ashdev-oss/winlint
cd winlint
npm install
```

| Command | What it does |
| --- | --- |
| `npm test` | Run the tests once |
| `npm run test:watch` | Run the tests on every change |
| `npm run check` | Type-check the source and the tests |
| `npm run build` | Compile to `dist/` |
| `node dist/cli.js .` | Lint winlint with itself |

`npm test` must pass with no changes to the source. It should also stay clean: winlint lints itself in CI.

## How the code is organised

| Path | What lives there |
| --- | --- |
| `src/shell.ts` | Splits a command line into commands the way a shell does, and reports what cmd.exe can't run |
| `src/commands.ts` | The table of commands, sorted by how they misbehave on another platform |
| `src/rules/scripts.ts` | npm scripts in `package.json` |
| `src/rules/tree.ts` | The file list: names, case, length, symlinks, line endings |
| `src/rules/source.ts` | JavaScript and TypeScript, parsed with Babel |
| `src/rules/ci.ts` | GitHub Actions workflows |
| `src/lint.ts` | Runs everything, applies the configuration, sorts the findings |
| `src/reporter.ts` | The text, JSON and GitHub output |
| `src/args.ts`, `src/main.ts`, `src/cli.ts` | The command line: the options, one run, and the entry point |

## Add a rule

1. Add it to `RuleId` in `src/types.ts` and give it a default level and a description in `src/rules.ts`.
2. Make it fire. Most rules belong in one of the files under `src/rules/`.
3. Add a sample to `SAMPLES` in `test/rules-coverage.test.ts`. The tests fail if a rule has no sample that fires, so a rule can't be added without proof that it works.
4. Add the rule to the tables in `README.md`. A test checks that every rule is documented.
5. Write the message and the fix for someone who has never thought about Windows: say what breaks, where, and what to do instead.

Rules should be quiet when they're unsure. A finding that turns out to be wrong costs more trust than a missed one, so skip anything that looks deliberate, and describe what you skipped in the rule's entry in the README.

## Pull requests

- Add or change tests for the behaviour you're changing.
- Run `npm run check` and `npm test` before you push.
- Keep the diff about one thing.

By contributing, you agree that your contributions are licensed under the MIT License.
