# ADR 0021: Eingang nur für Fragen, Favorit gilt, Rohmaterial-Sets

- Status: angenommen (Entscheidung Rainer, 11.11.2026)
- Datum: 11.11.2026
- Ändert [ADR 0020](0020-auswahl-mit-agenten-favorit.md) (Eingang „Wartet auf dich“, Favorit, Nehmen, Passt, „weiter zum nächsten Set“, Beschriftung „Gewählt“) und [ADR 0012](0012-web-ui-werkstatt-und-bibliothek.md) (was im Eingang steht).
- Ergänzt durch [ADR 0022](0022-durchsicht.md): Die hier gestrichenen Posten (Sets mit Favorit, Versionen in Prüfung) stehen nicht wieder in „Wartet auf dich“, sondern in der dritten Liste „Durchsicht“, die auf niemanden wartet.
- Geändert durch [ADR 0025](0025-besetzung-und-durchgang.md): „Passt“ gibt die Version der Wahl frei; die Liste „Vorgelegt“ entfällt, der Eingang hat wieder zwei Listen; Läufe und Kandidaten stehen in der Besetzung des Projekts und im Durchgang.
- Geändert durch [ADR 0029](0029-oberflaeche-kasten-mit-buehne.md): Der Eingang ist keine Seite mehr; „Wartet auf dich“ steht als „Fragen an dich“ auf dem Start, verlinkt auf die Seite des Assets oder Sets, wo entschieden wird (die Gründe und die Abfrage `GET /inbox` bleiben).

## Kontext

Rainer (11.11.2026): „Wenn ich mit mehreren Agenten an mehreren Projekten arbeite, komme ich mit dem Eingang etwas durcheinander. […] Der Eingang läuft bei mir immer voll und kann nicht mehr abgearbeitet werden. […] Die Arbeit des Agenten sollte nicht unterbrochen werden, nur weil ich gerade nicht prüfen kann. Solange die Assets später wieder gefunden werden können, ist das okay. Sollte nichts davon passen, muss ein neues Set erstellt werden, und das alte kann gelöscht oder zur Löschung vorgemerkt werden.“ Sein Beispiel: Ein Agent liefert vor drei Stunden ein Set und vor zwei Stunden ein neues, weil ihm ein Fehler aufgefallen ist. Rainer arbeitet von neu nach alt und gibt womöglich beide frei.

Stand auf dem NAS am 11.11.2026 (Image `kiste:00ac42c`, ADR 0020 vollständig ausgeliefert), nur lesend abgefragt:

- „Wartet auf dich“ hat mindestens 403 Einträge: 280 Sets mit zusammen 1301 Kandidaten und 123 Prüfbitten (109 davon aus zwergen-idler, 62 jünger als ein Tag).
- **Ein Favorit beendet das Warten nicht.** 94 der 280 Sets haben einen Favoriten; der ist schon die aktuelle Version seines Ziels, und der Agent arbeitet damit weiter. Nach ADR 0020 wartet das Set trotzdem, bis ein Mensch entscheidet. Bei 33 davon steht das Ziel zusätzlich als Prüfbitte im Eingang.
- **Ein Set ohne Ziel wird nie überholt** (`packages/core/src/db/inbox.ts`, `candidatePoints`: `NULL = NULL` trifft nie). 186 wartende Sets haben kein Ziel: 129 sind älter als sieben Tage (kritzel 68, erbgang 53, 3d-prototyp 8, aus der Zeit vor ADR 0020), 56 sind Rohmaterial-Sets in zwergen-idler.
- **Rohmaterial-Sets:** Der Agent wählt einen Kandidaten und baut daraus mit einem Skript das Asset. Beispiel: `zwergen-idler/durst-aufnahmen` hat vier ungeschnittene Aufnahmen zu je 2 s („Auswahl nach Messwerten, nicht nach Gehör“), `zwergen-idler/durst` v1 ist der geschnittene Spielton mit 0,51 s, Status „In Prüfung“, Herkunft `sources: ["zwergen-idler/durst-aufnahmen#1"]`. `set_favorite` würde die Rohaufnahme als neue aktuelle Version über den Spielton legen; deshalb setzt der Agent zu Recht keinen Favoriten, und jeder Ton steht zweimal im Eingang.
- **Folge-Läufe mit neuem Ziel:** `drohnenmine/hint-run-2` entstand ohne `target` und ohne `derivedFrom` und bekam mit seinem Favoriten das neue Ziel `hint-2`. `hint-run-1` (Ziel `hint`) gilt deshalb nicht als überholt und wartet weiter, obwohl Lauf 2 entschieden ist. Entscheidet Rainer Lauf 1 noch, liegen `hint` und `hint-2` im Projekt. Eindeutig veraltet und wartend sind heute zwei bis drei Sets, wahrscheinlich veraltet etwa zehn.
- Der Skill `kiste` der Agenten (außerhalb des Repos, `~/.claude/skills/kiste/SKILL.md`) beschreibt noch den Ablauf vor ADR 0020: Set ohne `--target`, kein `set favorite`, „Rainer wählt aus und übernimmt“. Die MCP-Anweisungen des Servers sind aktuell; 120 von 182 Sets seit dem Deploy haben einen Favoriten.
- Vom Asset führt kein Weg zurück zu seinem Set; die Herkunft `candidate: {set, number}` steht nur als JSON im Metadaten-Panel. Umentscheiden vom Asset aus kostet heute vier Klicks (Projekt, Reiter „Sets“, Set in der Liste suchen, „Nehmen“).
- Freigeben hat bei Rainer keine Folgen; es ist sein Haken „gesehen“ (`kiste pull` holt die aktuelle Version, nicht die freigegebene). Was Agenten geliefert haben, will er im Projekt sichten, nicht in einer eigenen Liste (Rainer, 11.11.2026: „Im Projekt reicht“; „Freigegeben“ ist „nur mein Haken“).

## Entscheidung

### Eingang „Wartet auf dich“: nur noch Fragen

- **Ein Set wartet** nur, solange es keine Entscheidung, mindestens einen Kandidaten und **keinen Favoriten** hat und nicht überholt ist (dazu wie bisher: aktiv, Rolle ab Bearbeiter). Ein Set mit Favorit wartet nie; der Favorit gilt, bis ein Mensch anders entscheidet. Ein Set ohne Favorit heißt: Der Agent überlässt die Wahl ausdrücklich dem Menschen.
- **Überholt** bleibt, wie es im Code steht: Ein später angelegtes Set desselben Projekts mit demselben Ziel überholt ein älteres, wenn es entschieden ist oder aktiv mit mindestens einem Kandidaten. Ob das neuere einen Favoriten hat, spielt keine Rolle. In der Abfrage kommt also nur `a.set_favorite_id IS NULL` für das wartende Set dazu.
- **Prüfbitten fallen aus dem Eingang** (Grund `review` entfällt aus „Wartet auf dich“, für alle Benutzer). Der Status „In Prüfung“ bleibt das Zeichen des Agenten, dass er eine Version für fertig hält. Man findet solche Versionen in der Projektansicht mit dem Filter „Status: In Prüfung“, Entwürfe mit „Status: Entwurf“, jeweils nach neuester Änderung sortiert. Die Filter stehen in der Adresse und lassen sich als Lesezeichen speichern; dafür wird nichts gebaut.
- In „Wartet auf dich“ bleiben: Sets ohne Favorit, Erwähnungen (`mentioned`) und gemeldete Korrekturen (`fix_reported`, mit der Leiste Freigeben/Verwerfen/Kommentieren, über die sie den Eingang verlassen). „Wartet auf Agenten“ bleibt unverändert. Die Zähler in der Seitenleiste folgen aus derselben Abfrage.

### Rohmaterial-Sets

Für Sets, deren Kandidaten Rohmaterial sind, aus dem der Agent erst das Asset baut (Schneiden, Kacheln, Konvertieren). Kiste kopiert dort nie einen Kandidaten ins Ziel; das Asset baut immer der Agent.

- **Kennzeichen beim Anlegen:** `raw: true` an `POST /projects/{project}/candidate-sets`, MCP `create_candidate_set`, CLI `kiste set create … --raw`. Ohne Angabe erbt ein Set mit `derivedFrom` das Kennzeichen seiner Vorgänger, wenn sie übereinstimmen (sonst 422, und der Agent gibt `raw` an), wie beim Ziel; sonst ist es `false`. Danach lässt es sich nicht ändern. Neue Spalte an `assets`, nur für Sets; die API zeigt `raw` am Set.
- **Gebaut melden:** `PUT /candidate-sets/{id}/built {number, asset?, version?}`, MCP `set_built`, CLI `kiste set built <projekt/set> <n> [--asset <projekt/asset>] [--version <v>]`. Scope `write`, nur Agenten-Tokens (sonst 403 `agent_only`), mit `Idempotency-Key`, auch nach einer Entscheidung erlaubt. Nur in Rohmaterial-Sets (sonst 409 `set_not_raw`).
  - `version` ist die Nummer einer Version des Ziels, ohne Angabe die aktuelle.
  - Hat das Set ein Ziel, fehlt `asset` oder ist das Ziel (sonst 422 `target_mismatch`). Hat es keins, nennt `asset` eines (Ref oder ID, Art `asset`, Projekt des Sets, nicht archiviert; sonst 422; ein für das Token unsichtbares sieht aus wie ein unbekanntes), und es wird das Ziel des Sets.
  - Wirkung: Die Version wird die Version des Kandidaten im Ziel (`candidates.target_version_id`). Eine Version gehört höchstens einem Kandidaten: War sie einem anderen Kandidaten desselben Sets zugeordnet, verliert der sie; gehört sie einem Kandidaten eines anderen Sets, 409 `version_taken`. Favorit, Wahl, Entscheidung und die aktuelle Version des Ziels ändern sich nicht; `set_built` ist reine Buchführung (der Upload hat die Version schon aktuell gemacht). Ist der Kandidat nicht die Wahl des Sets, sagt die Antwort das (z. B. `isPick: false`), damit der Agent merkt, dass inzwischen anders gewählt wurde.
  - Audit `set.built` mit Nummer, Ziel und Version.
- **Favorit:** In einem Rohmaterial-Set nur für einen gebauten Kandidaten (sonst 422 `not_built`). Seine gebaute Version wird die aktuelle des Ziels, wie heute bei einem Kandidaten, der schon eine Version im Ziel hat. Ein Agent meldet also erst `set_built` und setzt dann `set_favorite`.
- **Nehmen** (Mensch): Ein gebauter Kandidat wirkt wie heute, seine Version wird die aktuelle. Ein nicht gebauter wird die Wahl, ohne dass Kiste kopiert oder ein Ziel anlegt: Das Ziel bleibt, wie es ist (gibt es noch keins, bleibt es dabei), und der Agent bekommt den Thread „Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version.“, ohne Favoriten „Gewählt: #3. Bau daraus eine neue Version.“ (siehe „Für alle Sets“). Der Agent prüft, dass der Thread noch offen ist, baut, lädt die Version ins Ziel hoch, meldet sie mit `set_built` und erledigt den Thread mit `resolve_comment`.
- **Keiner passt** verwirft wie in ADR 0020 die Version der Wahl im Ziel; ist die Wahl nicht gebaut, die Version des Favoriten im Ziel, wenn es eine gibt.
- **Wahl ohne Version oder Ziel:** In der API werden Ref, Version und Link der Wahl (`SetPick`, also `decision.pick` und die Wahl am Set) nullable: Version und Link `null` heißt „noch nicht gebaut“, Ref `null` „noch kein Ziel“. Die Nummer bleibt immer gefüllt, und `decision.pick` fällt nicht mehr weg, nur weil die Wahl keine Version hat (heute `toSetDecision`). MCP und CLI zeigen „noch nicht gebaut“. Das ist eine Vertragsänderung; der Client wird wie immer aus OpenAPI erzeugt.

### Für alle Sets

- **„Passt“ bestätigt nur** und ändert die aktuelle Version des Ziels nie: Es setzt die Entscheidung `picked` mit der angezeigten Wahl. Sonst würde ein spätes „Passt“ von der Seite des Sets die Versionen verdrängen, die der Agent seit dem Favoriten hochgeladen hat.
- **„Nehmen“ macht die Version eines Kandidaten zur aktuellen** (oder bittet in einem Rohmaterial-Set den Agenten, ihn zu bauen). Es steht an jedem Kandidaten außer der Wahl, und auch an der Wahl, wenn ihre Version nicht die aktuelle des Ziels ist (etwa weil ein neuerer Lauf oder eine spätere Version des Agenten sie verdrängt hat). So holt man einen alten Lauf ausdrücklich zurück.
- **Verworfen zurück auf Entwurf:** Jede Entscheidung `picked` setzt eine verworfene Version der Wahl im Ziel auf Entwurf zurück, wie in ADR 0020 (z. B. erst „Keiner passt“, dann doch „Passt“).
- **Der Thread „Gewählt …“ hängt immer am gewählten Kandidaten** (nicht mehr an der Version im Ziel), weil dessen Ersteller der Agent des Sets ist: So erscheint er in dessen `list_open_feedback` und in „Wartet auf Agenten“, egal wer die aktuelle Version des Ziels hochgeladen hat. Er folgt aus der Entscheidung, nicht aus Versionen: Ist die Entscheidung `picked` und weicht die Wahl vom Favoriten ab oder ist sie in einem Rohmaterial-Set nicht gebaut, gibt es genau einen offenen Thread zu dieser Wahl (fehlt er, legt Kiste ihn an, Autor ist der Mensch). Ändert sich die Wahl oder wird die Entscheidung `none`, erledigt Kiste einen offenen Thread einer früheren Wahl.

### Das Asset zeigt seine Läufe

- Die Seite eines Assets zeigt seine **Läufe**: die aktiven Sets im selben Projekt mit mindestens einem Kandidaten, deren Ziel es ist, neueste zuerst (ein Set in einem anderen Projekt fehlt, wie bei `setChoicesOf`). Je Lauf: Name (Link auf die Seite des Sets), „n Kandidaten“, Favorit und Wahl mit Nummer (oder „noch keine Wahl“), ob ein Mensch entschieden hat, „Rohmaterial“ bei `raw`. Archivierte und leere Sets fehlen; ohne Läufe entfällt der Bereich.
- Stammt die aktuelle Version des Assets aus der Wahl eines Laufs (`target_version_id` der Wahl ist die aktuelle Version; weil eine Version höchstens einem Kandidaten gehört, ist das höchstens ein Lauf), steht dieser Lauf als erste Zeile: „Aus Set _durst, Aufnahmen_ · 3 weitere Kandidaten“. Sonst beginnt die Liste mit dem neuesten Lauf. So landet man nicht aus Versehen in einem alten Lauf.
- Umentscheiden vom Asset aus: Link aufs Set, dann „Nehmen“ (zwei Klicks statt heute vier).
- Die Daten kommen aus der Beziehung Set → Ziel (`set_target_id`) und `target_version_id`, nicht aus der Herkunft einzelner Versionen. Ob die Läufe im Asset-Objekt der API stehen oder über eine eigene Route kommen, entscheidet die Umsetzung; der Typ kommt wie immer aus einem Zod-Schema.
- **Auf der Seite eines Sets bleibt man nach einer Entscheidung** auf dieser Seite (das schlanke Band zeigt die Entscheidung, die Wahl verlinkt das Ziel). Weiter zum nächsten Eintrag geht es nur in der Ansicht im Eingang. Das ersetzt `useGoToNextSet` auf der Set-Seite.
- **„Gewählt“ erst nach einer Entscheidung eines Menschen,** überall: in Set-Listen, Set-Karten und der Bibliothek (`SetPick`) und auf den Kacheln des Sets. Vorher trägt der Favorit nur „Favorit des Agenten“, Listen zeigen „Favorit des Agenten: #n“. Der Link auf die Version im Ziel sitzt dann am Favoriten-Abzeichen. So sieht man im Reiter „Sets“, was noch niemand angesehen hat.
- In einem Rohmaterial-Set sagt die Ansicht beim Nehmen eines nicht gebauten Kandidaten, dass das Asset bleibt, bis der Agent daraus eine neue Version gebaut hat.

### Altbestand

- **Nachtragung aus der Herkunft** (Migration, ohne Audit-Zeilen wie 0027 und 0028): Betrachtet werden unentschiedene Sets ohne Favorit und die Versionen von Assets der Art `asset` im Projekt des Sets, die nicht archiviert sind. Gezählt werden nur Versionen, deren `provenance.sources` genau einen Kandidaten nennen (Text in der Form `<projekt>/<set>#<n>` oder `<projekt>/<set>@<n>`, Abgleich mit dem heutigen Slug von Projekt und Set); eine Version, die Kandidaten mehrerer Sets oder mehrere Kandidaten nennt, zählt nicht. Nennen solche Versionen Kandidaten eines Sets, und sind das genau ein Asset A und genau eine Nummer n, und hat das Set kein Ziel oder das Ziel A, dann gilt: Das Set wird Rohmaterial (`raw`), A sein Ziel, die jüngste dieser Versionen von A die Version von Kandidat n im Ziel, und Favorit und Wahl werden n. Die aktuelle Version von A bleibt, wie sie ist. Alles andere bleibt unverändert.
- **Archivieren:** Nach dem Deploy archiviere ich die Sets, die danach noch warten und vor dem 04.11.2026 angelegt wurden, einmal gesammelt über die API mit dem Agenten-Token (Rainers OK vom 11.11.2026). Vorher kommt die Liste mit Anzahl je Projekt als Kommentar ins Issue. Archiviert ist „zur Löschung vorgemerkt“: Jedes Set lässt sich auf seiner Seite einzeln wiederherstellen. Endgültiges Löschen gibt es weiter nicht (F-94, P2).

### Anleitung für Agenten

- `SERVER_INSTRUCTIONS` und `HINTS` des MCP-Servers, `docs/agents.md` und die Hilfe der CLI sagen:
  - Gib beim Set `target` an, wenn das Asset schon existiert; ein Folge-Lauf für dasselbe Asset nennt dasselbe Ziel oder `derivedFrom`.
  - Setze einen Favoriten, wann immer du wählen kannst; ein Set ohne Favorit ist eine Frage an den Menschen und steht in seinem Eingang.
  - Baust du aus dem Kandidaten erst das Asset, lege das Set mit `raw` an, lade das Ergebnis als Version des Ziels hoch (Herkunft `sources: ["<projekt>/<set>#<n>"]`), melde es mit `set_built` und setze dann den Favoriten. Ein Thread „Gewählt: … Bau daraus eine neue Version.“ heißt: denselben Weg für den genommenen Kandidaten gehen und den Thread mit `resolve_comment` erledigen; vor dem Hochladen prüfen, ob der Thread noch offen ist (sonst hat der Mensch inzwischen anders gewählt).
  - Eine Serie verschiedener Motive (nichts zu wählen) gehört nicht in ein Set, sondern als einzelne Assets ins Projekt.
- Der Skill `kiste` kommt sofort auf den Stand von ADR 0020 (Ziel, Favorit, Folge-Lauf) und nach der Umsetzung auf diesen. Er liegt außerhalb des Repos.

## Begründung

- Der Eingang soll nur zeigen, was ohne den Menschen nicht weitergeht. Ein Favorit hält nichts auf (der Agent arbeitet weiter), eine Prüfbitte auch nicht (Freigeben hat keine Folgen). Was bleibt, sind echte Fragen.
- Das Durcheinander von altem und neuem Lauf verschwindet: Läufe mit Favorit stehen gar nicht mehr im Eingang, und wer umentscheiden will, beginnt beim Asset, das seine Läufe zeigt und den Lauf seiner aktuellen Version zuerst.
- In Pipelines ist der Kandidat nicht das Asset. Die Rohdatei über das gebaute Asset zu kopieren ist falsch, auch dann, wenn der Mensch wählt. Deshalb ist Rohmaterial eine Eigenschaft des Sets, und der Agent verbindet jede gebaute Version ausdrücklich mit ihrem Kandidaten; `target_version_id` beschreibt schon heute „dieser Kandidat liegt als Version v im Ziel“. Nimmt ein Mensch nacheinander verschiedene gebaute Kandidaten, wird jeweils deren gebaute Version aktuell.
- „Passt“ heißt „so lassen“, „Nehmen“ heißt „das soll das Asset sein“. Beide Wörter bekommen damit je eine Wirkung; die aktuelle Version ändert nur, wer das ausdrücklich will.
- Fast alles gibt es schon: Ziel, Wahl, `target_version_id`, der Thread „Gewählt: … statt …“, Kommentare an Kandidaten, `resolve_comment`, Archivieren, die Statusfilter der Projektansicht.

## Verworfen

- **Alle Kandidaten als Assets ins Projekt** (Rainers erster Gedanke): Das wären heute 1301 neue Assets; ADR 0006 hat das wegen der Flut in Listen und Suche verworfen. Ins Projekt kommt der Favorit, die anderen Kandidaten liegen einen Klick dahinter.
- **Der Agent schickt den Link zum Set, wenn dem Menschen das Asset nicht gefällt:** Der Link steckt dann im Chat einer Agenten-Sitzung, die vielleicht längst zu ist, und der Agent müsste erst gefragt werden. Das Asset zeigt seine Läufe selbst; der Agent erfährt die Umentscheidung über den Thread.
- **Eine eigene Liste „Neu seit deinem Besuch“** (F-114): Seit dem Deploy kommen etwa 20 Favoriten am Tag dazu; die Liste liefe genauso voll wie der Eingang. Rainer: „Im Projekt reicht“.
- **Prüfbitten nach Projekt gruppiert im Eingang:** Freigeben ist für Rainer nur ein Haken ohne Folgen.
- **Ziel über den gleichen Namen erben** (Folge-Set ohne `target` nimmt das Asset mit demselben Namen): Raten; ähnliche Namen für verschiedene Dinge würden zusammengelegt. Statt dessen Anleitung und `target`.
- **Gebauter Favorit als Kennzeichen des letzten Favoriten** (erster Entwurf dieses ADR: `builtAs` an `set_favorite`, eine Markierung „gebaut“ am Set): Ein Rohmaterial-Set ohne Favorit hätte beim Nehmen weiter die Rohdatei kopiert, und eine Neufassung nach einer Umentscheidung blieb ohne Verbindung zu ihrem Kandidaten. Beim Hin- und Herwechseln wäre die falsche Version aktuell geblieben.
- **Verbindung über `sources` bei jedem Upload oder beim Erledigen des Threads:** implizit und mehrdeutig (mehrere Quellen, Quellen nur als Referenz). Ausdrücklich über `set_built`; aus `sources` nur einmal für den Altbestand.
- **Thread an der aktuellen Version des Ziels:** Stammt sie von jemand anderem, sieht der Agent des Sets ihn nicht.
- **Endgültiges Löschen alter Sets:** Archivieren nimmt sie aus dem Weg und bleibt umkehrbar; F-94 bleibt P2.
- **Überholte oder entschiedene Sets automatisch archivieren:** Sie stehen nicht mehr im Eingang und stören nicht; über das Asset bleiben sie erreichbar.

## Konsequenzen

- Freigeben wird zum optionalen Haken. Ein Team, das eine Prüfschlange braucht, nutzt den Projektfilter „In Prüfung“; F-115 und der Eingang kennen keine Prüfbitten mehr.
- Ungesehene Favoriten bleiben unbegrenzt Entwürfe. Das ist gewollt: „Solange die Assets später wieder gefunden werden können, ist das okay.“
- Entscheidet ein Mensch einen alten Lauf um, wird dessen Wahl wie in ADR 0020 die aktuelle Version des Ziels. Die Läufe am Asset zeigen, welcher Lauf der neueste ist und woher die aktuelle Version stammt.
- In einem Rohmaterial-Set wartet eine Umentscheidung auf den Agenten; bis dahin bleibt das Asset, wie es war. Arbeitet gerade kein Agent im Projekt, steht der Thread in „Wartet auf Agenten“.
- „Passt“ verliert im Eingang praktisch seinen Platz (Sets mit Favorit stehen dort nicht mehr), bleibt aber auf der Seite des Sets und ändert die aktuelle Version nicht mehr. Wer einen alten Lauf zurückholen will, nimmt dessen Wahl mit „Nehmen“.
- Lädt der Agent eine Neufassung hoch, nachdem der Mensch schon wieder anders gewählt hat, ist sie trotzdem die aktuelle Version (jeder Upload wird aktuell). Die Anleitung lässt den Agenten vorher prüfen, ob der Thread noch offen ist, und `set_built` sagt ihm, wenn der Kandidat nicht mehr die Wahl ist.
- Der Thread „Gewählt: … statt …“ hängt auch bei normalen Sets am Kandidaten statt an der Version im Ziel; auf der Seite des Assets steht er damit nicht mehr, auf der Seite des Sets schon.
- Anzupassen: Anforderungen (Glossar „Kandidaten-Set“, F-22, F-25, F-115, Abschnitt 7), Hinweise in ADR 0020 und 0012, `docs/agents.md`, README, MCP-Anweisungen, CLI-Hilfe, der Skill `kiste`.
