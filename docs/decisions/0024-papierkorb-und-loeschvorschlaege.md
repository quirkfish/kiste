# ADR 0024: Papierkorb mit Frist, Löschvorschläge von Agenten, Schutz für „im Spiel“

- Status: angenommen (Entscheidung Rainer, 25.11.2026)
- Datum: 25.11.2026
- Setzt F-94 um; ändert die Festlegung aus ADR 0018/0019, dass es außer bei Kommentaren kein Löschen gibt
- Ergänzt durch [ADR 0027](0027-aufraeumen-je-zustand.md): Aufräumen je Zustand, Läufe gehen mit in den Papierkorb

## Kontext

Rainer (25.11.2026): Assets, gegen die man sich aktiv entschieden hat (nicht mehr im Spiel, ADR 0023), will man
löschen können, um Speicher zu sparen – nie automatisch. „Papierkorb ist gut.“ Agenten sollen „höchstens etwas
markieren können, was dem Nutzer dann das Löschen vereinfacht“. „Assets, die im Spiel sind, sollen nicht gelöscht
werden können.“

## Entscheidung

1. **Papierkorb.** „Löschen“ legt ein Asset oder Kandidaten-Set in den Papierkorb (`assets.deleted_at`,
   `deleted_by`). Es gilt dabei zugleich als archiviert: Alles, was Archiviertes ausblendet (Eingang, Suche, Feedback,
   Gast-Links), blendet es aus. Archiviert-Listen zeigen es nicht; dafür gibt es die eigene Sicht „Papierkorb“
   (`archive=trash`). Wiederherstellen ist kein Dearchivieren, sondern eine eigene Aktion; danach ist es aktiv.
2. **Frist.** Nach `KISTE_TRASH_DAYS` Tagen (Standard 30; 0 = nie automatisch) räumt Kiste das Asset endgültig weg:
   Versionen, Dateien der Versionen, Renditions, Kommentare, Tags, Statusverlauf, „im Spiel“-Zeilen, Gast-Links. Ein
   Blob wird nur gelöscht, wenn keine Version und keine Rendition mehr auf ihn verweist (Deduplizierung). Verweise
   anderer Assets werden gelöst (ein Set, dessen Ziel weg ist, hat kein Ziel mehr). Das Audit-Log behält die Zeilen
   (Schnappschuss ohne Fremdschlüssel) und bekommt `asset.purged`. Angestoßen wird das wie beim Audit-Log nach einer
   API-Antwort, höchstens einmal je Stunde, in kleinen Blöcken.
3. **Wer.** In den Papierkorb legen und wiederherstellen: Mensch ab Bearbeiter, **nur per Session** (nie mit einem
   API-Token, auch nicht dem persönlichen; das Admin-Token darf). Vorzeitig endgültig löschen: Projekt-Admin, nur für
   Assets im Papierkorb.
4. **Löschvorschläge.** Agenten (und Menschen) können ein Asset mit kurzer Begründung zum Löschen vorschlagen
   (`assets.deletion_suggested_at`, `_by`, `_reason`); per Token, ab Bearbeiter (`suggest_deletion`,
   `kiste suggest-delete`). Ein Mensch verwirft den Vorschlag oder löscht. Die Bibliothek filtert danach
   (`deletionSuggested`) und löscht ausgewählte in einem Schritt.
5. **Schutz für „im Spiel“.** Ein Asset, das laut ADR 0023 im Spiel ist, lässt sich weder in den Papierkorb legen noch
   vorschlagen: 409 `in_game`. Kandidaten-Sets sind nie im Spiel.

## Verworfen

- **Sofort endgültig löschen** ohne Papierkorb: ein Fehlklick wäre nicht umkehrbar.
- **Löschen per Token für Agenten:** widerspricht Rainers Vorgabe; der Vorschlag reicht, der Mensch entscheidet.
- **Automatische Vorschläge für alles, was „nicht mehr im Spiel“ ist:** Das entscheidet der Agent im Einzelfall.
- **Einzelne Versionen löschen:** nicht verlangt; nur ganze Assets und Sets.

## Konsequenzen

- Nach dem endgültigen Löschen ist ein Asset auch für Admins weg; nur das Audit-Log weiß noch davon.
- Backups (F-92) enthalten gelöschte Dateien weiterhin, bis sie rotieren.
