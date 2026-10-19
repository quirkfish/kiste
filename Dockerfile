# Ein Image für Kiste: Der Server liefert API und gebaute Web-App aus.
FROM node:24-slim AS base
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/api/package.json packages/api/
COPY packages/cli/package.json packages/cli/

# Web-App und CLI bauen (brauchen alle Abhängigkeiten). Die CLI ist ein einzelnes Bundle, das der Server unter
# /cli/kiste.mjs ausliefert (ADR 0010).
FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @kiste/web --filter @kiste/cli build

# Nur Laufzeit-Abhängigkeiten des Servers. Workspace-Pakete bleiben Symlinks außerhalb von
# node_modules, sonst führt Node ihre .ts-Dateien nicht aus (ADR 0002).
FROM base AS server-deps
# Leeres /data, das Laufzeit-Image hat keine Shell für mkdir.
RUN mkdir /data
RUN pnpm install --frozen-lockfile --prod --filter @kiste/server...
# better-sqlite3 liefert C-Quellen und Binaries aller Plattformen mit (~25 MB); im Image reicht die eigene.
RUN cd node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3 \
  && rm -rf deps src \
  && find prebuilds -type f ! -name "$(node -p 'process.platform + "-" + process.arch').node" -delete

# Distroless statt node:24-slim (ADR 0003): ohne Shell, npm und Paketverwaltung, rund 100 MB kleiner.
FROM gcr.io/distroless/nodejs24-debian13
ENV NODE_ENV=production KISTE_PORT=3000 KISTE_DATA_DIR=/data
WORKDIR /app
COPY --from=server-deps /app/node_modules node_modules
COPY --from=server-deps /app/apps/server/node_modules apps/server/node_modules
COPY --from=server-deps /app/packages/core/node_modules packages/core/node_modules
COPY packages/core packages/core
COPY apps/server/package.json apps/server/
COPY apps/server/src apps/server/src
COPY --from=build /app/apps/web/dist apps/web/dist
# Dieser Pfad ist mit `cliBundle` in apps/server/src/index.ts gekoppelt: Der Server sucht das Bundle unter
# `../../../packages/cli/dist/kiste.mjs` relativ zu apps/server/src, im Image also hier. Ändert sich eines, ändert sich
# das andere und der Schritt `kiste.mjs --version` im Job `docker` (.github/workflows/ci.yml).
COPY --from=build /app/packages/cli/dist/kiste.mjs packages/cli/dist/kiste.mjs
# UID 1000 wie der node-Nutzer im früheren Slim-Image, damit bestehende Volumes beschreibbar bleiben.
COPY --from=server-deps --chown=1000:1000 /data /data
VOLUME /data
USER 1000:1000
EXPOSE 3000
WORKDIR /app/apps/server
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/nodejs/bin/node", "src/healthcheck.ts"]
# ENTRYPOINT des Basis-Images ist /nodejs/bin/node.
CMD ["src/index.ts"]
