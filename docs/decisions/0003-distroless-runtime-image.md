# ADR 0003: Distroless runtime image

- Status: accepted
- Date: 2026-10-18
- Amended by: [ADR 0038](0038-setup-and-connecting-an-agent.md) (`node` is on the PATH of the image)

## Context

The Docker image should stay below 300 MB. With `node:24-slim` as the base and sharp/libvips added, it grew to 311 MB (linux/arm64). About 255 MB of that is the base image (Debian ~100 MB, Node ~118 MB, npm/Corepack/Yarn ~25 MB); the application itself needs ~56 MB. At runtime only `node` is needed, no shell and no package manager.

Measured (linux/arm64, including dropping the Redis clients, see below):

| Runtime base | Image |
|---|---|
| `node:24-slim` | 311 MB |
| `node:24-alpine` | 221 MB |
| `gcr.io/distroless/nodejs24-debian13` | 214 MB |

sharp and better-sqlite3 load in both candidates (prebuilt binaries exist for glibc and musl).

## Decision

- The runtime stage uses `gcr.io/distroless/nodejs24-debian13`. Build stages stay on `node:24-slim`.
- Reasons over Alpine: smaller, the same glibc and the same official Node build as the build stages (no musl special cases), and no shell as attack surface.
- The process runs as UID/GID 1000 (like the `node` user in the slim image), so existing `/data` volumes stay writable.
- The optional dependencies `@redis/client` and `ioredis` of `@tus/server` are not installed (`ignoredOptionalDependencies` in `pnpm-workspace.yaml`, ~10 MB). tus imports them only when a Redis KV store is used; Kiste uses none.

## Rejected

- `node:24-slim`: over the size limit, and ships a shell and package managers that are never used at runtime.
- `node:24-alpine`: slightly larger, and musl differs from the glibc used in the build stages.

## Consequences

- There is no shell in the container: `docker exec … sh` does not work. For debugging, the base image has a `:debug` variant with a BusyBox shell.
- `HEALTHCHECK` and `CMD` must use exec form; Node is at `/nodejs/bin/node` and is the `ENTRYPOINT` of the base image.
- Node updates come with new distroless images; the tag is not pinned to a patch version.
- If Kiste ever needs Redis (for example several server instances behind tus), the entry in `pnpm-workspace.yaml` has to go.
