# Contributing to Kiste

Thanks for wanting to help. Bug reports, ideas and pull requests are all welcome.

## Before you start

- **Bugs and small fixes:** open a pull request directly, or an issue if you are not sure it is a bug.
- **Larger changes and new features:** open an issue first and describe the problem you want to solve. Kiste has a fairly
  opinionated design; agreeing on the approach early saves you work.
- **Architectural decisions** are recorded as ADRs in [`docs/decisions/`](docs/decisions/README.md). A new decision
  comes with a new ADR (next free number, sections Context, Decision, Rejected, Consequences); a change to an existing
  one amends or supersedes it as described in the [ADR index](docs/decisions/README.md#how-records-change).
- **Security problems:** do not open a public issue; see [SECURITY.md](SECURITY.md).

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

Requirements: Node.js 24 (see `.nvmrc`) and pnpm (`corepack enable`). Node runs the TypeScript sources directly
([ADR 0002](docs/decisions/0002-typescript-without-build.md)).

```bash
pnpm install
pnpm dev                                        # server and web UI in watch mode
pnpm --filter @kiste/web exec playwright install chromium   # once, for the end-to-end tests
```

More on the repository layout and the development server: [README, Development](README.md#development).

## Checks

All of these must pass before a pull request is merged; CI runs them too:

```bash
pnpm lint && pnpm typecheck && pnpm test
pnpm e2e                    # when the web UI or its behaviour changes
pnpm api:generate           # after API changes; commit the result in packages/api
docker build .              # when the Dockerfile or dependencies change
```

The checks also pass on Windows (use `corepack pnpm` if the global `pnpm` is older than the `packageManager` in
`package.json`). The load tests (`*-load.test.ts`) measure queries against a fixed budget in milliseconds, so
`pnpm test` runs them after all other tests, one file at a time; on a machine that is busy with something else they
can still go over it, then run them again on their own.

Database migrations (`packages/core/drizzle/`) are generated from the schema, never written by hand:
`pnpm --filter @kiste/core db:generate --name <name>`. A merged migration is never changed; CI checks both.

Behaviour that users or agents see is documented in [`docs/features.md`](docs/features.md) and
[`docs/agents.md`](docs/agents.md); a change to it updates those pages, and the MCP instructions in
`apps/server/src/mcp-tools.ts` if agents are affected.

## Code

- Everything is in English: code, comments, test titles, docs, commit messages. The only exception is the German UI
  translation in `apps/web/src/locales/de.json`; new UI text goes into both `en.json` and `de.json`.
- TypeScript `strict`; no `any` without a comment explaining why.
- Domain logic lives in `packages/core`, not in route handlers. Zod schemas are the single source of API types.
- Comments explain why, not what the code already says.
- New dependencies need a reason and an OSI-approved license compatible with AGPL-3.0.
- Tests come with the change: unit tests next to the code, an end-to-end test for user-facing flows.

The full list of project rules is in [AGENTS.md](AGENTS.md) (written for AI coding agents, but it applies to everyone; `CLAUDE.md` points there).

## Commits and pull requests

- Commit messages and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/), e.g.
  `feat(server): add health endpoint` or `fix(web): keep the filter after reload`.
- Keep a pull request to one topic. Describe what changes and why; link the issue (`Closes #123`).
- Pull requests are squash-merged; the title becomes the commit message. The changelog is drafted from these titles
  when a version is released ([releasing](docs/releasing.md)), so write them for users.

## Developer Certificate of Origin

Kiste does not ask for a contributor license agreement. Instead, every commit carries a sign-off that certifies the
[Developer Certificate of Origin](https://developercertificate.org/): you wrote the change or have the right to submit
it under the project's license.

```bash
git commit -s -m "fix(cli): …"   # adds "Signed-off-by: Your Name <you@example.com>"
```

The check `DCO` ([`.github/workflows/dco.yml`](.github/workflows/dco.yml)) fails a pull request when one of its commits
has no `Signed-off-by:` line with the name and e-mail of the commit's author (merge commits are skipped). Forgot it?

```bash
git commit --amend --signoff --no-edit   # the last commit
git rebase --signoff main                # every commit of your branch
git push --force-with-lease
```

The maintainers' own pull requests (authors with write access to the repository) and Dependabot's are exempt, and so
are the squash commits on `main`: the check only runs on pull requests.

Your contribution is licensed under the license of the package it touches: AGPL-3.0-only for everything, except
`packages/api`, which is MIT ([ADR 0030](docs/decisions/0030-license.md)).
