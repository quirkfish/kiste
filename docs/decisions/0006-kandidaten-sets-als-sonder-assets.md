# ADR 0006: Kandidaten-Sets als Sonder-Assets

- Status: angenommen (Entscheidung Rainer, 19.10.2026)
- Datum: 19.10.2026
- Geändert durch [ADR 0020](0020-auswahl-mit-agenten-favorit.md): Markierungen (`mark`) entfallen; statt dessen Favorit des Agenten, Wahl, Ziel und Entscheidung. Übernehmen gibt es nur noch als „Behalten“ in ein neues Asset; in ein bestehendes Asset kommt ein Kandidat über Ziel und Wahl. Das Modell „Set als Asset, Kandidat als Version“ bleibt.

## Kontext

Ein Agent legt die Varianten eines Laufs als Kandidaten-Set ab, z. B. 41 ComfyUI-Bilder mit verschiedenen Seeds (F-20). Menschen sichten sie im Kontaktabzug, markieren sie (Favorit, verworfen) und übernehmen einzelne als neues Asset oder als neue Version eines bestehenden Assets (F-21, F-22); Kommentare gibt es auch an Kandidaten (F-23). Nicht übernommene Kandidaten bleiben archiviert und durchsuchbar (Abschnitt 3 der Anforderungen).

Ein Kandidat braucht damit alles, was eine Version schon hat: Dateien als Blobs, automatische Metadaten (der Prompt aus dem PNG), Thumbnails, mitgelieferte Renditions, Kommentare und Volltext. Diese Pipeline ist fest an Versionen gebunden: `renditions.version_id` und `comments.version_id` verweisen auf eine Version, die Jobs (`createThumbnails`, `applyAutoMetadata`, `versionJobHandlers`, `enqueueVersionJobs`) arbeiten mit einer Versions-ID, und der Volltextindex hat eine Zeile je Asset.

## Entscheidung

- **Ein Set ist ein Asset der Art `candidate_set`.** Neue Spalte `assets.kind` (`asset` | `candidate_set`, Standard `asset`, Migration 0010). **Jeder Kandidat ist eine Version des Sets**: Kandidaten-ID ist die Versions-ID, Kandidaten-Nummer die Versionsnummer.
- **Tabelle `candidates`** (`version_id` als Schlüssel, `mark` = `none`/`favorite`/`rejected`, `promoted_version_id`, `marked_by`, `marked_at`): zu jeder Version eines Sets genau eine Zeile. Sie entsteht beim Anlegen der Version (`insertVersion`), auch über die allgemeine Route `POST /assets/{id}/versions`.
- **Gemeinsame Herkunft** (z. B. Werkzeug, Workflow) steht in `assets.shared_provenance` (nur bei Sets) und geht beim Anlegen in die Herkunft jedes Kandidaten ein; dessen eigene Werte (Seed, Prompt) gewinnen. Eine eigene Set-Tabelle gibt es nicht.
- **API:** `POST`/`GET /projects/{project}/candidate-sets` (Liste mit Anzahl je Markierung), `GET /candidate-sets/{id}` (mit Kandidaten, Filter nach Markierung, Cursor), `POST /candidate-sets/{id}/candidates` (bis zu 100 je Request, alle oder keiner, Blobs vorher hochgeladen), `PATCH /candidate-sets/{id}/candidates` (Markierung für einen oder mehrere), `POST /candidate-sets/{id}/promote`.
- **Übernehmen** legt im Ziel (neues Asset im Projekt des Sets oder ein bestehendes Asset der Art `asset` im selben Projekt) je Kandidat eine neue Version an, in der angegebenen Reihenfolge. Sie verweist auf dieselben Blobs, bekommt Kopien der Rendition-Zeilen (gleiche Blobs, Quelle `generated`/`uploaded` bleibt), Notiz und Metadaten samt `auto`. Ihre Herkunft ist die des Kandidaten plus `candidate: { set, number }`, Ersteller bleibt, wer den Kandidaten angelegt hat. `promoted_version_id` wird gesetzt; ein schon übernommener Kandidat ergibt 409. Danach läuft der Metadaten-Job wie bei jeder Version, ein Thumbnail-Job nur, wenn dem Kandidaten noch Thumbnails fehlten.
- **Volltext:** Ein Set hat wie jedes Asset eine Zeile; die Spalte `prompt` enthält die Prompts aller Kandidaten (gleiche nur einmal) statt nur den der aktuellen Version. `searchAssets` sucht standardmäßig nur `kind = asset`, mit `kind=candidate_set` nur Sets; Treffer tragen `kind`.
- **Allgemeine Routen** für Details, Versionen, Dateien, Renditions, Status und Kommentare gelten für beide Arten. „Als aktuell markieren“ ist bei Sets nicht sinnvoll und ergibt 422. `current_version_id` eines Sets zeigt auf den neuesten Kandidaten; das liefert Typ und Vorschaubild, hat aber keine fachliche Bedeutung.

## Begründung

- **Kein Umbau der Pipeline:** Metadaten-Extraktion, Thumbnails, Renditions, Kommentare (#44), Datei-Downloads und Volltext laufen für Kandidaten ohne eine Zeile neuen Pipeline-Code.
- **Übernehmen ist billig:** Blobs sind per SHA-256 adressiert und Renditions verweisen auf Blobs; die übernommene Version besteht nur aus neuen Zeilen, hat sofort Thumbnails und legt keinen neuen Blob an.
- Ein Kandidat ist fachlich ein unveränderlicher Stand mit Hauptdatei, Herkunft und Metadaten, also eine Version. Die Unterschiede (Markierung, Übernahme) passen in eine schmale Zusatztabelle.

## Verworfen

- **Eigene Tabellen** (`candidate_sets`, `candidates` mit eigenen Dateien, Renditions und Kommentaren): Renditions, Kommentare und Jobs hängen an `version_id`. Eigene Tabellen hätten polymorphe Verweise (`owner_type`/`owner_id`) oder doppelte Tabellen, eigene Job-Handler, eine zweite Kommentar-Zuordnung und einen zweiten Volltextindex gebraucht, oder einen Umbau aller Versions-Funktionen. Der Gewinn wäre nur, dass Sets in Asset-Listen nicht herausgefiltert werden müssen.
- **Kandidaten als normale Assets mit gemeinsamem Tag:** 41 Assets je Lauf würden Listen und Suche fluten; Markierung und Übernahme hätten keinen Ort.

## Konsequenzen

- **Wo Sets herausgefiltert werden** (Standard `kind = asset`):
  - `searchAssets` (`GET /search`, damit Asset-Liste und Projektansicht der Web-App und der Filter „offene Kommentare“),
  - `listAssets` (`GET /assets`, Parameter `kind`),
  - Tag-Vorschläge mit Zählern (`suggestTags`, `GET /tags`): nur Tags normaler Assets,
  - offene Verwerfungen (`openRejections`): Ein Set hat keine fachlich aktuelle Version; verworfene Kandidaten sind Markierungen.
- **Bewusst nicht gefiltert:** `GET /assets/{id}` und `GET /assets/by-ref` (die Antwort trägt `kind`), Versions-, Datei-, Rendition-, Status- und Kommentar-Routen sowie Archivieren, Umbenennen, Tags und Verschieben. Eine Version über `POST /assets/{id}/versions` an ein Set ist ein neuer Kandidat.
- **Jede neue Liste, jeder Zähler und jeder Feed über Assets muss `kind` beachten**, z. B. Boards, `list_open_feedback` (#51, dort gehören Kommentare an Kandidaten dazu) und Exporte.
- Sets und Assets teilen sich die Slugs eines Projekts: Ein Set „Anker“ belegt `anker`.
- `status` und `currentVersion` eines Sets beschreiben nur den neuesten Kandidaten; Oberflächen zeigen bei `kind = candidate_set` die Zähler. Den Status eines Kandidaten zu setzen ist technisch möglich, wirkt aber nirgends.
- Ändert sich ein Kandidat (z. B. der Metadaten-Job bringt den Prompt), wird das Set neu indiziert. Eine Neuindizierung ist linear in der Zahl seiner Kandidaten; da jeder Kandidat seinen eigenen Job hat und jeder Job neu indiziert, ist die Neuindizierung eines Sets über alle Kandidaten-Jobs insgesamt quadratisch (bei 100 Kandidaten rund 100 × 100 gelesene Prompts), nicht linear. Ein Stapel von bis zu 100 Kandidaten indiziert beim Anlegen einmal. N-3 bleibt im Lasttest (100.000 Versionen, davon 2.000 in 50 Sets) deutlich unter 300 ms.
- Wer übernommen hat, wird nicht gespeichert, nur das Ergebnis (`promoted_version_id`); bei Bedarf kommt `promoted_by` dazu.
- Bewertungen mehrerer Personen (F-24, P2) brauchen eine Tabelle Markierung je Person; `candidates.mark` bleibt die gemeinsame Markierung.
- Wird ein Set verschoben, bleiben schon übernommene Versionen im alten Projekt; neue Übernahmen gehen ins neue.
