# ADR 0022: Durchsicht als dritte Liste des Eingangs

- Status: angenommen (Entscheidung Rainer, 24.11.2026: Entwurf „Der Stapel“ aus vier bewerteten Konzepten)
- Datum: 24.11.2026
- Ändert [ADR 0021](0021-eingang-nur-fuer-fragen.md) (Prüfbitten fielen aus dem Eingang; ein Favorit nimmt ein Set heraus) und [ADR 0012](0012-web-ui-werkstatt-und-bibliothek.md) (die Werkstatt hat zwei Listen)
- Aufgehoben durch [ADR 0025](0025-besetzung-und-durchgang.md): Die Liste „Vorgelegt“, die Sicht `pile` und die Gründe `set_open` und `review` entfallen; an ihre Stelle treten die Besetzung des Projekts und der Durchgang, und „Alles als gesehen“ wird ein Zeitstempel je Mensch und Projekt (`project_seen`).

## Kontext

Rainer (24.11.2026): „Kiste ist irgendwie doch nicht so ganz geil zu benutzen, wie ich dachte. Es ist irgendwie schwerfällig. […] Wir hatten mal die Eingangsbox, jetzt ist sie ganz weg. Jetzt muss ich das kompliziert in dem jeweiligen Projekt suchen. […] Ich will quasi durch die UI geführt werden. Oft verliert man sich aktuell.“

Stand der Live-Daten (NAS, Image `kiste:100792a`, nur lesend abgefragt am 24.11.2026):

- 696 Assets, 578 Kandidaten-Sets, 2646 Kandidaten. **280 Sets sind aktiv und unentschieden, 276 davon haben einen Agenten-Favoriten**, 4 keinen. Dazu 129 archivierte unentschiedene Sets (das Aufräumen nach ADR 0021) und 165 entschiedene.
- **Rainers Eingang hat 3 Einträge** (`side=me`), „Wartet auf Agenten“ ebenfalls 3. Fünf von sechs befüllten Projekten zeigen im Eingang nichts.
- **248 Assets stehen auf „In Prüfung“**, 379 auf „Entwurf“, 69 auf „Freigegeben“. Alle 477 Statuswechsel per Token kamen vom Agenten.
- Die 276 ungesehenen Favoriten laufen seit dem 22.10.2026 auf. Bei 204 ist der Favorit die aktuelle Version des Ziels, bei 72 nicht.
- Vor ADR 0021 hätten dieselben Daten rund 510 Einträge ergeben. Heute sind es 3.

ADR 0021 war richtig: Der Eingang lief mit 403 Einträgen über, und weder ein Favorit noch eine Prüfbitte hält etwas auf. Der Fehler lag nicht in der Verengung, sondern darin, dass die zweite Liste fehlt. „Wartet auf dich“ beantwortet die Frage „was geht ohne mich nicht weiter“. Rainers Frage ist eine andere: „was ist angekommen, das noch niemand angesehen hat“. Dafür gibt es heute keine Ansicht — und `SearchFilter` kennt kein Feld für Entscheidung, Wahl oder Favorit, also lässt sie sich auch nicht zusammenfiltern.

Der Ersatzweg, den ADR 0021 benannt hat, trägt nicht. Der Leerzustand des Eingangs sagt wörtlich: „Versionen in Prüfung findest du im Projekt mit dem Filter ‚Status: In Prüfung‘“ — also genau das, was Rainer „kompliziert im jeweiligen Projekt suchen“ nennt. Er steht dort als Prosa ohne Link, und er nennt den falschen Ort: `/bibliothek?status=review` liefert alle 248 Versionen projektübergreifend in einem Aufruf.

Dagegen ist der Eingang als Maschine fertig: Liste und Detail, `J`/`K`, Auto-Weiter nach jeder Entscheidung, Tagesgruppen, Filter nach Projekt und Typ, Position „n von m“, Zustand in der Adresse, fünf Sekunden „Rückgängig“, und für Assets eine Entscheidungsleiste mit Freigeben, Verwerfen und Kommentieren. Nur wird sie mit 3 von 528 Posten gefüttert.

## Entscheidung

### Eine dritte Sicht `pile` („Durchsicht“)

`INBOX_SIDES` wird `["me", "pile", "agents"]`. Die Durchsicht zeigt, was ein Agent vorgelegt hat und noch niemand angesehen hat. Zwei Gründe:

- **`set_open`:** Ein Set ohne Entscheidung, **mit** Favorit, mit mindestens einem Kandidaten, nicht überholt, aktiv, Rolle ab Bearbeiter. Es ist dieselbe Abfrage wie `candidates`, nur mit `set_favorite_id IS NOT NULL` statt `IS NULL`; der Favorit trennt die beiden Gründe.
- **`review`:** Die aktuelle Version eines Assets steht auf „In Prüfung“ und stammt nicht vom Aufrufer. Die Abfrage kommt wörtlich aus der Fassung vor ADR 0021 zurück, samt Ausnahme: Hat der Aufrufer an dieser Version einen offenen Wurzelthread, liegt der Ball beim Agenten (`open_thread`) und `review` entfällt.

**Die Durchsicht wartet auf niemanden.** Was dort steht, gilt: Der Favorit ist schon die aktuelle Version seines Ziels, und der Agent arbeitet damit weiter. Bestätigen darf man, muss aber nicht. Die Liste ist freiwillig; nichts darin hat eine Fälligkeit, nichts wird rot.

### Die beiden Listen bleiben getrennt und disjunkt

„Wartet auf dich“ bleibt die kurze Pflichtliste und behält genau die Gründe aus ADR 0021 (`candidates`, `fix_reported`, `mentioned`). Die wenigen echten Fragen dürfen im Rückstand nicht untergehen — das war die Hauptsorge bei ADR 0021 und bleibt sie.

Ein Asset steht niemals in beiden Listen. Steht es schon in „Wartet auf dich“ (etwa weil ein Agent eine Korrektur gemeldet hat und die aktuelle Version gleichzeitig auf „In Prüfung“ steht), gehört es dorthin. Umgesetzt als eine Zeile in `findEntries`: Für `pile` werden die Punkte von `me` mitgeholt und die Asset-IDs abgezogen. Das kostet die Abfragen von `me` zusätzlich, hält aber die Regel in einem Satz; der Lasttest N-3 (100.000 Versionen) bleibt mit allen drei Sichten unter 300 ms.

### Der Zähler ruft nicht

Die Marke an „Wartet auf dich“ bleibt dunkel, sie ruft. Die Marke an „Durchsicht“ ist ruhig, wie die an „Wartet auf Agenten“. Der Rückstand steht als Zahl da, aber er mahnt nicht.

### Bewerten geht in der Durchsicht

Die Entscheidungsleiste für Assets war an `side === "me"` gebunden und wird an `side !== "agents"` gebunden. Damit gibt `f` eine vorgelegte Version direkt aus der Durchsicht frei und rückt zum nächsten Posten — eine Taste je Version statt vier Klicks über die Projektansicht. Für Sets gilt in der Durchsicht dieselbe Ansicht wie bisher (Kacheln, „Nehmen“, „Passt“, „Keiner passt“).

### Ein Wort für „der Agent behauptet etwas“

Die Marke in der Durchsicht heißt **„Vorschlag“** — für den Favoriten eines Laufs und für eine Version auf „In Prüfung“ dasselbe Wort. Statt „Du bist dran“ bzw. „Der Agent ist dran“ trägt der Posten in der Durchsicht diese ruhige Marke, denn dran ist dort niemand.

### Der Leerzustand lügt nicht mehr

Der Hinweis unter „Alles erledigt“ nennt nur noch echte Fragen und verweist auf die Durchsicht. Der Satz, der in die Projektansicht schickt, fällt weg.

## Begründung

- Die beiden Fragen sind verschieden und brauchen zwei Listen: „was geht ohne mich nicht weiter“ (klein, Pflicht) und „was ist angekommen“ (groß, freiwillig). ADR 0021 hat die erste geschärft und die zweite gestrichen; sie fehlt seitdem.
- Das Argument, mit dem F-114 („Neu seit deinem Besuch“) verworfen wurde — „die Liste liefe genauso voll“ —, traf den alten Eingang, weil dort jeder Posten eine Handlung verlangte. Eine Liste, die nichts verlangt und deren Zähler nicht ruft, läuft nicht über; sie ist ein Stapel, den man durchgeht, solange man Lust hat.
- Fast alles ist schon gebaut: die Durchlauf-Maschine, die Entscheidungsleiste, die Filter, der Reiter folgt aus `INBOX_SIDES`, das Zod-Enum und der Client folgen aus demselben Array. Die Vertragsänderung ist rein additiv (drei Zeilen OpenAPI).
- `review` als Grund existierte schon und war fachlich richtig; gestrichen wurde er, weil Freigeben keine Folgen hat. Das stimmt — nur ist „keine Folgen“ ein Grund, ihn aus der **Pflichtliste** zu nehmen, nicht aus dem Eingang.

## Verworfen

- **ADR 0021 zurückdrehen** (Prüfbitten und favorisierte Sets wieder in „Wartet auf dich“): Das wären mit den heutigen Daten rund 510 Einträge in der Pflichtliste, genau der Zustand vom 11.11.2026, der nicht abzuarbeiten war.
- **Einen Filter „offen“ in `SearchFilter`** statt einer dritten Sicht: Dann steht der Rückstand in der Bibliothek, wo es keine Entscheidungsleiste, kein Auto-Weiter und keine Tastatur gibt. Der Eingang ist die Maschine; sie braucht Zufuhr, keinen zweiten Ort.
- **Ein „gesehen“-Kennzeichen pro Mensch in der Datenbank:** Neue Spalte, neue Route, neue Begriffe. Unentschieden heißt schon „noch nicht angesehen“; die Daten können die Liste bereits. (Der Punkt „neu“ je Eintrag bleibt wie bisher eine Bequemlichkeit im Browser.)
- **Die Durchsicht in „Wartet auf dich“ mischen** (so wollte es der gewählte Entwurf im Original, mit den Fragen als ersten Posten des Stapels): Eine Frage, die während der Sitzung eintrifft, wäre dann nur noch eine Zeile zwischen Hunderten. Die Trennung kostet einen Reiter und schützt die Pflichtliste.
- **Zahlen je Projekt auf der Startseite** (aus dem Entwurf „Projekt-Werkbank“): „UNGESEHEN 158“ fünfmal groß auf der Startseite baut den 11.11. in fünf Kopien. Der Projektfilter der Durchsicht leistet dasselbe, ohne zu mahnen.
- **Die Durchsicht nach Alter sortieren („ältestes zuerst“):** Es gibt keine aufsteigende Sortierung, und der Rückstand ist nicht nach Dringlichkeit geordnet, sondern nach Zufall. Neueste Änderung zuerst wie überall.

## Konsequenzen

- Der Rückstand ist zum ersten Mal sichtbar und in einer Taste je Posten abbaubar. Beim heutigen Stand sind das 3 Fragen und 525 Posten Durchsicht.
- „Alles erledigt“ erscheint nur noch, wenn wirklich nichts offen ist — sonst steht die Zahl am Reiter.
- Die Durchsicht wächst mit jedem Lauf des Agenten (seit dem Deploy rund 20 Favoriten am Tag). Das ist gewollt und harmlos, solange ihr Zähler ruhig bleibt und die Pflichtliste getrennt steht. Sollte sie Rainer trotzdem bedrängen, ist der nächste Schritt ein „Alles als gesehen“ mit genannter Zahl, nicht ein Zurück zu einer Liste.
- `review` lässt sich nicht pro Projekt abschalten; wer die Durchsicht leer haben will, entscheidet oder kommentiert.
- Audio bleibt in Listen und Vorschauen blind, bis die Wellenform-Renditions da sind (eigenes Issue): 0 von 1992 Audio-Versionen haben ein Thumbnail, und 322 von 578 Sets sind Audio. Die Durchsicht zeigt dort graue Kacheln.
- Anzupassen: Anforderungen (F-115), die Beschreibung von `GET /inbox`, die Hinweise in ADR 0021 und 0012.
- (Entschieden, siehe Nachtrag) Offen für Rainers Durchsicht am Morgen: das Wort „Durchsicht“ für den Reiter (Alternativen: „Vorgelegt“, „Angekommen“), das Wort „Vorschlag“ für die Marke, und ob die Durchsicht auch Entwürfe (379 Assets auf „Entwurf“) zeigen soll — heute zeigt sie nur „In Prüfung“.

## Nachtrag 25.11.2026 (Entscheidung Rainer)

- **Der Reiter heißt „Vorgelegt“** (englisch „Submitted“), nicht „Durchsicht“: „Durchsicht“ klingt nach einer Aufgabe, die Liste ist aber freiwillig. Die beiden anderen Reiter sagen, wer dran ist; dieser sagt, was daliegt. Im Code bleibt die Sicht `pile`.
- **Keine Marke „Vorschlag“.** Sie stand an jedem Posten der Liste und unterschied nichts; der Favorit ist zudem schon die aktuelle Version, also kein bloßer Vorschlag. Die Zeile sagt stattdessen, was vorliegt („Favorit unter 6 Kandidaten“, „In Prüfung“).
- **Entwürfe bleiben draußen.** Gemessen am 25.11.: Alle 379 Entwürfe stammen von Agenten, 243 davon stehen in keinem offenen Lauf, also nirgends im Eingang, etwa Serien einzelner Motive. Ursache war die Anleitung der Agenten (Skill `kiste` und die MCP-Anweisungen sagten noch, `review` lande in keinem Eingang). Sie sagt jetzt: Fertiges geht auf `review`, auch jedes Motiv einer Serie; `draft` nur für Zwischenstände. Ein Entwurf ist per Definition nicht vorgelegt, und mit ihnen wüchse die Liste um rund 380 Posten Arbeit im Gange.
- Audio ist seit #323 nicht mehr blind: Die Wellenform zeichnet der Browser, auch in der Eingangszeile.
