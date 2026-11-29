# ADR 0027: Aufräumen je Zustand, Läufe gehen mit in den Papierkorb

- Status: angenommen (Entscheidung Rainer, 29.11.2026: „Läufe mitnehmen“, „Projektseite“)
- Datum: 29.11.2026
- Ergänzt [ADR 0024](0024-papierkorb-und-loeschvorschlaege.md) (Papierkorb) und [ADR 0025](0025-besetzung-und-durchgang.md) (Projektseite)

## Kontext

Rainer (29.11.2026): „alles, was nicht mehr im Spiel ist zum Beispiel oder alles, was noch nie im Spiel war, löschen … ich würde gerne mal aufräumen“, in kritzel und später in den anderen Projekten. Bisher geht das nur Asset für Asset oder über eine Auswahl in der Bibliothek, die nur die geladene Seite erfasst.

Dazu kommt eine Lücke aus ADR 0024: Ein Asset im Papierkorb lässt seine Läufe (Kandidaten-Sets mit diesem Ziel) stehen. Nach dem endgültigen Löschen haben sie kein Ziel mehr, und ein offener Lauf ohne Ziel wartet laut ADR 0025 auf eine Entscheidung. Aufräumen würde so neue Arbeit erzeugen.

## Entscheidung

1. **Aufräumen auf der Projektseite.** In den Zuständen „Nicht mehr im Spiel“ und „Nie im Spiel“ steht „Alle n in den Papierkorb“, mit Rückfrage, die die Zahl nennt. `POST /projects/{project}/cast/trash` mit `state` (`left_game` oder `never`) und optional `type` legt genau die Assets in den Papierkorb, die die Besetzung des Aufrufers in diesem Zustand (und Typ) gerade zeigt, in einer Transaktion, und antwortet mit der Zahl. Rechte wie beim einzelnen Papierkorb: Mensch ab Bearbeiter, nur per Session.
2. **Nur mit Abgleich.** Hat das Projekt nie gemeldet (`usage_synced_at` leer), ist alles „Bestand“, nicht „Nie im Spiel“: 409 `not_synced`, und die Projektseite zeigt den Knopf nicht.
3. **Läufe gehen mit.** Kommt ein Asset in den Papierkorb (einzeln oder beim Aufräumen), kommen seine Kandidaten-Sets mit, die noch nicht dort sind, mit demselben Zeitpunkt. Zurückholen des Assets holt die Sets mit, die mit ihm hineinkamen (gleicher Zeitpunkt); ein Set, das vorher schon archiviert war, bleibt archiviert. Jedes Set bekommt seine eigene Zeile `asset.trashed` bzw. `asset.restored` im Audit-Log. Die Frist läuft für jedes einzeln, also für alle gleich.

## Verworfen

- **Alle Treffer in der Bibliothek auswählen:** Der Filter „im Spiel“ ist dort, aber der Zustand der Projektseite (wartet, neu) nicht; „Nie im Spiel“ träfe dort auch Neues, das noch niemand angesehen hat.
- **Endgültig löschen statt Papierkorb:** ADR 0024 gilt; 30 Tage Frist sind die Rückversicherung für einen Klick, der hunderte Assets trifft.
- **Läufe stehen lassen:** siehe Kontext.

## Konsequenzen

- Neu: Route `POST /projects/{project}/cast/trash`, Fehlercode `not_synced`.
- „Neu“ und „Wartet auf dich“ sind von dem Knopf nie betroffen, weil die Besetzung jedem Asset genau einen Zustand gibt.
- In Projekten ohne `kiste sync` (#356) gibt es den Knopf erst, wenn dort gemeldet wird.
