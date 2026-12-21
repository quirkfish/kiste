# ADR 0032: Package names – `@quirkfish/kiste` and `@quirkfish/kiste-api`

- Status: accepted
- Date: 2026-12-21
- Decision issue: #55, option A

## Context

The workspace packages were all named `@kiste/*`. On npm the name `kiste` and the scope `@kiste` are taken (`@kiste/formular`, `@kiste/backend-*` and others from a dormant CMS). Packages under `@kiste/` can therefore never be published. Two packages are meant for outside use: the CLI (`packages/cli`) and the MIT-licensed API client (`packages/api`, ADR 0030). The GitHub organization and the image `ghcr.io/quirkfish/kiste` are ours.

## Decision

- **The project keeps the name Kiste.**
- **The publishable packages use the scope `@quirkfish`:** `packages/cli` is `@quirkfish/kiste` (the command stays `kiste`), `packages/api` is `@quirkfish/kiste-api`. Imports, workspace dependencies, `pnpm --filter` calls and the Dockerfile use these names.
- **Internal packages keep their names:** `@kiste/core`, `@kiste/server` and `@kiste/web` are `private` and are never published, so the taken scope does not matter for them.
- **Nothing is published yet.** Both packages stay `private` until an npm release is planned; that release needs its own steps (a `bin` entry and the bundle for the CLI, a build for the API client, which exports TypeScript source under ADR 0002).

## Rejected

- **Renaming the project (option B):** the name is free where it matters (GitHub organization, GHCR, the command `kiste`); only the npm scope is taken.
- **Renaming every workspace package to `@quirkfish/*`:** touches every internal import without any benefit, since those packages are never published.

## Consequences

- The trademark register check (DPMA/EUIPO, classes 9 and 42) was done on 2026-12-21: no live mark "Kiste" on its own ([#55](https://github.com/quirkfish/kiste/issues/55)).
- Code that imports the API client writes `@quirkfish/kiste-api`; a later npm release of it needs no further rename.
