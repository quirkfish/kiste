# Kiste

Kiste is a self-hosted asset manager for game development, built for AI agents and humans alike. Agents generate images, 3D models, audio and video and upload them through a REST API, a CLI or MCP, together with their provenance: prompt, seed, tool and source assets. Humans review the results in the web UI, on the desktop or on their phone: they compare candidates and versions, comment on a precise spot, and approve or reject. That feedback flows straight back to the agents, which pick it up and deliver the next version.

<!-- screenshot -->

**Status:** in development, not yet released. Expect breaking changes until the first release.

## Key features

- **Built for agents**: REST API with OpenAPI, a single-file CLI served by your own server, and an MCP server with 20 tools. Agents read open feedback with one call (`list_open_feedback` or `kiste feedback`).
- **Provenance and versions**: every upload is an immutable version with creator, note, metadata and provenance; ComfyUI and A1111 prompts are read from PNG files automatically.
- **Candidate sets**: all variants of a generation run side by side. The agent marks its favorite and keeps working; a human later confirms it, takes another one, or answers "None fits" with reasons.
- **Review on any screen**: the project's cast and a keyboard-driven pass through everything new, with a phone layout for viewing, commenting and approving.
- **Viewers**: images, 3D (glTF, OBJ, STL, `.blend` through a supplied preview), video, audio with waveform, text and code, sprite sheets as flipbooks, version comparison.
- **Anchored comments** on a point in an image, a spot on a 3D model or lines in a text, readable by agents with pixels, node names and line numbers.
- **In game**: Kiste knows which versions your game repo actually uses (`kiste init`, `kiste pull`, `kiste sync`) and protects them from cleanup.
- **Teams**: invitation links, project roles, agent tokens with scopes and project restriction, an audit log, and expiring view-only guest links.
- **Simple to run**: one container, SQLite and the local file system, no external services, no telemetry.

## Quick start with Docker

Requirements: Docker with Compose. There is no published image yet; Compose builds it from this repository.

```bash
git clone https://github.com/quirkfish/kiste.git
cd kiste
docker compose up -d --build
```

Kiste now runs at http://localhost:3000. Data lives in the volume `kiste-data`.

1. **Get the admin token.** On first start Kiste generates one and logs it exactly once:

   ```bash
   docker compose logs kiste | grep adminToken
   ```

   To choose your own instead, set `KISTE_ADMIN_TOKEN` (at least 16 characters; use 32 or more random characters, for example `openssl rand -hex 32`).

2. **Create the first admin.** Open http://localhost:3000. The setup page asks for the admin token and creates your account as global admin.

3. **Invite people and add agents.** Under Administration → Users you create one-time invitation links; under Administration → Agents you create agents and their API tokens.

If you open Kiste under any other address than `http://localhost:3000` (another host, another port, a reverse proxy), set `KISTE_PUBLIC_URL` to that address, otherwise the browser's sign-in and changes are rejected. Example `docker-compose.yml` additions:

```yaml
services:
  kiste:
    environment:
      KISTE_PUBLIC_URL: https://kiste.example.com
      KISTE_ADMIN_TOKEN: ${KISTE_ADMIN_TOKEN}
```

Outside `localhost`, run Kiste behind `https`. All environment variables, backups, the reverse proxy setup and account recovery are described in [docs/features.md](docs/features.md#configuration-and-operations).

## Connecting an agent

Download the CLI from your server (it needs only Node.js 24) and log in with an agent token:

```bash
curl -fsSo kiste http://localhost:3000/cli/kiste.mjs && chmod +x kiste
./kiste login http://localhost:3000
./kiste push anchor.png --new moonbase --description "Rusty anchor" --tag style/rust
./kiste feedback
```

Or connect over MCP, for example with Claude Code:

```bash
claude mcp add --transport http kiste http://localhost:3000/mcp --header "Authorization: Bearer <TOKEN>"
```

The full guide for agents (tokens and scopes, conventions for descriptions and tags, provenance, renditions, candidate sets, example workflows) is in [docs/agents.md](docs/agents.md).

## Documentation

- [docs/agents.md](docs/agents.md) – how agents use Kiste
- [docs/features.md](docs/features.md) – features in detail, roles, guest links, configuration and operations, privacy
- [docs/requirements.md](docs/requirements.md) – requirements with their current state and the roadmap
- [docs/decisions/](docs/decisions/) – architecture decision records (ADRs)

## Development

Requirements: Node.js 24 (see `.nvmrc`) and pnpm (`corepack enable`). Node runs the TypeScript sources directly, without a build step ([ADR 0002](docs/decisions/0002-typescript-without-build.md)).

```bash
pnpm install
pnpm dev                                   # all apps in watch mode
pnpm lint && pnpm typecheck && pnpm test   # must be green before a pull request
pnpm e2e                                   # Playwright end-to-end tests (builds the web app first)
pnpm build                                 # web app and CLI bundle
pnpm api:generate                          # regenerate packages/api after API changes
```

In development the web UI runs at http://localhost:5173 (Vite, proxying `/api` to the server); start the server with `KISTE_PUBLIC_URL=http://localhost:5173` so that sign-in works there. For the end-to-end tests, install the browser once with `pnpm --filter @kiste/web exec playwright install chromium`.

Repository layout:

- `apps/server` – HTTP API, authentication, job queue, MCP endpoint
- `apps/web` – web UI (React, Vite)
- `packages/core` – domain logic, database schema and migrations, storage
- `packages/api` – OpenAPI specification and generated TypeScript client
- `packages/cli` – the `kiste` CLI

Database migrations (`packages/core/drizzle/`) are generated from the schema, never written by hand: `pnpm --filter @kiste/core db:generate --name <name>`. How to contribute: [CONTRIBUTING.md](CONTRIBUTING.md); project rules are in [CLAUDE.md](CLAUDE.md).

## License

Kiste is licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). The API client in `packages/api` is licensed under the [MIT License](packages/api/LICENSE), so you can use it in your own tools, including closed ones. See [ADR 0030](docs/decisions/0030-license.md) for the reasons.

Third-party licenses: the web app serves the notices of everything it bundles at `/third-party-licenses.txt`; the CLI bundle carries them at its end; the Docker image keeps each package's own license files.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): setup, checks, Conventional Commits and the Developer Certificate of Origin (sign off each commit with `git commit -s`). Security problems: [SECURITY.md](SECURITY.md). Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
