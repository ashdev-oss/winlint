# Security

Report suspected vulnerabilities privately using GitHub's private vulnerability
reporting facility if enabled. If unavailable, open a public issue requesting a
private reporting channel without reproduction details or sensitive data.

Winlint is a static analysis tool. It does not intentionally execute scanned
source, scripts, package-manager hooks or arbitrary target commands. Its Git
index listing and repository discovery invoke the Git executable from the
environment; use a trusted Git installation. Index listing explicitly disables Git fsmonitor. The tool reports invalid UTF-8 as incomplete rather than silently replacing bytes. Built-in project file reads are
bounded and do not follow symlink components below the selected scan root.
Do not treat winlint as an operating-system sandbox: concurrent directory
replacement, a hostile process running under the same identity, explicitly
provided config/baseline files, hardlinks and user-supplied FileSource adapters
are outside this containment guarantee.

Run on untrusted repositories using an isolated, unprivileged checkout with
no secrets and a trusted tool/dependency set. Review GitHub reports before
sharing them: diagnostics may contain source excerpts. Do not disclose
credentials or sensitive paths when filing a report.
