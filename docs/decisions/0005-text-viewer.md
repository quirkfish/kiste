# ADR 0005: Text-Viewer mit Shiki und react-markdown

- Status: angenommen (Umsetzung #42)
- Datum: 19.10.2026

## Kontext

F-32 verlangt, Text, Markdown, JSON, YAML und Godot-Ressourcen (`.tscn`, `.tres`) mit Syntax-Hervorhebung zu zeigen. Die Dateien stammen von Agenten und Nutzern und sind nicht vertrauenswürdig: Markdown darf nie als HTML ausgeführt werden und nichts von selbst nachladen (N-4), und die Oberfläche darf keine Dienste außerhalb des eigenen Servers brauchen (N-5, kein CDN). Dateien können beliebig groß sein; ein Text von 50 MB darf den Browser nicht einfrieren.

## Entscheidung

- **Hervorhebung: Shiki** (MIT) im fein gegliederten Kern (`shiki/core`) mit der **JavaScript-Regex-Engine**, nicht der WebAssembly-Engine. Jede Grammatik ist ein eigener dynamischer Import und damit ein eigener Chunk; der Build enthält nur `markdown`, `json`, `yaml`, `gdresource` (bringt `gdscript` und `gdshader` mit), `gdscript`, `xml` (bringt `java` mit) und `csv`, nicht die rund 250 Sprachen des Pakets. `gdresource` kennt Godots `.tscn` und `.tres`. Die Themes `github-light` und `github-dark` färben jeden Token mit CSS-Variablen; das Farbschema der Seite wählt, ohne neu einzufärben.
- **Sprache der Datei:** die Endung entscheidet, der MIME-Typ ist nur ein Hinweis, denn der Server hält für `.tscn`, `.gd` oder `.yaml` oft nur `application/octet-stream` oder `text/plain`.
- **Markdown: `react-markdown` mit `remark-gfm`** (beide MIT), ohne `rehype-raw`. GFM gehört dazu, weil Agenten Tabellen und Aufgabenlisten schreiben. Schaltbar auf den Quelltext.
- **Sicherheitsregeln für Nutzer-Markdown:**
  - Rohes HTML (`<script>`, `<img onerror>`, `<iframe>`) erscheint als Text; Elemente baut allein React aus dem Syntaxbaum, es gibt kein `innerHTML`.
  - Links nur mit `http:`, `https:` oder `mailto:` (geprüft über `new URL(…).protocol`, damit auch getarnte Schemata wie `java\tscript:` scheitern); alles andere, auch relative Adressen, bleibt Text. Web-Links öffnen mit `rel="noopener noreferrer nofollow"` und ohne Referrer.
  - Bilder werden nie als `<img>` gerendert, auch relative nicht: Es erscheint der Alternativtext, bei Web-Adressen als Link. So gibt es keine Tracking-Pixel in Nutzer-Markdown.
  - Der Inhalt jeder anderen Textdatei steht ausschließlich als Text im Dokument.
- **Grenzen** (gemessen in Chromium, auch mit vierfach gedrosselter CPU: längster Long Task rund 100 ms):

  | Grenze | Wert | Grund |
  |---|---|---|
  | Geladener Anfang | 1 MiB per Range-Request | Größe laut Dateiinfo; der Rest bleibt dem Download, mit Hinweis |
  | Zeilen im Dokument | 30 000 | Jede Zeile ist ein Element; eine Million Zeilenumbrüche oder ein eingerücktes Zahlen-Array würden die Seite anhalten |
  | Text mit Hervorhebung | 256 KB | Jeder Token ist ein Element: 512 KB Quelltext ergeben 100 000 bis 200 000 |
  | Markdown, gerendert | 128 KB | react-markdown läuft in einem Zug und kostet gut 3 ms je KB (1 MB: 7 s); darüber gibt es den Quelltext |
  | Zeile mit Hervorhebung | unter 1 000 Zeichen | Die Auswertung wächst schneller als linear, bei YAML 3,5 ms für 1 000, 13 ms für 2 000 und 78 ms für 5 000 Zeichen; längere Zeilen bleiben ohne Farbe |
  | Tokenisieren | Abschnitte von höchstens 8 ms (Ziel), darin Blöcke von höchstens 50 Zeilen und 2 000 Zeichen, zusammen höchstens 4 s | Zwischen den Abschnitten kommt die Oberfläche zum Zug; ein Block ist nie größer als ein paar Zeilen |

- **Einzeiliges JSON** wird eingerückt, indem der Text umbrochen wird, nicht der Wert neu geschrieben: Zahlen wie `12345678901234567890` (Seeds), Schlüsselreihenfolge, doppelte Schlüssel und Escapes bleiben, was `JSON.parse` mit `JSON.stringify` verändern würde. Ungültiges oder abgeschnittenes JSON bleibt, wie es ist.
- **Lizenzen:** Alle gebündelten Grammatiken einschließlich der mitgezogenen sind MIT: `csv` (mechatroner), `gdresource`, `gdscript` und `gdshader` (godot-vscode-plugin), `java`, `json`, `markdown` und `xml` (microsoft/vscode), `yaml` aus `textmate/yaml.tmbundle` (dessen `Syntaxes/YAML-license.txt` ist die MIT-Lizenz, Copyright (c) 2015 FichteFoll); die Themes `github-light` und `github-dark` (primer) ebenfalls MIT. Die neuen npm-Pakete: 111 MIT, 1 ISC (`@ungap/structured-clone`).

## Begründung

- **Shiki**: nutzt dieselben TextMate-Grammatiken wie VS Code und kennt Godot-Ressourcen, die in den üblichen Bibliotheken fehlen. Hell und dunkel in einem Durchlauf, modular, ohne Laufzeit-Zugriff auf Fremdes.
- **JavaScript-Engine statt Oniguruma/WASM**: spart rund 450 KB WebAssembly und braucht keine CSP-Ausnahme (`wasm-unsafe-eval`), falls die App später eine CSP bekommt. Alle sieben Grammatiken laufen damit richtig.
- **react-markdown**: Der Syntaxbaum wird direkt zu React-Elementen, es entsteht nie ein HTML-String, den ein Sanitizer säubern müsste. Der sichere Zustand ist der Standard; rohes HTML wäre erst mit einem zusätzlichen Plugin möglich.
- **Zeitscheiben statt Web Worker**: Block- und Zeitbudget halten den längsten Long Task in den Messungen bei etwa 100 ms (CPU vierfach gedrosselt) und brauchen keinen zweiten Bundle- und Nachrichtenweg.

## Verworfen

- highlight.js und Prism: nach unserem Kenntnisstand keine Grammatik für `.tscn`/`.tres` in den Standardsätzen.
- Vollständiges Shiki-Bundle (`shiki`, `shiki/bundle/full`): alle Sprachen im Build.
- `marked` oder `markdown-it` mit DOMPurify: erzeugt HTML, dessen Sicherheit an der Bereinigung hängt; hier wird kein HTML gebraucht.
- CodeMirror: ein Editor-Gerüst, Bearbeiten im Browser ist ausgeschlossen.
- Virtualisierte Liste für große Texte: Mit umschaltbarem Zeilenumbruch haben Zeilen keine feste Höhe; die Grenzen oben sind einfacher.

## Konsequenzen

- **Bekannte Lücke: Die App-Shell hat keine Content-Security-Policy**; nur Dateiantworten (`download.ts`) tragen eine. Die Sicherheit von Nutzer-Markdown beruht allein auf dem Rendern (kein HTML, keine `<img>`, Link-Liste). Eine CSP für die SPA (etwa `img-src 'self' data: blob:`, `connect-src 'self'`) wäre eine Verteidigungslinie mehr und bekäme ein eigenes ADR (inzwischen angenommen: ADR 0007).
- Gerendertes Markdown zeigt rohes HTML (`<br>`, `<details>`) als Text, der Quelltext-Schalter bleibt der Ausweg. Bilder, auch relative auf Dateien derselben Version, erscheinen nicht.
- Große Dateien sind nur teilweise zu sehen (erste 1 MiB, höchstens 30 000 Zeilen) und ab 256 KB ohne Farbe; ein abgeschnittenes, minifiziertes JSON erscheint als eine Zeile.
- Eine neue Sprache braucht einen Eintrag in `GRAMMARS` (`lib/highlight.ts`) und in `BY_EXTENSION` (`lib/text-source.ts`); sie kostet erst, wenn eine Datei dieser Sprache geöffnet wird.
- Im Haupt-Bundle wächst nur die Auswahl des Viewers (+1,2 KB). Eine Godot-Szene lädt einmalig rund 200 KB (65 KB gzip), gerendertes Markdown rund 138 KB (41 KB gzip).
- Die Grenzen sind in Chromium gemessen; auf langsamen Geräten wirkt das Zeitbudget (8 ms je Abschnitt), die Zeichen- und Zeilengrenzen sorgen dafür, dass auch ein einzelner Block klein bleibt.
