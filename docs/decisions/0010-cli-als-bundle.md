# ADR 0010: Die CLI als gebündelte Datei, vom Server ausgeliefert

- Status: angenommen (Umsetzung #53)
- Datum: 19.10.2026

## Kontext

F-62 verlangt die CLI `kiste`. Agenten und Menschen sollen sie auf jedem Rechner mit Node 24 nutzen können, ohne Repo, ohne `pnpm install` und ohne npm.

ADR 0002 verzichtet auf einen Build für Node-Pakete: Workspace-Pakete exportieren ihren Quelltext, Node entfernt die Typen selbst. Das gilt nur im Repo. Node führt keine `.ts`-Dateien unter `node_modules` aus, und `@kiste/api` samt `openapi-fetch` müssten beim Benutzer installiert sein. Das Laufzeit-Image enthält nur Server, Core und die gebaute Web-App (ADR 0003, distroless). Der Server liefert für jeden unbekannten Pfad die Web-App aus (200, HTML).

## Entscheidung

### Bundle und Auslieferung

- **Ausnahme von ADR 0002:** `@kiste/cli` wird gebaut. Vite (Dev-Abhängigkeit des Pakets, gleiche Version wie in `@kiste/web`) erzeugt als SSR-Build `packages/cli/dist/kiste.mjs`: eine ESM-Datei für Node 24 mit allen Abhängigkeiten (`@kiste/api`, `openapi-fetch`), nur die Node-Module bleiben extern, mit Shebang `#!/usr/bin/env node`, ohne Aufteilung in Chunks. `pnpm build` baut sie mit.
- Der Quelltext bleibt wie alle Pakete ohne Build lauffähig (`pnpm --filter @kiste/cli start whoami`); die Regeln aus ADR 0002 (relative Imports mit `.ts`, kein `enum`) gelten weiter. Die Version steht beim Bau fest im Bundle (`define` aus der `package.json`).
- **`GET /cli/kiste.mjs`** liefert die Datei ohne Anmeldung, mit `Content-Type: text/javascript`, `X-Content-Type-Options: nosniff` und `Cache-Control: no-cache`. Die Route steht vor dem SPA-Fallback. **Fehlt die Datei, antwortet sie mit 404 und JSON**, nie mit der Web-App: Wer `curl -o kiste.mjs` aufruft, soll keine HTML-Seite als Programm bekommen. Sie liegt außerhalb von `/api/v1` und deshalb nicht in der Scope-Tabelle (ADR 0008); `GET /api/v1/auth/me` (`kiste whoami`, `kiste login`) kann jeder Akteur abfragen. Der Server liest die Datei bei jeder Anfrage; ein Neubau gilt ohne Neustart.
- **Image:** Die Build-Stufe des Dockerfiles baut Web-App und CLI, die Laufzeit-Stufe kopiert `kiste.mjs` nach `/app/packages/cli/dist/`, wo `apps/server/src/index.ts` sie relativ zu sich sucht. In der Entwicklung liegt sie nach `pnpm build` an derselben Stelle.
- **Installation:** `curl -fsSo kiste.mjs <server>/cli/kiste.mjs`, dann `node kiste.mjs …`. Veröffentlichung auf npm folgt mit M7 und nutzt denselben Build.

### Befehle

- Argumente liest `parseArgs` aus `node:util`; globale Optionen sind `--server`, `--json`, `--quiet` (dazu `--version`, `--help`), vor oder nach dem Befehl.
- **Optionen eines Befehls gehören hinter seinen Namen** (`kiste upload --project foo`), die globalen gehen vor und nach ihm. Davor ist eine Option des Befehls unbekannt, und `kiste --project foo upload` hielte `foo` für den Befehl; die CLI antwortet dann mit „unbekannter Befehl“ samt Hinweis auf die Reihenfolge. Das steht auch in `kiste --help`.
- Ein Befehl ist eine Datei in `src/commands/` und ein Eintrag in `commands/index.ts` (Name, Zusammenfassung, eigene Optionen, `run`). Es gibt kein Plugin-System und kein Framework. HTTP geht nur über den generierten Client `@kiste/api`.

### Anmeldung und Konfiguration

- `kiste login [url]` fragt das Token ohne Echo ab (Rohmodus am Terminal, sonst die erste Zeile von stdin für Skripte), prüft es mit `GET /auth/me` und speichert erst dann Server und Token. Das Token gibt es nie als Argument: Es stünde in der Prozessliste und der Shell-History.
- Die Datei heißt `$XDG_CONFIG_HOME/kiste/config.json`, sonst `~/.config/kiste/config.json`, unter Windows `%APPDATA%\kiste\config.json`. Sie wird atomar geschrieben (neue Temp-Datei im selben Verzeichnis, `wx` mit Modus 0600 von Anfang an, dann umbenennen); das Verzeichnis bekommt 0700. Eine ältere, offenere Datei wird so ersetzt, nicht weiterverwendet.
- **Vorrang** für den Server: `--server`, dann `KISTE_SERVER`, dann die Datei. Für das Token: `KISTE_TOKEN`, dann die Datei.
- **Das gespeicherte Token gilt nur für den Server, für den es gespeichert wurde.** Ein anderer Server, etwa ein vertippter oder untergeschobener `--server`, bekommt es nie zu sehen: Die CLI meldet „nicht angemeldet“, ohne einen Request zu senden. `KISTE_TOKEN` ist eine ausdrückliche Angabe und geht an den gewählten Server.
- Adressen müssen `http://` oder `https://` haben und dürfen weder Zugangsdaten noch Query oder Fragment enthalten (sie würden in Ausgaben und Fehlermeldungen auftauchen).

### Ausgabe, Fehler, Exit-Codes

- **Exit-Codes:** 0 ok, 1 Fehler zur Laufzeit (Netz, Server, Anmeldung, Konfiguration), 2 falsche Benutzung (Befehl, Option, Argument).
- **Mit `--json` ist stdout genau ein JSON-Dokument, auch bei Fehlern:** `{"error": {"code", "message"}}` wie die API. stderr bleibt leer, damit stdout und stderr zusammengelesen (`2>&1`, wie viele Agenten-Werkzeuge es tun) parsebar bleiben; Hinweise und Warnungen stehen dann im Dokument (`warnings`) oder entfallen. Ohne `--json` gehen Ergebnisse auf stdout, Fehler (`kiste: …`) und Hinweise auf stderr. `--quiet` unterdrückt Ergebnis und Hinweise (nicht Fehler und nicht `--json`); `kiste whoami --quiet` prüft also nur per Exit-Code.
- **Das Token steht in keiner Ausgabe.** Jeder Text läuft durch `Output`, das alle bekannten Token (aus Eingabe, Umgebung, Datei) entfernt, auch in der in JSON maskierten Form, und zwar bevor er geschrieben wird. Das ist die zweite Verteidigungslinie: Fehlermeldungen werden zuerst selbst formuliert (Serverantwort nur als `error.message`, nie als Text; Fehler von `fetch` nur mit dem Grund `ECONNREFUSED` usw.), die Meldung von `JSON.parse` wird nie ausgegeben, weil sie Stücke der Konfigurationsdatei zitiert. Es gibt keine Stacktraces.
- **`kiste --version`** zeigt die Version der CLI und, wenn ein Server bekannt ist, die des Servers (`GET /health`, ohne Anmeldung, 5 s Frist). Weichen sie ab, warnt sie; ein nicht erreichbarer Server ist nur eine Warnung. Andere Befehle fragen `/health` nicht ab.
- Anfragen brechen nach 30 s ab, statt ewig zu warten (`timeoutMs: 0` schaltet die Frist ab, etwa für Uploads); ein Signal des Aufrufers bleibt zusätzlich wirksam, auch an einer `Request`. Frist und Abbruch kommen als `CliError` (`timeout`, `cancelled`) aus dem Client, auch bei Aufrufen ohne `call` wie Uploads; was es war, entscheidet bis zum Eintreffen der Antwort der Zustand der Signale, nicht der Fehler, denn ein Aufrufer kann mit jedem Grund abbrechen. Bricht er erst ab, während der Body gelesen wird, zählt nur noch der Fehlername: Ein eigener Grund kommt dann als `internal`.

## Konsequenzen

- Server und CLI haben im Monorepo dieselbe Version (beide aus ihrer `package.json`); weichen sie ab, warnte jede ausgelieferte CLI. Ein Test (`apps/server/src/cli.e2e.test.ts`) fängt das ab. Die Versionierung vor M7 muss beide gemeinsam anheben.
- Ohne `pnpm build` gibt es kein Bundle und `GET /cli/kiste.mjs` antwortet mit 404; in der Entwicklung einmal bauen.
- Der Test `cli.e2e.test.ts` baut das Bundle selbst, lädt es von einem echten Server in ein leeres Verzeichnis und führt es dort aus; der Job `docker` prüft, dass das Image es enthält und auf seinem Node läuft.
- **Vertrauen:** Wer `kiste.mjs` vom Server lädt, führt Code des Servers aus. Das ist beim eigenen Server unproblematisch. Über `http://` im Netz kann jemand auf dem Weg die Datei austauschen (und das Token beim Anmelden mitlesen); außerhalb von `localhost` gehört Kiste hinter `https`. Eine Prüfsumme oder Signatur ergäbe nichts, solange sie vom selben Server käme.
- Neue Abhängigkeiten der CLI landen im Bundle; die Größe (heute rund 40 kB) wächst mit ihnen.

## Verworfen

- **npm-Paket als einziger Weg:** braucht npm und die Registry, und einen Build gäbe es ohnehin (M7). Es bleibt ein zweiter Weg, nicht der erste.
- **Single Executable (Node SEA, `pkg`, Bun):** Je Plattform eine Binärdatei von ~100 MB; Node 24 ist auf Zielrechnern ohnehin da.
- **`.ts`-Quelle ausliefern:** Node führt sie unter `node_modules` nicht aus, und die Abhängigkeiten fehlten.
- **`tsc` statt Bundler:** liefert viele Dateien und braucht die Abhängigkeiten beim Benutzer.
- **esbuild direkt:** eine weitere Abhängigkeit; Vite ist für die Web-App ohnehin da.
- **Das Token als Option (`--token`):** Prozessliste und Shell-History.
