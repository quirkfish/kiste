# ADR 0029: Oberfläche „Kasten“ mit Bühne: Start statt Eingang, eigener Stil

- Status: angenommen (Entscheidung Rainer, 30.11.2026: „A mit B-Bühne“ aus drei Richtungen; den Text nach dem Gegenlesen nahm er am selben Tag an)
- Datum: 30.11.2026
- Umsetzung: Meilenstein M5.6 „Oberfläche Kasten“ (GitHub-Issues, Reihenfolge nach „Depends on“).
- Ändert [ADR 0012](0012-web-ui-werkstatt-und-bibliothek.md) (Seitenleiste, Optik, Farben, Radien, Schriften), [ADR 0021](0021-eingang-nur-fuer-fragen.md) und [ADR 0025](0025-besetzung-und-durchgang.md) (der Eingang ist keine Seite mehr; Besetzung und Durchgang bleiben, ihre Optik ändert sich). [ADR 0015](0015-handy-fassung.md) gilt weiter.
- Entwurf zum Anklicken: [0029-mockup.html](0029-mockup.html), Richtung „D · A mit Bühne“ (Hell/Dunkel, Handy-Breite). Die Schriften lädt nur der Mockup von Google Fonts; die App hostet sie selbst (Abschnitt 4).

## Kontext

Rainer (30.11.2026): Kiste sei „von der Funktionsweise her gut, wirklich gut“, die UI habe sich aber nicht mitentwickelt, viele Dinge ergäben keinen Sinn mehr, etwa der Eingang, „wenn alles projektbezogen ist“; Kiste brauche vielleicht einen eigenen Stil statt des Standards aus React und shadcn. Er wollte erst Mockups sehen.

Stand der Live-Instanz (30.11.2026, nur lesend, Desktop und Handy-Breite):

- **Der Eingang ist leer und trotzdem die Startseite.** „Wartet auf dich“ steht bei 0, „Wartet auf Agenten“ bei 5. Die einzige Information der Seite steht im Leerzustand: vier Projekte mit 16, 66, 106 und 280 neuen Assets. Das ist eine Projektübersicht im Kostüm eines Eingangs; die rechte Hälfte der Seite zeigt nichts.
- **Die Seitenleiste trägt zu viel.** Vier Gruppen, „Alle Assets“ und „Suche“ öffnen dieselbe Seite, Zähler werden abgeschnitten („16 ne“), die Leiste scrollt waagerecht, Agenten und „Verwalten“ liegen unter der Kante. Die Buchstaben-Avatare unterscheiden die neun Projekte nicht (drei „D“, zwei „E“).
- **Die Projektzeile hat vier gleich gewichtete Schaltflächen** plus „Verlauf“ (280 Zeilen im Zustand „Neu“). Beurteilt wird im Durchgang. Der Hinweis „Noch kein Abgleich mit dem Spiel“ steht dauerhaft vor dem Inhalt.
- **Auf der Asset-Seite kommt der Inhalt zuletzt:** Titel, Beschreibung, sechs Aktionen, Status, Freigeben/Verwerfen, Tags und Tag-Feld liegen vor dem Bild; Papierkorb und Gast-Link wiegen so viel wie Freigeben.
- **Der Durchgang** (ADR 0025) ist die beste Idee der Oberfläche und sieht aus wie ein Formular: schmale Mittelspalte auf leerer Fläche, Varianten als Mini-Reiter.
- **Die Bibliothek beginnt mit 15 Bedienelementen** (native Auswahl- und Datumsfelder) vor dem ersten Treffer. `/projekte` zeigt Markdown roh (`**Drohnenmine**`).
- Alles besteht aus Standardbausteinen (Radix/shadcn) in Grau und Blau; man erkennt nicht, dass es Kiste ist.

Die Funktionen sind davon nicht betroffen: Zustände, Durchgang, Urteile, Rollen und API tragen.

## Ziele

- Der Start sagt auf einen Blick, wo etwas neu ist, und führt mit einem Klick in den Durchgang.
- Jedes Projekt hat ein Gesicht (Form und Farbe), das man in der Seitenleiste, auf dem Start und im Projekt wiedererkennt.
- Beurteilt wird auf einer ruhigen, neutralen Fläche, auf der nur der Inhalt Farbe hat.
- Eine Handlung je Zeile statt vier; Seltenes hinter einem Menü.
- Ein eigener Stil aus wenigen, wiederverwendbaren Bausteinen.

Nicht Ziel: den Funktionsumfang zu ändern; die Seiten der Verwaltung, der Einladung, der Gäste und der Anmeldung neu zu entwerfen (sie erben Farben, Schriften und Bausteine); die 3D-, Video- und Text-Viewer neu zu bauen; eine Schnellsuche als Palette (⌘K springt weiter zum Suchfeld der Bibliothek); ein Design-System als eigenes Paket.

Auf keinen Fall: eine Funktion verlieren (was heute im Eingang, auf der Asset-Seite oder in der Bibliothek geht, geht danach auch); Kontrast unter 4,5:1; Inline-`style`-Attribute im HTML oder fremde Quellen (ADR 0007, N-5); eine Aufgabenverwaltung (Anforderungen, Abschnitt 7).

## Wege, die zur Wahl standen

Drei Richtungen, gezeigt auf denselben Seiten (Start, Projekt, Durchgang, Asset, Bibliothek, Bauteile):

- **A „Kasten“:** Kiste wörtlich genommen. Jedes Projekt ist eine Kiste in eigener Farbe, jedes Asset ein Fach darin; Zustände sind Anhänger, Urteile Tasten mit Kante. Hell zuerst, farbig, tastenfreundlich auf dem Handy.
- **B „Sichtung“:** Grau, Kopfleiste statt Seitenleiste, Varianten als Filmstreifen, Urteile als Fettstift-Zeichen. Das beste Urteilen, aber wenig eigenes Gesicht (erinnert an Lightroom) und die Projekte nur als Strich.
- **C „Pult“:** Leuchtmelder, Pegelanzeigen, Punktmatrix-Ziffern, für Ton gebaut. Am charaktervollsten, am schwersten zu pflegen (Glühen, Schriftdienst, Handy eng).

Rainer wählte A mit der Bühne von B („D“). Die Hülle gibt Orientierung und Identität, die dunkle neutrale Bühne taugt zum Beurteilen. Eine Regel hält die Mischung zusammen: **Bühne ist alles, was Inhalt beurteilt; Zeichen stehen auf dem Inhalt, Anhänger am Asset.**

## Entscheidung

### 1. Orte

| Ort | Adresse | Inhalt |
|---|---|---|
| Start | `/` | Projektwand, „Fragen an dich“, „Bei Claude“ |
| Projekt | `/p/<projekt>` und darunter | unverändert (Besetzung, Durchgang, Asset, Set, Einstellungen) |
| Bibliothek | `/bibliothek` | ein Eintrag der Seitenleiste; Suchfeld zuerst, Filter im Popover |
| Verwaltung | im Benutzermenü | Agenten, Benutzer, Audit-Log (`/admin/…`), Tokens, Konto; Adressen unverändert |

**Es entfallen:** der Eingang als Seite und als Eintrag der Seitenleiste, `/projekte`, der Eintrag „Suche“ (⌘K bleibt), die Gruppen „Werkstatt“ und „Agenten“ der Seitenleiste. Alte Adressen leiten weiter: `/projekte` auf `/`, `/?side=…` auf `/`, `/?entry=<projekt>/<asset>` auf die Seite dieses Assets. Die Abfragen `GET /inbox` und `GET /inbox/counts` bleiben; sie speisen den Start.

Die **Seitenleiste** enthält: Kiste (Marke), Start (mit dunklem Zähler für „Fragen an dich“, solange er über 0 steht; er ersetzt den Zähler des Eingangs und hält die Fragen auf jeder Seite sichtbar), Bibliothek (mit ⌘K-Hinweis), die aktiven Projekte (Kiste in Projektfarbe, Name, ruhig „n neu“), „n leere Projekte“, unten Benutzer, Sprache (F-112) und Hell/Dunkel (F-111) wie heute. Für „Bei Claude“ gibt es keinen Zähler. Die Agenten finden sich als Ersteller-Filter der Bibliothek und in „Bei Claude“; die Zeit ihrer letzten Aktivität sehen weiter nur globale Admins (Verwaltung).

### 2. Start (`/`)

- **Kopf:** „Start“, Datum, „n neu in m Projekten“, rechts ein Suchfeld, das mit ↵ zur Bibliothek springt (wie ⌘K).
- **Projektwand:** je Projekt mit Assets eine Kachel, sortiert nach Zahl der neuen Assets, dann nach Größe. Kachel: Kiste, Name, Bestandsstreifen, Legende (nur Zustände mit Zahl; „kein Spiel-Abgleich“, solange `usage_synced_at` fehlt) und „Durchgang starten · n“ (bei n = 0 „Öffnen“). Der **Bestandsstreifen** ist die Kiste voller Zellen, eine je Asset in der Farbe seines Zustands (ab 400 Assets proportional). Ein Klick auf die Kachel öffnet das Projekt. Projekte ohne Assets stehen als Chips in einer Zeile „Leer“, dahinter „Neues Projekt“ (globale Admins).
- **Randspalte:** **„Fragen an dich“** ist der frühere Eingang „Wartet auf dich“ (ADR 0021): leer ein ruhiger Satz („Nichts wartet auf dich“), sonst die Einträge nach Projekt gruppiert (Titel, Grund), jeder verlinkt auf die Seite des Assets oder Sets, wo wie bisher entschieden wird. **„Bei Claude“** ist „Wartet auf Agenten“: Liste mit Agenten-Avatar (abgerundetes Quadrat, ADR 0012), Titel, Projekt, Grund, Datum; verlinkt auf die Seite des Sets. Beide Listen scrollen in der Karte, es gibt kein „alle anzeigen“.
- **Archivierte Projekte:** unter der Wand ein zugeklappter Abschnitt „Archiviert (n)“ (nur wenn n > 0) mit „Wiederherstellen“ für Projekt-Admins; das ersetzt den Schalter von `/projekte`.
- **Bearbeiten und Archivieren** eines Projekts wandern in den Reiter „Einstellungen“ der Projektseite (Projekt-Admins, ADR 0016), dort kommt die Farbe (Abschnitt 3) dazu. Die Beschreibung wird als Markdown gerendert, in Listen als Klartext gekürzt.
- **Handy:** eine Spalte, die Randspalte unter der Wand.

Ein „Durchgang fortsetzen“ gibt es nicht: Beurteilte Assets verlassen „Neu“, der nächste Durchgang beginnt von selbst beim ersten Neuen (ADR 0025).

### 3. Projektfarbe („Kiste“)

- **Palette** (zehn Farben; `ink` ist die Schrift auf der Fläche, jeweils ≥ 4,5:1):

  | Schlüssel | Farbe | ink | Schlüssel | Farbe | ink |
  |---|---|---|---|---|---|
  | `amber` | `#E8912D` | `#2A1600` | `rose` | `#CC3D68` | `#FFFFFF` |
  | `teal` | `#2A9D8F` | `#04201C` | `sky` | `#19A7C9` | `#021D25` |
  | `violet` | `#7E62D9` | `#FFFFFF` | `orchid` | `#9D52A8` | `#FFFFFF` |
  | `cobalt` | `#2F6AD0` | `#FFFFFF` | `moss` | `#5FA23A` | `#08200A` |
  | `olive` | `#9AA12C` | `#1B1D02` | `brick` | `#D2603A` | `#1F0A03` |

- **Vergabe und Speicherung:** Neue Spalte `projects.color` (Schlüssel der Palette). Beim Anlegen bekommt ein Projekt die nächste freie Farbe in der Reihenfolge `amber`, `teal`, `violet`, `cobalt`, `rose`, `sky`, `orchid`, `moss`, `olive`, `brick` (sind alle vergeben, die am seltensten verwendete); Projekt-Admins ändern sie in den Einstellungen. Die Migration vergibt den bestehenden Projekten Farben nach Anlegedatum; nach dem Deploy werden die neun Projekte der Live-Instanz einmalig über die API auf die Farben des Mockups gesetzt (Zwergen-Idler `amber`, Drohnenmine `teal`, D&D-Begleiter `violet`, 3d Prototyp `cobalt`, kritzel `rose`, Space Boys `sky`, dnd `orchid`, erbgang `moss`, erbgang-lokal `olive`); Rainer ändert sie danach in den Einstellungen, wenn er will. `Project.color` steht in der API, `ProjectCreate.color` und `ProjectUpdate.color` sind optional (damit auch bei `create_project` im MCP und in der CLI).
- **Verwendung:** Kiste (Seitenleiste, Kachel, Projektkopf), Rand der Bestandskiste, Fläche des aktiven Eintrags der Seitenleiste und der primären Schaltfläche der Projektseiten, aktuelle Marke im Fortschrittsstreifen. Die Farbe trägt nie allein eine Bedeutung: Der Name steht daneben, die Kiste ist Wegweiser, nicht Information.
- Gesetzt wird sie als CSS-Variable über die `style`-Property von React (CSSOM), nicht als `style`-Attribut im HTML (ADR 0007). Umgesetzt wurde sie stattdessen über `data-crate`-Regeln im CSS (siehe Nachträge).

### 4. Hülle

- **Schriften** (selbst gehostet über `@fontsource-variable/*`, Lizenz OFL-1.1, N-5): **Bricolage Grotesque** für Titel und große Zahlen (Breite 90 %), **Hanken Grotesk** für die Oberfläche, **JetBrains Mono** für Pfade, Seeds und Befehle (bleibt). Instrument Sans entfällt. Skala: Seitentitel 34/700, Kacheltitel 21/700, Zeilentitel 16/600, Text 14, Meta 12–13, große Zahl 36/700.
- **Farben** (Namen wie in `index.css`; ersetzen die Werte aus ADR 0012; `colors.test.ts` zieht nach). Gerechnet gegen die Regeln des Tests: jede Textfarbe auf jeder Fläche ≥ 4,5:1, Fokusring ≥ 3:1.

  | Token | hell | dunkel |
  |---|---|---|
  | `background`, `sidebar` | `#E2E8EE` | `#0E1318` |
  | `muted` (Arbeitsfläche) | `#F4F6F9` | `#171E25` |
  | `card`, `popover` | `#FFFFFF` | `#202933` |
  | `border` | `#D3DBE3` | `#2A3541` |
  | `foreground` | `#14212D` | `#EAF0F5` |
  | `muted-foreground` (einziger gedämpfter Ton für Text) | `#4A5D70` | `#A8B7C5` |
  | `primary` / `primary-foreground` | `#14212D` / `#FFFFFF` | `#EAF0F5` / `#0E1318` |
  | `secondary`, `accent` (Hover) | `#E8EDF2` | `#26313C` / `#2B3744` |
  | `signal`, `ring` / `signal-foreground` | `#2C52C4` / `#FFFFFF` | `#93ABFF` / `#0E1318` |
  | `destructive` | `#B3392A` | `#FF8E7B` |
  | `edge` (Kante, kein Text) | `#CDD6DF` | `#0B0F13` |

  Die Status-Tokens (Entwurf, In Prüfung, Freigegeben, Verworfen) bleiben wie in `index.css`. **Neue Tokens `state-*`** für die Zustände der Besetzung (Schrift auf Fläche, hell | dunkel): `attn` `#8F5B00` auf `#FCEBC2` | `#F2B92E` auf `#3A2F12`; `new` `#2C52C4` auf `#DBE4FB` | `#93ABFF` auf `#1D2A50`; `game` `#17704F` auf `#CFEADD` | `#5FD3A2` auf `#163A2C`; `need` `#85378A` auf `#EFD9F0` | `#DC9FDF` auf `#3B2441`; `left` `#AD3825` auf `#F7D9D2` | `#FF8E7B` auf `#41201A`; `never` `#4F6070` auf `#DFE6ED` | `#9BAAB9` auf `#26313C`; `stock` `#46688A` auf `#D9E5F0` | `#8FB0D1` auf `#22313F`.
- **Formen:** Bühne und Kachel 26–28 px, Panel 22–24, Zeile 20, Taste 15 (klein 12), Feld 16, Pille 999; ein Anhänger hat links eine Spitze (11 px) und ein Loch. Statt weicher Schatten eine **Kante** (3 px `edge` unter Taste, Zeile, Kachel). Eine Taste gibt beim Drücken 2 px nach.
- **Bausteine:** vorhandene Radix-Bausteine (`Button`, `Badge`, `Input`, `Dialog`, `DropdownMenu`, `Skeleton`, `Textarea`) bekommen die neue Optik; neu sind **Kiste**, **Anhänger** (Zustand), **Taste** (Urteil mit eingeprägtem Kürzel: Passt, Keiner passt, Kommentieren), **Umschalter** (statt nativer Auswahl für Typ, Ansicht, Status), **Filter-Popover**, **Bestandsstreifen** und **Fortschrittsstreifen**. Die 44-px-Regel des Buttons (ADR 0015) gilt für alle.

### 5. Bühne

- **Was Bühne ist:** der Durchgang, die Viewer für Bild, 3D, Video und Ton einschließlich Vergleich (Schieberegler), die Kandidatenansicht der Set-Seite und die Vorschau der Bibliothek. Text, Markdown, JSON und Datei-Info bleiben in der Hülle (Lesefläche).
- **Immer dunkel und neutral, in beiden Themes:** Fläche `#0D0D0F`, Text `#ECECEE` (16,5:1) und `#A9A9B1` (8,3:1), Linie `#2E2E33`, Filmstreifen `#0A0A0B`. Fokusring auf der Bühne: `stage-ring` `#93ABFF` (8,8:1; der `ring` der Hülle hätte hell nur 2,9:1). Kein Farbstich; der Inhalt wird nie getönt. Wellenform weiß (nicht in Projektfarbe), Schachbrett dunkel. Die Bühne trägt eigene Tokens (`stage-*`); ein Baustein `Stage` setzt sie, damit keine dunkle Fläche ad hoc entsteht.
- **Varianten als Filmstreifen:** dunkle Leiste mit Lochreihe oben und unten, je Variante Vorschau und Nummer in schmaler Schrift (Breite 75 %), der Favorit des Agenten mit gelber Marke, die gewählte mit weißem Rahmen.
- **Urteil als Fettstift-Zeichen auf dem Inhalt:** „Passt“ ein gelber Ring (`#FFD23F`), „Keiner passt“ ein rotes Kreuz (`#FF6B57`), in 0,5 s gezeichnet (SVG-Strich mit leichter Unruhe); „Nehmen“ einer anderen Variante trägt den Ring wie „Passt“, „kommentiert“ kein Zeichen. Das Zeichen ist Rückmeldung und bremst nicht: Der Durchgang schaltet wie heute sofort weiter (die Urteilstasten ruhen weiter 300 ms nach dem Erscheinen eines Assets, `PASS_TIMING`), das Zeichen läuft auf dem verlassenen Asset aus. Blättert man mit `←` zu einem beurteilten Asset zurück, steht dessen Zeichen ohne Zeichnen auf der Bühne. Mit `prefers-reduced-motion` erscheinen Zeichen ohne Zeichnen. Der Anhänger am Asset bleibt der Zustand in der Hülle.
- **Fortschritt wie heute (`PROGRESS_BUTTONS`), neu gestaltet:** Bis 40 Assets und in breiter Ansicht ein Strich je Asset mit Sprung (das aktuelle umrandet); darüber und auf dem Handy ein Streifen aus gleich breiten Stücken ohne Sprung (das aktuelle in Projektfarbe). Die Farben folgen den vier Urteilen von heute: bestätigt grün, umgewählt Signalblau, keiner passt rot, kommentiert gelb, offen neutral. Der Zähler darunter nennt sie („27 bestätigt · 1 umgewählt · 4 verworfen · 8 kommentiert · 240 offen“).
- **Tasten unter der Bühne** sind Tasten der Hülle: Passt, `#n nehmen`/Andere, Keiner passt, Kommentieren mit ihren Kürzeln (F-113, ADR 0025). Tastenhilfe: das Fragezeichen öffnet sie, statt dass die Zeile dauerhaft unter der Bühne steht.
- **Handy:** wie ADR 0015 (drei große Tasten unten, Varianten als Leiste darüber, Fortschritt als Balken).

### 6. Projektseite, Asset-Seite, Bibliothek

- **Projektseite:** Kopf mit Kiste, Name, Beschreibung (zwei Zeilen), „Durchgang starten · n“, „Hochladen“, Einstellungen. Darunter die **Zustandsschalter** (Zahlen wie in ADR 0025) und der Bestandsstreifen, der Hinweis „Noch kein Abgleich“ als schmale Zeile mit „Einrichten“ und „Ausblenden“ (im Browser je Benutzer und Projekt gemerkt), der **Typ als Umschalter** (ohne Zahlen), ein Suchfeld, das mit ↵ zur Bibliothek dieses Projekts springt (`/bibliothek?project=<projekt>&q=…`, ersetzt den Link „In der Bibliothek suchen“), **Liste oder Raster**, „n als gesehen markieren“. Die **Zeile** zeigt Vorschau, Name, Pfad, Anhänger mit dem Satz zum Stand; bei Zeiger oder Fokus (auf dem Handy immer) erscheinen **Passt** und **Keiner passt** (mit der Haltezeit von 5 s und Rückgängig, ADR 0025) und ein Menü „…“ mit Kommentieren, Gebraucht für … und Verlauf, und zwar nur dort, wo `verdictPlace` die Zeile nennt (Zustand „Neu“, gemeldete Korrektur); in den übrigen Zuständen stehen die Urteile wie heute im Aufgeklappten. Im Zustand „Neu“ bleibt „Durchgang starten · n“ unter der Liste am unteren Rand haften. Eine Tastaturauswahl der Zeilen (`J`/`K`) ist nicht Teil dieses ADR. Raster (Standard für Bild, 3D, Video): Karte mit Vorschau, Nummer, Name, Anhänger.
- **Asset-Seite, Inhalt zuerst:** schlanker Kopf (Zurück, Titel, Anhänger für Typ und Maße, **Status** (Entwurf, In Prüfung, Freigegeben, Verworfen, mit den Status-Tokens), Zustand im Spiel aus `usage` und `needed`, wenn bekannt, und Version; rechts Freigeben und Verwerfen mit ihren Kürzeln `A` und `R` und „…“ mit Neue Version, Gast-Link, Verschieben, Gebraucht für …, Archivieren, Papierkorb). Die Besetzungszustände (Neu, Wartet auf dich) gibt es nur in der Besetzung, nicht am Asset. Links die Bühne mit Werkzeugen darüber (Zoom, Hintergrund, Marker) und der Versionsleiste darunter; rechts Reiter **Details** (Beschreibung, Tags, Im Spiel, Herkunft und Läufe, Dateien, Metadaten, Selbstprüfung, Gast-Links mit Widerruf), **Versionen** (Liste, Vergleich, Statusverlauf), **Kommentare**. Nichts davon entfällt; es wandert in die Reiter.
- **Bibliothek:** Suchfeld zuerst; aktive Filter als Chips; ein Knopf „Filter“ öffnet das Popover (Art: Assets oder Kandidaten-Sets, Typ, Status, Im Spiel, Projekt, Tag, Ersteller, Zeitraum, Schalter für alle Wörter, offene Kommentare, Verworfene ausblenden, Archivierte, Löschvorschläge, Papierkorb); Sortierung als Menü; Liste oder Raster. Die Karten tragen Status und Zustand im Spiel wie heute. Beibehalten: die Zeile „So sucht ein Agent dasselbe“ mit Kopieren, der Brief „Nichts Passendes dabei?“ (F-47) unter den Treffern, die Auswahl (Referenz kopieren, Vergleichen, Herunterladen) als Leiste am unteren Rand, „Zuletzt angesehen“ bei leerem Suchfeld.

### 7. Bewegung, Barrierefreiheit, Handy

- Bewegung nur als Antwort auf eine Handlung: Taste gibt 80 ms nach, Zeilenaktionen blenden in 120 ms ein, Fettstift 0,5 s, Meldung 0,22 s. `prefers-reduced-motion` nimmt alles außer Zustandswechseln.
- Aktionen, die am Zeiger erscheinen, erscheinen auch bei Fokus (`:focus-within`). Zustände tragen immer Text, nie nur Farbe. Kiste und Streifen sind für Screenreader ausgeblendet; die Legende nennt die Zahlen.
- Handy: die Regeln aus ADR 0015 (Schwelle `lg`, 44 px, `PhoneSheet`, `expectPhoneFit`) bleiben; die Seitenleiste ist weiter die Schublade, die Kopfzeile bleibt wie heute (Menü, Marke); der Mockup in Handy-Breite zeigt sie so. `expectPhoneFit` läuft auch über den Start.

## Begründung

- Der Start beantwortet Rainers Frage aus ADR 0025 („in welchem Projekt ist was interessant und top aktuell“) an einer Stelle; der Eingang war seit ADR 0021 und 0025 meist leer, seine Handlungen stehen in der Besetzung (Zustand „Wartet auf dich“) und auf den Seiten von Asset und Set.
- Eine Kiste in Projektfarbe löst das Wiederfinden der Projekte (Form und Farbe statt Buchstabe) und gibt Kiste ein Gesicht, ohne Daten zu erfinden: Der Streifen zeigt die Zahlen, die es schon gibt.
- Die Bühne trennt Hülle und Inhalt: Auf der dunklen neutralen Fläche hat nur das Asset Farbe; so ist das Urteil über Bild, Ton und Modell nicht von der Farbe des Rahmens abhängig. Ein neutrales Dunkel ohne Farbstich ist die gewohnte Umgebung, wenn man Bilder kritisch ansieht; dass es im hellen Theme als dunkles Fenster in hellem Rahmen steht, ist ein Preis, den die Mischung zahlt (siehe Konsequenzen).
- Eine Handlung je Zeile macht 280 Zeilen lesbar; das Beurteilen bleibt im Durchgang.
- Alles bleibt in Radix und Tailwind; neu sind Tokens und wenige Bausteine, keine neue Abhängigkeit außer zwei Schriften (OFL).

## Verworfen

- **B oder C als Ganzes:** siehe oben (B ohne Gesicht, C mit höchstem Pflegeaufwand und engem Handy).
- **A ohne Bühne:** Bild, Wellenform und Modell stünden auf hellen, getönten Flächen. Das blendet in langen Sitzungen und färbt das Urteil (Projektfarbe, weißer Rahmen); die neutrale dunkle Fläche ist der Grund für die Bühne.
- **Den Eingang behalten und seinen Leerzustand verbessern:** Er bliebe ein Ort mit meist leerer Hälfte und dopplte die Besetzung.
- **Eine reine Zahlenübersicht auf dem Start** (ohne Kiste): Die Zahlen gibt es auch in der Seitenleiste; der Streifen ist die Übersicht, die dort fehlt.
- **Projektfarbe aus dem Slug berechnen:** Bei neun Projekten und zehn Farben kollidieren sie. **Freie Farbwahl:** Kontrast der Schrift darauf wäre nicht gesichert.
- **Schriften von Google Fonts:** verbietet ADR 0007 (`default-src 'self'`) und N-5.
- **Schnellsuche als Palette (⌘K):** gezeigt im Mockup, aber neue Funktion und neuer Baustein; später.
- **„Durchgang fortsetzen“ mit gespeicherter Position:** unnötig, siehe Abschnitt 2.

## Konsequenzen

- **Anforderungen** (`docs/requirements.md`) anpassen: F-115 (Eingang → „Fragen an dich“ und „Bei Claude“ auf dem Start, der Leerzustand-Satz entfällt), F-116 (Satz zur Seitenleiste), Abschnitt 4.12 (neu F-118: Start; F-111 und F-110 bleiben), N-5 (Schriften). Hinweise in ADR 0012, 0021, 0025.
- **Tests:** `colors.test.ts` prüft die Werte dieses ADR statt der aus ADR 0012 und ergänzt `state-*` und `stage-*`; E2E-Specs, die den Eingang oder `/projekte` nennen (`shell`, `inbox`, `seen`, `cast`, `first-run`, `invitations`, `roles`, `projects-roles`, `phone-project-list`), ziehen nach; der Eingang-Spec wird ein Start-Spec; `expectPhoneFit` für den Start.
- **Vertrag:** `Project.color` und `ProjectCreate/Update.color`; der Start braucht die Zahlen je Zustand für **alle** Projekte: `GET /cast/counts` liefert dafür je Projekt `counts` (alle sechs Zustände) und `syncedAt` (bis dahin nur `new`; #390). Zahlen je Typ gibt es nicht (der Typ-Umschalter hat keine). OpenAPI und Client werden neu erzeugt (`api:generate` ohne Diff).
- **Datenbank:** eine Migration für `projects.color`.
- **Abhängigkeiten:** `@fontsource-variable/bricolage-grotesque` und `@fontsource-variable/hanken-grotesk` kommen, `@fontsource-variable/instrument-sans` geht (alle OFL-1.1, selbst gehostet).
- **Links:** `/projekte` in `states.tsx` (NotFound), `member-card.tsx` (Projekt verlassen) und `project-nav.tsx` fällt weg bzw. zeigt auf `/`.
- Wer im Eingang inline entschied, öffnet jetzt die Seite des Assets oder Sets: ein Klick mehr, dafür ein Ort weniger. Läuft „Fragen an dich“ wieder voll (11.11.: 403 Einträge), tragen die Gruppierung nach Projekt und die Urteile in der Zeile der Besetzung.
- Die Mischung braucht Disziplin: Dunkle Flächen entstehen nur über `Stage`; neue Viewer laufen darüber.
- Im hellen Theme steht die Bühne als dunkles Fenster im hellen Rahmen (Kontrast gewollt). Wirkt das auf Dauer zu hart, ist ein dunklerer Rahmen um die Bühne im hellen Theme die erste Stellschraube, nicht eine hellere Bühne.

## Dem Bau überlassen

Die Form der Abfrage für den Start (entschieden: erweitertes `/cast/counts`, eine Abfrage für alle Projekte, gemessen 124 bis 131 ms über 50 Projekte bei 100 000 Versionen, Grenze N-3 300 ms; #390), eine Zeile „Claude · vor 6 Tagen“ je Kachel (nur, wenn die Abfrage sie liefert), die Zellgröße des Streifens, die Texte (de/en), die technische Umsetzung des Fettstifts (SVG mit `feTurbulence` oder vorgezeichnete Striche, beides ohne `style`-Attribut), die Reihenfolge der Issues in einem Meilenstein (Vorschlag: Tokens, Schriften, Bausteine; Projektfarbe mit den Einstellungen für Bearbeiten, Archivieren und Farbe; Start mit Weiterleitungen, Seitenleiste und Benutzermenü; Projektseite mit Streifen; Bühne mit Durchgang und Viewern; Asset-Seite und Set-Seite; Bibliothek; Handy-Prüfung und Anforderungen).

## Nachträge der Umsetzung (30.11.2026)

Was die Umsetzung (M5.6, #388 bis #402) gegenüber dem Text oben geändert oder ergänzt hat; der Status bleibt „angenommen“.

**Orte und Start (Abschnitte 1 und 2)**

- Die Abfrage für den Start ist das erweiterte `GET /cast/counts`: je Projekt `counts` (alle sechs Zustände, dieselbe Rechnung wie die Besetzung ohne Typ) und `syncedAt`; das Feld `new` entfiel. Eine Abfrage für alle Projekte, gemessen 124 bis 131 ms über 50 Projekte bei 100 000 Versionen (Grenze N-3 300 ms); Start und Seitenleiste teilen sich denselben Abruf (#390, #393).
- „Ein Klick mehr“ heißt konkret: Mit dem Eingang entfielen sein Typfilter, der Punkt „neu“ je Eintrag, das Abarbeiten am Stück mit `F` bzw. `J`/`K` und das Band „Du bist dran“ auf der Asset-Seite (#393).
- Eine Zeile „Claude · vor 6 Tagen“ je Kachel gibt es nicht, weil die Abfrage sie nicht liefert (#393).
- Archivieren hat in den Einstellungen eine Rückfrage (auf `/projekte` gab es keine), weil dabei auch die Gast-Links ruhen; Wiederherstellen geht ohne (#392).
- Die Farbe wird mit „Speichern“ gespeichert, nicht schon beim Klick, sonst gäbe jeder Pfeiltastendruck eine Änderung samt Eintrag im Audit-Log (#392).
- Der Slug wird in den Einstellungen nur angezeigt, nie geändert: ADR 0016 gilt unverändert (#392).
- Eine ungültige Farbe beantwortet die API mit 400 `validation_failed` wie jeden anderen Schemaverstoß (#388).

**Projektfarbe (Abschnitt 3)**

- Die Palette steht als Regeln `[data-crate="<key>"]` in `index.css` (Fläche `--crate`, Schrift `--crate-ink`), nicht als CSS-Variable über die `style`-Property: So steht jeder Hex-Wert genau einmal, `colors.test.ts` liest ihn von dort, und es entsteht kein `style`-Attribut (#389, #391).
- Eine Zahl auf der Projektfarbe (in „Durchgang starten · n“ und „n neu“ am aktuellen Projekt der Seitenleiste) ist eine umgekehrte Pille: Fläche `crate-ink`, Schrift `crate` (`CRATE_COUNT` in `crate.tsx`). Ihr Kontrast ist so der Grundwert der Farbe (≥ 4,53:1); die vorher mit Schwarz abgedunkelte Fläche fiel bei teal, brick, moss, sky und olive unter 4,5:1 (#423).
- „Durchgang starten · n“ ist an Kachel, Kopf und Dock ein Baustein (`StartPassLink`) mit einem zugänglichen Namen („Durchgang starten, n neu“); wer weder kommentieren noch urteilen darf, sieht „Ansehen · n“, weil er im Durchgang nur blättern kann (#423).
- Auch „Mitglied hinzufügen“ in den Einstellungen ist eine Taste in Projektfarbe (`crate`), wie „Speichern“ darüber: Beide sind primäre Tasten der Projektseite (#423).

**Hülle (Abschnitt 4)**

- Zusätzliche Tokens, die der Abschnitt nicht nennt: `verdict-pass` und `verdict-pass-foreground` (die volle grüne Taste „Passt“), `input` (Feldrand, 3:1 gegen Karte und Arbeitsfläche) und die `sidebar-*`-Tokens, aus den Werten der Tabelle abgeleitet (#389, #391).
- Felder haben eine eigene Fläche `card`; gemessen (#423) stehen sie nur auf `card`, `popover` und der Arbeitsfläche `muted`, wo `input` ≥ 3:1 hat. Auf `background`, `secondary` und `accent` (2,75 bis 2,89:1) steht keins; ein Feld dort bräuchte eine Fläche `card` darunter oder ein dunkleres `input`. Gesperrte Felder (`secondary`) sind von WCAG 1.4.11 ausgenommen.
- Die Schaltfläche `destructive` ist getönt: hell 10 % in Ruhe und 12 % bei Hover, dunkel 15 % und 20 %, damit die Schrift ≥ 4,5:1 behält; der Test liest die Werte aus den Klassen (`button.tsx`).
- `bg-muted` ist nur die Arbeitsfläche (`main`); andere Füllflächen nehmen `secondary`, Hover `accent`, Skeletons `foreground/8`.
- Die Radien stehen in einem eigenen `@theme`-Block (`rounded-tile|panel|row|button|button-sm|field|pill`), weil ein Eintrag in `@theme inline` selbstbezügliche Variablen ergäbe; `rounded-2xl` bis `rounded-4xl` sind nicht kleiner als `rounded-xl`. Die Kante ist die Farbe `edge` plus der Schatten `shadow-edge`, und `cn` aus `@/lib/utils` kennt beide (#389, #391).
- Höhen am Rechner: Taste und Feld 36 px (der Mockup hat 40 und 44 px); unter `lg` gilt weiter die 44-px-Regel (#391).
- Der Umschalter (`SegmentedControl`) ist eine Radiogruppe (`role="radiogroup"`/`radio`, `aria-checked`, ein Tab-Halt, Pfeiltasten) und ersetzt den Umschalter der Set-Seite (#391).
- Der Fokusring ist app-weit voll deckend (≥ 3:1); ein Test sucht den Quelltext nach durchscheinenden Ringen ab (#391).
- Die Urteilstaste „Kommentieren“ ist gelb (`state-attn`), der Mockup zeigt sie neutral (#391).

**Bühne (Abschnitt 5)**

- `.stage` belegt alle Tokens neu, die die Bausteine in `components/ui/*` lesen, und `@custom-variant dark` gilt auch im Teilbaum der Bühne; so stehen Tasten, Felder und Menüs auf der Bühne ohne eigene Varianten (#397).
- Neue Tokens `stage-favorite` (`#FFD23F`, Favoritenmarke und Ring „Passt“), `stage-favorite-foreground` und `stage-mark-none` (`#FF6B57`, Kreuz „Keiner passt“), dazu die Utility `film-perforation` für die Lochreihe (#398, #399).
- Das Schachbrett startet dunkel, der Schalter macht es hell; Video richtet sich am Rechner nach der festen Höhe des Viewers, am Handy nach dem Seitenverhältnis des Videos; ein `StageSkeleton` hält beim Laden die Größe der Bühne (#397).
- Im Filmstreifen ist jeder Eintrag ein Schalter mit `aria-pressed`; die Pfeiltasten gehören weiter dem Durchgang (#398).
- Am Rechner hat der Durchgang keine eigene Taste „#n nehmen / Andere“: ↵ wechselt wie in F-113 zwischen „Passt“ und „#n nehmen“, gewählt wird über den Filmstreifen oder die Ziffer; „Andere“ gab es auch vorher nur am Handy (#398).
- Der Fortschritt steht am Rechner unter den Tasten, am Handy unter der Kopfzeile, weil dort unten die Tasten kleben (#398, #399).
- Das Fettstift-Zeichen wird in 0,4 s auf dem beurteilten Asset gezogen, und so lange bleibt der Durchgang dort; die Urteilstasten ruhen dabei (am nächsten Asset ruhen sie danach weiter 300 ms nach dem Erscheinen). Über dem nächsten Asset steht nie ein Zeichen des vorigen, weil es dort wie dessen Urteil wirkte. Kommentieren schaltet ohne Pause weiter; Blättern, „Rückgängig“ und das Ende nehmen das Zeichen sofort weg. Mit `prefers-reduced-motion` steht das Zeichen sofort, die Pause bleibt. Wer Tempo vor der Rückmeldung will, setzt `PASS_TIMING.markDrawMs` auf 0: Dann schaltet der Durchgang sofort weiter, und beim Vorwärtsgehen wird kein Zeichen gezogen. Die Pfade werden auf die gemessene Bühne umgerechnet, weil die Technik des Mockups die Linie in Chrome zerfallen lässt (#399, #419; ersetzt „bremst nicht“ aus Abschnitt 5).
- Die Höhe der Bühne kommt am Rechner aus dem Layout statt aus festen `100dvh − …rem`-Abzügen: Durchgang, Asset-Seite und Set-Seite sind eine Spalte in Fensterhöhe, die Fläche der Bühne nimmt per Flex den Rest, und `useStageFit` speist daraus `--stage-height` (Fläche abzüglich Werkzeugleiste und Knöpfen des Viewers). Die Bühne ist dort mindestens 10 rem hoch (Asset-Seite 18 rem), darunter scrollt die Seite (#419).
- Der Fortschrittsstreifen nimmt vorhandene kräftige Töne, ist für Screenreader ausgeblendet, und der Zähler darunter nennt die Zahlen (#399).

**Projektseite, Asset-Seite, Bibliothek (Abschnitt 6)**

- Der Typ-Umschalter der Projektseite zeigt immer alle sechs Typen, weil die API keine Typen je Projekt kennt (#395).
- Zeilen und Raster (`RowActions`, `CastCard`): Wo `verdictPlace` die Zeile nennt („Neu“, gemeldete Korrektur), erscheinen Passt und Keiner passt bei Zeiger oder Fokus (am Handy immer), dazu „…“ mit Kommentieren, „Gebraucht für …“ und Verlauf; sonst hat das Menü nur „Gebraucht für …“ und Verlauf, die Urteile stehen im Aufgeklappten. Abweichend vom Mockup stehen Verlauf und Kommentieren nur im Menü (der Mockup zeigt eigene Knöpfe; Issue und Abschnitt 6 nennen das Menü); `?open=<slug>` klappt weiter auf. Das Raster ist Standard für Bild, 3D und Video, die Wahl Liste/Raster merkt sich der Browser je Typfilter (`kiste.castLayout.<typ|all>`); „Durchgang starten · n“ haftet im Zustand „Neu“ unten (`PassDock`) (#396).
- Set-Seite: Der Kontaktabzug steht auf der Bühne; die große Ansicht (`?c=n`) hat den Filmstreifen mit den Ziffern `1`–`9` und vorn „Bisher“ (die aktuelle Version des Ziels) auf `V`, weil `B` hier „+ Behalten“ bleibt (im Durchgang ist `B` Bisher); die Vor-/Zurück-Links entfallen, die Pfeile bleiben. „Bisher“ zeigt bei zwei Bildern den Schieberegler (Bisher links, Kandidat rechts), sonst die Version des Ziels allein und ohne Punkte, damit kein Kommentar mit einem Ort im Ziel am Kandidaten landet. Die Leiste mit Passt, Nehmen, + Behalten und Keiner passt klebt unten (am Rechner als Karte, am Handy über die ganze Breite) (#401).
- Die primäre Taste in Projektfarbe (`crate`) hat als Fokus einen Rahmen in `foreground` mit 2 px Abstand, denn `ring` hätte auf mancher Projektfarbe unter 3:1 (#395).
- Die Asset-Seite hat Adressen für ihre Reiter, `?tab=versions|comments`, und `?thread=<id>` öffnet die Kommentare bei diesem Thread; die Feedback-Threads aus `kiste feedback` und `list_open_feedback` verlinken so (`?v=<n>&thread=<id>`). Unter der Bühne steht eine Versionsleiste (#400).
- Die Zahl am Filterknopf der Bibliothek zählt die Chips ohne das Projekt (der Zeitraum einmal, „alle Wörter“ zählt mit); „Im Spiel“ ist ein eigener Anhänger (`InGameTag`), der Status bleibt ein `StatusBadge` mit den Status-Tokens (#402). „Filter zurücksetzen“ folgt derselben Zahl und nimmt „alle Wörter“ mit zurück (#423).
- Die Einstellungen eines Projekts sind ein Reiter „Assets | Einstellungen“ unter dem Kopf, nicht ein Element im Kopf neben „Hochladen“ (#395).
- Das Filter-Popover der Bibliothek nimmt für das Projekt ein natives `<select>` und für den Zeitraum native Datumsfelder; den Umschalter gibt es für Typ, Art, Status und „Im Spiel“ (#402).
- Im Zustand „Wartet auf dich“ ist der Weg zur Frage die Handlung der Zeile: in der Liste ein Knopf, der immer sichtbar bleibt; im Raster steht der erste Grund auf der Karte und „Zur Frage“ als erster Eintrag im Menü „…“ (#423).
- Der Versionsvergleich wählt „Nebeneinander | Schieberegler“ mit dem `SegmentedControl` (#423).

**Handy (ADR 0015)**

- `PhoneSheet` fängt den Fokus bewusst nicht ein (ADR 0015): Sein Inhalt ist ein Formular, das den Fokus beim Öffnen selbst nimmt; `Esc` schließt und gibt den Fokus an den Auslöser zurück. Nur das Filter-Blatt der Bibliothek ist ein modaler Dialog mit Tab-Umlauf, sein Kopf mit „Fertig“ bleibt beim Scrollen stehen (#402, #423).

**Seitenleiste und Verwaltung (Abschnitt 1)**

- Das Benutzermenü hat einen Eintrag „Administration“; Benutzer, Agenten und Audit-Log sind dort Reiter (`/admin/…`). Die Zeit der letzten Aktivität eines Agenten steht in seiner Karte unter `/admin/agents` (`GET /agents` liefert `lastActiveAt`), weil sie vorher nur in der entfallenen Agenten-Gruppe der Seitenleiste stand. Die Seitenleiste ist breiter, damit Name und „n neu“ Platz haben (#394).
