# ADR 0025: Besetzung und Durchgang

- Status: angenommen (Entscheidung Rainer, 28.11.2026: Entwurf „A mit Durchhören“ aus drei Konzepten)
- Datum: 28.11.2026
- Ändert [ADR 0022](0022-durchsicht.md) (die Liste „Vorgelegt“ entfällt), [ADR 0021](0021-eingang-nur-fuer-fragen.md) und [ADR 0020](0020-auswahl-mit-agenten-favorit.md) („Passt“ und „Nehmen“ geben frei) und [ADR 0012](0012-web-ui-werkstatt-und-bibliothek.md) (die Projektseite ist wieder eine eigene Ansicht; der Reiter „Kandidaten-Sets“ entfällt).
- Geändert durch [ADR 0029](0029-oberflaeche-kasten-mit-buehne.md): Der Eingang, auf den sich dieser ADR stützt, ist keine Seite mehr (der Start zeigt „Fragen an dich“ und „Bei Claude“); Besetzung und Durchgang bleiben, ihre Optik ändert sich (Projektkopf, Bestandsstreifen, Bühne mit Filmstreifen und Fettstift-Zeichen).
- Entwurf zum Anklicken: https://claude.ai/artifact/LaKzKjRoh3rKNHgLgEpzMZ (privat; Reiter „A · Besetzung“ und „Prototyp · Durchhören“).

## Kontext

Rainer (28.11.2026): „Wenn ich gerade die KI viel entwickeln lasse und nicht immer dabei bin, dann verliert man den Überblick, was die KI schon belegt hat, was irrelevant geworden ist. […] Man muss eine bessere Möglichkeit bekommen, herauszufinden, in welchem Projekt welche Sachen gerade interessant und top aktuell sind, wo ich drauf achten muss, was ich beurteilen muss.“

Stand der Live-Daten (NAS, nur lesend, 28.11.2026):

- „Vorgelegt“ hat 823 Posten (358 Läufe, der Rest Versionen „In Prüfung“); in einer Viertelstunde kamen 21 dazu.
- Gruppiert nach Agent, Projekt und Abstand unter 30 Minuten sind es **48 Lieferungen**; die Hälfte hat sechs oder mehr Posten, die größte 82.
- Es sind **602 verschiedene Assets**: 221 Läufe stehen zusammen mit ihrem Ziel-Asset in derselben Liste.
- Rainer hat in fünf Wochen 56 Läufe entschieden, an 10 Tagen.
- In kritzel betreffen 119 der 128 offenen Läufe ein Asset, das im Spiel ist, 7 eines, das nicht mehr im Spiel ist. 25 offene Läufe haben einen neueren Lauf für dasselbe Ziel; bei 81 zeigt das Ziel inzwischen eine andere Version als den Favoriten.
- Von 150 Assets im Spiel sind 148 „Entwurf“ oder „In Prüfung“, 2 „Freigegeben“.
- „Im Spiel“ ([ADR 0023](0023-im-spiel.md)) meldet nur kritzel; die anderen Projekte haben nie `kiste sync` ausgeführt.

Der Eingang lief am 11.11. bei 403 Posten über (ADR 0021), „Vorgelegt“ steht heute bei 823 (ADR 0022). Beide Male wurde neu geschnitten, welche Ereignisse in welcher Liste stehen. Das Problem ist die Einheit: Die Listen zeigen **Ereignisse** (ein Lauf, eine Version in Prüfung), Rainer denkt in **Dingen** (dem Ton für die Raketen-Explosion), und Agenten erzeugen Ereignisse schneller, als ein Mensch sie öffnen kann. Was noch zählt, steht in den Daten (im Spiel, überholt, aktuelle Version), bestimmt aber weder Reihenfolge noch Gruppierung.

## Ziele

- Je Projekt auf einen Blick: was im Spiel ist, was neu ist, was nicht mehr gebraucht wird.
- Jedes Asset steht einmal da. Läufe und Versionen sind seine Geschichte, keine eigenen Posten.
- Beurteilen geht schnell: ein Tastendruck je Asset, alt gegen neu, Alternativen in Reichweite.
- Nicht beurteilen ist erlaubt und hinterlässt keinen Rückstand.

Nicht Ziel: die Bibliothek (projektübergreifendes Suchen und Wiederverwenden) neu zu ordnen; ein Begriff „Lieferung“ im Datenmodell; eine Übersichtsseite über alle Projekte.

Auf keinen Fall: wieder eine Liste, die schneller wächst, als man sie abarbeiten kann; eine Aufgabenverwaltung (Anforderungen, Abschnitt 7).

## Wege, die zur Wahl standen

- **A „Besetzung“** (gewählt): Die Projektseite zeigt jedes Asset einmal, geordnet nach dem, was das Spiel benutzt. Baut fast nur auf vorhandenen Daten. Zeigt den Anlass einer Änderung nur als Notiz des Laufs.
- **B „Lieferungen“**: Der Einstieg ist ein Verlauf der Agenten-Sitzungen, je Lieferung als Unterschied zum Spiel. Macht aus 823 Posten 48 Einträge mit Anlass, braucht aber einen neuen Begriff: Entweder nennt der Agent die Lieferung (API, CLI, MCP, Skill), oder Kiste rät aus Zeit und Tags; Raten ging beim Ziel schon einmal schief (ADR 0021, `hint-run-2`). Ein Verlauf ist außerdem kein Überblick über den Stand.
- **C „Lagekarte“**: Alle Assets eines Projekts als gefärbte Felder auf einem Bildschirm. Der beste Überblick, aber zum Beurteilen ungeeignet (Töne sehen gleich aus) und ohne brauchbare Bereiche nur ein bunter Teppich.

Dazu als Ort zum Beurteilen der **Durchgang** (im Entwurf „Durchhören“). Rainer wählte am 28.11.2026 A mit dem Durchgang. Von B bleibt, dass „Neu“ nach Zeit geordnet ist und die Notiz des Laufs zeigt; C kann später eine zweite Darstellung derselben Daten werden.

## Entscheidung

### 1. Die Projektseite ist die Besetzung

`/p/<projekt>` zeigt die Assets der Art `asset` des Projekts, jedes genau einmal. Kandidaten-Sets haben keine eigenen Zeilen; sie erscheinen als Läufe ihres Ziels (`GET /assets/{id}/runs`, ADR 0021). Der Reiter „Kandidaten-Sets“ und die Seite `/p/<projekt>/sets` entfallen; die Seite eines Sets (`/p/<projekt>/sets/<set>`) bleibt und ist vom Asset aus verlinkt. Ein aktives Set ohne Ziel hat eine eigene Zeile nur, solange es auf einen Menschen wartet (Grund `candidates`); sonst findet man es über die Bibliothek.

Jedes Asset hat für den Betrachter genau einen **Zustand**, in dieser Rangfolge:

| Zustand | Bedingung |
|---|---|
| **Wartet auf dich** | Das Asset oder ein Set mit diesem Ziel hat einen Grund der Sicht `me` (ADR 0021: `candidates`, `fix_reported`, `mentioned`). |
| **Neu** | Nicht beurteilt und seit dem letzten Durchgang des Betrachters geändert (Abschnitt 2). |
| **Im Spiel** | `usage.state = in_game`. |
| **Nicht mehr im Spiel** | `usage.state = left_game`. |
| **Nie im Spiel** | `usage.state = never`. |

Über der Liste stehen die fünf Zustände als Schalter mit Zahl, dazu „Alle“. Vorgewählt ist der erste nicht leere in der Rangfolge. Nur „Wartet auf dich“ ist hervorgehoben; die anderen Zahlen sind ruhig.

Eine **Zeile** zeigt: Vorschau (Bild, Wellenform mit Abspielen, sonst Typ-Symbol), Name, den Pfad im Spiel (aus `usage`, sonst „nicht im Spiel“), den Zustand, einen Satz zum Stand („ersetzt v2 · heute 09:02 · 3 Läufe“, „Spiel nutzt v2, aktuell ist v3“, „bis 19.11. im Spiel · Löschvorschlag von Claude“) und die Aktionen des Zustands. Aufgeklappt zeigt sie die Versionen (welche im Spiel ist), den Lauf der aktuellen Version mit seinen Kandidaten („Nehmen“) und die Notiz dieses Laufs. Ein Klick auf den Namen führt wie bisher zur Seite des Assets.

Der **Lauf der aktuellen Version** ist der, aus dessen Wahl sie stammt (`AssetRun.current`, ADR 0021). Hat der Agent danach selbst eine neuere Version hochgeladen, gibt es ihn nicht: Dann zeigen Zeile und Durchgang keine Kandidaten und kein „Nehmen“, nur die Zahl der Läufe mit Link auf ihre Seiten, und als Notiz die Änderungsnotiz der aktuellen Version. Auf der Seite eines Sets bleibt „Nehmen“ wie in ADR 0021 der ausdrückliche Weg, einen alten Lauf zurückzuholen. Hat ein Asset mehrere offene Zeilen in `usage`, zeigt die Zeile den alphabetisch ersten Pfad und „+n“.

**Gruppen:** In „Im Spiel“ und „Nicht mehr im Spiel“ nach dem Ordner im Spiel (Verzeichnis des Pfads), sonst nach Typ. Innerhalb einer Gruppe jüngste Änderung zuerst; in „Neu“ stehen Assets im Spiel vor den übrigen.

**Ohne Abgleich:** Hat ein Projekt nie `kiste sync` gemeldet (`usage_synced_at` leer), gibt es statt der drei Spiel-Zustände einen Zustand „Bestand“ und einen Hinweis, wie der Abgleich eingeschaltet wird (`kiste init`, `kiste sync` im Repo des Spiels).

**Status in der Oberfläche:** Die Besetzung zeigt „Entwurf“ und „In Prüfung“ nicht. Sie zeigt „bestätigt“ (Status `approved`) und „verworfen“ (`rejected`). API, CLI und MCP bleiben unverändert, die Seite des Assets auch.

Die bisherige Projektansicht (Bibliothek mit Projektfilter) bleibt unter `/bibliothek?project=<projekt>` und ist von der Projektseite verlinkt.

### 2. „Neu“ heißt: seit deinem letzten Durchgang

- Neue Tabelle `project_seen` (`user_id`, `project_id`, `seen_at`), eine Zeile je Mensch und Projekt. `PUT /projects/{project}/seen {until}` setzt sie (nur Session, Rolle ab Betrachter, nie rückwärts). `until` ist der Zeitpunkt, den die Liste beim Laden mitgab; was danach eintraf, bleibt neu.
- **Beurteilt** ist die aktuelle Version eines Assets, wenn ihr Status `approved` oder `rejected` ist oder ein Mensch an ihr einen offenen Wurzelthread hat (dann ist der Agent dran, wie `open_thread` in ADR 0022).
- **Geändert** hat sich ein Asset zum späteren der beiden Zeitpunkte: Anlegen der aktuellen Version, oder der Moment, in dem das Spiel eine seiner Versionen im Spiel zum ersten Mal benutzt hat (das früheste `since` aller `usage`-Zeilen dieser Version, offen oder geschlossen; sind mehrere Versionen im Spiel, der späteste dieser Momente). Ein umbenannter oder verschobener Pfad schließt in `syncUsage` die alte Zeile und beginnt eine neue für dieselbe Version; so gerechnet zählt das nicht als Änderung.
- **Neu** ist ein Asset, das nicht beurteilt ist und sich nach `seen_at` geändert hat. Ohne Zeile in `project_seen` gilt alles nicht Beurteilte als neu.
- „Entwurf“ und „In Prüfung“ machen dabei keinen Unterschied.
- „Alles gesehen“ über der Liste und am Ende eines Durchgangs setzt `seen_at`. Die Marke gilt immer für das ganze Projekt, auch wenn Liste oder Durchgang nach Typ gefiltert sind; die Schaltfläche nennt deshalb die Zahl aller neuen Assets des Projekts („42 im Projekt als gesehen markieren“).
- Die Seitenleiste zeigt je Projekt ruhig „n neu“. Der Leerzustand des Eingangs nennt die Projekte mit Neuem samt Link.

ADR 0022 hat ein Gesehen-Kennzeichen je Posten verworfen und „Alles als gesehen“ als nächsten Schritt genannt. Das hier ist dieser Schritt, mit einem Wert je Mensch und Projekt.

### 3. Urteilen

An der Zeile und im Durchgang gibt es dieselben vier Urteile (Rolle ab Bearbeiter; Kommentieren ab Kommentator):

- **Passt:** Die aktuelle Version wird freigegeben (`approved`). Stammt sie aus der Wahl eines unentschiedenen Laufs, bekommt der zusätzlich die Entscheidung `picked` für diesen Kandidaten.
- **Nehmen** (ein anderer Kandidat des Laufs der aktuellen Version): Entscheidung `picked` wie in ADR 0020/0021; der Agent bekommt den Thread „Gewählt: #n statt …“.
- **Keiner passt:** mit Lauf die Entscheidung `none` (Gründe, Notiz; verwirft die Version der Wahl), ohne Lauf Verwerfen der Version mit Begründung.
- **Kommentieren:** ein Kommentar an der aktuellen Version.

Damit „Passt“ und „Nehmen“ in einem Schritt und rückholbar bleiben, **gibt jede Entscheidung `picked` eines Menschen die Version der Wahl im Ziel frei**, in derselben Transaktion. In einem Rohmaterial-Set gibt die Entscheidung nur frei, wenn die Anfrage die Version nennt, die der Mensch ansieht (`version`), weil dort der Agent mit `set_built` bestimmt, welche Version zu einem Kandidaten gehört; passt sie nicht, antwortet der Server mit 409 `version_changed`, und nichts wird geschrieben. Bei einer ungebauten Wahl gibt es keine Version, die freizugeben wäre. Das ändert ADR 0020 („Das Ziel bleibt Entwurf; Freigeben ist ein eigener Schritt“): Für Rainer ist „Freigegeben“ sein Haken (ADR 0021), und der Haken soll an dem hängen, was er bestätigt hat. Alle Urteile werden wie bisher 5 s zurückgehalten und lassen sich in der Zeit spurlos zurücknehmen; für Freigeben und Verwerfen eines Assets ohne Lauf kommt das neu dazu.

Was der Agent erfährt, bleibt unverändert: der Thread zur Wahl, die offene Verwerfung, die Entscheidung `none` in `list_open_feedback`.

### 4. Der Durchgang

`/p/<projekt>/durchgang` geht die Assets im Zustand „Neu“ eines Projekts nacheinander durch (Filter nach Typ in der Adresse; Reihenfolge wie in der Liste). Je Asset:

- Name, Pfad im Spiel, die Notiz des Laufs (zwei Zeilen, aufklappbar), Fortschritt („3 von 8“).
- Die große Ansicht des Typs mit den vorhandenen Viewern: Ton mit Wellenform, der sofort spielt; Bild eingepasst; 3D, Video und Text wie auf der Seite des Assets.
- **Varianten:** „Bisher“ ist die Version, mit der man die aktuelle vergleichen will: die Version im Spiel, wenn sie eine andere ist als die aktuelle („Spiel nutzt v2, aktuell ist v3“ ergibt v2); sonst die Version der zuletzt geschlossenen Zeile in `usage`, die eine andere ist als die aktuelle; sonst die Version vor der aktuellen. Gibt es keine, ist der Schalter gesperrt. Dazu die Kandidaten des Laufs der aktuellen Version (Abschnitt 1), der Favorit des Agenten ist gekennzeichnet. Bei Bildern lässt sich „Bisher“ mit dem Schieberegler (F-13) überblenden.
- **Tasten:** Leertaste abspielen, `B` bisher, `1`–`9` Kandidat, `↵` Passt bzw. „#n nehmen“, `X` Keiner passt, `C` kommentieren, `←`/`→` blättern, `Esc` zurück zur Projektseite.
- Nach einem Urteil folgt das nächste Asset ohne Urteil; ein Ton spielt sofort.
- Am Ende: was entschieden wurde, was davon an den Agenten geht, und „Rest als gesehen markieren“.

Der Durchgang hat die Handy-Fassung (ADR 0015): drei große Schaltflächen (Passt, Andere, Keiner passt), Varianten als Leiste darüber.

### 5. Was wegfällt

- Die Liste „Vorgelegt“: der Eintrag der Seitenleiste, die Sicht `pile` in `GET /inbox` und `GET /inbox/counts` und die Gründe `set_open` und `review`. Der Eingang hat wieder zwei Listen.
- Der Reiter „Kandidaten-Sets“ und die Set-Liste eines Projekts.
- Die Marken „Entwurf“ und „In Prüfung“ in der Besetzung.

Was heute unbeurteilt in „Vorgelegt“ liegt, steht danach einfach in seinem Zustand (meist „Im Spiel“ oder „Nie im Spiel“), nach dem ersten „Alles gesehen“ ohne Marke.

### 6. Agenten

- `docs/agents.md`, die MCP-Anweisungen und der Skill `kiste` verlangen `kiste init` und `kiste sync` im Repo des Verbrauchers jedes Kiste-Projekts, genau einem je Projekt (steht in ADR 0023, geschieht aber nur in kritzel; zu mehreren Repos siehe Nachtrag). *Seit [ADR 0026](0026-verbraucher-je-projekt.md) gilt „genau einem je Projekt“ nicht mehr:* Jedes Repo, das Assets aus einem Projekt benutzt, meldet unter seinem eigenen Namen.
- Die Notiz eines Laufs (Beschreibung des Sets) beginnt mit einem Satz zum Anlass; die Besetzung zeigt den Anfang. Kein neues Feld.

### Dem Bau überlassen

Die Form der Abfrage und der Route für die Besetzung (eigene Route je Projekt mit Zuständen, Zählern und Blättern oder ein Filter der Suche), solange sie wie der Eingang erst die Zustände und dann nur die Inhalte der Seite lädt und N-3 hält (Lasttest mit 100.000 Versionen); woher die Seitenleiste die Zahlen je Projekt bekommt; die Texte; wie viele Kandidaten der Durchgang auf einmal zeigt, wenn ein Lauf mehr als neun hat.

## Begründung

- Die Zahl der Assets wächst langsam, die der Ereignisse schnell. Eine Ansicht, deren Einheit das Asset ist, läuft nicht über.
- Was wichtig ist, sagt das Spiel: Ein Ton, den die Spieler hören, zählt mehr als der fünfte Versuch von gestern. Die Daten dafür gibt es seit ADR 0023.
- Mit dem Zeitstempel ist „neu“ etwas, das sich mit einem Klick erledigt. Rainers eigene Regel („Solange man nichts anderes wählt, gilt der Favorit“) gilt damit auch für die Übersicht.
- Fast alles ist gebaut: `usage`, die Läufe je Asset, die Abfragen des Eingangs, die Entscheidungen mit Rückhalt, die Viewer, der Schieberegler, die Tastenkürzel. Neu sind eine Tabelle, eine Abfrage, eine Seite und der Durchgang.

## Verworfen

- **„Lieferung“ als Begriff** (Konzept B): siehe oben. Wird „Neu“ zwischen zwei Durchgängen regelmäßig dreistellig, ist das der nächste Schritt.
- **Eigenes Urteil „Bisherigen behalten“** (im Prototyp vorhanden): Welche Version das Spiel benutzt, steht in `kiste.json` und ändert sich erst, wenn der Agent neu holt. „Keiner passt“ mit Notiz sagt dem Agenten dasselbe, ohne eine neue Regel für die aktuelle Version.
- **Kandidaten des neuesten Laufs zeigen, auch wenn die aktuelle Version aus keinem Lauf stammt** (im Prototyp „Letzter Lauf“): Ein schnelles „Nehmen“ würde dann die neuere Version des Agenten verdrängen. ADR 0021 hat „Passt“ aus demselben Grund entschärft.
- **Gesehen je Typ merken**, damit ein Durchgang nur durch Töne nur Töne abhakt: drei Werte statt einem für einen Fall, den die genannte Zahl an der Schaltfläche schon erklärt.
- **Ein Zustand „Im Anflug“** (im Entwurf vorhanden): Er bräuchte eine Zeitgrenze für „frisch“. Stattdessen der Satz „Spiel nutzt v2, aktuell ist v3“ an der Zeile.
- **Eine Übersichtsseite über alle Projekte:** Die Seitenleiste mit „n neu“ und der Leerzustand des Eingangs leisten das ohne neue Seite.
- **„Vorgelegt“ als sechster Zustand behalten:** Es wäre dieselbe überlaufende Liste an anderem Ort.
- **Gruppen nach Tags:** Agenten taggen je Projekt verschieden (`slot/…` gibt es nur in kritzel).

## Konsequenzen

- Beim ersten Öffnen eines Projekts ist alles nicht Beurteilte „neu“ (kritzel: gut 250 Assets). Ein Klick auf „Alles gesehen“ räumt das.
- Projekte ohne Abgleich zeigen nur „Wartet auf dich“, „Neu“ und „Bestand“. Der volle Nutzen hängt daran, dass Agenten `kiste sync` für jedes Projekt ausführen (im Repo seines Verbrauchers, Nachtrag Nr. 3).
- „Freigegeben“ bedeutet danach „ein Mensch hat es bestätigt“; die 50 von Rainer schon entschiedenen Läufe bekommen den Haken nicht nachträglich.
- Sets ohne Ziel, die nicht warten, erscheinen in keinem Projekt mehr, nur in der Bibliothek.
- Der Vertrag ändert sich: `InboxSide` verliert `pile`, dazu kommen `project_seen` und die Route(n) der Besetzung; der Client wird wie immer aus OpenAPI erzeugt.
- Anzupassen: Anforderungen (Abschnitt 2 „Web-UI“, F-21, F-25, F-27, F-113, F-114, F-115), die Hinweise in ADR 0012, 0020, 0021 und 0022, `docs/agents.md`, README, die MCP-Anweisungen, der Skill `kiste`.
- Umsetzung als eigener Meilenstein, in dieser Reihenfolge: Abfrage und Route der Besetzung mit `project_seen`; Projektseite; Urteile an der Zeile und `picked` gibt frei; Durchgang (Ton, dann die übrigen Typen, dann Handy); Wegfall von „Vorgelegt“ und der Set-Liste; Anleitung der Agenten.

## Nachtrag 28.11.2026 (Gesamtprüfung)

Die Prüfung des ganzen Meilensteins (#369) fand Lücken, die dieser Abschnitt schließt.

1. **Der Durchgang hat ein Ende, auch ohne Urteil über jedes Asset.** `→` hinter dem letzten Asset und „Durchgang beenden“ führen jederzeit dorthin, `←` vom Ende zurück zum letzten Asset; das sendet und verwirft nichts. Das Ende nennt auch „n nicht beurteilt“. „Rest als gesehen markieren“ nennt die Zahl der Assets des Abzugs ohne Urteil, aller Typen: genau die markiert `until = asOf`. Was seit dem Abzug neu ist, bleibt neu; das Ende sagt es in einem Satz. Ein Asset ohne Version ist nie „Neu“: Es gibt nichts zu beurteilen.
2. **Ein Agent nimmt kein Urteil eines Menschen zurück.** An einer Version mit Status `approved` oder `rejected` ergibt jeder Statuswechsel eines Agenten 403 `agent_status_forbidden`. Beide Status setzen nur Menschen; der Weg des Agenten ist eine neue Version. Bisher konnte ein Agent mit `review` ein „bestätigt“ still entfernen, und seit dem Wegfall von „Vorgelegt“ zeigte das nichts mehr.
3. **Genau ein Repo meldet je Kiste-Projekt**, das seines Verbrauchers. Jeder `kiste sync` ersetzt die ganze Liste eines Projekts (ADR 0023, Nr. 4); ein zweites Repo schlösse die Einträge des ersten. Abschnitt 6 verlangte es „in jedem Repo“; das war falsch. Ein Repo, das nur einzelne Assets eines anderen Projekts benutzt, führt `kiste sync` nicht aus. Mehrere Verbraucher je Projekt entscheidet #368.
   *Ersetzt durch [ADR 0026](0026-verbraucher-je-projekt.md):* Jedes Repo meldet wieder, unter seinem eigenen Namen; je Projekt und Verbraucher gibt es eine Liste, und Abschnitt 6 gilt wieder, wie er ursprünglich stand.
4. **„Keiner passt“ nennt, was der Mensch sah.** `{kind: "none"}` nimmt wie `picked` ein `version`; weicht es von der Version ab, die verworfen würde: 409 `version_changed`, nichts wird geschrieben. Zeile und Durchgang schicken die angezeigte Version mit. „Passt“ an einem Lauf mit `none` schickt `picked` (es ersetzt `none`), nicht nur den Status.
5. **Eine ungebaute Wahl gilt als beurteilt.** Zeigt die Entscheidung `picked` eines Menschen auf einen Kandidaten ohne Version im Ziel und fiel sie nach der aktuellen Version, ist der Agent dran, wie bei einem offenen Thread (Abschnitt 2): Das Ziel ist nicht „Neu“.

Kleineres: Die Urteilstasten des Durchgangs gelten erst 300 ms nach dem Erscheinen eines Assets; ohne Abgleich entfallen „nicht im Spiel“ und „noch nicht im Spiel“; das erste Urteil hält den Zustand der Projektseite in der Adresse fest; `asOf` liegt 1 ms vor dem Beginn der Abfrage.
