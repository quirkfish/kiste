# ADR 0028: „Gebraucht für …“ – Assets außerhalb des Spiels behalten

- Status: angenommen (Entscheidung Rainer, 29.11.2026: „Ja, so umsetzen“ zu Weg A aus der Abwägung). Die Einzelheiten unten hat Claude festgelegt.
- Datum: 29.11.2026
- Ergänzt [ADR 0023](0023-im-spiel.md), [ADR 0024](0024-papierkorb-und-loeschvorschlaege.md), [ADR 0025](0025-besetzung-und-durchgang.md) und [ADR 0027](0027-aufraeumen-je-zustand.md)

## Kontext

Rainer (29.11.2026): „nicht im Spiel“ reicht nicht. Screenshots für die Website, Videos und Social-Media-Material liegen ebenfalls in Kiste; sie sind nie im Spiel, werden aber gebraucht. In kritzel waren am 29.11. von 101 Assets „Nie im Spiel“ etwa 54 solches Material (`itch-*`, `website-*`, `clip-*`, `banner-*`, `capture-*`). Das Aufräumen aus ADR 0027 würde sie mitnehmen.

## Entscheidung

1. **Markierung.** Ein Asset (nicht ein Kandidaten-Set) kann „gebraucht für“ einen kurzen Zweck sein (`needed_for`, 1 bis 40 Zeichen, freier Text, z. B. `itch`, `website`, `social`), mit Zeitpunkt und Person. `PUT /assets/{id}/needed` setzt oder ersetzt sie, `DELETE` nimmt sie weg. Agenten dürfen das (Token mit `write`, ab Bearbeiter): Die Markierung schützt nur, sie löscht nichts. Audit: `asset.needed_set` (mit Zweck), `asset.needed_cleared`.
2. **Zustand „Gebraucht“.** Die Besetzung bekommt den Zustand `needed` zwischen `in_game` und `left_game`: Wartet auf dich, Neu, Im Spiel, **Gebraucht**, Nicht mehr im Spiel, Nie im Spiel. Ein markiertes Asset ist `needed`, solange es nicht wartet, neu oder im Spiel ist. Ohne Abgleich gibt es den Schalter auch („Bestand“ steht dann dahinter). Die Zeile zeigt den Zweck.
3. **Schutz.** Ein markiertes Asset lässt sich weder in den Papierkorb legen noch zum Löschen vorschlagen: 409 `needed`. Das Aufräumen je Zustand (ADR 0027) trifft es nie, weil es dort nicht steht. Eine Markierung im Papierkorb gibt es nicht (409 `trashed`).
4. **Bedienung.** Auf der Projektseite und auf der Seite des Assets „Gebraucht für …“ mit Vorschlägen aus den Zwecken, die im Projekt schon vorkommen, und „Nicht mehr gebraucht“. CLI `kiste needed <asset> <zweck>` und `kiste needed <asset> --clear`, MCP-Werkzeug `set_needed`. Die Anleitung der Agenten sagt: Material außerhalb des Spiels gleich beim Hochladen markieren.

## Verworfen

- **Weitere Verbraucher per `kiste sync` (ADR 0026) für alles:** Für die Website mit eigenem Repo geht das heute schon und bleibt möglich; für itch oder Social Media gibt es kein Repo, das melden könnte.
- **Schutz über Tags (`einsatz/…`):** Ein Tippfehler nimmt den Schutz still weg.
- **„Freigegeben“ als Schutz:** Freigegeben ist der Haken für eine geprüfte Version (ADR 0021), nicht „wird gebraucht“.
- **Feste Liste der Zwecke:** passt selten aufs nächste Projekt; die Vorschläge aus dem Projekt halten die Schreibweise trotzdem einheitlich.
- **Version je Zweck merken:** Kiste wüsste dann, ob itch eine veraltete Version zeigt. Nicht verlangt; kommt es, wird der Zweck zu einem Verbraucher mit Liste.

## Konsequenzen

- Migration 0035 (`assets.needed_for`, `needed_at`, `needed_by`); `CAST_STATES` wächst um `needed`, der Vertrag bekommt optionale Felder und zwei Routen.
- Anzupassen: Anforderungen (F-15, F-94), `docs/agents.md`, CLI-Hilfe, MCP-Anweisungen.
