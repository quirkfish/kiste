# Kiste für Agenten

Ein Agent legt seine Ergebnisse (Bilder, 3D-Modelle, Audio, Text) mit Herkunft in Kiste ab, bei vielen Varianten als Kandidaten-Set mit seinem Favoriten, mit dem er sofort weiterarbeitet. Menschen sichten, vergleichen, entscheiden, kommentieren und geben frei oder verwerfen. Der Agent liest das offene Feedback und liefert die nächste Version (Leitidee, [Anforderungen](requirements.md), Abschnitt 1).

Diese Seite bringt einen neuen Agenten in etwa 15 Minuten an: erst der Schnellstart, dann die Referenz, am Ende drei durchgespielte Abläufe (ComfyUI, Blender und ein Rohmaterial-Set).

Es gibt zwei Wege, beide mit demselben Token und denselben Rechten, denn beide rufen die REST-API auf:

- **CLI `kiste`:** eine einzelne Datei, braucht nur Node.js 24. Sie lädt Dateien selbst hoch (große fortsetzbar, mit Renditions) und lädt herunter. Erste Wahl, wenn der Agent eine Shell hat.
- **MCP:** achtzehn Werkzeuge für Claude Code und andere MCP-Clients. Dateien gehen nie durch MCP; die Werkzeuge liefern vorsignierte URLs, die der Agent mit `curl` nutzt.

## 1. Schnellstart

Voraussetzungen:

- Kiste läuft und ist vom Rechner des Agenten erreichbar (README, Abschnitt „Betrieb mit Docker“). `KISTE_PUBLIC_URL` muss die Adresse sein, unter der der Agent Kiste erreicht: Links und vorsignierte URLs zeigen dorthin.
- Es gibt ein Projekt, oder der Agent legt es selbst an. Projekte legt ein **globaler Admin** in der Web-UI an, und ein **Agenten-Token für alle Projekte** mit `write` (`kiste project create`, MCP `create_project`, ADR [0020](decisions/0020-auswahl-mit-agenten-favorit.md)); jedes andere Token kann das nicht (403 `token_not_allowed`). Den Slug nennt die Adresse (`/p/space-boys` heißt `space-boys`); der Agent bekommt ihn gesagt oder hat ihn beim Anlegen bekommen.
- Auf dem Rechner des Agenten: Node.js 24 (CLI) und `curl` (vorsignierte URLs).

### 1.1 Agent und Token anlegen (Mensch, Web-UI, globaler Admin)

Agenten und ihre Tokens verwaltet nur ein globaler Admin.

1. Benutzermenü, Verwaltung, **Agenten**, **Neuer Agent**: Name (erscheint im Verlauf und in Kommentaren, z. B. „ComfyUI“) und Handle (`comfy-bot`; klein, `a-z`, `0-9`, `-`, höchstens 32 Zeichen). Der Handle steht in @Erwähnungen und lässt sich nicht mehr ändern.
2. Beim Agenten **Tokens** aufklappen, **Neues Token**: Name (wofür, z. B. „ComfyUI-Rechner“), Scopes, Projekte, Ablauf. Vorbelegt sind der Name des Agenten mit dem heutigen Datum (z. B. „ComfyUI 2026-10-20“), alle drei Scopes, alle Projekte und 90 Tage; so genügt ein Klick auf **Token anlegen**. Wer Tokens für mehrere Rechner holt, passt den Namen an (z. B. „ComfyUI Werkstatt-PC“), damit sie in der Liste unterscheidbar bleiben.
3. Das Token **sofort kopieren**: Es steht nur einmal im Klartext da. Der Dialog bietet fertige Befehle für den CLI-Login, die Umgebungsvariablen und MCP.

| Scope | Erlaubt |
|---|---|
| `read` | Projekte, Assets, Dateien, Kommentare und Verlauf lesen; offenes Feedback |
| `write` | Assets, Versionen und Kandidaten-Sets anlegen, hochladen, Status setzen (`draft`, `review`), den Favoriten setzen, gebaute Versionen melden, Kandidaten behalten; mit einem Agenten-Token für alle Projekte auch Projekte anlegen |
| `comment` | Kommentare schreiben, ändern und erledigen |

Üblich sind alle drei, deshalb sind sie vorbelegt. Ein Agent, der nur prüft, braucht `read` und `comment`. Die meisten Befehle brauchen `read` mit: Eine Referenz wie `space-boys/anker` löst Kiste über eine Leseabfrage auf (Tabellen in 2.1 und 4.1).

**Rollen.** Menschen haben je Projekt eine Rolle (ADR [0016](decisions/0016-projektrollen-und-mitgliedschaft.md)); jede schließt die darunter ein. Die Rollenleiter entspricht der Scope-Leiter: `read` braucht mindestens Betrachter, `comment` Kommentator, `write` Bearbeiter. Für ein Token gilt die Spalte „API-Token“, und zwar nur, soweit auch die Rolle reicht (siehe unten). Dieselbe Tabelle steht in der README:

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

Die Projekte beschränken das Token: leer heißt alle, auch später angelegte; sonst nur die gewählten. Agenten haben **keine Mitgliedschaft** in Projekten: Ihr Zugriff hängt allein am Token, und in jedem Projekt, das es erreicht, wirkt es als Bearbeiter (mit der Statusregel aus Abschnitt 5). **Projekte anlegen** darf von den Tokens nur ein Agenten-Token ohne Projektbeschränkung (leere Projektliste, also alle Projekte) mit `write`; ein auf Projekte beschränktes Agenten-Token und jedes persönliche Token, auch das eines Admins, bekommen 403 `token_not_allowed`. Das neue Projekt hat keine Mitglieder: Globale Admins sehen es wie jedes Projekt, das anlegende Token erreicht es sofort als Bearbeiter, weitere Menschen trägt ein Admin ein. Wer einem Agenten das erlauben will, gibt ihm also ein Token für alle Projekte. Ein fremdes Projekt antwortet wie ein unbekanntes (404), damit das Token nichts über andere Projekte verrät. Der Ablauf ist 30, 90 oder 365 Tage oder nie (vorbelegt: 90 Tage). Jedes Token lässt sich widerrufen; die Liste zeigt, wann es zuletzt benutzt wurde. Einen Agenten zu deaktivieren sperrt alle seine Tokens, bis er wieder aktiviert wird.

Ein Token pro Rechner und Aufgabe, mit sprechendem Namen: So lässt sich eines widerrufen, ohne die anderen anzufassen.

**Persönliche Tokens.** Ein Mensch kommt über eine Einladung eines globalen Admins zu seinem Konto (README, Abschnitt „Betrieb mit Docker“) und holt sich danach für seine eigene Kommandozeile unter „Meine Tokens“ (Benutzermenü) ein persönliches Token; es handelt als er. Dort ist der Name „Kommandozeile“ mit dem heutigen Datum vorbelegt, die Scopes wie beim Agenten, aber nur, soweit seine Rolle sie in den gewählten Projekten erlaubt: Ein Scope, den keine seiner Rollen dort erlaubt, ist ausgegraut und mit der nötigen Rolle beschriftet. Das wirksame Recht eines persönlichen Tokens ist die **Schnittmenge aus Token-Scopes, Token-Projekten und seiner Rolle**, höchstens Bearbeiter, auch bei einem Projekt-Admin oder globalen Admin (Tabelle oben). Ein Mensch ohne Mitgliedschaft in einem Projekt sieht es nicht (globale Admins sehen alle), auch nicht mit einem Token für alle Projekte. Ein Token für Projekte, die der Mensch nicht sieht, lehnt der Server ab (422).

Das Admin-Token (`KISTE_ADMIN_TOKEN`) gehört nicht in die Konfiguration eines Agenten: Es hat keinen Benutzer, deshalb gibt es damit kein Feedback und kein MCP. Es ist der Rückfall für Menschen: Hat jemand sein Passwort vergessen, stellt ein globaler Admin in der Verwaltung einen Reset-Link aus; ist kein Admin mehr erreichbar, stellt das Admin-Token ihn aus (`GET /api/v1/accounts`, dann `POST /api/v1/accounts/{id}/password-reset`; README, Abschnitt „Betrieb mit Docker“).

Hintergrund: [ADR 0008](decisions/0008-api-tokens-scopes-projektbeschraenkung.md).

### 1.2 Anbinden

`https://kiste.example.org` steht auf dieser Seite für die **eigene Adresse** (`KISTE_PUBLIC_URL`), `<TOKEN>` für das Token aus 1.1: bei einem Agenten das, das ein globaler Admin unter Verwaltung, Agenten ausstellt; bei einem Menschen sein persönliches Token aus „Meine Tokens“, nachdem er seine Einladung angenommen hat.

**CLI.** Der Server liefert die Datei aus (Auslieferung und Sicherheit: [ADR 0010](decisions/0010-cli-als-bundle.md)). Sie gehört ausführbar in den `PATH` (hier `~/.local/bin`), damit `kiste` auch in Shells ohne Profil gefunden wird:

```bash
curl -fsSo kiste.mjs https://kiste.example.org/cli/kiste.mjs
chmod +x kiste.mjs && mv kiste.mjs ~/.local/bin/kiste     # die Datei beginnt mit #!/usr/bin/env node
```

Ein `alias kiste='node …'` taugt dafür nicht: Aliase gelten in nicht interaktiven Shells nicht, und dort laufen Agenten. Wer die Datei lieber liegen lässt, schreibt ein Wrapper-Skript im `PATH` (`#!/bin/sh`, dann `exec node /pfad/zu/kiste.mjs "$@"`). Außerhalb von `localhost` nur über `https` laden und anmelden: `kiste.mjs` ist Programmcode vom Server, über `http` kann ihn jemand auf dem Weg austauschen und beim Login das Token mitlesen.

**Der Weg für Agenten** braucht kein `login` und legt nichts auf die Platte: Server und Token kommen aus der Umgebung und haben Vorrang vor einer gespeicherten Anmeldung.

```bash
export KISTE_SERVER=https://kiste.example.org
export KISTE_TOKEN=<TOKEN>
kiste whoami
```

Das Token gehört **nie** ins Repo, in ein eingechecktes Skript, in Logs oder in Prompts: Es kommt aus einem Geheimnis-Speicher oder einer Datei außerhalb des Repos in die Umgebung. Die CLI gibt es nie aus und nimmt es nie als Argument.

**Am Terminal** (ein Mensch) fragt `login` das Token ohne Echo ab, prüft es und speichert es:

```bash
kiste login https://kiste.example.org
```

`kiste whoami` zeigt, wer das Token ist und was es darf:

```text
Server:   https://kiste.example.org
User:     ComfyUI (@comfy-bot)
Auth:     API token "ComfyUI-Rechner" (DEMO1234…), expires 2027-01-18T10:00:00.000Z
Scopes:   read, write, comment
Projects: space-boys (editor)
```

Der Zusatz `expires` steht nur bei einem Token mit Ablauf (vorbelegt sind 90 Tage); danach antwortet der Server mit 401, und ein Mensch stellt ein neues Token aus. `Projects:` nennt jedes erreichbare Projekt mit der Rolle, in der das Token dort wirkt (höchstens acht, dann `… and N more`); bei einem Token für alle Projekte steht `all (as editor)` (Agent) bzw. `all`, wenn die Rollen verschieden sind, und ohne jedes Projekt `none (no project role)`. Mit `--json` kommt das Objekt von `GET /auth/me` (`allProjects`, `projects` mit `id`, `slug` und `role`).

**MCP** (Streamable HTTP, `<KISTE_PUBLIC_URL>/mcp`), für Claude Code:

```bash
claude mcp add --transport http kiste https://kiste.example.org/mcp --header "Authorization: Bearer <TOKEN>"
```

Dieser Befehl legt das Token in die Shell-History und in Claudes Konfiguration (Standard ist der lokale Bereich, also nicht im Projekt; `--scope user` gilt für alle Projekte des Benutzers). **Nie `--scope project` mit einem Klartext-Token:** Das schriebe es in die `.mcp.json` des Repos. Wer das Token weder in der History noch in der Konfiguration haben will, setzt `KISTE_TOKEN` in der Umgebung und bindet Kiste über eine `.mcp.json` ein, in der nur die Variable steht; Claude Code setzt sie beim Start ein:

```json
{
  "mcpServers": {
    "kiste": {
      "type": "http",
      "url": "https://kiste.example.org/mcp",
      "headers": { "Authorization": "Bearer ${KISTE_TOKEN}" }
    }
  }
}
```

In Claude Code zeigt `/mcp`, ob `kiste` verbunden ist und seine Werkzeuge kennt (Liste in Abschnitt 4).

### 1.3 Der erste Upload

CLI, ein Aufruf (Asset und erste Version; Beschreibung und Tags gehören gleich dazu, denn so wird das Asset später gefunden, Abschnitt 8):

```bash
kiste push anker.png --new space-boys --name "Anker" --note "erster Entwurf" \
  --description "Rostiger Schiffsanker, Seitenansicht" --tag stil/rost --tag schiff \
  --provenance '{"tool": "comfyui", "prompt": "ein rostiger Anker", "seed": 7}'
# Created space-boys/anker from anker.png (237 B), version 1
# Web UI: https://kiste.example.org/p/space-boys/a/anker
# Tags: schiff, stil/rost
```

MCP, drei Schritte (die Datei geht über `curl`, nicht durch MCP):

```text
create_asset    {"project": "space-boys", "name": "Anker", "description": "Rostiger Schiffsanker, Seitenansicht",
                 "tags": ["stil/rost", "schiff"]}                                → ref "space-boys/anker"
upload_version  {"asset": "space-boys/anker", "path": "anker.png", "mime": "image/png",
                 "provenance": {"tool": "comfyui", "prompt": "ein rostiger Anker", "seed": 7}}
                                                                                → url
curl -sS --fail-with-body -T anker.png "<url>"                                  # Antwort: die neue Version als JSON
```

`mime` ist bei MCP Pflicht: `curl -T` schickt keinen Typ, und ohne `image/png` entstehen weder Thumbnails noch ausgelesene Bildmetadaten. Die CLI leitet ihn aus der Endung ab. Gespeichert wird er normalisiert (klein geschrieben, ohne Parameter wie `; charset=…`).

Im Browser erscheint das Asset unter `https://kiste.example.org/p/space-boys/a/anker`. Den Link nennen `kiste push`, `set create`, `set add` und `feedback` (in der REST-API und bei `--json` als `url` des Assets bzw. Sets; `push --asset --json` gibt die Version ohne Link aus) sowie die Antworten der MCP-Werkzeuge.

### 1.4 Feedback lesen

```bash
kiste feedback                    # MCP: list_open_feedback {}
```

```text
Open feedback: 1 group.

space-boys/anker  Anker  (asset, v1, draft)
  https://kiste.example.org/p/space-boys/a/anker
  Thread 01a15634-2de1-7000-92b7-2ed129cd99f2  v1  (yours, you are mentioned)  open since 2026-10-19 22:07 UTC
    https://kiste.example.org/p/space-boys/a/anker?v=1&thread=01a15634-2de1-7000-92b7-2ed129cd99f2
    @rainer, 2026-10-19 22:07 UTC:
      Rost zu orange, bitte mehr Blau. @comfy-bot

Next call: kiste feedback --since 2026-10-19T22:07:02.751Z
```

Die URL eines Threads mit `&thread=<id>` öffnet in der Web-UI den Reiter „Kommentare“ der Asset-Seite bei diesem Thread; bei einem Kandidaten-Set führt sie zum Kandidaten (`?c=<n>`).

Der Kreislauf des Agenten ist dann immer derselbe (Details in Abschnitt 9):

```bash
kiste feedback --since <nextSince des letzten Abrufs>          # was ist neu?
kiste push anker-v2.png --asset space-boys/anker --note "mehr Blau"   # die nächste Version
kiste comment --reply <thread-id> "Erledigt in v2"             # optional: antworten
kiste comment --resolve <thread-id> --fixed-in 2               # Thread erledigen
kiste status space-boys/anker review --reason "bitte prüfen"   # als fertig melden
```

Damit ist der Agent angebunden. Der Rest dieser Seite ist Nachschlagewerk.

## 2. Befehle der CLI

Globale Optionen gehen vor oder nach dem Befehl, die eigenen Optionen eines Befehls hinter seinen Namen (`kiste push x.png --new foo`, nicht `kiste --new foo push x.png`): `--server <url>`, `--json`, `--quiet`, `--help`, `--version`. `kiste --help` listet alle Befehle, `kiste <befehl> --help` erklärt einen.

- **Anmeldung:** `kiste login [url]` speichert Server und Token in `$XDG_CONFIG_HOME/kiste/config.json`, sonst `~/.config/kiste/config.json` (Windows: `%APPDATA%\kiste\config.json`), mit Rechten 0600. Für Skripte geht das Token über stdin (`printf %s "$TOKEN" | kiste login <url>`); als Argument nimmt die CLI es nie an. Das gespeicherte Token gilt nur für den Server, für den es gespeichert wurde. Vorrang: `--server`, dann `KISTE_SERVER`, dann die Datei; für das Token `KISTE_TOKEN`, dann die Datei.
- **Ausgabe:** Für Menschen Tabellen und Zeilen. Mit `--json` ist stdout genau ein JSON-Dokument, auch bei Fehlern (`{"error": {"code": "…", "message": "…"}}`, bei einem Fehler des Servers dazu `serverCode` und bei `slug_taken` `details`, Abschnitt 13), stderr bleibt leer. `--quiet` gibt nur Fehler aus. Das Token steht in keiner Ausgabe.
- **Exit-Codes:** 0 ok, 1 Fehler zur Laufzeit (Netz, Server, Anmeldung), 2 falsche Benutzung.
- **Version:** `kiste --version` zeigt CLI- und Server-Version und warnt bei Abweichung. Nach einem Update des Servers die `kiste.mjs` neu laden.
- **Referenzen:** Ein Asset oder Kandidaten-Set heißt `projekt/asset`, wie im Pfad der Web-UI. Eine Version wird nie in der Referenz genannt, sondern mit `--version <n>`. `projekt/asset@3` versteht kein Befehl.

### 2.1 Befehle und Scopes

| Befehl | Was | Scopes |
|---|---|---|
| `whoami` | wer bin ich, was darf mein Token | jedes gültige Token |
| `project create <name> [--slug s] [--description text\|@datei] [--color farbe]` | neues Projekt, nur mit einem Agenten-Token für alle Projekte (Abschnitt 1.1) oder dem Admin-Token; gibt den Slug aus. `--color` nennt die Farbe des Projekts in der Web-UI, eine von `amber`, `teal`, `violet`, `cobalt`, `rose`, `sky`, `orchid`, `moss`, `olive`, `brick` (ein anderer Wert: Exit 2); ohne sie vergibt Kiste die erste Farbe dieser Reihenfolge, die kein Projekt trägt (sind alle vergeben, die am seltensten benutzte); mit `--json` steht die Farbe als `color` im Projekt. Ist der Slug (angegeben oder aus dem Namen) vergeben, entsteht mit dem Agenten-Token nichts: Exit 1, Code `slug_taken`, die Meldung nennt das vorhandene Projekt, mit `--json` auch `error.details.project` (`id`, `slug`, `name`). Das Admin-Token bekommt stattdessen wie die Web-UI einen freien Slug mit angehängter Zahl (bei einem vergebenen `--slug` Exit 1) | `write` |
| `push <datei> --new <projekt> [--name n] [--description text\|@datei] [--tag t]…` | neues Asset mit erster Version, dazu Beschreibung und Tags (Abschnitt 8) | `write` |
| `push <datei> --asset <projekt/asset>` | neue Version, wird die aktuelle | `read`, `write` |
| `update <projekt/asset\|projekt/set> [--name n] [--description text\|@datei] [--tag t]… [--untag t]…` | Name, Beschreibung und Tags eines Assets oder Kandidaten-Sets ändern (Abschnitt 8) | `read`, `write` |
| `pull <projekt/asset> [--version n] [-o pfad] [--force]` | Hauptdatei laden, SHA-256 prüfen; liegt darüber eine `kiste.json`, trägt es die Datei dort ein (Abschnitt 2.2) | `read` |
| `init [--name n]` | legt `kiste.json` im aktuellen Verzeichnis an, meist der Wurzel des Spiel-Repos, und nennt den Verbraucher; mit `--name` in einem Repo mit `kiste.json` benennt es ihn um (Abschnitt 2.2) | anlegen: –; umbenennen: `write` |
| `sync [--dry-run]` | prüft die Dateien aus `kiste.json` und meldet Kiste, welche Versionen das Spiel benutzt (Abschnitt 2.2) | `write` |
| `search [begriff…] [--any] [--sort s] [--kind k] [--project s] [--type t] [--status s] [--tag t] [--in-game z] [--limit n]` | Volltext und Filter; `--any`: ein Wort genügt, `--sort approved`: Freigegebenes zuerst, `--kind any`: auch Sets (ohne `--kind` stehen Sets nicht in der Liste; Abschnitt 8) | `read` |
| `show <projekt/asset>` | Asset, Versionen (bei einem Set: die Kandidaten, `Derived from:`, `Raw:` bei einem Rohmaterial-Set, `Target:`, `Favorite:`, `Pick:` und `Decision:`), alle offenen Kommentare, jeder mit seiner Stelle (blättert selbst durch die Seiten; die Thread-IDs stehen nur mit `--json` da) | `read` |
| `status <projekt/asset> <status> [--version n] [--reason t]` | Status einer Version (`draft`, `review`, `approved`, `rejected`; ein Agent darf nur die ersten beiden, Abschnitt 5) | `read`, `write` |
| `comment <projekt/asset> <text> [--version n] [--at x,y \| --at-time von-bis \| --at-line von[-bis]]` | neuer Kommentar (ohne `--version`: die aktuelle Version), auf Wunsch an einer Stelle (Abschnitt 10) | `read`, `comment` |
| `comment --reply <id> <text>` | auf einen Thread antworten | `read`, `comment` |
| `comment --resolve <id> [--fixed-in n]` | Thread erledigen, optional mit der behebenden Version (mindestens die kommentierte, sonst 422 `fixed_in_before_comment`) | `comment` |
| `feedback [--project s] [--since zeit]` | offenes Feedback, mit Stellen und Entscheidungen über Sets (Abschnitte 9 bis 11) | `read` |
| `set create <projekt> <name> [--description text\|@datei] [--tag t]… [--target projekt/asset] [--derived-from projekt/set#n[,#m…]] [--raw\|--no-raw] [--provenance json\|@datei]` | leeres Kandidaten-Set, immer mit Beschreibung: wofür es ist (Abschnitt 8); gibt `projekt/set` aus; `--target` nennt das Asset, für das der Lauf ist, `--derived-from`, woraus er folgt (Abschnitt 11), `--raw` macht es zum Rohmaterial-Set: Der Agent baut das Asset aus einem Kandidaten selbst (`--no-raw`: keins, auch wenn die Vorgänger es sind; Abschnitt 11.5) | `write` |
| `set add <projekt/set> <dateien…> [--provenance-from datei.jsonl]` | je Datei ein Kandidat, in Stapeln zu 100; Herkunft und Renditions je Datei aus der JSONL-Datei (Abschnitt 7) | `read`, `write` |
| `set favorite <projekt/set> <nr>` | den eigenen Favoriten setzen, nur mit einem Agenten-Token: Er wird sofort die aktuelle Version des Ziels; die Ausgabe nennt `projekt/asset` und Version zum Weiterarbeiten (Abschnitt 11.2). In einem Rohmaterial-Set nur für einen gebauten Kandidaten (sonst 422 `not_built`) | `read`, `write` |
| `set built <projekt/set> <nr> [--asset projekt/asset] [--version v]` | in einem Rohmaterial-Set melden, dass Version `v` des Ziels (ohne `--version`: die aktuelle) aus Kandidat `<nr>` gebaut ist, nur mit einem Agenten-Token; `--asset` nennt das Ziel, wenn das Set noch keins hat. Die Ausgabe nennt Ziel und Version und sagt, wenn ein Mensch inzwischen einen anderen Kandidaten genommen hat (Abschnitt 11.5) | `read`, `write` |
| `set promote <projekt/set> <nr…> --new name` | Kandidaten als eigenes, neues Asset behalten (Nummern aus `kiste show`); keine Entscheidung über das Set. In ein bestehendes Asset kommt ein Kandidat nur als Favorit oder Wahl (Abschnitt 11), `--asset` gibt es nicht mehr (Exit 2). Die Wahl des Sets liegt schon im Ziel und ergibt 409 `conflict`, ein verdrängter Favorit lässt sich behalten. Ein archiviertes Set ergibt 409 `set_archived`, erst in der Web-UI wiederherstellen | `read`, `write` |

**Rolle als Obergrenze:** Die Scopes gelten nur, soweit die Rolle im Projekt reicht (`read` ab Betrachter, `comment` ab Kommentator, `write` ab Bearbeiter; ein Agenten-Token wirkt als Bearbeiter). Mit dem persönlichen Token eines Betrachters endet `push` deshalb mit `insufficient_role` (HTTP 403, Exit 1), auch wenn das Token `write` trägt.

Thread-IDs für `comment --reply` und `--resolve` stehen in der Ausgabe von `kiste feedback` und in `kiste show --json`, nicht in der Textausgabe von `kiste show`. Der Kommentartext ist Markdown, ein Argument in Anführungszeichen; `@handle` erwähnt einen Benutzer (Regeln in Abschnitt 9). Beginnt der Text mit `-`, steht er hinter `--` (`kiste comment space-boys/anker -- "- Rost zu orange"`), sonst hält die CLI ihn für eine Option. `project create`, `push`, `set create`, `set add`, `set favorite`, `set built` und `set promote` nehmen außerdem `--idempotency-key <schlüssel>` (Abschnitt 12). Weitere Optionen von `push`:

- `--description <text|@datei>` und `--tag <name>` (mehrfach): Beschreibung und Tags des neuen Assets, nur mit `--new` (Abschnitt 8).
- `--note <text>`: Notiz zur Version (was sich geändert hat, welchen Kommentar sie behebt).
- `--provenance <json|@datei>`: die Herkunft (Abschnitt 6). `@datei` liest das JSON aus einer Datei.
- `--meta <json|@datei>`: freie Metadaten der Version, ein JSON-Objekt (nicht die Herkunft, siehe Abschnitt 6).
- `--rendition <art>=<datei>`: abgeleitete Datei mitliefern, mehrfach, je Art einmal (Abschnitt 7).

Dateien über 50 MB laufen in fortsetzbaren Abschnitten (tus), mit Wiederholungen nach Verbindungsabbrüchen. Bricht ein Lauf ab (Strg+C, längerer Ausfall), setzt derselbe Befehl mit derselben unveränderten Datei dort fort; den Stand merkt sich die CLI in `$XDG_STATE_HOME/kiste/uploads.json` (sonst `~/.local/state/kiste/`).

**Große Zahlen:** Ganze Zahlen über 2^53 lehnt die CLI in `--meta`, `--provenance` und `--provenance-from` ab, weil JSON sie rundet. Ein ComfyUI-Seed hat bis zu 64 Bit und gehört deshalb als Zeichenkette hinein: `"seed": "18446744073709551615"`.

Leere Dateien lehnt die CLI ab (Kiste speichert keine). Ein Kandidaten-Set ist kein Ziel für `push` (dafür gibt es `kiste set add`), und `kiste set …` arbeitet nur an Sets.

### 2.2 Im Spiel: `kiste.json`, `pull` und `sync`

Welche Version ein Spiel (allgemein: ein Verbraucher) gerade benutzt, weiß nur sein Repo. Kiste liest es aus `kiste.json` dort ([ADR 0023](decisions/0023-im-spiel.md), F-15):

**In jedem Repo, das Assets aus Kiste benutzt, ist das Pflicht** ([ADR 0026](decisions/0026-verbraucher-je-projekt.md)): Solange ein Repo nie `kiste sync` ausgeführt hat, kann die Besetzung des Projekts ([ADR 0025](decisions/0025-besetzung-und-durchgang.md)) nicht zeigen, was es benutzt (ohne jeden Abgleich nur „Bestand“). Jedes Repo meldet unter seinem eigenen Namen, dem Verbraucher (`consumer` in `kiste.json`), für jedes Kiste-Projekt, aus dem es Dateien hat; das Token braucht dafür Schreibrecht in diesen Projekten. Ein Sync ersetzt nur die Liste dieses Verbrauchers, die Listen anderer Repos im selben Projekt bleiben. So darf ein Spiel auch einen einzelnen Ton aus dem Projekt eines anderen Spiels holen und melden.

Vorher die CLI vom Server neu laden (`curl -fsSo kiste.mjs https://kiste.example.org/cli/kiste.mjs`, Abschnitt 1.2), wenn der Server seit dem letzten Laden aktualisiert wurde (`kiste --version` warnt bei Abweichung). Eine CLI von vor ADR 0026 kennt keinen Verbraucher: Ihr `kiste init` nennt keinen Namen, und ihr Sync meldet als `default`.

1. Einmal im Repo, in seiner Wurzel: `kiste init --name <repo>`, mit dem Namen des Repositorys (klein, `[a-z0-9-]`, 1 bis 64 Zeichen). Ein Repository hat in jedem Checkout und jedem Worktree denselben Namen; zwei Namen für dasselbe Repo ergeben zwei Listen, und eine davon bleibt liegen. Ohne `--name` nimmt `init` den letzten Teil der Adresse von `origin` (ohne `.git`), sonst das Verzeichnis des Haupt-Worktrees, sonst das aktuelle Verzeichnis, und nennt den gewählten Namen. Die Datei wird mit eingecheckt; steht auf dem Hauptzweig schon eine `kiste.json`, gilt deren Name. Liegt hier oder darüber schon eine, legt `init` keine zweite an.
   Eine `kiste.json` ohne Namen (vor ADR 0026 angelegt) meldet als `default`, die Liste, die sich alle Dateien ohne Namen teilen: Zwei Repos, die für dasselbe Projekt als `default` melden, überschreiben einander. `sync` und `pull` sagen das auf stderr; nur das Repo, das schon vor ADR 0026 gemeldet hat, bleibt so.
   Umbenennen: `kiste init --name <neu>` in einem Repo mit `kiste.json` meldet je Projekt erst die geprüfte Liste (wie `kiste sync`) unter dem neuen Namen und danach den alten ab; dazwischen ist kein Asset „Nicht mehr im Spiel“. Scheitert das für ein Projekt, behält es dort die Liste des alten Namens (Meldung, Exit 1).
2. Assets nur mit `kiste pull <projekt/asset> -o <pfad>` ins Repo holen. Liegt `kiste.json` im Zielverzeichnis oder darüber (bis zur Wurzel des Git-Repos), trägt `pull` Pfad, Referenz, Version und SHA-256 ein; ein Eintrag für denselben Pfad wird ersetzt. Kandidaten-Sets trägt es nie ein.
   **Dateien aus Kiste, die schon vor `kiste init` im Repo lagen**, stehen nicht in `kiste.json`: Bis sie dort stehen, gelten sie als nie im Spiel, und nach dem ersten Sync zeigt die Besetzung sie so an (sie lassen sich dann löschen). Deshalb vor dem ersten `kiste sync` jede solche Datei mit der Version, die das Spiel benutzt, erneut holen: `kiste pull <projekt/asset> --version <n> -o <pfad> --force` überschreibt sie mit dieser Version und trägt sie ein (Issue #378 soll das abkürzen).
3. Nach jedem Ein- oder Ausbau `kiste sync`. Es prüft jede Datei: fehlt sie, fällt sie aus `kiste.json` und gilt als nicht mehr im Spiel; weicht ihr SHA-256 ab, bleibt sie im Spiel und gilt als lokal geändert. Dann schickt es je Kiste-Projekt die vollständige Liste mit dem Namen des Verbrauchers (`PUT /api/v1/projects/{projekt}/usage` mit `consumer`, ab Bearbeiter), auch eine leere an ein Projekt, dessen letztes Asset verschwunden ist. Kiste ersetzt damit die Liste dieses Verbrauchers in diesem Projekt; dieselbe Liste zweimal ändert nichts. Erreicht das Token ein Projekt nicht, überspringt `sync` es mit einer Meldung, meldet die übrigen und endet mit einem Fehlercode.

Danach hat jedes Asset `usage` (`in_game`, solange es in der Liste irgendeines Verbrauchers steht, mit den Versionen; `left_game`; `never`), `kiste search --in-game <zustand>` und `search_assets` (`inGame`) filtern danach, `get_asset` nennt die Pfade im Spiel je mit ihrem Verbraucher und den letzten Sync, und die Web-UI zeigt „Im Spiel“ bzw. „Spiel nutzt v2“, sobald irgendein Verbraucher eine andere als die aktuelle Version benutzt, und den Verbraucher vor dem Pfad, wenn er nicht `default` heißt oder das Asset mehrere Verbraucher hat. Eine am CLI vorbei kopierte Datei sieht Kiste nicht.

Die Liste eines gelöschten oder umbenannten Repos bleibt, bis sie jemand abmeldet: In den Einstellungen des Projekts stehen seine Verbraucher (Name, Dateien im Spiel, seit wann), und ein Projekt-Admin meldet dort einen ab (`DELETE /api/v1/projects/{projekt}/consumers/{verbraucher}`, mit Session oder dem Admin-Token, nicht mit einem API-Token). Seine Assets gelten danach als nicht mehr im Spiel, wenn kein anderer Verbraucher sie benutzt. Diese Regel der Route ist kein Schutz: Ein Sync unter dem Namen mit leerer Liste (ab Bearbeiter) tut dasselbe. Wer meldet, ist an kein Token gebunden ([ADR 0026](decisions/0026-verbraucher-je-projekt.md)); jede Meldung steht mit Akteur und Verbraucher im Audit-Log, und der nächste Sync des echten Repos stellt seine Liste wieder her.

### 2.3 Außerhalb des Spiels gebraucht

Material, das nie ins Spiel kommt, aber gebraucht wird (Screenshots für die Website, Store-Seiten wie itch, Trailer, Clips für Social Media, Banner), markieren Agenten gleich nach dem Hochladen mit einem kurzen Zweck ([ADR 0028](decisions/0028-gebraucht-fuer.md)): `kiste needed <projekt/asset> <zweck>` bzw. MCP `set_needed` (`PUT /api/v1/assets/{id}/needed`, ab Bearbeiter, auch per Token). Der Zweck ist frei und kurz, z. B. `website`, `itch`, `social`; Zwecke, die das Projekt schon hat, wiederverwenden (`get_asset` zeigt `needed`). Ohne Markierung steht das Material unter „Nie im Spiel“, und ein Mensch räumt es womöglich auf. Ein markiertes Asset steht auf der Projektseite unter „Gebraucht“ und lässt sich weder in den Papierkorb legen noch vorschlagen (409 `needed`). `kiste needed <projekt/asset> --clear` bzw. `withdraw: true` nimmt die Markierung weg, wenn es nicht mehr gebraucht wird.

### 2.4 Löschen vorschlagen

Agenten löschen nie ([ADR 0024](decisions/0024-papierkorb-und-loeschvorschlaege.md), F-94). Ist ein Asset oder Set überholt (doppelt, verworfenes Experiment), schlagen sie es mit Grund vor: `kiste suggest-delete <projekt/asset> --reason "…"` bzw. MCP `suggest_deletion` (`PUT /api/v1/assets/{id}/deletion-suggestion`, ab Bearbeiter). `--withdraw` bzw. `withdraw: true` nimmt den Vorschlag zurück. Ein Mensch sieht ihn in der Bibliothek (Filter „Löschvorschläge“) und legt das Asset in den Papierkorb oder verwirft den Vorschlag. Ein Asset im Spiel lässt sich nicht vorschlagen (409 `in_game`), ein gebrauchtes auch nicht (409 `needed`).

## 3. Dateien: vorsignierte URLs und `curl`

Wer kein `kiste` hat, bekommt von MCP (und der API) eine vorsignierte URL. Sie braucht kein Token und ist bis zum Ablauf ein Geheimnis wie ein Token: nicht ins Log, nicht ins Repo. Hintergrund: [ADR 0009](decisions/0009-vorsignierte-urls.md).

**Upload.** `upload_version`, `upload_rendition` und `add_candidates` liefern je Datei eine URL, die eine Stunde gilt und **einmal** eingelöst wird:

```bash
curl -sS --fail-with-body -T anker.png "<url>"
```

Die Antwort ist die neue Version (bei einem Kandidaten: der Kandidat; bei einer Rendition aus `upload_rendition` nur `{sha256, size, mime}`, Abschnitt 7) als JSON; Metadaten und Thumbnails entstehen danach im Hintergrund. `--fail-with-body` (curl ab 7.76) statt `-f`: Bei einem Fehler zeigt curl dann den Body mit dem Fehlercode, den `-f` allein verschluckt (dann steht nur `curl: (22) … 403` da). Bei einem älteren curl ohne `-f` aufrufen und die Antwort prüfen: Sie ist bei einem Fehler ein JSON-Objekt mit `error`.

- **Ein gescheiterter Versuch verbraucht die URL nicht** (Netzfehler, 409, 413, 422): einfach noch einmal `curl`.
- **Antwort verloren, Datei angekommen?** Ein zweites `curl` auf eine schon benutzte URL antwortet 403 `url_used`:

  ```text
  {"error":{"code":"url_used","message":"…","details":{"kind":"version","versionId":"…","assetId":"…","ref":"space-boys/anker","number":3}}}
  ```

  `details` (`kind` ist `version` oder `candidate`, `number` die Versionsnummer bzw. Kandidatennummer) nennt, was der erste Upload angelegt hat: Es ist nichts mehr zu tun. `details` fehlt, wenn das Token das Projekt nicht mehr beschreiben darf, und immer bei einer Rendition (der Agent kennt den SHA-256 seiner Datei).
- **Prüfsumme (optional):** `-H "X-Content-SHA256: <hex>"`; bei Abweichung 422 `sha256_mismatch`, die Datei kommt nicht in den Speicher.
- **Grenzen:** höchstens `KISTE_MAX_UPLOAD_BYTES` (Standard 4 GiB, sonst 413); der Upload muss innerhalb des Request-Timeouts des Servers (Standard 5 Minuten) fertig werden. Sehr große Dateien und langsame Leitungen gehören zur CLI (fortsetzbar).
- **Weitere Fehler:** `url_expired` (eine Stunde um; neue URL beim Werkzeug holen), `invalid_signature` (die URL wurde verändert), `issuer_not_authorized` (das Token ist inzwischen widerrufen oder abgelaufen, der Benutzer deaktiviert, oder Scope, Projekt, die **jetzige Rolle** des Ausstellers (Bearbeiter im Projekt des Ziels, bei einer Rendition in irgendeinem erreichbaren Projekt) oder das Ziel der URL sind weg: es zählen die Rechte beim Einlösen, nicht beim Ausstellen; neue URL mit einem gültigen Token holen), `upload_in_progress` (409: dieselbe URL wird gerade schon benutzt).

**Download.** `get_download_url` liefert eine URL, die 15 Minuten gilt und beliebig oft (auch mit `Range`):

```bash
curl -fsSo anker.png "<url>"
```

Auch hier zählen die Rechte des Ausstellers beim Abruf (Token gültig, Scope `read`, mindestens Betrachter im Projekt), sonst 403 `issuer_not_authorized`. Abrufe über eine Download-URL stehen (verdichtet) im Audit-Log, und zwar für den Aussteller, auch wenn ein anderer die URL benutzt (README, Abschnitt „Datenschutz und Betrieb“). Die CLI braucht das nicht: `kiste pull` lädt die Hauptdatei und prüft den SHA-256.

## 4. MCP

Der Endpunkt ist zustandslos (je Request ein neuer Server, keine Sitzung, nur `POST`) und nimmt nur ein gültiges Bearer-Token: Cookies zählen nie (401); das Admin-Token bekommt 403 `api_token_required`. Kiste bietet kein OAuth; MCP-Clients, die nach einem 401 nach OAuth-Metadaten suchen, bekommen unter `/.well-known/*` ein 404 mit JSON und bleiben beim Header. Hintergrund: [ADR 0008](decisions/0008-api-tokens-scopes-projektbeschraenkung.md), Abschnitt MCP.

Jedes Werkzeug ist eine Folge von API-Aufrufen mit dem Token des Agenten: Es darf genau, was das Token über REST darf, und braucht die Scopes aller seiner Aufrufe zusammen, dazu die passende Rolle im Projekt (Abschnitt 1.1). Jede Werkzeugbeschreibung endet mit einem Satz wie „Needs scopes read and write and at least the role editor in the project.“; bei `create_project`, das noch kein Projekt hat, „Needs scope write and an agent token without a project list.“

### 4.1 Werkzeuge

`asset` heißt `projekt/asset` (Beispiel `space-boys/anker`) oder die ID, `set` entsprechend `projekt/set`.

| Werkzeug | Eingaben (Auswahl) | Scopes (Mindestrolle) |
|---|---|---|
| `search_assets` | `q`, `match` (`all` oder `any`), `kind` (`asset`, `candidate_set` oder `any`), `project`, `type`, `status`, `tag`, `creator`, `openComments`, `from`, `to`, `sort`, `archive`, `cursor`, `limit` | `read` (Betrachter) |
| `get_asset` | `asset` | `read` (Betrachter) |
| `list_versions` | `asset`; nur für ein Set: `limit`, `cursor` | `read` (Betrachter) |
| `create_project` | `name`, `slug`, `description`, `color`, `idempotencyKey` | `write`, nur ein Agenten-Token für alle Projekte |
| `create_asset` | `project`, `name`, `slug`, `description`, `tags`, `type`, `idempotencyKey` | `write` (Bearbeiter) |
| `update_asset` | `asset` (auch ein Kandidaten-Set), `name`, `description`, `addTags`, `removeTags` | `read`, `write` (Bearbeiter) |
| `upload_version` | `asset`, `path`, `mime`, `note`, `metadata`, `provenance`, `renditions`, `idempotencyKey` | `read`, `write` (Bearbeiter) |
| `get_download_url` | `asset`, `version`, `path`, `rendition` | `read` (Betrachter) |
| `create_candidate_set` | `project`, `name`, `slug`, `description`, `tags`, `provenance`, `target`, `derivedFrom`, `raw`, `idempotencyKey` | `write` (Bearbeiter) |
| `set_favorite` | `set`, `number`, `idempotencyKey` (nur Agenten-Tokens) | `read`, `write` (Bearbeiter) |
| `set_built` | `set`, `number`, `asset`, `version`, `idempotencyKey` (nur Agenten-Tokens, nur Rohmaterial-Sets) | `read`, `write` (Bearbeiter) |
| `upload_rendition` | `files` (1 bis 100 Einträge mit `path`, `mime`), `idempotencyKey` | `write` (Bearbeiter in irgendeinem Projekt) |
| `add_candidates` | `set`, `candidates` (1 bis 100 Einträge mit `path`, `mime`, `note`, `metadata`, `provenance`, `renditions`), `idempotencyKey` | `read`, `write` (Bearbeiter) |
| `list_open_feedback` | `project`, `since`, `limit`, `cursor` | `read` (Betrachter) |
| `list_comments` | `asset`, `version`, `state` (`open` oder `resolved`), `limit`, `cursor` | `read` (Betrachter) |
| `add_comment` | `asset`, `body`, `version`, `parentId`, `anchor` | `read`, `comment` (Kommentator) |
| `resolve_comment` | `commentId`, `version` | `comment` (Kommentator) |
| `set_status` | `asset`, `version`, `status`, `reason` | `read`, `write` (Bearbeiter) |

- Die Ausgaben sind kompaktes JSON mit Referenzen und absoluten Links in die Web-UI (Benutzer als Handle). Freie Werte über 2000 Zeichen, etwa ein ganzer ComfyUI-Workflow in der Herkunft, ersetzt ein Hinweis; die Web-UI zeigt sie vollständig.
- Fehler sind Text mit Code und HTTP-Status der API (`Error insufficient_scope (HTTP 403): …`) und `isError`. Für die häufigen Codes (u. a. `unauthorized`, `insufficient_scope`, `insufficient_role`, `not_found`, `validation_failed`, `invalid`, `anchor_invalid`, `agent_status_forbidden`, `already_rejected`, `fixed_in_before_comment`, `agent_only`, `set_decided`, `target_moved`, `not_built`, `set_not_raw`, `target_mismatch`, `version_taken`, `idempotency_*`, `intent_expired`, `token_not_allowed`, `slug_taken`) folgt ein englischer Hinweis, was zu tun ist.
- **`list_comments`** liest die Kommentare eines Assets oder Sets, älteste zuerst, je Kommentar mit ganzem Text (Markdown, nie gekürzt), `author` (Handle, `null` beim Admin-Token), `mentions`, `anchor`/`anchorPx`, `state` (nur Wurzeln), `resolvedBy`/`resolvedAt`/`resolvedInVersion`, `editedAt`, `editedBy` (Handle, nur wenn jemand anderes als der Autor zuletzt geändert hat) und Link auf die Version. `version` filtert nach Versions- bzw. Kandidatennummer, `state` nach Threads (Wurzel samt Antworten). Antworten folgen ihrer Wurzel und können auf der nächsten Seite stehen; eine Seite hat höchstens `limit` Kommentare (Standard 50, höchstens 100) und endet früher, wenn sie zu lang würde (etwa 40.000 Zeichen); mit `cursor` = `nextCursor` weiterblättern, bis er fehlt. Ein eigener Wurzelkommentar steht sofort darin (anders als in `list_open_feedback`).
- **Renditions** (Abschnitt 7): `upload_rendition` liefert je Datei eine URL; der Upload antwortet mit dem SHA-256, der dann als `renditions: [{kind, sha256}]` in `upload_version` oder einem Eintrag von `add_candidates` steht. Ein unbekannter SHA-256 wird abgelehnt, bevor die Hauptdatei hochgeht.
- **`search_assets`:** `match`, `sort` und `kind` wirken wie `--any`, `--sort` und `--kind` der CLI (Abschnitt 8). Treffer tragen die Tags und die Beschreibung, einzeilig auf 200 Zeichen gekürzt (`get_asset` liefert sie ganz). Die REST-Route `GET /search` hat dieselben Parameter und nennt je Treffer zusätzlich `matchedTerms`, `creator` und bei Sets `counts` (Abschnitt 8).
- **Stellen:** `add_comment` nimmt `anchor` (Abschnitt 10); `list_open_feedback` liefert je Thread `anchor` und `anchorPx`; `get_asset` nennt in `openAnchored`, wie viele der offenen Threads an einer Stelle hängen.
- **Favorit und Entscheidung** (Abschnitt 11): `create_candidate_set` nimmt `target` und `derivedFrom` und nennt das Ziel; `set_favorite` setzt den Favoriten und liefert `{set, favorite, pick, target: {ref, version, url}, url}`: Mit `target.ref` arbeitet der Agent weiter. `list_open_feedback` liefert je Set `decision` (`by` als Handle).
- **Rohmaterial-Sets** (Abschnitt 11.5): `create_candidate_set` mit `raw: true` legt eines an. Aus einem Kandidaten baut der Agent das Asset selbst, lädt es mit `upload_version` ins Ziel hoch (`provenance.sources: ["<projekt>/<set>#<n>"]`), meldet es mit `set_built` und setzt dann `set_favorite`. `set_built` liefert `{set, number, target: {ref, version, url}, isPick, url}`; `isPick: false` heißt bei einem Set mit Wahl, dass ein Mensch inzwischen einen anderen Kandidaten genommen hat. Eine nicht gebaute Wahl steht in `list_open_feedback` als `decision.pick: {number, ref, built: false}` (`ref` fehlt, solange das Set kein Ziel hat), in `list_versions` als `pick: {number, built: false}`; `create_candidate_set`, `list_versions` und die Gruppe des Sets in `list_open_feedback` tragen bei einem Rohmaterial-Set `raw: true`.
- **`list_versions` bei einem Kandidaten-Set** liefert eine Seite Kandidaten nach Nummer, kompakt (ein Set hat leicht Hunderte): `limit` 1 bis 100 (Standard 50), `cursor` = `nextCursor` der vorigen Seite, bis er fehlt. Das Ergebnis hat `asset`, `kind`, `currentVersion`, `url`, `counts` für das ganze Set (`total`, `kept`: Anzahl der Kandidaten und der als eigenes Asset behaltenen), `favorite` und `pick` (Nummern; eine nicht gebaute Wahl eines Rohmaterial-Sets als `{number, built: false}`), `target` (`{ref, version, url}`, `version` ist die der Wahl), `decision` (`{kind, by, at}`), `raw` (`true` bei einem Rohmaterial-Set), jeweils nur, wenn es sie gibt, und `items`: je Kandidat `number`, `seed`, `thumbnail` (`true`, wenn es eins gibt: `get_download_url` mit `version` = Nummer und `rendition` `thumb-256`), `promoted` (`{ref, version}`, wenn ein Mensch ihn als eigenes Asset behalten hat), `targetVersion` (seine Version im Ziel, seit er Favorit oder Wahl war oder in einem Rohmaterial-Set mit `set_built` gemeldet) und `url`. Einen Prompt, den alle Kandidaten der Seite teilen, nennt das Ergebnis einmal als `prompt`; sonst hat jeder Kandidat seinen eigenen, auf 300 Zeichen gekürzt. Herkunft, Metadaten und Dateien der Kandidaten stehen nicht darin (die Web-UI zeigt sie). Normale Assets listet `list_versions` wie bisher vollständig.
- `version` heißt bei einem Kandidaten-Set die Kandidatennummer. Ohne Angabe gilt die aktuelle Version; bei einem Set ist das der jüngste Kandidat, deshalb besser immer die Nummer nennen.
- `add_candidates` mit mehreren Einträgen: Lehnt die API einen Eintrag ab, kommen die URLs der Einträge davor als zweiter Inhalt der Fehlerantwort mit; sie gelten weiter.
- **`create_project`** legt ein Projekt an, nur mit einem Agenten-Token für alle Projekte (sonst `token_not_allowed`). Das Ergebnis hat `id`, `slug`, `name`, `description`, `color`, `role` (`editor`) und `url`; mit dem Slug als `project` gehen `create_asset` und `create_candidate_set` sofort. `color` ist optional, eine der zehn Farben der Palette (`amber`, `teal`, `violet`, `cobalt`, `rose`, `sky`, `orchid`, `moss`, `olive`, `brick`); ohne sie vergibt Kiste die erste Farbe dieser Reihenfolge, die kein Projekt trägt (archivierte zählen mit; sind alle vergeben, die am seltensten benutzte), und ein anderer Wert lehnt schon das Werkzeug ab. Ist der Slug (angegeben oder aus dem Namen) vergeben, entsteht nichts: `Error slug_taken (HTTP 409)`, und `Details` nennt das vorhandene Projekt (`{"project": {"id", "slug", "name"}}`). So findet ein Agent in einer neuen Sitzung sein Projekt wieder.
- **Nicht über MCP:** Kandidaten behalten (`set promote --new` der CLI; der Weg eines Agenten ist der Favorit, Abschnitt 11) und Projekte auflisten. Entscheiden über ein Set tut nur ein Mensch. **Nie über MCP und nie mit einem API-Token**, auch nicht dem eines Admins: Projekte verwalten (ändern, archivieren), Mitglieder, Einladungen, Konten, Agenten und Tokens, Gast-Links, das Audit-Log.
- `resolve_comment` mit einer `version`, die älter ist als die kommentierte, ergibt 422 `fixed_in_before_comment`.

### 4.2 Anleitung des Servers

Der Server schickt MCP-Clients eine kurze Anleitung mit (Referenzen, ein Projekt mit `create_project`, wenn keins passt, Beschreibung und Tags beim Anlegen (die Beschreibung eines Sets beginnt mit einem Satz zum Anlass: Issue, Wunsch, Fehler) und vor dem Erzeugen suchen, `kiste init` und `kiste sync` als Pflicht in jedem Repo, das Assets aus Kiste benutzt (es meldet unter seinem eigenen Namen für jedes Projekt, aus dem es Dateien hat; das Token braucht dort Schreibrecht), `list_open_feedback` als Einstieg, Stellen, `list_comments` zum Nachsehen, beim Set das Ziel angeben (ein Folge-Lauf für dasselbe Asset nennt dasselbe Ziel oder `derivedFrom`), einen Favoriten setzen, wann immer der Agent wählen kann (ein Set ohne Favorit ist eine Frage an den Menschen, die auf seinem Start unter „Fragen an dich“ steht, eines mit Favorit nie), und ohne Warten weiterarbeiten, eine Serie verschiedener Motive als einzelne Assets statt als Set, ein Rohmaterial-Set mit `raw`, wenn der Agent das Asset aus dem Kandidaten erst baut (hochladen mit `sources`, `set_built`, dann `set_favorite`; ein Thread „… Bau daraus eine neue Version.“ heißt: prüfen, ob er noch offen ist, denselben Weg gehen und ihn mit `resolve_comment` erledigen), Entscheidung lesen („Nehmen“ macht den Kandidaten zur aktuellen Version, „Passt“ lässt sie, wie sie ist; beide geben die Version der Wahl frei (in einem Rohmaterial-Set nur mit `version`); in einem Rohmaterial-Set kann die Wahl noch nicht gebaut sein) und den Thread „Gewählt: … statt …“ am Kandidaten, Dateien über `curl`, Renditions zuerst über `upload_rendition`, Statusregel (`review` heißt „fertig“ und wartet auf niemanden: ein Mensch sieht es beim Durchgang durchs Projekt als „neu“; `draft` nur für Zwischenstände, Fertiges auch als Motiv einer Serie auf `review`), `idempotencyKey`, Rollen). Zu den Rollen sagt sie: Ein Token wirkt mit der Rolle seines Menschen im Projekt, höchstens als Bearbeiter (Agenten-Tokens als Bearbeiter in ihren Projekten); ein 404 für ein Projekt oder Asset, das der Agent sehen sollte, heißt, dass die Projektliste des Tokens oder die Mitgliedschaft des Menschen es nicht abdeckt, und `insufficient_role` (403), dass die Rolle zu klein ist; beides ändert kein Wiederholen, ein Projekt-Admin hilft. Wer einen Agenten ausführlicher briefen will, gibt ihm diese Seite.

## 5. Statusregel für Agenten

Jede Version hat einen Status: `draft` (Entwurf, der Anfangsstand jeder neuen Version), `review` (in Prüfung), `approved`, `rejected`. Der Status gilt je Version; der des Assets ist der der aktuellen Version.

**Agenten setzen nur `draft` und `review`.** Freigeben und Verwerfen ist Menschen vorbehalten, und zwar Menschen mit mindestens der Rolle **Bearbeiter** im Projekt (Bearbeiter, Projekt-Admin, globaler Admin; auch mit ihrem persönlichen Token). Kommentatoren und Betrachter setzen gar keinen Status (403 `insufficient_role`). Ein Agent bekommt für `approved` und `rejected` 403 `agent_status_forbidden`, auch wenn die Version den Status schon hat. **Ein Urteil nimmt ein Agent nicht zurück:** An einer Version, die ein Mensch freigegeben oder verworfen hat, ergibt auch `draft` oder `review` 403 `agent_status_forbidden` ([ADR 0025](decisions/0025-besetzung-und-durchgang.md), Nachtrag). Der Weg ist eine neue Version; sie beginnt als `draft`. Die Regel steckt in der Domänenlogik und gilt auf jedem Weg: CLI, MCP, REST.

Verwirft jemand eine schon verworfene Version mit einer **anderen** Begründung, antwortet der Server 409 `already_rejected`; die erste Begründung bleibt, und `error.details` nennt sie mit Urheber und Zeit (`{reason, by, at}`). Dieselbe oder eine leere Begründung ergibt 200: Ein Wiederholen bleibt sicher.

```bash
kiste status space-boys/anker review --reason "bitte prüfen"      # MCP: set_status {"asset": "space-boys/anker", "status": "review", "reason": "bitte prüfen"}
```

Üblich: neue Version hochladen, auf `review` setzen, sobald der Agent sie für fertig hält, und weiterarbeiten. `review` heißt „ich halte sie für fertig“: Die Version wartet auf niemanden und treibt keinen Zähler hoch; in „Fragen an dich“ kommt sie nicht ([ADR 0021](decisions/0021-eingang-nur-fuer-fragen.md)). Ein Mensch sieht sie in der Besetzung des Projekts als „neu“, seit seinem letzten Durchgang ([ADR 0025](decisions/0025-besetzung-und-durchgang.md)), und beurteilt sie, wann er will; Freigeben ist ihr Haken und kann ausbleiben. Ein fertiges Ergebnis bleibt deshalb nie `draft` liegen, auch nicht jedes Motiv einer Serie: Ein Entwurf zeigt die Besetzung nicht als Zustand („Entwurf“ und „In Prüfung“ sind dort keine Marken); ein Mensch sieht, was „neu“ ist, nicht, was du als `draft` markiert hast. Was sie dazu sagen, kommt als offenes Feedback (Abschnitt 9). Verwirft ein Mensch eine Version (mit Begründung), steht die Verwerfung als offenes Feedback da, bis das Asset eine neuere aktuelle Version hat.

In „Fragen an dich“ auf dem Start eines Menschen (der frühere Eingang „Wartet auf dich“, API `GET /inbox`) kommen nur Fragen, also was ohne ihn nicht weitergeht: ein Set ohne Favorit (Abschnitt 11), eine @Erwähnung in einem offenen Thread und eine gemeldete Korrektur (ein Thread des Menschen, den ein Agent mit der aktuellen Version erledigt hat, `--fixed-in`, solange sie `draft` oder `review` ist). Braucht der Agent eine Antwort, fragt er also mit einer @Erwähnung oder legt ein Set ohne Favorit an; ein Status ruft niemanden.

### 5.1 Selbst iterieren

Prüft ein Agent seine Arbeit selbst und bessert nach, bevor ein Mensch sie sieht, gilt:

1. **Zwischenstände bleiben `draft`.** Jede Fix-Runde ist eine neue Version im Status `draft`; `review` setzt der Agent erst an der Version, die er für fertig hält.
2. **Mängel als verortete Kommentare an der eigenen Version** (Abschnitt 10), nicht nur in der Notiz. Behebt eine spätere Version den Mangel, erledigt der Agent den Thread mit dieser Version: `kiste comment --resolve <id> --fixed-in <n>` (MCP: `resolve_comment` mit `version`).
3. **Was geprüft wurde, als Checks mitgeben** (unten), damit Menschen es je Version sehen und mit der Vorversion vergleichen können.

Zwischenstände (`draft`, `review`), die eine neuere aktuelle Version abgelöst hat, zeigt die Web-UI in der Versionsliste und im Kopf als „überholt durch v<n>“; das ist reine Anzeige, Status und Daten bleiben. Freigegebene und verworfene alte Versionen bleiben, wie sie sind. Beurteilt wird immer die aktuelle Version (Besetzung und Durchgang, ADR 0025; Abschnitt 5).

**Checks (`metadata.checks`).** Eine Liste in den freien Metadaten, höchstens 100 Einträge, je Eintrag:

| Feld | Pflicht | Inhalt |
|---|---|---|
| `name` | ja | Name des Checks, 1–200 Zeichen, je Version eindeutig (darüber vergleicht die Web-UI mit der Vorversion) |
| `pass` | ja | `true` (bestanden) oder `false` |
| `value` | nein | gemessener Wert: Zahl oder Text bis 200 Zeichen, z. B. `1840` oder `"0.8 m"` |
| `detail` | nein | Erläuterung, bis 2000 Zeichen |
| `rendition` | nein | Art einer Rendition derselben Version als Beleg, z. B. `"preview-glb"` oder `"thumb-1024"` |

Andere Felder, doppelte Namen oder falsche Typen lehnt der Server beim Anlegen (Version, Kandidat, Upload-Absicht) und beim Ändern (`PATCH …/versions/{n}`) mit 422 `invalid` ab; die Meldung nennt den Eintrag, z. B. `Ungültiges metadata.checks: [1] name „triangles“ kommt mehrfach vor`. Kiste führt keine Checks aus, es zeigt sie nur: In der Web-UI hat jede Version mit Checks ein Panel „Selbstprüfung“ („9 von 11 bestanden“, Liste mit Wert, Erläuterung und Beleg; gegenüber der Vorversion markiert als neu bestanden, neu gescheitert, neu oder entfallen) und in der Versionsliste eine Marke `9/11`. `kiste show` hat dann eine Spalte `CHECKS` (`9/11`); `list_versions` und `get_asset` (aktuelle Version) geben `checks` kompakt aus: `{"passed": 9, "total": 11, "failed": [{"name": …, "value": …, "detail": …}]}`.

```bash
kiste push geschuetz-v2.glb --asset 3d-prototyp/geschuetz-low-poly --note "Fix-Runde 1: Maßstab" \
  --meta '{"checks": [{"name": "triangles", "pass": true, "value": 1840, "detail": "Budget 2000"}, {"name": "scale", "pass": true, "value": "1.0 m"}, {"name": "uv-overlap", "pass": false, "detail": "Inseln am Rohr überlappen", "rendition": "thumb-1024"}]}'
```

Mit MCP: `metadata` in `upload_version` bzw. je Eintrag von `add_candidates`, z. B. `{"checks": [{"name": "triangles", "pass": true, "value": 1840}]}`. Aus einer Pipeline mit Gates lässt sich die Liste direkt erzeugen, je Gate ein Eintrag.

## 6. Herkunft (Provenance)

Die Herkunft ist ein freies JSON-Objekt je Version (`--provenance`, MCP `provenance`). Sie beantwortet „woher stammt das?“. Davon getrennt sind die freien Metadaten (`--meta`, `metadata`: Eigenschaften der Datei) und `metadata.auto` (vom Server aus der Datei gelesen: Bildgröße, ComfyUI-Prompt und -Seed aus den PNG-Metadaten, Polycount und Bounding Box bei glTF).

Die Web-UI zeigt die Herkunft im Metadaten-Panel der Version als JSON. Diese Felder haben eine feste Bedeutung:

| Feld | Inhalt | Wird ausgewertet von |
|---|---|---|
| `tool` | Werkzeug, klein: `comfyui`, `blender`, `a1111` | nichts, steht nur in der Herkunft |
| `prompt` | Prompt-Text | Web-UI (Prompt-Anzeige), Volltextsuche, `kiste feedback` bei Kandidaten |
| `seed` | Zahl oder Text; **ab 2^53 als Text** (`"18446744073709551615"`) | Web-UI (Seed-Anzeige), `kiste feedback` bei Kandidaten |
| `workflow` | Name, Pfad oder Hash des Workflows (`"anker-v3.json"`) | nichts, steht nur in der Herkunft |
| `sources` | Quellen als Liste von Zeichenketten `"projekt/asset@3"` (Asset und Versionsnummer); bei einer Version, die der Agent aus einem Kandidaten gebaut hat, `"projekt/set#3"` (Set und Kandidatennummer, Abschnitt 11.5) | nichts, nur Information (einmal für alte Rohmaterial-Sets ausgewertet, unten) |
| `derivedFrom` | die Kandidaten, aus denen ein Lauf folgt: `[{"ref": "space-boys/planet-lauf-1", "number": 4}]`; gesetzt über `--derived-from` bzw. MCP `derivedFrom` (Abschnitt 11) | Server (prüft die Verweise, erbt das Ziel), `kiste feedback` (beendet die Entscheidung `none`), `kiste show`, Web-UI (die Kette im Kontaktabzug) |

Weitere freie Felder (`model`, `negativePrompt`, `steps`, `blender` …) sind erlaubt und landen in der Herkunft.

- **`workflow` kurz halten:** Name oder Hash statt des ganzen Graphen. Ein ComfyUI-PNG trägt seinen Workflow ohnehin selbst; der Server hebt ihn aus der Datei auf (`metadata.auto.raw`, nur beim Abruf einer einzelnen Version über die API). MCP kürzt Werte über 2000 Zeichen.
- **`sources` ist nur Information.** Kiste löst die Einträge nicht auf, verlinkt sie nicht und prüft sie nicht (die Verbindung einer gebauten Version mit ihrem Kandidaten stellt `set built` her, Abschnitt 11.5); `projekt/asset@3` versteht auch `GET /assets/by-ref` nicht (der Abruf eines Assets nimmt nur `projekt/asset`). Wer eine bestimmte Quellversion braucht, nennt sie bei `kiste pull --version 3` bzw. `get_download_url` als `version`.
- **Eine gebaute Version nennt ihren Kandidaten.** Hat der Agent eine Version aus einem Kandidaten gebaut (Rohmaterial-Set, Abschnitt 11.5), steht der Kandidat in `sources` als `"projekt/set#n"`, mit dem heutigen Slug von Projekt und Set, z. B. `"space-boys/laser-aufnahmen#1"`; gemeldet wird die Version mit `set built`. Kiste hat `sources` genau einmal gelesen, beim Update auf [ADR 0021](decisions/0021-eingang-nur-fuer-fragen.md) (Migration 0030, ohne Audit-Zeilen), um alte Rohmaterial-Sets nachzutragen: Sets ohne Entscheidung und ohne Favorit, deren Kandidaten ein Agent schon in ein Asset gebaut hatte. Nannten Versionen genau eines nicht archivierten Assets A im Projekt des Sets genau einen Kandidaten n (als `projekt/set#n` oder `projekt/set@n`, jede Version nur diesen einen), und hatte das Set kein Ziel oder das Ziel A, wurde es ein Rohmaterial-Set mit dem Ziel A, die jüngste dieser Versionen die Version von n im Ziel, und n wurde Favorit und Wahl. Die aktuelle Version von A, Status, Entscheidung und Threads blieben, wie sie waren. Seitdem wertet nichts `sources` aus; die Verbindung zum Kandidaten stellt nur `set built` her.
- **`derivedFrom` ist mehr als Information.** Anders als `sources` (frei, nicht geprüft) nennt es Kandidaten eines Sets und verkettet Läufe. Der Server prüft die Verweise beim Anlegen des Sets (gleiches Projekt, Kandidat vorhanden) und legt je Verweis zusätzlich die ID des Sets ab (`{ref, number, set}`): Die Referenz ändert sich beim Umbenennen oder Verschieben, die ID nicht.
- **Prompt und Seed aus der Datei:** Bei ComfyUI- und A1111-PNGs liest der Server beides selbst. Die Herkunft ergänzt, was nicht in der Datei steht; stehen beide Quellen da, gilt beim Seed die Herkunft, beim Prompt die Datei.

**Kandidaten-Sets.** Die Herkunft des Sets (`set create --provenance`, `create_candidate_set`) gilt für jeden Kandidaten; dessen eigene Werte gewinnen. Typisch: `tool` und `workflow` am Set, `seed` und `prompt` je Kandidat. Wird ein Kandidat Favorit, Wahl oder behalten, bleibt seine Herkunft in der neuen Version erhalten, dazu kommt `candidate: { set, number }`.

**Sprite-Sheets.** Ein Sprite-Sheet ist eine Animation als Raster in einem Bild (etwa die Frames eines Videos aus ComfyUI). Kiste errät das Raster nicht; der Agent gibt es in den freien Metadaten mit: `metadata.spritesheet = {"columns": 8, "rows": 8, "frames": 60, "fps": 24}`. `columns` und `rows` sind je 1–64, `frames` höchstens `columns`·`rows` (ohne Angabe alle Zellen), `fps` 1–120 (ohne Angabe 24); die Frames laufen zeilenweise von links oben, andere Felder sind nicht erlaubt. Ein ungültiges Raster lehnt der Server beim Anlegen mit 422 `invalid` ab (die Meldung nennt das Feld). Die Web-UI spielt solche Bilder als Flipbook ab: im Viewer mit Bildrate, Einzelbild und „Ganzes Sheet“, im Kontaktabzug und in der Bibliothek direkt in der Kachel (beim Darüberfahren und mit „Alle abspielen“ im selben Takt). Fehlt das Raster, kann ein Bearbeiter es im Viewer nachtragen, im Set auch für alle Kandidaten.

```bash
kiste push boom.png --asset space-boys/boom --meta '{"spritesheet": {"columns": 8, "rows": 8, "frames": 60, "fps": 24}}'
```

Mit `kiste set add`: das Feld `metadata` in der Zeile von `--provenance-from`; wie `renditions` gehört es nicht zur Herkunft.

```jsonl
{"file": "out/boom-1.png", "seed": 7, "metadata": {"spritesheet": {"columns": 8, "rows": 8, "frames": 60, "fps": 24}}}
```

Mit MCP: `metadata` in `upload_version` oder je Eintrag von `add_candidates`, z. B. `{"path": "boom-1.png", "mime": "image/png", "metadata": {"spritesheet": {"columns": 8, "rows": 8, "fps": 24}}}`. Nachträglich (REST): `PATCH /api/v1/assets/{id}/versions/{n}` mit `{"spritesheet": {…}}` setzt nur das Raster (`null` entfernt es), die übrigen Metadaten bleiben; bei einem Set ist `n` die Kandidaten-Nummer.

**OBJ und STL: Ausrichtung und Einheit.** Der 3D-Viewer zeigt OBJ (mit der ersten `.mtl`, die es nennt, und deren Texturen, alles aus derselben Version) und STL (binär und ASCII) direkt, ohne `preview-glb`. Beide Formate kennen weder Einheit noch feste Oben-Achse; ohne Angabe läge eine Miniatur aus einem CAD-Programm auf der Seite und wäre 41 m hoch. Der Agent gibt beides in den freien Metadaten mit: `metadata.model = {"up": "z", "unit": "mm"}`. `up` ist die Achse, die in der Datei nach oben zeigt (`"y"` oder `"z"`, ohne Angabe `"y"`), `unit` die Einheit der Koordinaten (`"mm"`, `"cm"`, `"m"` oder `"in"`, ohne Angabe `"m"`); andere Felder sind nicht erlaubt, eine ungültige Angabe ist 422 `invalid`. Ohne Angabe gilt die glTF-Konvention (Y oben, Meter), und der Viewer weist darauf hin; ein Bearbeiter kann „Ausrichtung und Einheit“ im Viewer nachtragen (die Vorschau dreht und skaliert sofort mit). Für glTF gilt `metadata.model` nicht, dort sind Meter und Y oben festgelegt.

```bash
kiste push nystral_mini.obj --asset dnd/nystral-miniatur --meta '{"model": {"up": "z", "unit": "mm"}}'
```

Mit `kiste set add`: `"metadata": {"model": {"up": "z", "unit": "mm"}}` in der Zeile von `--provenance-from`. Mit MCP: `metadata` in `upload_version` bzw. je Eintrag von `add_candidates`. Nachträglich (REST): `PATCH /api/v1/assets/{id}/versions/{n}` mit `{"model": {"up": "z", "unit": "mm"}}` setzt nur `metadata.model` (`null` entfernt es).

Der Server liest Dreiecke (Polygone als Fächer), Meshes (je OBJ-Objekt `o`/`g` mit Flächen), Materialien (verschiedene `usemtl`) und die Bounding Box aus der Datei: `metadata.auto.model` mit `source: "obj"` bzw. `"stl"` und `unitAssumed: true`. Die Bounding Box steht dann in **Datei-Einheiten und Datei-Achsen** (die Miniatur: `size: [20, 16, 41.3]`); die Web-UI rechnet sie mit `metadata.model` um und zeigt sie mit Y oben in einer passenden Einheit („20 × 41,3 × 16 mm“). Die Kollisionsregeln aus Abschnitt 7 gelten für die Namen der OBJ-Objekte. Wie bei glTF gilt: höchstens 100 MB, höchstens 10 s, sonst ein Hinweis in `metadata.auto.warnings`; eine kaputte Datei (etwa eine Fläche mit unbekanntem Eckpunkt) ergibt `model_unreadable`. Kennzahlen entstehen beim Hochladen; ein späteres Nachtragen von `metadata.model` ändert die Anzeige, nicht `metadata.auto`.

## 7. Renditions

Eine Rendition ist eine abgeleitete Datei einer Version: ein Thumbnail, eine 3D-Vorschau. Die Art ist frei wählbar (`[a-z0-9]+(-[a-z0-9]+)*`, bis zu 50 je Version); diese drei haben eine feste Bedeutung:

| Art | Bedeutung |
|---|---|
| `thumb-256` | Thumbnail für Listen (längste Kante 256 px) |
| `thumb-1024` | Thumbnail für die Detailansicht, bevor das Original lädt (längste Kante 1024 px) |
| `preview-glb` | 3D-Vorschau der Version als `.glb`, z. B. zu einer `.blend` |

**Thumbnails.** Aus Bildern (PNG, JPEG, WebP, GIF, AVIF, TIFF, SVG) erzeugt der Server `thumb-256` und `thumb-1024` selbst, wenn sie fehlen. Mitgelieferte haben Vorrang und werden nie überschrieben. Für alles andere (`.blend`, Audio, Video, …) erzeugt er keine: Der Agent liefert beide mit (PNG, JPEG oder WebP).

**`preview-glb`.** Der 3D-Viewer zeigt sie, wenn die Hauptdatei selbst kein glTF ist (und weist darauf hin). Der Server liest dann Dreiecke, Meshes, Materialien und die Bounding Box aus ihr: `metadata.auto.model` mit `source: "preview-glb"`; die Web-UI nennt das „aus der Vorschau“ bzw. „Gemessen an“. Drei Dinge dazu:

- Die Werte beschreiben **die Vorschau**, nicht die `.blend`. Stimmt der Maßstab des Exports nicht, stimmen die Maße nicht.
- Die Bounding Box steht in **glTF-Achsen**: Meter, Y oben. Ein Körper, der in Blender 4 × 1 × 0,5 m (x, y, z) misst, zeigt Kiste als `size: [4, 0.5, 1]`.
- Die **Objektnamen aus Blender** bleiben als Knotennamen in der GLB; ein Punkt am Modell nennt sie als `node` (Abschnitt 10).

**Kollisions- und Hilfsformen.** Knoten, die eine Game-Engine nicht zeichnet, zeigt der 3D-Viewer nicht (ein Schalter blendet sie halbtransparent ein), und `metadata.auto.model` zählt sie samt Kindern nicht mit (Meshes, Dreiecke, Bounding Box); `hiddenNodes` nennt, wie viele es sind. Erkannt werden sie am Namen: Godot-Suffixe `-colonly`, `-convcolonly`, `-occonly`, `-navmesh`, `-noimp` (auch mit `_`, Groß/Klein egal; `-col` und `-convcol` bleiben sichtbar) und Unreal-Präfixe `UCX_`, `UBX_`, `USP_`, `UCP_`. Ein Punkt am Modell trifft sie nie.

Ein `.blend` ohne `preview-glb` bekommt keine Kennzahlen. Die Vorschau wird nur bis 100 MB gelesen, und das Auslesen darf höchstens 10 s dauern. Fehlen die Maße trotz `preview-glb`, nennt `metadata.auto.warnings` den Grund als Code: `preview_too_large`, `preview_timeout`, `preview_unreadable` (die Datei ist kein lesbares GLB) oder `preview_blob_missing` (die Datei fehlt im Speicher).

**Mitliefern.** Die Renditions gehen immer zuerst hoch, dann entsteht die Version samt ihnen. Mit `kiste push`: `--rendition <art>=<datei>`, mehrfach, je Art einmal.

```bash
kiste push schiff.blend --asset space-boys/schiff \
  --rendition preview-glb=schiff.glb \
  --rendition thumb-256=thumb-256.png --rendition thumb-1024=thumb-1024.png
```

Mit `kiste set add` (Kandidaten): je Datei in der Zeile von `--provenance-from` das Feld `renditions`, ein Objekt von Art zu Datei (Pfade relativ zum aktuellen Verzeichnis); es gehört nicht zur Herkunft. Eine Datei, die in mehreren Zeilen steht, geht nur einmal hoch.

```jsonl
{"file": "out/schiff-1.blend", "seed": 7, "renditions": {"preview-glb": "out/schiff-1.glb", "thumb-256": "out/schiff-1.png"}}
```

Mit MCP: `upload_rendition` mit `files` (je Rendition `path` und `mime`) liefert je Datei eine vorsignierte URL. Der Upload (`curl -sS --fail-with-body -T schiff.glb "<url>"`) antwortet mit `{sha256, size, mime}` und legt noch nichts an; dieser SHA-256 kommt als `renditions: [{"kind": "preview-glb", "sha256": "…"}]` in `upload_version` oder in den Eintrag von `add_candidates`, danach geht die Hauptdatei hoch. Ein unbekannter SHA-256 wird abgelehnt, bevor die Hauptdatei gesendet wird. Eine Rendition gehört bis dahin zu keinem Projekt, deshalb genügt für `upload_rendition` die Rolle Bearbeiter in irgendeinem Projekt, das das Token erreicht.

```text
upload_rendition {"files": [{"path": "schiff.glb", "mime": "model/gltf-binary"}]}            → uploads[0].url
curl -sS --fail-with-body -T schiff.glb "<url>"                                          # → {"sha256": "9f2c…", …}
upload_version   {"asset": "space-boys/schiff", "path": "schiff.blend", "mime": "application/x-blender",
                  "renditions": [{"kind": "preview-glb", "sha256": "9f2c…"}]}            → url
curl -sS --fail-with-body -T schiff.blend "<url>"
```

REST: Upload-Absicht mit Ziel `{"kind": "blob"}` (oder `PUT /api/v1/blobs`), dann `renditions` mit den SHA-256 in `POST /api/v1/upload-intents` oder `POST /api/v1/assets/{id}/versions` (siehe die OpenAPI-Beschreibung).

**Laden.** `get_download_url` mit `rendition` (z. B. `"preview-glb"`) liefert die URL einer Rendition. `kiste pull` lädt nur die Hauptdatei.

## 8. Auffindbar machen: Beschreibung, Tags und Suche

Gefunden wird über Name, Beschreibung, Tags, Prompt und Kommentare. Ohne Beschreibung und Tags bleiben Name, Prompt und Kommentare. Dazu zwei Gewohnheiten (ADR 0012): ein neues Asset gleich beim Anlegen beschreiben und taggen, und vor dem Erzeugen suchen, ob es schon etwas Passendes gibt.

**Beim Anlegen.** Konvention:

- **Beschreibung:** ein Satz oder ein paar Stichwörter, was es ist und wofür: `Rostiger Schiffsanker, Seitenansicht`. Den Prompt wiederholt sie nicht; er steht in der Herkunft und ist durchsuchbar.
- **Tags:** wenige, wiederverwendbare, klein geschrieben; `/` gliedert in Gruppe und Wert, `typ/anker` sagt, was es ist, `stil/rost` und `stil/lowpoly` sagen, wie es aussieht. Wer nach `stil` filtert, findet auch `stil/rost`. Erlaubt sind Buchstaben, Ziffern, `_` und `-` (Leerraum wird `-`), Teile durch `/` getrennt, höchstens 100 Zeichen je Tag und 100 Tags je Asset. Ein ungültiger Tag lehnt den Aufruf ab, nichts entsteht (CLI: Exit 2 vor dem Hochladen).

```bash
kiste push anker.png --new space-boys --description "Rostiger Schiffsanker, Seitenansicht" --tag stil/rost --tag schiff
```

`--description @datei` liest die Beschreibung aus einer Datei; `--description` und `--tag` (mehrfach) gehören nur zu `--new`. MCP: `create_asset` mit `description` und `tags`. REST: `POST /assets` nimmt `tags`, `PATCH /assets/{id}` nicht; Tags ändert sonst nur `PUT /assets/{id}/tags` (ersetzt die Liste).

**Kandidaten-Sets immer mit Beschreibung.** Wer ein Set sichtet, kennt den Auftrag oft nicht: Die Beschreibung sagt, wofür der Lauf ist (wo der Sound erklingt, wo der Effekt sitzt), nicht nur, womit er entstand. **Sie beginnt mit einem Satz zum Anlass** (Issue, Wunsch oder Fehler); die Besetzung des Projekts und der Durchgang zeigen den Anfang als Notiz des Laufs (ADR 0025, kein eigenes Feld). Sie steht auch im Kopf des Kontaktabzugs. Tags wie bei Assets:

```bash
kiste set create 3d-prototyp "Sound UI Ready, Arcade" --description "Issue #42: das Arcade-Menü bleibt nach dem Laden stumm. Kurzer Bestätigungston, wenn das Level im Arcade-Menü bereit ist" --tag sound/ui --tag stil/arcade
# Created candidate set 3d-prototyp/sound-ui-ready-arcade
# Web UI: https://kiste.example.org/p/3d-prototyp/sets/sound-ui-ready-arcade
# Description: Issue #42: das Arcade-Menü bleibt nach dem Laden stumm. Kurzer Bestätigungston, wenn das Level im Arcade-Menü bereit ist
# Tags: sound/ui, stil/arcade
# Add candidates with: kiste set add 3d-prototyp/sound-ui-ready-arcade <files…>
```

MCP: `create_candidate_set` mit `description` und `tags`. REST: `POST /projects/{project}/candidate-sets` nimmt beide; ein ungültiger Tag lehnt das Anlegen ab (422 `invalid`, es entsteht kein Set).

**Später ändern.** `kiste update` bzw. `update_asset` (`name`, `description`, `addTags`, `removeTags`), für Assets und Kandidaten-Sets gleich:

```bash
kiste update space-boys/anker --tag eisen --untag schiff
# Updated space-boys/anker
# Tags: eisen, stil/rost
# Web UI: https://kiste.example.org/p/space-boys/a/anker
kiste update 3d-prototyp/vfx-funken --description "Funken beim Treffer auf Metall, für die Nahkampf-Waffen"
# Updated 3d-prototyp/vfx-funken
# Description: Funken beim Treffer auf Metall, für die Nahkampf-Waffen
# Web UI: https://kiste.example.org/p/3d-prototyp/sets/vfx-funken
```

- `--tag` fügt hinzu, `--untag` entfernt genau diesen Tag, die übrigen bleiben; ein Tag, den das Asset nicht hat, ist kein Fehler. `--description ""` leert die Beschreibung.
- Vor jeder Änderung abgelehnt (CLI: Exit 2): keine Option (MCP `nothing_to_update`), derselbe Tag in `--tag` und `--untag`, auch in anderer Schreibweise (MCP `tags_conflict`), ein ungültiger Tag (MCP `invalid_tag`), ein leerer `--name`. Bei einem Set bleibt die Referenz (`projekt/set`) wie bei einem Asset, auch wenn sich der Name ändert.
- `kiste update` ändert ein Asset oder Set auf dem Server; die CLI selbst aktualisiert es nicht (dazu `kiste.mjs` neu laden, Abschnitt 1.2). Es sind zwei Anfragen, erst die Tags, dann Name und Beschreibung: Scheitert die zweite, gelten die Tags schon (die Meldung sagt es). Ändert gleichzeitig jemand anderes die Tags, gewinnt, wer zuletzt schreibt.

**Vor dem Erzeugen suchen.** Wer etwas braucht, beschreibt den Bedarf in ein paar Stichwörtern:

```bash
kiste search "ruhig weltraum" --any --sort approved --kind any    # MCP: search_assets {"q": "ruhig weltraum", "match": "any", "sort": "approved", "kind": "any"}
```

```text
REF               TYPE   STATUS    VERSION  COMMENTS  TAGS                        NAME
space-boys/nebel  audio  approved  v1       0         audio/musik,stimmung/ruhig  Nebel
  Ruhig und weit
space-boys/weite  audio  draft     v1       0         audio/musik,stimmung/ruhig  Weite
  Ruhige Hintergrundmusik für das Weltraum-Level
```

- **Stichwörter statt Sätze.** Jedes Wort zählt, auch ein Füllwort: `kiste search "für das" --any` liefert Treffer, die nur wegen „für“ und „das“ passen.
- **`--any`** (MCP `match: "any"`): Ein Wort genügt, und Treffer mit mehr getroffenen Wörtern stehen vorn (bei `relevance`, dem Standard mit Suchwort, und `approved`; bei gleicher Zahl entscheidet die Relevanz). Ohne `--any` müssen alle Wörter vorkommen, jedes auch als Wortanfang: Die Suche oben fände dann nur Weite. Ohne `--sort approved` stünde Weite auch mit `--any` vorn (zwei Wörter getroffen statt eines).
- **`--sort approved`** („Freigegebene zuerst“): freigegeben, dann `review`, `draft`, `rejected`; Verworfene stehen zuletzt, bleiben aber in der Liste. In einer Gruppe gilt die Relevanz, ohne Suchwort die Neuesten. Die weiteren Sortierungen: `relevance`, `created`, `updated`, `name`.
- **`--kind any`** nimmt Kandidaten-Sets in die Liste (Spalte TYPE: `set`), `--kind candidate_set` listet nur Sets. Ein Set zählt beim Rang wie ein Entwurf, und ein Statusfilter trifft nur Assets.
- Die Tabelle zeigt die Tags und darunter die gekürzte Beschreibung (`kiste show` alles). `--json` und REST (`GET /search`) liefern beides ganz und dazu je Treffer `matchedTerms` (welche Suchwörter in welchem Feld getroffen haben: `name`, `description`, `tags`, `prompt`, `comments`), `creator` (wer es angelegt hat: bei einem Asset der Ersteller der aktuellen Version, bei einem Set der des ersten Kandidaten; `null` ohne Version bzw. Kandidaten und bei Anlage ohne Benutzer) und bei Sets `counts` (`total`, `kept`: Kandidaten und davon als eigenes Asset behaltene; bei Assets `null`), `pick` (Nummer der Wahl) und `decision` (`picked`, `none` oder `null`). Bei MCP stehen Tags und die auf 200 Zeichen gekürzte Beschreibung im Treffer, die übrigen Felder nicht.
- Passt ein freigegebener Treffer, lädt der Agent ihn (`kiste pull`), statt etwas Neues zu erzeugen.

## 9. Feedback lesen: `since`, `nextSince` und Blättern

`kiste feedback` bzw. `list_open_feedback` (REST: `GET /api/v1/feedback/open`) ist der zentrale Einstieg: was der Agent als Nächstes bearbeiten soll, gruppiert nach Asset bzw. Kandidaten-Set, mit Link in die Web-UI. Es braucht ein Token mit Benutzer (ein Agenten- oder persönliches Token; beim Admin-Token 403).

Was darin steht:

- **Threads:** offene Kommentar-Threads an Versionen und Kandidaten, die der Agent angelegt hat (auch an Versionen aus Favorit, Wahl oder Behalten), und offene Threads, in denen jemand ihn @erwähnt. Ein eigener Wurzelkommentar zählt erst, wenn jemand anderes geantwortet hat. `reasons` sagt, warum der Thread dabei ist (`own_version`, `mentioned`); `id` ist die Thread-ID für `comment --reply` und `--resolve`. Hängt der Thread an einer Stelle der Version, trägt er `anchor` und bei Bildern `anchorPx` (Abschnitt 10).
- **Verwerfungen:** eine Verwerfung einer eigenen Version, **solange sie die aktuelle Version ist**. Mit der nächsten Version ist sie erledigt. Sie nennt die Begründung des Menschen (`rejection.reason`).
- **Entscheidung** (bei Kandidaten-Sets, `decision`): was ein Mensch über das Set entschieden hat (Abschnitt 11.3). `picked` ist Information und kommt einmal (seit `since`, ohne `since` der letzten 7 Tage): Dieser Kandidat gilt. Hat der Mensch ihn genommen, ist er die aktuelle Version des Ziels; „Passt“ lässt die aktuelle Version, wie sie ist. Weicht er vom Favoriten ab, steht an ihm ein offener Thread „Gewählt: #n statt deines Favoriten #m.“, in der Gruppe des Sets. In einem Rohmaterial-Set kann die Wahl noch nicht gebaut sein (`pick.version` ist `null`); dann bleibt das Ziel, wie es ist, und der Thread endet mit „Bau daraus eine neue Version.“ (Abschnitt 11.5). `none` („Keiner passt“, mit Gründen und Notiz) ist ein Auftrag und bleibt offen, bis ein Folge-Set folgt (Abschnitt 11.4); die verworfene Wahl steht als Verwerfung beim Ziel. Behält ein Mensch einen Kandidaten als eigenes Asset, steht das nicht im Feedback.

Kommentare kommen als Markdown. Es erscheinen nur aktive Assets in aktiven Projekten (ein archiviertes Asset oder Set fehlt); ein beschränktes Token sieht nur seine Projekte, ein persönliches Token nur die, in denen sein Mensch Mitglied ist.

**Erwähnungen.** `@handle` im Kommentartext erwähnt einen Benutzer; Groß- und Kleinschreibung ist egal, und der Handle muss das ganze Wort sein (`@foo-bar_x` ist keine Erwähnung, auch nicht `@foo`). Kiste liest den Kommentar als Markdown, und `@` zählt nicht in Code (Span und Block), in Links und URLs (auch `https://…/@name`), in E-Mail-Adressen (`name@host.de`) und nicht in Paketnamen oder Domains (`@kiste/core`, `@host.de`). Ein Handle, den es nicht gibt, bleibt gewöhnlicher Text, ebenso der eines Menschen, der im Projekt des Assets kein aktives Mitglied ist (es sei denn, er ist globaler Admin); Agenten lassen sich in jedem Projekt erwähnen. `mentions` eines Kommentars nennt nur die wirksamen Erwähnungen. Wer einen Handle nennen will, ohne zu erwähnen, setzt ihn in Backticks. Erwähnungen älterer Kommentare, die vor dieser Regel gespeichert wurden, bleiben, bis jemand den Text ändert.

**Abrufen im Kreis:**

1. Der erste Abruf ohne `since` liefert alles Offene und die Entscheidungen `picked` der letzten 7 Tage. Die Antwort trägt `nextSince`.
2. Jeder weitere Abruf nimmt das `nextSince` des vorigen als `since` (CLI: `--since`) und liefert nur, was sich seitdem geändert hat. Jede Änderung fällt so in genau einen Abruf. Der Server merkt sich nichts; die Schleife hält der Agent.
3. `nextSince` ist die Serverzeit zu Beginn des Abrufs. `since` ist ein ISO-Zeitpunkt mit Zeitzone (`2026-10-19T08:00:00.000Z`); die CLI nimmt auch ein reines Datum (0 Uhr UTC).
4. **Blättern:** Eine Seite hat höchstens `limit` Gruppen (Standard 20, höchstens 100). Gibt es `nextCursor`, folgt der nächste Abruf mit `cursor = nextCursor` (der Cursor trägt `since` und `project`) und so weiter, bis er fehlt. **Erst danach** rückt `since` auf `nextSince` vor; alle Seiten haben dasselbe `nextSince`. Die CLI blättert selbst und gibt ein `nextSince` aus (`--json`: `{groups, nextSince}`); bei MCP blättert der Agent.
5. Ändert sich währenddessen etwas, kann eine Gruppe auf zwei Seiten vorkommen; es fehlt keine Gruppe, mit einer seltenen Ausnahme, die nur noch ein Abruf ohne `since` zeigt: eine Antwort, die während des Blätterns geschrieben und wieder gelöscht wird (Einzelheiten in der OpenAPI-Beschreibung von `GET /feedback/open`). Wer selbst blättert (MCP), führt beide Fassungen einer Gruppe zusammen, wie es die CLI tut: Threads nach `id`, bei doppelten Einträgen gilt die spätere Fassung, ebenso für Verwerfung und Entscheidung. Ein gerade erledigter Thread steht so höchstens einmal noch als offen da. Ihn noch einmal zu erledigen ist kein Fehler und wird nicht gemeldet: Kiste überschreibt Wer, Wann und Version und antwortet 200.

Was als Änderung zählt: ein neuer Thread, eine Antwort oder Bearbeitung durch andere, ein wieder geöffneter Thread, eine Verwerfung, eine Entscheidung (auch eine neue am selben Set). Eigene Kommentare, Bearbeitungen, eigenes Wiederöffnen und eigene Entscheidungen zählen nicht (Kiste speichert seit M5, wer wiedereröffnet hat; ältere Vorgänge ohne Urheber zählen weiter als Änderung). Mit `since` enthält eine Gruppe nur die geänderten Punkte: `status` kann `rejected` sein und `rejection` trotzdem `null`, weil die Verwerfung älter ist. Nicht erkannt werden Vorgänge ohne eigenen Zeitstempel (eine ältere Version wieder als aktuell markieren, Archiv, Verschieben); sie erscheinen nur in einem Abruf ohne `since`.

Danach arbeitet der Agent die Punkte ab:

- **Kommentar:** `kiste comment --reply <id> "…"` (MCP: `add_comment` mit `parentId`), nachbessern, neue Version mit `kiste push --asset …`, dann `kiste comment --resolve <id> --fixed-in <n>` (MCP: `resolve_comment` mit `version`). Die behebende Version gehört zum selben Asset und ist mindestens die kommentierte; eine ältere ergibt 422 `fixed_in_before_comment`.
- **Verwerfung:** nachbessern und eine neue Version hochladen; die Verwerfung ist damit erledigt. Danach auf `review` setzen.
- **Entscheidung `picked`:** mit dem Ziel weiterarbeiten (nach „Nehmen“ ist die Wahl seine aktuelle Version, nach „Passt“ bleibt die aktuelle Version, wie sie war); den Thread „Gewählt: … statt …“ am Kandidaten nach dem Nachziehen erledigen. Ist die Wahl eines Rohmaterial-Sets nicht gebaut („… Bau daraus eine neue Version.“): sie bauen, hochladen, mit `set built` melden und dann den Thread erledigen (Abschnitt 11.5).
- **Entscheidung `none`:** ein Folge-Set mit `--derived-from` anlegen (Abschnitt 11.4).

## 10. Verortete Kommentare

Ein Kommentar kann an einer Stelle seiner Version hängen, an einem **Anker** (F-53, ADR 0013): ein Punkt im Bild, Zeilen eines Textes, eine Zeitspanne, eine Stelle am 3D-Modell. Menschen setzen ihn in der Web-UI (Punkt im Bild, Zeilen im Text, Punkt am 3D-Modell), der Agent liest ihn im Feedback und kann selbst verorten, etwa ein prüfender Agent. Auch an einem Kandidaten eines Sets setzt der Mensch Punkte (in der Einzelansicht des Kandidaten); der Agent findet sie als offene Threads mit Stelle in der Gruppe des Sets.

- Nur der erste Kommentar eines Threads trägt einen Anker. Eine Antwort mit Anker ergibt 422 `anchor_invalid`, und ein Anker lässt sich nicht nachträglich ändern.
- Der Anker gehört zur Version. Versionen sind unveränderlich, die Stelle bleibt dort gültig; eine neue Version erbt sie nicht, ob die Stelle noch dieselbe ist, entscheidet der Mensch.
- Die Art muss zum Dateityp der Version passen, die Werte müssen im Bereich liegen, und ein Anker ist höchstens 2 KiB groß, sonst 422 `anchor_invalid` mit einem Hinweis.

| `kind` | Felder | Dateityp | Koordinaten |
|---|---|---|---|
| `point` | `x`, `y`; bei Video `t` | Bild, Video | `x`, `y` normiert von 0 bis 1, Ursprung links oben; `t` in Sekunden |
| `rect` | `x`, `y`, `w`, `h` | Bild | normiert von 0 bis 1 |
| `time` | `from`, `to` (optional) | Audio, Video | Sekunden |
| `lines` | `from`, `to` (optional), `quote` (optional) | Text, Markdown, JSON | Zeilen der Datei, ab 1; `quote` ist der markierte Text (höchstens 500 Zeichen) |
| `surface` | `position`, `normal` (optional), `node` (optional), `camera` | 3D (glTF, OBJ, STL) | Meter, glTF-Achsen mit Y oben; `camera`: `position`, `target`, `fov` (Grad) |

Jeder Anker kann `on` tragen, die Datei, auf die er sich bezieht: Standard ist die Hauptdatei, bei einer `.blend` die Rendition `preview-glb` (ohne `on` gilt sie automatisch).

- **Bild:** Die normierten Werte hängen nicht von Zoom und Vorschaugröße ab. `anchorPx` nennt dazu den Pixel der Hauptdatei (`{"x": 390, "y": 269}`, bei `rect` zusätzlich `w` und `h`), gerundet. Es ist `null`, solange der Server die Bildgröße nicht kennt (der Metadaten-Job läuft nach dem Upload), bei einem Video und bei einem Anker mit `on`.
- **3D:** `position` ist `[x, y, z]` in Metern im Raum der glTF-Datei (das Modell steht unverändert im Ursprung), `normal` zeigt zur Kamera, `node` ist der Name des getroffenen Knotens (fehlt, wenn die Datei keinen Namen trägt), `camera` die Ansicht, aus der geklickt wurde. Bei OBJ und STL ist es der Raum, wie der Viewer das Modell zeigt: nach `metadata.model` gedreht und in Meter umgerechnet; `node` ist der Name des OBJ-Objekts (`o`/`g`).

**Lesen.** `kiste feedback` zeigt je verortetem Thread eine Zeile `Location:` zwischen Link und Kommentaren:

```text
space-boys/anker  Anker  (asset, v1, draft)
  https://kiste.example.org/p/space-boys/a/anker
  Thread 01a15a11-730b-7000-abe2-7d98b3b0efbb  v1  (yours, you are mentioned)  open since 2026-10-20 16:07 UTC
    https://kiste.example.org/p/space-boys/a/anker?v=1&thread=01a15a11-730b-7000-abe2-7d98b3b0efbb
    Location: x 0.61 · y 0.56 (px 390/269)
    @rainer, 2026-10-20 16:07 UTC:
      Rost zu orange, bitte mehr Blau. @comfy-bot
```

| Art | Zeile |
|---|---|
| `point` | `x 0.61 · y 0.56 (px 390/269)`; bei Video `x 0.4 · y 0.7 · t 0:12.5` |
| `rect` | `x 0.1 · y 0.2 · w 0.3 · h 0.15 (px 64/96, 192×72)` |
| `time` | `0:42-0:48`; ohne Ende `0:42`; ab einer Stunde `1:02:03-1:02:10.5` |
| `lines` | `lines 12-14: “Der Anker rostet an der Kette. Das Seil ist zu kurz. Wir kürzen es nicht.”`; eine Zeile: `line 12`; das Zitat einzeilig, auf 80 Zeichen gekürzt |
| `surface` | `node Hull_Aft · x -1.6 y 0.25 z 0.1 m`; ohne Knoten nur `x … y … z … m` (Meter, Y oben) |

Mit `on` hängt `(on preview-glb)` an. `kiste show` nennt die Stelle in der Liste der offenen Kommentare (`@ x 0.61 · y 0.56:`), ohne Pixel und Zitat. Mit `--json` stehen `anchor` und `anchorPx` unverändert im Dokument, beide `null` ohne Stelle. Bei MCP liefert `list_open_feedback` dieselben Felder, bei Threads ohne Stelle fehlen sie; `get_asset` nennt in `openAnchored`, wie viele der offenen Threads an einer Stelle hängen.

**Wer zuletzt geändert hat.** Ändert ein Projekt-Admin einen fremden Kommentar (Moderation), bleibt der Autor, und `editedBy` nennt, wer geändert hat: in `list_comments` als Handle, nur wenn es nicht der Autor war; in `kiste show --json` und `GET /assets/{id}/comments` als Benutzerobjekt (`null` ohne Änderung oder bei einer Änderung mit dem Admin-Token). Die Textausgabe der CLI nennt es nicht.

**Setzen.**

```bash
kiste comment space-boys/anker "Rost zu orange" --at 0.61,0.56         # Bild, Video: 0 bis 1 von links oben
kiste comment space-boys/anker "Rost zu orange" --at 390px,269px       # Pixel der Hauptdatei, die CLI rechnet sie um
kiste comment space-boys/weite "Übergang zu hart" --at-time 0:42-0:48  # Audio, Video: Sekunden (42-48) oder m:ss, auch 0:42 allein
kiste comment space-boys/notiz "Unklar" --at-line 12-14                # Text: Zeilen ab 1, eine Zeile: --at-line 12
# Commented on space-boys/anker v1 at x 0.61 · y 0.56 (px 390/269) (comment 01a15a12-…).
```

- Genau eine der drei Optionen; `--version <n>` wählt die Version (bei einem Kandidaten: die Nummer). Die CLI schlägt die Version nach und prüft die Option gegen den Dateityp ihrer Hauptdatei. Passt sie nicht (`--at-time` an einem Bild), liegt ein Wert außerhalb (über 1, hinter dem Bildrand) oder steht sie mit `--reply` oder `--resolve`, endet der Aufruf mit Exit 2 und nennt, was passt.
- Pixel (Suffix `px`) rechnet die CLI mit der Bildgröße der Version um. Steht sie noch nicht in den Metadaten, endet der Aufruf mit Exit 1 und dem Code `no_image_size`; später noch einmal versuchen.
- `rect`, `surface` und das Zitat bei `lines` setzt die CLI nicht; das geht über MCP und REST:

```text
add_comment {"asset": "space-boys/schiff", "version": 2, "body": "Heck zu schmal.",
             "anchor": {"kind": "surface", "position": [-1.6, 0.25, 0.1], "node": "Hull_Aft",
                        "camera": {"position": [4.2, 2.6, 5.4], "target": [0, 0, 0], "fov": 45},
                        "on": "preview-glb"}}
```

Das Ergebnis nennt `anchor` (bei Bildern auch `anchorPx`). Eine falsche Form (`x` über 1, unbekannte `kind`) lehnt schon die Eingabeprüfung ab (`Invalid arguments for tool add_comment: … at anchor.x`), eine Art, die nicht zum Dateityp passt, der Server (`Error anchor_invalid (HTTP 422): …`).

**Agenten mit Vision.** Wer Bilder ansehen kann, lädt die Hauptdatei (`kiste pull <projekt/asset> --version <n>`; bei einem Kandidaten ist `<n>` seine Nummer) und sieht am Pixel `anchorPx` nach, worauf der Kommentar zeigt. Die Pixel gelten für diese Datei, nicht für ein Thumbnail. Ein Bild der Stelle liefert Kiste nicht; der Agent hat die Koordinaten.

**3D und Blender.** `node` nennt das Objekt, an dem der Punkt liegt. Dafür gilt die Konvention, dass `preview-glb` die Objektnamen aus Blender behält:

- Blenders glTF-Export schreibt den Namen des **Objekts** (nicht den seines Mesh-Datenblocks) als Namen des Knotens, mit Leerzeichen und Punkten wie in Blender (`Hull Aft`, `Hull.Fore`); die Web-UI übernimmt ihn, wie er in der Datei steht. Eine Option braucht der Export dafür nicht: Die Zeile `bpy.ops.export_scene.gltf(filepath="schiff.glb", export_format="GLB")` aus 14.2 genügt (getestet mit Blender 5.2.2).
- Verloren geht der Name, wenn Objekte vor dem Export verbunden werden (es bleibt der Name des aktiven Objekts). Standardnamen wie `Cube.001` sagen dem Menschen nichts: Objekte, auf die jemand zeigen können soll, benennt der Agent (`Hull_Aft`) und lässt sie getrennt.
- Die Zahlen stehen in glTF-Achsen (Y oben). Ein Punkt `(x, y, z)` liegt in Blender (Z oben) bei `(x, -z, y)`: Aus `[-1.6, 0.25, 0.1]` an `Hull_Aft` wird `(-1.6, -0.1, 0.25)`, und `bpy.data.objects["Hull_Aft"]` ist das Objekt.

## 11. Favorit, Ziel und Entscheidung über einen Lauf

Ein Agent wartet nie auf einen Menschen ([ADR 0020](decisions/0020-auswahl-mit-agenten-favorit.md), [ADR 0021](decisions/0021-eingang-nur-fuer-fragen.md)). Er legt einen Lauf als Kandidaten-Set ab, markiert den Kandidaten, den er empfiehlt, als **Favoriten** und arbeitet sofort mit ihm weiter: Der Favorit wird die aktuelle Version eines normalen Assets, des **Ziels** des Sets, und gilt, bis ein Mensch anders entscheidet. Ein Set mit Favorit wartet in keinem Eingang; ein Mensch findet es als Lauf am Ziel-Asset in der Besetzung des Projekts (einen Reiter „Kandidaten-Sets“ gibt es nicht mehr) und sieht es sich vielleicht später an, oft erst Tage danach, im Durchgang. Nimmt er einen anderen Kandidaten („Nehmen“), wird der die aktuelle Version desselben Ziels; die Ref `projekt/asset`, mit der der Agent arbeitet, bleibt gültig und zeigt dann auf die Wahl des Menschen. „Passt“ lässt die aktuelle Version des Ziels, wie sie ist; wie „Nehmen“ gibt es die Version der Wahl frei (`approved`, ADR 0025).

- **Ziel:** das Asset (Art `asset`), in dem die Wahl als Version liegt.
- **Favorit** (`favorite`): der Kandidat, den der Agent empfiehlt; höchstens einer je Set, ein neuer ersetzt den alten.
- **Wahl** (`pick`): der Kandidat, der gilt; zuerst der Favorit, dann der, den ein Mensch nimmt.
- **Entscheidung** (`decision`): Ein Mensch schließt das Set ab, mit `picked` (ein Kandidat gilt: „Passt“ bestätigt die Wahl, „Nehmen“ macht einen Kandidaten auch zur aktuellen Version des Ziels) oder `none` („Keiner passt“). Agenten entscheiden nie (403 `agent_decision_forbidden`).

**Faustregeln:**

- **Setze einen Favoriten, wann immer du wählen kannst.** Ein Set ohne Favorit ist eine Frage an den Menschen: Es steht auf seinem Start unter „Fragen an dich“, bis er entscheidet oder ein neueres Set mit demselben Ziel es überholt (11.1). Ein Set mit Favorit steht dort nie.
- **Gib das Ziel an, wenn das Asset schon existiert** (`--target`, MCP `target`); ein Folge-Lauf für dasselbe Asset nennt dasselbe Ziel oder seine Vorgänger mit `--derived-from` (MCP `derivedFrom`).
- **Baust du aus dem Kandidaten erst das Asset** (Schneiden, Kacheln, Konvertieren), lege das Set mit `--raw` an (MCP `raw: true`), lade das Ergebnis als Version des Ziels hoch (Herkunft `sources: ["<projekt>/<set>#<n>"]`), melde es mit `kiste set built` (MCP `set_built`) und setze dann den Favoriten (11.5). Ein Thread „Gewählt: … Bau daraus eine neue Version.“ heißt: Ein Mensch hat einen Kandidaten genommen, den du nicht gebaut hast. Prüfe vor dem Hochladen, ob der Thread noch offen ist (sonst hat er inzwischen anders gewählt), geh denselben Weg für diesen Kandidaten, ohne Favorit, und erledige den Thread mit `kiste comment --resolve` (MCP `resolve_comment`; Beispiel 14.3).
- **Eine Serie verschiedener Motive** (etwa ein Icon je Werkzeug) hat nichts zu wählen. Sie gehört nicht in ein Set, sondern als einzelne Assets ins Projekt (`kiste push`, MCP `create_asset`).

Favorit, gebaute Versionen (11.5) und Entscheidung brauchen ein **Agenten-Token** (ein Token eines Agenten-Kontos, Abschnitt 1.1). Mit dem persönlichen Token eines Menschen und mit dem Admin-Token ergeben Favorit und `set built` 403 `agent_only`: Ersteller der Kandidaten und wählender Mensch wären sonst dieselbe Person, und der Agent erführe von einer Umentscheidung nichts.

### 11.1 Ziel angeben oder erben

`kiste set create … --target <projekt/asset>` (MCP: `create_candidate_set` mit `target`, REST: `target` im Body von `POST /projects/{project}/candidate-sets`) nennt das Asset, für das der Lauf ist. Es muss im selben Projekt liegen, die Art `asset` haben und darf nicht archiviert sein; sonst 422 `invalid` (`kiste set create` endet mit Exit 2). Ein Asset, das das Token nicht sehen darf, gilt als unbekannt.

```bash
kiste set create space-boys "Anker, Lauf 1" --target space-boys/anker \
  --description "Anker fürs Hafen-Level, Seitenansicht" --tag typ/anker
# Created candidate set space-boys/anker-lauf-1
# Web UI: https://kiste.example.org/p/space-boys/sets/anker-lauf-1
# Description: Anker fürs Hafen-Level, Seitenansicht
# Tags: typ/anker
# Target: space-boys/anker
# Add candidates with: kiste set add space-boys/anker-lauf-1 <files…>
```

- **Ohne `--target`** erbt ein Set mit `--derived-from` das Ziel seiner Vorgänger, wenn sie genau eines haben (Vorgänger ohne Ziel zählen nicht, ebenso ein Ziel, das inzwischen in einem anderen Projekt liegt). Nennen die Vorgänger verschiedene Ziele, ergibt es 422 `invalid` mit beiden Refs, und der Agent gibt `--target` an.
- **Ganz ohne Ziel** entsteht es mit dem ersten Favoriten: ein neues Asset im Projekt des Sets, benannt nach dem Set ohne Laufangabe („Anker, Lauf 1“ wird „Anker“; ist der Slug vergeben, hängt Kiste eine Zahl an, `anker-2`). In einem Rohmaterial-Set wird es stattdessen das Asset, das der Agent mit der ersten gebauten Version meldet (`set built --asset`, Abschnitt 11.5).
- Das Ziel ändert sich danach nicht mehr. `kiste show <projekt/set>` nennt es (`Target:`), ebenso `target` in der Antwort und bei MCP `list_versions` des Sets.

**Überholt:** Ein später angelegtes Set desselben Projekts mit demselben Ziel überholt ein älteres ohne Entscheidung, sobald es Kandidaten hat oder entschieden ist, mit oder ohne Favorit. Das ältere verlässt damit „Fragen an dich“ und bleibt über seine Seite und die Suche erreichbar. Ein Set ohne Ziel (weder angegeben noch geerbt, noch durch einen Favoriten entstanden) wird nie überholt und wartet, bis ein Mensch entscheidet; ein Folge-Lauf ohne `--target` und ohne `--derived-from` legt mit seinem Favoriten außerdem ein zweites Asset an (`anker-2`). Deshalb: `--target` angeben, wenn das Asset schon existiert, und den nächsten Lauf für dasselbe Asset mit demselben `--target` oder mit `--derived-from` anlegen.

### 11.2 Favorit setzen und weiterarbeiten

```bash
kiste set favorite space-boys/anker-lauf-1 2
# Favorite of space-boys/anker-lauf-1: candidate #2.
# It is now space-boys/anker version 4, the current version (draft).
# Web UI: https://kiste.example.org/p/space-boys/a/anker?v=4
# Keep working with: kiste pull space-boys/anker
```

MCP: `set_favorite {"set": "space-boys/anker-lauf-1", "number": 2}` → `{"set": …, "favorite": 2, "pick": 2, "target": {"ref": "space-boys/anker", "version": 4, "url": "…?v=4"}, "url": …}`. REST: `PUT /candidate-sets/{id}/favorite` mit `{"number": 2}`, Scope `write`, mit `Idempotency-Key`.

- Der Kandidat wird eine **neue, aktuelle Version des Ziels**: dieselben Blobs, Renditions, Notiz und Metadaten, Herkunft die des Kandidaten plus `candidate: {set, number}`, Ersteller bleibt der Agent, Status `draft`. Nennt das Set ein bestehendes Ziel, wird der Favorit dessen aktuelle Version, auch über einer freigegebenen; wer die freigegebene braucht, spricht sie mit ihrer Nummer an (`kiste pull … --version 3`). In einem Rohmaterial-Set kopiert Kiste nie: Dort wird die gebaute Version des Kandidaten die aktuelle (Abschnitt 11.5).
- Ein neuer Favorit vor der Entscheidung ersetzt den alten und wird aktuell. Wird ein früherer Favorit wieder Favorit, wird seine Version im Ziel wieder aktuell, ohne eine zweite anzulegen. Jeder Kandidat nennt seine Version im Ziel (`targetVersion`, bei MCP `list_versions`).
- Danach arbeitet der Agent mit `projekt/asset` des Ziels weiter (`kiste pull`, `kiste push --asset`, MCP `get_download_url`, `upload_version`), als hätte er das Asset selbst angelegt.
- Ohne Favorit entsteht nichts, und der Agent hat noch nichts zum Weiterarbeiten: Das Set ist eine Frage an den Menschen und steht auf seinem Start unter „Fragen an dich“, bis er entscheidet oder ein neueres Set mit demselben Ziel es überholt (11.1). Das ist richtig, wenn der Agent wirklich nicht wählen kann; sonst setzt er den Favoriten. Setzt er ihn später noch, verschwindet das Set dort.

### 11.3 Die Entscheidung lesen

Die Entscheidung steht im offenen Feedback der Gruppe des Sets (`kiste feedback`, MCP `list_open_feedback`, REST `FeedbackGroup.decision`), direkt unter dem Link:

```text
space-boys/anker-lauf-1  Anker, Lauf 1  (candidate set)
  https://kiste.example.org/p/space-boys/sets/anker-lauf-1
  Decision: picked #4 (your favorite was #2), by @rainer, 2026-11-04 10:12 UTC
    Pick: space-boys/anker v5  https://kiste.example.org/p/space-boys/a/anker?v=5
  Thread 01a1d6e2-4c0b-7000-8a51-0f6a2b7c9d11  candidate #4  (yours)  open since 2026-11-04 10:12 UTC
    https://kiste.example.org/p/space-boys/sets/anker-lauf-1?c=4
    @rainer, 2026-11-04 10:12 UTC:
      Gewählt: #4 statt deines Favoriten #2.
```

- **`picked`** ist Information: Der Kandidat gilt; `Pick:` nennt seine Version im Ziel (bei einer nicht gebauten Wahl eines Rohmaterial-Sets `Pick: #3 (not built yet)`, Abschnitt 11.5). Nahm der Mensch den Favoriten, steht `(your favorite)` dahinter, ohne Favorit nichts. Hat er den Kandidaten genommen („Nehmen“), ist diese Version die aktuelle des Ziels. „Passt“ bestätigt die angezeigte Wahl nur und ändert die aktuelle Version nie: Hat der Agent nach seinem Favoriten weitere Versionen hochgeladen, bleibt die neueste aktuell (ADR 0021). Ob die Wahl die aktuelle Version ist, zeigt `target` am Set (`version` und `currentVersion`, `GET /candidate-sets/{id}`). `picked` erscheint nur einmal: im Fenster des Abrufs (ab `--since`, ohne `--since` die letzten 7 Tage), und nie für die eigene Entscheidung.
- **Weicht die Wahl vom Favoriten ab**, gibt es am gewählten Kandidaten genau einen offenen Thread, Autor ist der Mensch, Text `Gewählt: #4 statt deines Favoriten #2.`. Der Kandidat gehört dem Agenten des Sets, deshalb steht der Thread in dessen Feedback in der Gruppe des Sets (`candidate #4`, `version` ist die Nummer des Kandidaten), auch wenn jemand anderes die aktuelle Version des Ziels hochgeladen hat; der Mensch sieht ihn auf seinem Start unter „Bei Claude“. Der Agent zieht nach (etwa die Arbeit, die er auf seinem Favoriten aufgebaut hat, auf die Wahl übertragen) und erledigt ihn mit `kiste comment --resolve <id>` (MCP: `resolve_comment`), ohne `--fixed-in`: Die neue Version gehört zum Ziel, nicht zum Set. Der Thread folgt aus der Entscheidung: Wählt der Mensch noch einmal anders, erledigt Kiste den offenen Thread und legt für die neue Wahl einen neuen an; wählt er zuletzt den Favoriten oder entscheidet `none`, wird nur erledigt. Ein offener Thread aus der Zeit vor ADR 0021 hängt noch an der Version der Wahl im Ziel (Gruppe des Ziels); er bleibt dort und wird genauso erledigt.
- **`--json`:** `groups[].decision` ist `{kind, pick, favorite, reasons, note, by, at}`: `kind` `picked` oder `none`, `pick` `{number, ref, version, url}` (die Wahl mit ihrer Version im Ziel, `null` ohne; `number` ist immer gesetzt, `version` und `url` sind `null`, solange die Wahl eines Rohmaterial-Sets nicht gebaut ist, `ref` ist `null`, solange das Set kein Ziel hat, Abschnitt 11.5), `favorite` die Nummer des Favoriten (`null` ohne), `by` als Benutzerobjekt (bei MCP als Handle). Ein Set ohne Entscheidung hat `null`.
- Auch das Set selbst trägt sie (`GET /candidate-sets/{id}`: `favorite`, `pick`, `target`, `decision`; `kiste show <projekt/set>`: Zeilen `Target:`, `Favorite:`, `Pick:`, `Decision:`).

### 11.4 „Keiner passt“ und das Folge-Set

Bei `none` gibt der Mensch **Gründe** aus einer festen Liste (es können auch keine sein) und eine **Notiz** (höchstens 2000 Zeichen) an. Gibt es eine Wahl, verwirft Kiste ihre Version im Ziel, mit der Notiz als Begründung (ist sie in einem Rohmaterial-Set nicht gebaut, die Version des Favoriten im Ziel, wenn es eine gibt); spätere Versionen, die der Agent darauf gebaut hat, bleiben, wie sie sind. Die Wahl bleibt gespeichert (`decision.pick`).

```text
space-boys/kompass-lauf-1  Kompass, Lauf 1  (candidate set)
  https://kiste.example.org/p/space-boys/sets/kompass-lauf-1
  Decision: none fits, by @rainer, 2026-11-04 10:15 UTC
    Rejected: space-boys/kompass v1 (candidate #3)  https://kiste.example.org/p/space-boys/a/kompass?v=1
    Reasons: style
    Note:
      Zu realistisch. Gewünscht ist flach schattiert, wie die übrigen Schiffsteile.

space-boys/kompass  Kompass  (asset, v1, rejected)
  https://kiste.example.org/p/space-boys/a/kompass
  Rejected v1 by @rainer, 2026-11-04 10:15 UTC: Zu realistisch. Gewünscht ist flach schattiert, wie die übrigen Schiffsteile.
    https://kiste.example.org/p/space-boys/a/kompass?v=1
```

| Grund (`reasons`) | In `kiste feedback` |
|---|---|
| `proportions` | `proportions` |
| `style` | `style` |
| `detail` | `level of detail` |
| `prompt` | `prompt misunderstood` |
| `technical` | `technical problems` |

Die verworfene Wahl ist eine offene Verwerfung des Ziels wie jede andere (offen, solange sie die aktuelle Version ist, Abschnitt 9). `none` ist ein Auftrag und bleibt offen, auch ohne `--since` und über die 7 Tage hinaus, bis der Agent ein **Folge-Set** anlegt, das dieses Set in `derivedFrom` nennt (nach der Entscheidung angelegt; auch ein archiviertes zählt). Das Folge-Set erbt das Ziel, und sein Favorit wird dort die nächste aktuelle Version, womit auch die Verwerfung erledigt ist:

```bash
kiste set create space-boys "Kompass, Lauf 2" --derived-from 'space-boys/kompass-lauf-1#3' \
  --description "Kompassrose, flach schattiert" \
  --provenance '{"tool": "comfyui", "workflow": "kompass-v2.json"}'
# Created candidate set space-boys/kompass-lauf-2
# Web UI: https://kiste.example.org/p/space-boys/sets/kompass-lauf-2
# Description: Kompassrose, flach schattiert
# Derived from: space-boys/kompass-lauf-1#3 (Kompass, Lauf 1)
# Target: space-boys/kompass
# Add candidates with: kiste set add space-boys/kompass-lauf-2 <files…>
```

Bei MCP trägt `create_candidate_set` die Kette als `derivedFrom`: `[{"ref": "space-boys/kompass-lauf-1", "number": 3}]`; das Ergebnis nennt sie mit Name und Link.

- **Schreibweise:** `<projekt/set>#<n>`, weitere Nummern desselben Sets mit `,#<m>`; für Kandidaten verschiedener Sets darf die Option mehrfach vorkommen. Den Wert in Anführungszeichen setzen: Manche Shells (zsh mit `extendedglob`) deuten das `#` sonst als Muster („no matches found“).
- **Welche Nummer:** Der Server verlangt einen Verweis auf einen vorhandenen Kandidaten. Üblich ist der, der der Richtung am nächsten kam.
- **Der Server prüft** ein Set **desselben Projekts** (ein Set eines anderen Projekts gilt als unbekannt), eine Kandidatennummer, die es gibt, und höchstens 100 Verweise. Sonst endet `kiste set create` mit Exit 2 (`--json`: `code` `usage`, `serverCode` `invalid`), und die Meldung nennt die gültigen Nummern: `provenance.derivedFrom: „space-boys/kompass-lauf-1“ hat keinen Kandidaten 99; vorhanden sind 1 bis 4`. Eine falsche Schreibweise endet mit Exit 2, bevor etwas gesendet wird. Bei MCP kommt der Fehler als `Error invalid (HTTP 422): …`.
- `--derived-from` zusammen mit `derivedFrom` in `--provenance` ist ein Fehler (Exit 2), ebenso bei MCP `derivedFrom` zusammen mit `provenance.derivedFrom`: Eines von beiden nennt den Ursprung.
- Die Kette steht in der Herkunft des Folge-Sets (Abschnitt 6). `kiste show <projekt/set>` zeigt sie als `Derived from:` (nur die direkten Vorgänger, `--json`: `derivedFrom`). Die Nachfolger eines Sets zeigt Kiste nicht.

Entscheidet der Mensch neu (eine Entscheidung ersetzt die vorige, etwa erst „Keiner passt“, dann doch `picked`), zählt die neue: Jede Entscheidung `picked` eines Menschen gibt die Version der Wahl im Ziel frei (`approved`, auch eine verworfene; ADR 0025), mit „Passt“ wie mit „Nehmen“; in einem Rohmaterial-Set nur, wenn die Anfrage die angesehene Version nennt (`version`), weil dort der Agent mit `set_built` bestimmt, welche Version zu einem Kandidaten gehört (sonst 409 `version_changed`); die aktuelle Version des Ziels wird sie dabei nur mit „Nehmen“.

### 11.5 Rohmaterial-Sets

Manchmal ist ein Kandidat nicht das Asset, sondern Rohmaterial, aus dem der Agent es erst baut: Er schneidet eine Aufnahme, kachelt eine Textur, konvertiert ein Modell ([ADR 0021](decisions/0021-eingang-nur-fuer-fragen.md)). Kiste darf einen solchen Kandidaten nie ins Ziel kopieren, sonst läge die rohe Aufnahme als aktuelle Version über dem geschnittenen Ton. Dafür gibt es **Rohmaterial-Sets**: Der Agent baut das Asset selbst, lädt es als Version des Ziels hoch und meldet, aus welchem Kandidaten es gebaut ist. Kiste kopiert dort nie, auch dann nicht, wenn ein Mensch einen Kandidaten nimmt.

**Anlegen.** `kiste set create … --raw` (MCP: `create_candidate_set` mit `raw: true`, REST: `raw: true` im Body von `POST /projects/{project}/candidate-sets`). Ohne Angabe erbt ein Set mit `--derived-from` das Kennzeichen seiner Vorgänger, wenn sie übereinstimmen; sind sie teils Rohmaterial-Sets und teils nicht, ergibt es 422 `invalid`, und der Agent gibt es an (CLI: `set create` endet dann mit Exit 2, und der Agent nimmt `--raw` oder `--no-raw`; MCP und REST: `raw`). Ohne Vorgänger ist es `false`. Danach ändert es sich nicht mehr. Das Set trägt es als `raw` (`GET /candidate-sets/{id}`, im offenen Feedback die Gruppe des Sets), `kiste show <projekt/set>` und die Entscheidung in `kiste feedback` als Zeile `Raw:`, MCP `list_versions` und `list_open_feedback` als `raw: true`; die Web-UI zeigt im Kopf des Sets „Rohmaterial“.

**Ablauf.** Beispiel: vier Rohaufnahmen von je 2 s, aus denen der Agent das Motorgeräusch schneidet.

```bash
kiste set create space-boys "Motor, Aufnahmen" --raw --target space-boys/motor \
  --description "Rohaufnahmen fürs Motorgeräusch im Hangar, je 2 s; Auswahl nach Messwerten"
kiste set add space-boys/motor-aufnahmen out/motor-*.wav
# Aufnahme #1 auf 0,5 s schneiden (motor.ogg), dann als Version des Ziels hochladen:
kiste push motor.ogg --asset space-boys/motor --note "aus Aufnahme #1, geschnitten" \
  --provenance '{"tool": "ffmpeg", "sources": ["space-boys/motor-aufnahmen#1"]}'
kiste set built space-boys/motor-aufnahmen 1
# Built: candidate #1 of space-boys/motor-aufnahmen is space-boys/motor version 3.
# Next, mark it as your favorite to make it the pick: kiste set favorite space-boys/motor-aufnahmen 1
# Web UI: https://kiste.example.org/p/space-boys/sets/motor-aufnahmen
kiste set favorite space-boys/motor-aufnahmen 1
```

1. Das Set mit `--raw` anlegen, mit `--target`, wenn das Asset schon existiert, und die Kandidaten hinzufügen.
2. Aus dem Kandidaten, den der Agent nimmt, das Asset bauen und als **Version des Ziels** hochladen, mit `sources: ["<projekt>/<set>#<n>"]` in der Herkunft (`kiste push --asset`, MCP `upload_version`). Wie jeder Upload wird sie die aktuelle Version. Gibt es das Ziel noch nicht, legt der Agent es mit diesem Upload an (`kiste push --new`, MCP `create_asset`) und nennt es im nächsten Schritt mit `--asset`.
3. Melden, aus welchem Kandidaten die Version gebaut ist: `kiste set built <projekt/set> <n>` (MCP: `set_built {"set": "space-boys/motor-aufnahmen", "number": 1}`, REST: `PUT /candidate-sets/{id}/built` mit `{"number": 1}`). Ohne `--version` gilt die aktuelle Version des Ziels, also die gerade hochgeladene.
4. Den Favoriten setzen. Seine gebaute Version wird die aktuelle des Ziels; Kiste legt keine weitere an. Ein Kandidat ohne gemeldete Version kann nicht Favorit werden (422 `not_built`). Ohne Favorit ist das Set wie jedes andere eine Frage an den Menschen (11.2).

**`set built` im Einzelnen** (Scope `write`, mit `Idempotency-Key`):

- **Nur Agenten-Tokens** (sonst 403 `agent_only`, auch mit dem Admin-Token) und **nur in Rohmaterial-Sets** (sonst 409 `set_not_raw`; in einem normalen Set wird der Favorit selbst die Version im Ziel). Ein archiviertes Set ergibt 409 `set_archived`, ein unbekannter Kandidat 422 `invalid`. Anders als Favorit und Kandidaten geht es **auch nach einer Entscheidung**.
- **Ziel:** Hat das Set eines, fehlt `--asset` (MCP und REST: `asset`) oder nennt genau dieses (sonst 422 `target_mismatch`). Hat es keins, ist `--asset` nötig: ein Asset der Art `asset` im Projekt des Sets, nicht archiviert (sonst 422 `invalid`; eines, das das Token nicht sehen darf, gilt als unbekannt). Es wird das Ziel des Sets. 409 `target_archived` und `target_moved` wie beim Favoriten.
- **Version:** `--version <v>` (MCP und REST: `version`) nennt eine Version des Ziels, ohne Angabe gilt die aktuelle. Eine Nummer, die das Ziel nicht hat, ergibt 422 `invalid`.
- **Eine Version gehört höchstens einem Kandidaten.** Hatte sie ein anderer Kandidat desselben Sets, verliert er sie (etwa wenn der Agent erst die falsche Nummer gemeldet hat). Gehört sie einem Kandidaten eines anderen Sets, ergibt es 409 `version_taken`: die gebaute Version hochladen und melden oder die richtige mit `--version` nennen.
- **Reine Buchführung:** Favorit, Wahl, Entscheidung, die aktuelle Version des Ziels und ein offener Thread „Gewählt …“ bleiben, wie sie sind.
- **Antwort:** REST `{set, number, version, isPick}` (`set` ist das Set mit `target`), MCP `{set, number, target: {ref, version, url}, isPick, url}`. `isPick` sagt, ob der Kandidat die Wahl des Sets ist: `false` bei einem Set mit Wahl heißt, ein Mensch hat inzwischen einen anderen Kandidaten genommen. Vor dem ersten Favoriten hat das Set keine Wahl, und `isPick` ist ebenfalls `false`; dann folgt der Favorit. Die Ausgabe der CLI nennt Ziel und Version und sagt es, wenn ein Mensch anders gewählt hat.

**Nimmt ein Mensch einen Kandidaten** („Nehmen“ auf der Seite des Sets):

- Einen **gebauten** (mit Version im Ziel, `targetVersion`): Wie in jedem Set wird seine Version die aktuelle des Ziels.
- Einen **nicht gebauten:** Er wird nur die Wahl. Kiste kopiert nichts, legt kein Ziel an, die aktuelle Version des Ziels bleibt, und nichts wird freigegeben. Am Kandidaten entsteht ein offener Thread, Autor ist der Mensch: `Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version.`, ohne Favoriten `Gewählt: #3. Bau daraus eine neue Version.` „Passt“ auf einen nicht gebauten Kandidaten wirkt genauso.

Im Feedback steht dann:

```text
space-boys/motor-aufnahmen  Motor, Aufnahmen  (candidate set)
  https://kiste.example.org/p/space-boys/sets/motor-aufnahmen
  Decision: picked #3 (your favorite was #1), by @rainer, 2026-11-12 09:40 UTC
    Pick: #3 (not built yet)
    Raw: build a new version of space-boys/motor from #3, push it, report it with kiste set built space-boys/motor-aufnahmen 3, then resolve the thread
  Thread 01a1e3f0-5b2c-7000-8c41-2e9d6f0a1b37  candidate #3  (yours)  open since 2026-11-12 09:40 UTC
    https://kiste.example.org/p/space-boys/sets/motor-aufnahmen?c=3
    @rainer, 2026-11-12 09:40 UTC:
      Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version.
```

Ohne Ziel heißt die Zeile `Raw: build the asset from #3, …` und nennt `--asset <project/asset>`. Bei jeder anderen Entscheidung über ein Rohmaterial-Set (gebaute Wahl, „Keiner passt“) steht nur `Raw: yes, you build the target's versions from the candidates (kiste set built)`. Mit `--json` und über REST ist `decision.pick` dann `{"number": 3, "ref": "space-boys/motor", "version": null, "url": null}` (ohne Ziel auch `"ref": null`); MCP `list_open_feedback` nennt `"pick": {"number": 3, "ref": "space-boys/motor", "built": false}` (ohne Ziel fehlt `ref`).

**Der Agent baut die Wahl nach:**

1. Prüfen, ob der Thread noch offen ist: `kiste show space-boys/motor-aufnahmen --json` listet die offenen Kommentare, MCP `list_comments` mit `asset` (das Set), `version` (die Nummer) und `state: "open"`. Ist er erledigt, hat der Mensch inzwischen anders gewählt; dann nichts bauen.
2. Aus dem Kandidaten bauen und als Version des Ziels hochladen (`sources: ["space-boys/motor-aufnahmen#3"]`); sie wird die aktuelle.
3. `kiste set built space-boys/motor-aufnahmen 3`. Damit ist die Wahl gebaut, und `decision.pick.version` nennt ihre Version. `isPick: false` hieße, der Mensch hat inzwischen wieder anders gewählt.
4. Den Thread mit `kiste comment --resolve <id>` erledigen (MCP `resolve_comment`), ohne `--fixed-in`: Die neue Version gehört zum Ziel, nicht zum Set. `set built` erledigt ihn nicht. Einen Favoriten setzt der Agent danach nicht mehr, das Set ist entschieden (409 `set_decided`).

**„Keiner passt“** mit einer nicht gebauten Wahl verwirft die Version des Favoriten im Ziel, wenn es eine gibt; sonst wird nichts verworfen. Der Agent antwortet wie immer mit einem Folge-Set (11.4), das `raw` von seinem Vorgänger erbt.

**Sets aus der Zeit davor.** Hatte ein Agent vor ADR 0021 aus einem Kandidaten schon ein Asset gebaut und den Kandidaten in `sources` genannt, und war das Set noch ohne Favorit und ohne Entscheidung, hat Migration 0030 es einmal nachgetragen: Es ist jetzt ein Rohmaterial-Set mit Ziel, gebauter Version, Favorit und Wahl, ohne Entscheidung (Abschnitt 6). Der ganze Ablauf mit allen Befehlen steht in Beispiel 14.3.

### 11.6 Ein entschiedenes Set

Ein Set mit Entscheidung (auch einer aus der Zeit vor ADR 0020: Ein „Neuer Lauf“ gilt seit Migration 0028 als `none`) nimmt **weder Favorit noch Kandidaten** an: `kiste set favorite`, `kiste set add`, MCP `set_favorite`, `add_candidates` und `POST /assets/{id}/versions` am Set ergeben 409 `set_decided` (bei einer Upload-URL von `add_candidates` erst beim Einlösen mit `curl`). Für weitere Varianten legt der Agent ein Folge-Set mit `derivedFrom` an. Gebaute Versionen meldet er in einem Rohmaterial-Set weiter mit `set built` (11.5).

## 12. Idempotenz und Wiederholen

Agenten laden oft über wacklige Verbindungen hoch. Geht die Antwort verloren, nachdem der Server angelegt hat, würde eine Wiederholung ein zweites Asset oder eine zweite Version anlegen. Dagegen gibt es den Header `Idempotency-Key` (ADR [0011](decisions/0011-idempotenz-und-robustheit.md)):

- Er gilt für `POST /projects`, `POST /assets`, `POST /assets/{id}/versions`, das Anlegen von Kandidaten-Sets, `POST /candidate-sets/{id}/candidates`, `POST /candidate-sets/{id}/promote`, `PUT /candidate-sets/{id}/favorite`, `PUT /candidate-sets/{id}/built`, `PUT /candidate-sets/{id}/decision` und `POST /upload-intents`. Wert: 1 bis 255 sichtbare ASCII-Zeichen ohne Leerzeichen; üblich ist eine zufällige Kennung je Vorgang (z. B. eine UUID).
- Derselbe Schlüssel, dasselbe Token, dieselbe Route und dieselbe Anfrage ergeben **die gespeicherte Antwort der ersten** statt einer neuen Anlage (24 Stunden lang, Header `Idempotent-Replayed: true`). Ein anderes Token desselben Agenten ist ein anderer Akteur.
- Derselbe Schlüssel mit anderer Anfrage: 422 `idempotency_key_reused` (nichts wird angelegt). Läuft die erste Anfrage noch: 409 `idempotency_in_progress` (später mit demselben Schlüssel wiederholen). Gespeichert werden nur Erfolge; nach einem Fehler ist der Schlüssel wieder frei. Eine Wiederholung prüft Scope und Rolle neu: Hat das Token die Rolle inzwischen verloren, kommt 403 statt der gespeicherten Antwort. Im Audit-Log zählt eine Wiederholung nicht doppelt.

**CLI:** `project create`, `push`, `set create`, `set add`, `set favorite`, `set built` und `set promote` schicken je Aufruf einen zufälligen Schlüssel und wiederholen nach vorübergehenden Fehlern mit demselben. Scheitert ein Lauf ohne Antwort (Netz, 502/503/504, Strg+C, Zeitüberschreitung), nennt die Meldung den Schlüssel:

```bash
kiste push anker.png --new space-boys --idempotency-key 0f8c4c4e-2f0b-4b52-9a59-5f6d2d1b7e10
```

Derselbe Befehl mit demselben Schlüssel (Dateien und Reihenfolge unverändert) legt nichts doppelt an: Er bekommt die gespeicherte Antwort bzw. legt nur an, was noch fehlt (`set add` leitet je Stapel von 100 einen eigenen Schlüssel `<schlüssel>-<n>` ab). Bei `set add` darf der Schlüssel höchstens 249 Zeichen lang sein.

**MCP:** `create_project`, `create_asset`, `create_candidate_set`, `set_favorite`, `set_built`, `upload_version` und `add_candidates` nehmen `idempotencyKey` (höchstens 200 Zeichen). Kiste führt ihn je Werkzeug (`<werkzeug>:<schlüssel>`): Derselbe Schlüssel in zwei Werkzeugen sind zwei Vorgänge. Bei `add_candidates` bekommt der Agent mit demselben Schlüssel und derselben Liste dieselben URLs zurück (bis eine abgelaufen ist: dann 410 `intent_expired`, und ein neuer Schlüssel legt eine neue an).

**Ohne Schlüssel** sind Kommentare, Erledigen, Status und das Ändern von Beschreibung und Tags (`add_comment`, `resolve_comment`, `set_status`, `update_asset`, in der CLI `comment`, `status` und `update`). Nach einem Fehler ohne Antwort:

- **`set_status`, `resolve_comment`, `update_asset`:** einfach wiederholen. Derselbe Status ändert nichts, dieselben Tags und dieselbe Beschreibung ergeben denselben Stand, und ein schon erledigter Thread wird ohne Fehler noch einmal erledigt (Wer, Wann und Version werden überschrieben). Hat inzwischen ein Mensch entschieden, vorher mit `list_versions` den Status ansehen: Ein wiederholtes `set_status` würde ihn überschreiben.
- **`add_comment`:** vor dem Wiederholen nachsehen, ob der Kommentar angekommen ist: `list_comments` mit `asset` (und `version`) zeigt auch einen eigenen Wurzelkommentar sofort, mit Autor und ganzem Text (`list_open_feedback` nennt ihn erst, wenn jemand anderes geantwortet hat). In der CLI liefert `kiste show <projekt/asset> --json` alle offenen Kommentare mit Autor (REST: `GET /api/v1/assets/{id}/comments`).

## 13. Fehler im Überblick

Die Meldungen des Servers sind Deutsch; der Code ist maßgeblich.

| HTTP | Code | Bedeutung und Abhilfe |
|---|---|---|
| 400 | `validation_failed` | Die Eingabe wurde abgelehnt, auch wegen eines unbekannten Feldes (Abschnitt 15); `details` nennt die Felder. |
| 401 | `unauthorized` | Token unbekannt, widerrufen, abgelaufen oder Benutzer deaktiviert (immer dieselbe Antwort). Neues Token holen. |
| 403 | `insufficient_scope` | Dem Token fehlt `read`, `write` oder `comment`. Ein Mensch stellt ein Token mit dem Scope aus. |
| 403 | `insufficient_role` | Die Rolle im Projekt reicht nicht. `details` nennt `required` (die nötige Rolle) und `role` (die wirksame); `limitedBy: "token"` heißt, erst die Obergrenze eines API-Tokens (Bearbeiter) begrenzt, etwa bei Projektverwaltung, Verschieben oder Moderation. Kommt auch beim Hochladen, wenn das Token nirgends Bearbeiter ist. Wiederholen hilft nicht: Ein Projekt-Admin vergibt eine höhere Rolle, oder ein Mensch erledigt es in der Web-UI. |
| 403 | `token_not_allowed` | Die Route ist nichts für dieses API-Token, auch nicht für das eines Admins: Mitglieder, Einladungen, Konten, Agenten, Tokens, Gast-Links, das Audit-Log gehen nie mit einem Token; Projekte anlegen nur mit einem Agenten-Token für alle Projekte. Ein Mensch erledigt das in der Web-UI (oder stellt ein solches Token aus). (Das Admin-Token bekommt bei Gast-Links 403 `forbidden`.) |
| 403 | `admin_required` | Nur für globale Admins (z. B. Projekte per Anmeldung anlegen, den Slug eines Projekts ändern, das Audit-Log lesen). |
| 403 | `route_not_registered` | Die Route fehlt in der Zugriffstabelle des Servers und ist deshalb für alle gesperrt: ein Fehler in Kiste, einem Menschen melden. |
| 403 | `api_token_required` | Das Admin-Token an `/mcp`. Ein Agenten- oder persönliches Token nehmen. (An `feedback` ergibt es 403 `forbidden`: Offenes Feedback gibt es nur für Benutzer.) |
| 403 | `agent_status_forbidden` | Ein Agent wollte `approved` oder `rejected` setzen oder den Status einer Version ändern, die ein Mensch freigegeben oder verworfen hat (Abschnitt 5). Stattdessen eine neue Version hochladen. |
| 403 | `agent_only` | Ein Favorit oder `set built` mit dem Token eines Menschen oder dem Admin-Token; nur Agenten-Tokens setzen einen Favoriten oder melden gebaute Versionen (Abschnitt 11). |
| 403 | `agent_decision_forbidden` | Ein Agent wollte über ein Set entscheiden (`PUT /candidate-sets/{id}/decision`); das tut nur ein Mensch. Stattdessen den Favoriten setzen. |
| 403 | `url_used`, `url_expired`, `issuer_not_authorized` | vorsignierte URL, siehe Abschnitt 3 |
| 404 | `not_found` | Gibt es nicht **oder** liegt in einem Projekt, das das Token nicht benutzen darf oder in dem der Mensch eines persönlichen Tokens kein Mitglied ist (beides antwortet absichtlich gleich). Referenz `projekt/asset` prüfen; `kiste whoami` nennt die erreichbaren Projekte. Fehlt das Projekt dort, hilft kein Wiederholen: Bei einem Agenten-Token stellt ein globaler Admin ein Token für das Projekt aus, bei einem persönlichen Token trägt ein Projekt-Admin den Menschen ein. |
| 409 | `idempotency_in_progress` | Dieselbe Anfrage läuft noch; später wiederholen. |
| 409 | `slug_taken` | Ein Agent legt ein Projekt an, dessen Slug (angegeben oder aus dem Namen) schon vergeben ist; nichts wurde angelegt. `details.project` nennt das vorhandene Projekt (`id`, `slug`, `name`): darin weiterarbeiten oder einen anderen Slug wählen. Menschen bekommen in der Web-UI stattdessen einen freien Slug mit angehängter Zahl. |
| 409 | `already_rejected` | Die Version ist schon mit einer anderen Begründung verworfen; nichts geändert. `details` nennt `reason`, `by` und `at` (Abschnitt 5). |
| 409 | `set_archived`, `target_archived` | Behalten, Favorit oder `set built` aus einem archivierten Set oder in ein archiviertes Ziel; nichts wurde angelegt. Ein Mensch stellt es in der Web-UI wieder her. |
| 409 | `set_decided` | Das Set ist entschieden: kein Favorit und keine Kandidaten mehr. Ein Folge-Set mit `--derived-from` anlegen (Abschnitt 11.6). In einem Rohmaterial-Set meldet der Agent gebaute Versionen weiter mit `set built`, ohne Favorit. |
| 409 | `target_moved` | Das Ziel des Sets liegt inzwischen in einem anderen Projekt; nichts wurde angelegt. Ein Mensch verschiebt es zurück, oder der Agent legt ein neues Set mit `--target` an. |
| 409 | `set_not_raw` | `set built` an einem Set, das kein Rohmaterial-Set ist. Dort wird der Favorit selbst die Version im Ziel; stattdessen `set favorite` (Abschnitt 11.5). |
| 409 | `version_taken` | `set built` mit einer Version, die schon einem Kandidaten eines anderen Sets gehört; nichts geändert. Die gebaute Version hochladen und melden oder die richtige mit `--version` nennen (Abschnitt 11.5). |
| 413 | `too_large` | Datei über `KISTE_MAX_UPLOAD_BYTES`. |
| 422 | `idempotency_key_reused` | Der Schlüssel gehört zu einer anderen Anfrage. Neuer Schlüssel für einen neuen Vorgang. |
| 422 | `fixed_in_before_comment` | Die behebende Version (`--fixed-in`, `version`) ist älter als die kommentierte. Die kommentierte oder eine spätere nennen. |
| 422 | `anchor_invalid` | Der Anker passt nicht zum Dateityp der Version, liegt außerhalb des Bereichs, ist größer als 2 KiB oder hängt an einer Antwort; die Meldung sagt, was (Abschnitt 10). |
| 422 | `not_built` | Favorit eines Kandidaten in einem Rohmaterial-Set, für den noch keine gebaute Version gemeldet ist. Erst die gebaute Version ins Ziel hochladen und mit `set built` melden (Abschnitt 11.5). |
| 422 | `target_mismatch` | `set built` mit einem `--asset`, das nicht das Ziel des Sets ist. `--asset` weglassen, dann gilt das Ziel (Abschnitt 11.5). |
| 422 | `invalid` | Ein Wert wurde abgelehnt, die Meldung sagt welcher: etwa ein ungültiger Tag, ein `derivedFrom`, das auf ein unbekanntes Set oder eine Kandidatennummer verweist, die es nicht gibt (sie nennt die vorhandenen Nummern, Abschnitt 11), ein `target`, das kein Asset des Projekts ist, Vorgänger mit verschiedenen Zielen oder teils mit, teils ohne `raw`, ein Favorit oder `set built` mit einer Nummer, die das Set nicht hat, `set built` mit einer Version, die das Ziel nicht hat, oder ohne `--asset` an einem Set ohne Ziel. |

Nur mit einer Anmeldung in der Web-UI oder dem Admin-Token, also nie für einen Agenten, kommen die Codes der Verwaltung: 409 `last_project_admin` („Das Projekt braucht mindestens einen Projekt-Admin; erst jemand anderen dazu machen“) und 409 `already_member` (Mitglieder), 409 `last_admin` und `self_change` (Konten), 409 `handle_taken` und 422 `handle_reserved` (neuer Agent, Ersteinrichtung, Einladung annehmen), 422 `password_too_short` und `password_too_long` (neue Passwörter haben 12 bis 1000 Zeichen), 404 `link_invalid` (Einladungs- oder Reset-Link unbekannt, benutzt, abgelaufen oder widerrufen, immer dieselbe Antwort), 409 `account_disabled` (Reset-Link für ein deaktiviertes Konto) und 409 `setup_required` (Einladung vor der Ersteinrichtung).

**Codes der CLI.** Mit `--json` steht der Code der CLI in `error.code`. Schickte der Server einen Code, kommt er als `error.serverCode` dazu, auch wenn `code` allgemeiner ist; so lässt sich auf `insufficient_scope`, `token_not_allowed` oder `validation_failed` reagieren, ohne den Text zu lesen:

```json
{"error": {"code": "forbidden", "message": "Not allowed (HTTP 403): Dem Token fehlt der Scope „comment“", "serverCode": "insufficient_scope"}}
```

`serverCode` fehlt bei Fehlern, die die CLI selbst erkennt (`usage`, `not_logged_in`, `network`, `timeout` …); Menschen sehen ihn nicht. `code` selbst nimmt den Code des Servers nur für `agent_status_forbidden`, `insufficient_role`, `already_rejected`, `fixed_in_before_comment`, `set_archived`, `target_archived`, `idempotency_in_progress`, `idempotency_key_reused` und bei `project create` `slug_taken` weiter (und erklärt sie auf Englisch; `slug_taken` nennt das vorhandene Projekt, mit `--json` zusätzlich als `error.details.project` mit `id`, `slug` und `name`). Sonst sind die wichtigsten:

| Code | Wann |
|---|---|
| `usage` | falscher Befehl, falsche Option oder falsches Argument (Exit 2, vor jedem Request; ebenso ein 422 `invalid` des Servers bei `set create --derived-from` oder `--target` und ein 422 `invalid` oder `target_mismatch` bei `set built`, Abschnitt 11) |
| `not_logged_in` | kein Server oder kein Token: `kiste login` oder `KISTE_SERVER` und `KISTE_TOKEN` setzen (oft der erste Fehler) |
| `unauthorized` | der Server lehnt das Token ab (401) |
| `forbidden` | jedes andere 403, der Satz des Servers steht in `message`; `serverCode` nennt den Code des Servers (z. B. `insufficient_scope`) |
| `not_found` | 404 |
| `server`, `network`, `timeout`, `cancelled` | übrige HTTP-Fehler, keine Verbindung, Zeitüberschreitung (30 s je Anfrage, Uploads ohne Frist), Strg+C |
| `config` | Konfigurationsdatei nicht lesbar, nicht schreibbar oder kaputt |
| `candidate_set`, `not_a_candidate_set`, `no_version` | `push` an ein Set; `set add`, `set favorite`, `set built` und `set promote` an einem Asset; keine aktuelle Version (`--version` angeben) |
| `no_image_size` | `comment --at` in Pixeln, aber die Bildgröße der Version steht noch nicht in den Metadaten (der Job läuft nach dem Upload); später noch einmal |
| `exists`, `file`, `hash_mismatch`, `invalid_name` | `pull`: Zieldatei da (`--force`), Datei nicht schreibbar, SHA-256 weicht ab, unbrauchbarer Dateiname |
| `internal` | unerwarteter Fehler |

Bei MCP steht der Code des Servers immer im Fehlertext.

## 14. Beispielabläufe

Die Befehle und Ausgaben stammen aus einem Probelauf gegen einen echten Server (Namen und Texte angepasst, `https://kiste.example.org` ist die eigene Adresse). Annahmen: Projekt `space-boys`, Agent `comfy-bot`, `blender-bot` bzw. `sound-bot` mit einem Token mit `read`, `write` und `comment`.

### 14.1 ComfyUI: viele Seeds als Kandidaten-Set, Favorit, Entscheidung, Feedback, neue Version, „Keiner passt“

**1. Der Agent legt einen Lauf als Kandidaten-Set ab.** ComfyUI hat 41 Bilder mit verschiedenen Seeds nach `out/` geschrieben. Das Set gehört zum Asset `space-boys/anker` (dem Ziel, Abschnitt 11.1), trägt die gemeinsame Herkunft, und jeder Kandidat bringt seine eigene mit. Die PNG-Metadaten (Prompt, Seed aus ComfyUI) liest der Server selbst; `herkunft.jsonl` ergänzt, was nicht in der Datei steht. Je Zeile ein Objekt mit `file` (der Pfad wie auf der Kommandozeile) und der Herkunft der Datei (Auszug; ein 64-Bit-Seed gehört als Text hinein):

```jsonl
{"file": "out/anker_00001.png", "seed": 101, "prompt": "ein rostiger Anker"}
{"file": "out/anker_00002.png", "seed": 102, "prompt": "ein rostiger Anker"}
{"file": "out/anker_00004.png", "seed": "18446744073709551615", "prompt": "ein rostiger Anker"}
```

```bash
kiste set create space-boys "Anker, Lauf 1" --target space-boys/anker \
  --description "Anker fürs Hafen-Level, Seitenansicht" --tag typ/anker \
  --provenance '{"tool": "comfyui", "workflow": "anker-v3.json"}'
# Created candidate set space-boys/anker-lauf-1
# Web UI: https://kiste.example.org/p/space-boys/sets/anker-lauf-1
# Description: Anker fürs Hafen-Level, Seitenansicht
# Tags: typ/anker
# Target: space-boys/anker
# Add candidates with: kiste set add space-boys/anker-lauf-1 <files…>
kiste set add space-boys/anker-lauf-1 out/anker_*.png --provenance-from herkunft.jsonl
# Added 41 candidates to space-boys/anker-lauf-1.
# Web UI: https://kiste.example.org/p/space-boys/sets/anker-lauf-1
# (dazu eine Tabelle: Nummer, Datei, Größe je Kandidat)
```

Gibt es das Asset noch nicht, fällt `--target` weg: Der erste Favorit legt es dann an, benannt nach dem Set ohne Laufangabe („Anker“). Mit MCP (verkürzt: der Aufruf von `add_candidates` zeigt 2 der 41 Dateien, und es folgt ein `curl` je URL):

```text
create_candidate_set {"project": "space-boys", "name": "Anker, Lauf 1", "target": "space-boys/anker",
                      "description": "Anker fürs Hafen-Level, Seitenansicht", "tags": ["typ/anker"],
                      "provenance": {"tool": "comfyui", "workflow": "anker-v3.json"},
                      "idempotencyKey": "run-2026-11-04-a"}          → ref "space-boys/anker-lauf-1", target
add_candidates       {"set": "space-boys/anker-lauf-1", "idempotencyKey": "run-2026-11-04-a",
                      "candidates": [{"path": "anker_00001.png", "mime": "image/png",
                                      "provenance": {"seed": 101, "prompt": "ein rostiger Anker"}},
                                     {"path": "anker_00002.png", "mime": "image/png",
                                      "provenance": {"seed": 102, "prompt": "ein rostiger Anker"}}]}
                                                                               → je Datei eine url
curl -sS --fail-with-body -T out/anker_00001.png "<url 1>"                      # je Datei, nur einmal pro URL
curl -sS --fail-with-body -T out/anker_00002.png "<url 2>"
```

Bei mehr als 100 Dateien teilt die CLI selbst in Stapel; bei MCP ruft der Agent `add_candidates` je 100 Dateien auf (mit je eigenem `idempotencyKey`).

**2. Der Agent setzt seinen Favoriten und arbeitet weiter.** Er hält #2 für den besten Kandidaten. Der Anker hatte drei Versionen; #2 wird die vierte und die aktuelle (Abschnitt 11.2):

```bash
kiste set favorite space-boys/anker-lauf-1 2
# Favorite of space-boys/anker-lauf-1: candidate #2.
# It is now space-boys/anker version 4, the current version (draft).
# Web UI: https://kiste.example.org/p/space-boys/a/anker?v=4
# Keep working with: kiste pull space-boys/anker
kiste pull space-boys/anker                    # weiter mit dem Favoriten, etwa als Vorlage für die Textur
```

Mit MCP: `set_favorite {"set": "space-boys/anker-lauf-1", "number": 2}` und danach `get_download_url {"asset": "space-boys/anker"}`. Auf einen Menschen wartet der Agent nicht.

**3. Ein Mensch sieht sich das Set an** (Web-UI, der Link steht in den Ausgaben: `https://kiste.example.org/p/space-boys/sets/anker-lauf-1`), oft erst später. Ihm gefällt #4 besser; er nimmt #4 („Nehmen“, `PUT /candidate-sets/{id}/decision` mit `{"kind": "picked", "number": 4, "makeCurrent": true}`). #4 wird Version 5 des Ankers und die aktuelle, und am Kandidaten #4 entsteht der Thread „Gewählt: #4 statt deines Favoriten #2.“ Dazu kommentiert er Version 5: „Rost zu orange, bitte mehr Blau. @comfy-bot“. (Hätte er den Favoriten mit „Passt“ bestätigt, `makeCurrent: false`, bliebe Version 4 aktuell, und es gäbe keinen Thread.)

**4. Der Agent liest das Feedback.**

```bash
kiste feedback
```

```text
Open feedback: 2 groups.

space-boys/anker-lauf-1  Anker, Lauf 1  (candidate set)
  https://kiste.example.org/p/space-boys/sets/anker-lauf-1
  Decision: picked #4 (your favorite was #2), by @rainer, 2026-11-04 10:12 UTC
    Pick: space-boys/anker v5  https://kiste.example.org/p/space-boys/a/anker?v=5
  Thread 01a1d6e2-4c0b-7000-8a51-0f6a2b7c9d11  candidate #4  (yours)  open since 2026-11-04 10:12 UTC
    https://kiste.example.org/p/space-boys/sets/anker-lauf-1?c=4
    @rainer, 2026-11-04 10:12 UTC:
      Gewählt: #4 statt deines Favoriten #2.

space-boys/anker  Anker  (asset, v5, draft)
  https://kiste.example.org/p/space-boys/a/anker
  Thread 01a1d6e9-1f3a-7000-9b2c-3d4e5f6a7b8c  v5  (yours, you are mentioned)  open since 2026-11-04 10:13 UTC
    https://kiste.example.org/p/space-boys/a/anker?v=5
    @rainer, 2026-11-04 10:13 UTC:
      Rost zu orange, bitte mehr Blau. @comfy-bot

Next call: kiste feedback --since 2026-11-04T10:13:41.205Z
```

Die Entscheidung sagt, was gilt (#4 statt des Favoriten #2, jetzt Version 5); die Threads sind der Auftrag. Seine Ref `space-boys/anker` bleibt gültig und zeigt jetzt auf die Wahl des Menschen.

Favorit, Wahl, Ziel und die Kandidaten mit Seed und ihrer Version im Ziel listet bei MCP `list_versions` (seitenweise, Abschnitt 4.1). Die CLI zeigt mit `kiste show space-boys/anker-lauf-1` die Kandidaten (Nummer, Datei, Größe) und die Zeilen `Target:`, `Favorite:`, `Pick:` und `Decision:`.

```text
list_versions {"asset": "space-boys/anker-lauf-1", "limit": 3}
→ {"asset": "space-boys/anker-lauf-1", "kind": "candidate_set", "currentVersion": 41,
   "counts": {"total": 41, "kept": 0},
   "url": "https://kiste.example.org/p/space-boys/sets/anker-lauf-1", "favorite": 2, "pick": 4,
   "target": {"ref": "space-boys/anker", "version": 5, "url": "https://kiste.example.org/p/space-boys/a/anker?v=5"},
   "decision": {"kind": "picked", "by": "rainer", "at": "2026-11-04T10:12:07.311Z"},
   "prompt": "ein rostiger Anker",
   "items": [{"number": 1, "seed": 101, "thumbnail": true, "url": "…?c=1"},
             {"number": 2, "seed": 102, "thumbnail": true, "targetVersion": 4, "url": "…?c=2"},
             {"number": 3, "seed": 103, "thumbnail": true, "url": "…?c=3"}],
   "nextCursor": "3"}
list_versions {"asset": "space-boys/anker-lauf-1", "limit": 3, "cursor": "3"}    # nächste Seite, bis nextCursor fehlt
```

**5. Der Agent zieht nach**, liefert die nächste Version und erledigt beide Threads:

```bash
kiste push anker-v6.png --asset space-boys/anker --note "aus #4: mehr Blau, Rost nur noch an den Kanten" \
  --provenance '{"tool": "comfyui", "seed": 7, "prompt": "ein rostiger Anker, mehr Blau", "sources": ["space-boys/anker@5"]}'
# Pushed anker-v6.png to space-boys/anker as version 6 (237 B)
# Web UI: https://kiste.example.org/p/space-boys/a/anker
kiste comment --resolve 01a1d6e2-4c0b-7000-8a51-0f6a2b7c9d11              # Thread zur Wahl, am Kandidaten
kiste comment --reply 01a1d6e9-1f3a-7000-9b2c-3d4e5f6a7b8c "Mache ich: v6 hat mehr Blau"
kiste comment --resolve 01a1d6e9-1f3a-7000-9b2c-3d4e5f6a7b8c --fixed-in 6
kiste status space-boys/anker review --reason "bitte prüfen"
```

Mit MCP: `upload_version` (`asset`, `path`, `mime`, `note`, `provenance`) und `curl -sS --fail-with-body -T anker-v6.png "<url>"`, dann `resolve_comment` (`commentId`, ohne `version`: der Thread hängt am Kandidaten, Version 6 gehört zum Ziel) für den Thread zur Wahl, `add_comment` (`asset`, `body`, `parentId` = die Thread-ID) und `resolve_comment` für den Kommentar und `set_status` (`asset`, `status`: `review`).

**6. Der nächste Abruf** mit `--since` des letzten zeigt nur Neues; die Entscheidung `picked` kam einmal und kommt nicht wieder:

```bash
kiste feedback --since 2026-11-04T10:13:41.205Z
# Open feedback, changed since 2026-11-04 10:13 UTC: nothing.
# Next call: kiste feedback --since 2026-11-04T10:20:09.617Z
```

**7. Ein Lauf, der nichts taugt: „Keiner passt“.** Für den Kompass legt der Agent wieder einen Lauf ab (`space-boys/kompass-lauf-1`, vier Bilder, Befehle wie in Schritt 1, ohne `--target`) und setzt #3 als Favoriten; das legt das Asset `space-boys/kompass` mit #3 als Version 1 an. Der Mensch findet keinen Kandidaten brauchbar und entscheidet „Keiner passt“: Grund *Stil*, Notiz „Zu realistisch. Gewünscht ist flach schattiert, wie die übrigen Schiffsteile.“ Der Agent liest es (Abschnitt 11.4):

```bash
kiste feedback --since 2026-11-04T10:20:09.617Z
```

```text
Open feedback, changed since 2026-11-04 10:20 UTC: 2 groups.

space-boys/kompass-lauf-1  Kompass, Lauf 1  (candidate set)
  https://kiste.example.org/p/space-boys/sets/kompass-lauf-1
  Decision: none fits, by @rainer, 2026-11-04 10:31 UTC
    Rejected: space-boys/kompass v1 (candidate #3)  https://kiste.example.org/p/space-boys/a/kompass?v=1
    Reasons: style
    Note:
      Zu realistisch. Gewünscht ist flach schattiert, wie die übrigen Schiffsteile.

space-boys/kompass  Kompass  (asset, v1, rejected)
  https://kiste.example.org/p/space-boys/a/kompass
  Rejected v1 by @rainer, 2026-11-04 10:31 UTC: Zu realistisch. Gewünscht ist flach schattiert, wie die übrigen Schiffsteile.
    https://kiste.example.org/p/space-boys/a/kompass?v=1

Next call: kiste feedback --since 2026-11-04T10:31:39.671Z
```

Der Agent antwortet mit einem neuen Lauf, der aus dem Kandidaten folgt, der der Richtung am nächsten kam (#3), und ändert den Workflow. Das Folge-Set erbt das Ziel:

```bash
kiste set create space-boys "Kompass, Lauf 2" --derived-from 'space-boys/kompass-lauf-1#3' \
  --description "Kompassrose, flach schattiert" \
  --provenance '{"tool": "comfyui", "workflow": "kompass-v2.json"}'
# Created candidate set space-boys/kompass-lauf-2
# Web UI: https://kiste.example.org/p/space-boys/sets/kompass-lauf-2
# Description: Kompassrose, flach schattiert
# Derived from: space-boys/kompass-lauf-1#3 (Kompass, Lauf 1)
# Target: space-boys/kompass
# Add candidates with: kiste set add space-boys/kompass-lauf-2 <files…>
```

Mit MCP: `create_candidate_set` mit `"derivedFrom": [{"ref": "space-boys/kompass-lauf-1", "number": 3}]`, dann `add_candidates` wie in Schritt 1 und `set_favorite` für den neuen Favoriten. Danach zeigt `kiste feedback` für `kompass-lauf-1` keine Entscheidung mehr, und mit dem Favoriten des neuen Laufs als Version 2 des Kompasses ist auch die Verwerfung erledigt. An `kompass-lauf-1` nimmt Kiste keine Kandidaten und keinen Favoriten mehr an (409 `set_decided`, Abschnitt 11.6).

### 14.2 Blender: `.blend` mit `preview-glb` und Thumbnail, 3D-Viewer mit Maßen, Verwerfen mit Begründung, neue Version, Punkt am Modell

**1. Der Agent erzeugt Vorschau und Thumbnails lokal.** Kiste führt Blender nicht aus (ein Blender-Worker ist für M6 geplant); der Agent liefert die abgeleiteten Dateien selbst. Der Rumpf besteht aus zwei Objekten, `Hull_Fore` und `Hull_Aft`; ihre Namen stehen später in Punkten am Modell (Abschnitt 10). Beispiel, getestet mit Blender 5.2 (die Szene braucht eine Kamera):

```python
# preview.py, Aufruf: blender -b schiff.blend --python preview.py
import bpy

scene = bpy.context.scene

# 3D-Vorschau: GLB; glTF ist in Metern und Y oben. Kiste misst die Bounding Box an dieser Datei.
# Die Namen der Blender-Objekte (hier Hull_Fore und Hull_Aft) bleiben als Knotennamen erhalten (`node` in einem Punkt am Modell).
bpy.ops.export_scene.gltf(filepath="schiff.glb", export_format="GLB")

# Thumbnails: längste Kante 1024 und 256 px, aus der Kamera der Szene.
scene.render.image_settings.file_format = "PNG"
scene.render.resolution_percentage = 100
for size in (1024, 256):
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.filepath = f"//thumb-{size}.png"  # `//` heißt: neben der .blend
    bpy.ops.render.render(write_still=True)
```

**2. Der Agent lädt die `.blend` mit allen Renditions hoch** (die Hauptdatei ist die `.blend`; ihr Typ ist `model`):

```bash
kiste push schiff.blend --new space-boys --name "Schiff" \
  --rendition preview-glb=schiff.glb \
  --rendition thumb-256=thumb-256.png --rendition thumb-1024=thumb-1024.png \
  --provenance '{"tool": "blender", "blender": "5.2.2"}' --note "Rumpf, erste Fassung"
# Uploading preview-glb rendition schiff.glb (3.2 KB)…
# Uploading thumb-256 rendition thumb-256.png (24 KB)…
# Uploading thumb-1024 rendition thumb-1024.png (320 KB)…
# Uploading schiff.blend (87 KB)…
# Created space-boys/schiff from schiff.blend (87 KB), version 1
# Web UI: https://kiste.example.org/p/space-boys/a/schiff
# Renditions: preview-glb, thumb-256, thumb-1024
```

Für spätere Versionen `--asset space-boys/schiff` statt `--new …`. Mit MCP geht dasselbe in drei Schritten: `upload_rendition` für die drei Renditions, je ein `curl`, dann `upload_version` mit ihren SHA-256 in `renditions` (Abschnitt 7).

**3. Ein Mensch öffnet das Asset im 3D-Viewer.** Kiste zeigt die `preview-glb` (mit dem Hinweis, dass die Hauptdatei die `.blend` ist) samt Dreiecken und Maßen in Metern. Die Maße stehen nach dem Auslesen da (ein Hintergrund-Job, Sekunden); sie stammen aus der Vorschau, und die Web-UI sagt das („aus der Vorschau“). Zum Prüfen: `kiste --json show space-boys/schiff` enthält in `versions[0].metadata.auto.model`:

```json
{"meshes": 2, "triangles": 24, "materials": 1, "textures": 0, "animations": 0,
 "boundingBox": {"min": [-1, -0.25, -0.5], "max": [1, 0.25, 0.5], "size": [2, 0.5, 1]},
 "source": "preview-glb"}
```

Achtung, glTF-Achsen: In Blender ist der Rumpf der ersten Fassung (beide Teile zusammen) 2 × 1 × 0,5 m (x, y, z), `size` nennt 2, 0,5 und 1 (x, y oben, z). Er ist 2 m lang; die nächste Fassung soll 4 m lang sein.

**4. Der Mensch verwirft die Version mit Begründung** (Status, Verwerfen, Begründung): „Rumpf muss 4 m lang sein, ist 2 m“ (die Maße aus Schritt 3). Die Begründung steht im Statusverlauf der Version.

**5. Der Agent liest die Verwerfung:**

```bash
kiste feedback
```

```text
Open feedback: 1 group.

space-boys/schiff  Schiff  (asset, v1, rejected)
  https://kiste.example.org/p/space-boys/a/schiff
  Rejected v1 by @rainer, 2026-10-19 22:07 UTC: Rumpf muss 4 m lang sein, ist 2 m
    https://kiste.example.org/p/space-boys/a/schiff?v=1

Next call: kiste feedback --since 2026-10-19T22:07:53.941Z
```

Selbst freigeben oder verwerfen darf der Agent nicht: `kiste status space-boys/schiff approved` antwortet `agent_status_forbidden` (HTTP 403, Exit 1).

**6. Der Agent liefert eine neue Version:** Rumpf in Blender auf 4 m verlängern, `preview.py` erneut laufen lassen (die Vorschau misst jetzt `size: [4, 0.5, 1]`), dann

```bash
kiste push schiff.blend --asset space-boys/schiff --note "Rumpf auf 4 m" \
  --rendition preview-glb=schiff.glb \
  --rendition thumb-256=thumb-256.png --rendition thumb-1024=thumb-1024.png
kiste status space-boys/schiff review --reason "bitte prüfen"
```

Mit der neuen aktuellen Version ist die Verwerfung erledigt: Sie fehlt im nächsten `kiste feedback`. Die Renditions gehören zur Version; jede neue Version bringt ihre eigenen mit (sonst gibt es für sie keine Vorschau und keine Maße).

**7. Der Mensch setzt einen Punkt am Modell.** Version 2 steht in Prüfung. Der Mensch öffnet sie im 3D-Viewer, schaltet **Punkt setzen** ein (Taste `P`), klickt auf das Heck und schreibt „Heck zu schmal.“ Kiste speichert die Stelle am Kommentar: die Position in Metern, den Knoten und die Kamera (Abschnitt 10).

**8. Der Agent liest den Punkt:**

```bash
kiste feedback
```

```text
Open feedback: 1 group.

space-boys/schiff  Schiff  (asset, v2, review)
  https://kiste.example.org/p/space-boys/a/schiff
  Thread 01a15a11-1d66-7000-b71e-6c53aa28b5f8  v2  (yours)  open since 2026-10-20 16:07 UTC
    https://kiste.example.org/p/space-boys/a/schiff?v=2
    Location: node Hull_Aft · x -1.6 y 0.25 z 0.1 m (on preview-glb)
    @rainer, 2026-10-20 16:07 UTC:
      Heck zu schmal.

Next call: kiste feedback --since 2026-10-20T16:07:40.000Z
```

`Hull_Aft` ist das Objekt in Blender (`bpy.data.objects["Hull_Aft"]`). Die Position steht in glTF-Achsen: In Blender (Z oben) liegt der Punkt bei `(-1.6, -0.1, 0.25)`, auf der Oberseite des Hecks. Bei MCP liefert `list_open_feedback` die Stelle als `anchor` am Thread.

**9. Der Agent bessert nach und erledigt den Thread:** Heck in Blender verbreitern, `preview.py` erneut laufen lassen, dann

```bash
kiste push schiff.blend --asset space-boys/schiff --note "Heck breiter" \
  --rendition preview-glb=schiff.glb \
  --rendition thumb-256=thumb-256.png --rendition thumb-1024=thumb-1024.png
kiste comment --resolve 01a15a11-1d66-7000-b71e-6c53aa28b5f8 --fixed-in 3
kiste status space-boys/schiff review --reason "bitte prüfen"
```

### 14.3 Rohmaterial: Aufnahmen schneiden, gebaut melden, Favorit, ein Mensch nimmt einen anderen Kandidaten

Der Agent `sound-bot` hat für den Laserschuss der Bordkanone vier Rohaufnahmen von je 2 s; daraus schneidet er den Spielton von 0,45 s (Abschnitt 11.5). Das Asset `space-boys/laser` gibt es schon (Version 1, ein Platzhalter aus dem Synthesizer). Die Namen der MCP-Werkzeuge stehen in Klammern; Dateien gehen bei MCP wie immer mit `curl` über die URL des Werkzeugs hoch (Abschnitt 3).

**1. Der Agent legt ein Rohmaterial-Set für das Ziel an und fügt die Aufnahmen hinzu** (`create_candidate_set` mit `raw: true` und `target`, dann `add_candidates`):

```bash
kiste set create space-boys "Laser, Aufnahmen" --raw --target space-boys/laser \
  --description "Rohaufnahmen für den Laserschuss der Bordkanone, je 2 s; Auswahl nach Messwerten" \
  --tag sound/waffe
# Created candidate set space-boys/laser-aufnahmen
# Web UI: https://kiste.example.org/p/space-boys/sets/laser-aufnahmen
# Description: Rohaufnahmen für den Laserschuss der Bordkanone, je 2 s; Auswahl nach Messwerten
# Tags: sound/waffe
# Target: space-boys/laser
# Add candidates with: kiste set add space-boys/laser-aufnahmen <files…>
# Raw material: push what you build from candidate n to the target, then kiste set built space-boys/laser-aufnahmen <n> and kiste set favorite space-boys/laser-aufnahmen <n>
kiste set add space-boys/laser-aufnahmen out/laser-1.wav out/laser-2.wav out/laser-3.wav out/laser-4.wav
# Added 4 candidates to space-boys/laser-aufnahmen.
# Web UI: https://kiste.example.org/p/space-boys/sets/laser-aufnahmen
# CANDIDATE  FILE         SIZE
# #1         laser-1.wav  172 KB
# #2         laser-2.wav  172 KB
# #3         laser-3.wav  172 KB
# #4         laser-4.wav  172 KB
```

```text
create_candidate_set {"project": "space-boys", "name": "Laser, Aufnahmen", "raw": true, "target": "space-boys/laser",
                      "description": "Rohaufnahmen für den Laserschuss der Bordkanone, je 2 s; Auswahl nach Messwerten",
                      "tags": ["sound/waffe"]}                       → ref "space-boys/laser-aufnahmen", target, raw: true
add_candidates       {"set": "space-boys/laser-aufnahmen",
                      "candidates": [{"path": "laser-1.wav", "mime": "audio/wav"}, …]}   → je Datei eine url für curl
```

**2. Der Agent baut aus seiner Wahl das Asset, meldet es und setzt den Favoriten** (`upload_version`, `set_built`, `set_favorite`). Nach seinen Messwerten ist #1 die beste Aufnahme. Er schneidet sie, lädt das Ergebnis als Version des Ziels hoch und nennt dabei den Kandidaten in `sources` (Abschnitt 6):

```bash
ffmpeg -i out/laser-1.wav -ss 0.12 -t 0.45 -c:a libvorbis laser.ogg      # Schnittpunkte aus den Messwerten
kiste push laser.ogg --asset space-boys/laser --note "aus Aufnahme #1, auf 0,45 s geschnitten" \
  --provenance '{"tool": "ffmpeg", "sources": ["space-boys/laser-aufnahmen#1"]}'
# Pushed laser.ogg to space-boys/laser as version 2 (6.1 KB)
# Web UI: https://kiste.example.org/p/space-boys/a/laser
kiste set built space-boys/laser-aufnahmen 1
# Built: candidate #1 of space-boys/laser-aufnahmen is space-boys/laser version 2.
# Next, mark it as your favorite to make it the pick: kiste set favorite space-boys/laser-aufnahmen 1
# Web UI: https://kiste.example.org/p/space-boys/sets/laser-aufnahmen
kiste set favorite space-boys/laser-aufnahmen 1
# Favorite of space-boys/laser-aufnahmen: candidate #1.
# It is now space-boys/laser version 2, the current version (draft).
# Web UI: https://kiste.example.org/p/space-boys/a/laser?v=2
# Keep working with: kiste pull space-boys/laser
```

```text
upload_version {"asset": "space-boys/laser", "path": "laser.ogg", "mime": "audio/ogg",
                "note": "aus Aufnahme #1, auf 0,45 s geschnitten",
                "provenance": {"tool": "ffmpeg", "sources": ["space-boys/laser-aufnahmen#1"]}}
                                                    → url; curl -sS --fail-with-body -T laser.ogg "<url>"
set_built      {"set": "space-boys/laser-aufnahmen", "number": 1}
                                                    → target {"ref": "space-boys/laser", "version": 2, …}, isPick: false (noch keine Wahl)
set_favorite   {"set": "space-boys/laser-aufnahmen", "number": 1}
                                                    → favorite 1, pick 1, target {"ref": "space-boys/laser", "version": 2, …}
```

Kiste kopiert dabei nichts: Version 2 ist die geschnittene Datei, und der Favorit legt keine weitere Version an. Ein Set mit Favorit steht bei niemandem unter „Fragen an dich“; der Agent arbeitet mit `space-boys/laser` weiter. Ohne `set built` ergäbe `set favorite` 422 `not_built`.

**3. Ein Mensch nimmt einen anderen Kandidaten.** Am nächsten Morgen hört sich Rainer die Aufnahmen auf der Seite des Sets an, ihm gefällt #3 besser, und er nimmt sie („Nehmen“). #3 ist nicht gebaut: Kiste kopiert die Rohaufnahme nicht ins Ziel, `space-boys/laser` bleibt bei Version 2 (die Seite des Sets sagt ihm das), #3 wird nur die Wahl, und am Kandidaten #3 entsteht ein Thread für den Agenten.

**4. Der Agent liest das Feedback** (`list_open_feedback`):

```bash
kiste feedback
```

```text
Open feedback: 1 group.

space-boys/laser-aufnahmen  Laser, Aufnahmen  (candidate set)
  https://kiste.example.org/p/space-boys/sets/laser-aufnahmen
  Decision: picked #3 (your favorite was #1), by @rainer, 2026-11-12 09:40 UTC
    Pick: #3 (not built yet)
    Raw: build a new version of space-boys/laser from #3, push it, report it with kiste set built space-boys/laser-aufnahmen 3, then resolve the thread
  Thread 01a1ca75-2948-7000-8eaf-15310ec3b56c  candidate #3  (yours)  open since 2026-11-12 09:40 UTC
    https://kiste.example.org/p/space-boys/sets/laser-aufnahmen?c=3
    @rainer, 2026-11-12 09:40 UTC:
      Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version.

Next call: kiste feedback --since 2026-11-12T09:41:07.512Z
```

Bei MCP trägt die Gruppe `raw: true`, und die Wahl steht als `"pick": {"number": 3, "ref": "space-boys/laser", "built": false}` in `decision`; der Thread steht in `threads` der Gruppe (`version` 3).

**5. Der Agent prüft, ob der Thread noch offen ist,** bevor er baut und hochlädt (`list_comments` mit `"asset": "space-boys/laser-aufnahmen"`, `"version": 3`, `"state": "open"`). Wählt der Mensch inzwischen wieder anders, erledigt Kiste den Thread; dann gibt es für #3 nichts zu bauen, und die neue Entscheidung steht im nächsten `kiste feedback`.

```bash
kiste show space-boys/laser-aufnahmen
# space-boys/laser-aufnahmen  Laser, Aufnahmen
# …
# Raw:       yes, the agent builds the target's versions from the candidates (kiste set built)
# Target:    space-boys/laser
# Favorite:  #1 (the agent's)
# Pick:      #3 (not built yet)
# Decision:  picked, by @rainer, 2026-11-12 09:40 UTC
# …
# Open comments (1):
#   v3  @rainer, 2026-11-12 09:40: Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version.
```

Mit `--json` stehen die offenen Threads mit ihrer ID in `comments` (`"version": 3`, `"state": "open"`).

**6. Der Agent baut #3, lädt hoch, meldet und erledigt den Thread** (`upload_version`, `set_built`, `resolve_comment`):

```bash
ffmpeg -i out/laser-3.wav -ss 0.08 -t 0.45 -c:a libvorbis laser.ogg
kiste push laser.ogg --asset space-boys/laser --note "aus Aufnahme #3, auf 0,45 s geschnitten" \
  --provenance '{"tool": "ffmpeg", "sources": ["space-boys/laser-aufnahmen#3"]}'
# Pushed laser.ogg to space-boys/laser as version 3 (5.8 KB)
# Web UI: https://kiste.example.org/p/space-boys/a/laser
kiste set built space-boys/laser-aufnahmen 3
# Built: candidate #3 of space-boys/laser-aufnahmen is space-boys/laser version 3.
# It is the pick of the set. If kiste feedback shows an open thread "Gewählt: #3 …" on it, resolve it: kiste comment --resolve <id>.
# Web UI: https://kiste.example.org/p/space-boys/sets/laser-aufnahmen
kiste comment --resolve 01a1ca75-2948-7000-8eaf-15310ec3b56c
# Resolved comment 01a1ca75-2948-7000-8eaf-15310ec3b56c on version 3.
```

- Version 3 ist mit dem Upload die aktuelle Version des Ziels; `set built` verbindet sie mit #3. Danach zeigt `kiste show space-boys/laser-aufnahmen` `Target: space-boys/laser, version 3 is the pick` und `Pick: #3`, und `decision.pick.version` ist 3.
- Bei MCP antwortet `set_built` mit `isPick: true`. `false` hieße, dass der Mensch während des Bauens wieder anders gewählt hat: Die Version ist trotzdem die aktuelle (jeder Upload wird es), und die neue Entscheidung steht im Feedback.
- Einen Favoriten setzt der Agent nicht mehr: Das Set ist entschieden (`set favorite` ergäbe 409 `set_decided`); `set built` geht auch nach der Entscheidung.
- Den Thread erledigt er ohne `--fixed-in` (`resolve_comment` ohne `version`): Version 3 gehört zum Ziel, nicht zum Set. `set built` erledigt ihn nicht.

**7. Der nächste Abruf** zeigt nichts Neues:

```bash
kiste feedback --since 2026-11-12T09:41:07.512Z
# Open feedback, changed since 2026-11-12 09:41 UTC: nothing.
# Next call: kiste feedback --since 2026-11-12T09:52:31.890Z
```

## 15. Grenzen und strikte Eingaben

- **Unbekannte Felder ergeben 400 `validation_failed`,** und nichts wird angelegt: Ein Tippfehler wie `provenace` geht nicht still verloren. Das gilt für alles, womit Agenten anlegen und ändern: Assets (auch `POST /assets` mit `version`, `PATCH /assets/{id}`), Versionen, Kommentare, Kandidaten-Sets und Kandidaten, Upload-Absichten, dazu Status, Favorit, gebaute Version, Entscheidung, Behalten, Download-URLs und Tokens. Noch nicht strikt (unbekannte Felder werden ignoriert) sind unter anderem `POST /comments/{id}/resolve`, `PATCH /comments/{id}`, `PUT /assets/{id}/tags`, Projekte und `POST /assets/{id}/move`. Agenten und Skripte schicken nur dokumentierte Felder; CLI und MCP-Werkzeuge tun das.
- **Die Kommentarliste ist seitenweise:** `GET /assets/{id}/comments` liefert höchstens `limit` Kommentare (Standard 100, höchstens 200) und `nextCursor`, bis er fehlt. Eine Seite kann einen Thread teilen: Antworten verweisen per `parentId` auf ihren Wurzelkommentar, vielleicht auf der nächsten Seite. `kiste show` blättert selbst; bei MCP blättert der Agent mit `list_comments` (Abschnitt 4.1).
- **Die Web-UI wertet in der Herkunft `prompt`, `seed` und `derivedFrom` aus** (die Kette im Kontaktabzug). `workflow` und `sources` liest sie nicht (Abschnitt 6).
- **`projekt/asset@3`** versteht keine Referenz in CLI, MCP oder API (`by-ref`); Versionen gibt man mit `--version` bzw. `version` an.
- **Renditions** liefert der Agent über `kiste push --rendition`, `kiste set add` (Feld `renditions` in `--provenance-from`), MCP (`upload_rendition`, dann `renditions`) oder REST (Abschnitt 7). `kiste pull` lädt nur die Hauptdatei, eine Rendition kommt über `get_download_url`.
- **Stellen:** Die CLI setzt Punkte, Zeiten und Zeilen (`--at`, `--at-time`, `--at-line`), aber keine Rechtecke (`rect`) und keine Stellen am 3D-Modell (`surface`); das geht über MCP und REST (Abschnitt 10). Die Web-UI nummeriert und zeichnet Marker nur für `point`, `lines` und `surface`; Audio und Video kommen mit M6. Ein Bild der Stelle liefert Kiste nicht.
- **Die Entscheidung über ein Set setzt nur ein Mensch;** CLI und MCP lesen sie nur. Der Agent setzt seinen Favoriten (Abschnitt 11) und meldet in einem Rohmaterial-Set gebaute Versionen (Abschnitt 11.5).
- **Kein eigener Befehl und kein Werkzeug listet Projekte.** Den Slug nennt ein Mensch, oder der Agent hat das Projekt selbst angelegt; ein erneutes `project create` bzw. `create_project` mit demselben Namen nennt es dann (`slug_taken`). `kiste whoami` zeigt die Projekte, die das Token erreicht, mit Rolle (höchstens acht; bei einem Token für alle Projekte nur `all`); REST: `GET /api/v1/projects`.
- **Verwaltung nie mit Token:** Projekte verwalten (ändern, archivieren), Mitglieder, Einladungen, Konten, Agenten, Tokens und das Audit-Log gehen nur mit einer Anmeldung in der Web-UI (oder dem Admin-Token), nie über CLI, MCP oder ein API-Token (403 `token_not_allowed` bzw. `insufficient_role`). Projekte **anlegen** darf zusätzlich ein Agenten-Token für alle Projekte (Abschnitt 1.1).
- **Gast-Links** (ein öffentlicher, ablaufender Link auf eine eingefrorene Version für Menschen ohne Konto, README, Abschnitt „Gast-Links“) legt nur ein Mensch ab der Rolle Bearbeiter in der Web-UI an; widerrufen dürfen der Ersteller, Projekt-Admins und globale Admins, ebenfalls nur dort. Es gibt dafür keinen CLI-Befehl und kein MCP-Werkzeug, jedes API-Token bekommt 403 `token_not_allowed`, das Admin-Token 403 `forbidden`. Ein Agent kann eine hochgeladene Version also nicht selbst teilen; die Gast-Routen unter `/api/v1/shared/…` sind keine Agenten-API.
- **Unter Windows ist die CLI nicht durchgehend geprüft** (Pfadtrenner, #113).
- **Kein Blender-Worker** (M6): Vorschau und Thumbnail einer `.blend` kommen vom Agenten.
- **Keine Webhooks** (P2): Der Agent holt sein Feedback ab (Abschnitt 9).
