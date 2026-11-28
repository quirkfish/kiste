# ADR 0020: Auswahl mit Agenten-Favorit, Projekte von Agenten

- Status: angenommen (Entscheidung Rainer, 04.11.2026)
- Datum: 04.11.2026
- Ersetzt [ADR 0014](0014-ausgang-eines-laufs.md) und den Nachtrag #289 in [ADR 0012](0012-web-ui-werkstatt-und-bibliothek.md), ändert [ADR 0006](0006-kandidaten-sets-als-sonder-assets.md) (Markierung, Übernahme) und [ADR 0016](0016-projektrollen-und-mitgliedschaft.md) (Projekte anlegen). Ersetzt Issue #291.
- Geändert durch [ADR 0021](0021-eingang-nur-fuer-fragen.md): Ein Set mit Favorit und Prüfbitten warten nicht mehr im Eingang; Rohmaterial-Sets mit gebauten Versionen; „Passt“ ändert die aktuelle Version nicht, „Nehmen“ geht auch an der Wahl, wenn ihre Version nicht die aktuelle ist; der Thread „Gewählt …“ hängt am Kandidaten; auf der Set-Seite bleibt man nach einer Entscheidung; „Gewählt“ erst nach einer Entscheidung eines Menschen.
- Geändert durch [ADR 0025](0025-besetzung-und-durchgang.md): „Passt“ und „Nehmen“ geben die Version der Wahl frei (statt „Freigeben ist ein eigener Schritt“); der Reiter „Kandidaten-Sets“ entfällt, die Läufe stehen am Asset.

## Kontext

Rainer (04.11.2026): „Ich will ganz einfach aus mehreren Kandidaten einen auswählen können, eventuell aber auch mehrere behalten. Der Agent soll seinen Favoriten auch markieren können. Solange man nichts anderes wählt, kann er dann mit seinem Favoriten schon einmal weiter arbeiten. Oft kommt man nicht hinterher mit dem Auswählen. Das soll die Arbeit nicht behindern. Außerdem sollen Agenten selbst Projekte anlegen können.“

Heute beantworten drei Mechanismen dieselbe Frage („welcher?“): die Markierung je Kandidat (`none`/`favorite`/`rejected`, ein gemeinsames Feld für Agent und Mensch), die Übernahme je Kandidat (Ziel wählen, unumkehrbar) und der Ausgang am Set (`refine`/`none` mit Gründen, Notiz, Basis und `rejectAll`). Dazu kommen im Web eine Häkchen-Auswahl, das Finale mit „Bester“, Punkten und „Übernehmen & verbessern“ und eine Schrittleiste. Der Agent liest die Wahl aus vier Signalen zusammen und hat keinen Stand, mit dem er weiterarbeiten darf; ein Folge-Set, das er vor der Entscheidung anlegt, schließt sie nicht. Auf dem NAS haben 95 % der Sets höchstens sechs Kandidaten, das Finale wurde nie erreicht (kein Set hat zwei Favoriten, #291).

## Entscheidung

### Begriffe

- **Favorit:** der Kandidat, den der Agent empfiehlt; höchstens einer je Set.
- **Wahl:** der Kandidat, der gilt. Zuerst der Favorit, dann der, den ein Mensch nimmt.
- **Ziel:** das normale Asset (`kind = asset`), in dem die Wahl als Version liegt.
- **Behalten:** ein weiterer Kandidat als eigenes, neues Asset.
- **Entscheidung:** Ein Mensch schließt das Set ab, mit „Passt“, „Nehmen“ (beide `picked`) oder „Keiner passt“ (`none`).
- **Überholt:** Es gibt ein neueres Set mit demselben Ziel, das entschieden ist oder selbst wartet (aktiv, mit mindestens einem Kandidaten). Ein leerer oder archivierter, unentschiedener Lauf überholt nicht, sonst wartete für das Ziel gar nichts mehr.

### Agent

Gilt für Agenten-Tokens (Konten der Art `agent`); die Anleitung verlangt für diese Schleife ein eigenes Agenten-Token.

1. **Set anlegen** (`POST /projects/{project}/candidate-sets`, MCP `create_candidate_set`, `kiste set create --target`) nimmt optional `target`: Ref oder ID eines bestehenden Assets der Art `asset` im selben Projekt, nicht archiviert. Ein ungültiges Ziel ergibt 422, ein für das Token unsichtbares sieht aus wie ein unbekanntes, wie heute beim Übernehmen. Ohne `target` erbt ein Set mit `derivedFrom` das Ziel seiner Vorgänger, wenn sie genau eines haben; nennen sie verschiedene, ergibt es 422, und der Agent gibt `target` an. Das Ziel lässt sich danach nicht mehr ändern. `derivedFrom` bleibt sonst unverändert.
2. **Favorit setzen:** `PUT /candidate-sets/{id}/favorite {number}`, MCP `set_favorite`, `kiste set favorite <projekt/set> <n>`, mit `Idempotency-Key`, Scope `write`, nur Agenten-Tokens (sonst 403 `agent_only`). In einer Transaktion:
   - Der Kandidat wird wie beim heutigen Übernehmen eine neue, **aktuelle** Version des Ziels (gleiche Blobs, Renditions, Metadaten, Herkunft plus `candidate: { set, number }`, Ersteller bleibt der des Kandidaten, Status Entwurf). Liegt der Kandidat schon als Version im Ziel (ein früherer Favorit), wird diese wieder aktuell, statt eine zweite anzulegen.
   - Ohne Ziel entsteht ein neues Asset im Projekt des Sets, benannt nach dem Set ohne Laufangabe (`suggestName` aus `apps/web/src/lib/promote.ts` wandert nach `packages/core`); es wird das Ziel des Sets.
   - Favorit und Wahl zeigen auf den Kandidaten. Ein neuer Favorit vor der Entscheidung ersetzt den alten genauso.
   - Nach einer Entscheidung: 409 `set_decided`.
   - Die Antwort trägt das Set mit `favorite`, `pick` und `target` (Ref, Version, Link). Mit `projekt/asset` des Ziels arbeitet der Agent sofort weiter (`kiste pull`, `get_download_url`).
3. **Ohne Favorit** entsteht nichts; das Set wartet auf einen Menschen, und der Agent hat noch nichts zum Weiterarbeiten.
4. **Kandidaten hinzufügen** an ein entschiedenes Set ergibt 409 `set_decided` (auf allen drei Wegen: `add_candidates`, Upload-Absicht, `POST /assets/{id}/versions`); der Agent legt ein Folge-Set an.
5. **Feedback** (`list_open_feedback`, `kiste feedback`): Die Gruppe eines Sets trägt statt `marks` und `outcome` nur noch `decision` {`kind`, `pick` (Nummer, Ref und Version im Ziel), `favorite` (Nummer oder `null`), `reasons`, `note`, `by`, `at`}.
   - `picked` ist Information und erscheint wie bisher die Sichtung nur im `since`-Fenster (ohne `since` sieben Tage).
   - `none` bleibt offen wie heute der Ausgang: bis zu einem Folge-Set mit `derivedFrom` auf dieses Set, das nach der Entscheidung angelegt wurde.
   - Hat ein Mensch einen anderen als den Favoriten genommen, sieht der Agent dazu einen offenen **Thread** an der neuen Version (siehe „Nehmen“). Er erledigt ihn mit `resolve_comment`, wenn er nachgezogen hat. Kein neuer Feedback-Typ.
   - Eine bei „Keiner passt“ verworfene Wahl erscheint als offene Verwerfung des Ziels, wie jede verworfene Version (offen, solange sie die aktuelle ist).
6. Agenten setzen nie eine Entscheidung: `PUT /candidate-sets/{id}/decision` mit einem Agenten-Token ergibt 403 `agent_decision_forbidden`, wie `agent_status_forbidden` beim Status.

### Mensch

- **Eingang „Wartet auf dich“:** Ein Set wartet, solange es keine Entscheidung hat, mindestens einen Kandidaten hat und nicht überholt ist (dazu wie bisher: aktiv, Rolle ab Bearbeiter). Markierungen und Übernahmen spielen keine Rolle mehr. Überholte Sets bleiben über ihre Seite und die Suche erreichbar und lassen sich dort weiter entscheiden; die letzte Handlung bestimmt die aktuelle Version des Ziels. „Wartet auf Agenten“ zeigt wie bisher `none`-Entscheidungen ohne Folge-Set und offene Threads, dazu die Verwerfung des Ziels (zwei Einträge für ein „Keiner passt“ mit Wahl sind gewollt; ein Folge-Set mit Favorit im selben Ziel schließt beide).
- **Ansicht:** Die Kandidaten liegen nebeneinander (bis sechs füllen die Breite, #289). Der Favorit trägt „Favorit des Agenten“, die Wahl „Gewählt“ mit Link aufs Ziel, behaltene Kandidaten „Behalten“ mit Link auf ihr Asset. Ein entschiedenes Set zeigt ein schlankes Band („Entschieden: Keiner passt · Rainer · 04.11. · Gründe · Notiz“, ohne Zurücknehmen). Dieselbe Ansicht gilt im Eingang und auf der Seite des Sets (`/p/<projekt>/sets/<set>`, bleibt für große Sets, die Einzelansicht, Umbenennen, Verschieben und Archivieren).
- **Aktionen** (Rolle ab Bearbeiter, sonst unsichtbar; nach einer Entscheidung bleiben alle stehen):
  - **Passt** (nur, wenn es eine Wahl gibt): `PUT /candidate-sets/{id}/decision {kind: "picked", number}` mit der Nummer der angezeigten Wahl. Der Server behandelt es wie „Nehmen“ dieses Kandidaten: Hat der Agent inzwischen einen anderen Favoriten gesetzt, gilt trotzdem der, den der Mensch gesehen hat. Das Ziel bleibt Entwurf; Freigeben ist ein eigener Schritt am Asset. Weiter zum nächsten wartenden Set.
  - **Nehmen** an einer Kachel: `PUT /candidate-sets/{id}/decision {kind: "picked", number}`. Der Kandidat wird die Wahl, genauso wie beim Favoriten (neue aktuelle Version des Ziels oder seine schon vorhandene Version wird wieder aktuell; ohne Ziel ein neues Asset, das das Ziel wird). War diese Version verworfen (nach „Keiner passt“), setzt der Server sie auf Entwurf zurück. Weicht der Kandidat vom Favoriten ab, legt der Server in derselben Transaktion einen Thread an der Version an, Autor ist der Mensch, Text „Gewählt: #3 statt deines Favoriten #2.“; einen offenen Thread dieser Art aus einer früheren Wahl desselben Sets erledigt er dabei. Weiter zum nächsten wartenden Set.
  - **+ Behalten** an einer Kachel: `POST /candidate-sets/{id}/promote` mit `new-asset`, Name ist der Dateiname der Hauptdatei ohne Endung. Keine Entscheidung, man bleibt im Set. Geht an jedem Kandidaten außer der Wahl und schon behaltenen, auch an einem verdrängten Favoriten.
  - **Keiner passt …**: `PUT /candidate-sets/{id}/decision {kind: "none", reasons?, note?}`, die fünf Gründe und die Notiz (höchstens 2000 Zeichen) wie bisher. Gibt es eine Wahl, bekommt ihre Version im selben Zug den Status `rejected`, mit der Notiz als Begründung; spätere Versionen, die der Agent darauf gebaut hat, bleiben, wie sie sind. Die Wahl bleibt gespeichert (`decision.pick` ist gefüllt). Weiter zum nächsten wartenden Set.
  - **Rückgängig:** Jede der vier Aktionen wird 5 s zurückgehalten und lässt sich in dieser Zeit ohne Spuren abbrechen; der Server sieht bis dahin nichts. Wird die Seite in dieser Zeit verlassen oder neu geladen, geht die Aktion sofort raus (`fetch` mit `keepalive` bei `pagehide`); Abmelden sendet sie vorher. Scheitert sie (z. B. 403, weil die Rolle inzwischen fehlt, oder keine Verbindung), bleibt ein Hinweis stehen, bis man ihn schließt, mit „Zum Set“ und „Erneut versuchen“ (derselbe `Idempotency-Key`). Danach korrigiert man mit den normalen Mitteln: Eine erneute Entscheidung ersetzt die alte (z. B. erst „Keiner passt“, dann doch „Nehmen“; entscheiden zwei Menschen fast gleichzeitig, gilt die spätere), ein behaltenes Asset archiviert man. Ein Zurücknehmen der Entscheidung (`DELETE`) gibt es nicht mehr.
- **Entfällt im Web:** Stern, ✕, Häkchen und Auswahlleiste, Filter nach Markierung, „Bester“, Schrittleiste, das Finale (Route, Seite, Punkte, „Übernehmen & verbessern“), der Übernehmen-Dialog mit Zielsuche, „Neuer Lauf“, das Band des Ausgangs mit „Zurücknehmen“, die Liste fehlgeschlagener Markierungen. Bibliothek, Suche und Set-Listen zeigen statt Markierungszählern „n Kandidaten“ und, wenn es eine gibt, die Wahl.

### Datenmodell und API

- **Migrationen** (in den Schritten der Umsetzung, siehe Issues):
  - `candidates`: `mark`, `marked_by`, `marked_at` und der Index `candidates_marked` entfallen. Neu `target_version_id` (die Version des Kandidaten im Ziel, falls er je Favorit oder Wahl war). `promoted_version_id` heißt fachlich „behalten als“ und gilt nur noch für eigene Assets.
  - `assets` (nur Sets): neu `set_favorite_id` und `set_pick_id` (beide auf `versions.id`, ein Kandidat des Sets), `set_target_id` (auf `assets.id`) und `set_pick_thread_id` (auf `comments.id`, der zuletzt angelegte Thread „Gewählt: … statt …“). `set_outcome` heißt fachlich Entscheidung und nimmt `picked` | `none` statt `refine` | `none`; `set_outcome_basis` entfällt; Gründe, Notiz, `by` und `at` bleiben.
  - **Altdaten:** `refine` wird `none` (Gründe und Notiz bleiben). Ein Set ohne Ausgang mit übernommenen Kandidaten wird `picked`: `by`/`at` der letzten Übernahme, Wahl ist der zuletzt übernommene Kandidat, Ziel dessen Asset; Kandidaten, deren Übernahme im Ziel liegt, tragen sie danach als `target_version_id` statt als `promoted_version_id`. Ein Set ohne Ausgang, dessen Kandidaten alle verworfen sind, wird `none` mit `by`/`at` der letzten Markierung. Alle anderen Sets warten wie neue ohne Favorit.
- **Routen:** neu `PUT /candidate-sets/{id}/favorite` und `PUT /candidate-sets/{id}/decision` (beide idempotent; `decision` mit Scope `write`, bei `none` zusätzlich `comment`, wie heute der Ausgang). Es entfallen `PATCH /candidate-sets/{id}/candidates` (Markieren), `PUT` und `DELETE /candidate-sets/{id}/outcome` und der Filter `?mark=` an `GET /candidate-sets/{id}`. `POST /candidate-sets/{id}/promote` bleibt nur mit `new-asset` (Behalten, `kiste set promote --new`); das Ziel `new-version` und `kiste set promote --asset` entfallen, ein Kandidat kommt nur über Favorit oder Wahl in ein bestehendes Asset.
- **Audit:** neu `set.favorite_set` und `set.decided` (Art, Nummer, ersetzte Entscheidung); `candidates.promoted` und `asset.created` bleiben. Alte Zeilen `set.outcome_set`/`set.outcome_cleared` bleiben lesbar, ihre Beschriftungen auch.

### Projekte von Agenten

- `POST /projects` erlaubt zusätzlich **Agenten-Tokens ohne Projektbeschränkung** (gespeicherte Projektliste leer) mit Scope `write`. Beschränkte Agenten-Tokens und persönliche Tokens von Menschen bekommen weiter 403 `token_not_allowed`, Sessions ohne globales Admin-Recht weiter 403 `admin_required`.
- Die Route bekommt `Idempotency-Key`, damit ein wiederholter Aufruf kein zweites Projekt anlegt. Ist der Slug (angegeben oder aus dem Namen) schon vergeben, bekommt ein Agent 409 `slug_taken` mit dem vorhandenen Projekt, statt dass wie in der Web-UI eine Zahl angehängt wird. So erkennt ein Agent in einer neuen Sitzung, dass es das Projekt schon gibt.
- Das neue Projekt hat keine Mitglieder. Globale Admins sehen es wie jedes Projekt, das anlegende Token sofort (es reicht in alle Projekte). Weitere Mitglieder trägt ein Admin bei Bedarf ein.
- Neu: MCP `create_project` {`name`, `slug?`, `description?`, `idempotencyKey?`} und `kiste project create <name> [--slug] [--description]`. Audit wie bisher `project.created`, mit dem Agenten als Akteur.

## Begründung

- Eine Frage, ein Wert: die **Wahl**. Der Agent wartet nie: Sein Favorit ist sofort ein echtes Asset mit stabiler Ref, und eine spätere Wahl des Menschen ist eine Version desselben Assets. Die Ref des Agenten bleibt gültig und zeigt auf die Wahl des Menschen.
- Wer nicht hinterherkommt, sieht nur den neuesten Lauf je Ziel; ältere Läufe stehen nicht im Weg.
- Fast alles gibt es schon: Übernehmen, aktuelle Version, Status `rejected` mit offener Verwerfung, Threads mit `resolve_comment`, die Schließung über `derivedFrom`. Neu sind wenige Spalten, zwei Routen und die Werkzeuge für Favorit und Projekt.
- Unbeschränkte Tokens erreichen jedes neue Projekt ohnehin; für beschränkte bliebe die Frage, wie sie an ihr neues Projekt kommen (ADR 0008). Bis #232 durften unbeschränkte Tokens schon Projekte anlegen.

## Verworfen

- **Wahl nur als Markierung im Set:** Der Agent arbeitete mit `projekt/set#2`; entscheidet der Mensch anders, zeigt diese Ref weiter auf den alten Kandidaten.
- **Das Set wird selbst das Asset** (aktuelle Version = Wahl): Versionen eines Sets wären Alternativen statt Verlauf, das bräche Versionsliste, Vergleich und Feedback.
- **Weitere behaltene Kandidaten als Versionen** desselben Assets: Serien und Alternativen sind eigene Dinge.
- **Eigener Feedback-Typ „Auswahl geändert“** mit eigenem Quittieren: neuer Mechanismus, in den Kommentaren unsichtbar.
- **Favorit mit persönlichem Token:** Ersteller der Kandidaten und wählender Mensch wären dieselbe Person; eigene Threads und eigene Entscheidungen erscheinen nicht im eigenen Feedback, der Agent erführe von der Umentscheidung nichts.
- **„Passt“ ohne Nummer:** Setzt der Agent nach dem Ansehen einen neuen Favoriten, bestätigte der Mensch einen Kandidaten, den er nie gesehen hat.
- **Ein eigener Scope „Projekte anlegen“** (ADR 0008 verwarf feinere Scopes), **Aussteller wird Projekt-Admin**, **Agent nennt Mitglieder**: mehr Regeln für einen Fall, in dem Rainer der einzige Admin ist.
- **#291** (ein Klick, nur Web): ändert den Server nicht und gibt dem Agenten weder Favoriten noch Stand.

## Konsequenzen

- In der Bibliothek stehen Entwürfe aus Agenten-Favoriten auch für Sets, die noch niemand gesehen hat. Das ist gewollt: „Solange man nichts anderes wählt“, gilt der Favorit.
- Nennt der Agent ein bestehendes Ziel, wird sein Favorit sofort dessen aktuelle Version, auch über einer freigegebenen. Wer die freigegebene braucht, spricht sie mit ihrer Nummer an.
- Entscheidet ein Mensch später ein überholtes Set, wird dessen Wahl die aktuelle Version des Ziels, auch über dem Favoriten eines neueren Laufs; der Agent sieht dazu den Thread.
- Wer einem Agenten Projekte erlauben will, muss ihm ein Token für alle Projekte geben. Menschen ohne Admin-Recht sehen Projekte von Agenten erst, wenn ein Admin sie einträgt.
- Mehrere Personen bewerten unabhängig (F-24, P2) entfällt mit der Markierung.
- Anzupassen: Anforderungen (Glossar „Kandidaten-Set“, F-21, F-22, F-24, F-25, F-26, F-62, F-63, F-64, F-72, F-115), `docs/agents.md`, README, die Hinweise in ADR 0006, 0012, 0014 und 0016, MCP-Anweisungen (`SERVER_INSTRUCTIONS`, `HINTS`) und die Hilfe der CLI.
- Grob 3.500 bis 4.000 Zeilen Quelltext und 4.500 Zeilen Tests fallen weg (Finale, Ausgang, Markierungen, Übernehmen-Dialog, Schrittleiste).
