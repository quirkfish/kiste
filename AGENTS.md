# AGENTS.md – rules for working on Kiste

These rules apply to every contributor, human or AI coding agent (Claude Code, Codex, Cursor, Copilot and others). `CLAUDE.md` only points here.

## Sources
- Requirements: `docs/requirements.md` (requirement IDs such as F-10, N-4)
- Decisions: `docs/decisions/` (ADRs, numbered in sequence; index and amendment rules in `docs/decisions/README.md`). A new architectural decision gets a new ADR.
- Behaviour: `docs/features.md` (users and admins) and `docs/agents.md` (agents, mirrored in the MCP instructions in `apps/server/src/mcp-tools.ts`). A change of behaviour updates them in the same pull request.
- Tasks and specs: GitHub issues in `quirkfish/kiste`. The issue text is the spec.

## Language
- Everything in the repository is English: code, comments, test titles, docs, ADRs, issues, pull requests and commit messages.
- The only exception is the German UI translation in `apps/web/src/locales/de.json`.

## Issues
- Format: Goal, Context, Steps, Acceptance criteria, Out of scope, Depends on.
- If an issue is unclear or contradicts the requirements: ask instead of guessing.

## Workflow per issue
1. Feature branch `<number>-<short-name>` from the current `main`.
2. Implement, write tests, run `pnpm lint && pnpm typecheck && pnpm test` locally until green.
3. Pull request with `Closes #<number>` and a short description of what and why.
4. CI (`.github/workflows/ci.yml`: lint, typecheck, tests, migrations, E2E, Docker build) must be green; then squash merge, the title is the pull request title (Conventional Commit).

**Until the repository goes public, GitHub Actions is switched off** (the free minutes of a private repository do not cover CI). Step 4 is then the local gate: `pnpm lint && pnpm typecheck && pnpm test`, `GH_TOKEN=$(gh auth token) REPO=quirkfish/kiste BASE_SHA=$(git rev-parse origin/main) node packages/core/test/check-journal-base.ts` when a migration changed, `pnpm api:generate && git diff --exit-code -- packages/api` when the API changed, `pnpm e2e` when the web app changed, and `docker build .` when the Dockerfile or dependencies changed. The gate is green on Windows too (see CONTRIBUTING.md, "Checks"). Switch Actions back on before going public (#1).

## Code
- TypeScript `strict`; no `any` without a comment giving the reason.
- Zod schemas are the single source of API types; OpenAPI is generated from them, the client from OpenAPI.
- Domain logic lives in `packages/core`, not in route handlers.
- Node runs TypeScript directly (ADR 0002): relative imports with the `.ts` extension, no `enum`/`namespace`/parameter properties.
- Files from users are never executed or served as HTML unchecked.
- No new dependencies without a reason; the license must be OSI-approved and compatible with AGPL-3.0. `packages/api` is MIT and must not import from other packages (ADR 0030).
- Comments explain why, not what the code already says.
- Commit messages (squash merges too) are Conventional Commits, e.g. `feat(server): add health endpoint`. No `Co-authored-by` trailers.

## Environment
- In cloud sessions `gh` only works through the REST API (`gh api …`); GraphQL (e.g. `gh pr create`, `gh issue list`) is blocked.
