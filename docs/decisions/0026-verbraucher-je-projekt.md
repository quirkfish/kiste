# ADR 0026: Benannte Listen je Verbraucher für „im Spiel“

- Status: angenommen (28.11.2026). Rainer hat die Wahl übertragen („da, wo du entscheiden kannst und einen Favoriten hast, nimm da den Favoriten“); gewählt ist Claudes Empfehlung aus Issue #368. Die Einzelheiten unten hat Claude festgelegt.
- Datum: 28.11.2026
- Ändert [ADR 0023](0023-im-spiel.md) (Nr. 4: genau eine Liste je Projekt) und den Nachtrag zu Abschnitt 6 in [ADR 0025](0025-besetzung-und-durchgang.md) (genau ein Repo meldet je Projekt).

## Kontext

ADR 0023 führt je Projekt genau eine Liste „im Spiel“; jeder `kiste sync` ersetzt sie. `kiste sync` meldet für jedes Kiste-Projekt, aus dem die `kiste.json` des Repos Dateien enthält. Die Gesamtprüfung von M5.5 hat am 28.11.2026 nachgestellt, was daraus folgt: Meldet erst Repo A und dann Repo B für dasselbe Projekt, schließt B die Zeilen von A, und die Assets von A stehen als „Nicht mehr im Spiel“ da. Das trifft schon ein Spiel, das nur einen einzelnen Ton aus dem Projekt eines anderen Spiels holt, also genau die Wiederverwendung, für die es die Bibliothek gibt (ADR 0012). Mit einem auf sein Projekt beschränkten Token scheitert der Sync stattdessen am fremden Projekt, nachdem frühere Projekte der Schleife schon geschrieben sind.

ADR 0023 hat „mehrere Listen pro Projekt“ verworfen, weil sie nicht in Sicht waren, und den Weg genannt: „Kommt es, erhält die Liste einen Namen.“ Seit ADR 0025 ordnet „im Spiel“ die Projektseite, und der Abgleich soll in jedem Projekt laufen. Bis zu diesem ADR gilt als Notbehelf die Regel „genau ein Repo meldet je Projekt“; sie verbietet die Wiederverwendung über Projekte hinweg, statt sie zu zeigen.

## Entscheidung

1. **Verbraucher.** Jede `kiste.json` trägt einen Namen `consumer`: klein, `[a-z0-9-]`, 1 bis 64 Zeichen. `kiste init` setzt ihn beim Anlegen auf den Namen des Repositorys (in diese Form gebracht; siehe Nachtrag, bis dahin der Name des Verzeichnisses), `--name <name>` gibt ihn vor. Eine `kiste.json` ohne Namen (vor diesem ADR angelegt) meldet als `default`; sie wird nicht stillschweigend umgeschrieben.
2. **Eine Liste je Projekt und Verbraucher.** Die Tabelle `usage` bekommt `consumer` (bestehende Zeilen: `default`). `PUT /projects/{project}/usage` nimmt optional `consumer` (ohne Angabe `default`) und ersetzt nur die Liste dieses Verbrauchers in diesem Projekt. Ein Pfad zeigt je Projekt und Verbraucher auf höchstens eine Version. `usage.synced` im Audit-Log nennt den Verbraucher.
3. **Zustand je Asset.** *Im Spiel* ist ein Asset, solange es in der Liste irgendeines Verbrauchers eine offene Zeile hat; *nicht mehr im Spiel*, wenn es Zeilen hat und keine offen ist; *nie im Spiel* ohne Zeilen. Der Schutz vor dem Papierkorb (ADR 0024) folgt demselben Zustand.
4. **Anzeige.** Wo Kiste den Pfad im Spiel zeigt (Projektseite, Durchgang, Seite des Assets), steht der Verbraucher davor, wenn er nicht `default` heißt oder das Asset Zeilen mehrerer Verbraucher hat. `GET /assets/{id}/usage` nennt ihn je Zeile, die Besetzung (`usage.consumer`) für die gezeigte Zeile. „Abgleich mit dem Spiel: vor …“ bleibt der jüngste Abgleich irgendeines Verbrauchers des Projekts.
5. **`kiste sync`** schickt den Namen aus der `kiste.json` mit, für jedes Projekt der Datei. Ein Projekt, das das Token nicht erreicht, wird mit einer Meldung übersprungen; die übrigen werden gemeldet, und der Befehl endet am Schluss mit einem Fehlercode.
6. **Umbenennen und Abmelden.**
   - `kiste init --name <neu>` in einem Repo mit `kiste.json` meldet den alten Namen ab (leere Liste für jedes Projekt der Datei) und schreibt den neuen; der nächste `kiste sync` meldet unter dem neuen Namen. *Geändert im Nachtrag:* erst unter dem neuen Namen melden, dann den alten abmelden.
   - Die Einstellungen eines Projekts zeigen seine Verbraucher (Name, Zahl der Dateien im Spiel, seit wann) und für Projekt-Admins „Abmelden“: Die offenen Zeilen dieses Verbrauchers werden geschlossen. So verschwindet die Liste eines gelöschten Repos, ohne dass jemand die API von Hand aufruft.
7. **Anleitung der Agenten.** Es gilt wieder, was ADR 0025 ursprünglich wollte: In jedem Repo, das Assets aus Kiste benutzt, einmal `kiste init`, Assets nur mit `kiste pull`, nach jedem Ein- oder Ausbau `kiste sync`. Ein Repo meldet für jedes Projekt, aus dem es Dateien hat, unter seinem eigenen Namen; das Token braucht dafür Schreibrecht in diesen Projekten.

## Begründung

- Die Wiederverwendung über Projekte hinweg ist die erste der beiden Aufgaben von Kiste. Eine Regel, die sie für „im Spiel“ unsichtbar macht oder Listen überschreibt, arbeitet dagegen.
- Der Name kostet eine Spalte und ein Feld; alles andere (ersetzen statt addieren, `since`/`until`, abgeleiteter Zustand) bleibt, wie ADR 0023 es gebaut hat.
- `default` für bestehende Zeilen und Dateien ohne Namen heißt: kritzel meldet nach dem Deploy unverändert weiter.

## Verworfen

- **`kiste sync` meldet nur für das eigene Projekt** (Weg 2 aus #368): kleiner, aber ein Ton, den ein zweites Spiel aus der Bibliothek holt, erschiene nirgends als benutzt und ließe sich löschen.
- **Der Verbraucher ist das Token oder der Agent:** Mehrere Repos teilen sich einen Agenten, und ein Mensch meldet mit seinem persönlichen Token.
- **Eine eigene Tabelle der Verbraucher mit Zeitpunkt des letzten Abgleichs:** Die Zeilen selbst sagen, wer meldet und seit wann; ein Verbraucher ohne offene Zeile braucht keine Anzeige.
- **Automatisches Abmelden nach einer Frist ohne Abgleich:** Ein Spiel, an dem ein Jahr niemand arbeitet, benutzt seine Assets weiter.

## Konsequenzen

- Migration 0034 (`usage.consumer`); der Vertrag wächst nur (optionale Felder, zwei Routen für die Verbraucher eines Projekts).
- Ein gelöschtes oder umbenanntes Repo hinterlässt seine Liste, bis sie jemand abmeldet; die Einstellungen des Projekts zeigen sie.
- Issue #356 (Abgleich in den anderen Projekten) ist danach ohne Vorsicht möglich.
- Anzupassen: Anforderungen (F-15), Hinweise in ADR 0023 und 0025, `docs/agents.md`, README, die MCP-Anweisungen, die Hilfe der CLI, der Skill `kiste`.

## Nachtrag 28.11.2026 (Gesamtprüfung)

Die Gesamtprüfung über #372 bis #374 fand keinen kritischen Befund, aber Lücken, die erst mit weiteren Repos auffallen (#379):

- **Wer zurückliegt, ist die gezeigte Zeile** (zu Nr. 4). Bei `in_game` zeigt die Besetzung die erste offene Zeile, deren Version nicht die aktuelle ist, erst danach nach Verbraucher und Pfad. So steht „Spiel nutzt v2, aktuell ist v3“ da, sobald irgendein Verbraucher zurückliegt, gleich wie die Verbraucher heißen; die Marke der Bibliothek folgt derselben Regel. `usage.consumers` zählt die Verbraucher mit offener Zeile; ab zwei steht der Verbraucher vor dem Pfad, auch wenn er `default` heißt.
- **Der Name kommt vom Repository** (zu Nr. 1). In einem Git-Worktree oder einem Checkout unter anderem Namen hieß der Verbraucher bisher wie das Verzeichnis, und zwei Sitzungen im selben Repo legten zwei Listen an. `kiste init` nimmt jetzt den letzten Teil der Adresse von `origin` (ohne `.git`), sonst das Verzeichnis des Haupt-Worktrees, sonst das aktuelle Verzeichnis, und nennt den gewählten Namen. Liegt hier oder darüber schon eine `kiste.json`, legt `init` keine zweite an; `--name` benennt diese um. Die Anleitung empfiehlt `kiste init --name <repo>`.
- **Umbenennen ohne Lücke** (zu Nr. 6). `kiste init --name <neu>` meldet je Projekt erst die geprüfte Liste unter dem neuen Namen und meldet danach den alten ab. Scheitert das Melden für ein Projekt, bleibt dort die Liste des alten Namens (Meldung, Fehlercode); die Datei bekommt den neuen Namen, sobald ein Projekt umgezogen ist. Bisher war jedes Asset bis zum nächsten `kiste sync` „Nicht mehr im Spiel“.
- `default` bleibt die Liste aller Dateien ohne Namen; `kiste sync` und `kiste pull` sagen das jetzt auf stderr, die Einstellungen erklären es.
