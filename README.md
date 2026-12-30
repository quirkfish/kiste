# Kiste

[![CI](https://github.com/quirkfish/kiste/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/quirkfish/kiste/actions/workflows/ci.yml)
[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](LICENSE)

Kiste is a self-hosted asset manager for game development, built for AI agents and humans alike. Agents generate images, 3D models, audio and video and upload them through a REST API, a CLI or MCP, together with their provenance: prompt, seed, tool and source assets. Humans review the results in the web UI, on the desktop or on their phone: they compare candidates and versions, comment on a precise spot, and approve or reject. That feedback flows straight back to the agents, which pick it up and deliver the next version.

![Demo: an agent uploads three covers, a human taps on a flaw on the phone and comments, the agent reads the comment and delivers a new run, the human approves it](docs/images/demo.webp)

**Status:** early (0.x): in daily use, but expect breaking changes until 1.0. See [Status and roadmap](#status-and-roadmap).

## Key features

- **Built for agents**: REST API with OpenAPI, a single-file CLI served by your own server, and an MCP server with 21 tools. Agents read open feedback with one call (`list_open_feedback` or `kiste feedback`).
- **Provenance and versions**: every upload is an immutable version with creator, note, metadata and provenance; ComfyUI and A1111 prompts are read from PNG files automatically.
- **Candidate sets**: all variants of a generation run side by side. The agent marks its favorite and keeps working; a human later confirms it, takes another one, or answers "None fits" with reasons.
- **Review on any screen**: the project's cast and a keyboard-driven pass through everything new, with a phone layout for viewing, commenting and approving.
- **Viewers**: images, 3D (glTF, OBJ, STL, `.blend` through a supplied preview), video, audio with waveform, text and code, sprite sheets as flipbooks, version comparison.
- **Anchored comments** on a point in an image, a spot on a 3D model or lines in a text, readable by agents with pixels, node names and line numbers.
- **In game**: Kiste knows which versions your game repo actually uses (`kiste init`, `kiste pull`, `kiste sync`) and protects them from cleanup.
- **Teams**: invitation links, project roles, agent tokens with scopes and project restriction, an audit log, and expiring view-only guest links.
- **Simple to run**: one container, SQLite and the local file system, no external services, no telemetry.

## Quick start

### Let your AI agent do it

Give this to Claude Code, Codex or another agent that can run commands on your computer:

```text
Set up Kiste for me, a self-hosted server where I review the assets you make. Read
https://raw.githubusercontent.com/quirkfish/kiste/main/docs/agent-setup.md with curl and follow it.
Ask me first where Kiste should run, and tell me before you install or change anything.
```

The agent asks a few questions, installs Kiste, connects itself and gives you a link to create your account. That is all; the rest of this section is the same by hand.

### By hand, with Docker

You need Docker with Compose (or Podman with `podman compose`). The image [`ghcr.io/quirkfish/kiste`](https://github.com/quirkfish/kiste/pkgs/container/kiste) runs natively on `linux/amd64` and `linux/arm64` (Raspberry Pi 4/5 with a 64-bit system, ARM servers, Docker on Apple Silicon).

1. **Get the Compose file:**

   ```bash
   mkdir kiste
   cd kiste
   curl -fsSLO https://raw.githubusercontent.com/quirkfish/kiste/main/docker-compose.yml   # Windows PowerShell: curl.exe
   ```

2. **Kiste on a NAS or home server?** So that your other devices reach it, create a file `.env` next to it with this line. Skip this if you only use Kiste on the computer it runs on. (Podman on Windows ignores it: it opens ports for that computer only.)

   ```bash
   KISTE_BIND=0.0.0.0
   ```

3. **Start it** and get the link to create your account. Replace the address with the one you open Kiste at, for example `http://192.168.1.5:3000`:

   ```bash
   docker compose pull
   docker compose up -d --wait
   docker compose exec kiste node src/setup.ts --url http://localhost:3000
   ```

4. **Connect your agent.** After you have created your account, the start page offers **Connect agent**: choose Claude Code, Codex or another one, and paste the text Kiste shows you into it.

There is nothing else to configure: Kiste works at whatever address you open it. Every setting is listed in [`docker-compose.yml`](docker-compose.yml) and explained in [docs/features.md](docs/features.md#configuration-and-operations). To build the image yourself, clone the repository and run `docker compose up -d --build` in it.

**In your home network** Kiste runs over plain `http`, so passwords and tokens are not encrypted on the way. Keep it inside a network you trust, and never forward its port to the internet: Docker publishes ports past host firewalls such as ufw. For `https` use [Tailscale](docs/agent-setup.md#6-offer-what-may-be-useful-do-not-insist), which needs no domain, or a [reverse proxy](docs/features.md#behind-a-reverse-proxy).

### Next steps

- **Upload something**: click **New project** on the start page, open the project and click **Upload files**. Images, 3D models (glTF, OBJ, STL), audio, video and text get a viewer.
- **Invite people** under Administration → Users with one-time links.
- **Look around with demo data**, only while the instance is still empty: put `KISTE_ADMIN_TOKEN=<at least 32 random characters>` into `.env`, then run the following. It creates the project "Moonbase" with images, a sound, a text, comments, candidate sets and an agent "Demo agent". Your own agent you then connect under Administration → Agents, because the start page offers it only until an agent has been in touch.

  ```bash
  docker compose up -d --wait
  docker compose exec kiste node src/seed.ts
  ```

- **Backups and upgrades**: [docs/operations.md](docs/operations.md). The data lives in the Docker volume `kiste_kiste-data`.

![A candidate set: three variants of a run side by side, the agent's favorite marked](docs/images/candidate-set.webp)

## Connecting an agent

In Kiste: Administration → Agents → **Connect agent**. For Claude Code, the text you get contains this command (if you use two Kistes, give the second one another name than `kiste`):

```bash
claude mcp add --transport http --scope user kiste http://localhost:3000/mcp --header "Authorization: Bearer <TOKEN>"
```

An agent with a shell can also use the CLI. Download it from your server (it needs only Node.js 24) and log in with the token of an agent:

```bash
curl -fsSo kiste http://localhost:3000/cli/kiste.mjs && chmod +x kiste
./kiste login http://localhost:3000
./kiste push anchor.png --new moonbase --description "Rusty anchor" --tag style/rust
./kiste feedback
```

The full guide for agents (tokens and scopes, conventions for descriptions and tags, provenance, renditions, candidate sets, example workflows) is in [docs/agents.md](docs/agents.md).

![An image with an anchored comment thread between a human and an agent](docs/images/anchored-comments.webp)

## Status and roadmap

Kiste does what the feature list above says and is in daily use for game projects. Before 1.0 the API, the CLI and the database may still change in breaking ways; migrations upgrade existing data automatically, and the [changelog](CHANGELOG.md) lists what changed.

Next, roughly in this order: S3-compatible storage, time marks and poster images for audio and video, an optional Blender worker for `.blend` previews, and an accessibility review of the web UI. Later ideas include asset requests ([#96](https://github.com/quirkfish/kiste/issues/96)), boards, saved searches, notifications and webhooks, OIDC sign-in and Postgres. The full list with its state is in [docs/requirements.md](docs/requirements.md#8-roadmap); bugs and plans are GitHub issues.

## Documentation

The [documentation index](docs/README.md) says where to find what:

- [docs/features.md](docs/features.md) – what Kiste does in detail: roles, guest links, configuration, privacy and audit log
- [docs/agent-setup.md](docs/agent-setup.md) – instructions for an AI agent that sets up Kiste for you
- [docs/agents.md](docs/agents.md) – connecting an agent: tokens and scopes, CLI, MCP tools, conventions, example workflows
- [docs/operations.md](docs/operations.md) – backup, restore, upgrade, key rotation
- REST API – the OpenAPI document at `/api/v1/openapi.json` on your server (a copy is in [packages/api](packages/api/openapi.json))
- [docs/requirements.md](docs/requirements.md) – requirements with their current state and the roadmap
- [docs/decisions/](docs/decisions/README.md) – architecture decision records (ADRs): why Kiste is built this way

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

In development the web UI runs at http://localhost:5173 (Vite, proxying `/api` to the server). For demo data, start the server with a token of your choice (`KISTE_ADMIN_TOKEN=<at least 16 characters> pnpm dev`) and, while it is still empty, run `pnpm seed` with the same variable (`--url` if it is not at http://localhost:3000). For the end-to-end tests, install the browser once with `pnpm --filter @kiste/web exec playwright install chromium`.

Repository layout:

- `apps/server` – HTTP API, authentication, job queue, MCP endpoint
- `apps/web` – web UI (React, Vite)
- `packages/core` – domain logic, database schema and migrations, storage
- `packages/api` – OpenAPI specification and generated TypeScript client
- `packages/cli` – the `kiste` CLI

Database migrations (`packages/core/drizzle/`) are generated from the schema, never written by hand: `pnpm --filter @kiste/core db:generate --name <name>`. How to contribute: [CONTRIBUTING.md](CONTRIBUTING.md); project rules are in [AGENTS.md](AGENTS.md).

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, checks, Conventional Commits and the Developer Certificate of Origin (sign off each commit with `git commit -s`). Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Please report vulnerabilities privately, not in public issues: see [SECURITY.md](SECURITY.md).

## License

Kiste is licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). The API client in `packages/api` is licensed under the [MIT License](packages/api/LICENSE), so you can use it in your own tools, including closed ones. See [ADR 0030](docs/decisions/0030-license.md) for the reasons.

The game art in the demo and the screenshots (`docs/images/`) is from Kritzelkosmos, © Quirkfish Studio. It is not covered by these licenses.

Third-party licenses: the web app serves the notices of everything it bundles at `/third-party-licenses.txt`; the CLI bundle carries them at its end; the Docker image keeps each package's own license files.
