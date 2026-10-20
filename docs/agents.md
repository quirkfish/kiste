# Kiste für Agenten

Ein Agent legt seine Ergebnisse (Bilder, 3D-Modelle, Audio, Text) mit Herkunft in Kiste ab. Menschen sichten, vergleichen, kommentieren und geben frei oder verwerfen. Der Agent liest das offene Feedback und liefert die nächste Version (Leitidee, [Anforderungen](requirements.md), Abschnitt 1).

Diese Seite bringt einen neuen Agenten in etwa 15 Minuten an: erst der Schnellstart, dann die Referenz, am Ende zwei durchgespielte Abläufe (ComfyUI und Blender).

Es gibt zwei Wege, beide mit demselben Token und denselben Rechten, denn beide rufen die REST-API auf:

- **CLI `kiste`:** eine einzelne Datei, braucht nur Node.js 24. Sie lädt Dateien selbst hoch (große fortsetzbar, mit Renditions) und lädt herunter. Erste Wahl, wenn der Agent eine Shell hat.
- **MCP:** zwölf Werkzeuge für Claude Code und andere MCP-Clients. Dateien gehen nie durch MCP; die Werkzeuge liefern vorsignierte URLs, die der Agent mit `curl` nutzt.

## 1. Schnellstart

Voraussetzungen:

- Kiste läuft und ist vom Rechner des Agenten erreichbar (README, Abschnitt „Betrieb mit Docker“). `KISTE_PUBLIC_URL` muss die Adresse sein, unter der der Agent Kiste erreicht: Links und vorsignierte URLs zeigen dorthin.
- Es gibt ein Projekt. Projekte legt ein Mensch in der Web-UI an; CLI und MCP können das nicht. Den Slug nennt die Adresse (`/p/space-boys` heißt `space-boys`); der Agent bekommt ihn gesagt.
- Auf dem Rechner des Agenten: Node.js 24 (CLI) und `curl` (vorsignierte URLs).

### 1.1 Agent und Token anlegen (Mensch, Web-UI, Admin)

1. Benutzermenü, Verwaltung, **Agenten**, **Neuer Agent**: Name (erscheint im Verlauf und in Kommentaren, z. B. „ComfyUI“) und Handle (`comfy-bot`; klein, `a-z`, `0-9`, `-`, höchstens 32 Zeichen). Der Handle steht in @Erwähnungen und lässt sich nicht mehr ändern.
2. Beim Agenten **Tokens** aufklappen, **Neues Token**: Name (wofür, z. B. „ComfyUI-Rechner“), Scopes, Projekte, Ablauf.
3. Das Token **sofort kopieren**: Es steht nur einmal im Klartext da. Der Dialog bietet fertige Befehle für den CLI-Login, die Umgebungsvariablen und MCP.

| Scope | Erlaubt |
|---|---|
| `read` | Projekte, Assets, Dateien, Kommentare und Verlauf lesen; offenes Feedback |
| `write` | Assets, Versionen und Kandidaten-Sets anlegen, hochladen, Status setzen (`draft`, `review`), Kandidaten markieren und übernehmen |
| `comment` | Kommentare schreiben, ändern und erledigen |

Üblich sind alle drei. Ein Agent, der nur prüft, braucht `read` und `comment`. Die meisten Befehle brauchen `read` mit: Eine Referenz wie `space-boys/anker` löst Kiste über eine Leseabfrage auf (Tabellen in 2.1 und 4.1).

Die Projekte beschränken das Token: leer heißt alle, auch später angelegte; sonst nur die gewählten. Ein beschränktes Token kann keine Projekte anlegen. Ein fremdes Projekt antwortet wie ein unbekanntes (404), damit das Token nichts über andere Projekte verrät. Der Ablauf ist 30, 90 oder 365 Tage oder nie (vorbelegt: 90 Tage). Jedes Token lässt sich widerrufen; die Liste zeigt, wann es zuletzt benutzt wurde. Einen Agenten zu deaktivieren sperrt alle seine Tokens, bis er wieder aktiviert wird.

Ein Token pro Rechner und Aufgabe, mit sprechendem Namen: So lässt sich eines widerrufen, ohne die anderen anzufassen. Menschen können sich für ihre eigene Kommandozeile unter „Meine Tokens“ ein persönliches Token holen; es handelt als sie. Das Admin-Token (`KISTE_ADMIN_TOKEN`) gehört nicht in die Konfiguration eines Agenten: Es hat keinen Benutzer, deshalb gibt es damit kein Feedback und kein MCP.

Hintergrund: [ADR 0008](decisions/0008-api-tokens-scopes-projektbeschraenkung.md).

### 1.2 Anbinden

`https://kiste.example.org` steht auf dieser Seite für die **eigene Adresse** (`KISTE_PUBLIC_URL`), `<TOKEN>` für das Token aus 1.1.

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
Projects: restricted to 1
```

Der Zusatz `expires` steht nur bei einem Token mit Ablauf (vorbelegt sind 90 Tage); danach antwortet der Server mit 401, und ein Mensch stellt ein neues Token aus.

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

CLI, ein Aufruf (Asset und erste Version):

```bash
kiste push anker.png --new space-boys --note "erster Entwurf" \
  --provenance '{"tool": "comfyui", "prompt": "ein rostiger Anker", "seed": 7}'
# Created space-boys/anker from anker.png (237 B), version 1
# Web UI: https://kiste.example.org/p/space-boys/a/anker
```

MCP, drei Schritte (die Datei geht über `curl`, nicht durch MCP):

```text
create_asset    {"project": "space-boys", "name": "Anker"}                      → ref "space-boys/anker"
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
    https://kiste.example.org/p/space-boys/a/anker?v=1
    @rainer, 2026-10-19 22:07 UTC:
      Rost zu orange, bitte mehr Blau. @comfy-bot

Next call: kiste feedback --since 2026-10-19T22:07:02.751Z
```

Der Kreislauf des Agenten ist dann immer derselbe (Details in Abschnitt 8):

```bash
kiste feedback --since <nextSince des letzten Abrufs>          # was ist neu?
kiste push anker-v2.png --asset space-boys/anker --note "mehr Blau"   # die nächste Version
kiste comment --reply <thread-id> "Erledigt in v2"             # optional: antworten
kiste comment --resolve <thread-id> --fixed-in 2               # Thread erledigen
kiste status space-boys/anker review --reason "bitte prüfen"   # zur Prüfung freigeben
```

Damit ist der Agent angebunden. Der Rest dieser Seite ist Nachschlagewerk.

## 2. Befehle der CLI

Globale Optionen gehen vor oder nach dem Befehl, die eigenen Optionen eines Befehls hinter seinen Namen (`kiste push x.png --new foo`, nicht `kiste --new foo push x.png`): `--server <url>`, `--json`, `--quiet`, `--help`, `--version`. `kiste --help` listet alle Befehle, `kiste <befehl> --help` erklärt einen.

- **Anmeldung:** `kiste login [url]` speichert Server und Token in `$XDG_CONFIG_HOME/kiste/config.json`, sonst `~/.config/kiste/config.json` (Windows: `%APPDATA%\kiste\config.json`), mit Rechten 0600. Für Skripte geht das Token über stdin (`printf %s "$TOKEN" | kiste login <url>`); als Argument nimmt die CLI es nie an. Das gespeicherte Token gilt nur für den Server, für den es gespeichert wurde. Vorrang: `--server`, dann `KISTE_SERVER`, dann die Datei; für das Token `KISTE_TOKEN`, dann die Datei.
- **Ausgabe:** Für Menschen Tabellen und Zeilen. Mit `--json` ist stdout genau ein JSON-Dokument, auch bei Fehlern (`{"error": {"code": "…", "message": "…"}}`, bei einem Fehler des Servers dazu `serverCode`, Abschnitt 10), stderr bleibt leer. `--quiet` gibt nur Fehler aus. Das Token steht in keiner Ausgabe.
- **Exit-Codes:** 0 ok, 1 Fehler zur Laufzeit (Netz, Server, Anmeldung), 2 falsche Benutzung.
- **Version:** `kiste --version` zeigt CLI- und Server-Version und warnt bei Abweichung. Nach einem Update des Servers die `kiste.mjs` neu laden.
- **Referenzen:** Ein Asset oder Kandidaten-Set heißt `projekt/asset`, wie im Pfad der Web-UI. Eine Version wird nie in der Referenz genannt, sondern mit `--version <n>`. `projekt/asset@3` versteht kein Befehl.

### 2.1 Befehle und Scopes

| Befehl | Was | Scopes |
|---|---|---|
| `whoami` | wer bin ich, was darf mein Token | jedes gültige Token |
| `push <datei> --new <projekt> [--name n]` | neues Asset mit erster Version | `write` |
| `push <datei> --asset <projekt/asset>` | neue Version, wird die aktuelle | `read`, `write` |
| `pull <projekt/asset> [--version n] [-o pfad] [--force]` | Hauptdatei laden, SHA-256 prüfen | `read` |
| `search [begriff…] [--project s] [--type t] [--status s] [--tag t] [--limit n]` | Volltext und Filter; Sets stehen nicht in der Liste | `read` |
| `show <projekt/asset>` | Asset, Versionen (bei einem Set: die Kandidaten), alle offenen Kommentare (blättert selbst durch die Seiten; die Thread-IDs stehen nur mit `--json` da) | `read` |
| `status <projekt/asset> <status> [--version n] [--reason t]` | Status einer Version (`draft`, `review`, `approved`, `rejected`; ein Agent darf nur die ersten beiden, Abschnitt 5) | `read`, `write` |
| `comment <projekt/asset> <text> [--version n]` | neuer Kommentar (ohne `--version`: die aktuelle Version) | `read`, `comment` |
| `comment --reply <id> <text>` | auf einen Thread antworten | `read`, `comment` |
| `comment --resolve <id> [--fixed-in n]` | Thread erledigen, optional mit der behebenden Version (mindestens die kommentierte, sonst 422 `fixed_in_before_comment`) | `comment` |
| `feedback [--project s] [--since zeit]` | offenes Feedback (Abschnitt 8) | `read` |
| `set create <projekt> <name> [--provenance json\|@datei]` | leeres Kandidaten-Set; gibt `projekt/set` aus | `write` |
| `set add <projekt/set> <dateien…> [--provenance-from datei.jsonl]` | je Datei ein Kandidat, in Stapeln zu 100 | `read`, `write` |
| `set promote <projekt/set> <nr…> (--new name \| --asset projekt/asset)` | Kandidaten übernehmen (Nummern aus `kiste show` bzw. `#` in `kiste feedback`); ein archiviertes Set oder Ziel-Asset ergibt 409 (`set_archived`, `target_archived`), erst in der Web-UI wiederherstellen | `read`, `write` |

Thread-IDs für `comment --reply` und `--resolve` stehen in der Ausgabe von `kiste feedback` und in `kiste show --json`, nicht in der Textausgabe von `kiste show`. Der Kommentartext ist Markdown, ein Argument in Anführungszeichen; `@handle` erwähnt einen Benutzer (Regeln in Abschnitt 8). Beginnt der Text mit `-`, steht er hinter `--` (`kiste comment space-boys/anker -- "- Rost zu orange"`), sonst hält die CLI ihn für eine Option. `push`, `set create`, `set add` und `set promote` nehmen außerdem `--idempotency-key <schlüssel>` (Abschnitt 9). Weitere Optionen von `push`:

- `--note <text>`: Notiz zur Version (was sich geändert hat, welchen Kommentar sie behebt).
- `--provenance <json|@datei>`: die Herkunft (Abschnitt 6). `@datei` liest das JSON aus einer Datei.
- `--meta <json|@datei>`: freie Metadaten der Version, ein JSON-Objekt (nicht die Herkunft, siehe Abschnitt 6).
- `--rendition <art>=<datei>`: abgeleitete Datei mitliefern, mehrfach, je Art einmal (Abschnitt 7).

Dateien über 50 MB laufen in fortsetzbaren Abschnitten (tus), mit Wiederholungen nach Verbindungsabbrüchen. Bricht ein Lauf ab (Strg+C, längerer Ausfall), setzt derselbe Befehl mit derselben unveränderten Datei dort fort; den Stand merkt sich die CLI in `$XDG_STATE_HOME/kiste/uploads.json` (sonst `~/.local/state/kiste/`).

**Große Zahlen:** Ganze Zahlen über 2^53 lehnt die CLI in `--meta`, `--provenance` und `--provenance-from` ab, weil JSON sie rundet. Ein ComfyUI-Seed hat bis zu 64 Bit und gehört deshalb als Zeichenkette hinein: `"seed": "18446744073709551615"`.

Leere Dateien lehnt die CLI ab (Kiste speichert keine). Ein Kandidaten-Set ist kein Ziel für `push` (dafür gibt es `kiste set add`), und `kiste set …` arbeitet nur an Sets.

## 3. Dateien: vorsignierte URLs und `curl`

Wer kein `kiste` hat, bekommt von MCP (und der API) eine vorsignierte URL. Sie braucht kein Token und ist bis zum Ablauf ein Geheimnis wie ein Token: nicht ins Log, nicht ins Repo. Hintergrund: [ADR 0009](decisions/0009-vorsignierte-urls.md).

**Upload.** `upload_version` und `add_candidates` liefern je Datei eine URL, die eine Stunde gilt und **einmal** eingelöst wird:

```bash
curl -sS --fail-with-body -T anker.png "<url>"
```

Die Antwort ist die neue Version (bei einem Kandidaten: der Kandidat) als JSON; Metadaten und Thumbnails entstehen danach im Hintergrund. `--fail-with-body` (curl ab 7.76) statt `-f`: Bei einem Fehler zeigt curl dann den Body mit dem Fehlercode, den `-f` allein verschluckt (dann steht nur `curl: (22) … 403` da). Bei einem älteren curl ohne `-f` aufrufen und die Antwort prüfen: Sie ist bei einem Fehler ein JSON-Objekt mit `error`.

- **Ein gescheiterter Versuch verbraucht die URL nicht** (Netzfehler, 409, 413, 422): einfach noch einmal `curl`.
- **Antwort verloren, Datei angekommen?** Ein zweites `curl` auf eine schon benutzte URL antwortet 403 `url_used`:

  ```text
  {"error":{"code":"url_used","message":"…","details":{"kind":"version","versionId":"…","assetId":"…","ref":"space-boys/anker","number":3}}}
  ```

  `details` (`kind` ist `version` oder `candidate`, `number` die Versionsnummer bzw. Kandidatennummer) nennt, was der erste Upload angelegt hat: Es ist nichts mehr zu tun. `details` fehlt, wenn das Token das Projekt nicht mehr beschreiben darf.
- **Prüfsumme (optional):** `-H "X-Content-SHA256: <hex>"`; bei Abweichung 422 `sha256_mismatch`, die Datei kommt nicht in den Speicher.
- **Grenzen:** höchstens `KISTE_MAX_UPLOAD_BYTES` (Standard 4 GiB, sonst 413); der Upload muss innerhalb des Request-Timeouts des Servers (Standard 5 Minuten) fertig werden. Sehr große Dateien und langsame Leitungen gehören zur CLI (fortsetzbar).
- **Weitere Fehler:** `url_expired` (eine Stunde um; neue URL beim Werkzeug holen), `invalid_signature` (die URL wurde verändert), `issuer_not_authorized` (das Token ist inzwischen widerrufen oder abgelaufen, der Benutzer deaktiviert, oder Scope, Projekt oder das Ziel der URL sind weg: es zählen die Rechte beim Einlösen; neue URL mit einem gültigen Token holen), `upload_in_progress` (409: dieselbe URL wird gerade schon benutzt).

**Download.** `get_download_url` liefert eine URL, die 15 Minuten gilt und beliebig oft (auch mit `Range`):

```bash
curl -fsSo anker.png "<url>"
```

Die CLI braucht das nicht: `kiste pull` lädt die Hauptdatei und prüft den SHA-256.

## 4. MCP

Der Endpunkt ist zustandslos (je Request ein neuer Server, keine Sitzung, nur `POST`) und nimmt nur ein gültiges Bearer-Token: Cookies zählen nie (401); das Admin-Token bekommt 403 `api_token_required`. Kiste bietet kein OAuth; MCP-Clients, die nach einem 401 nach OAuth-Metadaten suchen, bekommen unter `/.well-known/*` ein 404 mit JSON und bleiben beim Header. Hintergrund: [ADR 0008](decisions/0008-api-tokens-scopes-projektbeschraenkung.md), Abschnitt MCP.

Jedes Werkzeug ist eine Folge von API-Aufrufen mit dem Token des Agenten: Es darf genau, was das Token über REST darf, und braucht die Scopes aller seiner Aufrufe zusammen.

### 4.1 Werkzeuge

`asset` heißt `projekt/asset` (Beispiel `space-boys/anker`) oder die ID, `set` entsprechend `projekt/set`.

| Werkzeug | Eingaben (Auswahl) | Scopes |
|---|---|---|
| `search_assets` | `q`, `match` (`all` oder `any`), `kind` (`asset`, `candidate_set` oder `any`), `project`, `type`, `status`, `tag`, `creator`, `openComments`, `from`, `to`, `sort`, `archive`, `cursor`, `limit` | `read` |
| `get_asset` | `asset` | `read` |
| `list_versions` | `asset`; nur für ein Set: `limit`, `cursor` | `read` |
| `create_asset` | `project`, `name`, `slug`, `description`, `type`, `idempotencyKey` | `write` |
| `upload_version` | `asset`, `path`, `mime`, `note`, `metadata`, `provenance`, `idempotencyKey` | `read`, `write` |
| `get_download_url` | `asset`, `version`, `path`, `rendition` | `read` |
| `create_candidate_set` | `project`, `name`, `slug`, `description`, `provenance`, `idempotencyKey` | `write` |
| `add_candidates` | `set`, `candidates` (1 bis 100 Einträge mit `path`, `mime`, `note`, `metadata`, `provenance`), `idempotencyKey` | `read`, `write` |
| `list_open_feedback` | `project`, `since`, `limit`, `cursor` | `read` |
| `add_comment` | `asset`, `body`, `version`, `parentId` | `read`, `comment` |
| `resolve_comment` | `commentId`, `version` | `comment` |
| `set_status` | `asset`, `version`, `status`, `reason` | `read`, `write` |

- Die Ausgaben sind kompaktes JSON mit Referenzen und absoluten Links in die Web-UI (Benutzer als Handle). Freie Werte über 2000 Zeichen, etwa ein ganzer ComfyUI-Workflow in der Herkunft, ersetzt ein Hinweis; die Web-UI zeigt sie vollständig.
- Fehler sind Text mit Code und HTTP-Status der API (`Error insufficient_scope (HTTP 403): …`) und `isError`. Für die häufigen Codes (u. a. `unauthorized`, `insufficient_scope`, `not_found`, `validation_failed`, `agent_status_forbidden`, `fixed_in_before_comment`, `idempotency_*`, `intent_expired`) folgt ein englischer Hinweis, was zu tun ist.
- **`search_assets` nach Bedarf:** Ohne weitere Angaben müssen alle Wörter von `q` vorkommen (jedes auch als Wortanfang). Mit `match: "any"` genügt eines, und Treffer mit mehr getroffenen Wörtern stehen vorn (bei `sort` `relevance` und `approved`; bei gleicher Zahl entscheidet die Relevanz): ein paar Stichwörter statt eines Satzes, denn jedes Füllwort zählt als Wort. `sort: "approved"` („Freigegebene zuerst“) stellt Freigegebene vor alle anderen, dann `review`, `draft`, `rejected`; Verworfene stehen zuletzt, bleiben aber in der Liste, und innerhalb der Gruppen gilt die Relevanz (ohne `q` die Neuesten). `kind: "any"` listet Assets und Kandidaten-Sets zusammen; ein Set zählt beim Rang wie ein Entwurf, und `status` trifft dann nur Assets. Die REST-Route `GET /search` hat dieselben Parameter und nennt je Treffer zusätzlich in `matchedTerms`, welche Suchwörter in welchem Feld getroffen haben.
- **`list_versions` bei einem Kandidaten-Set** liefert eine Seite Kandidaten nach Nummer, kompakt (ein Set hat leicht Hunderte): `limit` 1 bis 100 (Standard 50), `cursor` = `nextCursor` der vorigen Seite, bis er fehlt. Das Ergebnis hat `asset`, `kind`, `currentVersion`, `url`, `counts` für das ganze Set (`none`, `favorite`, `rejected`, `total`, `promoted`) und `items`: je Kandidat `number`, `mark` (`none`, `favorite`, `rejected`), `seed`, `thumbnail` (`true`, wenn es eins gibt: `get_download_url` mit `version` = Nummer und `rendition` `thumb-256`), `promoted` (`{ref, version}`, wenn übernommen) und `url`. Einen Prompt, den alle Kandidaten der Seite teilen, nennt das Ergebnis einmal als `prompt`; sonst hat jeder Kandidat seinen eigenen, auf 300 Zeichen gekürzt. Herkunft, Metadaten und Dateien der Kandidaten stehen nicht darin (die Web-UI zeigt sie). Normale Assets listet `list_versions` wie bisher vollständig.
- `version` heißt bei einem Kandidaten-Set die Kandidatennummer. Ohne Angabe gilt die aktuelle Version; bei einem Set ist das der jüngste Kandidat, deshalb besser immer die Nummer nennen.
- `add_candidates` mit mehreren Einträgen: Lehnt die API einen Eintrag ab, kommen die URLs der Einträge davor als zweiter Inhalt der Fehlerantwort mit; sie gelten weiter.
- **Nicht über MCP:** Renditions (`upload_version` und `add_candidates` kennen sie nicht, Abschnitt 7), Kandidaten übernehmen (`set promote` der CLI; im Alltag übernimmt ein Mensch im Kontaktabzug), Kommentare auflisten (sie kommen über `list_open_feedback`), Projekte, Agenten und Tokens.
- `resolve_comment` mit einer `version`, die älter ist als die kommentierte, ergibt 422 `fixed_in_before_comment`.

### 4.2 Anleitung des Servers

Der Server schickt MCP-Clients eine kurze Anleitung mit (Referenzen, `list_open_feedback` als Einstieg, Dateien über `curl`, Statusregel, `idempotencyKey`). Wer einen Agenten ausführlicher briefen will, gibt ihm diese Seite.

## 5. Statusregel für Agenten

Jede Version hat einen Status: `draft` (Entwurf, der Anfangsstand jeder neuen Version), `review` (in Prüfung), `approved`, `rejected`. Der Status gilt je Version; der des Assets ist der der aktuellen Version.

**Agenten setzen nur `draft` und `review`.** Freigeben und Verwerfen ist Menschen vorbehalten. `approved` und `rejected` ergeben 403 `agent_status_forbidden`, auch wenn die Version den Status schon hat. Die Regel steckt in der Domänenlogik und gilt auf jedem Weg: CLI, MCP, REST.

```bash
kiste status space-boys/anker review --reason "bitte prüfen"      # MCP: set_status {"asset": "space-boys/anker", "status": "review", "reason": "bitte prüfen"}
```

Üblich: neue Version hochladen, auf `review` setzen, Rückmeldung abwarten. Verwirft ein Mensch eine Version (mit Begründung), steht die Verwerfung als offenes Feedback da, bis das Asset eine neuere aktuelle Version hat (Abschnitt 8).

## 6. Herkunft (Provenance)

Die Herkunft ist ein freies JSON-Objekt je Version (`--provenance`, MCP `provenance`). Sie beantwortet „woher stammt das?“. Davon getrennt sind die freien Metadaten (`--meta`, `metadata`: Eigenschaften der Datei) und `metadata.auto` (vom Server aus der Datei gelesen: Bildgröße, ComfyUI-Prompt und -Seed aus den PNG-Metadaten, Polycount und Bounding Box bei glTF).

Die Web-UI zeigt die Herkunft im Metadaten-Panel der Version als JSON. Diese Felder haben eine feste Bedeutung:

| Feld | Inhalt | Wird ausgewertet von |
|---|---|---|
| `tool` | Werkzeug, klein: `comfyui`, `blender`, `a1111` | nichts, steht nur in der Herkunft |
| `prompt` | Prompt-Text | Web-UI (Prompt-Anzeige), Volltextsuche, `kiste feedback` bei Kandidaten |
| `seed` | Zahl oder Text; **ab 2^53 als Text** (`"18446744073709551615"`) | Web-UI (Seed-Anzeige), `kiste feedback` bei Kandidaten |
| `workflow` | Name, Pfad oder Hash des Workflows (`"anker-v3.json"`) | nichts, steht nur in der Herkunft |
| `sources` | Quellen als Liste von Zeichenketten `"projekt/asset@3"` (Asset und Versionsnummer) | nichts, nur Information |

Weitere freie Felder (`model`, `negativePrompt`, `steps`, `blender` …) sind erlaubt und landen in der Herkunft.

- **`workflow` kurz halten:** Name oder Hash statt des ganzen Graphen. Ein ComfyUI-PNG trägt seinen Workflow ohnehin selbst; der Server hebt ihn aus der Datei auf (`metadata.auto.raw`, nur beim Abruf einer einzelnen Version über die API). MCP kürzt Werte über 2000 Zeichen.
- **`sources` ist nur Information.** Kiste löst die Einträge nicht auf, verlinkt sie nicht und prüft sie nicht; `projekt/asset@3` versteht auch `GET /assets/by-ref` nicht (der Abruf eines Assets nimmt nur `projekt/asset`). Wer eine bestimmte Quellversion braucht, nennt sie bei `kiste pull --version 3` bzw. `get_download_url` als `version`.
- **Prompt und Seed aus der Datei:** Bei ComfyUI- und A1111-PNGs liest der Server beides selbst. Die Herkunft ergänzt, was nicht in der Datei steht; stehen beide Quellen da, gilt beim Seed die Herkunft, beim Prompt die Datei.

**Kandidaten-Sets.** Die Herkunft des Sets (`set create --provenance`, `create_candidate_set`) gilt für jeden Kandidaten; dessen eigene Werte gewinnen. Typisch: `tool` und `workflow` am Set, `seed` und `prompt` je Kandidat. Beim Übernehmen bleibt die Herkunft des Kandidaten erhalten, dazu kommt `candidate: { set, number }`.

## 7. Renditions

Eine Rendition ist eine abgeleitete Datei einer Version: ein Thumbnail, eine 3D-Vorschau. Die Art ist frei wählbar (`[a-z0-9]+(-[a-z0-9]+)*`, bis zu 50 je Version); diese drei haben eine feste Bedeutung:

| Art | Bedeutung |
|---|---|
| `thumb-256` | Thumbnail für Listen (längste Kante 256 px) |
| `thumb-1024` | Thumbnail für die Detailansicht, bevor das Original lädt (längste Kante 1024 px) |
| `preview-glb` | 3D-Vorschau der Version als `.glb`, z. B. zu einer `.blend` |

**Thumbnails.** Aus Bildern (PNG, JPEG, WebP, GIF, AVIF, TIFF, SVG) erzeugt der Server `thumb-256` und `thumb-1024` selbst, wenn sie fehlen. Mitgelieferte haben Vorrang und werden nie überschrieben. Für alles andere (`.blend`, Audio, Video, …) erzeugt er keine: Der Agent liefert beide mit (PNG, JPEG oder WebP).

**`preview-glb`.** Der 3D-Viewer zeigt sie, wenn die Hauptdatei selbst kein glTF ist (und weist darauf hin). Der Server liest dann Dreiecke, Meshes, Materialien und die Bounding Box aus ihr: `metadata.auto.model` mit `source: "preview-glb"`; die Web-UI nennt das „aus der Vorschau“ bzw. „Gemessen an“. Zwei Dinge dazu:

- Die Werte beschreiben **die Vorschau**, nicht die `.blend`. Stimmt der Maßstab des Exports nicht, stimmen die Maße nicht.
- Die Bounding Box steht in **glTF-Achsen**: Meter, Y oben. Ein Körper, der in Blender 4 × 1 × 0,5 m (x, y, z) misst, zeigt Kiste als `size: [4, 0.5, 1]`.

Ein `.blend` ohne `preview-glb` bekommt keine Kennzahlen. Die Vorschau wird nur bis 100 MB gelesen, und das Auslesen darf höchstens 10 s dauern. Fehlen die Maße trotz `preview-glb`, nennt `metadata.auto.warnings` den Grund als Code: `preview_too_large`, `preview_timeout`, `preview_unreadable` (die Datei ist kein lesbares GLB) oder `preview_blob_missing` (die Datei fehlt im Speicher).

**Mitliefern.** Nur mit der CLI (oder REST): `--rendition <art>=<datei>`, mehrfach, je Art einmal; die Renditions werden zuerst hochgeladen, dann entsteht die Version samt ihnen.

```bash
kiste push schiff.blend --asset space-boys/schiff \
  --rendition preview-glb=schiff.glb \
  --rendition thumb-256=thumb-256.png --rendition thumb-1024=thumb-1024.png
```

`upload_version` und `add_candidates` (MCP) sowie `kiste set add` kennen keine Renditions; ein Agent, der Renditions braucht, nimmt für Assets `kiste push`. Für Kandidaten bleibt die REST-API (`PUT /api/v1/blobs` für jede Datei, dann `renditions` mit den SHA-256 in `POST /api/v1/upload-intents`, siehe die OpenAPI-Beschreibung).

**Laden.** `get_download_url` mit `rendition` (z. B. `"preview-glb"`) liefert die URL einer Rendition. `kiste pull` lädt nur die Hauptdatei.

## 8. Feedback lesen: `since`, `nextSince` und Blättern

`kiste feedback` bzw. `list_open_feedback` (REST: `GET /api/v1/feedback/open`) ist der zentrale Einstieg: was der Agent als Nächstes bearbeiten soll, gruppiert nach Asset bzw. Kandidaten-Set, mit Link in die Web-UI. Es braucht ein Token mit Benutzer (ein Agenten- oder persönliches Token; beim Admin-Token 403).

Was darin steht:

- **Threads:** offene Kommentar-Threads an Versionen und Kandidaten, die der Agent angelegt hat (auch an übernommenen Versionen), und offene Threads, in denen jemand ihn @erwähnt. Ein eigener Wurzelkommentar zählt erst, wenn jemand anderes geantwortet hat. `reasons` sagt, warum der Thread dabei ist (`own_version`, `mentioned`); `id` ist die Thread-ID für `comment --reply` und `--resolve`.
- **Verwerfungen:** eine Verwerfung einer eigenen Version, **solange sie die aktuelle Version ist**. Mit der nächsten Version ist sie erledigt. Sie nennt die Begründung des Menschen (`rejection.reason`).
- **Sichtung** (bei Kandidaten-Sets): was Menschen mit den eigenen Kandidaten gemacht haben (Favorit, verworfen, zurückgenommen) und wohin übernommen wurde, mit Seed und Prompt. Das ist Information, kein Auftrag: Welche Seeds gefielen, zeigt die nächste Richtung.

Kommentare kommen als Markdown. Es erscheinen nur aktive Assets in aktiven Projekten (ein archiviertes Asset oder Set fehlt); ein beschränktes Token sieht nur seine Projekte.

**Erwähnungen.** `@handle` im Kommentartext erwähnt einen Benutzer; Groß- und Kleinschreibung ist egal, und der Handle muss das ganze Wort sein (`@foo-bar_x` ist keine Erwähnung, auch nicht `@foo`). Kiste liest den Kommentar als Markdown, und `@` zählt nicht in Code (Span und Block), in Links und URLs (auch `https://…/@name`), in E-Mail-Adressen (`name@host.de`) und nicht in Paketnamen oder Domains (`@kiste/core`, `@host.de`). Ein Handle, den es nicht gibt, bleibt gewöhnlicher Text. Wer einen Handle nennen will, ohne zu erwähnen, setzt ihn in Backticks. Erwähnungen älterer Kommentare, die vor dieser Regel gespeichert wurden, bleiben, bis jemand den Text ändert.

**Abrufen im Kreis:**

1. Der erste Abruf ohne `since` liefert alles Offene und die Sichtung der letzten 7 Tage. Die Antwort trägt `nextSince`.
2. Jeder weitere Abruf nimmt das `nextSince` des vorigen als `since` (CLI: `--since`) und liefert nur, was sich seitdem geändert hat. Jede Änderung fällt so in genau einen Abruf. Der Server merkt sich nichts; die Schleife hält der Agent.
3. `nextSince` ist die Serverzeit zu Beginn des Abrufs. `since` ist ein ISO-Zeitpunkt mit Zeitzone (`2026-10-19T08:00:00.000Z`); die CLI nimmt auch ein reines Datum (0 Uhr UTC).
4. **Blättern:** Eine Seite hat höchstens `limit` Gruppen (Standard 20, höchstens 100). Gibt es `nextCursor`, folgt der nächste Abruf mit `cursor = nextCursor` (der Cursor trägt `since` und `project`) und so weiter, bis er fehlt. **Erst danach** rückt `since` auf `nextSince` vor; alle Seiten haben dasselbe `nextSince`. Die CLI blättert selbst und gibt ein `nextSince` aus (`--json`: `{groups, nextSince}`); bei MCP blättert der Agent.
5. Ändert sich währenddessen etwas, kann eine Gruppe auf zwei Seiten vorkommen; es fehlt keine Gruppe, mit zwei seltenen Ausnahmen, die nur noch ein Abruf ohne `since` zeigt: eine Antwort, die während des Blätterns geschrieben und wieder gelöscht wird, und eine eigene Markierung an einem übernommenen Kandidaten (Einzelheiten in der OpenAPI-Beschreibung von `GET /feedback/open`). Wer selbst blättert (MCP), führt beide Fassungen einer Gruppe zusammen, wie es die CLI tut: Threads nach `id`, die Sichtung nach `candidateId`, bei doppelten Einträgen gilt die spätere Fassung. Ein gerade erledigter Thread steht so höchstens einmal noch als offen da. Ihn noch einmal zu erledigen ist kein Fehler und wird nicht gemeldet: Kiste überschreibt Wer, Wann und Version und antwortet 200.

Was als Änderung zählt: ein neuer Thread, eine Antwort oder Bearbeitung durch andere, ein wieder geöffneter Thread, eine Verwerfung, eine Markierung durch andere, eine Übernahme. Eigene Kommentare, Bearbeitungen und Markierungen zählen nicht; Wiederöffnen und Übernehmen zählen auch dann, wenn der Agent es selbst war, denn Kiste speichert nicht, wer es war. Mit `since` enthält eine Gruppe nur die geänderten Punkte: `status` kann `rejected` sein und `rejection` trotzdem `null`, weil die Verwerfung älter ist. Nicht erkannt werden Vorgänge ohne eigenen Zeitstempel (eine ältere Version wieder als aktuell markieren, Archiv, Verschieben); sie erscheinen nur in einem Abruf ohne `since`.

Danach arbeitet der Agent die Punkte ab:

- **Kommentar:** `kiste comment --reply <id> "…"` (MCP: `add_comment` mit `parentId`), nachbessern, neue Version mit `kiste push --asset …`, dann `kiste comment --resolve <id> --fixed-in <n>` (MCP: `resolve_comment` mit `version`). Die behebende Version gehört zum selben Asset und ist mindestens die kommentierte; eine ältere ergibt 422 `fixed_in_before_comment`.
- **Verwerfung:** nachbessern und eine neue Version hochladen; die Verwerfung ist damit erledigt. Danach auf `review` setzen.
- **Sichtung:** auswerten (welche Seeds, welche Prompts), nichts zu erledigen.

## 9. Idempotenz und Wiederholen

Agenten laden oft über wacklige Verbindungen hoch. Geht die Antwort verloren, nachdem der Server angelegt hat, würde eine Wiederholung ein zweites Asset oder eine zweite Version anlegen. Dagegen gibt es den Header `Idempotency-Key` (ADR [0011](decisions/0011-idempotenz-und-robustheit.md)):

- Er gilt für `POST /assets`, `POST /assets/{id}/versions`, das Anlegen von Kandidaten-Sets, `POST /candidate-sets/{id}/candidates`, `POST /candidate-sets/{id}/promote` und `POST /upload-intents`. Wert: 1 bis 255 sichtbare ASCII-Zeichen ohne Leerzeichen; üblich ist eine zufällige Kennung je Vorgang (z. B. eine UUID).
- Derselbe Schlüssel, dasselbe Token, dieselbe Route und dieselbe Anfrage ergeben **die gespeicherte Antwort der ersten** statt einer neuen Anlage (24 Stunden lang, Header `Idempotent-Replayed: true`). Ein anderes Token desselben Agenten ist ein anderer Akteur.
- Derselbe Schlüssel mit anderer Anfrage: 422 `idempotency_key_reused` (nichts wird angelegt). Läuft die erste Anfrage noch: 409 `idempotency_in_progress` (später mit demselben Schlüssel wiederholen). Gespeichert werden nur Erfolge; nach einem Fehler ist der Schlüssel wieder frei.

**CLI:** `push`, `set create`, `set add` und `set promote` schicken je Aufruf einen zufälligen Schlüssel und wiederholen nach vorübergehenden Fehlern mit demselben. Scheitert ein Lauf ohne Antwort (Netz, 502/503/504, Strg+C, Zeitüberschreitung), nennt die Meldung den Schlüssel:

```bash
kiste push anker.png --new space-boys --idempotency-key 0f8c4c4e-2f0b-4b52-9a59-5f6d2d1b7e10
```

Derselbe Befehl mit demselben Schlüssel (Dateien und Reihenfolge unverändert) legt nichts doppelt an: Er bekommt die gespeicherte Antwort bzw. legt nur an, was noch fehlt (`set add` leitet je Stapel von 100 einen eigenen Schlüssel `<schlüssel>-<n>` ab). Bei `set add` darf der Schlüssel höchstens 249 Zeichen lang sein.

**MCP:** `create_asset`, `create_candidate_set`, `upload_version` und `add_candidates` nehmen `idempotencyKey` (höchstens 200 Zeichen). Kiste führt ihn je Werkzeug (`<werkzeug>:<schlüssel>`): Derselbe Schlüssel in zwei Werkzeugen sind zwei Vorgänge. Bei `add_candidates` bekommt der Agent mit demselben Schlüssel und derselben Liste dieselben URLs zurück (bis eine abgelaufen ist: dann 410 `intent_expired`, und ein neuer Schlüssel legt eine neue an).

**Ohne Schlüssel** sind Kommentare, Erledigen und Status (`add_comment`, `resolve_comment`, `set_status`, in der CLI `comment` und `status`). Nach einem Fehler ohne Antwort:

- **`set_status`, `resolve_comment`:** einfach wiederholen. Derselbe Status ändert nichts, und ein schon erledigter Thread wird ohne Fehler noch einmal erledigt (Wer, Wann und Version werden überschrieben). Hat inzwischen ein Mensch entschieden, vorher mit `list_versions` den Status ansehen: Ein wiederholtes `set_status` würde ihn überschreiben.
- **`add_comment`:** Über MCP lässt sich nicht prüfen, ob der Kommentar angekommen ist. Kein Werkzeug listet Kommentare, und `list_open_feedback` nennt einen eigenen Wurzelkommentar erst, wenn jemand anderes geantwortet hat. Nur eine eigene Antwort in einem offenen Thread steht in dessen `comments` (Abruf ohne `since`; mit `since` zählen eigene Kommentare nicht als Änderung). Wer neben MCP die CLI oder `curl` hat, sieht nach: `kiste show <projekt/asset> --json` liefert alle offenen Kommentare mit Autor (REST: `GET /api/v1/assets/{id}/comments`). Sonst gilt: lieber einen Kommentar zu viel als keinen.

## 10. Fehler im Überblick

Die Meldungen des Servers sind Deutsch; der Code ist maßgeblich.

| HTTP | Code | Bedeutung und Abhilfe |
|---|---|---|
| 400 | `validation_failed` | Die Eingabe wurde abgelehnt, auch wegen eines unbekannten Feldes (Abschnitt 12); `details` nennt die Felder. |
| 401 | `unauthorized` | Token unbekannt, widerrufen, abgelaufen oder Benutzer deaktiviert (immer dieselbe Antwort). Neues Token holen. |
| 403 | `insufficient_scope` | Dem Token fehlt `read`, `write` oder `comment`. Ein Mensch stellt ein Token mit dem Scope aus. |
| 403 | `token_not_allowed` | Die Route ist nichts für Tokens (Agenten, Tokens verwalten) oder ein beschränktes Token will ein Projekt anlegen. |
| 403 | `api_token_required` | Das Admin-Token an `/mcp`. Ein Agenten- oder persönliches Token nehmen. (An `feedback` ergibt es 403 `forbidden`: Offenes Feedback gibt es nur für Benutzer.) |
| 403 | `agent_status_forbidden` | Ein Agent wollte `approved` oder `rejected` setzen (Abschnitt 5). |
| 403 | `url_used`, `url_expired`, `issuer_not_authorized` | vorsignierte URL, siehe Abschnitt 3 |
| 404 | `not_found` | Gibt es nicht **oder** liegt in einem Projekt, das das Token nicht benutzen darf. Referenz `projekt/asset` und Projektbeschränkung prüfen. |
| 409 | `idempotency_in_progress` | Dieselbe Anfrage läuft noch; später wiederholen. |
| 409 | `set_archived`, `target_archived` | Übernehmen aus einem archivierten Set oder in ein archiviertes Asset; nichts wurde angelegt. Ein Mensch stellt es in der Web-UI wieder her. |
| 413 | `too_large` | Datei über `KISTE_MAX_UPLOAD_BYTES`. |
| 422 | `idempotency_key_reused` | Der Schlüssel gehört zu einer anderen Anfrage. Neuer Schlüssel für einen neuen Vorgang. |
| 422 | `fixed_in_before_comment` | Die behebende Version (`--fixed-in`, `version`) ist älter als die kommentierte. Die kommentierte oder eine spätere nennen. |

**Codes der CLI.** Mit `--json` steht der Code der CLI in `error.code`. Schickte der Server einen Code, kommt er als `error.serverCode` dazu, auch wenn `code` allgemeiner ist; so lässt sich auf `insufficient_scope`, `token_not_allowed` oder `validation_failed` reagieren, ohne den Text zu lesen:

```json
{"error": {"code": "forbidden", "message": "Not allowed (HTTP 403): Dem Token fehlt der Scope „comment“", "serverCode": "insufficient_scope"}}
```

`serverCode` fehlt bei Fehlern, die die CLI selbst erkennt (`usage`, `not_logged_in`, `network`, `timeout` …); Menschen sehen ihn nicht. `code` selbst nimmt den Code des Servers nur für `agent_status_forbidden`, `fixed_in_before_comment`, `set_archived`, `target_archived`, `idempotency_in_progress` und `idempotency_key_reused` weiter (und erklärt sie auf Englisch). Sonst sind die wichtigsten:

| Code | Wann |
|---|---|
| `usage` | falscher Befehl, falsche Option oder falsches Argument (Exit 2, vor jedem Request) |
| `not_logged_in` | kein Server oder kein Token: `kiste login` oder `KISTE_SERVER` und `KISTE_TOKEN` setzen (oft der erste Fehler) |
| `unauthorized` | der Server lehnt das Token ab (401) |
| `forbidden` | jedes andere 403, der Satz des Servers steht in `message`; `serverCode` nennt den Code des Servers (z. B. `insufficient_scope`) |
| `not_found` | 404 |
| `server`, `network`, `timeout`, `cancelled` | übrige HTTP-Fehler, keine Verbindung, Zeitüberschreitung (30 s je Anfrage, Uploads ohne Frist), Strg+C |
| `config` | Konfigurationsdatei nicht lesbar, nicht schreibbar oder kaputt |
| `candidate_set`, `not_a_candidate_set`, `wrong_project`, `no_version` | `push` an ein Set oder Übernahme in ein Set; `set add` und `set promote` an einem Asset; Ziel der Übernahme in einem anderen Projekt; keine aktuelle Version (`--version` angeben) |
| `exists`, `file`, `hash_mismatch`, `invalid_name` | `pull`: Zieldatei da (`--force`), Datei nicht schreibbar, SHA-256 weicht ab, unbrauchbarer Dateiname |
| `internal` | unerwarteter Fehler |

Bei MCP steht der Code des Servers immer im Fehlertext.

## 11. Beispielabläufe

Die Befehle und Ausgaben stammen aus einem Probelauf gegen einen echten Server (Namen und Texte angepasst, `https://kiste.example.org` ist die eigene Adresse). Annahmen: Projekt `space-boys`, Agent `comfy-bot` bzw. `blender-bot` mit einem Token mit `read`, `write` und `comment`.

### 11.1 ComfyUI: viele Seeds als Kandidaten-Set, Sichtung, Übernahme, Feedback, neue Version

**1. Der Agent legt einen Lauf als Kandidaten-Set ab.** ComfyUI hat 41 Bilder mit verschiedenen Seeds nach `out/` geschrieben. Das Set trägt die gemeinsame Herkunft, jeder Kandidat bringt seine eigene mit. Die PNG-Metadaten (Prompt, Seed aus ComfyUI) liest der Server selbst; `herkunft.jsonl` ergänzt, was nicht in der Datei steht. Je Zeile ein Objekt mit `file` (der Pfad wie auf der Kommandozeile) und der Herkunft der Datei (Auszug; ein 64-Bit-Seed gehört als Text hinein):

```jsonl
{"file": "out/anker_00001.png", "seed": 101, "prompt": "ein rostiger Anker"}
{"file": "out/anker_00002.png", "seed": 102, "prompt": "ein rostiger Anker"}
{"file": "out/anker_00004.png", "seed": "18446744073709551615", "prompt": "ein rostiger Anker"}
```

```bash
kiste set create space-boys "Anker, Lauf 1" --provenance '{"tool": "comfyui", "workflow": "anker-v3.json"}'
# Created candidate set space-boys/anker-lauf-1
# Web UI: https://kiste.example.org/p/space-boys/sets/anker-lauf-1
kiste set add space-boys/anker-lauf-1 out/anker_*.png --provenance-from herkunft.jsonl
# Added 41 candidates to space-boys/anker-lauf-1.
# Web UI: https://kiste.example.org/p/space-boys/sets/anker-lauf-1
# (dazu eine Tabelle: Nummer, Datei, Größe je Kandidat)
```

Mit MCP (verkürzt: der Aufruf von `add_candidates` zeigt 2 der 41 Dateien, und es folgt ein `curl` je URL):

```text
create_candidate_set {"project": "space-boys", "name": "Anker, Lauf 1",
                      "provenance": {"tool": "comfyui", "workflow": "anker-v3.json"},
                      "idempotencyKey": "run-2026-10-20-a"}                    → ref "space-boys/anker-lauf-1"
add_candidates       {"set": "space-boys/anker-lauf-1", "idempotencyKey": "run-2026-10-20-a",
                      "candidates": [{"path": "anker_00001.png", "mime": "image/png",
                                      "provenance": {"seed": 101, "prompt": "ein rostiger Anker"}},
                                     {"path": "anker_00002.png", "mime": "image/png",
                                      "provenance": {"seed": 102, "prompt": "ein rostiger Anker"}}]}
                                                                               → je Datei eine url
curl -sS --fail-with-body -T out/anker_00001.png "<url 1>"                      # je Datei, nur einmal pro URL
curl -sS --fail-with-body -T out/anker_00002.png "<url 2>"
```

Bei mehr als 100 Dateien teilt die CLI selbst in Stapel; bei MCP ruft der Agent `add_candidates` je 100 Dateien auf (mit je eigenem `idempotencyKey`).

**2. Ein Mensch sichtet im Kontaktabzug** (Web-UI, der Link steht in den Ausgaben: `https://kiste.example.org/p/space-boys/sets/anker-lauf-1`). Das Raster zeigt alle Kandidaten; Tastatur: `←`/`→` vor und zurück, `Enter` groß öffnen, `Esc` zurück, `F` Favorit, `X` verwerfen (jeweils nochmal: Markierung entfernen), `Leertaste` zum Übernehmen auswählen, `P` Auswahl übernehmen. Die Auswahl wird als neues Asset „Anker“ oder als neue Version eines bestehenden Assets übernommen; die Kandidaten bleiben im Set.

**3. Der Mensch kommentiert** die übernommene Version im Asset: „Rost zu orange, bitte mehr Blau. @comfy-bot“.

**4. Der Agent liest das Feedback.**

```bash
kiste feedback
```

```text
Open feedback: 2 groups.

space-boys/anker-lauf-1  Anker, Lauf 1  (candidate set)
  https://kiste.example.org/p/space-boys/sets/anker-lauf-1
  CANDIDATE  MARK      BY       MARKED (UTC)      SEED                  PROMOTED TO          PROMPT
  #1         rejected  @rainer  2026-10-19 22:06  101                   -                    ein rostiger Anker
  #2         favorite  @rainer  2026-10-19 22:06  102                   space-boys/anker v1  ein rostiger Anker
  #4         favorite  @rainer  2026-10-19 22:06  18446744073709551615  space-boys/anker v2  ein rostiger Anker

space-boys/anker  Anker  (asset, v2, draft)
  https://kiste.example.org/p/space-boys/a/anker
  Thread 01a15634-2de1-7000-92b7-2ed129cd99f2  v2  (yours, you are mentioned)  open since 2026-10-19 22:07 UTC
    https://kiste.example.org/p/space-boys/a/anker?v=2
    @rainer, 2026-10-19 22:07 UTC:
      Rost zu orange, bitte mehr Blau. @comfy-bot

Next call: kiste feedback --since 2026-10-19T22:07:02.751Z
```

Die Sichtung zeigt, welche Seeds gefielen (#2 und #4 sind übernommen, #1 verworfen); der Thread ist der Auftrag.

Alle Kandidaten des Sets mit Markierung, Seed und Übernahme listet bei MCP `list_versions` (seitenweise, Abschnitt 4.1). Die CLI zeigt mit `kiste show space-boys/anker-lauf-1` die Kandidaten (Nummer, Datei, Größe); Markierung, Seed und Übernahme stehen in `kiste feedback`.

```text
list_versions {"asset": "space-boys/anker-lauf-1", "limit": 3}
→ {"asset": "space-boys/anker-lauf-1", "kind": "candidate_set", "currentVersion": 41,
   "counts": {"none": 38, "favorite": 2, "rejected": 1, "total": 41, "promoted": 2},
   "url": "https://kiste.example.org/p/space-boys/sets/anker-lauf-1", "prompt": "ein rostiger Anker",
   "items": [{"number": 1, "mark": "rejected", "seed": 101, "thumbnail": true, "url": "…?c=1"},
             {"number": 2, "mark": "favorite", "seed": 102, "thumbnail": true,
              "promoted": {"ref": "space-boys/anker", "version": 1}, "url": "…?c=2"},
             {"number": 3, "mark": "none", "seed": 103, "thumbnail": true, "url": "…?c=3"}],
   "nextCursor": "3"}
list_versions {"asset": "space-boys/anker-lauf-1", "limit": 3, "cursor": "3"}    # nächste Seite, bis nextCursor fehlt
```

**5. Der Agent liefert die nächste Version**, antwortet und erledigt den Thread:

```bash
kiste push anker-v3.png --asset space-boys/anker --note "mehr Blau, Rost nur noch an den Kanten" \
  --provenance '{"tool": "comfyui", "seed": 7, "prompt": "ein rostiger Anker, mehr Blau", "sources": ["space-boys/anker@2"]}'
# Pushed anker-v3.png to space-boys/anker as version 3 (237 B)
# Web UI: https://kiste.example.org/p/space-boys/a/anker
kiste comment --reply 01a15634-2de1-7000-92b7-2ed129cd99f2 "Mache ich: v3 hat mehr Blau"
kiste comment --resolve 01a15634-2de1-7000-92b7-2ed129cd99f2 --fixed-in 3
kiste status space-boys/anker review --reason "bitte prüfen"
```

Mit MCP: `upload_version` (`asset`, `path`, `mime`, `note`, `provenance`) und `curl -sS --fail-with-body -T anker-v3.png "<url>"`, dann `add_comment` (`asset`, `body`, `parentId` = die Thread-ID), `resolve_comment` (`commentId`, `version`: 3) und `set_status` (`asset`, `status`: `review`).

**6. Der nächste Abruf** mit `--since` des letzten zeigt nur Neues:

```bash
kiste feedback --since 2026-10-19T22:07:02.751Z
# Open feedback, changed since 2026-10-19 22:07 UTC: nothing.
# Next call: kiste feedback --since 2026-10-19T22:07:09.617Z
```

### 11.2 Blender: `.blend` mit `preview-glb` und Thumbnail, 3D-Viewer mit Maßen, Verwerfen mit Begründung, neue Version

**1. Der Agent erzeugt Vorschau und Thumbnails lokal.** Kiste führt Blender nicht aus (ein Blender-Worker ist für M6 geplant); der Agent liefert die abgeleiteten Dateien selbst. Beispiel, getestet mit Blender 5.2 (die Szene braucht eine Kamera):

```python
# preview.py, Aufruf: blender -b schiff.blend --python preview.py
import bpy

scene = bpy.context.scene

# 3D-Vorschau: GLB; glTF ist in Metern und Y oben. Kiste misst die Bounding Box an dieser Datei.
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
# Uploading preview-glb rendition schiff.glb (1.9 KB)…
# Uploading thumb-256 rendition thumb-256.png (39 KB)…
# Uploading thumb-1024 rendition thumb-1024.png (574 KB)…
# Uploading schiff.blend (94 KB)…
# Created space-boys/schiff from schiff.blend (94 KB), version 1
# Web UI: https://kiste.example.org/p/space-boys/a/schiff
# Renditions: preview-glb, thumb-256, thumb-1024
```

Für spätere Versionen `--asset space-boys/schiff` statt `--new …`. Das geht nur mit der CLI: MCP kennt keine Renditions (Abschnitt 7).

**3. Ein Mensch öffnet das Asset im 3D-Viewer.** Kiste zeigt die `preview-glb` (mit dem Hinweis, dass die Hauptdatei die `.blend` ist) samt Dreiecken und Maßen in Metern. Die Maße stehen nach dem Auslesen da (ein Hintergrund-Job, Sekunden); sie stammen aus der Vorschau, und die Web-UI sagt das („aus der Vorschau“). Zum Prüfen: `kiste --json show space-boys/schiff` enthält in `versions[0].metadata.auto.model`:

```json
{"meshes": 1, "triangles": 12, "materials": 1, "textures": 0, "animations": 0,
 "boundingBox": {"min": [-1, -0.25, -0.5], "max": [1, 0.25, 0.5], "size": [2, 0.5, 1]},
 "source": "preview-glb"}
```

Achtung, glTF-Achsen: In Blender ist der Rumpf der ersten Fassung 2 × 1 × 0,5 m (x, y, z), `size` nennt 2, 0,5 und 1 (x, y oben, z). Er ist 2 m lang; die nächste Fassung soll 4 m lang sein.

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

## 12. Grenzen und strikte Eingaben

- **Unbekannte Felder ergeben 400 `validation_failed`,** und nichts wird angelegt: Ein Tippfehler wie `provenace` geht nicht still verloren. Das gilt für alles, womit Agenten anlegen und ändern: Assets (auch `POST /assets` mit `version`, `PATCH /assets/{id}`), Versionen, Kommentare, Kandidaten-Sets und Kandidaten, Upload-Absichten, dazu Status, Markieren, Übernehmen, Download-URLs und Tokens. Noch nicht strikt (unbekannte Felder werden ignoriert) sind unter anderem `POST /comments/{id}/resolve`, `PATCH /comments/{id}`, `PUT /assets/{id}/tags`, Projekte und `POST /assets/{id}/move`. Agenten und Skripte schicken nur dokumentierte Felder; CLI und MCP-Werkzeuge tun das.
- **Die Kommentarliste ist seitenweise:** `GET /assets/{id}/comments` liefert höchstens `limit` Kommentare (Standard 100, höchstens 200) und `nextCursor`, bis er fehlt. Eine Seite kann einen Thread teilen: Antworten verweisen per `parentId` auf ihren Wurzelkommentar, vielleicht auf der nächsten Seite. `kiste show` blättert selbst; kein MCP-Werkzeug listet Kommentare, Agenten lesen sie über `list_open_feedback`.
- **Die Web-UI wertet in der Herkunft nur `prompt` und `seed` aus.** `workflow` und `sources` liest noch nichts (Abschnitt 6).
- **`projekt/asset@3`** versteht keine Referenz in CLI, MCP oder API (`by-ref`); Versionen gibt man mit `--version` bzw. `version` an.
- **Renditions nur über CLI `push`** und REST; MCP und `kiste set add` kennen sie nicht (Abschnitt 7).
- **Kein Befehl und kein Werkzeug listet Projekte.** Den Slug nennt ein Mensch.
- **Kein Blender-Worker** (M6): Vorschau und Thumbnail einer `.blend` kommen vom Agenten.
- **Keine Webhooks** (P2): Der Agent holt sein Feedback ab (Abschnitt 8).
