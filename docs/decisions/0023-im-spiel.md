# ADR 0023: „Im Spiel“ aus einer Liste im Repo des Verbrauchers

- Status: angenommen (Entscheidung Rainer, 25.11.2026: Liste im Spiel-Repo, gepflegt von `kiste pull`, gemeldet von `kiste sync`)
- Datum: 25.11.2026
- Geändert durch [ADR 0026](0026-verbraucher-je-projekt.md): Statt genau einer Liste je Projekt (Nr. 4) gibt es eine je Projekt und Verbraucher (dem Namen aus `kiste.json`); im Spiel ist ein Asset, solange irgendein Verbraucher es meldet.

## Kontext

Rainer (25.11.2026): Wird eine UI eine Woche später komplett als Version 2 neu gemacht, muss erkennbar sein, welche
Version das Spiel gerade benutzt. Gefiltert werden soll nach drei Zuständen: **im Spiel**, **nicht mehr im Spiel**
(früher benutzt, aktiv dagegen entschieden) und **noch nie im Spiel**. Assets, die nicht mehr im Spiel sind, will er
später gezielt löschen können (eigenes Issue, F-94).

Kiste kennt heute nichts davon. `set_built` heißt „aus Rohmaterial gebaut“, „freigegeben“ heißt „gefällt“, beides
nicht „wird benutzt“. Ein Flag, das der Agent pro Version setzt, veraltet: Vergisst er beim Entfernen das Abmelden
einmal, lügt der Filter. Zuverlässig weiß nur das Repo des Spiels, was es benutzt.

## Entscheidung

1. **`kiste.json` im Repo des Spiels** ist die Quelle. Sie enthält je Eintrag den lokalen Pfad (relativ zur Datei),
   die Referenz `projekt/asset`, die Versionsnummer und die SHA-256 der Datei. `kiste init` legt sie im aktuellen
   Verzeichnis an.
2. **`kiste pull` pflegt sie.** Findet `pull` eine `kiste.json` (aufwärts vom Zielpfad gesucht, wie Git sein `.git`),
   trägt es die geholte Datei ein oder ersetzt den Eintrag für denselben Pfad. Ohne `kiste.json` ändert sich an `pull`
   nichts: keine ungefragten Dateien in fremden Verzeichnissen.
3. **`kiste sync` meldet sie.** Es prüft jede Datei: Fehlt sie, fällt der Eintrag aus der Liste (und aus
   `kiste.json`). Weicht die SHA-256 ab, bleibt sie im Spiel, wird aber als **lokal geändert** gemeldet. Dann schickt
   `sync` die vollständige Liste je Kiste-Projekt an den Server (`PUT /projects/{slug}/usage`, Scope `write`).
4. **Der Server ersetzt, statt zu addieren.** Pro Projekt gibt es genau eine Liste. Je Version hält eine Tabelle
   `usage` (Version, Pfad, `since`, `until`, `modified`) fest, wann sie in die Liste kam und wann sie herausfiel. Was
   nicht mehr gemeldet wird, bekommt `until`; kommt es zurück, entsteht eine neue Zeile. Dieselbe Liste zweimal zu
   senden, ändert nichts. Jeder Sync, der etwas ändert, schreibt `usage.synced` ins Audit-Log.
5. **Drei Zustände je Asset**, abgeleitet: *im Spiel* (eine Version hat eine offene Zeile), *nicht mehr im Spiel*
   (Zeilen, keine offen), *nie im Spiel* (keine Zeilen).
6. **Sichtbar** als Filter in der Bibliothek und in `search_assets`, als Marke „Im Spiel“ an Karte, Zeile und Version.
   Ist die aktuelle Version eine andere als die im Spiel, steht dort „Spiel nutzt v2“. `get_asset` liefert den Zustand,
   die Versionen im Spiel samt Pfad und das Datum des letzten Syncs.
7. **Der Skill `kiste`** sagt dem Agenten: Im Spiel-Repo einmal `kiste init`, Assets nur mit `kiste pull` holen,
   nach jedem Ein- oder Ausbau `kiste sync`.

## Begründung

Der Agent holt Assets ohnehin mit `pull`; Eintragen kostet ihn nichts. Entfernen erkennt `sync` am fehlenden File,
nicht an der Disziplin des Agenten. Die SHA-256 deckt zusätzlich auf, wenn eine Datei im Spiel nachträglich verändert
wurde, ohne dass Kiste davon weiß.

## Verworfen

- **Flag pro Version per MCP** (`set_in_use`): wenig Code, aber jedes vergessene Abmelden ist ein falscher Filter.
- **Liste, die der Agent selbst schreibt und per MCP meldet**: verschiebt dasselbe Problem nur in eine Datei.
- **Mehrere Listen pro Projekt** (z. B. Spiel und Trailer): nicht in Sicht. Kommt es, erhält die Liste einen Namen.

## Konsequenzen

- Am CLI vorbei kopierte Dateien sieht Kiste nicht. Das ist eine bewusste Lücke, der Skill verbietet es.
- Der Zustand ist nur so frisch wie der letzte `sync`; das Datum steht deshalb daneben. Ein Git-Hook im Spiel-Repo
  kann `sync` automatisieren, gehört aber nicht zu Kiste.
- Archivieren und Löschen (F-94) können „im Spiel“ als Schutz nutzen: Ein Asset im Spiel löscht man nicht versehentlich.
