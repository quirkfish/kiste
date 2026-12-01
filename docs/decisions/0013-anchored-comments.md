# ADR 0013: Verortete Kommentare

- Status: angenommen (Entscheidung Rainer, 20.10.2026)
- Datum: 20.10.2026

## Kontext

Ein Kommentar hängt heute an einer Version (`comments.version_id`; Kandidaten sind Versionen, ADR 0006) und ist reiner Text. Wer auf eine Stelle zeigen will („Rost am Schaft“, „Heck zu schmal“, „0:42 Übergang zu hart“), muss sie beschreiben. Das kostet Menschen Zeit, und Agenten können „unten rechts“ nicht sicher auf eine Bildkoordinate oder ein Mesh abbilden. F-53 (P2) und F-55 (Später) sehen verortete Kommentare vor. Mit dem Entwurf aus ADR 0012 rücken sie nach vorn: Im Finale setzt man Punkte am Modell, die als Feedback an den Agenten gehen.

Versionen sind unveränderlich (F-10): Eine Stelle in der Hauptdatei einer Version bleibt für immer gültig.

## Entscheidung

- **Neue Spalte `comments.anchor`** (JSON, nullable, Migration 0019). `NULL` heißt „ohne Ort“, so sind alle bisherigen Kommentare gültig. Nur **Wurzelkommentare** tragen einen Anker, Antworten gehören zum Thread (wie `state`).
- **Form** (Zod-Union nach `kind`, in `packages/core`; OpenAPI und Client entstehen daraus):

  | kind | Felder | Gilt für |
  |---|---|---|
  | `point` | `x`, `y` (0–1, Ursprung links oben); bei Video zusätzlich `t` (Sekunden) | Bild, Video |
  | `rect` | `x`, `y`, `w`, `h` (0–1) | Bild |
  | `time` | `from`, `to?` (Sekunden) | Audio, Video |
  | `lines` | `from`, `to?` (1-basiert), `quote?` (der markierte Text) | Text, Markdown, JSON |
  | `surface` | `position` [x, y, z] in Metern, `normal?`, `node?` (glTF-Knotenname), `camera` {`position`, `target`, `fov`} | 3D |

  Gemeinsam: `on?` nennt die Datei, auf die sich der Anker bezieht (Standard: die Hauptdatei; bei `.blend` die Rendition `preview-glb`). Bildkoordinaten sind normiert und damit unabhängig von Zoom und Vorschaugröße; der Server liefert zusätzlich `anchorPx` (aus `metadata.width`/`height`), damit ein Agent Pixel bekommt.
- **Prüfung** beim Anlegen: die Art des Ankers muss zum Dateityp passen (`point`/`rect` nur Bild, `time` nur Audio/Video, `lines` nur Text, `surface` nur 3D), Werte im Bereich, JSON höchstens 2 KiB. Sonst 422 `anchor_invalid`.
- **API:** `POST /assets/{id}/comments` nimmt `anchor` an, `Comment` liefert `anchor` und `anchorPx`. `kiste feedback` und `list_open_feedback` geben den Ort aus, etwa `x 0,61 · y 0,56 (px 624/573)`, `0:42–0:48`, `Zeilen 12–14`, `Knoten Hull_Aft · x 1,24 y 0,31 z −0,40 m`. `kiste comment --at x,y | --at-time von-bis | --at-line von-bis` und MCP `add_comment.anchor`: Agenten dürfen ebenfalls verorten, etwa ein prüfender Agent.
- **Folgeversionen:** Der Anker gehört zur kommentierten Version. Die Oberfläche zeigt offene und gerade erledigte Punkte früherer Versionen auf der neuen als gestrichelte Geisterpunkte (nur lesbar), bis der Thread bestätigt ist. Ob die Stelle noch dieselbe ist, entscheidet der Mensch.
- **Snapshot für Agenten (zweite Stufe, später):** Der Browser rendert beim Setzen einen Ausschnitt (Bild) bzw. ein Bild der Kamera mit Markierung (3D) und lädt ihn als PNG über eine vorsignierte URL hoch (`comments.snapshot_sha256`, nullable, Verweis auf `blobs`). Der Server kann kein 3D rendern (Blender-Worker erst P2, F-84). Ohne Snapshot bleibt der Kommentar gültig; der Agent hat die Koordinaten. Entscheidung Rainer (20.10.2026): Der Snapshot ist nicht Teil von M4.5.

## Begründung

- Eine nullable Spalte ist die kleinste Änderung: keine neue Tabelle, kein Backfill, alte Clients bleiben gültig, der Anker reist mit dem Kommentar durch API, Feedback und MCP.
- Normierte Koordinaten und Knotennamen sind für Agenten eindeutig und für Menschen unsichtbar; niemand muss eine Position beschreiben.

## Verworfen

- **Eigene Tabelle `comment_anchors`**: Der Anker gehört 1:1 zum Wurzelkommentar und wird nie einzeln gelesen; ein Join ohne Gewinn.
- **Koordinaten im Kommentartext** (`@x0.61,y0.56`): nicht prüfbar, nicht typisiert, jeder Agent müsste parsen.
- **Anker am Asset statt an der Version:** wäre nach der nächsten Version falsch.
- **Pixelkoordinaten statt normiert:** brechen bei Renditions anderer Größe.
- **Snapshot auf dem Server:** kein Renderer vorhanden.

## Konsequenzen

- Migration 0019 ist additiv. `FeedbackThread` und die MCP-Ausgabe bekommen `anchor` und `anchorPx` (kompakt, ohne Rohdaten).
- Je Dateityp braucht es einen Viewer, der „Punkt setzen“ kann. Bild, 3D und Text gibt es; Audio und Video kommen mit M6.
- Für 3D gilt als Konvention: Die Vorschau (`preview-glb`) behält die Objektnamen aus Blender, damit `node` für den Agenten ein Objekt benennt. `docs/agents.md` bekommt einen Abschnitt „Verortete Kommentare“ (Koordinatensystem, Beispiele).
- Snapshot-Blobs sind normale Blobs (SHA-256, dedupliziert; Aufräumen mit F-94). Nach N-4 prüft der Server den Typ am Inhalt (nur PNG) und liefert nie HTML aus.
- Der erste Schnitt umfasst `point`, `lines` und `surface`. `rect` und `time` stehen im Schema; ihre Bedienung kommt mit Audio und Video (M6).
