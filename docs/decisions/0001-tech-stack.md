# ADR 0001: Tech-Stack

- Status: angenommen (Web-Framework: Entscheidung Rainer, 18.10.2026); übrige Bibliotheken als Vorschlag, Änderungen per neuem ADR
- Datum: 18.10.2026

## Kontext

Kiste soll durchgehend in TypeScript entstehen, als ein Container laufen, auf einem Heim-NAS mit wenig Ressourcen auskommen und gut mit KI-Agenten (Claude Code) entwickelbar sein. Die Web-UI ist der Ort, an dem Menschen Assets sichten und kommentieren.

## Entscheidung

| Bereich | Wahl |
|---|---|
| Laufzeit | Node.js (aktuelle LTS), pnpm-Workspaces als Monorepo |
| Sprache | TypeScript, `strict` |
| Server | Hono mit `@hono/node-server`, `@hono/zod-openapi` (Zod-Schemas → Validierung und OpenAPI aus einer Quelle) |
| Datenbank | Drizzle ORM; Standard SQLite (`better-sqlite3`), später Postgres |
| Logs | pino (JSON) |
| Passwörter | Argon2id (`@node-rs/argon2`) |
| Bilder | sharp |
| 3D-Metadaten | `@gltf-transform/core` |
| Web | **React** + Vite, TanStack Router, TanStack Query |
| UI | Tailwind CSS + shadcn/ui (Radix) |
| 3D-Viewer | three.js über `@react-three/fiber` und `@react-three/drei` |
| i18n | i18next / react-i18next (de, en) |
| CLI | eigenes Paket `@kiste/cli`, Befehl `kiste` |
| MCP | `@modelcontextprotocol/sdk`, Streamable HTTP im Server-Prozess |
| Lint/Format | Biome |
| Tests | Vitest (Unit/Integration), Playwright (E2E) |
| CI | GitHub Actions |
| Auslieferung | Ein Docker-Image; der Server liefert die gebaute Web-App als statische Dateien aus |

Versionen werden beim Einrichten auf den jeweils aktuellen stabilen Stand gesetzt und im Lockfile festgehalten.

## Begründung

- **React** (statt SvelteKit): größtes Ökosystem, insbesondere für 3D (`react-three-fiber`), Audio und UI-Komponenten; KI-Werkzeuge kennen es am besten. Eine reine SPA (Vite) passt, weil der Server die API stellt und kein SSR nötig ist.
- **Hono + zod-openapi**: leichtgewichtig, eine Quelle für Validierung, Typen und OpenAPI; aus der OpenAPI-Spezifikation wird der Client für Web, CLI und MCP erzeugt.
- **Drizzle**: typsicher, unterstützt SQLite und Postgres, Migrationen als SQL-Dateien im Repo.
- **Biome**: ein Werkzeug statt ESLint + Prettier, schnell.

## Verworfen

- SvelteKit: kleineres Ökosystem für 3D/Audio-Komponenten.
- Next.js: SSR und Server-Komponenten bringen hier nur Komplexität.
- Go-Backend: zwei Sprachen im Projekt (Wunsch: durchgehend TypeScript).
