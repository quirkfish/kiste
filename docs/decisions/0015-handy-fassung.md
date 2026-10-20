# ADR 0015: Handy-Fassung der Web-UI

- Status: angenommen (Umsetzung #136, 20.10.2026)
- Datum: 20.10.2026

## Kontext

F-110 verlangt, dass Sichten, Kommentieren und Freigeben auf dem Handy gehen. Die Oberflächen aus ADR 0012 (Eingang, Bibliothek, Kontaktabzug und Finale, Punkte) liefen nach ihren Issues einspaltig, aber ohne Feinschliff: Die Schublade statt der Seitenleiste galt erst unter `md` (768 px), Schaltflächen waren am Handy 40 px hoch, und ein langer Text oder Codeblock im Textviewer weitete die Seite auf 1800 px.

## Entscheidung

- **Schwelle `lg`:** Die Handy-Fassung gilt unter 1024 px, auch quer gehalten: Schublade statt Seitenleiste, Listen vor Details in zwei Schritten.
- **44 px:** Jedes Bedienelement unter `lg` misst mindestens 44 px (eine Regel im Button-Baustein, `max-lg:min-h-11 max-lg:min-w-11`; Felder, Chips, Kästchen mit Beschriftung und Links in den Abläufen folgen). Die drei Hauptaktionen unten messen 56 px: *Verwerfen | Kommentar | Freigeben* im Eingang, *Entscheiden* im Finale. Marker haben eine unsichtbare Tippfläche von 44 px, der Punkt bleibt klein.
- **Eingaben:** Felder haben unter `lg` 16 px Schrift, sonst zoomt iOS hinein. Kein Doppeltipp-Zoom (`touch-action: manipulation`); der Zwei-Finger-Zoom bleibt.
- **Blätter von unten** (`PhoneSheet`) für alles, was sonst eine Spalte oder ein Dialog wäre: der Kommentar-Editor (auch für Punkte), die Entscheidung im Finale, die Vorschau der Bibliothek. Esc und Kreuz schließen, Eingaben bleiben erhalten. Das System zeichnet die Tastatur und die Statusleiste; Kiste malt keine (`interactive-widget=resizes-content`, wo der Browser es kennt).
- **Ränder:** `viewport-fit=cover` mit `env(safe-area-inset-*)` an Leisten, Blättern und Schublade.
- **Bühnen:** Auf einer Bühne (gezoomtes Bild, 3D) gehört der Finger dem Zoomen und Drehen. Darum hat das Finale als wischbare Reihe zusätzlich Pfeile, und Punkte setzt man, nachdem man das Werkzeug eingeschaltet hat, mit einem Tipp.
- **Prüfung als Regel:** `e2e/phone.spec.ts` lässt jede Seite der Abläufe durch `expectPhoneFit` laufen (Viewport 390×844, dazu 360×740, 430×932 und quer): Nichts ragt über den Rand, jedes Bedienelement misst über seine Bounding Box mindestens 44 px, kein Feld hat unter 16 px Schrift. Ein absichtlicher Überlauf macht den Test rot.

## Begründung

- Eine Regel im Baustein statt vieler Ausnahmen an einzelnen Schaltflächen: Neue Schaltflächen sind von selbst groß genug. Als Nebenwirkung werden auch Verwaltung und Tokens unter `lg` etwas höher.
- `lg` statt `md`: Auch ein quer gehaltenes Handy (rund 740 bis 850 px breit) soll die Handy-Fassung bekommen; dabei fallen Tablets im Hochformat (768 bis 1023 px) mit hinein.
- Der Test ist die Regel: Wer eine Seite ergänzt, die waagerecht scrollt oder zu kleine Ziele hat, bemerkt es in der CI.

## Konsequenzen

- Nicht geprüft werden konnte, was Playwright nicht kann: eine echte Tastatur und ein echtes Gerät. iOS Safari ignoriert `interactive-widget=resizes-content`; dort liegt ein Blatt hinter der Tastatur, bis iOS das fokussierte Feld selbst ins Bild bringt. Die Kerbe und der Home-Balken sind per CDP nachgestellt, Safari wurde nicht gesehen.
- Nicht Teil: eine eigene App, Offline-Betrieb und Push-Benachrichtigungen (F-54).
- Eigens für das Handy gestaltet sind die Abläufe aus #136 (Eingang, Entscheidung, Punkte, Finale, Bibliothek); die übrigen Seiten bekommen nur die allgemeinen Regeln (Schublade, 44 px, 16 px).
