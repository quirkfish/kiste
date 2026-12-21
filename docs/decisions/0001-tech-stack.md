# ADR 0001: Tech stack

- Status: accepted (libraries other than the web framework may be changed by a new ADR)
- Date: 2026-10-18

## Context

Kiste is written in TypeScript throughout, runs as a single container, has to get by on a small home server or NAS with few resources, and should be easy to develop with AI coding agents. The web UI is where people review and comment on assets.

## Decision

| Area | Choice |
|---|---|
| Runtime | Node.js (current LTS), pnpm workspaces as a monorepo |
| Language | TypeScript, `strict` |
| Server | Hono with `@hono/node-server`, `@hono/zod-openapi` (Zod schemas give validation and OpenAPI from one source) |
| Database | Drizzle ORM; SQLite (`better-sqlite3`) by default, PostgreSQL later |
| Logs | pino (JSON) |
| Passwords | Argon2id (`@node-rs/argon2`) |
| Images | sharp |
| 3D metadata | `@gltf-transform/core` |
| Web | **React** + Vite, TanStack Router, TanStack Query |
| UI | Tailwind CSS + shadcn/ui (Radix) |
| 3D viewer | three.js via `@react-three/fiber` and `@react-three/drei` |
| i18n | i18next / react-i18next (de, en) |
| CLI | own package `@quirkfish/kiste`, command `kiste` |
| MCP | `@modelcontextprotocol/sdk`, Streamable HTTP inside the server process |
| Lint/format | Biome |
| Tests | Vitest (unit/integration), Playwright (E2E) |
| CI | GitHub Actions |
| Delivery | One Docker image; the server serves the built web app as static files |

Versions are set to the current stable release when a dependency is added and pinned in the lockfile.

Reasons:

- **React**: the largest ecosystem, especially for 3D (`react-three-fiber`), audio and UI components, and the framework AI tools know best. A plain SPA (Vite) fits because the server provides the API and no SSR is needed.
- **Hono + zod-openapi**: lightweight, one source for validation, types and OpenAPI. The client for web, CLI and MCP is generated from the OpenAPI document.
- **Drizzle**: type-safe, supports SQLite and PostgreSQL, migrations as SQL files in the repo.
- **Biome**: one fast tool instead of ESLint + Prettier.

## Rejected

- SvelteKit: smaller ecosystem for 3D and audio components.
- Next.js: SSR and server components only add complexity here.
- Go backend: two languages in one project; the goal is TypeScript throughout.

## Consequences

- Node packages run TypeScript directly, without a build step ([ADR 0002](0002-typescript-without-build.md)).
- The runtime image is distroless ([ADR 0003](0003-distroless-runtime-image.md)).
