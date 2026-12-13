# Changelog

winlint follows [Semantic Versioning](https://semver.org/). New rules are added in minor versions, because a new rule can report findings that a project didn't have before.

## 0.1.0 - 2026-12-14

First release. The source is on GitHub. The package isn't published to npm yet.

- 28 rules in four groups: npm scripts, the repository file list, JavaScript and TypeScript source, and continuous integration.
- Text, JSON and GitHub Actions output.
- Configuration through `.winlintrc.json` or the `"winlint"` key of `package.json`.
