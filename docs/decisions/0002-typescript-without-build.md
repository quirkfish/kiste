# ADR 0002: TypeScript without a build step for Node packages

- Status: accepted
- Date: 2026-10-18

## Context

Server, core, API package and CLI run on Node.js 24. Since 22.18/23.6, Node strips TypeScript types itself by default ("type stripping"). A separate build per package (tsc output or a bundler) would add configuration, `dist` folders and a build order inside the monorepo.

## Decision

- Node packages are not compiled: `node src/index.ts` in production, `node --watch src/index.ts` in development.
- Workspace packages export their source (`"exports": "./src/index.ts"`).
- `tsc` only checks types (`noEmit`). Required options: `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`.
- For the code this means: relative imports with the `.ts` extension; no `enum`, `namespace` or parameter properties.
- The web app is still built by Vite.
- Exception: the CLI is bundled into one file that the server serves ([ADR 0010](0010-cli-as-bundle.md)).

## Rejected

- A `tsc` or bundler build for every Node package: build order, `dist` folders and source maps for no gain at runtime.

## Consequences

- No build order and no `dist` for Node packages; stack traces show the source lines.
- Node does not run `.ts` files below `node_modules`. Publishing `@quirkfish/kiste` on npm would need its own build.
