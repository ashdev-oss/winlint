# Release candidate checklist

The v1.0.0 work is a candidate, not a published release. A maintainer must
review the exact candidate, resolve material independent-review findings, and
verify all supported system jobs before authorizing a tag/publish.

1. Start with a clean, pinned checkout. Install locked dependencies using npm ci
   with lifecycle scripts disabled. Check typecheck, tests, compilation,
   full-coverage self-lint and packed installation. The packed installation
   deliberately resolves the declared consumer dependencies, so it needs the
   registry or populated npm metadata cache.
2. Run the nine GitHub Actions matrix jobs (Windows, macOS, Linux × Node 22/24/26 LTS)
   against the candidate. A passing older commit is not candidate evidence.
3. Inspect rule coverage, known limitations, package contents and change log.
   Benchmark selected reproducible cases with known expected results and do not
   describe targeted fixtures as general precision or recall measurements.
4. Review source and API changes independently. In particular, ensure the no-
   target-execution contract, correct scan coverage reporting and severity /
   baseline controls remain intact.
5. Obtain maintainer approval before public posting, tagging, or npm publishing.
   Use normal npm account authentication and release security practices. Do
   not publish automatically from this checklist.
6. After publication, verify the public package metadata and install the exact
   version from the registry. Keep the previous release and an issue-response
   process available. Do not equate release readiness with user adoption.

Known limitations include static heuristic analysis, default-shell assumptions,
user/environment config not fully emulated, incomplete lexical/dynamic source
reasoning, deliberate scope exclusions, bounded file size, and no automatic
fixes. Those limitations are not silently converted into a claim that every
project or platform works.
