# ADR 0014: Ausgang eines Laufs und Herkunftskette

- Status: angenommen (Entscheidung Rainer, 20.10.2026)
- Datum: 20.10.2026

## Kontext

Ein Kandidaten-Set ist ein Asset der Art `candidate_set`, jeder Kandidat eine Version (ADR 0006). Ein Mensch markiert Kandidaten (`none`/`favorite`/`rejected`) und übernimmt einzelne. Das Feedback an den Agenten kennt heute: Kommentare an Kandidaten, Markierungen („Sichtung“) und Übernahmen. Es fehlen:

- **„Keiner passt“**: Alle Kandidaten sind verworfen, der Agent erfährt aber nicht, woran es lag, und dass er neu anfangen soll.
- **„Neuer Lauf“**: Es gibt eine Richtung („mehr wie ★ #17, weniger Rost“), aber noch kein Ergebnis.
- **Die Kette** Lauf 1 → Kandidat 17 → Lauf 2 → Kandidat 5 → Asset. Heute steht beim Übernehmen nur `candidate: { set, number }` in der Herkunft.

Ein Set-Kommentar ist nicht möglich: `comments.version_id` ist NOT NULL, jede Version ist ein Kandidat.

## Entscheidung

- **Ausgang am Set**: additive Spalten an `assets` (nur bei `kind = candidate_set`, Migration 0020): `set_outcome` (`refine` | `none`, sonst `NULL`), `set_outcome_reasons` (JSON-Liste aus `proportions`, `style`, `detail`, `prompt`, `technical`), `set_outcome_note` (Text, höchstens 2000 Zeichen), `set_outcome_basis` (JSON, die Nummern der Favoriten zum Zeitpunkt der Entscheidung), `set_outcome_by`, `set_outcome_at`. **Übernommen** bleibt abgeleitet aus `candidates.promoted_version_id`; dafür gibt es keinen eigenen Wert.
- **API:** `PUT /candidate-sets/{id}/outcome` (mit `rejectAll: true` markiert es alle noch offenen Kandidaten in derselben Transaktion als verworfen) und `DELETE` (zurücknehmen). Beides mit `Idempotency-Key` (ADR 0011) und den Scopes `write` und `comment`.
- **Feedback an Agenten:** Die Gruppe eines Sets in `list_open_feedback` bekommt `outcome` {`kind`, `reasons`, `note`, `basis`, `by`, `at`}. Er bleibt offen, bis es ein Folge-Set mit `provenance.derivedFrom` auf dieses Set gibt (angelegt nach `set_outcome_at`) oder bis der Mensch ihn zurücknimmt. Bei `rejectAll` erscheinen die Markierungen wie bisher als Sichtung.
- **Herkunftskette** (Konvention, keine Migration, freies JSON): `provenance.derivedFrom: [{ ref: "projekt/set", number: 17 }]`. `kiste set create --derived-from projekt/set#17,#11` und MCP `create_candidate_set.derivedFrom` tragen es ein, der Server prüft die Verweise wie bei `candidate`. Die Oberfläche zeichnet daraus die Kette.
- **„Übernehmen & verbessern“** braucht keinen neuen Zustand: erst übernehmen, dann die Punkte (ADR 0013) als Kommentare an die **neue Version** (der Ersteller des Kandidaten bleibt Ersteller der Version, ADR 0006; der Agent sieht sie also im Feedback). Zwei Aufrufe mit eigenen Idempotency-Keys; scheitert der zweite, wiederholt die Oberfläche nur ihn.

## Begründung

- Additive Spalten sind billig, `comments.version_id` nullable zu machen bedeutet in SQLite einen Tabellenumbau und berührt Feedback, Zähler und Volltext.
- Der Ausgang ist eine Aussage über den Lauf, nicht über einen Kandidaten, und gehört deshalb an das Set.
- Die Kette ist eine Herkunftsangabe und damit schon im freien JSON zu Hause (Anforderungen, Abschnitt 3: Herkunft mit Lineage).

## Verworfen

- **Kommentar am Set** (`version_id` nullable): Tabellenumbau, Folgen für Feedback, Zähler und Suche.
- **Der Status am Set**: hat keine fachliche Bedeutung (ADR 0006).
- **Pflichtgrund je verworfenem Kandidaten**: bei 41 Kandidaten unbrauchbar. Gründe stehen einmal am Lauf; je Kandidat bleibt ein Kommentar möglich.

## Konsequenzen

- `openRejections` bleibt unverändert (Sets haben keine aktuelle Version); `FeedbackGroup` für Sets wächst um `outcome`.
- `kiste feedback` zeigt „Lauf-Entscheidung“ und die Basis; `docs/agents.md` beschreibt `--derived-from` und die Gründe.
- Entscheidung Rainer (20.10.2026): `none` verwirft die offenen Kandidaten nur auf Wunsch (`rejectAll`), in der Oberfläche vorangekreuzt; die Gründe bleiben eine feste Liste.
- Verwandt: #117 (Namensvorschlag beim Übernehmen). Das Finale schlägt den Set-Namen ohne „Lauf n“ vor; die Entscheidung dort gilt dann auch hier.
