# Kiste

Web-basiertes Asset-Management für Spieleentwicklung und kreative Projekte – gemacht für KI-Agenten und Menschen.

Agenten erzeugen Bilder, 3D-Modelle, Audio und Video und legen sie mit Herkunft (Prompt, Seed, Werkzeug) in Kiste ab. Menschen finden, sehen, vergleichen, kommentieren und geben frei. Die Agenten lesen das Feedback und liefern die nächste Version.

**Status:** In Entwicklung. Die Meilensteine M0–M4 sind umgesetzt (Kern, Web-UI, Review, Agenten), dazu M4.5 (Bibliothek, verortete Kommentare, die Handy-Fassung; ADR 0012 bis 0015), die Auswahl mit Agenten-Favorit (ADR 0020), M5 (Team: Konten mit Einladung und Passwort-Reset per Link, Projektrollen, Audit-Log, Gast-Links; ADR 0016 bis 0019), M5.5 (Besetzung und Durchgang; ADR 0025) und M5.6 (Oberfläche „Kasten“: Start, Projektfarben, Bühne; ADR 0029). Als Nächstes kommen Medien und Speicher (M6) und die Veröffentlichung (M7). Anforderungen und Meilensteine stehen in [`docs/requirements.md`](docs/requirements.md).

**Agenten anbinden:** Schnellstart (Agent und Token, CLI oder MCP, erster Upload, Feedback lesen), Rollen und Rechte, Konventionen für Beschreibung und Tags, Herkunft und Renditions, verortete Kommentare, die Entscheidung über einen Lauf und drei Beispielabläufe (ComfyUI, Blender, Rohmaterial-Set) stehen in [`docs/agents.md`](docs/agents.md).

## Funktionen

Vorhanden:

- Web-UI mit eigenem Stil „Kasten“ (ADR 0029): der **Start** mit der Projektwand (je Projekt eine Kachel in seiner Farbe mit dem Bestandsstreifen, einer Zelle je Asset in der Farbe seines Zustands, und „Durchgang starten“), „Fragen an dich“ (Sets ohne Favorit, Erwähnungen, gemeldete Korrekturen) und „Bei Claude“ (was bei den Agenten liegt), beides abgeleitet aus Status, Entscheidungen über Kandidaten-Sets, Kommentaren und Erwähnungen, ohne Zuweisung und ohne Fälligkeit; die **Bibliothek** (ADR 0012) mit Suchfeld zuerst, Filtern im Popover, Vorschau (Quick Look) und Auswahl, dazu die Agent-Sicht: der gleichwertige `kiste search`-Befehl; die **Projekte** mit Besetzung und Durchgang (siehe unten). Bild, 3D, Video und Ton beurteilt man auf der **Bühne**, einer dunklen, neutralen Fläche in beiden Themes, auf der nur der Inhalt Farbe hat; Varianten stehen dort als Filmstreifen, Urteile erscheinen als Fettstift-Zeichen
- Sichten, Kommentieren und Freigeben auch auf dem Handy (ADR 0015): Start, Besetzung, Durchgang, Asset- und Set-Seite und Bibliothek in einer Fassung für schmale Bildschirme unter 1024 px, geprüft bei 360 bis 430 px und quer gehalten; Bedienelemente mindestens 44 px, die Hauptaktionen 56 px
- Viewer für Bild, 3D (glTF/GLB, OBJ mit MTL und STL direkt, `.blend` über eine `preview-glb`) und Text, Versionsvergleich; OBJ und STL stehen nach `metadata.model` (Oben-Achse, Einheit), das ein Bearbeiter auch im Viewer nachtragen kann ([Anleitung für Agenten](docs/agents.md), Abschnitt 6)
- **Sprite-Sheets als Flipbook**: Ein Bild mit `metadata.spritesheet` (Spalten, Zeilen, Frames, fps) spielt im Viewer, im Kontaktabzug und in der Bibliothek ab („Alle abspielen“ im gemeinsamen Takt); fehlt das Raster, trägt es ein Bearbeiter im Viewer nach ([Anleitung für Agenten](docs/agents.md), Abschnitt 6)
- **Selbstprüfung der Agenten**: Checks in `metadata.checks` (bestanden/nicht bestanden, Wert, Beleg-Rendition) zeigt die Asset-Ansicht je Version mit Vergleich zur Vorversion; abgelöste Zwischenstände stehen in der Versionsliste als „überholt durch v<n>“ ([Anleitung für Agenten](docs/agents.md), Abschnitt 5.1)
- **Verortete Kommentare** (ADR 0013): ein Kommentar hängt an einem Punkt im Bild, an Zeilen im Text oder an einem Punkt am 3D-Modell (mit Knoten und Kamera); Agenten lesen die Stelle mit Pixeln, Zeilen und Knotennamen und können selbst verorten
- Versionen mit Metadaten und Herkunft (Prompt, Seed, Werkzeug), Thumbnails
- **Kandidaten-Sets** (ADR 0020, ADR 0021): Die Kandidaten eines Laufs stehen nebeneinander. Der Agent setzt seinen **Favoriten**, der sofort die aktuelle Version des Ziel-Assets wird, und arbeitet damit weiter, ohne zu warten. Ein Mensch entscheidet später: „Passt“ (bestätigt die Wahl und gibt ihre Version frei, die aktuelle Version des Ziels bleibt), „Nehmen“ (der Kandidat wird die aktuelle Version desselben Ziels und wird freigegeben, auch eine von einer neueren Version verdrängte Wahl) oder „Keiner passt“ (mit Gründen und Notiz, als Feedback an den Agenten). „Gewählt“ steht erst nach einer Entscheidung eines Menschen da, vorher nur „Favorit des Agenten“; nach einer Entscheidung bleibt man auf der Seite des Sets. Weicht die Wahl vom Favoriten ab (mit „Passt“ oder „Nehmen“), bekommt der Agent am Kandidaten einen Thread. Die Seite eines Assets listet seine **Läufe** (die Sets mit ihm als Ziel), den Lauf seiner aktuellen Version zuerst; Umentscheiden geht von dort mit zwei Klicks (Lauf öffnen, „Nehmen“). In einem **Rohmaterial-Set** (`raw`) baut der Agent das Asset selbst aus einem Kandidaten (Schneiden, Kacheln, Konvertieren) und meldet jede gebaute Version mit `set_built`; Kiste kopiert dort nie einen Kandidaten ins Ziel, und nimmt ein Mensch einen nicht gebauten, bittet ein Thread den Agenten, ihn zu bauen. Weitere Kandidaten behält der Mensch als eigene Assets. Ein Folgelauf verweist auf seinen Ursprung, den das Set als Kette zeigt („Lauf 1 → #17 → Lauf 2“)
- Tags und Beschreibung (Agenten setzen sie beim Anlegen), Filter und Volltextsuche; Suche nach Bedarf: ein Wort genügt, Treffer mit mehr getroffenen Wörtern stehen vorn, „Freigegebene zuerst“
- Kommentare mit @Erwähnungen, Status und Freigabe
- REST-API (OpenAPI), CLI und MCP-Server für Agenten; vorsignierte Upload- und Download-URLs
- Lokale Konten (ADR 0017): weitere Menschen kommen nur über einen einmaligen **Einladungslink** eines globalen Admins dazu, ein vergessenes Passwort ersetzt ein einmaliger **Reset-Link** (ohne E-Mail); Verwaltung der Konten im Bereich „Verwaltung“
- **Projektrollen** (ADR 0016): Betrachter, Kommentator, Bearbeiter und Projekt-Admin je Projekt, dazu der globale Admin (Abschnitt [Konten und Rollen](#konten-und-rollen))
- **Audit-Log** (ADR 0018): wer wann was geändert, heruntergeladen oder verwaltet hat; lesen dürfen es nur globale Admins (Abschnitt [Datenschutz und Betrieb](#datenschutz-und-betrieb))
- **Gast-Links** (ADR 0019): ein öffentlicher, ablaufender Link auf ein Asset in einer eingefrorenen Version, nur Ansicht, für Menschen ohne Konto (Abschnitt [Gast-Links](#gast-links))
- Agenten (Service-Accounts) mit API-Tokens, Scopes und Projektbeschränkung
- Ein Container, lokaler Speicher
- **Besetzung und Durchgang**: Die Projektseite zeigt jedes Asset einmal, geordnet nach dem, was das Spiel benutzt (Wartet auf dich, Neu, Im Spiel, Nicht mehr im Spiel, Nie im Spiel); „neu“ heißt „seit deinem letzten Durchgang“. Der Durchgang geht die neuen Assets nacheinander durch (Passt, Nehmen, Keiner passt, Kommentieren); „Passt“ und „Nehmen“ geben die Version der Wahl frei. Eine Zeile zeigt in „Neu“ Passt und Keiner passt, alles Weitere im Menü „…“; Bilder, 3D und Video stehen standardmäßig im Raster. Die Liste „Vorgelegt“ und der Reiter „Kandidaten-Sets“ gibt es nicht mehr.
- Damit die Besetzung zeigt, was im Spiel ist, führt ein Agent in **jedem Repo, das Assets aus Kiste benutzt**, einmal `kiste init --name <repo>` aus (der Name des Repositorys, gleich in jedem Checkout und Worktree), holt Assets nur mit `kiste pull` (Dateien, die schon vorher im Repo lagen, noch einmal mit `--version <n> --force`) und führt nach jedem Ein- oder Ausbau `kiste sync` aus; das Repo meldet unter seinem eigenen Namen für jedes Projekt, aus dem es Dateien hat, und das Token braucht dort Schreibrecht. Nach einem Update des Servers die CLI neu von `/cli/kiste.mjs` laden: Eine ältere CLI kennt keinen Namen und meldet als `default` (Abschnitt [Kommandozeile](#kommandozeile), [`docs/agents.md`](docs/agents.md), Abschnitt 2.2); die Beschreibung eines Sets beginnt mit einem Satz zum Anlass (Issue, Wunsch, Fehler).

Geplant:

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

Migrationen der Datenbank (`packages/core/drizzle/`) entstehen nur aus dem Schema, nie von Hand: `pnpm --filter @kiste/core db:generate --name <name>` schreibt SQL-Datei, Snapshot und Journal-Eintrag; alle drei werden committet, und ein zweiter Aufruf muss „No schema changes, nothing to migrate“ melden. Das Rezept (auch für zwei Migrationen aus parallelen Branches) steht im Kopf von `packages/core/drizzle.config.ts`. Die CI prüft im Job `check`, dass die Migrationen zum Schema passen und die Einträge des Journals von `main` unverändert vorn stehen; `pnpm test` prüft Nummern, Zeitstempel und Dateien des Journals.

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
| `KISTE_PUBLIC_URL` | `http://localhost:<port>` | Adresse, unter der Browser Kiste öffnen, z. B. hinter einem Reverse-Proxy. Nur von dort nimmt die Web-UI Änderungen an (CSRF-Schutz); mit `https` wird das Session-Cookie `Secure`. Auch Links für Agenten, vorsignierte URLs sowie Einladungs- und Reset-Links (`<KISTE_PUBLIC_URL>/einladung#t=…`) und Gast-Links (`<KISTE_PUBLIC_URL>/s/…`) zeigen dorthin; wer einen solchen Link bekommt, muss die Adresse erreichen. Für Gast-Links muss sie von außen erreichbar sein und `https` tragen |
| `KISTE_JOB_CONCURRENCY` | `1` | Gleichzeitige Hintergrund-Jobs (Thumbnails, Metadaten), 1–16 |
| `KISTE_MAX_UPLOAD_BYTES` | `4294967296` (4 GiB) | Höchstgröße einer Datei über eine vorsignierte Upload-URL |
| `KISTE_ADMIN_TOKEN` | – | Token für die API (mind. 16 Zeichen; empfohlen sind **mindestens 32 zufällige Zeichen**, z. B. `openssl rand -hex 32`, denn Fehlversuche mit dem Admin-Token sperren nichts). Ohne Angabe erzeugt Kiste beim ersten Start eines und schreibt es einmalig ins Log: `docker compose logs kiste \| grep adminToken` |
| `KISTE_AUDIT_RETENTION_DAYS` | `0` | Aufbewahrung von Sicherheits- und Inhaltsereignissen im Protokoll in Tagen (ganze Zahl bis 36500); `0` heißt unbegrenzt. Eine Änderung wirkt nur auf neue Einträge. |
| `KISTE_AUDIT_ACCESS_RETENTION_DAYS` | `90` | Aufbewahrung von Dateiabrufen, ausgestellten Download-URLs und Kontosperren im Protokoll in Tagen (ganze Zahl bis 36500); `0` heißt unbegrenzt. Eine Änderung wirkt nur auf neue Einträge. |

Beim ersten Aufruf der Web-UI legt die Seite „Einrichtung“ den ersten Benutzer als globalen Admin an; dafür wird das Admin-Token gebraucht. Alle weiteren Menschen kommen nur über eine **Einladung** dazu: Ein globaler Admin wählt im Benutzermenü „Verwaltung“, dann „Benutzer“ und „Person einladen“ (auf Wunsch gleich mit Rollen in Projekten) und gibt den Link weiter, der nur einmal angezeigt wird. Der Eingeladene wählt beim Annehmen Handle, Namen und Passwort (mindestens 12 Zeichen). Agenten legt ein globaler Admin unter „Verwaltung“, „Agenten“ an (sie werden nie eingeladen).

**Passwort vergessen:** Ein globaler Admin stellt an der Kontokarte unter „Verwaltung“, „Benutzer“ einen **Reset-Link** aus (Standard 24 Stunden, höchstens 7 Tage; auf Wunsch mit Widerruf der persönlichen Tokens des Kontos). Wer ihn öffnet, setzt ein neues Passwort; dabei enden alle Sitzungen des Kontos. Das eigene Passwort ändert man unter „Konto“; einen Reset-Link für das eigene Konto bietet die Verwaltung nicht an. Zeigt `KISTE_PUBLIC_URL` auf `http` oder `localhost`, warnt der Dialog neben dem fertigen Einladungs- oder Reset-Link.

**Wiederherstellung ohne Admin-Konto** (der letzte Admin hat sein Passwort vergessen): Das Admin-Token (`KISTE_ADMIN_TOKEN` oder das beim ersten Start erzeugte) stellt einen Reset-Link aus, ohne Web-UI:

```bash
curl -fsS -H "Authorization: Bearer $KISTE_ADMIN_TOKEN" http://localhost:3000/api/v1/accounts          # ID des Kontos suchen
curl -fsS -X POST -H "Authorization: Bearer $KISTE_ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{}' http://localhost:3000/api/v1/accounts/<id>/password-reset                                    # Antwort: url
```

Die `url` der Antwort im Browser öffnen und ein neues Passwort setzen. Der letzte aktive Admin lässt sich weder deaktivieren noch herabstufen (409 `last_admin`), auch nicht mit dem Admin-Token.

## Konten und Rollen

Rechte gelten je Projekt (ADR 0016); jede Rolle schließt die darunter ein. Die Tabelle steht gleich auch in [`docs/agents.md`](docs/agents.md):

| Was | Betrachter | Kommentator | Bearbeiter | Projekt-Admin | globaler Admin | API-Token |
|---|---|---|---|---|---|---|
| Projekt, Assets, Versionen, Dateien, Kommentare, Sets, Suche und offenes Feedback lesen; Download-URL ausstellen | ja | ja | ja | ja | ja | ja (`read`) |
| Kommentieren, antworten, Threads erledigen und wiedereröffnen, eigene Kommentare ändern und löschen | – | ja | ja | ja | ja | ja (`comment`) |
| Hochladen, Asset und Version ändern, Tags, als aktuell markieren, archivieren; Kandidaten-Sets anlegen, Favorit setzen und gebaute Versionen melden (nur Agenten), über ein Set entscheiden (nur Menschen), Kandidaten behalten | – | – | ja | ja | ja | ja (`write`; „Keiner passt“ mit `comment`) |
| Status setzen, auch freigeben und verwerfen | – | – | ja | ja | ja | ja (`write`; Agenten nur `draft` und `review`) |
| Fremde Kommentare ändern oder löschen (Moderation) | – | – | – | ja | ja | nein |
| Asset oder Set in ein anderes Projekt verschieben | – | – | – | im Quellprojekt (im Ziel genügt Bearbeiter) | ja | nein |
| Projekt ändern, archivieren, wiederherstellen; Mitglieder verwalten | – | – | – | ja | ja | nein |
| Projekte anlegen | – | – | – | – | ja | nur ein Agenten-Token für alle Projekte (`write`) |
| Slug eines Projekts ändern; Agenten mit ihren Tokens, Konten und Einladungen verwalten; Audit-Log lesen | – | – | – | – | ja | nein |
| Gast-Links eines Assets anlegen und ansehen (nur in der Web-UI) | – | – | ja | ja | ja | nein |
| Gast-Link widerrufen | – | – | den eigenen | ja | ja | nein |
| Eigenes Konto: Passwort, Name, persönliche Tokens | ja | ja | ja | ja | ja | nein |

- **Projekte legt ein globaler Admin an**, dazu ein Agent mit einem Token für alle Projekte (`kiste project create`, MCP `create_project`; ADR 0020). Ein neues Projekt hat keine Mitglieder; globale Admins sehen es, weitere Menschen trägt ein Admin ein. Ein Mensch ohne Mitgliedschaft sieht nichts. Was jemand nicht sehen darf, antwortet wie Unbekanntes (404); sichtbar, aber mit zu kleiner Rolle: 403 `insufficient_role`. Rollenänderungen gelten sofort, auch für laufende Sitzungen und Tokens.
- **Mitglieder** verwaltet ein Projekt-Admin im Projekt unter „Einstellungen“. Eintragen kann er nur Menschen, die er sieht (aus seinen Projekten); neue Menschen ordnet ein globaler Admin zu, beim Einladen oder in den Einstellungen. Ein Projekt behält mindestens einen Projekt-Admin (409 `last_project_admin`).
- **Sichtbarkeit:** Menschen sehen andere Menschen nur aus gemeinsamen Projekten (und sich selbst); Agenten sieht jeder. Wann ein Agent zuletzt aktiv war, sehen nur globale Admins. @Erwähnungen gelten nur für Mitglieder des Projekts, globale Admins und Agenten.
- **Agenten** haben keine Mitgliedschaft. Ihr Token begrenzt sie (Scopes und Projekte; keine Projekte heißt alle, auch später angelegte), und sie wirken in jedem Projekt, das ihr Token erreicht, als Bearbeiter, setzen aber nie `approved` oder `rejected`.
- **Persönliche Tokens** (Benutzermenü, „Meine Tokens“) wirken als Schnittmenge aus Token-Scopes, Token-Projekten und der Rolle ihres Menschen, höchstens als Bearbeiter. Projektverwaltung, Mitglieder, Moderation, Gast-Links, Konten und das Audit-Log gehen nur mit einer Anmeldung in der Web-UI, nie mit einem API-Token.
- **Das Admin-Token** darf, was ein globaler Admin darf, hat aber keinen Benutzer (kein Feedback, kein MCP). Gast-Links verwaltet es nicht (403 `forbidden`); es erreicht sie nur über das Deaktivieren ihres Erstellers.
- **Deaktivieren** (Verwaltung, Benutzer) beendet alle Sitzungen des Kontos, widerruft einen offenen Reset-Link und endgültig seine Gast-Links (Aktivieren bringt sie nicht zurück); seine persönlichen Tokens gelten nicht, solange es deaktiviert ist, und nach dem Aktivieren wieder. Der Handle bleibt vergeben. Niemand deaktiviert sich selbst oder nimmt sich das Admin-Recht (409 `self_change`).

## Gast-Links

Ein Gast-Link zeigt **ein** Asset in **einer eingefrorenen Version** jemandem ohne Konto, nur zur Ansicht (F-76, ADR 0019). Spätere Versionen und „als aktuell markieren“ ändern ihn nicht. Kandidaten-Sets und Assets ohne Version lassen sich nicht teilen, archivierte Assets und Assets archivierter Projekte auch nicht.

- **Anlegen** am Asset mit „Gast-Link“: Version (vorbelegt die gezeigte), Ablauf 1, 7 (Standard), 30 oder 90 Tage (Pflicht, es gibt kein „nie“) und ein Etikett, das nur das Team sieht. Der Link (`<KISTE_PUBLIC_URL>/s/<token>`) erscheint **nur einmal**; gespeichert ist nur sein Hash. Wer ihn verliert, widerruft ihn und legt einen neuen an. Anlegen dürfen Menschen ab der Rolle Bearbeiter im Projekt des Assets, nur mit Anmeldung in der Web-UI: nie ein Agent, nie ein API-Token (403 `token_not_allowed`), auch nicht das Admin-Token (403 `forbidden`); es gibt keinen CLI-Befehl und kein MCP-Werkzeug dafür.
- **Liste und Widerruf:** Die Liste „Gast-Links“ am Asset sehen Bearbeiter und höher, mit allen Links des Assets, Zustand (aktiv, abgelaufen, widerrufen, ruhend), Ersteller, Ablauf und „zuletzt geöffnet“. Widerrufen dürfen der Ersteller, Projekt-Admins und globale Admins; der Link gilt ab dem nächsten Abruf nicht mehr. **Verlängern geht nicht:** einen neuen Link anlegen und den alten widerrufen (das Anlegen widerruft nichts von selbst). Eine Gesamtliste aller Links gibt es nicht; globale Admins finden sie am Asset, Anlegen und Widerruf stehen im Audit-Log.
- **Was der Gast sieht:** Name und Typ des Assets, die Versionsnummer, „gültig bis“, die Hauptdatei im Viewer und zum Herunterladen, die Renditions `thumb-1024` und `preview-glb`, Bild- und Modellmaße, bei einer `.gltf`-Hauptdatei auch die Dateien der Version, die es nachlädt. **Nie:** Prompts, Herkunft, Workflow, Notiz, Beschreibung, Tags, Status, Benutzer, Projektname, Kommentare, SHA-256, andere Versionen, andere Extra-Dateien und andere Renditionsarten. Unbekannt, abgelaufen, widerrufen und ruhend antworten gleich: „Dieser Link ist nicht (mehr) gültig“ (404). Gäste kommentieren nicht; wer von außen kommentieren soll, bekommt eine Einladung mit der Rolle Kommentator.
- **„Nur Ansicht“ ist keine Kopiersperre:** Der Gast kann die Hauptdatei herunterladen und sieht die Dateinamen. Bei einer `.gltf`-Hauptdatei ist jede Extra-Datei der Version abrufbar, wenn man ihren Pfad kennt, auch eine, die das glTF nicht nennt. Was ein Gast geladen hat, holt kein Widerruf zurück, und wie oft er lädt, begrenzen nur Ablauf und Widerruf.
- **Der Link hängt am Ersteller:** **Wird der Ersteller deaktiviert, sind seine Links widerrufen, und eine Reaktivierung bringt sie nicht zurück.** Verliert er im Projekt des Assets die Rolle Bearbeiter (ein globaler Admin behält sie überall), wird das Asset in ein Projekt verschoben, in dem er nicht Bearbeiter ist, oder werden Asset oder Projekt archiviert, **ruht** der Link: Er antwortet wie ein unbekannter und gilt wieder, sobald Rolle, Projekt oder Archivstand zurückkehren, solange er nicht abgelaufen oder widerrufen ist. Wer das nicht will, widerruft vorher. Assets endgültig zu löschen gibt es noch nicht (F-94).
- **Betrieb:** `KISTE_PUBLIC_URL` muss für Gäste von außen erreichbar sein und `https` tragen; zeigt sie auf `http` oder `localhost`, warnt der Dialog. **Das Token steht im Pfad** (`/s/…` und `/api/v1/shared/…`): Kiste schwärzt es im eigenen Log, ein Reverse-Proxy (nginx und andere) schreibt es aber in sein Zugriffslog. Dort diese beiden Pfade schwärzen oder ihr Log nicht aufbewahren (bei nginx etwa ein eigener `location`-Block mit `access_log off;`). Gast-Seiten und ihre Dateien tragen `X-Robots-Tag: noindex, nofollow`. Abrufe von Gästen stehen nicht im Audit-Log; die einzige Spur ist „zuletzt geöffnet“ am Link (höchstens minutengenau).

## Datenschutz und Betrieb

Kiste führt ein Protokoll (Audit-Log), das nur globale Admins lesen (Web-UI: „Verwaltung“, „Audit-Log“; API: `GET /api/v1/audit` mit Anmeldung oder dem Admin-Token), nie ein API-Token, auch nicht das eines Admins. Projekt-Admins sehen es nicht. Es hält fest, wer wann was getan hat (ADR 0018):

- **Erfasst:** Änderungen an Projekten, Assets, Versionen, Kandidaten und Status; das Ändern und Löschen von Kommentaren anderer (ohne den Text); Konten, Rollen und Mitgliedschaften, Tokens, Agenten, Einladungen und Passwort-Resets; Anlegen und Widerrufen von Gast-Links (auch beim Deaktivieren des Erstellers); die Sperre eines Kontos nach zu vielen Fehlversuchen; Dateiabrufe (auch die Anzeige im Viewer) und ausgestellte Download-URLs, verdichtet zu einer Zeile je Akteur (Token, sonst Person), Weg, Datei und zehn Minuten. Was ein Agent ändert, steht mit dem Präfix seines Tokens darin; ein Upload über eine vorsignierte URL zählt für den, der sie ausstellte.
- **Nicht erfasst:** IP-Adressen und User-Agents, einzelne Fehlversuche bei der Anmeldung (außer der Sperre), Vorschaubilder, Renditions und die 3D-Vorschau (`GET /blobs/{sha256}`, eine bewusste Lücke; eine Rendition über eine Download-URL zählt dagegen), Texte von Kommentaren oder Beschreibungen, Tokens, Passwörter und Links. **Abrufe von Gästen** über einen Gast-Link stehen nicht darin (ein Gast ist kein Akteur); die einzige Spur ist „zuletzt geöffnet“ am Link.
- **Aufbewahrung:** Ereignisse bleiben unbegrenzt, Zugriffe und Sperren 90 Tage (`KISTE_AUDIT_RETENTION_DAYS`, `KISTE_AUDIT_ACCESS_RETENTION_DAYS`). Abgelaufene Einträge löscht der Server höchstens stündlich in kleinen Schritten; jeder Löschlauf hinterlässt selbst einen Eintrag. Eine geänderte Einstellung gilt nur für neue Einträge. Die Datenbankdatei schrumpft dadurch nicht, der Platz wird wiederverwendet.
- **Zuordnung:** Was mit dem Admin-Token geschieht, ist keiner Person zuzuordnen; der Eintrag nennt nur das Admin-Token. Eine weitergegebene Download-URL zählt für die Person, die sie ausgestellt hat, nicht für die, die sie benutzt. Beim Einlösen eines Reset-Links nennt das Protokoll das zurückgesetzte Konto, nicht, wer den Link tatsächlich öffnete.
- **Grenzen:** Das Protokoll schützt nicht gegen jemanden, der die Datenbankdatei selbst ändern kann; keine Route der API ändert oder löscht Einträge. Bei einem Stromausfall oder Absturz des Betriebssystems können die letzten Sekunden an Änderungen fehlen – dann fehlen Änderung und Protokolleintrag gemeinsam, die Datei bleibt konsistent. Schlägt das Schreiben eines Dateiabrufs fehl, liefert Kiste die Datei trotzdem aus (Warnung im Log).
- **Einsatz in einer Firma:** Wer Kiste mit Beschäftigten nutzt, sollte wissen, dass das Protokoll der Zugriffe pro Person Verhaltensdaten enthält; das ist datenschutzrechtlich relevant und kann der Mitbestimmung des Betriebsrats unterliegen.

**Server-Log** (stdout, `KISTE_LOG_LEVEL`): je Request Methode, Pfad, Status, Dauer und Request-ID. Abgelehnte Requests (403, 429, abgelehnte Anmeldedaten) stehen auf `warn` mit Fehlercode und Akteur (Art, Benutzer-ID, Token-ID), nie mit Passwort, Token, Signatur, Query oder Body. Einladungs- und Reset-Tokens stehen nur im URL-Fragment und im Body, also nie im Log. Das Token eines Gast-Links steht im Pfad; Kiste schwärzt es (`/s/[redacted]`, `/api/v1/shared/[redacted]/…`), ein Reverse-Proxy aber nicht (Abschnitt [Gast-Links](#gast-links)). Eine IP nennt Kiste nirgends; die steht nur im Zugriffslog eines Reverse-Proxys. Ein Client kann `X-Request-Id` setzen (bis 255 Zeichen aus Buchstaben, Ziffern, `_`, `-`, `=`) und seine Aufrufe so im Log und im Protokoll wiederfinden; die ID wählt der Client, sie beweist nichts.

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

- **Token:** ein API-Token (`kiste_…`, ADR 0008) oder das Admin-Token. Ein Mensch holt sich sein persönliches Token nach dem Annehmen der Einladung in der Web-UI unter „Meine Tokens“ (Benutzermenü); es wirkt höchstens mit seiner Rolle und höchstens als Bearbeiter (Abschnitt [Konten und Rollen](#konten-und-rollen)). Ein Agent bekommt sein Token von einem globalen Admin (Verwaltung, Agenten). `kiste whoami` nennt die Projekte mit der Rolle, in der das Token dort wirkt (`Projects: space-boys (editor), mond (viewer)`, bei allen Projekten `all (as editor)`). Für Skripte geht es über stdin: `printf %s "$TOKEN" | node kiste.mjs login http://localhost:3000`. Als Argument nimmt die CLI es nicht an (Prozessliste, Shell-History).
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
- **Auffindbarkeit** (F-46): Assets findet man über Name, Beschreibung und Tags. Darum setzt `push --new` beides schon beim Anlegen (`--description <text|@datei>`, `--tag` mehrfach), und `update` ändert Name, Beschreibung und Tags später, bei Assets wie bei Kandidaten-Sets (`--tag` und `--untag` ändern nur diese Tags, die übrigen bleiben). `search` sucht mit `--any` nach Bedarf: ein Wort genügt, Treffer mit mehr getroffenen Wörtern stehen vorn. Besser Stichwörter als Sätze, denn Füllwörter zählen als Wörter mit. `--sort approved` stellt Freigegebenes voran, `--kind any` nimmt Kandidaten-Sets dazu (Spalte TYPE: `set`). Die Tabelle zeigt die Tags und darunter die gekürzte Beschreibung; `--json` liefert beides ganz, dazu je Treffer den Ersteller (`creator`) und bei Sets die Zähler (`counts`: Kandidaten und als eigenes Asset behaltene), die Wahl (`pick`) und die Art der Entscheidung (`decision`).
- **`pull`** schreibt erst in eine Temp-Datei und benennt sie um, wenn der SHA-256 stimmt; eine bestehende Datei ersetzt es nur mit `--force`.
- **Agenten** dürfen nur `draft` und `review` setzen; bei `approved` und `rejected` antwortet `status` mit einer Erklärung (HTTP 403). Ein Mensch braucht dafür mindestens die Rolle Bearbeiter; reicht die Rolle für einen Befehl nicht, erklärt die CLI es (`insufficient_role`, HTTP 403, Exit 1).
- Ausgabe für Menschen sind Tabellen und einzelne Zeilen; mit `--json` kommen stattdessen die API-Objekte. `push`, `set create` und `set add` nennen den Link in die Web-UI (`Web UI: …`, aus `KISTE_PUBLIC_URL`); mit `--json` steht er als `url` im Asset bzw. Set (`push --new`, `set create`) oder in `{items, url}` (`set add`); `push --asset` gibt dort die Version aus, ohne Link.

**Review und Kandidaten** (F-62, F-64): Der Kreislauf „hochladen → Mensch sichtet und kommentiert → nacharbeiten“ geht ganz über die Kommandozeile.

```bash
kiste set create space-boys "Anker, Lauf 1" --provenance '{"tool": "comfyui"}'   # gibt space-boys/anker-lauf-1 und den Link aus
kiste set create space-boys "Anker, Lauf 2" --derived-from 'space-boys/anker-lauf-1#3,#11'   # Folgelauf aus Kandidat 3 und 11
kiste set add space-boys/anker-lauf-1 bild-*.png --provenance-from herkunft.jsonl # je Datei ein Kandidat
kiste set favorite space-boys/anker-lauf-1 2       # Favorit des Agenten: wird die aktuelle Version des Ziels
kiste set built space-boys/motor-aufnahmen 1        # Rohmaterial-Set (set create --raw): Version des Ziels ist aus Kandidat 1 gebaut
kiste feedback                                      # offenes Feedback: Kommentare, Verwerfungen, Entscheidungen über deine Sets
kiste feedback --since 2026-10-19T08:00:00.000Z     # nur, was sich seitdem geändert hat
kiste set promote space-boys/anker-lauf-1 2 4 --new "Anker"   # Kandidaten Nr. 2 und 4 als eigenes Asset behalten
kiste comment space-boys/anker "Rost zu orange" --version 2   # neuer Kommentar (ohne --version: die aktuelle Version)
kiste comment --reply <id> "Mache ich"              # <id>: die Thread-ID aus `kiste feedback`
kiste comment --resolve <id> --fixed-in 3           # erledigt; --fixed-in nennt die Version, die es behebt
kiste comment space-boys/anker "Rost zu orange" --at 0.61,0.56   # an einer Stelle im Bild; auch --at-time 0:42-0:48, --at-line 12-14
```

- **`feedback`** zeigt, was der Benutzer des Tokens als Nächstes bearbeiten soll, gruppiert nach Asset bzw. Set und mit Link in die Web-UI. Die CLI holt alle Seiten und gibt ein `nextSince` aus (`--json`: `{groups, nextSince}`); kommt eine Gruppe beim Blättern zweimal, vereinigt sie beide Fassungen (nichts geht verloren, ein eben erledigter Thread steht höchstens einmal noch als offen da). Die CLI merkt sich nichts: Wer in einer Schleife fragt, übergibt das `nextSince` des letzten Abrufs als `--since` des nächsten, dann erscheint jede Änderung in genau einem Abruf. Ohne `--since` kommt alles Offene und die Entscheidungen `picked` der letzten 7 Tage. Das Admin-Token hat keinen Benutzer und deshalb kein Feedback.
- **Verortete Kommentare** (F-53, ADR 0013): Ein Thread kann an einer Stelle der Version hängen. `kiste feedback` zeigt sie je Thread in einer Zeile `Location:` (`x 0.61 · y 0.56 (px 624/573)`, `0:42-0:48`, `lines 12-14: “…”`, `node Hull_Aft · x 1.24 y 0.31 z -0.4 m`), `kiste show` in der Liste der offenen Kommentare (`@ x 0.61 · y 0.56`); mit `--json` stehen `anchor` und `anchorPx` unverändert im Dokument. `comment` setzt eine Stelle mit genau einer der Optionen `--at <x>,<y>` (Bild, Video: 0–1 von links oben, oder Pixel mit Suffix `px`, dann braucht es die Bildgröße der Version), `--at-time <von>-<bis>` (Audio, Video: Sekunden oder `m:ss`) und `--at-line <von>[-<bis>]` (Text). Passt die Option nicht zum Dateityp der Version, endet der Aufruf mit Exit-Code 2 und nennt, was passt. Die Stelle an einem 3D-Modell (`surface`) gibt es nur über MCP (`add_comment` mit `anchor`) und REST.
- **`set create`** trägt wie `push`, `set add`, `set favorite`, `set built` und `set promote` einen `Idempotency-Key`; nach einem Fehler ohne Antwort, nach Strg+C und nach einer Zeitüberschreitung nennt die Meldung den Schlüssel, mit dem `--idempotency-key` den neuen Lauf gefahrlos macht (kein zweites Set, kein doppelt behaltener Kandidat).
- **`set add`** legt je Datei einen Kandidaten an, in Stapeln zu 100. `--provenance-from` ist eine JSONL-Datei, je Zeile ein Objekt mit `file` (der Pfad wie auf der Kommandozeile) und der Herkunft dieser Datei: `{"file": "bild-1.png", "seed": 7, "prompt": "ein Anker"}`. Ganze Zahlen über 2^53 (ein ComfyUI-Seed hat bis zu 64 Bit) lehnt die CLI ab, weil JSON sie rundet; sie gehören als Zeichenkette hinein (`"seed": "18446744073709551615"`), ebenso in `--meta` und `--provenance` von `push`. Dateien ohne Zeile bekommen keine eigene Herkunft (die PNG-Metadaten liest der Server); eine Zeile für eine Datei, die nicht auf der Kommandozeile steht, bricht ab, bevor etwas hochgeladen wird. Wiederholt man einen abgebrochenen Lauf mit demselben `--idempotency-key`, legt `set add` die schon angelegten Stapel nicht noch einmal an (die Meldung nennt den Schlüssel); ohne ihn entstünden sie doppelt. Hochladen und Fortsetzen großer Dateien wie bei `push`; die Zeile `Uploading <datei> (<größe>)…` erscheint für Dateien über 50 MB, wenn deren Übertragung beginnt. Renditions je Kandidat stehen in derselben Zeile unter `renditions` (`{"file": "a.blend", "renditions": {"preview-glb": "a.glb"}}`, Pfade relativ zum aktuellen Verzeichnis); sie gehören nicht zur Herkunft.
- **`set favorite`** setzt den Favoriten des Agenten (nur mit einem Agenten-Token): Er wird sofort die aktuelle Version des Ziels (`set create --target`, geerbt oder mit dem ersten Favoriten angelegt), und die Ausgabe nennt `projekt/asset` zum Weiterarbeiten (ADR 0020). In einem Rohmaterial-Set (`set create --raw`, ADR 0021) kopiert Kiste nie: Der Agent lädt die aus einem Kandidaten gebaute Version selbst ins Ziel hoch, meldet sie mit `set built <projekt/set> <nr>` und setzt erst dann den Favoriten ([Anleitung für Agenten](docs/agents.md), Abschnitt 11.5).
- **`set promote`** behält Kandidaten als eigenes, neues Asset (`--new <name>`) und nimmt ihre Nummern (die Versionsnummern in `kiste show projekt/set`); eine unbekannte Nummer bricht ab, ohne etwas zu behalten. In ein bestehendes Asset kommt ein Kandidat nur als Favorit oder Wahl; `--asset` gibt es nicht mehr. `set` arbeitet nur an Kandidaten-Sets, ein Asset (und `push` an einem Set) wird mit Hinweis abgelehnt.
- **Entscheidung** (ADR 0020, ADR 0021): Entscheidet ein Mensch über ein Set, steht das bei dem Set in `kiste feedback` als Block `Decision:`: `picked #4 (your favorite was #2)` mit der Version der Wahl im Ziel (`Pick: space-boys/anker v5`; nach „Passt“ kann eine spätere Version aktuell sein) und darunter, wenn die Wahl nicht der Favorit ist, dem Thread „Gewählt: …“ am Kandidaten, oder `none fits` mit Gründen, Notiz, Urheber und Zeit; mit `--json` steht `decision` unverändert im Dokument. „Keiner passt“ bleibt offen, bis der Agent einen Folgelauf anlegt: `kiste set create <projekt> <name> --derived-from '<projekt/set>#<n>[,#<m>…]'` (die Option darf mehrfach vorkommen, für Kandidaten verschiedener Sets; in Anführungszeichen, damit die Shell das `#` nicht deutet). Der Verweis muss ein Set desselben Projekts und einen Kandidaten nennen, den es gibt; sonst endet der Aufruf mit Exit-Code 2, und die Meldung nennt die gültigen Nummern. `set create` und `show projekt/set` nennen die Kette (`Derived from: space-boys/anker-lauf-1#3,#11 (Anker, Lauf 1)`; bei `show --json` als `derivedFrom`). Entscheiden tut der Mensch in der Oberfläche, nicht die CLI. Bei MCP liefert `list_open_feedback` die `decision` (mit `by` als Handle), und `create_candidate_set` nimmt `derivedFrom: [{ref, number}]`.

Hintergrund: ADR 0010.

## MCP (Claude Code und andere Agenten)

Kiste ist ein MCP-Server (Streamable HTTP) unter `<KISTE_PUBLIC_URL>/mcp`. Claude Code bindet ihn so ein:

```bash
claude mcp add --transport http kiste http://localhost:3000/mcp --header "Authorization: Bearer <TOKEN>"
```

- **Token:** ein API-Token, am besten das eines Agenten (Web-UI, Verwaltung, Agenten; nur globale Admins) mit den Scopes, die er braucht, und nur seinen Projekten; ein persönliches Token („Meine Tokens“) geht auch und wirkt dann höchstens mit der Rolle seines Menschen, höchstens als Bearbeiter. Das Admin-Token lehnt `/mcp` ab (403 `api_token_required`): Es hat keinen Benutzer, dem Kiste Uploads und Kommentare zuordnen könnte. Ein Cookie der Web-UI genügt nie (401).
- **Ins Repo gehört das Token nicht.** Der Befehl oben legt es in die Shell-History und in Claudes Konfiguration (Standard: lokal, nicht im Projekt; nie `--scope project` mit einem Klartext-Token). In einer geteilten `.mcp.json` steht stattdessen `"headers": {"Authorization": "Bearer ${KISTE_TOKEN}"}`; Claude Code setzt die Umgebungsvariable ein.
- **Werkzeuge** (18): `search_assets`, `get_asset`, `list_versions`, `create_project`, `create_asset`, `update_asset`, `upload_version`, `get_download_url`, `create_candidate_set`, `set_favorite`, `set_built`, `upload_rendition`, `add_candidates`, `list_open_feedback`, `list_comments`, `add_comment`, `resolve_comment`, `set_status`. Jedes ist eine Folge von API-Aufrufen mit diesem Token: Es darf über MCP genau, was es über die API darf (Scopes, Projekte, Rolle; Agenten setzen nur `draft` und `review`); jede Beschreibung endet mit den nötigen Scopes und der Mindestrolle. `list_comments` liest die Kommentare eines Assets ganz (auch, ob ein eigener `add_comment` ankam), `upload_rendition` liefert URLs für Renditions, deren SHA-256 dann in `renditions` von `upload_version` oder `add_candidates` steht. Werkzeuge mit `projekt/asset` lösen die Referenz über die API auf und brauchen dafür auch `read`. Bei Kandidaten-Sets blättert `list_versions` (`limit`, `cursor`) und liefert kompakte Einträge. `create_asset` nimmt Beschreibung und `tags`, `update_asset` ändert Name, Beschreibung und Tags (`addTags`, `removeTags`), und `search_assets` zeigt zu jedem Treffer die Tags und die auf 200 Zeichen gekürzte Beschreibung. `add_comment` nimmt einen `anchor` (die Stelle der Version, auch am 3D-Modell), `create_candidate_set` ein `target` (das Asset, für das der Lauf ist), ein `derivedFrom` (der Ursprung eines Folgelaufs) und `raw` (ein Rohmaterial-Set), `set_favorite` setzt den Favoriten des Agenten, der sofort die aktuelle Version des Ziels wird (ADR 0020), und `set_built` meldet in einem Rohmaterial-Set, aus welchem Kandidaten eine Version des Ziels gebaut ist (ADR 0021). `create_project` legt ein Projekt an, nur mit einem Agenten-Token für alle Projekte; ein vergebener Slug ergibt 409 `slug_taken` mit dem vorhandenen Projekt.
- **Nie über MCP und nie mit einem API-Token:** Projekte verwalten (ändern, archivieren; anlegen nur mit einem Agenten-Token für alle Projekte), Mitglieder, Einladungen, Konten, Agenten und Tokens, Gast-Links, das Audit-Log.
- **Dateien** gehen nie durch MCP: `upload_version`, `upload_rendition` und `add_candidates` liefern vorsignierte URLs für `curl -sS --fail-with-body -T <datei> "<url>"` (nicht `-f` allein: Es verschluckt den Body einer Fehlerantwort, etwa `url_used` mit `details`), `get_download_url` eine für `curl -fsSo <datei> "<url>"` (ADR 0009).
- Der Einstieg für Agenten ist `list_open_feedback`: Kommentare an ihren Versionen (mit `anchor` und `anchorPx`, wenn sie an einer Stelle hängen), Erwähnungen, Verwerfungen und die Entscheidung eines Menschen über ihre Kandidaten-Sets (`decision`).

Hintergrund: ADR 0008 (Abschnitt MCP). Einrichtung, Werkzeuge mit ihren Scopes und Beispielabläufe: [`docs/agents.md`](docs/agents.md).
