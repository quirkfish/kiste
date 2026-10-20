# Kiste

Web-basiertes Asset-Management für Spieleentwicklung und kreative Projekte – gemacht für KI-Agenten und Menschen.

Agenten erzeugen Bilder, 3D-Modelle, Audio und Video und legen sie mit Herkunft (Prompt, Seed, Werkzeug) in Kiste ab. Menschen finden, sehen, vergleichen, kommentieren und geben frei. Die Agenten lesen das Feedback und liefern die nächste Version.

**Status:** In Entwicklung. Die Meilensteine M0–M4 sind umgesetzt (Kern, Web-UI, Review, Agenten), dazu M4.5: die neu gestaltete Web-UI mit Werkstatt und Bibliothek, verortete Kommentare, der Ausgang eines Laufs und die Handy-Fassung (ADR 0012 bis 0015). Als Nächstes kommen Team und Rollen (M5), Medien und Speicher (M6) und die Veröffentlichung (M7). Anforderungen und Meilensteine stehen in [`docs/requirements.md`](docs/requirements.md).

**Agenten anbinden:** Schnellstart (Agent und Token, CLI oder MCP, erster Upload, Feedback lesen), Konventionen für Beschreibung und Tags, Herkunft und Renditions, verortete Kommentare, die Entscheidung über einen Lauf und zwei Beispielabläufe stehen in [`docs/agents.md`](docs/agents.md).

## Funktionen

Vorhanden:

- Web-UI in zwei Bereichen (ADR 0012): die **Werkstatt** mit dem Eingang („Wartet auf dich“, „Wartet auf Agenten“; abgeleitet aus Status, Markierungen, Kommentaren und Erwähnungen, ohne Zuweisung und ohne Fälligkeit) und die **Bibliothek** mit Suche nach Bedarf, Facetten, Vorschau (Quick Look) und Auswahl, dazu die Agent-Sicht: der gleichwertige `kiste search`-Befehl
- Sichten, Kommentieren und Freigeben auch auf dem Handy (ADR 0015): Eingang, Punkte, Finale und Bibliothek in einer Fassung für schmale Bildschirme unter 1024 px, geprüft bei 360 bis 430 px und quer gehalten; Bedienelemente mindestens 44 px, die Hauptaktionen 56 px
- Viewer für Bild, 3D (glTF/GLB, `.blend` über eine `preview-glb`) und Text, Versionsvergleich
- **Verortete Kommentare** (ADR 0013): ein Kommentar hängt an einem Punkt im Bild, an Zeilen im Text oder an einem Punkt am 3D-Modell (mit Knoten und Kamera); Agenten lesen die Stelle mit Pixeln, Zeilen und Knotennamen und können selbst verorten
- Versionen mit Metadaten und Herkunft (Prompt, Seed, Werkzeug), Thumbnails
- Kandidaten-Sets mit Kontaktabzug, Markieren und Übernahme; im **Finale** stehen zwei bis vier Favoriten nebeneinander (Bilder mit gekoppeltem Zoom, 3D mit gekoppelter Kamera), und am Besten lassen sich Punkte setzen
- Der **Ausgang eines Laufs** (ADR 0014): Übernehmen, Übernehmen & verbessern (die Punkte gehen als Feedback an die neue Version), „Neuer Lauf“ (mit der Richtung aus den Favoriten) oder „Keiner passt“ (mit Gründen). Er geht als Feedback an den Agenten; ein Folgelauf verweist auf seinen Ursprung, den der Kontaktabzug als Kette zeigt („Lauf 1 → #17 → Lauf 2“)
- Tags und Beschreibung (Agenten setzen sie beim Anlegen), Filter und Volltextsuche; Suche nach Bedarf: ein Wort genügt, Treffer mit mehr getroffenen Wörtern stehen vorn, „Freigegebene zuerst“
- Kommentare mit @Erwähnungen, Status und Freigabe
- REST-API (OpenAPI), CLI und MCP-Server für Agenten; vorsignierte Upload- und Download-URLs
- Lokale Konten, Agenten (Service-Accounts) mit API-Tokens, Scopes und Projektbeschränkung
- Ein Container, lokaler Speicher

Geplant:

- Weitere Benutzer, Einladungen, Projektrollen, Audit-Log, Freigabelinks (M5)
- Video- und Audio-Viewer (und damit Zeitmarken in Kommentaren), S3-kompatibler Speicher, Blender-Worker (M6)

## Entwicklung

Voraussetzungen: Node.js 24 (siehe `.nvmrc`) und pnpm (`corepack enable`).

```bash
pnpm install     # Abhängigkeiten
pnpm dev         # alle Apps im Watch-Modus
pnpm lint        # Biome-Prüfung (pnpm format korrigiert)
pnpm typecheck   # TypeScript
pnpm test        # Vitest
pnpm e2e         # E2E-Tests im Browser (Playwright), baut vorher die Web-App
pnpm build       # Produktions-Build: Web-App (apps/web/dist) und CLI-Bundle (packages/cli/dist/kiste.mjs)
pnpm api:generate  # API-Client (packages/api) nach Änderungen an der API neu erzeugen
```

E2E-Tests (`apps/web/e2e/`, Playwright mit Chromium) starten pro Test einen eigenen Server mit leerem Datenverzeichnis (`e2e/fixtures.ts`). Den Browser einmalig installieren: `pnpm --filter @kiste/web exec playwright install chromium`. Jedes Web-Feature ergänzt seinen Ablauf als `e2e/<name>.spec.ts`; `e2e/data.ts` richtet den Admin ein (`setupAdmin`) und legt Projekte und Assets per API an (`seed`); nach einem Fehlschlag liegen Trace und Screenshot in `apps/web/test-results/` (in der CI als Artefakt).

Die Web-UI läuft in der Entwicklung unter http://localhost:5173 (Vite, leitet `/api` an den Server weiter). Damit Anmeldung und Änderungen dort gehen, den Server mit `KISTE_PUBLIC_URL=http://localhost:5173` starten.

Aufbau: `apps/server`, `apps/web`, `packages/core`, `packages/api`, `packages/cli` (siehe `docs/requirements.md`, Abschnitt 6).

Die CLI (`packages/cli`) läuft in der Entwicklung direkt aus dem Quelltext: `pnpm --filter @kiste/cli start whoami`. Ein neuer Befehl ist eine Datei in `packages/cli/src/commands/` und ein Eintrag in `commands/index.ts`. Der Server liefert das gebaute Bundle erst nach `pnpm build` aus (sonst 404).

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

## Kommandozeile

Die CLI `kiste` ist eine einzelne Datei, die der eigene Server ausliefert. Sie braucht nur Node.js 24, weder das Repo noch npm (die Einrichtung eines Agenten Schritt für Schritt: [`docs/agents.md`](docs/agents.md)):

```bash
curl -fsSo kiste.mjs http://localhost:3000/cli/kiste.mjs
node kiste.mjs login http://localhost:3000   # fragt das Token ohne Echo ab, prüft es und speichert es
node kiste.mjs whoami
```

Dauerhaft gehört sie ausführbar als `kiste` in den `PATH`; die Beispiele unten nutzen diesen Namen:

```bash
chmod +x kiste.mjs && mv kiste.mjs ~/.local/bin/kiste     # die Datei beginnt mit #!/usr/bin/env node
```

Ein `alias kiste=…` taugt dafür nicht: Aliase gelten in nicht interaktiven Shells nicht, und dort laufen Agenten. Die Datei ist ein Programm vom Server: Außerhalb von `localhost` gehört Kiste hinter `https`, sonst kann jemand im Netz sie austauschen und das Token mitlesen.

- **Token:** ein API-Token (`kiste_…`, ADR 0008) oder das Admin-Token. Für Skripte geht es über stdin: `printf %s "$TOKEN" | node kiste.mjs login http://localhost:3000`. Als Argument nimmt die CLI es nicht an (Prozessliste, Shell-History).
- **Gespeichert** wird in `$XDG_CONFIG_HOME/kiste/config.json`, sonst `~/.config/kiste/config.json` (Windows: `%APPDATA%\kiste\config.json`), mit Rechten 0600 (Verzeichnis 0700). Das gespeicherte Token geht nur an den Server, für den es gespeichert wurde.
- **Umgebung:** `KISTE_SERVER` und `KISTE_TOKEN` haben Vorrang vor der Datei, `--server <url>` vor `KISTE_SERVER`. So braucht ein Agent kein `login`.
- **Optionen für alle Befehle:** `--server <url>`, `--json`, `--quiet`, `--help`, `--version`. Mit `--json` ist stdout genau ein JSON-Dokument, auch bei Fehlern (`{"error": {"code": "…", "message": "…"}}`, dazu `serverCode`, wenn der Server einen Fehlercode schickte, etwa `insufficient_scope`, wo `code` nur `forbidden` sagt); `--quiet` gibt nur Fehler aus (und `--json`), `kiste whoami --quiet` prüft also nur den Exit-Code. `kiste --version` warnt, wenn die Version des Servers (`/health`) von der der CLI abweicht.
- **Exit-Codes:** 0 ok, 1 Fehler (Netz, Server, Anmeldung), 2 falsche Benutzung. Das Token steht in keiner Ausgabe.

Befehle: `login [url]`, `whoami`, die Asset-Befehle und die für Review und Kandidaten (unten); `kiste --help` listet alle, `kiste <befehl> --help` erklärt einen. Ein Asset heißt `projekt/asset`, wie im Pfad der Web-UI.

```bash
kiste push anker.png --new space-boys                        # neues Asset (Name aus dem Dateinamen, oder --name)
kiste push anker.png --new space-boys --description "Rostiger Anker" --tag stil/rost --tag schiff   # mit Beschreibung und Tags
kiste push anker-v2.png --asset space-boys/anker --note "größer"   # neue Version
kiste push schiff.blend --asset space-boys/schiff --rendition preview-glb=schiff.glb   # mit 3D-Vorschau
kiste update space-boys/anker --tag eisen --untag schiff     # Tags ändern; auch --name, --description
kiste search anker --project space-boys --status review      # auch --type, --tag, --limit
kiste search "ruhig weltraum" --type audio --any --sort approved   # nach Bedarf: ein Wort genügt, Freigegebenes zuerst
kiste show space-boys/anker                                  # Asset, Versionen, offene Kommentare
kiste pull space-boys/anker -o anker.png                     # prüft den SHA-256; --version n, --force
kiste status space-boys/anker review --reason "bitte prüfen" # draft, review, approved, rejected
```

- **`push`** lädt Dateien über 50 MB in fortsetzbaren Abschnitten hoch und wiederholt nach Verbindungsabbrüchen eine Minute lang. Bricht ein Lauf ab (Strg+C, längerer Ausfall), macht derselbe Befehl mit derselben unveränderten Datei dort weiter; den Stand merkt sich die CLI in `$XDG_STATE_HOME/kiste/uploads.json` (sonst `~/.local/state/kiste/`, Windows `%LOCALAPPDATA%\kiste\`), ohne das Token. Ein Kandidaten-Set ist kein Ziel (`kiste set add`). Jeder Aufruf trägt einen `Idempotency-Key` (ADR 0011); scheitert er ohne Antwort, nennt die Meldung den Schlüssel, mit dem `--idempotency-key` den neuen Lauf gefahrlos macht.
- **Auffindbarkeit** (F-46): Assets findet man über Name, Beschreibung und Tags. Darum setzt `push --new` beides schon beim Anlegen (`--description <text|@datei>`, `--tag` mehrfach), und `update` ändert Name, Beschreibung und Tags später (`--tag` und `--untag` ändern nur diese Tags, die übrigen bleiben; `update` arbeitet nicht an Kandidaten-Sets). `search` sucht mit `--any` nach Bedarf: ein Wort genügt, Treffer mit mehr getroffenen Wörtern stehen vorn. Besser Stichwörter als Sätze, denn Füllwörter zählen als Wörter mit. `--sort approved` stellt Freigegebenes voran, `--kind any` nimmt Kandidaten-Sets dazu (Spalte TYPE: `set`). Die Tabelle zeigt die Tags und darunter die gekürzte Beschreibung; `--json` liefert beides ganz, dazu je Treffer den Ersteller (`creator`) und bei Sets die Zähler der Sichtung (`counts`).
- **`pull`** schreibt erst in eine Temp-Datei und benennt sie um, wenn der SHA-256 stimmt; eine bestehende Datei ersetzt es nur mit `--force`.
- **Agenten** dürfen nur `draft` und `review` setzen; bei `approved` und `rejected` antwortet `status` mit einer Erklärung (HTTP 403).
- Ausgabe für Menschen sind Tabellen und einzelne Zeilen; mit `--json` kommen stattdessen die API-Objekte. `push`, `set create` und `set add` nennen den Link in die Web-UI (`Web UI: …`, aus `KISTE_PUBLIC_URL`); mit `--json` steht er als `url` im Asset bzw. Set (`push --new`, `set create`) oder in `{items, url}` (`set add`); `push --asset` gibt dort die Version aus, ohne Link.

**Review und Kandidaten** (F-62, F-64): Der Kreislauf „hochladen → Mensch sichtet und kommentiert → nacharbeiten“ geht ganz über die Kommandozeile.

```bash
kiste set create space-boys "Anker, Lauf 1" --provenance '{"tool": "comfyui"}'   # gibt space-boys/anker-lauf-1 und den Link aus
kiste set create space-boys "Anker, Lauf 2" --derived-from 'space-boys/anker-lauf-1#3,#11'   # Folgelauf aus Kandidat 3 und 11
kiste set add space-boys/anker-lauf-1 bild-*.png --provenance-from herkunft.jsonl # je Datei ein Kandidat
kiste feedback                                      # offenes Feedback: Kommentare, Verwerfungen, Sichtung deiner Kandidaten
kiste feedback --since 2026-10-19T08:00:00.000Z     # nur, was sich seitdem geändert hat
kiste set promote space-boys/anker-lauf-1 2 4 --new "Anker"   # Kandidaten Nr. 2 und 4; oder --asset space-boys/anker
kiste comment space-boys/anker "Rost zu orange" --version 2   # neuer Kommentar (ohne --version: die aktuelle Version)
kiste comment --reply <id> "Mache ich"              # <id>: die Thread-ID aus `kiste feedback`
kiste comment --resolve <id> --fixed-in 3           # erledigt; --fixed-in nennt die Version, die es behebt
kiste comment space-boys/anker "Rost zu orange" --at 0.61,0.56   # an einer Stelle im Bild; auch --at-time 0:42-0:48, --at-line 12-14
```

- **`feedback`** zeigt, was der Benutzer des Tokens als Nächstes bearbeiten soll, gruppiert nach Asset bzw. Set und mit Link in die Web-UI. Die CLI holt alle Seiten und gibt ein `nextSince` aus (`--json`: `{groups, nextSince}`); kommt eine Gruppe beim Blättern zweimal, vereinigt sie beide Fassungen (nichts geht verloren, ein eben erledigter Thread steht höchstens einmal noch als offen da). Die CLI merkt sich nichts: Wer in einer Schleife fragt, übergibt das `nextSince` des letzten Abrufs als `--since` des nächsten, dann erscheint jede Änderung in genau einem Abruf. Ohne `--since` kommt alles Offene und die Sichtung der letzten 7 Tage. Das Admin-Token hat keinen Benutzer und deshalb kein Feedback.
- **Verortete Kommentare** (F-53, ADR 0013): Ein Thread kann an einer Stelle der Version hängen. `kiste feedback` zeigt sie je Thread in einer Zeile `Location:` (`x 0.61 · y 0.56 (px 624/573)`, `0:42-0:48`, `lines 12-14: “…”`, `node Hull_Aft · x 1.24 y 0.31 z -0.4 m`), `kiste show` in der Liste der offenen Kommentare (`@ x 0.61 · y 0.56`); mit `--json` stehen `anchor` und `anchorPx` unverändert im Dokument. `comment` setzt eine Stelle mit genau einer der Optionen `--at <x>,<y>` (Bild, Video: 0–1 von links oben, oder Pixel mit Suffix `px`, dann braucht es die Bildgröße der Version), `--at-time <von>-<bis>` (Audio, Video: Sekunden oder `m:ss`) und `--at-line <von>[-<bis>]` (Text). Passt die Option nicht zum Dateityp der Version, endet der Aufruf mit Exit-Code 2 und nennt, was passt. Die Stelle an einem 3D-Modell (`surface`) gibt es nur über MCP (`add_comment` mit `anchor`) und REST.
- **`set create`** trägt wie `push`, `set add` und `set promote` einen `Idempotency-Key`; nach einem Fehler ohne Antwort, nach Strg+C und nach einer Zeitüberschreitung nennt die Meldung den Schlüssel, mit dem `--idempotency-key` den neuen Lauf gefahrlos macht (kein zweites Set, keine doppelte Übernahme).
- **`set add`** legt je Datei einen Kandidaten an, in Stapeln zu 100. `--provenance-from` ist eine JSONL-Datei, je Zeile ein Objekt mit `file` (der Pfad wie auf der Kommandozeile) und der Herkunft dieser Datei: `{"file": "bild-1.png", "seed": 7, "prompt": "ein Anker"}`. Ganze Zahlen über 2^53 (ein ComfyUI-Seed hat bis zu 64 Bit) lehnt die CLI ab, weil JSON sie rundet; sie gehören als Zeichenkette hinein (`"seed": "18446744073709551615"`), ebenso in `--meta` und `--provenance` von `push`. Dateien ohne Zeile bekommen keine eigene Herkunft (die PNG-Metadaten liest der Server); eine Zeile für eine Datei, die nicht auf der Kommandozeile steht, bricht ab, bevor etwas hochgeladen wird. Wiederholt man einen abgebrochenen Lauf mit demselben `--idempotency-key`, legt `set add` die schon angelegten Stapel nicht noch einmal an (die Meldung nennt den Schlüssel); ohne ihn entstünden sie doppelt. Hochladen und Fortsetzen großer Dateien wie bei `push`.
- **`set promote`** nimmt die Nummern der Kandidaten (die Versionsnummern in `kiste show projekt/set`, das `#` in `kiste feedback`); eine unbekannte Nummer bricht ab, ohne etwas zu übernehmen. `set` arbeitet nur an Kandidaten-Sets, ein Asset (und `push` an einem Set) wird mit Hinweis abgelehnt.
- **Lauf-Entscheidung** (F-25, ADR 0014): Entscheidet ein Mensch über einen ganzen Lauf („Neuer Lauf“ mit den Favoriten als Richtung, oder „Keiner passt“), steht das bei dem Set in `kiste feedback` als Block `Run decision:` mit Art (`new run`, `none fits`), `Basis: #3 #11 #18` (die Favoriten zum Zeitpunkt der Entscheidung), Gründen, Notiz, Urheber und Zeit; mit `--json` steht `outcome` unverändert im Dokument. Der Punkt bleibt offen, bis der Agent einen Folgelauf anlegt (oder der Mensch die Entscheidung zurücknimmt): `kiste set create <projekt> <name> --derived-from '<projekt/set>#<n>[,#<m>…]'` (die Option darf mehrfach vorkommen, für Kandidaten verschiedener Sets; in Anführungszeichen, damit die Shell das `#` nicht deutet). Der Verweis muss ein Set desselben Projekts und einen Kandidaten nennen, den es gibt; sonst endet der Aufruf mit Exit-Code 2, und die Meldung nennt die gültigen Nummern. `set create` und `show projekt/set` nennen die Kette (`Derived from: space-boys/anker-lauf-1#3,#11 (Anker, Lauf 1)`; bei `show --json` als `derivedFrom`). Den Ausgang selbst setzt der Mensch in der Oberfläche, nicht die CLI. Bei MCP liefert `list_open_feedback` den `outcome` (mit `by` als Handle), und `create_candidate_set` nimmt `derivedFrom: [{ref, number}]`.

Hintergrund: ADR 0010.

## MCP (Claude Code und andere Agenten)

Kiste ist ein MCP-Server (Streamable HTTP) unter `<KISTE_PUBLIC_URL>/mcp`. Claude Code bindet ihn so ein:

```bash
claude mcp add --transport http kiste http://localhost:3000/mcp --header "Authorization: Bearer <TOKEN>"
```

- **Token:** ein API-Token, am besten das eines Agenten (Web-UI → Agenten) mit den Scopes, die er braucht, und nur seinen Projekten; ein persönliches Token geht auch. Das Admin-Token lehnt `/mcp` ab (403 `api_token_required`): Es hat keinen Benutzer, dem Kiste Uploads und Kommentare zuordnen könnte. Ein Cookie der Web-UI genügt nie (401).
- **Ins Repo gehört das Token nicht.** Der Befehl oben legt es in die Shell-History und in Claudes Konfiguration (Standard: lokal, nicht im Projekt; nie `--scope project` mit einem Klartext-Token). In einer geteilten `.mcp.json` steht stattdessen `"headers": {"Authorization": "Bearer ${KISTE_TOKEN}"}`; Claude Code setzt die Umgebungsvariable ein.
- **Werkzeuge:** `search_assets`, `get_asset`, `list_versions`, `create_asset`, `update_asset`, `upload_version`, `get_download_url`, `create_candidate_set`, `add_candidates`, `list_open_feedback`, `add_comment`, `resolve_comment`, `set_status`. Jedes ist eine Folge von API-Aufrufen mit diesem Token: Es darf über MCP genau, was es über die API darf (Scopes, Projekte; Agenten setzen nur `draft` und `review`). Werkzeuge mit `projekt/asset` lösen die Referenz über die API auf und brauchen dafür auch `read`. Bei Kandidaten-Sets blättert `list_versions` (`limit`, `cursor`) und liefert kompakte Einträge. `create_asset` nimmt Beschreibung und `tags`, `update_asset` ändert Name, Beschreibung und Tags (`addTags`, `removeTags`), und `search_assets` zeigt zu jedem Treffer die Tags und die auf 200 Zeichen gekürzte Beschreibung. `add_comment` nimmt einen `anchor` (die Stelle der Version, auch am 3D-Modell), `create_candidate_set` ein `derivedFrom` (der Ursprung eines Folgelaufs).
- **Dateien** gehen nie durch MCP: `upload_version` und `add_candidates` liefern vorsignierte URLs für `curl -sS --fail-with-body -T <datei> "<url>"` (nicht `-f` allein: Es verschluckt den Body einer Fehlerantwort, etwa `url_used` mit `details`), `get_download_url` eine für `curl -fsSo <datei> "<url>"` (ADR 0009).
- Der Einstieg für Agenten ist `list_open_feedback`: Kommentare an ihren Versionen (mit `anchor` und `anchorPx`, wenn sie an einer Stelle hängen), Erwähnungen, Verwerfungen, die Sichtung ihrer Kandidaten und die Entscheidung über einen Lauf (`outcome`).

Hintergrund: ADR 0008 (Abschnitt MCP). Einrichtung, Werkzeuge mit ihren Scopes und Beispielabläufe: [`docs/agents.md`](docs/agents.md).
