# ADR 0012: Web-UI mit Werkstatt und Bibliothek (Konzept „Leitstand“)

- Status: angenommen (Entscheidung Rainer, 20.10.2026)
- Datum: 20.10.2026
- Der Ablauf eines Laufs (Sichten → Finale → Ausgang) und der Nachtrag #289 sind ersetzt durch [ADR 0020](0020-auswahl-mit-agenten-favorit.md).
- Was in „Wartet auf dich“ steht, ändert [ADR 0021](0021-eingang-nur-fuer-fragen.md): nur noch Sets ohne Favorit, Erwähnungen und gemeldete Korrekturen, keine Prüfbitten.
- Die Werkstatt hat drei Listen statt zwei: [ADR 0022](0022-durchsicht.md) ergänzt „Durchsicht“ für alles, was ein Agent vorgelegt hat und noch niemand angesehen hat.
- Die Liste „Vorgelegt“ entfällt wieder, die Projektseite ist wieder eine eigene Ansicht (die Besetzung), und der Reiter „Kandidaten-Sets“ entfällt: [ADR 0025](0025-besetzung-und-durchgang.md).
- Geändert durch [ADR 0029](0029-oberflaeche-kasten-mit-buehne.md): Die Werkstatt mit dem Eingang und `/projekte` entfallen; die Startseite `/` ist der Start (Projektwand, „Fragen an dich“, „Bei Claude“), die Seitenleiste enthält Start, Bibliothek und die Projekte in ihrer Farbe, Farben, Radien und Schriften sind neu (Bricolage Grotesque und Hanken Grotesk statt Instrument Sans).

## Kontext

Die Web-UI aus M2–M4 ist ein Standardlayout in Grau: Kopfleiste, Projektliste links, je Projekt die Reiter „Assets“ und „Kandidaten-Sets“. Sets und Assets sind getrennte Welten, obwohl „Übernehmen“ das eine zum anderen macht. Wer am Zug ist, Mensch oder Agent, steht nirgends. Agenten finden sich nur unter Verwaltung. Rainer nennt das Ergebnis langweilig, unübersichtlich und verwirrend.

Kiste erfüllt zwei Aufgaben, die nur indirekt zusammenhängen (Vorgabe Rainer, 20.10.2026):

1. **Bibliothek:** alle Assets verwalten, schnell ansehen und auswählen. „Habe ich schon etwas Passendes?“, „Wie sah das aus?“, „Welche Hintergrundmusik passt, oder muss etwas Neues entstehen?“, für Menschen und für Agenten.
2. **Erzeugen:** Agenten liefern Entwürfe (Kandidaten-Sets). Rainer wählt einen aus und verbessert ihn weiter oder übernimmt ihn direkt. Auch „keiner passt“ muss möglich sein. Kommentare lassen sich an eine Stelle des Assets heften (ADR 0013).

Drei Konzepte wurden entworfen und verglichen (A „Leitstand“, B „Lichttisch“, C „Zwei Spuren“). Rainer wählte A.

## Entscheidung

- **Zwei Bereiche** in der Seitenleiste: **Werkstatt** (Eingang, Wartet auf Agenten) und **Bibliothek** (alle Assets, Suche). Projekte sind Filter und Gruppen, keine eigene Ansicht. Assets und Sets stehen in einer Liste (die Art ist eine Spalte), die Reiter entfallen. Adressen unter `/p/<projekt>/…` bleiben für Links gültig.
- **Eingang ist abgeleitet, nicht zugewiesen.** Ein Eintrag entsteht aus (a) einer Version oder einem Set eines Agenten, das auf Urteil wartet (Status `review`, Set mit unmarkierten Kandidaten), (b) einem Thread, den ein Agent als erledigt gemeldet hat, (c) einer Erwähnung. **Wartet auf Agenten** ist die Spiegelsicht (offene Threads, Verwerfungen und Lauf-Ausgänge nach ADR 0014; dasselbe, was `list_open_feedback` dem Agenten zeigt). Gespeichert wird nur, was es schon gibt; es gibt keine Zuweisung (Anforderungen, Abschnitt 7).
- **Ablauf eines Laufs:** Sichten (Kontaktabzug) → **Finale** (Favoriten nebeneinander, 3D und Bild gekoppelt, Punkte setzen) → Ausgang: **Übernehmen**, **Übernehmen & verbessern** (Punkte gehen als Feedback an die neue Version), **Neuer Lauf** (Richtung aus den Favoriten) oder **Keiner passt** (mit Grund). Favorit und Verworfen bleiben Markierungen am Kandidaten, Freigeben und Verwerfen bleiben der Status am Asset.
- **Bibliothek:** Suche nach Bedarf mit Facetten (Typ, Status, Projekt, Tag, Ersteller, Dauer, Loop) und den Sortierungen Relevanz und „Freigegebene zuerst“. Treffer zeigen eine Vorschau (Bild, 3D-Turntable, Textausschnitt, Hörprobe ab F-35). Quick Look mit Leertaste. Auswahl: Referenz kopieren (`projekt/asset`), Vergleichen, Herunterladen. Eine Zeile „Agent-Sicht“ zeigt den gleichwertigen `kiste search`-Befehl. „Nichts dabei?“ erzeugt nur einen kopierbaren Brief; Kiste startet nichts und weist nichts zu.
- **Agenten sichtbar:** Agenten sind abgerundete Quadrate mit Roboter-Symbol, Menschen Kreise (die Form trägt die Unterscheidung, nicht die Farbe). „Aktiv vor …“ kommt aus der letzten Token-Nutzung (F-73).
- **Optik (hell):** Grund `#ECEEF2`, Fläche `#FFFFFF`, Linie `#E2E5EA`, Text `#12151C`, gedämpft `#5B6372`, Signal `#2A4BEF` (Auswahl, „Du bist dran“). Status (Fläche/Text): Entwurf `#EEF0F4`/`#3A4252`, In Prüfung `#FFF1CC`/`#7A4F00`, Freigegeben `#DDF3E6`/`#0E6B40`, Verworfen `#FDE3E0`/`#A3281C`. Radien: Panels 12, Schaltflächen 8, Chips voll. Schriften **Instrument Sans** und **JetBrains Mono** (Zahlen, Seeds, Befehle), selbst gehostet über `@fontsource`, wie Geist heute (N-5). Der Dunkelmodus (F-111) leitet sich aus der Palette des Konzepts B ab.
- **Tastatur:** `J`/`K` Eintrag, `F` freigeben, `X` verwerfen, `C` kommentieren, `P` Punkt setzen, `V` Favoriten vergleichen, `␣` Quick Look, `⌘K` Suche.

## Begründung

- A beantwortet „unübersichtlich“ am direktesten: Der Einstieg sagt, was jetzt dran ist, und der Kreislauf (Anforderungen, Abschnitt 1) wird zur Struktur.
- Beide Aufgaben bekommen einen eigenen Raum, statt sich Reiter zu teilen.

## Verworfen

- **B „Lichttisch“** (dunkle Bildwand): beste Bildbeurteilung, aber wer am Zug ist, zeigen nur kleine Marker, und Text, Audio und JSON passen schlecht zur Wand. Übernommen: der Dunkelmodus und später eine Vollbühne zum Setzen von Punkten.
- **C „Zwei Spuren“** (Verlauf als Dialog): macht den Kreislauf selbst sichtbar, braucht aber lange Seiten und zeigt Bilder klein; höchster Aufwand. Übernommen (später): der Verlauf als Reiter im Asset.

## Konsequenzen

- „Wartet auf dich“ darf nie zur Aufgabenverwaltung werden: kein Feld „zugewiesen an“, keine Fälligkeit.
- Neue Abfrage für den Eingang und die Zähler (`GET /inbox`), abgeleitet aus Status, Markierungen, Threads und Erwähnungen.
- Die Suche muss „Bedarf“ können: heute müssen alle Wörter vorkommen, nötig sind ODER mit Rangfolge und „Freigegebene zuerst“. Agenten brauchen Tags und Beschreibung beim Anlegen (CLI und MCP).
- Anforderungen (`docs/requirements.md`): F-53 ist MVP; neu sind F-25 (Ausgang eines Laufs), F-26 (Finale), F-46 (Suche nach Bedarf), F-47 (Auswahl in der Bibliothek) und F-115 (Eingang).
- Die bestehenden Viewer, Komponenten (Radix) und Adressen bleiben; ersetzt werden Tokens, App-Shell, Projektseite, Kontaktabzug-Fußleiste und Promote-Dialog.
- Der Entwurf liegt als Artifact vor („Kiste – Drei Designkonzepte“, privat); die Werte oben sind die verbindliche Fassung.

## Nachtrag (31.10.2026): Sets im Eingang (#289)

> Ersetzt durch [ADR 0020](0020-auswahl-mit-agenten-favorit.md): Ein Set wartet, solange es keine Entscheidung hat und nicht überholt ist. Das Finale, die Schrittleiste und die Markierungen entfallen; die Ansicht kennt Passt, Nehmen, + Behalten und Keiner passt.

Auf dem NAS haben 95 % der Sets höchstens sechs Kandidaten; für sie war der Umweg über die Seite des Sets die meisten Klicks. Darum:

- Das Detail eines Sets im Eingang zeigt die Kandidaten selbst, mit Filter und Entscheidungsleiste. Die Seite des Sets bleibt für die Einzelansicht, Name, Verschieben und Archivieren.
- Ein Set wartet auch, wenn nur noch Favoriten ohne Entscheidung da sind (nicht mehr nur bei unmarkierten Kandidaten). Sonst fiele es beim letzten Klick aus dem Eingang, bevor man den Favoriten übernehmen kann. Sind alle verworfen, wartet es nicht mehr.
- Nach einer Entscheidung geht es zum nächsten wartenden Set; ein Hinweis nennt, was geschehen ist, und verlinkt das neue Asset und das Set. Am Ablauf (Sichten, Finale, Ausgang) ändert das nichts.
