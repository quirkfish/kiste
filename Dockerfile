# One image for Kiste: the server serves the API and the built web app.
FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/api/package.json packages/api/
COPY packages/cli/package.json packages/cli/

# Build the web app and CLI (they need all dependencies). The CLI is a single bundle the server serves at
# /cli/kiste.mjs (ADR 0010).
FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @kiste/web --filter @quirkfish/kiste build

# Only the server's runtime dependencies. Workspace packages stay symlinks outside node_modules, otherwise Node does not
# run their .ts files (ADR 0002).
FROM base AS server-deps
# An empty /data; the runtime image has no shell for mkdir.
RUN mkdir /data
RUN pnpm install --frozen-lockfile --prod --filter @kiste/server...
# better-sqlite3 ships C sources and binaries for all platforms (~25 MB); the image only needs its own.
RUN cd node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3 \
  && rm -rf deps src \
  && find prebuilds -type f ! -name "$(node -p 'process.platform + "-" + process.arch').node" -delete

# Distroless instead of node:24-slim (ADR 0003): no shell, npm or package manager, about 100 MB smaller.
FROM gcr.io/distroless/nodejs24-debian13:latest@sha256:51e7a46572a894c9c7be64145d557fc3f9ae167d52b86aa9dcf8daea99d06e55
# The base image has no `node` on the PATH; with it, `docker compose exec kiste node src/setup.ts` works (ADR 0038).
ENV NODE_ENV=production KISTE_PORT=3000 KISTE_DATA_DIR=/data PATH=/nodejs/bin:/usr/local/bin:/usr/bin:/bin
WORKDIR /app
COPY --from=server-deps /app/node_modules node_modules
COPY --from=server-deps /app/apps/server/node_modules apps/server/node_modules
COPY --from=server-deps /app/packages/core/node_modules packages/core/node_modules
COPY packages/core packages/core
COPY apps/server/package.json apps/server/
COPY apps/server/src apps/server/src
COPY --from=build /app/apps/web/dist apps/web/dist
# This path is coupled to `cliBundle` in apps/server/src/index.ts: the server looks for the bundle at
# `../../../packages/cli/dist/kiste.mjs` relative to apps/server/src, which is here in the image. If one changes, so must
# the other and the `kiste.mjs --version` step in the `docker` job (.github/workflows/ci.yml).
COPY --from=build /app/packages/cli/dist/kiste.mjs packages/cli/dist/kiste.mjs
# UID 1000 like the node user in the former slim image, so existing volumes stay writable.
COPY --from=server-deps --chown=1000:1000 /data /data
VOLUME /data
USER 1000:1000
EXPOSE 3000
WORKDIR /app/apps/server
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/nodejs/bin/node", "src/healthcheck.ts"]
# The base image's ENTRYPOINT is /nodejs/bin/node.
CMD ["src/index.ts"]
