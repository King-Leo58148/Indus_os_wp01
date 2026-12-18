# Prompt 1: plan (no code)

Read CLAUDE.md, docs/developer-2-brief.md, docs/developer-2-work-split.md,
docs/developer-2-questions.md, everything in docs/indus-pm/ and the
existing code. Write docs/developer-2-plan.md containing:
1. My seven phases from docs/developer-2-work-split.md, each split into small PRs
   with acceptance criteria. Phase 0 is already merged (PR #9): build on it.
2. A table mapping each relevant permission test in section 9 of the permissions matrix to a PR.
3. The interfaces I need and provide, with signatures. Put IEmployeeDirectoryPort early.
4. Proposed schema changes.
5. Conflicts, gaps and questions, including anywhere the code or OpenAPI draft
   disagrees with the documents.
Also check every item in docs/developer-2-questions.md against the code.
Do not write application code. Stop and wait for my review.

# Prompt 2: build (repeat for each PR)

Implement PR <number> from docs/developer-2-plan.md and nothing else, on a
new branch from up-to-date main. Write the tests, including refused
permissions and audit entries, and update Swagger. Run lint, format check,
type check, tests and build, and fix failures. Don't edit Developer 1's
modules or commit secrets. Review your diff against the acceptance
criteria, then show me a plain-language summary, including anything blocked
or untested, and wait. After my OK, push and open a draft PR. Never merge
or push to main.
