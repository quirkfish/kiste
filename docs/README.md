# Kiste documentation

Start with the [README](../README.md): what Kiste is, the Docker quick start and how to connect an agent.

| Document | For | Contents |
|---|---|---|
| [features.md](features.md) | users and admins | What Kiste does: web UI, assets and viewers, candidate sets, review, "in game", search, CLI, MCP, accounts and roles, guest links, configuration (environment variables, reverse proxy, data directory), privacy and the audit log |
| [agent-setup.md](agent-setup.md) | AI agents | Setting up Kiste for a person, step by step: where it runs, install, connect, hand over |
| [agents.md](agents.md) | agent builders | Connecting an agent step by step: tokens and scopes, CLI commands, presigned URLs, MCP tools, status rule, provenance, renditions, feedback, candidate sets, errors, example workflows (ComfyUI, Blender) |
| [operations.md](operations.md) | admins | Backup, restore, upgrade, key and token rotation |
| [requirements.md](requirements.md) | contributors | Requirements with IDs (`F-xx`, `N-xx`) and their current state, terms, roadmap |
| [decisions/](decisions/README.md) | contributors | Architecture decision records (ADRs): why Kiste is built the way it is |
| [releasing.md](releasing.md) | maintainers | Versioning, changelog and the release workflow |

## API

The REST API is described by its OpenAPI document: a running server serves it at `/api/v1/openapi.json`, and the
repository keeps the generated copy in [`packages/api/openapi.json`](../packages/api/openapi.json). The TypeScript client
generated from it is `packages/api` (`@quirkfish/kiste-api`, MIT). The MCP server at `/mcp` describes its tools itself;
[agents.md](agents.md#4-mcp) explains them.

## Project files

- [CONTRIBUTING.md](../CONTRIBUTING.md): setup, checks, commits and the Developer Certificate of Origin
- [AGENTS.md](../AGENTS.md): the project rules, written for AI coding agents but binding for everyone (`CLAUDE.md` points there)
- [SECURITY.md](../SECURITY.md): reporting a vulnerability
- [CHANGELOG.md](../CHANGELOG.md): what changed in each release
