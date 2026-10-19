# Kiste

Web-basiertes Asset-Management für Spieleentwicklung und kreative Projekte – gemacht für KI-Agenten und Menschen.

Agenten erzeugen Bilder, 3D-Modelle, Audio und Video und legen sie mit Herkunft (Prompt, Seed, Werkzeug) in Kiste ab. Menschen finden, sehen, vergleichen, kommentieren und geben frei. Die Agenten lesen das Feedback und liefern die nächste Version.

**Status:** Planung. Die Anforderungen stehen in [`docs/requirements.md`](docs/requirements.md).

## Geplante Kernfunktionen

- Web-UI mit passenden Viewern (Bild, 3D, Video, Audio, Text)
- Versionierung und Kandidaten-Sets
- Tags, Filter und Volltextsuche
- Kommentare, Freigaben, verortetes Feedback
- REST-API, CLI und MCP-Server für Agenten
- Einfaches IAM mit Service-Accounts für Agenten
- Ein Container, lokaler Speicher oder S3-kompatibel

## Entwicklung

Voraussetzungen: Node.js 24 (siehe `.nvmrc`) und pnpm (`corepack enable`).

```bash
pnpm install     # Abhängigkeiten
pnpm dev         # alle Apps im Watch-Modus
pnpm lint        # Biome-Prüfung (pnpm format korrigiert)
pnpm typecheck   # TypeScript
pnpm test        # Vitest
pnpm e2e         # E2E-Tests im Browser (Playwright), baut vorher die Web-App
pnpm build       # Produktions-Build
pnpm api:generate  # API-Client (packages/api) nach Änderungen an der API neu erzeugen
```

E2E-Tests (`apps/web/e2e/`, Playwright mit Chromium) starten pro Test einen eigenen Server mit leerem Datenverzeichnis (`e2e/fixtures.ts`). Den Browser einmalig installieren: `pnpm --filter @kiste/web exec playwright install chromium`. Jedes Web-Feature ergänzt seinen Ablauf als `e2e/<name>.spec.ts`; `e2e/data.ts` richtet den Admin ein (`setupAdmin`) und legt Projekte und Assets per API an (`seed`); nach einem Fehlschlag liegen Trace und Screenshot in `apps/web/test-results/` (in der CI als Artefakt).

Die Web-UI läuft in der Entwicklung unter http://localhost:5173 (Vite, leitet `/api` an den Server weiter). Damit Anmeldung und Änderungen dort gehen, den Server mit `KISTE_PUBLIC_URL=http://localhost:5173` starten.

Aufbau: `apps/server`, `apps/web`, `packages/core`, `packages/api`, `packages/cli` (siehe `docs/requirements.md`, Abschnitt 6).

## Betrieb mit Docker

```bash
docker compose up -d
```

Web-UI und API laufen dann unter http://localhost:3000. Daten liegen im Volume `kiste-data` (`/data` im Container). Anderer Port: in `docker-compose.yml` die linke Seite ändern, z. B. `"8080:3000"`.

Konfiguration über Umgebungsvariablen (`environment:` in `docker-compose.yml`):

| Variable | Standard | Bedeutung |
|---|---|---|
| `KISTE_PORT` | `3000` | Port im Container |
| `KISTE_DATA_DIR` | `/data` | Datenbank und Dateien |
| `KISTE_LOG_LEVEL` | `info` | `fatal` … `trace`, `silent` |
| `KISTE_PUBLIC_URL` | `http://localhost:<port>` | Adresse, unter der Browser Kiste öffnen, z. B. hinter einem Reverse-Proxy. Nur von dort nimmt die Web-UI Änderungen an (CSRF-Schutz); mit `https` wird das Session-Cookie `Secure`. Auch Links für Agenten und vorsignierte URLs zeigen dorthin |
| `KISTE_JOB_CONCURRENCY` | `1` | Gleichzeitige Hintergrund-Jobs (Thumbnails, Metadaten), 1–16 |
| `KISTE_MAX_UPLOAD_BYTES` | `4294967296` (4 GiB) | Höchstgröße einer Datei über eine vorsignierte Upload-URL |
| `KISTE_ADMIN_TOKEN` | – | Token für die API (mind. 16 Zeichen). Ohne Angabe erzeugt Kiste beim ersten Start eines und schreibt es einmalig ins Log: `docker compose logs kiste \| grep adminToken` |

Beim ersten Aufruf der Web-UI legt die Seite „Einrichtung“ den ersten Benutzer als Admin an; dafür wird das Admin-Token gebraucht.
