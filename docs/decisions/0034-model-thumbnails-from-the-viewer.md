# ADR 0034: Model thumbnails from the 3D viewer

- Status: accepted
- Date: 2026-12-21
- Amends [ADR 0022](0022-review.md) (attaching a rendition later never replaces an existing kind) and [ADR 0019](0019-guest-links.md) (which renditions a guest link freezes)

## Context

Kiste generates thumbnails (`thumb-256`, `thumb-1024`) only from images. A 3D model without supplied thumbnails is a cube
icon in every list, although the 3D viewer of the detail page draws it well (#79). Agents forget the thumbnails often
(one project had six models with four versions each without any), and a human who drops a `.glb` into the web UI has no
way to make one at all.

Rendering on the server is out: the target is a NAS with 512 MB of RAM, without a GPU, and a headless renderer (Blender,
a browser) would be a large dependency for a thumbnail. The browser that shows the model already has the scene.

## Decision

### The viewer makes the missing thumbnail

- When the 3D viewer (detail page, set and pass views; not Quick Look, not guest links) has drawn a model version whose
  renditions lack `thumb-256`, and the signed-in person may write in the project (editor or above; never viewers,
  commenters or guests), it renders a still and attaches it as `thumb-1024` and `thumb-256` through the existing route
  `POST /assets/{id}/versions/{n}/renditions`, `thumb-256` last because it is what marks a version as having a
  thumbnail. Once per version and page load, silently; a failure only goes to the console.
- **The still:** the initial view of the viewer (three-quarter front from above, the whole model framed for a square),
  the current lighting preset, without the ground grid, on the dark slate `#26313c` of the cards (the dark theme's
  `--secondary`). The renderer draws it once at 1024 × 1024 into its own drawing buffer and copies it in the same task,
  so it does not depend on the size of the canvas on screen and the frame is never shown; 256 px is scaled from it.
  WebP where the browser can encode it, otherwise PNG.
- **Origin:** the rendition row's `source` gets a third value, `viewer`, next to `generated` and `uploaded` (the column
  is text without a check constraint, so no migration). The request says so with `origin: "viewer"`, allowed only for
  `thumb-256` and `thumb-1024` (422 otherwise). The API shows `source: "viewer"`.

### Who wins

- A **supplied** rendition (agent, CLI, MCP, REST; `origin` `uploaded`, the default) **replaces a viewer-made one** of
  the same kind: the route answers 201 instead of the 200 no-op. A viewer still is only a stand-in until someone
  delivers the real one. A supplied rendition still never replaces another supplied one, and nothing replaces a
  generated thumbnail of an image (409 `rendition_generated`, unchanged).
- A viewer still never replaces anything on its own: two tabs racing, or a reload, answer 200 and change nothing.
- **"Use this view as thumbnail"** (a button in the viewer's toolbar for whoever may write) sends the current camera view
  with `origin: "viewer"` and `replace: true`. It replaces a viewer-made or a supplied thumbnail, because a human chose
  it explicitly; the result counts as viewer-made, so a later supplied one replaces it again. Only humans: an agent's
  token gets 403 `human_only` (an agent that wants another thumbnail uploads a new version).
- **`renditions/regenerate` leaves viewer stills alone.** The thumbnail job only works on images, and a viewer still only
  exists for models; dropping it would only bring back the cube until the next human visit.
- The judged-version rule (#23, ADR 0033) holds as for every attached rendition. The viewer acts with the person's
  session, which may change a judged version, so an approved model gets its still too; an agent never attaches one to
  it.

### Guest links

A guest link freezes viewer stills with the supplied renditions when it is created (ADR 0019, #22): both are bytes an
editor sent. Only generated thumbnails stay live.

### Audit log

No new entry: the existing `version.rendition_added` (ADR 0018) covers it, now with `origin: "viewer"` for a viewer still
and `replaced: true` when an existing rendition was replaced. The owner's brief assumed that attaching renditions is not
logged; that gap is only for reading blobs (`GET /blobs/{sha256}`, ADR 0018). Skipping the row for viewer stills would
have needed a special case in the route and left an unlogged way to change how a version looks, which #23 closed.

### Agents keep supplying thumbnails

The viewer needs a human to open the page, and its still is generic. So agents are still asked for thumbnails:

- MCP server instructions and the descriptions of `create_asset`, `upload_version` and `add_candidates` say that Kiste
  renders no models (nor audio or video) and that thumb-256 and thumb-1024 belong with every version.
- **Upload hint `model_without_thumbnail`:** the response that creates a model version without `thumb-256` carries
  `warnings: [{code: "model_without_thumbnail"}]` (`POST /assets` with a version, `POST /assets/{id}/versions`,
  `POST /candidate-sets/{id}/candidates`, the redeemed upload URL, and already `POST /upload-intents`, so an MCP agent
  reads it before it uploads). MCP adds a sentence on what to do; the CLI prints it on stderr. Codes are in
  `UPLOAD_WARNING_CODES`. Only models: audio and video have the same gap, but nothing fills it, and the hint would be
  noise for a sound designer's every upload.
- **MCP tool `add_rendition`** wraps the route, so an agent that forgot fixes it with `upload_rendition` and
  `add_rendition` instead of REST calls.

## Rejected

- **Rendering on the server** (headless Blender, three.js in Node with a GL shim, a browser): RAM, image size and
  dependencies out of proportion for a thumbnail.
- **The viewer still as a supplied rendition** (`uploaded`): it would block the agent's real thumbnail forever, the
  opposite of what is wanted.
- **The viewer still as a generated rendition:** `regenerate` and the thumbnail job treat generated rows as theirs to
  replace, and guest links read them live; a still is neither made by the server nor reproducible by it.
- **A screenshot of the canvas on screen:** its size and aspect depend on the window; a square crop of a wide stage
  would be small and blurry, and `preserveDrawingBuffer` would cost every frame.
- **No audit row for viewer stills:** see above.

## Consequences

- Models get a thumbnail the first time an editor opens them; until then, and for read-only people, the cube stays.
- The first view of an editor uploads about 50–150 KB in the background.
- An editor's browser now writes without an explicit action. It is the same right the editor has anyway, and the
  result is replaced by the next supplied thumbnail.
- `source` has a third value; clients that switch over it must expect `viewer`.
