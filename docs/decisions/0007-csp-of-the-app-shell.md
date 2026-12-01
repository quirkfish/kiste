# ADR 0007: Content-Security-Policy und Sicherheits-Header der App-Shell

- Status: angenommen (Umsetzung #76)
- Datum: 19.10.2026

## Kontext

N-4 verlangt eine Content-Security-Policy; bisher trägt nur `download.ts` eine (`sandbox; default-src 'none'`, für Dateiantworten). Die App-Shell, also `index.html` und alles unter `/assets/`, kam ohne CSP und ohne weitere Sicherheits-Header; ADR 0005 nennt das als bekannte Lücke. Die Oberfläche läuft im selben Ursprung wie die API und das Session-Cookie: Gelänge es, Skript einzuschleusen (z. B. über eine Abhängigkeit oder einen Fehler beim Rendern von Nutzerinhalt), hätte es alle Rechte der angemeldeten Person. Eine strikte CSP ist die zweite Verteidigungslinie hinter dem sicheren Rendern, und sie erzwingt N-5 im Browser: Was nicht vom eigenen Server kommt, wird gar nicht erst angefragt.

Die Oberfläche braucht dafür schon heute nichts Fremdes: kein Inline-Skript (`public/theme.js` ist bewusst eine externe Datei), Schriften aus `@fontsource-variable/geist` im Build, Shiki mit der JavaScript-Regex-Engine (ADR 0005, kein WebAssembly), React setzt `style`-Props über das CSSOM, das keine CSP betrifft.

## Entscheidung

- **Wo:** `createApp` (`apps/server/src/app.ts`) setzt die Header auf jede Antwort der App-Shell und der statischen Dateien, also `index.html`, den SPA-Fallback, `/assets/…` und `theme.js`, in derselben Middleware wie `Cache-Control`. **API-Antworten bleiben unverändert**, ebenso die Dateiantworten (`/api/v1/blobs/…`, `…/files/…`): Sie behalten ihre eigene, strengere CSP aus `download.ts`.
- **Der Vite-Dev-Server bleibt unberührt** (`pnpm dev`): Er braucht für Hot Reload Inline-Skripte; die CSP gilt nur für den gebauten Server, und genau gegen ihn läuft die E2E-Suite.
- **Weitere Header:** `X-Content-Type-Options: nosniff` (ein Skript-MIME-Typ wird nie erraten) und `Referrer-Policy: same-origin` (die Adresse von Projekt und Asset geht nie an Fremde, auch nicht über einen Link in Nutzer-Markdown). Ein `X-Frame-Options` ist neben `frame-ancestors 'none'` nicht nötig.
- **Die Policy** (`APP_SHELL_CSP`):

  ```
  default-src 'self'; script-src 'self'; style-src 'self'; style-src-elem 'self' 'unsafe-inline';
  img-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none';
  frame-ancestors 'none'; base-uri 'none'; form-action 'self'
  ```

  | Direktive | Wert | Grund |
  |---|---|---|
  | `default-src` | `'self'` | Rückfall für alles Nicht-Genannte (Schriften, Medien, Manifest): nur der eigene Server. Die Schrift kommt aus `/assets/`. |
  | `script-src` | `'self'` | Nur gebündelte Skripte vom eigenen Server: kein Inline-Skript, kein `eval`, kein `wasm-unsafe-eval` (Shiki läuft mit der JS-Engine). |
  | `style-src` | `'self'` | Stylesheets nur vom eigenen Server; `style="…"`-Attribute im HTML bleiben gesperrt (kein `style-src-attr`). |
  | `style-src-elem` | `'self' 'unsafe-inline'` | **Lockerung 1**, siehe unten. |
  | `img-src` | `'self' data: blob:` | Vorschau und Originale kommen vom eigenen Server. `data:` und `blob:` für Texturen, die der glTF-Loader in Browsern ohne ImageBitmap-Pfad (Safari vor 17, Firefox vor 98) als `<img>` lädt; Chromium geht über `connect-src`. Die E2E-Suite (nur Chromium) belegt das nicht; die Werte stammen aus der Ausgangsfassung. |
  | `connect-src` | `'self' data: blob:` | `fetch`/XHR nur zum eigenen Server (API, tus-Uploads). **Lockerung 2** um `data:` und `blob:`, siehe unten. |
  | `worker-src` | `'self' blob:` | Ausgangsfassung, heute nutzt die App keine Worker (Draco- und KTX2-Decoder, die welche anlegen, sind ausgeschlossen, siehe `load-model.ts`). Vorhalt, von der Suite nicht belegt. |
  | `object-src` | `'none'` | Keine Plugins (`<object>`, `<embed>`). |
  | `frame-ancestors` | `'none'` | Die App lässt sich nicht einbetten (Clickjacking). |
  | `base-uri` | `'none'` | Ein eingeschleustes `<base>` kann relative Adressen nicht umbiegen. |
  | `form-action` | `'self'` | Formulare gehen nur an den eigenen Server. |

- **Gelockert wurde nur, was die E2E-Suite nachweislich brauchte**; beide Stellen sind in `web.test.ts` festgeschrieben, damit nicht unbemerkt mehr dazukommt:
  1. **`style-src-elem 'self' 'unsafe-inline'`.** Die modalen Dialoge (Radix `Dialog`/`AlertDialog`, über `react-remove-scroll-bar` und `react-style-singleton`) hängen beim Öffnen ein `<style>` an `<head>`, das den Seiten-Scroll sperrt. Der Inhalt enthält die gemessene Breite der Scrollbar (`margin-right: 15px !important` o. ä.) und wechselt damit je Gerät; ein Hash der Policy ist nicht möglich. Ein Nonce müsste der Server in jede Antwort einsetzen (`index.html` pro Anfrage umschreiben) und die Bibliothek über `setNonce` aus `get-nonce` bekommen. Ohne diese Lockerung schlugen elf der 47 Specs fehl, alle, in denen ein Dialog aufgeht (Ablehnen mit Grund, Asset verschieben, Übernehmen im Kontaktabzug, Tastenkürzel-Hilfe, Abmelden mit laufendem Upload). Die Lockerung gilt nur für `<style>`-Elemente, nicht für `style="…"`-Attribute und nicht für Skripte; `img-src`, `font-src` (über `default-src`) und `connect-src` bleiben eigene Quellen, so dass eingeschleustes CSS nichts nach außen schicken kann.
  2. **`connect-src 'self' data: blob:`.** `GLTFLoader` liest einen `data:`-Buffer eines eingebetteten `.gltf` (so schreibt Blender „glTF Embedded“) und Texturen aus Buffer-Views (der Loader erzeugt daraus eine `blob:`-Adresse und holt sie mit `fetch`) über `fetch`. Ohne die Lockerung zeigt der Viewer solche Modelle nicht, mit „Refused to connect to `data:…`“ beziehungsweise `blob:…`. Der Viewer erlaubt beides ausdrücklich (`allowedUrl` in `model-source.ts`); beide Schemata tragen nur Daten, die schon im Modell stehen, und keinen Zugriff auf Fremdes. Bisher fehlte der Test dafür: Der neue E2E-Spec lädt ein `.gltf` mit eingebettetem Buffer und eingebetteter Textur (`embeddedBoxGltf` in `e2e/data.ts`).
- **E2E-Wache:** Die Fixture `test` (`e2e/fixtures.ts`) hat eine Auto-Fixture, die in jedem Test auf jeder Seite des Kontexts `securitypolicyviolation` sammelt (ein Init-Skript meldet sie sofort an den Test, damit eine Navigation oder ein geschlossener Tab sie nicht verschluckt) und Konsolenfehler mit „Content Security Policy“ mitliest, auch aus Workern. Eine einzige Verletzung lässt den Test fehlschlagen, ohne dass die Specs davon wissen. Geprüft: Ein absichtlich in `index.html` eingefügtes Inline-Skript wird blockiert (`script-src-elem blocked inline`) und lässt den Test fehlschlagen.

## Begründung

- **Eine Quelle, ein Ort:** Die Header stehen als Konstante neben der Middleware, die schon `Cache-Control` für die Shell setzt; Tests und E2E prüfen dieselbe Zeichenkette gegen einen echten Browser.
- **Lockerungen so eng wie möglich:** `style-src-elem` statt `style-src` hält `style="…"` gesperrt; `data:`/`blob:` stehen nur in `connect-src` und `img-src`, nicht in `default-src` oder `script-src`. `unsafe-inline` kommt nirgends bei Skripten vor.
- **Die E2E-Wache statt Einzelprüfungen:** Eine CSP bricht still, nur in der Browser-Konsole. Weil jede Spec sie nebenbei prüft, fällt jede künftige Abhängigkeit oder jedes neue Feature auf, das etwas Fremdes oder Inline-Skript braucht, in dem Test, der es einführt.

## Verworfen

- **Nonce für `style-src`:** Ein Nonce je Antwort heißt `index.html` bei jeder Anfrage umschreiben (statt es über `serveStatic` auszuliefern) und `get-nonce` als eigene Abhängigkeit führen, nur um ein einzelnes `<style>` der Dialogbibliothek zu erlauben. Das Risiko von `unsafe-inline` ist hier gering, weil CSS ohne Zugriff auf fremde Hosts nichts abfließen lassen kann und Skript gesperrt bleibt.
- **Hash des `<style>` der Dialoge:** Der Inhalt hängt von der gemessenen Scrollbar-Breite ab und wechselt je Gerät.
- **Dialoge ohne Scroll-Sperre (`modal={false}`)** oder eigene Dialoge: Das ändert Verhalten und Barrierefreiheit (Fokusfalle, `inert`) der gesamten Oberfläche für eine Zeile in der Policy.
- **`connect-src` ohne `data:`/`blob:` und eingebettete glTF verbieten:** Blender exportiert „glTF Embedded“ als übliche Variante; der Viewer soll sie zeigen (F-31).
- **CSP im `<meta>`-Tag von `index.html`:** Es gäbe weder `frame-ancestors` noch Header für `/assets/`, und der Dev-Server bekäme die Policy mit.
- **Report-Only-Phase und Berichtsendpunkt** (`report-to`): Die E2E-Suite fängt Verletzungen vor dem Release ab; ein Endpunkt, der Berichte sammelt, ist nicht Teil dieses Issues.

## Konsequenzen

- **Neue Abhängigkeit oder Funktion mit Inline-Skript, `eval`, WebAssembly, Fremd-Host oder `style="…"`-Attribut im HTML bricht den E2E-Test, der sie zuerst zeigt.** Dann entscheidet ein ADR-Nachtrag, ob die Policy gelockert wird oder die Funktion anders gebaut wird; ein stilles `unsafe-*` ist nicht vorgesehen.
- **`style-src-elem 'unsafe-inline'` bleibt eine Schwäche:** Eingeschleustes HTML könnte die Oberfläche umgestalten (UI-Täuschung), aber weder Skript ausführen noch Daten an Fremde schicken. Entfällt, sobald die Dialoge einen Nonce bekommen oder die Bibliothek ihn nicht mehr braucht.
- **`img-src blob:`, `img-src data:` und `worker-src blob:` sind nicht durch die Suite belegt** (Chromium geht über `connect-src`, die App legt keine Worker an); sie stammen aus der Ausgangsfassung. Wer sie entfernen will, prüft Safari und Firefox mit einem texturierten Modell.
- **Der Dev-Server (`pnpm dev`) prüft die CSP nicht:** Verletzungen zeigt erst `pnpm e2e` gegen den gebauten Server, in CI und lokal.
- Läuft die App hinter einem Reverse-Proxy, darf er die Header nicht überschreiben; setzt er eigene (z. B. HSTS), ergänzt er sie nur.
- Die Dateiantworten behalten `sandbox; default-src 'none'`; die Shell-CSP gilt nicht für sie und umgekehrt.
- ADR 0005 nannte die fehlende CSP der App-Shell als bekannte Lücke; sie ist damit geschlossen.
