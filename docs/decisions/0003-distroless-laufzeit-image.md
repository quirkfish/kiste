# ADR 0003: Distroless als Laufzeit-Image

- Status: vorgeschlagen
- Datum: 18.10.2026

## Kontext

M0 setzt als Ziel ein Docker-Image unter 300 MB; #5 legte `node:24-slim` als Basis fest. Mit sharp/libvips (M1) wuchs das Image auf 311 MB (linux/arm64). Davon entfallen rund 255 MB auf das Basis-Image (Debian ~100 MB, Node ~118 MB, npm/Corepack/Yarn ~25 MB), die Anwendung selbst braucht ~56 MB. Im Betrieb wird nur `node` gebraucht, keine Shell und kein Paketmanager.

Gemessen (linux/arm64, inkl. Wegfall der Redis-Clients, siehe unten):

| Laufzeit-Basis | Image |
|---|---|
| `node:24-slim` (bisher) | 311 MB |
| `node:24-alpine` | 221 MB |
| `gcr.io/distroless/nodejs24-debian13` | 214 MB |

sharp und better-sqlite3 laden in beiden Kandidaten (Prebuilds für glibc und musl vorhanden).

## Entscheidung

- Die Laufzeit-Stufe nutzt `gcr.io/distroless/nodejs24-debian13`. Build-Stufen bleiben auf `node:24-slim`.
- Gründe gegenüber Alpine: kleiner, gleiche glibc und gleicher offizieller Node-Build wie in den Build-Stufen (keine musl-Sonderfälle), keine Shell als Angriffsfläche.
- Der Prozess läuft weiter als UID/GID 1000 (wie der `node`-Nutzer im Slim-Image), damit bestehende `/data`-Volumes beschreibbar bleiben.
- Die optionalen Abhängigkeiten `@redis/client` und `ioredis` von `@tus/server` werden per `ignoredOptionalDependencies` nicht installiert (~10 MB). tus importiert sie nur bei Nutzung eines Redis-KV-Stores, Kiste nutzt keinen.

## Konsequenzen

- Im Container gibt es keine Shell: `docker exec … sh` geht nicht. Zur Fehlersuche gibt es die Variante `:debug` mit BusyBox-Shell.
- `HEALTHCHECK` und `CMD` müssen in Exec-Form stehen; Node liegt unter `/nodejs/bin/node` und ist `ENTRYPOINT` des Basis-Images.
- Node-Updates kommen mit neuen Distroless-Images; das Tag ist nicht auf eine Patch-Version festgelegt (wie bisher `node:24-slim`).
- Braucht Kiste später Redis (z. B. mehrere Server-Instanzen hinter tus), muss der Eintrag in `pnpm-workspace.yaml` wieder raus.
