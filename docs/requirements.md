# Kiste – Anforderungen

Stand: 30.11.2026 · v0.8 (nach M5.6 „Oberfläche Kasten“, ADR 0029)

Kiste ist ein web-basiertes Asset-Management für Spieleentwicklung und kreative Projekte. Es ist darauf ausgelegt, dass **KI-Agenten Assets erzeugen und ablegen** und **Menschen sie finden, ansehen, vergleichen, kommentieren und freigeben**. Später ggf. Open Source.

## 1. Leitidee

Der Kern ist ein Kreislauf:

1. Ein Agent (oder Mensch) erzeugt Dateien und lädt sie hoch – mit Herkunft (Prompt, Seed, Werkzeug, Quell-Assets).
2. Menschen sehen die Ergebnisse, vergleichen Kandidaten und Versionen, kommentieren und geben frei oder verwerfen.
3. Der Agent liest das offene Feedback und liefert die nächste Version.

Alles andere ordnet sich diesem Kreislauf unter. Kiste soll **einfach** bleiben: ein Container, wenig Konfiguration, kein Pipeline-Monster.

## 2. Getroffene Entscheidungen

| Thema | Entscheidung |
|---|---|
| Nutzerkreis | Mehrere Personen (kleines Team, Tester) plus Agenten |
| Viele Kandidaten aus einem Lauf | Eigenes Konzept **Kandidaten-Set** |
| Blender-Vorschau | Hybrid: mitgelieferte Vorschau hat Vorrang, optionaler Blender-Worker füllt Lücken (Phase 2) |
| Sprache | Durchgehend **TypeScript** (Server, Web, CLI, MCP) |
| Web-Framework | **React** (Vite-SPA), siehe ADR 0001 |
| Repository | GitHub, zunächst privat |
| Name | **Kiste** (npm-Name `kiste` ist belegt → Pakete unter einem Scope, z. B. `@kiste/cli`) |
| Login | Lokale Konten mit Login seit M2 (Web-UI, Kommentar-Autoren und Tokens brauchen Identitäten); Einladungen, Passwort-Reset per Link und Projektrollen sind mit M5 umgesetzt (ADR 0016, 0017) |
| Feedback für Agenten | Ein Agent sieht offenes Feedback zu dem, was er hochgeladen hat, und Kommentare, in denen er @erwähnt wird – kein eigenes Zuweisungs-Konzept |
| CLI-Verteilung | Eine gebündelte Datei, die der Kiste-Server zum Download anbietet (ADR 0010) |
| Web-UI | **Start** (Projektwand, „Fragen an dich“, „Bei Claude“), **Bibliothek** (Suche nach Bedarf, Vorschau, Auswahl) und die **Projekte** mit eigener Farbe: je Projekt die **Besetzung**, jedes Asset einmal, und der **Durchgang** zum Beurteilen; beurteilt wird auf der **Bühne**, einer dunklen, neutralen Fläche. Bibliothek aus Konzept „Leitstand“ (ADR 0012), Besetzung und Durchgang (ADR 0025, umgesetzt als M5.5), Start, Projektfarben, Bühne und eigener Stil „Kasten“ (ADR 0029, umgesetzt als M5.6) |
| Verortete Kommentare | Ein Kommentar kann an einer Stelle hängen (Punkt, Fläche am 3D-Modell, Zeilen, Zeit); der Anker gehört zur Version (ADR 0013) |
| Auswahl aus einem Lauf | Der Agent markiert seinen Favoriten; der wird sofort Entwurf im Ziel-Asset, und der Agent arbeitet damit weiter. Ein Mensch entscheidet später: „Passt“, „Nehmen“ (ein anderer wird die Wahl), „+ Behalten“ (weiteres eigenes Asset) oder „Keiner passt“; Läufe verweisen auf ihren Ursprung (ADR 0020, ersetzt ADR 0014) |
| Projektrollen | Vier Rollen pro Projekt plus globaler Admin; die Rollenleiter ist die Scope-Leiter (Betrachter lesen, Kommentatoren kommentieren, Bearbeiter schreiben, Projekt-Admins verwalten das Projekt). **Bearbeiter und höher geben frei und verwerfen**, Kommentatoren nur kommentieren; Projekte legen globale Admins und Agenten-Tokens ohne Projektbeschränkung an (ADR 0016, 0020) |
| Einladung und Reset | Weitere Konten nur über einen einmaligen Einladungslink eines globalen Admins; das Zurücksetzen eines Passworts ebenfalls über einen einmaligen Link statt per E-Mail (ADR 0017) |
| Audit-Log | Nur anhängende Tabelle in der Datenbank, geschrieben in der Transaktion der Änderung; Zugriffe verdichtet und standardmäßig 90 Tage aufbewahrt; lesen darf in M5 nur der globale Admin (ADR 0018) |
| Gast-Link | Ein öffentlicher, ablaufender Link auf **ein** Asset in einer eingefrorenen Version, nur Ansicht, ohne Kommentare; Name „Gast-Link“, weil „freigegeben“ ein Status ist (F-52); Sammlungen erst mit Boards (ADR 0019) |

## 3. Begriffe und Datenmodell

- **Projekt**: oberste Klammer (z. B. „Space Boys“). Rechte werden pro Projekt vergeben.
- **Mitgliedschaft / Rolle**: Zuordnung eines Menschen zu einem Projekt mit einer Rolle (Betrachter, Kommentator, Bearbeiter, Projekt-Admin; F-72). Wer in einem Projekt keine Mitgliedschaft hat, sieht es nicht; globale Admins sehen alles. Agenten haben keine Mitgliedschaft, ihr Zugriff hängt am Token (ADR 0008, 0016).
- **Asset**: ein logisches Ding (z. B. „Bergeschlepper Rumpf“). Hat Name, Beschreibung, Typ, Tags, Status, Metadaten.
- **Version**: unveränderlicher Stand eines Assets. Besteht aus einer **Hauptdatei** und optional weiteren Dateien (z. B. `.blend` + Texturen). Ein Asset hat eine „aktuelle Version“.
- **Datei (Blob)**: per SHA-256 adressiert; gleicher Inhalt wird nur einmal gespeichert.
- **Abgeleitete Datei (Rendition)**: automatisch oder vom Uploader erzeugt – Thumbnail, Vorschau (`.glb` aus `.blend`), Waveform, Video-Poster. Gehört zu einer Version.
- **Kandidaten-Set**: eine Gruppe von Varianten, die im selben Lauf entstanden sind (z. B. 41 ComfyUI-Bilder mit verschiedenen Seeds). Der Agent markiert höchstens einen **Favoriten**; der wird sofort die aktuelle Version (Entwurf) des **Ziels**, eines normalen Assets, das der Agent nennt oder das dabei entsteht, und der Agent arbeitet damit weiter; ein Set mit Favorit wartet nicht auf einen Menschen. In einem **Rohmaterial-Set** baut der Agent das Asset selbst aus einem Kandidaten und meldet die gebaute Version; Kiste kopiert dort keinen Kandidaten ins Ziel. Die **Wahl** ist erst der Favorit, dann der Kandidat, den ein Mensch nimmt. Ein Mensch **entscheidet** das Set mit „Passt“, „Nehmen“ (ein anderer Kandidat wird neue Version des Ziels) oder „Keiner passt“ (mit Gründen); weitere Kandidaten **behält** er als eigene Assets. Nicht gewählte Kandidaten bleiben archiviert und durchsuchbar. Läufe verweisen auf ihren Ursprung; ein neueres Set mit demselben Ziel, das entschieden ist oder aktiv mit Kandidaten, **überholt** ein älteres (ADR 0020, 0021).
- **Sammlung (Board)**: frei zusammengestellte Liste von Assets oder Versionen (z. B. „Anker v5“), auch projektübergreifend lesbar. **Noch nicht umgesetzt** (kein Datenmodell, keine Oberfläche); offen ist auch, wie „projektübergreifend lesbar“ zu den Projektrollen passt.
- **Gast-Link**: öffentlicher, ablaufender Link ohne Konto auf ein Asset in einer eingefrorenen Version, nur Ansicht (F-76, ADR 0019).
- **Herkunft (Provenance)**: Ersteller (Person oder Agent), Werkzeug, Prompt, Seed, Workflow, Quell-Assets/-Versionen (Lineage).
- **Status**: Entwurf → im Review → freigegeben / verworfen. Gilt pro Version; der Status des Assets ergibt sich aus der aktuellen Version.
- **Kommentar**: gehört zu einer Version (oder einem Kandidaten), kann an einer Stelle hängen (Anker: Punkt, Fläche am 3D-Modell, Zeilen, Zeit; ADR 0013) und hat den Zustand offen/erledigt.

## 4. Funktionale Anforderungen

Priorität: **MVP** = erste nutzbare Version · **P2** = Phase 2 · **Später** = Ideen.

### 4.1 Assets und Upload
- F-1 (MVP) Assets anlegen, umbenennen, beschreiben, verschieben (zwischen Projekten), archivieren.
- F-2 (MVP) Upload per Web (Drag & Drop, mehrere Dateien), API und CLI.
- F-3 (MVP) Große Dateien (mehrere GB) mit fortsetzbarem Upload.
- F-4 (MVP) Deduplizierung über SHA-256.
- F-5 (MVP) Metadaten automatisch auslesen: Bildgröße, Format, Dauer; ComfyUI-/A1111-Prompts aus PNG-Metadaten; Polycount und Bounding Box bei glTF.
- F-6 (MVP) Freie Metadaten als JSON pro Version.
- F-7 (P2) Mehrere Dateien pro Version mit relativen Pfaden (z. B. Modell + Texturen).
- F-8 (Später) Ordner-Import (z. B. bestehender ComfyUI-Ausgabeordner).

### 4.2 Versionierung
- F-10 (MVP) Jeder Upload zu einem bestehenden Asset erzeugt eine neue, unveränderliche Version.
- F-11 (MVP) Versionsliste mit Ersteller, Datum, Änderungsnotiz, Status.
- F-12 (MVP) Ältere Version als aktuelle markieren (ohne Löschen).
- F-13 (MVP) Vergleich zweier Versionen nebeneinander; bei Bildern zusätzlich Schieberegler-Überblendung.
- F-14 (P2) Vergleich auch bei 3D (zwei Viewer, gekoppelte Kamera).
- F-15 (MVP) „Im Spiel“: welche Version ein Verbraucher (z. B. das Spiel) benutzt, aus `kiste.json` im Repo des Verbrauchers, gepflegt von `kiste pull`, gemeldet von `kiste sync`; Filter „im Spiel“, „nicht mehr im Spiel“, „nie im Spiel“ (ADR 0023). Jedes Repo, das Assets aus Kiste benutzt, meldet unter seinem eigenen Namen (Verbraucher) für jedes Projekt, aus dem es Dateien hat; je Projekt und Verbraucher eine Liste, im Spiel ist ein Asset, solange irgendein Verbraucher es meldet. Die Web-UI zeigt den Verbraucher vor dem Pfad, die Einstellungen eines Projekts listen seine Verbraucher, ein Projekt-Admin meldet einen ab (ADR 0026). Was nie im Spiel ist, aber gebraucht wird (Website, Store-Seite, Social Media), trägt „Gebraucht für <Zweck>“, steht auf der Projektseite unter „Gebraucht“ und ist wie ein Asset im Spiel geschützt (ADR 0028).
- Nicht vorgesehen: Branching und Merging.

### 4.3 Kandidaten-Sets
- F-20 (MVP) Ein Agent legt ein Set an und lädt N Kandidaten mit je eigener Herkunft (Seed, Prompt) hoch.
- F-21 (MVP) Rasteransicht („Kontaktabzug“) mit großer Einzelansicht und Tastatursteuerung (vor/zurück, Nehmen, Behalten, Passt, Keiner passt); der Favorit des Agenten, die Wahl und behaltene Kandidaten sind gekennzeichnet (ADR 0020). Die Seite eines Sets bleibt, ist aber vom Asset aus verlinkt; einen Reiter „Kandidaten-Sets“ und eine Set-Liste je Projekt gibt es nicht mehr (ADR 0025).
- F-22 (MVP) Die Wahl wird neue, aktuelle Version des Ziels (in einem Rohmaterial-Set baut sie der Agent); weitere Kandidaten lassen sich als eigene neue Assets behalten. Herkunft bleibt erhalten. „Passt“ ändert die aktuelle Version nicht; „Nehmen“ macht die Version eines Kandidaten zur aktuellen. Jede Entscheidung `picked` eines Menschen gibt die Version der Wahl im Ziel frei (`approved`); in einem Rohmaterial-Set nur, wenn die Anfrage die angesehene Version nennt, sonst 409 `version_changed` (ADR 0025). Jede Entscheidung lässt sich 5 s lang spurlos zurücknehmen (ADR 0020, 0021).
- F-23 (MVP) Kommentare auch an Kandidaten.
- ~~F-24 (P2) Mehrere Personen bewerten unabhängig~~ – entfällt mit den Markierungen (ADR 0020).
- F-25 (MVP) Agenten-Favorit und Entscheidung: Der Agent markiert seinen Favoriten (nur mit Agenten-Token) und arbeitet ohne Warten mit dem Ziel weiter. Ein Mensch entscheidet mit „Passt“, „Nehmen“ oder „Keiner passt“ (Gründe und Notiz; die Wahl wird verworfen). Nimmt er einen anderen als den Favoriten, bekommt der Agent einen Thread „Gewählt: … statt …“; „Keiner passt“ bleibt für ihn offen bis zu einem Folge-Set. Ein Folge-Set erbt das Ziel seines Vorgängers (ADR 0020). Ein Set mit Favorit steht nicht in „Fragen an dich“ (F-115). In einem Rohmaterial-Set meldet der Agent gebaute Versionen (`set_built`); nimmt ein Mensch einen nicht gebauten Kandidaten, bekommt der Agent einen Thread „Gewählt: … Bau daraus eine neue Version.“ Der Thread „Gewählt …“ hängt immer am gewählten Kandidaten (ADR 0021). „Passt“ und „Nehmen“ geben die Version der Wahl frei (F-22, ADR 0025); dieselben vier Urteile (Passt, Nehmen, Keiner passt, Kommentieren) gibt es an der Zeile der Besetzung und im Durchgang (F-116, F-117).
- ~~F-26 (MVP) Finale~~ – entfällt; die Kandidaten liegen in einer Ansicht nebeneinander (ADR 0020).
- F-27 (MVP) Die Seite eines Assets zeigt seine Läufe (aktive Sets mit diesem Ziel) mit Link; der Lauf, aus dessen Wahl die aktuelle Version stammt, steht zuerst (ADR 0021). Kandidaten-Sets haben in der Besetzung (F-116) keine eigenen Zeilen, sie erscheinen als Läufe ihres Ziels; ein Set ohne Ziel hat eine Zeile nur, solange es auf einen Menschen wartet (ADR 0025).

### 4.4 Viewer
- F-30 (MVP) Bilder (PNG, JPG, WebP, GIF, SVG): Zoom, 1:1-Pixelansicht, Transparenz-Schachbrett, Metadaten-Panel.
- F-31 (MVP) 3D (`.glb`/`.gltf`): Orbit-Kamera, Licht-Presets, Wireframe, Polycount, Bounding Box in Metern, Turntable.
- F-32 (MVP) Text, Markdown, JSON, YAML, Godot-`.tscn`/`.tres` mit Syntax-Hervorhebung.
- F-33 (MVP) Fallback: Dateiinfo und Download.
- F-34 (P2) Video (MP4, WebM): Player, Einzelbild-Schritte, Poster-Frame.
- F-35 (P2) Audio (WAV, OGG, MP3, FLAC): Waveform, Schleife, Lautstärke.
- F-36 (P2) `.blend` über Vorschau (siehe 4.9); weitere 3D-Formate (`.obj`, `.fbx`, `.stl`) per Konvertierung oder direkt im Viewer.
- F-37 (P2) PDF.
- F-38 (Später) Spritesheets/Animationen als Abspielvorschau; Texturen auf Testkugel.

### 4.5 Suchen und Finden
- F-40 (MVP) Tags (auch hierarchisch, z. B. `stil/lowpoly`), Vorschläge beim Tippen.
- F-41 (MVP) Filter: Projekt, Typ, Status, Tag, Ersteller (Person/Agent), Zeitraum, „hat offene Kommentare“.
- F-42 (MVP) Volltextsuche über Name, Beschreibung, Metadaten (inkl. Prompts) und Kommentare.
- F-43 (MVP) Sortierung nach Datum, Name, Aktivität.
- F-44 (P2) Gespeicherte Suchen.
- F-45 (Später) Ähnlichkeitssuche per Bild-Embeddings („ähnliche Assets“), auch für Agenten.
- F-46 (MVP) Suche nach Bedarf: Wörter dürfen teilweise treffen (ODER) mit Rangfolge und der Sortierung „Freigegebene zuerst“; das Standardverhalten der API bleibt UND. Dasselbe in CLI und MCP, dazu Tags und Beschreibung beim Anlegen durch Agenten (ADR 0012).
- F-47 (MVP) Auswahl in der Bibliothek: Vorschau (Quick Look), Referenz `projekt/asset` kopieren, Agent-Sicht (der gleichwertige `kiste search`-Befehl). „Nichts Passendes dabei?“ erzeugt einen kopierbaren Brief für den Agenten; Kiste startet nichts und weist nichts zu (ADR 0012).

### 4.6 Feedback und Review
- F-50 (MVP) Kommentare pro Version als Threads, Markdown, @Erwähnungen.
- F-51 (MVP) Kommentar-Zustand offen/erledigt; erledigt durch Person oder Agent (mit Verweis auf die Version, die es behebt).
- F-52 (MVP) Freigeben/Verwerfen als eigene Aktion mit optionaler Begründung. Beides tun nur Menschen; den Status einer freigegebenen oder verworfenen Version ändert ein Agent nicht (403 `agent_status_forbidden`, ADR 0008, ADR 0025 Nachtrag).
- F-53 (MVP) Verortete Kommentare (ADR 0013): Punkt auf Bildern, Fläche auf 3D-Modellen (Position, Knoten, Kamera), Zeilen in Text, Zeit bei Audio und Video (mit F-34/F-35). Der Anker gehört zur Version; Agenten lesen ihn mit Pixeln, Zeiten, Zeilen und Knotennamen.
- F-54 (P2) Benachrichtigungen in der Web-UI (Erwähnung, neues Feedback, neue Version).
- F-55 (Später) E-Mail-/Webhook-Benachrichtigungen. (Pins auf 3D-Oberflächen sind in F-53 aufgegangen.)

### 4.7 Agenten-Zugang (API, CLI, MCP)
- F-60 (MVP) REST-API mit OpenAPI-Spezifikation als einzige Schnittstelle; Web-UI, CLI und MCP nutzen sie ebenfalls.
- F-61 (MVP) Upload/Download großer Dateien über vorsignierte URLs bzw. Streaming, nicht über JSON/Base64.
- F-62 (MVP) CLI `kiste`: `login`, `whoami`, `push`, `pull`, `search`, `show`, `update`, `comment`, `feedback`, `status`, `set create|add|built|favorite|promote`, `project create`; `set create --target`, `set promote` nur noch als neues Asset (ADR 0020); `set create --raw` und `set built` für Rohmaterial-Sets (ADR 0021). Ausgabe wahlweise menschenlesbar oder `--json`.
- F-63 (MVP) MCP-Server (Streamable HTTP, Token-Auth) mit Werkzeugen: `search_assets`, `get_asset`, `list_versions`, `create_asset`, `update_asset`, `upload_version` (liefert Upload-URL, nimmt `renditions`), `get_download_url`, `create_candidate_set` (mit `target` und `raw`), `set_favorite`, `set_built` (Rohmaterial-Sets, ADR 0021), `create_project`, `upload_rendition` (Upload-URLs für Renditions), `add_candidates`, `list_open_feedback`, `list_comments`, `add_comment`, `resolve_comment`, `set_status`. Jede Werkzeugbeschreibung nennt die nötigen Scopes und die Mindestrolle.
- F-64 (MVP) `list_open_feedback` ist der zentrale Einstieg für Agenten: alle offenen Kommentare und Verwerfungen zu Versionen und Kandidaten, die der Agent hochgeladen hat, sowie offene Kommentare, in denen er @erwähnt wird, und die Entscheidung über seine Sets (`decision`, ADR 0020). Eine Verwerfung ist offen, bis das Asset eine neuere Version hat.
- F-65 (P2) Webhooks (z. B. „Kommentar erstellt“), damit Agenten-Läufe angestoßen werden können.
- F-66 (P2) CLI-Option `push --render` erzeugt Blender-Vorschauen lokal.

### 4.8 Benutzer und Rechte (IAM)
- F-70 (MVP) Lokale Benutzerkonten mit Passwort; der erste Benutzer wird Admin.
- F-71 (MVP) Weitere Konten nur über Einladung durch globale Admins: ein einmaliger Link (256 Bit, nur der Hash gespeichert, Ablauf Standard 7 Tage), nie mit Admin-Recht, auf Wunsch gleich mit Mitgliedschaften in Projekten; der Eingeladene wählt bei der Annahme seinen Handle (reservierte wie `admin` oder `all` sind gesperrt; eine Kollision verbrennt den Link nicht), der Handle bleibt danach unveränderlich. Passwort-Reset durch Admin ebenfalls als einmaliger Reset-Link statt E-Mail (E-Mail-Versand bleibt P2), auf Wunsch mit Widerruf der Tokens des Kontos. Das Token des Links steht im URL-Fragment und geht nur im Body eines POST an den Server; unbekannte, benutzte, abgelaufene und widerrufene Links antworten gleich. Neue Passwörter haben 12 bis 1000 Zeichen (bestehende kürzere bleiben gültig). Einladungen gelten 1, 7 oder 30 Tage (Standard 7), Reset-Links 1 bis 168 Stunden (Standard 24); bis zum Einlösen gilt das alte Passwort, mit dem Einlösen enden alle Sitzungen des Kontos. Agenten werden nie eingeladen und haben keinen Reset-Link. Der letzte Admin lässt sich nicht deaktivieren oder herabstufen, und niemand deaktiviert oder stuft sich selbst herab; das Admin-Token bleibt der Rückfall (es stellt einen Reset-Link aus). Deaktivieren beendet die Sessions des Menschen und widerruft seine offenen Reset-Links (ADR 0017).
- F-72 (MVP) Rollen pro Projekt, jede schließt die darunter ein: Betrachter (sehen), Kommentator (kommentieren, Threads erledigen), Bearbeiter (hochladen, ändern, Sets entscheiden und Kandidaten behalten, **freigeben und verwerfen**, Gast-Links anlegen und die eigenen widerrufen, F-76), Projekt-Admin (Projekt ändern und archivieren, Mitglieder verwalten, fremde Kommentare moderieren, fremde Gast-Links widerrufen, ein Asset aus dem Projekt verschieben; im Zielprojekt genügt Bearbeiter; den Slug eines Projekts ändern nur globale Admins, eine Auslegung der Planung in ADR 0016; Projekt-Admins tragen nur Menschen aus ihren Projekten ein, denn nur die sehen sie; neue Mitglieder trägt ein globaler Admin ein, und einladen dürfen nur globale Admins); dazu globaler Admin (alles, dazu Projekte, Konten und Agenten anlegen; Projekte legen sonst nur Agenten-Tokens ohne Projektbeschränkung an, ADR 0020). Ein Mensch ohne Mitgliedschaft sieht nichts. Was jemand nicht sehen darf, antwortet wie Unbekanntes (404); sichtbar, aber mit zu kleiner Rolle: 403 `insufficient_role`. Rollenänderungen gelten sofort. Der letzte Projekt-Admin eines Projekts ist geschützt (409 `last_project_admin`). Agenten haben keine Mitgliedschaft; sie bleiben durch ihr Token begrenzt (Scopes, Projekte; leer = alle). Persönliche Tokens von Menschen wirken als Schnittmenge aus Token und Rolle, höchstens als Bearbeiter (Projektverwaltung, Mitglieder, Moderation und Gast-Links nur per Session). Menschen sehen andere Menschen nur aus gemeinsamen Projekten (und sich selbst), Agenten sind global sichtbar, wann ein Agent zuletzt aktiv war, sehen nur globale Admins. „Fragen an dich“ (F-115) zeigt Sets ohne Entscheidung und ohne Favorit nur aus Projekten, in denen man Bearbeiter ist; Erwähnungen und gemeldete Korrekturen kommen aus allen sichtbaren (ADR 0016, 0021).
- F-73 (MVP) Agenten als eigene Identitäten (Service-Accounts) mit API-Tokens: Scopes (lesen, schreiben, kommentieren), Projektbeschränkung, Ablaufdatum, widerrufbar, letzte Nutzung sichtbar.
- F-74 (MVP) Persönliche Tokens für Menschen (CLI).
- F-75 (MVP) Audit-Log (wer hat was hoch-/runtergeladen, freigegeben, gelöscht); aus P2 in M5 vorgezogen. Eine nur anhängende Tabelle mit dem Akteur (Handle, Token-Präfix und Ziel als Schnappschuss), der Aktion, dem Projekt und kleinen Angaben ohne Freitext; die Zeile entsteht in der Transaktion der Änderung, Wiederholungen mit `Idempotency-Key` zählen nicht doppelt. Löschen gibt es in M5 nur bei Kommentaren (ohne Text im Protokoll). Downloads von Dateien (`file.downloaded`) und das Ausstellen von Download-URLs (`download_url.issued`) sind erfasst, beide verdichtet je Akteur, Datei und 10 Minuten und fail-open (ein Fehler beim Schreiben bricht keinen Download ab); `GET /blobs/{sha256}` (Thumbnails, Renditions, 3D-Vorschau) ist es nicht: eine benannte Lücke. Keine IP, kein User-Agent; Fehlversuche (Login, 403, Signatur) nur im Log, in der Datenbank nur `login.locked` für bestehende Benutzer; es zählt zu den Zugriffen (verdichtet je Handle und Tag), ein Unangemeldeter erzeugt so höchstens eine verdichtete Zeile je bestehendem Handle und Tag. Aufbewahrung: Ereignisse unbegrenzt, Zugriffe (Downloads, Download-URLs und `login.locked`) 90 Tage, einstellbar mit `KISTE_AUDIT_RETENTION_DAYS` (0 = unbegrenzt) und `KISTE_AUDIT_ACCESS_RETENTION_DAYS` (Standard 90); kein Backfill. Wer übernommen, einen Kommentar bearbeitet oder wiedereröffnet hat, halten zusätzlich die Fachtabellen fest (`promoted_by`, `edited_by`, `reopened_by`). Lesen darf das Protokoll in M5 nur der globale Admin (und das Admin-Token), kein API-Token (ADR 0018).
- F-76 (MVP; umgesetzt in #212 bis #216) Gast-Link statt Freigabelink („freigegeben“ ist ein Status, F-52); aus P2 in M5 vorgezogen, als letzter Block abtrennbar. Ein öffentlicher Link ohne Konto auf **ein** Asset in **einer eingefrorenen Version** (nie „immer aktuell“), nur Ansicht (kein Kommentieren, keine Gast-Kommentare). Pflichtablauf (Standard 7, höchstens 90 Tage), sofort widerrufbar; gespeichert wird nur der Hash, der Link ist nur einmal sichtbar, unbekannt, abgelaufen und widerrufen antworten gleich. Das Token steht im Pfad (`/s/<token>`); das Request-Log schwärzt es, jeder Abruf prüft den Link neu, Suchmaschinen sollen nichts indexieren. Der Gast sieht Name, Typ, Versionsnummer, Hauptdatei und Renditions, dazu Bild- und Modellmaße, nie Prompts, Herkunft, Workflow, Benutzer, Projektname, Kommentare oder SHA-256; Dateien kommen über eigene Gast-Routen, nie über `/blobs/{sha256}`, und nur die Hauptdatei, die Renditions `thumb-1024` und `preview-glb` und bei einer `.gltf`-Hauptdatei ihre Extra-Dateien. Anlegen und Widerrufen: Session mit Rolle ab Bearbeiter, nie mit Token, auch nicht mit dem Admin-Token (es erreicht Gast-Links nur über das Deaktivieren des Erstellers); Projekt-Admins und globale Admins widerrufen auch fremde Links. Der Link ist an den aktiven Ersteller mit Rolle gebunden (Bearbeiter im jetzigen Projekt des Assets oder globaler Admin; fail closed): Archivieren von Asset oder Projekt und der Verlust der Rolle (auch durch Verschieben des Assets) lassen ihn ruhen (404; er lebt mit dem Dearchivieren oder der zurückgegebenen Rolle wieder auf, solange er nicht abgelaufen oder widerrufen ist); das Deaktivieren des Erstellers widerruft seine aktiven Gast-Links, und wer wieder aktiviert wird, stellt neu aus. Kein Verlängern (neu anlegen, den alten widerrufen) und keine Gesamtliste aller Links; Abrufe von Gästen stehen nicht im Audit-Log, die einzige Spur ist „zuletzt geöffnet“ am Link. Sammlungen als Ziel erst, wenn es Boards gibt (ADR 0019).
- F-77 (Später) OIDC-Login (Authentik, Keycloak, GitHub, Google).

### 4.9 Vorschau-Pipeline
- F-80 (MVP) Job-Queue im Server (in der Datenbank, ohne zusätzlichen Dienst) für abgeleitete Dateien.
- F-81 (MVP) Bild-Thumbnails in mehreren Größen.
- F-82 (MVP) Vom Uploader mitgelieferte Renditions (Thumbnail, `.glb`-Vorschau) werden übernommen und haben Vorrang.
- F-83 (P2) Video-Poster und Transkodierung (ffmpeg), Audio-Waveforms.
- F-84 (P2) Optionaler Blender-Worker (eigener Container, eigenes Compose-Profil): `.blend` → `.glb` + Thumbnail + Turntable; Autoexec aus, isoliert, Blender-Version konfigurierbar; meldet Versionskonflikte verständlich.
- F-85 (P2) Renditions lassen sich neu erzeugen (einzeln oder für alle Assets eines Typs).

### 4.10 Speicher
- F-90 (MVP) Speicher-Abstraktion mit Backend „lokales Dateisystem“.
- F-91 (P2) Backend „S3-kompatibel“ (MinIO, Garage, Cloudflare R2, Hetzner, AWS) inkl. vorsignierter Uploads/Downloads.
- F-92 (MVP) Dateien liegen nachvollziehbar abgelegt (`blobs/ab/cd/<sha256>`); Datenbank und Speicher zusammen ergeben ein vollständiges Backup.
- F-93 (P2) Export eines Projekts als Ordnerstruktur mit lesbaren Dateinamen plus Metadaten-JSON.
- F-94 (MVP) Papierkorb mit Frist (`KISTE_TRASH_DAYS`, Standard 30); endgültiges Löschen räumt nicht mehr referenzierte Blobs auf. In den Papierkorb legen nur Menschen ab Bearbeiter per Session, vorzeitig endgültig löschen Projekt-Admins; Agenten schlagen nur vor; Assets im Spiel und gebrauchte Assets (F-15) sind geschützt (ADR 0024, ADR 0028). Die Projektseite räumt „Nicht mehr im Spiel“ und „Nie im Spiel“ auf einmal auf; die Läufe eines Assets gehen mit in den Papierkorb und kommen mit zurück (ADR 0027).

### 4.11 Deployment und Betrieb
- F-100 (MVP) Ein Docker-Image; `docker-compose.yml` als Standard-Installation.
- F-101 (MVP) Standard: SQLite + lokales Dateisystem, keine weiteren Dienste nötig. Optional Postgres (P2).
- F-102 (MVP) Konfiguration über Umgebungsvariablen; sinnvolle Defaults.
- F-103 (MVP) Datenbank-Migrationen laufen beim Start automatisch.
- F-104 (MVP) Health-Endpoint, strukturierte Logs.
- F-105 (P2) Backup-Anleitung bzw. Befehl (`kiste backup`).
- F-106 (Später) Helm-Chart; Single-Binary ohne Docker.

### 4.12 Web-UI allgemein
- F-110 (MVP) Responsiv: Sichten, Kommentieren und Freigeben funktionieren auf dem Handy. Die Seiten aus M5 (Einladung und Reset-Link annehmen, Verwaltung mit Benutzern, Einladungen und Audit-Log, Projekteinstellungen mit Mitgliedern) haben ebenfalls die Handy-Fassung (ADR 0015).
- F-111 (MVP) Hell/Dunkel-Modus.
- F-112 (MVP) Oberfläche auf Deutsch und Englisch (i18n von Anfang an).
- F-113 (MVP) Tastaturkürzel für Review-Ansichten, darunter der Durchgang: Leertaste abspielen, `B` bisher, `1`–`9` Kandidat, `↵` Passt bzw. „#n nehmen“, `X` Keiner passt, `C` kommentieren, `←`/`→` blättern, `Esc` zurück (F-117, ADR 0025).
- F-114 (P2; zum Teil erfüllt durch F-116: „neu seit dem letzten Durchgang“) Aktivitäts-Feed pro Projekt („Was ist neu seit meinem letzten Besuch?“). Die Besetzung beantwortet das je Asset und Mensch mit dem Zeitstempel `project_seen`; ein Feed mit Ereignissen bleibt offen.
- F-115 (MVP; geändert mit M5.6, ADR 0029) Zwei Listen auf dem Start (F-118), abgeleitet aus Status, Entscheidungen an Sets, Threads und Erwähnungen; ohne Zuweisung und ohne Fälligkeit (ADR 0012). **„Fragen an dich“** (bis M5.5 der Eingang „Wartet auf dich“) zeigt nur Fragen: Sets ohne Entscheidung und ohne Favorit, die nicht überholt sind, Erwähnungen und gemeldete Korrekturen (ADR 0020, 0021), nach Projekt gruppiert; jeder Eintrag verlinkt auf die Seite des Assets oder Sets, wo wie bisher entschieden wird. Ihre Zahl steht in der Seitenleiste am Eintrag „Start“, solange sie über 0 liegt. **„Bei Claude“** (bis M5.5 „Wartet auf Agenten“) zeigt offene Threads, Verwerfungen und „Keiner passt“, ohne Zähler in der Seitenleiste. Ein Asset steht nie in beiden Listen; was Pflicht ist, zählt als Pflicht. Die frühere dritte Liste „Vorgelegt“ (ADR 0022) entfällt mit ADR 0025, ebenso die Gründe `set_open` und `review` und die Sicht `pile`; was ein Agent vorgelegt hat, steht in der Besetzung des Projekts (F-116). Die Abfragen heißen weiter `GET /inbox` und `GET /inbox/counts` (Sichten `me` und `agents`).
- F-116 (MVP; umgesetzt als M5.5 am 28.11.2026, ADR 0025) Besetzung: Die Projektseite `/p/<projekt>` zeigt jedes Asset des Projekts genau einmal in einem von fünf Zuständen (in dieser Rangfolge): **Wartet auf dich**, **Neu**, **Im Spiel**, **Nicht mehr im Spiel**, **Nie im Spiel** (Schalter mit Zahl, nur der erste hervorgehoben). Eine Zeile zeigt Vorschau, Name, Pfad im Spiel, einen Satz zum Stand und die Urteile; aufgeklappt Versionen, den Lauf der aktuellen Version mit seinen Kandidaten und die Notiz des Laufs. Gruppiert nach Ordner im Spiel bzw. Typ, jüngste Änderung zuerst. Ohne Abgleich (`kiste sync` nie gemeldet) gibt es statt der drei Spiel-Zustände „Bestand“ und einen Hinweis. „Entwurf“ und „In Prüfung“ zeigt die Besetzung nicht, wohl „bestätigt“ und „verworfen“. **Neu** heißt: nicht beurteilt und seit dem letzten Durchgang des Betrachters geändert (Tabelle `project_seen`, `PUT /projects/{project}/seen`); eine ungebaute Wahl eines Menschen zählt als Urteil, ein Asset ohne Version ist nie neu (ADR 0025, Nachtrag); „Alles gesehen“ setzt die Marke für das ganze Projekt. Seit M5.6 (ADR 0029) hat eine Zeile eine Handlung: In „Neu“ und bei gemeldeten Korrekturen erscheinen „Passt“ und „Keiner passt“ bei Zeiger oder Fokus (am Handy immer), in den übrigen Zuständen stehen die Urteile im Aufgeklappten; dazu ein Menü „…“ mit Kommentieren (nur in „Neu“ und bei gemeldeten Korrekturen), „Gebraucht für …“ und Verlauf (der Verlauf nur dort). Neben der Liste gibt es ein Raster, Standard für Bild, 3D und Video; die Wahl Liste oder Raster merkt sich der Browser je Typfilter. Im Zustand „Neu“ haftet „Durchgang starten · n“ am unteren Rand. Die Seitenleiste zeigt Start, Bibliothek und die aktiven Projekte mit Assets in ihrer Farbe, je Projekt ruhig „n neu“, dazu „n leere Projekte“ (ADR 0029). Die Bibliothek mit Projektfilter bleibt unter `/bibliothek?project=<projekt>`. Antwortzeit wie N-3.
- F-117 (MVP; umgesetzt als M5.5 am 28.11.2026, ADR 0025) Durchgang: `/p/<projekt>/durchgang` geht die Assets im Zustand „Neu“ nacheinander durch, mit der großen Ansicht des Typs (Ton spielt sofort), den Varianten („Bisher“, Kandidaten des Laufs der aktuellen Version), den Urteilen (F-25, Tasten in F-113) und am Ende einer Zusammenfassung mit „Rest als gesehen markieren“. Das Ende ist jederzeit erreichbar (`→` hinter dem letzten Asset, „Durchgang beenden“), auch mit unbeurteilten Assets (ADR 0025, Nachtrag). Mit Handy-Fassung (F-110, ADR 0015).
- F-118 (MVP; umgesetzt als M5.6 am 30.11.2026, ADR 0029) Start: Die Startseite `/` zeigt die Projektwand, je aktivem Projekt mit Assets eine Kachel in der Projektfarbe (Kiste, Name, Beschreibung, **Bestandsstreifen** mit einer Zelle je Asset in der Farbe seines Zustands, ab 400 Assets anteilig, Legende, „Durchgang starten · n“ bzw. „Öffnen“), sortiert nach der Zahl neuer Assets, dann nach Größe; Projekte ohne Assets stehen in einer Zeile „Leer“, dahinter „Neues Projekt“ (globale Admins). Daneben „Fragen an dich“ und „Bei Claude“ (F-115), unter der Wand zugeklappt „Archiviert (n)“ mit „Wiederherstellen“ für Projekt-Admins, im Kopf ein Suchfeld, das mit ↵ zur Bibliothek springt. Die **Projektfarbe** ist eine von zehn Farben einer festen Palette (Schrift darauf ≥ 4,5:1); ein neues Projekt bekommt die nächste freie, Projekt-Admins ändern sie in den Einstellungen des Projekts, wo auch Bearbeiten und Archivieren stehen. Der Start ersetzt den Eingang und `/projekte`; alte Adressen leiten weiter. Die Zahlen kommen aus einer Abfrage für alle Projekte (`GET /cast/counts`, Antwortzeit wie N-3). F-110 (Handy: eine Spalte) und F-111 gelten auch hier.

## 5. Nicht-funktionale Anforderungen

- N-1 Einfachheit: Installation in unter 5 Minuten mit `docker compose up`.
- N-2 Läuft auf einem Heim-NAS: Grundbetrieb mit 1 CPU-Kern und 512 MB RAM (ohne Blender-Worker).
- N-3 Antwortzeiten: Listen- und Suchseiten < 300 ms bei 100.000 Versionen.
- N-4 Sicherheit: Passwörter mit Argon2id; Tokens nur gehasht gespeichert (API-Tokens ebenso wie die Tokens von Einladungs-, Reset- und Gast-Links); CSRF-Schutz (Origin-Prüfung, auch auf öffentlichen `POST`-Routen wie dem Anmelden und dem Annehmen eines Einladungs- oder Reset-Links); Upload-Dateien werden nie serverseitig ausgeführt; Content-Security-Policy für Viewer (insbesondere SVG und HTML).
- N-5 Datenhoheit: keine Telemetrie; keine externen Dienste nötig. Die Web-UI lädt nichts von fremden Hosts; ihre Schriften sind selbst gehostet (Bricolage Grotesque, Hanken Grotesk, JetBrains Mono, alle OFL-1.1, ADR 0029).
- N-6 API-Stabilität: versionierte API (`/api/v1`); OpenAPI-Spezifikation ist die Quelle für den generierten Client.
- N-7 Testbarkeit: Unit- und Integrationstests; E2E-Tests für die wichtigsten Abläufe; CI auf jedem PR.
- N-8 KI-freundliche Entwicklung: klare Modulgrenzen, `CLAUDE.md` mit Regeln, Issues im festen Format.
- N-9 Lizenz-Hygiene: nur Abhängigkeiten mit OSI-Lizenz, die zur späteren Projektlizenz passen.

## 6. Architektur (Details in `docs/decisions/0001-tech-stack.md`)

- **Monorepo** mit pnpm-Workspaces:
  - `apps/server` – HTTP-API, Auth, Job-Queue, MCP-Endpunkt
  - `apps/web` – Web-UI
  - `packages/api` – OpenAPI-Spezifikation + generierter TypeScript-Client
  - `packages/cli` – CLI `kiste`
  - `packages/core` – Domänenlogik und Typen, die Server und Worker teilen
  - `workers/blender` – optionaler Blender-Worker (P2)
- **Server**: Node.js (LTS) mit Hono; Drizzle ORM (SQLite und Postgres); Zod für Validierung und OpenAPI-Erzeugung.
- **Web**: React + Vite, TanStack Router/Query, Tailwind + shadcn/ui; `react-three-fiber` für 3D, wavesurfer.js für Audio. Der Server liefert die gebaute App aus.
- **MCP**: offizielles TypeScript-SDK, Transport Streamable HTTP, im Server-Prozess.
- **Suche**: SQLite FTS5 bzw. Postgres-Volltext hinter einer gemeinsamen Schnittstelle.
- **Uploads**: tus-Protokoll oder S3-Multipart mit vorsignierten URLs.

## 7. Abgrenzung (nicht im Umfang)

- Kein Git-artiges Branching/Mergen von Assets.
- Keine Bearbeitung von Assets im Browser (kein Bild- oder 3D-Editor).
- Keine Echtzeit-Zusammenarbeit (Live-Cursor o. Ä.).
- Keine DCC-Plugins (Blender-Addon, Godot-Plugin) im MVP – Kandidaten für später.
- Keine Aufgabenverwaltung; dafür bleiben GitHub-Issues/Notion zuständig. „Fragen an dich“ und „Bei Claude“ auf dem Start (F-115) sind abgeleitete Sichten auf Status, Entscheidungen über Kandidaten-Sets und Kommentare: Sie weisen nichts zu und kennen keine Fälligkeit.

## 8. Vorschlag Meilensteine

| # | Name | Inhalt |
|---|---|---|
| M0 | Fundament | Monorepo, Lint/Format, CI, Docker-Image, Health-Endpoint, `CLAUDE.md`, ADR-Struktur |
| M1 | Kern | Datenmodell, Speicher (lokal), Upload/Download, Versionen, Metadaten-Extraktion, Thumbnails, OpenAPI |
| M2 | Sichten | Login mit lokalen Konten, Web-UI: Projekte, Asset-Liste, Asset-Detail, Upload, Bild-/3D-/Text-Viewer, Versionsvergleich, Tags, Suche |
| M3 | Review | Kommentare, Status, Freigabe, Kandidaten-Sets mit Kontaktabzug und Übernahme |
| M4 | Agenten | Service-Accounts und Tokens, vorsignierte URLs, CLI, MCP-Server, `list_open_feedback`; Praxistest mit ComfyUI- und Blender-Workflows |
| M4.5 | Web-UI neu | Werkstatt und Bibliothek (Eingang, Suche nach Bedarf), verortete Kommentare, Ausgang eines Laufs und Finale, neue Tokens und Schriften, Handy-Fassung (ADR 0012–0015) |
| M5 | Team (**umgesetzt**) | Konten und Einladung (Einladungs- und Reset-Links, Benutzerverwaltung), Projektrollen (Mitgliedschaften, Rollenprüfung für Sessions und Tokens), Audit-Log, Gast-Links (letzter, abtrennbarer Block); dazu die Nachbesserungen aus früheren Reviews (#78, #91 und #107, in kleinere Issues neu geschnitten, sowie #116) (ADR 0016–0019) |
| M5.5 | Besetzung und Durchgang (**umgesetzt** am 28.11.2026, #346 bis #354) | Besetzung je Projekt mit Zuständen und „neu seit dem letzten Durchgang“ (`project_seen`), Urteile an der Zeile, `picked` gibt frei, Durchgang (Ton, übrige Typen, Handy), Wegfall von „Vorgelegt“ und der Set-Liste, Anleitung der Agenten (ADR 0025) |
| M5.6 | Oberfläche Kasten (**umgesetzt** am 30.11.2026, #388 bis #403) | Start statt Eingang und `/projekte` (Projektwand mit Bestandsstreifen, „Fragen an dich“, „Bei Claude“), Projektfarben, Seitenleiste mit Projekten und Benutzermenü mit Verwaltung, neue Tokens, Schriften und Bausteine, Projektkopf mit Bestandsstreifen, Zeilen mit einer Handlung und Raster, Bühne für Durchgang, Viewer, Set-Seite (Kontaktabzug, Filmstreifen, „Bisher“) und Vorschau der Bibliothek, Fettstift-Zeichen und Fortschrittsstreifen, Asset-Seite mit Reitern, Bibliothek mit Suchfeld zuerst und Filter-Popover (ADR 0029) |
| M6 | Medien & Speicher | S3, Video/Audio (mit Zeitmarken in Kommentaren), Blender-Worker |
| M7 | Open Source | Lizenzwahl, Doku, Beispiel-Deployment, Demo-Daten, Sicherheitsreview |

## 9. Offene Fragen

1. ~~Web-Framework~~ → React (18.10.2026).
2. Lizenz für die Veröffentlichung: MIT/Apache-2.0 oder AGPL-3.0?
3. ~~Kommentare von Gästen (ohne Konto)~~ → nein in M5: Ein anonymer Text würde über `list_open_feedback` bei Agenten mit Schreibrechten landen (Prompt-Injection); „Externe kommentieren“ geht über Einladung und Rolle Kommentator. Nach der Auslieferung der Einladungen neu bewerten (20.10.2026, ADR 0019).
4. ~~Adressierung von Assets~~ → Slug pro Projekt zusätzlich zur ID, z. B. `space-boys/bergeschlepper-rumpf` (umgesetzt in #9, `GET /api/v1/assets/by-ref`).
5. ~~Endgültiges Löschen von Versionen~~ → in M5 nicht: Es gibt nur Archivieren (Kommentare bleiben löschbar); wer endgültig löschen darf, entscheidet F-94 (20.10.2026, ADR 0018, 0019).
6. Gast-Links (F-76, Go am 21.10.2026, umgesetzt in #212 bis #216): Offen sind die Neubewertung der Gast-Kommentare aus Frage 3 (die Einladungen sind seit M5 ausgeliefert), Sammlungen/Boards als Ziel eines Gast-Links (erst, wenn es Boards gibt) und ob das Admin-Token Gast-Links direkt widerrufen können soll (heute nur über das Deaktivieren des Erstellers, ADR 0019).
7. Das Admin-Token hat keine Sperre bei Fehlversuchen (ADR 0017); die README empfiehlt mindestens 32 zufällige Zeichen. Braucht es eine Sperre oder einen Wechsel des Tokens ohne Neustart?
