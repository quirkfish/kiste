# Kiste – Requirements

Kiste is a self-hosted asset manager for game development and creative projects. It is built so that **AI agents create and upload assets** and **humans find, view, compare, comment on and approve them**.

Requirement IDs (`F-xx` functional, `N-xx` non-functional) are stable; code, ADRs and other docs refer to them. Each requirement carries its state as of today's code:

- **done**: implemented as described.
- **partial**: implemented in part; the note says what is missing.
- **open**: not implemented.
- **dropped**: no longer planned (kept so the ID stays reserved).

## 1. Core idea

Kiste is built around one loop:

1. An agent (or a human) creates files and uploads them with provenance (prompt, seed, tool, source assets).
2. Humans look at the results, compare candidates and versions, comment, and approve or reject.
3. The agent reads the open feedback and delivers the next version.

Everything else serves this loop. Kiste should stay **simple**: one container, little configuration, no pipeline monster.

## 2. Decisions

| Topic | Decision |
|---|---|
| Users | Several people (a small team, testers) plus agents |
| Many candidates from one run | A dedicated concept: the **candidate set** |
| Blender previews | Hybrid: a preview supplied by the uploader wins; an optional Blender worker fills gaps (not built yet) |
| Language | **TypeScript** throughout (server, web, CLI, MCP) |
| Web framework | **React** (Vite SPA), see [ADR 0001](decisions/0001-tech-stack.md) |
| Name | **Kiste**; the publishable packages are `@quirkfish/kiste` (CLI, command `kiste`) and `@quirkfish/kiste-api` (API client), internal workspace packages stay under `@kiste/` (the npm name `kiste` and the scope `@kiste` are taken; [ADR 0032](decisions/0032-npm-package-names.md)) |
| Login | Local accounts; more accounts only by invitation link, password reset by link, project roles ([ADR 0016](decisions/0016-project-roles-and-membership.md), [ADR 0017](decisions/0017-accounts-invitation-and-reset.md)) |
| Feedback for agents | An agent sees open feedback on what it uploaded and comments that @mention it; no separate assignment concept |
| CLI distribution | One bundled file that the Kiste server offers for download ([ADR 0010](decisions/0010-cli-as-bundle.md)) |
| Web UI | **Start** (project wall, "Questions for you", "With agents"), **library** (search by need, preview, selection) and **projects**, each with its own color: per project the **cast** (every asset once) and the **pass** for judging; judging happens on the **stage**, a dark, neutral surface. UI style "Kasten" ([ADR 0012](decisions/0012-web-ui-workshop-and-library.md), [ADR 0025](decisions/0025-cast-and-pass.md), [ADR 0029](decisions/0029-ui-kasten-with-stage.md)) |
| Anchored comments | A comment can be attached to a location (point, spot on a 3D model, lines, time range); the anchor belongs to the version ([ADR 0013](decisions/0013-anchored-comments.md)) |
| Choosing from a run | The agent marks its favorite; it becomes the current version of the target asset at once, and the agent keeps working with it. A human decides later: "Looks good", "Take" (another candidate becomes the pick), "Keep" (another asset of its own) or "None fits"; runs refer to their origin ([ADR 0020](decisions/0020-choice-with-agent-favorite.md)) |
| Project roles | Four roles per project plus the global admin; the role ladder matches the scope ladder (viewers read, commenters comment, editors write, project admins manage the project). **Editors and above approve and reject**; commenters only comment. Projects are created by global admins and by agent tokens without a project restriction ([ADR 0016](decisions/0016-project-roles-and-membership.md), [ADR 0020](decisions/0020-choice-with-agent-favorite.md)) |
| Invitation and reset | More accounts only through a one-time invitation link from a global admin; password reset also through a one-time link instead of email ([ADR 0017](decisions/0017-accounts-invitation-and-reset.md)) |
| Audit log | Append-only table in the database, written in the transaction of the change; accesses are condensed and kept 90 days by default; only global admins read it ([ADR 0018](decisions/0018-audit-log.md)) |
| Guest link | A public, expiring link to **one** asset in a frozen version, view only, no comments; called "guest link" because "approved" is a status (F-52); collections only once boards exist ([ADR 0019](decisions/0019-guest-links.md)) |
| License | AGPL-3.0-only; the API client `packages/api` is MIT ([ADR 0030](decisions/0030-license.md)) |

## 3. Terms and data model

- **Project**: the top-level container (for example "Moonbase"). Permissions are granted per project.
- **Membership / role**: a human's assignment to a project with a role (viewer, commenter, editor, project admin; F-72). Without a membership a human does not see the project; global admins see everything. Agents have no membership; their access depends on their token ([ADR 0008](decisions/0008-api-tokens-scopes-and-project-restriction.md), [ADR 0016](decisions/0016-project-roles-and-membership.md)).
- **Asset**: one logical thing (for example "tugboat hull"). It has a name, description, type, tags, status and metadata.
- **Version**: an immutable state of an asset. It consists of a **main file** and optionally more files (for example `.blend` plus textures). An asset has one "current version".
- **File (blob)**: addressed by SHA-256; identical content is stored once.
- **Rendition**: a derived file, generated by Kiste or supplied by the uploader: thumbnail, preview (`.glb` from `.blend`), poster. It belongs to a version.
- **Candidate set**: a group of variants from the same run (for example 40 ComfyUI images with different seeds). The agent marks at most one **favorite**; it becomes the current version (draft) of the **target** at once, a normal asset that the agent names or that is created on the way, and the agent keeps working with it. A set with a favorite does not wait for a human. In a **raw set** the agent builds the asset from a candidate itself and reports the built version; Kiste never copies a candidate into the target there. The **pick** is first the favorite, then the candidate a human takes. A human **decides** the set with "Looks good", "Take" (another candidate becomes a new version of the target) or "None fits" (with reasons); more candidates can be **kept** as assets of their own. Candidates that are not picked stay archived and searchable. Runs refer to their origin; a newer set with the same target that is decided or active with candidates **supersedes** an older one ([ADR 0020](decisions/0020-choice-with-agent-favorite.md), [ADR 0021](decisions/0021-inbox-only-for-questions.md)).
- **Collection (board)**: a freely assembled list of assets or versions, also readable across projects. **Not implemented** (no data model, no UI); it is also open how "readable across projects" fits the project roles.
- **Guest link**: a public, expiring link without an account to an asset in a frozen version, view only (F-76).
- **Provenance**: creator (person or agent), tool, prompt, seed, workflow, source assets and versions (lineage).
- **Status**: draft → in review → approved / rejected. It applies per version; the asset's status follows from its current version.
- **Comment**: belongs to a version (or a candidate), can be anchored to a location (point, spot on a 3D model, lines, time range) and is open or resolved.

## 4. Functional requirements

### 4.1 Assets and upload
- F-1 (done) Create, rename, describe, move (between projects) and archive assets.
- F-2 (done) Upload via the web UI (drag and drop, several files), the API and the CLI.
- F-3 (done) Large files (several GB) with resumable upload (tus; the CLI resumes files over 50 MB, the web UI resumes too).
- F-4 (done) Deduplication by SHA-256.
- F-5 (done) Read metadata automatically: image size and format, ComfyUI and A1111 prompts from PNG metadata, polycount and bounding box for glTF and OBJ, duration of audio and video from container headers ([ADR 0037](decisions/0037-media-duration-from-container-headers.md)).
- F-6 (done) Free metadata as JSON per version.
- F-7 (partial) Several files per version with relative paths (for example a model plus textures): the REST API accepts them and the glTF viewer loads them. The web UI, CLI `push` and MCP `upload_version` upload only the main file.
- F-8 (open) Folder import (for example an existing ComfyUI output folder). Dropping a folder on the web UI is rejected with a notice.

### 4.2 Versions
- F-10 (done) Every upload to an existing asset creates a new, immutable version.
- F-11 (done) Version list with creator, date, change note and status.
- F-12 (done) Mark an older version as current (without deleting anything).
- F-13 (done) Compare two versions side by side; for images also a slider overlay.
- F-14 (partial) Compare 3D models: the comparison shows two 3D viewers side by side, but their cameras are not coupled.
- F-15 (done) "In game": which version a consumer (for example the game) uses, taken from `kiste.json` in the consumer's repo, maintained by `kiste pull` and reported by `kiste sync`; filters "in game", "left the game", "never in game" ([ADR 0023](decisions/0023-in-game.md)). Every repo that uses assets from Kiste reports under its own name (the consumer) for every project it has files from; there is one list per project and consumer, and an asset is in the game as long as any consumer reports it. The web UI shows the consumer before the path, the project settings list the consumers, and a project admin can sign one off ([ADR 0026](decisions/0026-consumers-per-project.md)). What is never in the game but still needed (website, store page, social media) is marked "Needed for <purpose>", appears under "Needed" on the project page and is protected like an asset in the game ([ADR 0028](decisions/0028-needed-for.md)).
- Not planned: branching and merging.

### 4.3 Candidate sets
- F-20 (done) An agent creates a set and uploads N candidates, each with its own provenance (seed, prompt).
- F-21 (done) Grid view ("contact sheet") with a large single view and keyboard control (next/previous, Take, Keep, Looks good, None fits); the agent's favorite, the pick and kept candidates are marked ([ADR 0020](decisions/0020-choice-with-agent-favorite.md)). The set page is linked from its target asset; there is no per-project list of sets ([ADR 0025](decisions/0025-cast-and-pass.md)).
- F-22 (done) The pick becomes the new current version of the target (in a raw set the agent builds it); more candidates can be kept as new assets of their own. Provenance is preserved. "Looks good" does not change the current version; "Take" makes a candidate's version the current one. Every human `picked` decision approves the picked version in the target (`approved`); in a raw set only if the request names the version the human looked at, otherwise 409 `version_changed` ([ADR 0025](decisions/0025-cast-and-pass.md)). Every decision can be undone without a trace for 5 seconds ([ADR 0020](decisions/0020-choice-with-agent-favorite.md), [ADR 0021](decisions/0021-inbox-only-for-questions.md)).
- F-23 (done) Comments on candidates as well.
- F-24 (dropped) Several people rate independently; replaced by the favorite and pick ([ADR 0020](decisions/0020-choice-with-agent-favorite.md)).
- F-25 (done) Agent favorite and decision: the agent marks its favorite (only with an agent token) and keeps working with the target without waiting. A human decides with "Looks good", "Take" or "None fits" (reasons and a note; the pick is rejected). If the human takes a candidate other than the favorite, the agent gets a thread "Picked: … instead of …"; "None fits" stays open for the agent until a follow-up set exists. A follow-up set inherits its predecessor's target. A set with a favorite does not appear in "Questions for you" (F-115). In a raw set the agent reports built versions (`set_built`); if a human takes a candidate that was not built, the agent gets a thread asking it to build a new version from it. The "Picked …" thread always hangs on the picked candidate ([ADR 0021](decisions/0021-inbox-only-for-questions.md)). "Looks good" and "Take" approve the picked version (F-22); the same four verdicts (Looks good, Take, None fits, Comment) exist on a cast row and in the pass (F-116, F-117).
- F-26 (dropped) A "finale" step; the candidates stand side by side in one view instead ([ADR 0020](decisions/0020-choice-with-agent-favorite.md)).
- F-27 (done) An asset's page shows its runs (active sets with this target) with links; the run that produced the current version comes first ([ADR 0021](decisions/0021-inbox-only-for-questions.md)). Candidate sets have no rows of their own in the cast (F-116); they appear as runs of their target. A set without a target has a row only while it waits for a human ([ADR 0025](decisions/0025-cast-and-pass.md)).

### 4.4 Viewers
- F-30 (done) Images (PNG, JPG, WebP, GIF, SVG): zoom, 1:1 pixel view, transparency checkerboard, metadata panel.
- F-31 (done) 3D (`.glb`/`.gltf`): orbit camera, lighting presets, wireframe, polycount, bounding box in meters, turntable.
- F-32 (done) Text, Markdown, JSON, YAML and Godot `.tscn`/`.tres` with syntax highlighting.
- F-33 (done) Fallback: file info and download.
- F-34 (done) Video (MP4, WebM, whatever the browser plays): player, frame steps, loop, poster. The poster is the version's thumbnail, which today only exists if the uploader supplied it (a server-side poster needs F-83).
- F-35 (done) Audio (WAV, OGG, MP3, FLAC): waveform (computed in the browser), loop, volume.
- F-36 (partial) `.blend` through a supplied `preview-glb` rendition; OBJ (with MTL) and STL directly in the viewer, with up axis and unit from `metadata.model`. Missing: FBX, and `.blend` previews without a supplied rendition (F-84).
- F-37 (open) PDF.
- F-38 (partial) Sprite sheets play as a flipbook from `metadata.spritesheet` in the viewer, the contact sheet and the library. Missing: textures on a test sphere.

### 4.5 Search and discovery
- F-40 (done) Tags (also hierarchical, for example `style/lowpoly`) with suggestions while typing.
- F-41 (done) Filters: project, type, status, tag, creator (person or agent), time range, "has open comments", in game, deletion suggested.
- F-42 (done) Full-text search over name, description, tags, prompts (from metadata and provenance) and comments. Other free metadata is not indexed.
- F-43 (done) Sort by relevance, creation date, upload of the current version, last change, name, and "approved first".
- F-44 (open) Saved searches.
- F-45 (open) Similarity search with image embeddings ("similar assets"), also for agents.
- F-46 (done) Search by need: words may match partially (OR) with ranking and the sort "approved first"; the API default stays AND. The same in CLI and MCP, plus tags and description set by agents on creation ([ADR 0012](decisions/0012-web-ui-workshop-and-library.md)).
- F-47 (done) Selection in the library: preview (Quick Look), copy the reference `project/asset`, agent view (the equivalent `kiste search` command). "Nothing suitable?" produces a brief to copy for an agent; Kiste starts nothing and assigns nothing ([ADR 0012](decisions/0012-web-ui-workshop-and-library.md)).

### 4.6 Feedback and review
- F-50 (done) Comments per version as threads, Markdown, @mentions.
- F-51 (done) Comment state open/resolved; resolved by a person or an agent (with a reference to the version that fixes it).
- F-52 (done) Approve and reject as separate actions with an optional reason. Only humans do this; an agent never changes the status of an approved or rejected version (403 `agent_status_forbidden`; [ADR 0008](decisions/0008-api-tokens-scopes-and-project-restriction.md), [ADR 0025](decisions/0025-cast-and-pass.md)).
- F-53 (partial) Anchored comments ([ADR 0013](decisions/0013-anchored-comments.md)): point on images, spot on 3D models (position, node, camera), lines in text, time range in audio and video. The anchor belongs to the version; agents read it with pixels, times, lines and node names. Missing: the web UI can neither place nor show time anchors yet (they work through API, CLI and MCP).
- F-54 (partial) Notifications in the web UI (mention, new feedback, new version). Today only the derived lists on the Start page (F-115) and the count next to "Start" in the sidebar cover this.
- F-55 (open) Email and webhook notifications.

### 4.7 Agent access (API, CLI, MCP)
- F-60 (done) REST API with an OpenAPI specification as the only interface; the web UI, CLI and MCP use it as well.
- F-61 (done) Upload and download of large files through presigned URLs and streaming, not through JSON or Base64.
- F-62 (done) CLI `kiste`: `login`, `whoami`, `project create`, `push`, `pull`, `init`, `sync`, `search`, `show`, `update`, `status`, `suggest-delete`, `needed`, `comment`, `feedback`, `set create|add|built|favorite|promote`; `set create --target`, `set promote` only as a new asset ([ADR 0020](decisions/0020-choice-with-agent-favorite.md)); `set create --raw` and `set built` for raw sets ([ADR 0021](decisions/0021-inbox-only-for-questions.md)). Output is human-readable or `--json`.
- F-63 (done) MCP server (Streamable HTTP, token auth) with 21 tools: `search_assets`, `get_asset`, `list_versions`, `create_project`, `create_asset`, `update_asset`, `upload_version` (returns an upload URL, takes `renditions`), `get_download_url`, `create_candidate_set` (with `target`, `derivedFrom` and `raw`), `set_favorite`, `set_built`, `upload_rendition`, `add_rendition`, `add_candidates`, `list_open_feedback`, `list_comments`, `add_comment`, `resolve_comment`, `suggest_deletion`, `set_needed`, `set_status`. Every tool description names the scopes and the minimum role it needs.
- F-64 (done) `list_open_feedback` is the central entry point for agents: all open comments and rejections on versions and candidates the agent uploaded, open comments that @mention it, and the decision on its sets (`decision`, [ADR 0020](decisions/0020-choice-with-agent-favorite.md)). A rejection stays open until the asset has a newer version.
- F-65 (open) Webhooks (for example "comment created") so that agent runs can be triggered.
- F-66 (open) CLI option `push --render` that creates Blender previews locally.
- F-67 (open) Asset requests: agents and humans record which assets a project still needs; an agent claims a request for a limited time and delivers an asset or a candidate set, and the human's decision on it completes the request ([#96](https://github.com/quirkfish/kiste/issues/96)).

### 4.8 Users and permissions
- F-70 (done) Local user accounts with a password; the first user becomes admin (setup page, needs the setup code from the server, [ADR 0038](decisions/0038-setup-and-connecting-an-agent.md)).
- F-71 (done) More accounts only by invitation from a global admin: a one-time link (256 bits, only the hash is stored), valid 1, 7 or 30 days (default 7), never with admin rights, optionally with project memberships right away. The invitee picks a handle on acceptance (reserved ones like `admin` or `all` are blocked; a collision does not burn the link); the handle is immutable afterwards. Password reset by an admin is also a one-time reset link instead of email, valid 1 to 168 hours (default 24), optionally revoking the account's tokens. The link's token sits in the URL fragment and only reaches the server in the body of a `POST`; unknown, used, expired and revoked links answer the same. New passwords have 12 to 1000 characters (existing shorter ones stay valid). The old password stays valid until the link is redeemed; redeeming ends all sessions of the account. Agents are never invited and have no reset link. The last admin cannot be deactivated or demoted, and nobody deactivates or demotes themselves; the admin token remains the fallback (it can issue a reset link). Deactivating ends the person's sessions and revokes open reset links ([ADR 0017](decisions/0017-accounts-invitation-and-reset.md)).
- F-72 (done) Roles per project, each including the ones below: viewer (see), commenter (comment, resolve threads), editor (upload, change, decide sets and keep candidates, **approve and reject**, create guest links and revoke their own, F-76), project admin (change and archive the project, manage members, moderate others' comments, revoke others' guest links, move an asset out of the project; in the target project editor is enough). Only global admins change a project's slug. Project admins can only add humans from their own projects, because only those are visible to them; new people are added by a global admin, and only global admins invite. The global admin can do everything, including creating projects, accounts and agents; otherwise only agent tokens without a project restriction create projects ([ADR 0020](decisions/0020-choice-with-agent-favorite.md)). A human without a membership sees nothing. What someone may not see answers like something unknown (404); visible but with too small a role: 403 `insufficient_role`. Role changes apply at once. The last project admin of a project is protected (409 `last_project_admin`). Agents have no membership; their token limits them (scopes, projects; empty means all). Personal tokens of humans act as the intersection of token and role, at most as editor (project management, members, moderation and guest links only with a session). Humans see other humans only from shared projects (and themselves); agents are visible to everyone; only global admins see when an agent was last active. "Questions for you" (F-115) shows sets without a decision and without a favorite only from projects where one is editor; mentions and reported fixes come from all visible projects ([ADR 0016](decisions/0016-project-roles-and-membership.md), [ADR 0021](decisions/0021-inbox-only-for-questions.md)).
- F-73 (done) Agents as identities of their own (service accounts) with API tokens: scopes (read, write, comment), project restriction, expiry date, revocable, last use visible.
- F-74 (done) Personal tokens for humans (CLI, MCP); approving, rejecting and deciding sets with a token needs the extra scope `verdict`, which agent tokens never have ([ADR 0008](decisions/0008-api-tokens-scopes-and-project-restriction.md)).
- F-75 (done) Audit log (who uploaded, downloaded, approved, deleted what). An append-only table with the actor (handle, token prefix and target as a snapshot), the action, the project and small details without free text; the row is written in the transaction of the change, and retries with an `Idempotency-Key` do not count twice. File downloads (`file.downloaded`) and issued download URLs (`download_url.issued`) are recorded, both condensed per actor, file and 10 minutes, and fail-open (an error while writing does not abort a download); `GET /blobs/{sha256}` (thumbnails, renditions, 3D preview) is not: a named gap. No IP, no user agent. Failed attempts (login, 403, signature) only go to the server log; the database only records `login.locked` for existing users, condensed per handle and day. Retention: events unlimited, accesses (downloads, download URLs, `login.locked`) 90 days, configurable with `KISTE_AUDIT_RETENTION_DAYS` (0 = unlimited) and `KISTE_AUDIT_ACCESS_RETENTION_DAYS` (default 90); no backfill. Only the global admin (and the admin token) reads the log, never an API token ([ADR 0018](decisions/0018-audit-log.md)).
- F-76 (done) Guest link instead of "share link" ("approved" is a status, F-52). A public link without an account to **one** asset in **one frozen version** (never "always current"), view only (no comments, no guest comments). Mandatory expiry (default 7, at most 90 days), revocable at once; only the hash is stored, the link is shown once, and unknown, expired and revoked links answer the same. The token is in the path (`/s/<token>`); the request log redacts it, every request re-checks the link, and responses ask search engines not to index. The guest sees name, type, version number, main file and renditions, plus image and model dimensions; never prompts, provenance, workflow, users, project name, comments or SHA-256. Files come through dedicated guest routes, never through `/blobs/{sha256}`: only the main file, the renditions `thumb-1024` and `preview-glb`, and for a `.gltf` main file its extra files. Creating and revoking: a session with role editor or above, never a token, not even the admin token (it reaches guest links only by deactivating their creator); project admins and global admins also revoke others' links. The link is bound to its active creator with a role (editor in the asset's current project, or global admin; fail closed): archiving the asset or project, or losing the role (also by moving the asset), suspends it (404; it comes back when unarchived or when the role returns, unless it expired or was revoked); deactivating the creator revokes their active guest links. No extending (create a new one, revoke the old one) and no global list of all links; guest requests are not in the audit log, the only trace is "last opened" on the link. Collections as targets only once boards exist ([ADR 0019](decisions/0019-guest-links.md)).
- F-77 (open) OIDC login (Authentik, Keycloak, GitHub, Google).
- F-78 (done) Setup without technical knowledge, two ways: an AI agent installs Kiste, connects itself and hands over a link for the first account ([agent-setup.md](agent-setup.md)); or by hand with three commands and "Connect agent" on the start page, which creates agent and token and shows one text to paste into the agent. No address has to be configured in a home network ([ADR 0038](decisions/0038-setup-and-connecting-an-agent.md)).

### 4.9 Preview pipeline
- F-80 (done) Job queue in the server (in the database, no extra service) for derived files.
- F-81 (done) Image thumbnails in several sizes (`thumb-256`, `thumb-1024`).
- F-82 (done) Renditions supplied by the uploader (thumbnail, `.glb` preview) are taken over and win over generated ones.
- F-83 (open) Video posters and transcoding (ffmpeg) and server-side audio waveforms. Waveforms are drawn in the browser today (F-35).
- F-84 (open) Optional Blender worker (own container, own compose profile): `.blend` → `.glb` + thumbnail + turntable; autoexec off, isolated, Blender version configurable; reports version conflicts clearly.
- F-85 (partial) Regenerate renditions: per version (`POST /assets/{id}/versions/{n}/renditions/regenerate`; supplied renditions stay). Missing: for all assets of a type at once.

### 4.10 Storage
- F-90 (done) Storage abstraction with a "local file system" backend.
- F-91 (open) "S3-compatible" backend (MinIO, Garage, Cloudflare R2, AWS and others) including presigned uploads and downloads.
- F-92 (done) Files are stored in a predictable layout (`blobs/ab/cd/<sha256>`); the database and the storage together form a complete backup.
- F-93 (open) Export of a project as a folder structure with readable file names plus metadata JSON.
- F-94 (done) Trash with a deadline (`KISTE_TRASH_DAYS`, default 30); permanent deletion removes blobs nothing refers to any more. Only humans with role editor or above move assets to the trash (with a session); project admins delete permanently before the deadline; agents only suggest deletion; assets in the game and needed assets (F-15) are protected ([ADR 0024](decisions/0024-trash-and-deletion-suggestions.md), [ADR 0028](decisions/0028-needed-for.md)). The project page cleans up "Left the game" and "Never in game" at once; an asset's runs go to the trash with it and come back with it ([ADR 0027](decisions/0027-cleanup-per-state.md)).

### 4.11 Deployment and operations
- F-100 (done) One Docker image; `docker-compose.yml` as the standard installation.
- F-101 (partial) Default: SQLite plus the local file system, no other services needed. Missing: the optional Postgres backend.
- F-102 (done) Configuration through environment variables with sensible defaults.
- F-103 (done) Database migrations run automatically on start.
- F-104 (done) Health endpoint (`GET /api/v1/health`, also used by the image's `HEALTHCHECK`) and structured logs (JSON via pino).
- F-105 (open) Backup command (`kiste backup`). A manual procedure is documented in [features.md](features.md#backups).
- F-106 (open) Helm chart; single binary without Docker.
- F-107 (done) Docker image for `linux/arm64` next to `linux/amd64`.

### 4.12 Web UI in general
- F-110 (done) Responsive: viewing, commenting and approving work on a phone, including the account, admin and project settings pages ([ADR 0015](decisions/0015-phone-layout.md)).
- F-111 (done) Light and dark mode.
- F-112 (done) UI in German and English (i18n from the start).
- F-113 (done) Keyboard shortcuts for review views, including the pass: Space plays, `B` "Before" (the current version), `1`–`9` candidate, `↵` Looks good or "Take #n", `X` None fits, `C` comment, `←`/`→` browse, `Esc` back (F-117, [ADR 0025](decisions/0025-cast-and-pass.md)).
- F-114 (partial) Activity feed per project ("what is new since my last visit?"). The cast answers this per asset and person ("new since your last pass", stored as `project_seen`); a feed of events is still open.
- F-115 (done) Two lists on the Start page (F-118), derived from status, decisions on sets, threads and mentions, without assignment and without due dates ([ADR 0012](decisions/0012-web-ui-workshop-and-library.md)). **"Questions for you"** shows only questions: sets without a decision and without a favorite that are not superseded, mentions, and reported fixes ([ADR 0020](decisions/0020-choice-with-agent-favorite.md), [ADR 0021](decisions/0021-inbox-only-for-questions.md)), grouped by project; each entry links to the asset or set page, where the decision happens. Its count shows next to "Start" in the sidebar while it is above 0. **"With agents"** shows open threads, rejections and "None fits", without a count in the sidebar. An asset is never in both lists. What an agent submitted for review appears in the project's cast (F-116). The API endpoints are `GET /inbox` and `GET /inbox/counts` (views `me` and `agents`).
- F-116 (done) Cast: the project page `/p/<project>` shows every asset of the project exactly once, in one of these states (in this order): **Waiting for you**, **New**, **In game**, **Needed**, **Left the game**, **Never in game** (switches with counts, only the first highlighted). A row shows the preview, name, path in the game, one sentence on its state and the verdicts; expanded it shows versions, the run of the current version with its candidates, and the run's note. Rows are grouped by folder in the game or by type, newest change first. Without a sync (`kiste sync` never reported) the three game states are replaced by "Inventory" and a hint. The cast does not show "draft" and "in review", but it does show "confirmed" and "rejected". **New** means: not judged, and changed since the viewer's last pass (`project_seen`, `PUT /projects/{project}/seen`); an unbuilt pick by a human counts as a verdict, and an asset without a version is never new; "Mark … in the project as seen" sets the mark for the whole project. In "New" and for reported fixes, a row shows "Looks good" and "None fits" on hover or focus (always on a phone); in the other states the verdicts are in the expanded row; a "…" menu holds Comment, "Needed for …" and History. Besides the list there is a grid, the default for images, 3D and video; the browser remembers list or grid per type filter. In "New", "Start pass · n" sticks to the bottom edge. The sidebar shows Start, Library and the active projects with assets in their color, each with a quiet "n new", plus "n empty projects" ([ADR 0025](decisions/0025-cast-and-pass.md), [ADR 0029](decisions/0029-ui-kasten-with-stage.md)). The library with a project filter is at `/library?project=<project>`.
- F-117 (done) Pass: `/p/<project>/pass` goes through the assets in state "New" one by one, with the large view for the type (audio plays at once), the variants ("Before", candidates of the current version's run), the verdicts (F-25, keys in F-113) and at the end a summary with "Mark the rest as seen". The end can be reached at any time (`→` after the last asset, "End pass"), also with unjudged assets ([ADR 0025](decisions/0025-cast-and-pass.md)). With a phone layout (F-110).
- F-118 (done) Start: the start page `/` shows the project wall, one tile per active project with assets, in the project color (crate, name, description, **inventory strip** with one cell per asset in the color of its state, proportional from 400 assets on, legend, "Start pass · n" or "Open"), sorted by the number of new assets, then by size. Projects without assets are in an "Empty" row, followed by "New project" (global admins). Next to the wall are "Questions for you" and "With agents" (F-115); below it, collapsed, "Archived (n)" with "Restore" for project admins; the header has a search field that jumps to the library on ↵. The **project color** is one of ten colors from a fixed palette (text on it ≥ 4.5:1); a new project gets the next free one, and project admins change it in the project settings. Counts come from one query for all projects (`GET /cast/counts`). F-110 (phone: one column) and F-111 apply here too ([ADR 0029](decisions/0029-ui-kasten-with-stage.md)).

## 5. Non-functional requirements

- N-1 (done) Simplicity: installation in under 5 minutes with `docker compose up`.
- N-2 (unverified) Runs on a home NAS: basic operation with 1 CPU core and 512 MB RAM (without the Blender worker). Not measured systematically.
- N-3 (partial) Response times: list and search pages under 300 ms with 100,000 versions. Load tests cover the cast, the Start counts and access checks; other lists are not measured.
- N-4 (done) Security: passwords with Argon2id; tokens stored only as hashes (API tokens as well as invitation, reset and guest link tokens); CSRF protection (origin check, also on public `POST` routes such as login and accepting an invitation or reset link); uploaded files are never executed on the server; Content Security Policy for viewers (especially SVG and HTML). A security review of the whole code before publication (2026-12-14, six areas) found no way past authentication or project boundaries; its findings are fixed or recorded as decisions in the ADRs. An external audit has not been done.
- N-5 (done) Data sovereignty: no telemetry; no external services needed. The web UI loads nothing from foreign hosts; its fonts are self-hosted (Bricolage Grotesque, Hanken Grotesk, JetBrains Mono, all OFL-1.1).
- N-6 (done) API stability: versioned API (`/api/v1`); the OpenAPI specification is the source of the generated client.
- N-7 (done) Testability: unit and integration tests (Vitest), end-to-end tests for the main flows (Playwright). CI runs both on GitHub-hosted runners for every pull request, including pull requests from forks.
- N-8 (done) AI-friendly development: clear module boundaries, `AGENTS.md` with rules (`CLAUDE.md` points there), ADRs.
- N-9 (done) License hygiene: only dependencies with an OSI license that fits the project license (AGPL-3.0); dependencies, fonts and test fixtures were checked before publication. The web app and the CLI bundle carry the notices of everything they bundle ([ADR 0030](decisions/0030-license.md)).

## 6. Architecture (details in [ADR 0001](decisions/0001-tech-stack.md))

- **Monorepo** with pnpm workspaces:
  - `apps/server` – HTTP API, auth, job queue, MCP endpoint; serves the built web app and the CLI bundle
  - `apps/web` – web UI
  - `packages/api` – OpenAPI specification and generated TypeScript client (MIT)
  - `packages/cli` – the `kiste` CLI
  - `packages/core` – domain logic, database schema and migrations, storage, jobs
- **Server**: Node.js 24 runs TypeScript directly ([ADR 0002](decisions/0002-typescript-without-build.md)); Hono; Drizzle ORM on SQLite (better-sqlite3); Zod for validation and OpenAPI generation; tus for resumable uploads.
- **Web**: React and Vite, TanStack Router and Query, Tailwind and shadcn/ui (Radix); `react-three-fiber` for 3D; Shiki for syntax highlighting.
- **MCP**: the official TypeScript SDK, Streamable HTTP transport, inside the server process.
- **Search**: SQLite FTS5.

## 7. Out of scope

- No Git-like branching or merging of assets.
- No editing of assets in the browser (no image or 3D editor).
- No real-time collaboration (live cursors and the like).
- No DCC plugins (Blender add-on, Godot plugin) for now; candidates for later.
- No task management; issue trackers stay responsible for that. "Questions for you" and "With agents" on the Start page (F-115) are derived views on status, decisions on candidate sets and comments: they assign nothing and know no due dates. Asset requests (F-67) stay within this line: one missing asset each, without assignees among humans, due dates or priorities.

## 8. Roadmap

Still open, roughly in this order:

- **Media and storage**: S3-compatible storage (F-91); audio and video completed: time anchors in the web UI (F-53), posters and transcoding via ffmpeg (F-83); the optional Blender worker for `.blend` previews (F-84, F-66).
- **Accessibility review** of the web UI.

Later ideas: asset requests (F-67, [#96](https://github.com/quirkfish/kiste/issues/96); only if users ask for them), collections/boards, saved searches (F-44), similarity search (F-45), notifications and webhooks (F-54, F-55, F-65), OIDC (F-77), Postgres (F-101), project export and a backup command (F-93, F-105), PDF viewer (F-37), FBX (F-36).

## 9. Open questions

1. Guest comments (without an account): not for now. An anonymous text would reach agents with write access through `list_open_feedback` (prompt injection); outside commenters get an invitation with the commenter role. To be re-evaluated now that invitations exist ([ADR 0019](decisions/0019-guest-links.md)).
2. Guest links: collections/boards as targets (only once boards exist), and whether the admin token should be able to revoke guest links directly (today only by deactivating the creator).
3. The admin token has no lockout after failed attempts ([ADR 0017](decisions/0017-accounts-invitation-and-reset.md)); the docs recommend at least 32 random characters. Does it need a lockout, or rotation without a restart?
