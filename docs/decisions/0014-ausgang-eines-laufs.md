# ADR 0014: Ausgang eines Laufs und Herkunftskette

- Status: ersetzt durch [ADR 0020](0020-auswahl-mit-agenten-favorit.md) (04.11.2026); angenommen war es am 20.10.2026 (Entscheidung Rainer, Umsetzung #133). Aus diesem ADR bleiben die Herkunftskette `derivedFrom` und „Keiner passt“ mit Gründen und Notiz; „Neuer Lauf“, die Basis, `rejectAll` und das Zurücknehmen entfallen.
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

## Umsetzung (#133)

Festlegungen der Umsetzung, die der Text oben offen ließ:

- **Scopes:** `PUT` und `DELETE` brauchen **beide** Scopes, `write` und `comment`: Gründe und Notiz sind Feedback, `rejectAll` markiert. `ROUTE_ACCESS` kennt dafür Routen mit mehreren Scopes (ein Token braucht alle; `WWW-Authenticate` nennt alle, die Meldung nur die fehlenden).
- **Setzen und Ändern:** Ein erneutes `PUT` ersetzt den Ausgang samt Urheber, Zeit und `basis` (die Favoriten von dann) und öffnet den Punkt für den Agenten neu, auch nach einem Folge-Set. `reasons` stehen einmal und in der Reihenfolge der Liste. `DELETE` ohne Ausgang ändert nichts (200). Beides ist bei einem archivierten Set `409 set_archived`, wie das Übernehmen. Der Ausgang zählt als Aktivität des Sets (`updated_at`).
- **`rejectAll`** verwirft die Kandidaten ohne Markierung, die nicht übernommen sind (ein übernommener ist entschieden, nicht offen); Favoriten und schon Verworfene bleiben. Beim Zurücknehmen des Ausgangs bleiben die Markierungen: Wer sie ändern will, markiert neu.
- **Offen** heißt: Es gibt kein Set mit `provenance.derivedFrom` auf dieses Set, das **nach** `set_outcome_at` angelegt wurde (auch ein archiviertes Folge-Set zählt). Im Feedback steht er bei jedem, der Kandidaten im Set angelegt hat, außer bei dem, der entschieden hat; das Admin-Token entscheidet für alle. Mit `since` kommt er nur, wenn die Entscheidung seitdem fiel. Im Eingang steht der Ausgang des Aufrufers bei „Wartet auf Agenten“ (Grund `outcome`, wenn ein Agent Kandidaten im Set angelegt hat); ein Set mit Ausgang steht nicht mehr bei „Wartet auf dich“ (`candidates`).
- **`derivedFrom`** nennt Sets **desselben Projekts**, höchstens 100 Verweise: Wie beim Übernehmen sieht ein Set eines anderen Projekts aus wie ein unbekanntes, und die Antwort verrät nie Name oder Link eines Sets, das ein auf Projekte beschränktes Token nicht sehen darf. Gespeichert wird `{ ref, number, set }` mit der ID des Sets: Die Ref ändert sich beim Umbenennen oder Verschieben, die ID nicht. Die Antwort liefert die Kette als `derivedFrom` (heutige Ref, Name, Link, ID, Nummer) nur eine Stufe weit; weiter zurück folgt man Set für Set. Wurde eines der beiden Sets später in ein anderes Projekt verschoben, fehlt der Vorgänger in der Antwort (das Projekt ist die Grenze der Rechte, die Antwort kennt den Aufrufer nicht); wer beide verschiebt, behält die Kette.
- **Migration 0020** legt die sechs Spalten an `assets` an und einen Index nur über Sets mit Ausgang (`assets_set_outcome`), damit Feedback und Eingang bei jedem Abruf nicht alle Assets lesen.
