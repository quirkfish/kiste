# ADR 0013: Anchored comments

- Status: accepted
- Date: 2026-10-20

## Context

A comment belongs to a version (`comments.version_id`; candidates are versions, ADR 0006) and used to be plain text. To point at a spot ("rust on the shaft", "stern too narrow", "0:42 transition too hard"), one had to describe it. That costs humans time, and agents cannot reliably map "bottom right" to an image coordinate or a mesh. F-53 asks for anchored comments.

Versions are immutable (F-10): a spot in the main file of a version stays valid forever.

## Decision

- **New column `comments.anchor`** (JSON, nullable). `NULL` means "no spot", so all existing comments stay valid. Only **root comments** carry an anchor; replies belong to the thread (like `state`).
- **Shape** (a Zod union by `kind` in `packages/core/src/anchors.ts`; OpenAPI and client are generated from it):

  | kind | Fields | Applies to |
  |---|---|---|
  | `point` | `x`, `y` (0–1, origin top left); for video also `t` (seconds) | image, video |
  | `rect` | `x`, `y`, `w`, `h` (0–1) | image |
  | `time` | `from`, `to?` (seconds) | audio, video |
  | `lines` | `from`, `to?` (1-based), `quote?` (the selected text) | text, Markdown, JSON |
  | `surface` | `position` [x, y, z] in metres, `normal?`, `node?` (glTF node name), `camera` {`position`, `target`, `fov`} | 3D (glTF, OBJ, STL) |

  Common to all: `on?` names the file the anchor refers to (default: the main file; for a 3D asset without a glTF main file, such as `.blend`, the rendition `preview-glb`). Image coordinates are normalised and therefore independent of zoom and preview size; the server also returns `anchorPx` (from `metadata.width`/`height`) so an agent gets pixels.
- **Validation** on create: the anchor kind must fit the file type of the version (table above), values must be in range, and the JSON is at most 2 KiB. Otherwise 422 `anchor_invalid`.
- **API:** `POST /assets/{id}/comments` accepts `anchor`; `Comment` returns `anchor` and `anchorPx`. `kiste feedback` and `list_open_feedback` show the spot, for example `x 0.61 · y 0.56 (px 624/573)`. `kiste comment --at x,y | --at-time from-to | --at-line from-to` and the MCP tool `add_comment` (`anchor`) let agents anchor too, for example a reviewing agent. See `docs/agents.md`, section 10, for the coordinate systems and examples.
- **Later versions:** the anchor belongs to the commented version. The UI shows open and just-resolved points of earlier versions on the new one as dashed ghost points (read only) until the thread is settled. Whether the spot is still the same is for a human to decide.
- **Snapshot for agents (not implemented):** a possible second step is for the browser to render a crop (image) or a camera view with a marker (3D) when the point is set, and upload it as a PNG (a nullable `comments.snapshot_sha256` referencing `blobs`). The server cannot render 3D (the Blender worker is P2, F-84). Without a snapshot the comment is still complete; the agent has the coordinates.

### Reasons

- A nullable column is the smallest change: no new table, no backfill, old clients stay valid, and the anchor travels with the comment through the API, feedback and MCP.
- Normalised coordinates and node names are unambiguous for agents and invisible to humans; nobody has to describe a position.

## Rejected

- **Separate table `comment_anchors`**: the anchor belongs 1:1 to the root comment and is never read on its own; a join with no gain.
- **Coordinates in the comment text** (`@x0.61,y0.56`): not checkable, not typed, every agent would have to parse it.
- **Anchor on the asset instead of the version:** would be wrong after the next version.
- **Pixel coordinates instead of normalised ones:** break on renditions of a different size.
- **Snapshot on the server:** there is no renderer.

## Consequences

- The migration is additive. `FeedbackThread` and the MCP output carry `anchor` and `anchorPx` (compact, without raw data).
- Each file type needs a viewer that can place an anchor. The web UI places points on images, lines in text and surfaces on 3D models; `rect` and `time` are in the schema and can be set through the API, CLI and MCP.
- Convention for 3D: the preview (`preview-glb`) keeps the object names from Blender, so that `node` names an object for the agent.
- If snapshots come, snapshot blobs are normal blobs (SHA-256, deduplicated). Following N-4, the server would check the type by content (PNG only) and never serve HTML.
