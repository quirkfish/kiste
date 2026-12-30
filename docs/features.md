# Kiste – Features and operations

This document describes what Kiste does today and how to run it. The setup of an agent step by step (tokens, CLI, MCP, conventions, example workflows) is in [agents.md](agents.md); the requirement IDs and their state are in [requirements.md](requirements.md); the reasons behind the design are in the [ADRs](decisions/).

- [Web UI](#web-ui)
- [Assets, versions and viewers](#assets-versions-and-viewers)
- [Candidate sets and runs](#candidate-sets-and-runs)
- [Review: comments, status, cast and pass](#review-comments-status-cast-and-pass)
- [In game, needed for, trash](#in-game-needed-for-trash)
- [Search](#search)
- [Command line](#command-line)
- [MCP](#mcp)
- [Accounts and roles](#accounts-and-roles)
- [Guest links](#guest-links)
- [Configuration and operations](#configuration-and-operations)
- [Privacy and audit log](#privacy-and-audit-log)

## Web UI

The web UI has its own style, "Kasten" ([ADR 0029](decisions/0029-ui-kasten-with-stage.md)), in German and English, light and dark.

- **Start** (`/`): the project wall with one tile per project in its color, each with an inventory strip (one cell per asset in the color of its state) and "Start pass". Next to it two derived lists, without assignment and without due dates: **"Questions for you"** (sets without a favorite, mentions, reported fixes) and **"With agents"** (what lies with the agents: open threads, rejections, "None fits").
- **Library** ([ADR 0012](decisions/0012-web-ui-workshop-and-library.md)): search field first, filters in a popover, preview (Quick Look) and selection. The "agent view" shows the equivalent `kiste search` command; "Nothing suitable?" produces a brief to copy for an agent.
- **Times in the library:** every tile and row shows a time of day with its calendar day ("today 14:32", "yesterday 09:15", "Friday 18:03", then the date), in your time zone and language. It is the time the list is sorted by: the creation for "Newest first", the upload of the current version for "Newest version first" (for a candidate set its newest candidate, without a version the creation), the last change for "Latest activity"; name, relevance and "Approved first" show the creation. The icon differs, the list names it in the column header, and hovering shows the exact time. Sorted by a time, the hits are grouped under headings that stay in view: today and yesterday by part of the day (before 5:00 early, 5:00 to 11:59 morning, 12:00 to 17:59 afternoon, from 18:00 evening; the hours after midnight belong to the new day), older ones by calendar day. A heading shows the number of its hits once all of them are loaded.
- **Projects**: each project has the **cast** and the **pass** (see [Review](#review-comments-status-cast-and-pass)), and settings for color, members and consumers.
- **Stage**: images, 3D, video and audio are judged on a dark, neutral surface in both themes, where only the content has color. Variants appear as a film strip.
- **Phone layout** ([ADR 0015](decisions/0015-phone-layout.md)): below 1024 px wide (also in landscape) all pages, including the pass, the asset and set pages and the library, switch to a layout for narrow screens. Controls are at least 44 px, main actions 56 px.
- **Version and source code**: the user menu links to the repository on GitHub and, with the running version, to its release notes. Pages without the menu (sign-in, setup, invitation, guest link) have a "Source code" link at the foot. Kiste does not check for updates and does not contact GitHub by itself. If you run a modified version for others, point `SOURCE_URL` in `apps/web/src/lib/about.ts` to your source (AGPL-3.0, section 13).

## Assets, versions and viewers

- An **asset** has a name, description, type, tags, status and metadata. Every upload creates a new, immutable **version** with its creator, note, metadata and **provenance** (prompt, seed, tool, workflow, source assets). An older version can be marked as current again (by agents only if it is not rejected). Files are stored by SHA-256, so identical content is stored once.
- Metadata is read automatically: image size and format, ComfyUI and A1111 prompts from PNG metadata, polycount and bounding box for glTF and OBJ, the duration of audio and video (WAV, FLAC, MP3, Ogg Vorbis/Opus/FLAC, MP4/MOV/M4A, WebM/Matroska; `metadata.auto.media.durationSeconds`, shown as "Duration" in `m:ss` or `h:mm:ss`, with tenths under 10 seconds). A file whose duration cannot be read (unknown codec, a live WebM recording without a duration, a broken file) simply has none, without a warning. Versions uploaded before this have no duration until their renditions are regenerated. Free metadata is a JSON object per version (metadata and provenance nest at most 32 levels deep).
- **Limits of automatic reading** (the target hardware has 512 MB RAM): files above 100 MB are not read, except audio and video: of them only the container headers are read in ranges (at most 64 reads of at most 256 KiB, and the last 256 KiB for Ogg), whatever the file size, within the same 10 seconds. PNG text and glTF are parsed in a separate process with 256 MB of heap that is stopped after 10 seconds, so a broken file cannot stall the server. PNG text chunks larger than 1 MiB after decompression are skipped, as is everything beyond 4 MiB of text per file; `metadata.auto.raw` keeps at most 512 KiB per chunk and 768 KiB in all (warning `metadata_truncated`). Images with more than 50 megapixels get no thumbnails (`image_too_many_pixels`, not retried). In glTF files, accessors without a `bufferView` may ask for at most 4,194,304 zero-filled values in all, otherwise the model counts as unreadable; the bounding box is exact up to 4,194,304 transformed vertices and an enclosing box from each mesh's own box above that. A1111 settings lines are read up to 8 KiB, the indexed prompt up to 16 KiB.
- **Renditions**: Kiste generates thumbnails (`thumb-256`, `thumb-1024`) for images. Uploaders can supply their own (for example `thumb-256` for audio or video, or `preview-glb` for a `.blend`); supplied renditions win. Kiste renders no 3D models on the server: a model version without `thumb-256` gets one from the web UI's 3D viewer the first time someone who may write in the project opens it (initial view, square, on the cards' dark slate; not in Quick Look or on guest links). A supplied thumbnail later replaces such a viewer still, and "Use this view as thumbnail" in the viewer replaces either with the current camera view ([ADR 0034](decisions/0034-model-thumbnails-from-the-viewer.md)). Uploading a model without `thumb-256` answers with the hint `model_without_thumbnail` (REST `warnings`, MCP, CLI).
- **Viewers**:
  - Images (PNG, JPG, WebP, GIF, SVG): zoom, 1:1 pixels, transparency checkerboard.
  - 3D: glTF/GLB, OBJ (with MTL) and STL directly, `.blend` and other formats through a `preview-glb` rendition. Orbit camera, lighting presets, wireframe, polycount, bounding box in meters, turntable. OBJ and STL use `metadata.model` (up axis, unit), which an editor can also set in the viewer. Editors get a missing thumbnail from the viewer and can replace it with "Use this view as thumbnail". Animation clips of a glTF/GLB play on request: a select with the clip names ("Clip n" for unnamed ones), play/pause and loop; also in Quick Look and on guest links. Nothing plays by itself (with `prefers-reduced-motion` a picked clip waits for Play), placing a point pauses the clip, and "Static pose" returns to the pose that points, measurements and thumbnails refer to (thumbnails always show it).
  - Video and audio: the browser's player with loop, frame steps for video and a waveform for audio.
  - Text, Markdown, JSON, YAML, Godot `.tscn`/`.tres` with syntax highlighting; anything else shows file info and a download.
- **Sprite sheets** play as a flipbook: an image with `metadata.spritesheet` (columns, rows, frames, fps) animates in the viewer, the contact sheet and the library ("Play all" in a shared beat). If the grid is missing, an editor can set it in the viewer.
- **Self-checks of agents**: checks in `metadata.checks` (passed/failed, value, evidence rendition) appear per version on the asset page, compared with the previous version. Intermediate versions that were replaced show as "superseded by v<n>".
- **Version comparison**: two versions side by side, for images also with a slider.

## Candidate sets and runs

A candidate set holds the variants of one generation run side by side ([ADR 0020](decisions/0020-choice-with-agent-favorite.md), [ADR 0021](decisions/0021-inbox-only-for-questions.md)).

- The agent marks its **favorite**. It becomes the current version of the **target** asset at once, and the agent keeps working without waiting.
- A human decides later:
  - **"Looks good"** confirms the pick and approves its version; the target's current version stays.
  - **"Take"** makes another candidate the current version of the same target and approves it.
  - **"None fits"** (with reasons and a note) goes back to the agent as feedback.
  - **"Keep"** keeps more candidates as assets of their own.
- "Picked" only shows after a human decision; before that the set shows the "agent's favorite". If the human's pick differs from the favorite, the agent gets a thread on the picked candidate. Every decision can be undone for 5 seconds. A decision that fails stays as a notice at the top with "Try again" until closed; at most three show at once, the oldest shown one counts the others.
- An asset's page lists its **runs** (sets with it as the target), the run of its current version first. Changing one's mind takes two clicks: open the run, "Take".
- In a **raw set** the agent builds the asset itself from a candidate (cutting, tiling, converting) and reports each built version with `set_built`. Kiste never copies a candidate into the target there; if a human takes a candidate that was not built, a thread asks the agent to build it.
- A follow-up run refers to its origin, and the set shows the chain ("Run 1 → #17 → Run 2").

## Review: comments, status, cast and pass

- **Comments** are threads per version with Markdown and @mentions (at most 20,000 characters; the field never cuts text: near the limit a counter shows, above it the field says by how much and sending is disabled); `Ctrl`/`Cmd`+`Enter` sends, also while the @ suggestions are open, and in the "Reject" dialog it sends the reason. They are open or resolved, and resolving can name the version that fixes the issue. A comment over 1,500 characters or 20 lines shows its start with "Show more"; expanded, a comment over 10,000 characters shows as plain text, and Markdown nested deeper than 16 levels (also in `.md` files) is shown flat from there on.
- **Anchored comments** ([ADR 0013](decisions/0013-anchored-comments.md)): a comment can hang on a point in an image, on lines in a text, or on a spot on a 3D model (with node and camera). Agents read the location with pixels, lines and node names, and can anchor comments themselves. Time ranges in audio and video work through the API, CLI and MCP; the web UI does not show them yet.
- **Status** per version: draft → in review → approved / rejected. Only humans approve and reject; agents set only `draft` and `review`.
- **Cast** ([ADR 0025](decisions/0025-cast-and-pass.md)): the project page shows every asset once, ordered by what the game uses: Waiting for you, New, In game, Needed, Left the game, Never in game. "New" means changed since your last pass. In "New" a row offers "Looks good" and "None fits" directly, everything else is in the "…" menu. Every tile and row shows when the entry last changed (a new version, or first used by the game), on its own line. Images, 3D and video default to a grid.
- **Pass**: goes through the new assets one by one with the large view, the variants ("Before" and the run's candidates) and the verdicts Looks good, Take, None fits, Comment, all on the keyboard (Space, `B`, `1`–`9`, `↵`, `X`, `C`, `←`/`→`, `Esc`). It ends with a summary of what goes to the agent.

## In game, needed for, trash

- **In game** ([ADR 0023](decisions/0023-in-game.md), [ADR 0026](decisions/0026-consumers-per-project.md)): Kiste learns which versions a game uses from `kiste.json` in the game's repository. In every repo that uses assets from Kiste, run `kiste init --name <repo>` once (the repository's name, the same in every checkout and worktree), fetch assets only with `kiste pull <project/asset> -o <path>`, and run `kiste sync` after every change. The repo reports under its own name (the **consumer**) for every project it has files from; the token needs write access there. Files that were in the repo before `kiste init` must be fetched again with `kiste pull <project/asset> --version <n> -o <path> --force`. Project admins see and sign off consumers in the project settings. After a server update, download the CLI again: an older CLI reports as consumer `default`.
- **Needed for** ([ADR 0028](decisions/0028-needed-for.md)): an asset that is not in the game but used elsewhere (website, store page, social media) is marked "Needed for <purpose>" (`kiste needed`, MCP `set_needed`). It appears under "Needed" and is protected like an asset in the game.
- **Trash and deletion suggestions** ([ADR 0024](decisions/0024-trash-and-deletion-suggestions.md), [ADR 0027](decisions/0027-cleanup-per-state.md)): humans with role editor or above move assets to the trash (web UI only). After `KISTE_TRASH_DAYS` (default 30) Kiste deletes them permanently and removes files nothing refers to any more; project admins can delete earlier. Agents never delete; they suggest deletion (`kiste suggest-delete`, MCP `suggest_deletion`). Assets in the game and needed assets cannot be trashed (409). The project page can move all of "Left the game" or "Never in game" to the trash at once; an asset's runs go with it and come back with it.
- **Deleting a project** ([ADR 0035](decisions/0035-deleting-archived-projects.md)): archiving a project deletes nothing and can be undone. An archived project can be deleted for good in the list of archived projects on the start page ("Delete") or in its settings ("Delete project"), by project admins and global admins in the web UI (API: `DELETE /api/v1/projects/{project}` with `{"confirm": "<slug>"}` by session or admin token, never with a token). It goes at once, without the trash: all assets and candidate sets (the trash and assets in game or needed included) with versions, comments, guest links and history, the members, the consumers' lists and the project in open invitations. Files another project uses stay; the others are deleted. A token restricted to only this project is revoked, other tokens lose the project from their list. A plain confirmation is enough, since archiving was the first step: it summarises what goes along (`GET /api/v1/projects/{project}/deletion-preview`) and names assets in game or needed. From the list, the list stays; from the settings, the start page follows. The address is free again afterwards; the audit log keeps the entry `project.deleted` with name, slug and counts. There is no undo except a backup.
- **Storage** ([ADR 0036](decisions/0036-storage-usage.md)): Administration → Storage shows the data directory's total (files in versions, uploaded files in no version, unfinished uploads, database, free space on the volume) and every project with the size of its files "in use" and "in the trash", sortable, largest first; the project settings show a project's numbers to its project admins (`GET /api/v1/storage`, `GET /api/v1/projects/{project}/storage`). A project counts each of its files once, across all versions, archived assets and candidate sets. A file several projects use counts in each of them, so the projects add up to more than the total. "In the trash" goes when the trash is emptied, unless another project uses the same file.

## Search

- Tags (hierarchical with `/`, for example `style/rust`) with suggestions, description, filters (project, type, status, tag, creator, time range, open comments, in game, deletion suggested) and full-text search over name, description, tags, prompts and comments.
- **Search by need**: one word is enough; hits with more matching words come first, and "approved first" puts approved assets ahead. Prefer keywords over sentences, since filler words count as words. The API default stays "all words must match".
- Agents set description and tags when they create an asset, so that humans and other agents find it.

## Command line

The CLI `kiste` is a single file served by your own Kiste server. It needs only Node.js 24, neither the repository nor npm ([ADR 0010](decisions/0010-cli-as-bundle.md)):

```bash
curl -fsSo kiste.mjs http://localhost:3000/cli/kiste.mjs
chmod +x kiste.mjs && mv kiste.mjs ~/.local/bin/kiste   # the file starts with #!/usr/bin/env node
kiste login http://localhost:3000                       # asks for the token without echo, checks and stores it
kiste whoami
```

Use a file on the `PATH`, not a shell alias: aliases do not work in non-interactive shells, where agents run. The file is a program from the server, so outside `localhost` and a network you trust, Kiste belongs behind `https`.

- **Token**: an API token (`kiste_…`, [ADR 0008](decisions/0008-api-tokens-scopes-and-project-restriction.md)) or the admin token. Humans create personal tokens under "My tokens" in the user menu; agents get theirs from a global admin (Administration → Agents). Scripts pass it on stdin (`printf %s "$TOKEN" | kiste login <url>`); the CLI never takes it as an argument.
- **Stored** in `$XDG_CONFIG_HOME/kiste/config.json`, otherwise `~/.config/kiste/config.json` (Windows: `%APPDATA%\kiste\config.json`), with mode 0600, one token per server ([ADR 0031](decisions/0031-cli-tokens-per-server.md)). A stored token is only sent to the server it was stored for; the server of the last login is the default.
- **Environment**: `KISTE_SERVER` and `KISTE_TOKEN` override the file, `--server <url>` overrides `KISTE_SERVER`. `KISTE_TOKEN` is only used together with `KISTE_SERVER`: without it, or with a `--server` that names another server, the CLI refuses (`token_without_server`). The server never comes from a file in the repository. An agent needs no `login`.
- **Global options**: `--server <url>`, `--json`, `--quiet`, `--help`, `--version`. With `--json`, stdout is exactly one JSON document, also on errors (`{"error": {"code", "message", "serverCode"}}`). `kiste --version` warns if the server's version differs.
- **Exit codes**: 0 ok, 1 error (network, server, auth), 2 wrong usage.

Commands (`kiste --help` lists them, `kiste <command> --help` explains one). An asset is addressed as `project/asset`, as in the web UI's path.

```bash
kiste push anchor.png --new moonbase --description "Rusty anchor" --tag style/rust   # new asset
kiste push anchor-v2.png --asset moonbase/anchor --note "bigger"                     # new version
kiste push ship.blend --asset moonbase/ship --rendition preview-glb=ship.glb          # with a 3D preview
kiste update moonbase/anchor --tag iron --untag ship                                  # also --name, --description
kiste search "calm space" --type audio --any --sort approved                          # search by need
kiste show moonbase/anchor                                                            # asset, versions, open comments
kiste pull moonbase/anchor -o anchor.png                                              # checks SHA-256; --version n, --force
kiste status moonbase/anchor review --reason "please check"                           # draft, review, approved, rejected
kiste init --name game-repo && kiste sync                                             # report what the game uses
kiste needed moonbase/logo "store page"                                               # needed outside the game
kiste suggest-delete moonbase/old-anchor --reason "replaced"                          # agents suggest, humans delete
kiste project create …                                                                # global admins and all-project agent tokens
```

Review and candidates:

```bash
kiste set create moonbase "Anchor, run 1" --provenance '{"tool": "comfyui"}'
kiste set add moonbase/anchor-run-1 img-*.png --provenance-from provenance.jsonl   # one candidate per file
kiste set favorite moonbase/anchor-run-1 2                                          # becomes the target's current version
kiste set built moonbase/engine-recordings 1                                        # raw set (set create --raw)
kiste set create moonbase "Anchor, run 2" --derived-from 'moonbase/anchor-run-1#3,#11'   # follow-up run
kiste set promote moonbase/anchor-run-1 2 4 --new "Anchor"                          # keep candidates as a new asset
kiste feedback --since 2026-01-01T08:00:00.000Z                                     # open feedback; prints nextSince
kiste comment moonbase/anchor "Rust too orange" --version 2 --at 0.61,0.56          # also --at-time, --at-line
kiste comment --reply <id> "On it"
kiste comment --resolve <id> --fixed-in 3
```

- `push` and `set add` upload files over 50 MB in resumable chunks; rerunning the same command with the same unchanged file continues where it stopped. Every write carries an `Idempotency-Key` ([ADR 0011](decisions/0011-idempotency-and-robustness.md)); after a failure without a response the message names the key, and `--idempotency-key <key>` makes the retry safe.
- `pull` writes to a temporary file and renames it only if the SHA-256 matches.
- `--provenance-from` is a JSONL file with one object per line: `file` (the path as given on the command line), the provenance, and optional `renditions`. Integers above 2^53 (ComfyUI seeds can have 64 bits) must be strings.
- `feedback` shows what the token's user should work on next, grouped by asset or set, with links. Pass the printed `nextSince` as `--since` of the next call to see each change exactly once. The admin token has no user and therefore no feedback.

## MCP

Kiste is an MCP server (Streamable HTTP) at `<address of your Kiste>/mcp`. The easiest way in is **Connect agent** (Administration → Agents, or the start page until an agent has been in touch, [ADR 0038](decisions/0038-setup-and-connecting-an-agent.md)): choose Claude Code, Codex or another agent and give it the text Kiste shows. The dialog creates the agent and its token (`read`, `write` and `comment`, all projects, valid for a year) and shows when the agent has been in touch. The text tells the agent to leave a connection named `kiste` to another Kiste alone unless you say otherwise; two of them need two names. By hand, with Claude Code:

```bash
claude mcp add --transport http --scope user kiste http://localhost:3000/mcp --header "Authorization: Bearer <TOKEN>"
```

- **Token**: an API token, preferably an agent's with only the scopes and projects it needs. A personal token without the scope `verdict` (the default) offers `set_status` only with `draft` and `review`; agents never approve or reject. The admin token is rejected (403 `api_token_required`) because it has no user to attribute uploads and comments to. Keep the token out of the repository; in a shared `.mcp.json` use `"headers": {"Authorization": "Bearer ${KISTE_TOKEN}"}`.
- **Tools** (21): `search_assets`, `get_asset`, `list_versions`, `create_project`, `create_asset`, `update_asset`, `upload_version`, `get_download_url`, `create_candidate_set`, `set_favorite`, `set_built`, `upload_rendition`, `add_rendition`, `add_candidates`, `list_open_feedback`, `list_comments`, `add_comment`, `resolve_comment`, `suggest_deletion`, `set_needed`, `set_status`. Each tool is a sequence of API calls with the token, so it can do exactly what the token can do through the API; every description names the scopes and minimum role it needs.
- **Files never go through MCP**: upload tools return presigned URLs for `curl -sS --fail-with-body -T <file> "<url>"`, `get_download_url` one for `curl -fsSo <file> "<url>"` ([ADR 0009](decisions/0009-presigned-urls.md)).
- The entry point for agents is `list_open_feedback`: comments on their versions (with anchors), mentions, rejections and human decisions on their candidate sets.
- Never through MCP or any API token: project management (except creating a project with an all-project agent token), members, invitations, accounts, agents and tokens, guest links, the audit log.

## Accounts and roles

On the first visit the **setup** page creates the first user as a global admin. It needs the **setup code**, which the server logs on every start until the setup is done and `docker compose exec kiste node src/setup.ts` shows again; with `--url <address>` that command prints a link that contains the code. If `KISTE_ADMIN_TOKEN` is set, that token works too, and the log leaves out the code. Everyone else joins by **invitation**: a global admin opens Administration → Users → "Invite person" (optionally with project roles right away) and passes on the link, which is shown only once. The invitee picks a name, a username (the *handle*, suggested from the name; others mention them with it, and it cannot be changed) and a password (at least 12 characters). Agents are created under Administration → Agents and are never invited ([ADR 0017](decisions/0017-accounts-invitation-and-reset.md)).

**Forgotten password**: a global admin issues a **reset link** on the account card (Administration → Users; default 24 hours, at most 7 days, optionally revoking the account's personal tokens). Opening it sets a new password and ends all sessions of the account. People change their own password under "Account"; that ends their other sessions and revokes an open reset link. There is no email.

**Signing in** replaces the session of a cookie the browser still sends; that session ends. **Failed sign-ins** lock the handle: after 10 failed attempts within 15 minutes it is locked for 15 minutes, even with the right password, whoever tries (the lock counts per handle, not per address). So anyone can keep a known handle locked, also the only admin's. The admin token is the way back in: it is never locked and can issue a reset link or do the admin's work through the API (see "Recovery without an admin account"; without one, set `KISTE_ADMIN_TOKEN` and restart). A lock per IP address would not help: Kiste takes no client address from proxy headers, so behind a reverse proxy every request comes from the proxy's address ([ADR 0017](decisions/0017-accounts-invitation-and-reset.md)).

Permissions apply per project ([ADR 0016](decisions/0016-project-roles-and-membership.md)); each role includes the ones to its left.

| What | Viewer | Commenter | Editor | Project admin | Global admin | API token |
|---|---|---|---|---|---|---|
| Read projects, assets, versions, files, comments, sets, search and open feedback; issue download URLs | yes | yes | yes | yes | yes | yes (`read`) |
| Comment, reply, resolve and reopen threads, edit and delete own comments | – | yes | yes | yes | yes | yes (`comment`) |
| Upload, change assets and versions, tags, mark as current, archive; create candidate sets, set favorites and report built versions (agents only), keep candidates | – | – | yes | yes | yes | yes (`write`) |
| Set status `draft` or `review` | – | – | yes | yes | yes | yes (`write`) |
| Verdicts: approve and reject versions, decide sets (humans only) | – | – | yes | yes | yes | a personal token with `write` and `verdict` ("None fits" also `comment`); never an agent's |
| Mark as needed; suggest deletion | – | – | yes | yes | yes | yes (`write`) |
| Move to trash, restore | – | – | yes | yes | yes | no |
| Delete permanently before the deadline | – | – | – | yes | yes | no |
| Edit or delete others' comments (moderation) | – | – | – | yes | yes | no |
| Move an asset or set to another project | – | – | – | in the source project (editor in the target) | yes | no |
| Change, archive, restore the project; manage members and consumers | – | – | – | yes | yes | no |
| Delete an archived project for good | – | – | – | yes | yes | no |
| See the project's storage usage | – | – | – | yes | yes | no |
| Create projects | – | – | – | – | yes | only an agent token for all projects (`write`) |
| Change a project's slug; manage agents and their tokens, accounts and invitations; read the audit log and the storage usage of all projects | – | – | – | – | yes | no |
| Create and view guest links of an asset (web UI only) | – | – | yes | yes | yes | no |
| Revoke a guest link | – | – | own | yes | yes | no |
| Own account: password, name, personal tokens | yes | yes | yes | yes | yes | no |

- A new project has no members; global admins see it and add people. A human without a membership sees nothing. What someone may not see answers like something unknown (404); visible but with too small a role: 403 `insufficient_role`. Role changes apply at once, also to running sessions and tokens. A project keeps at least one project admin (409 `last_project_admin`).
- Project admins manage members in the project settings, but can only add people they already see from their own projects; new people are assigned by a global admin.
- Humans see other humans only from shared projects (and themselves); agents are visible to everyone. @mentions work for project members, global admins and agents.
- **Agents** have no membership. Their token limits them (scopes and projects; no projects means all, including later ones), and in every reachable project they act as editors that never set `approved` or `rejected`. A version a human approved or rejected stays as the human saw it: agents do not change its status, note, metadata or renditions, and do not make a rejected version current again; neither does a personal token without the scope `verdict` ([ADR 0033](decisions/0033-blob-access-and-judged-versions.md)).
- **Files by SHA-256**: a file can be read (`GET /api/v1/blobs/{sha256}`) or attached to a version by its hash only if a version in a project you can see uses it, or if you uploaded it yourself (with a token restricted to projects: with that token); any other hash answers like an unknown one. Identical content is still stored once ([ADR 0033](decisions/0033-blob-access-and-judged-versions.md)).
- **Personal tokens** act as the intersection of token scopes, token projects and the person's role, at most as editor. The scope **`verdict`** (approve, reject, decide sets) is never ticked by default: a token judges in its person's name only if it was created for that. Tokens created before it existed do not have it. Agent tokens cannot have it.
- **The admin token** can do what a global admin can, but has no user (no feedback, no MCP) and cannot manage guest links (403 `forbidden`).
- **Deactivating** an account (Administration → Users) ends its sessions, revokes an open reset link and permanently revokes its guest links and the open invitations it issued; its personal tokens stop working while it is deactivated. Taking an admin's rights away also revokes the open invitations they issued. The handle stays taken. Nobody deactivates or demotes themselves (409 `self_change`), and the last active admin cannot be deactivated or demoted (409 `last_admin`).

## Guest links

A guest link shows **one** asset in **one frozen version** to someone without an account, view only ([ADR 0019](decisions/0019-guest-links.md)). Later versions do not change it. Candidate sets, assets without a version and archived assets cannot be shared.

- **Create** on the asset page with "Guest link": version, expiry of 1, 7 (default), 30 or 90 days (mandatory, there is no "never") and a label only the team sees. The link (`<address>/s/<token>`, with the address you have Kiste open at, or `KISTE_PUBLIC_URL`) is shown **once**; only its hash is stored. Only humans with role editor or above, signed in to the web UI; never an agent or API token, not even the admin token. There is no CLI command or MCP tool for it.
- **List and revoke**: the asset's guest link list shows all its links with state (active, expired, revoked, suspended), creator, expiry and "last opened". The creator, project admins and global admins can revoke. Links cannot be extended: create a new one and revoke the old one.
- **What the guest sees**: name and type of the asset, version number, "valid until", the main file in the viewer and as a download, the renditions `thumb-1024` and `preview-glb`, image and model dimensions, and for a `.gltf` main file the files it loads. **Never**: prompts, provenance, workflow, note, description, tags, status, users, project name, comments, SHA-256, other versions. Unknown, expired, revoked and suspended links all answer the same 404. Guests cannot comment; outside commenters get an invitation with the commenter role.
- **View only is not copy protection**: the guest can download the main file, and for a `.gltf` main file every extra file of the version is reachable if its path is known. Revoking does not take back what was downloaded.
- **The link depends on its creator**: if the creator is deactivated, their links are revoked for good. If the creator loses the editor role in the asset's project, the asset moves to a project where they are not editor, or the asset or project is archived, the link is **suspended** and comes back when role, project or archive state return (unless expired or revoked).
- **Operations**: the address in the link must be reachable for the guest and should use `https`; the dialog warns otherwise. **The token is in the path** (`/s/…` and `/api/v1/shared/…`). Kiste redacts it in its own log, but a reverse proxy writes it to its access log: redact those two paths there or do not keep that log (for nginx, for example, a separate `location` block with `access_log off;`). Guest pages carry `X-Robots-Tag: noindex, nofollow`.
- **Proxy path rules are not a security boundary**: Kiste checks every request itself and does not rely on the proxy. A rule in the proxy that allows, blocks or logs by path (such as the `location` block above) only sees the path as the proxy reads it; a proxy and Kiste can read the same path differently (backslashes, encoded dot segments such as `%2e%2e`). Kiste answers such paths with 400 or 404 instead of another route, but use per-path rules only for things like logging, never to keep anyone out of part of the API.

## Configuration and operations

### Environment variables

All configuration is through environment variables. With Docker Compose they go into a file `.env` next to `docker-compose.yml`, one per line (`KISTE_TRASH_DAYS=0`); `docker compose up -d` applies a change. The server refuses to start on an invalid value; an empty one counts as not set.

| Variable | Default | Meaning |
|---|---|---|
| `KISTE_PORT` | `3000` | Port the server listens on |
| `KISTE_DATA_DIR` | `./data` (`/data` in the image) | Database and files |
| `KISTE_LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent` |
| `KISTE_PUBLIC_URL` | not set | The address browsers use to open Kiste. **Not needed in a home network**: without it, Kiste works at every address it is opened at, and links, invitations, guest links and presigned URLs carry the address of the request. **Set it behind a reverse proxy** and on every server outside a home network: the web UI then accepts changes only from this address (CSRF protection), all links point there, and with `https` the session cookie is always `Secure` ([ADR 0038](decisions/0038-setup-and-connecting-an-agent.md)). |
| `KISTE_ADMIN_TOKEN` | not set | Token for the API with the rights of a global admin, at least 16 characters; use **at least 32 random characters** (for example `openssl rand -hex 32`), because failed attempts with it lock nothing. Only needed for scripts that administrate Kiste, for the demo data and for [recovery](#recovery-without-an-admin-account). A token generated by version 0.3 or older keeps working until you set one. |
| `KISTE_JOB_CONCURRENCY` | `1` | Concurrent background jobs (thumbnails, metadata), 1–16 |
| `KISTE_MAX_UPLOAD_BYTES` | `4294967296` (4 GiB) | Maximum size of one file uploaded through a presigned URL or as a resumable (tus) upload |
| `KISTE_TRASH_DAYS` | `30` | Days in the trash before permanent deletion; `0` means never |
| `KISTE_AUDIT_RETENTION_DAYS` | `0` | Days to keep security and content events in the audit log; `0` means unlimited. Applies to new entries only. |
| `KISTE_AUDIT_ACCESS_RETENTION_DAYS` | `90` | Days to keep file downloads, issued download URLs and account locks in the audit log; `0` means unlimited. Applies to new entries only. |

Retention values are whole numbers up to 36500.

Three more variables in `.env` are read by `docker-compose.yml`, not by the server:

| Variable | Default | Meaning |
|---|---|---|
| `KISTE_BIND` | `127.0.0.1` | Who can open Kiste: only this computer, or with `0.0.0.0` every device in the network |
| `KISTE_HTTP_PORT` | `3000` | The port you open |
| `KISTE_VERSION` | `latest` | The version to run, for example `0.4.0` |

### Behind a reverse proxy

Put Kiste behind `https` whenever it is reachable from outside a network you trust: the CLI is a program downloaded from the server, tokens travel in headers, and guest links need `https`. Set `KISTE_PUBLIC_URL` to the public address, let the proxy pass on `Host` and set `X-Forwarded-Proto`, and treat the proxy's access log as described under [Guest links](#guest-links).

By default `docker-compose.yml` publishes port 3000 only on `127.0.0.1`: a proxy on the same host reaches Kiste at `http://127.0.0.1:3000`, other machines do not reach it at all. A proxy on another host needs the port on an interface it can reach (`KISTE_BIND=<address>`); Docker publishes ports past host firewalls such as ufw, so restrict that interface or network instead.

### Data directory

The data directory (`/data` in the container, volume `kiste-data` in `docker-compose.yml`) holds:

- `kiste.db` – the SQLite database (with `kiste.db-wal` and `kiste.db-shm` while running);
- `presign.key` – the key that signs presigned upload and download URLs ([ADR 0009](decisions/0009-presigned-urls.md)), created on first start;
- `blobs/ab/cd/<sha256>` – all files, addressed by content;
- `uploads/` – unfinished resumable uploads.

Database migrations run automatically on start; there are no down migrations.

A new install creates the data directory with mode 0700 and `kiste.db` and `presign.key` with 0600, so only the user the server runs as can read them. An install created by an older version keeps its permissions; outside the container, tighten them once with `chmod 700 <data dir>` and `chmod 600 <data dir>/kiste.db*`.

### Backups

The database and the `blobs/` directory together are a complete backup of the content ([requirements](requirements.md), F-92); `presign.key` is optional. How to back up, restore, upgrade and rotate keys: [operations.md](operations.md).

### Recovery without an admin account

If the last admin forgot their password, the admin token issues a reset link without the web UI. If none is set yet, put `KISTE_ADMIN_TOKEN=<at least 32 random characters>` into `.env` and run `docker compose up -d` first:

```bash
KISTE=http://<address you open Kiste at>:3000
KISTE_ADMIN_TOKEN=<the token from .env>
curl -fsS -H "Authorization: Bearer $KISTE_ADMIN_TOKEN" $KISTE/api/v1/accounts   # find the account ID
curl -fsS -X POST -H "Authorization: Bearer $KISTE_ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{}' $KISTE/api/v1/accounts/<id>/password-reset                              # response: url
```

Open the `url` from the response in a browser and set a new password. The link carries the address used in the command (or `KISTE_PUBLIC_URL`), so on a server do not use `localhost` there.

### Server log

The server logs JSON to stdout (`KISTE_LOG_LEVEL`): per request the method, path, status, duration and request ID. Rejected requests (403, 429, rejected credentials) are logged at `warn` with error code and actor (kind, user ID, token ID), never with password, token, signature, query or body. Invitation and reset tokens travel only in the URL fragment and the body, so they never appear in the log; guest link tokens are redacted (`/s/[redacted]`). Kiste logs no IP addresses. A client may send `X-Request-Id` (up to 255 characters of letters, digits, `_`, `-`, `=`) to find its calls in the log and the audit log; the client chooses it, so it proves nothing.

The health endpoint is `GET /api/v1/health`; the Docker image uses it for its `HEALTHCHECK`.

## Privacy and audit log

Kiste keeps an audit log that only global admins read (web UI: Administration → Audit log; API: `GET /api/v1/audit` with a session or the admin token), never an API token. It records who did what and when ([ADR 0018](decisions/0018-audit-log.md)):

- **Recorded**: changes to projects, assets, versions, candidates and status; changes to "in game" lists with the assets that left the game; trash and permanent deletion; edits and deletions of others' comments (without the text); accounts, roles and memberships, tokens, agents, invitations and password resets; creating and revoking guest links; account locks after too many failed logins (10 attempts lock for 15 minutes); file downloads (including viewing in the viewer) and issued download URLs, condensed to one row per actor, route, file and ten minutes. Changes by an agent carry its token prefix; an upload through a presigned URL counts for whoever issued the URL.
- **Not recorded**: IP addresses and user agents, single failed logins (only the lock), thumbnails, renditions and the 3D preview (`GET /blobs/{sha256}`, a deliberate gap), comment and description texts, tokens, passwords and links, and requests by guests through a guest link (the only trace is "last opened" on the link).
- **Retention**: events are kept without limit, accesses and locks 90 days (see `KISTE_AUDIT_RETENTION_DAYS` and `KISTE_AUDIT_ACCESS_RETENTION_DAYS`). Expired entries are deleted at most hourly in small batches, and each deletion run leaves an entry itself. The database file does not shrink; the space is reused.
- **Attribution**: actions with the admin token cannot be attributed to a person. A download URL that is passed on counts for the person who issued it. Redeeming a reset link names the account that was reset, not who opened the link.
- **Limits**: the log does not protect against someone who can edit the database file; no API route changes or deletes entries. A power loss can lose the last seconds of changes, but then change and log entry are lost together. If writing a download entry fails, Kiste still delivers the file (with a warning in the log).
- **Use in a company**: the per-person access log contains behavioral data. That is relevant under data protection law and may require the involvement of employee representatives.
