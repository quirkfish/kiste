# ADR 0019: Guest links

- Status: accepted
- Date: 2026-10-20
- Amended by [ADR 0024](0024-trash-and-deletion-suggestions.md): a trashed asset is archived, so its guest links are suspended; purging the asset deletes its guest links.
- Amended by [ADR 0034](0034-model-thumbnails-from-the-viewer.md): thumbnails the 3D viewer made are frozen with the supplied renditions.
- Amended by [ADR 0038](0038-setup-and-connecting-an-agent.md): without `KISTE_PUBLIC_URL`, the link carries the address its creator has Kiste open at.

## Context

F-76 asks for public, expiring links that let someone without an account view an asset. Comments by guests were considered and rejected (see "Rejected").

What Kiste already had and what it lacked:

- **Reusable:** `serveBlob` (`apps/server/src/download.ts`) with range requests, ETag, CSP `sandbox`, `nosniff` and active types served as attachments; storing only the SHA-256 of a secret, as for API tokens (N-4, [ADR 0008](0008-api-tokens-scopes-and-project-restriction.md)); `public` routes in `ROUTE_ACCESS`; renditions.
- **Not usable:** the HMAC download URLs ([ADR 0009](0009-presigned-urls.md)) last 15 minutes, have no database row and therefore no per-link revocation, and carry their signature in the query. A query is lost with relative addresses: three.js derives a glTF's base from the URL up to the last `/`, so a `?sig=` would be missing on every external buffer and texture. `GET /blobs/{sha256}` requires a login but checks no project. The internal DTOs (`AssetSchema`, `VersionSchema`) carry project ID and slug, description, note, provenance (prompt, seed, for ComfyUI the whole workflow), creator and file hashes.
- **Traps:** a version is not fully immutable: its files are, but `updateVersion` replaces note and `metadata`, and renditions can be regenerated. The uploader chooses kind and role of renditions and files freely. `moveAsset` changes the project. The request log writes the path. A guest is none of the `Actor` kinds (`admin`, `session`, `token`).
- **Missing:** collections (boards) exist only as a term in the requirements. There is no general rate limit and no client IP.

With project roles ([ADR 0016](0016-project-roles-and-membership.md)), whoever creates a link publishes to the outside, and the link must not outlive its creator's rights.

## Decision

### Scope

| Question | Decision |
|---|---|
| Target | **One asset** of kind `asset`. A candidate set gives 422 `invalid` (sets have no meaningful current version, [ADR 0006](0006-candidate-sets-as-special-assets.md)). |
| Version | **Frozen:** the link shows the version chosen at creation (default: the current one). It follows neither `make-current` nor new versions. No "always current". |
| Rights | **View only:** the main file, certain renditions and the dimensions of this one version (see "Guest view"). No comments, status, other versions or comment threads. This is no copy protection: whoever sees a file in the viewer has its bytes, and the guest page offers the main file for download. |
| Expiry | **Required:** 1 to 90 days, default 7. There is no "never". |
| Storage | Only the token's SHA-256. The link appears **once**, in the response of `POST /share-links`. |
| Guest comments | **No.** Whoever should comment from outside gets an invitation with the commenter role (F-71, F-72). |
| Collections | **No.** `asset_id` and `version_id` are real foreign keys, not a polymorphic `target_id`; a board as target would later be an extra nullable column with a `CHECK`. |
| Name | **Guest link** in the UI and docs, not "approval link": "approved" is a status (F-52). |

### Table `share_links`

| Column | Type | Meaning |
|---|---|---|
| `id` | text, PK | UUIDv7, for list and revocation |
| `token_sha256` | text, NOT NULL, **UNIQUE** | SHA-256 of the token (hex); the token itself is stored nowhere |
| `asset_id` | text, NOT NULL, FK `assets` | only `kind = asset` |
| `version_id` | text, NOT NULL, FK `versions` | the frozen version; must belong to `asset_id` (checked again on every resolution) |
| `label` | text, NOT NULL, default `''` | private note of the creator, at most 100 characters; **never** shown to guests |
| `asset_name`, `asset_type` | text, NOT NULL | name and type of the asset when the link was created; the guest view shows these, not the live ones (#22) |
| `renditions` | JSON, NOT NULL | the supplied renditions of the allowed kinds when the link was created, `{"<kind>": {"sha256", "mime"}}`; a rendition supplied later never reaches guests (#22) |
| `created_by` | text, NOT NULL, FK `users` | always a human with a session |
| `expires_at` | integer (ms), NOT NULL | required |
| `revoked_at`, `revoked_by` | integer (ms), text FK `users`, NULL | once set, the link is invalid immediately and for good; `revoked_by` is empty only when the admin token disabled the creator and thereby revoked the link |
| `last_accessed_at` | integer (ms), NULL | written at most once a minute (N-2, like `api_tokens.last_used_at`); only `GET /api/v1/shared/{token}` with a valid link writes it, not files, the page shell or invalid links |
| `created_at` | integer (ms), NOT NULL | |

Indexes: `UNIQUE(token_sha256)` and `share_links_asset (asset_id, created_at)` for the list. No columns in advance (no guest comments, password or access counter).

### Token

32 random bytes (`crypto.randomBytes`) as base64url: 43 characters, 256 bits, no prefix, created with `newSecret` and hashed with `hashSecret` (`packages/core/src/secrets.ts`, shared with invitation and reset links, [ADR 0017](0017-accounts-invitation-and-reset.md)). Lookup goes through the unique index, and the hit is compared in constant time (`timingSafeEqual`). No Argon2: 256 random bits need no slow hash. The link is `<KISTE_PUBLIC_URL>/s/<token>`.

### Management: session only, never a token

| Route | `ROUTE_ACCESS` | Purpose |
|---|---|---|
| `POST /api/v1/share-links` | `noToken`, scope `write`, project from the handler | body `{ assetId, version?, expiresInDays?, label? }`; 201 `{ id, url, label, version, expiresAt, createdAt }`, the token appears only in `url` |
| `GET /api/v1/assets/{id}/share-links` | `noToken`, scope `read` with role editor, project from the path | all links of the asset, newest first, including expired, revoked and suspended ones, never the token; per link `id`, `label`, `version`, `createdBy`, `createdAt`, `expiresAt`, `revokedAt`, `revokedBy`, `lastAccessedAt`, `state` |
| `POST /api/v1/share-links/{id}/revoke` | `noToken`, scope `write`, project from the link's row | sets `revoked_at` and `revoked_by`; takes effect with the next request; revoking again changes nothing (200 with the current state) |

- **No tokens:** every API token gets 403 `token_not_allowed`, the admin token 403 `forbidden` (`sessionOnly`), on all three routes. Publishing to the outside is a human decision, not one for an agent or script; and a link would outlive the revocation of a lost token. There is no dedicated scope.
- **The admin token is excluded** although it may otherwise do everything that needs no user ([ADR 0016](0016-project-roles-and-membership.md)): when creating, `created_by` would be empty; list and revoke follow the same rule. The admin token reaches guest links **only by disabling the creator** (see "Binding to the creator").
- **Roles:** creating and listing need at least editor in the asset's project. Viewer and commenter get 403 `insufficient_role`; whoever may not see the asset gets 404. `POST /share-links` (asset in the body) and revoke (project from the link) check 404 first, then 403, after validation; an unknown or foreign link is 404. Revoking is allowed for the creator (while still editor), project admins of the asset's current project and global admins. Another editor sees the links in the list but gets 403 `insufficient_role` when revoking.
- **`state`** in the list: `revoked`, `expired`, `suspended` or `active`, in this order. `suspended` means valid in time and not revoked, but the guest would get 404 because the binding is broken. `resolveShareLink` and `state` come from the same check (`stateOf`) and cannot disagree.
- **Creating:** `version` is the version number (default: current; an asset without version gives 422 `invalid`, an unknown number 404). `expiresInDays` is an integer from 1 to 90 (default 7; outside 400 `validation_failed`); the UI offers 1, 7, 30 and 90. `label` is trimmed, at most 100 characters. An archived asset or project gives 409 `conflict`. **No `Idempotency-Key`:** [ADR 0011](0011-idempotency-and-robustness.md) stores the response, which would contain the token in plain text. If the response is lost, the link is in the list, gets revoked and created anew. There is no route to change expiry or label.
- **Domain logic** is in `packages/core/src/db/share-links.ts` (`createShareLink`, `revokeShareLink`, `revokeShareLinksOf`, `listShareLinks`, `resolveShareLink`, `touchShareLink` and the guest-view functions); the routes are thin. Creating and revoking write `share_link.created` and `share_link.revoked` in the same transaction ([ADR 0018](0018-audit-log.md)), never with token or label.

### Guest routes: public, with their own check

| Route | Purpose |
|---|---|
| `GET /api/v1/shared/{token}` | whitelist DTO `SharedAsset` (below); writes `last_accessed_at` |
| `GET /api/v1/shared/{token}/files/{path}` | an allowed file of the version by path via `serveBlob`; `path` may contain `/` |
| `GET /api/v1/shared/{token}/renditions/{kind}` | an allowed rendition of the version by kind, **never by SHA-256** |

All three are `public` in `ROUTE_ACCESS`; `HEAD` follows `GET`. They **never** go through `/blobs/{sha256}`, not even for thumbnails.

- **The guest is not an `Actor`.** The guest router never reads `c.get("actor")`; its authorisation comes only from the link row. A logged-in person opening a guest link sees the same guest view. An invalid bearer token sent along gives 401 as everywhere; a cookie plays no role.
- **The client names only the token and a path or kind.** Asset and version come from the row, so internal routes with foreign IDs are no detour.
- **`resolveShareLink(db, token, now)`** runs on every request, one indexed query, no cache. The link is valid only if **all** of these hold:
  1. `revoked_at IS NULL` and `expires_at > now` (`expires_at = now` counts as expired);
  2. the creator is an active human (`kind = 'human'`, not disabled) **and** is global admin or at least editor in the asset's **current** project, resolved for the stored creator rather than the request's actor (like the issuer of presigned URLs, [ADR 0009](0009-presigned-urls.md)). Fail closed: if the role cannot be determined, the link is invalid;
  3. neither the asset nor its project is archived (this includes trashed assets);
  4. `version_id` belongs to `asset_id`, and the asset has `kind = asset`.
- **One answer for everything invalid:** 404 `not_found` "This link is not valid (any more)", the same for unknown, expired, revoked and broken binding (no oracle), with the same body and headers, also for a malformed or 10,000-character token (never 400). An invalid link is marked suspicious and logged at `warn` without the token, and never writes a database row ([ADR 0018](0018-audit-log.md)). A file or kind that does not exist in the version or is not allowed for guests gives 404 "File not found", the same for both cases, and only to holders of a valid link. Error messages never contain the token.

### Binding to the creator

- **Disabling revokes for good.** When a human is disabled ([ADR 0017](0017-accounts-invitation-and-reset.md)), the same transaction revokes all their links with `revoked_at IS NULL AND expires_at > now`, suspended ones included. `revoked_by` is the acting admin (empty for the admin token); each link gets a `share_link.revoked` audit row, and the number goes into `user.disabled` as `revokedShareLinks`. Re-enabling changes nothing: the links stay revoked, and the person creates new ones. If disabling fails (for example `last_admin`), no link changes. The "creator active" check in `resolveShareLink` remains as a second safeguard.
- **Losing the role, moving and archiving suspend the link.** If the creator loses the editor role in the current project (membership removed, downgraded, admin flag removed), if the asset is moved to a project where they are not editor, or if the asset or project is archived or trashed, the link answers 404 and shows as `suspended`, without any row changing. When the role returns, the asset is moved back or unarchived, the link works again, as long as it is neither expired nor revoked.
- **Why the difference:** someone disabled because of a leak and later re-enabled would otherwise bring back public links up to 90 days old, and there is no overall list in which to find them first. Role loss, moving and archiving have no single hook, and unarchiving should not destroy a link for no reason. Fail closed throughout: a public access without a responsible person is worse than a dead link.

### Guest view: whitelist DTO

`SharedAsset` is **built from scratch**, never derived from `AssetSchema` or `VersionSchema`, and is `.strict()`:

| Field | Content |
|---|---|
| `name`, `type` | name and type of the asset |
| `expiresAt` | expiry of the link |
| `version.number` | version number |
| `version.file` | main file: `path`, `size`, `mime` |
| `version.renditions[]` | `kind`, `size`, `mime`, only allowed kinds; shorter or `[]` while thumbnails are still being made |
| `version.image` | images only: `width`, `height` (two finite numbers greater than 0) |
| `version.model` | models only: `triangles`, `size` (bounding box edge lengths in metres), `fromPreview` (values come from `preview-glb`); for OBJ and STL also `up` and `unit`. Present when `triangles` or `size` is valid, and for every OBJ or STL |

**Never** included: IDs (link, asset, version, project), `ref`, `url`, slug, project name, description, tags, status, current version, comment counts, archive state and timestamps of the asset, note, creator and timestamps of the version, `metadata` other than the values above (in particular `auto.raw`), provenance, SHA-256 of files and renditions, rendition `source`, label, the link creator, names of other files, other versions, comments, status history. A new internal field reaches guests only if someone writes it into this DTO.

The core function `getSharedView` reads only the DTO's columns. From `metadata` it extracts exactly the needed leaves with `json_extract` and checks each value for type and finiteness, because `metadata.auto` can be overwritten freely. The version and its files are frozen, and so is the rest of what a guest sees (#22): when the link is created, the row stores the asset's name and type (`asset_name`, `asset_type`) and the **supplied** renditions of the allowed kinds by kind with SHA-256 and type (`renditions`). A later rename, retype or a rendition attached afterwards (`POST …/renditions`, e.g. by an agent) does not reach guests: publishing to the outside is a human decision, and the human decided on what existed then. Links that existed before migration 0039 took the state at migration time. Generated renditions (thumbnails the server makes from the frozen main file) and the dimensions are read on every request and can change; thumbnails may still be in the making when the link is created.

**The whitelist also applies to what is delivered.** The uploader names renditions and files freely; a `workflow.json` extra file or a rendition `prompt-txt` would otherwise be retrievable by every link holder, although prompts, provenance and workflow never go to guests. Therefore:

- **Renditions:** only `thumb-1024` and `preview-glb` (`SHARED_RENDITION_KINDS`). `thumb-256` is the library card; the guest page shows no cards. Adding a kind is one line in the constant and needs a reason.
- **Files:** always the main file. `extra` files only if the main file is a `.gltf`: only there do buffers and textures load relative to the URL. A `.glb` contains everything, other formats are shown via `preview-glb`. The DTO names only the main file; the guest reads the extras' paths from the glTF.
- Everything else is a 404 like an unknown file. Routes and DTO use only core functions that know this rule (`getSharedView`, `sharedFile`, `sharedRendition`); there is no second path to files and renditions.

Tests: a version with recognisable values in note, provenance, `metadata.auto.raw`, creator, project name and label; none may appear in the serialised response, and the fields are checked against the list. A second test adds an extra file `workflow.json` and renditions `thumb-256`, `workflow-json` and `prompt-txt`; none is retrievable and the DTO does not mention them.

### Delivery and headers

The link check runs before `serveBlob`, also for 304 and `HEAD`.

| Response | `Cache-Control` | Other headers |
|---|---|---|
| JSON of the guest routes, including their 404s | `private, no-store` | `X-Robots-Tag: noindex, nofollow` |
| Files and renditions | **`private, no-cache`** instead of `private, max-age=31536000, immutable` | as `serveBlob`: range, ETag `"<sha256>"`, 304, CSP `sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'`, `nosniff`, CORP `same-origin`, active types as attachment; plus `X-Robots-Tag: noindex, nofollow` |
| `/s` and `/s/<token>` (app shell) | as the shell (`no-cache`) | shell CSP ([ADR 0007](0007-csp-of-the-app-shell.md)), `nosniff`, `Referrer-Policy: same-origin`; plus `X-Robots-Tag: noindex, nofollow` |

- `serveBlob` has an optional `cacheControl` parameter; internal routes keep the default. Everything else stays in one place, so "user files never run as a document of this origin" is guaranteed there alone.
- A middleware of the guest router sets the headers, so they also appear on error responses and on `serveBlob` responses.
- With `no-cache` instead of `immutable`, every request passes the link check: a revocation takes effect with the next request, and 304 still works.
- No CORS: the server sends no CORS headers anywhere; CORP blocks embedding. The guest page runs on the app's origin.
- **Compatible with the shell CSP:** the guest page needs nothing that `APP_SHELL_CSP` forbids; everything comes from the own origin, with bundled scripts and no inline script. `frame-ancestors 'none'` applies, so the page cannot be embedded. The shell's `Referrer-Policy: same-origin` and `noopener noreferrer` on Markdown links ([ADR 0005](0005-text-viewer.md)) keep the token out of the `Referer` sent to other sites.

### Token in the path, redaction in the log

The token is in the path: `/s/<token>` and `/api/v1/shared/<token>/…`. The request log (`requestLog` in `apps/server/src/request-log.ts`) writes `path` through `redactedPath`, which replaces the token segment under `/s/` and `/api/v1/shared/` with `[redacted]` (`/api/v1/shared/[redacted]/files/a.png`), case-insensitively and also with repeated slashes. A test sends requests with valid and invalid tokens (200, 206, 304, 404, 416, `HEAD`, the shell) and checks the log lines. A link-preview bot that loads the shell without JavaScript triggers no API call. Reverse proxies log the path themselves; that is an operations matter and is documented.

### Web

- **Page `/s/$token`** (`apps/web/src/routes/s.$token.tsx`) lives **outside `_app`**, like `login.tsx` and `setup.tsx`, so it needs no login. No sidebar, uploads, shortcuts or pins. It shows name, type, version, the viewer, "valid until …" and a download of the main file, and it only requests `/api/v1/shared/<token>…`. Every 404 shows **one** error page "This link is not valid (any more)", without reason and without retry; a network error or 5xx shows a retry button. The page reloads on focus, so a link revoked meanwhile shows the error page. The token is stored nowhere else (not in `localStorage`, cookies, page text or cache keys). The page follows the phone layout rules ([ADR 0015](0015-phone-layout.md)); language comes from the browser, there is no guest setting.
- **`AssetSource`** gives the viewers file URLs, the glTF base and renditions instead of hard-wiring internal routes. One implementation is for logged-in users (internal routes and `/blobs/{sha256}`), one for guests (guest routes only, renditions from the DTO, no polling).
- **Dialog "Create guest link"** on the asset (version, validity 1/7/30/90 days, label), then the link once with "Copy", plus the list with revocation. The dialog says that guests see file names and can download the main file (for a `.gltf` main file also **every** extra file of the version, even unreferenced ones), and promises no copy protection. The UI warns when the link points to `localhost` or uses `http:`: the default `KISTE_PUBLIC_URL` is `http://localhost:<port>`, which is dead for guests, and `http` sends the token in clear text. It is a warning, not an error, because development and E2E run on `localhost`.

## Rejected

- **A link derived from a secret and the ID (HMAC) instead of a row:** revocation per link, expiry up to 90 days and `last_accessed_at` need a row. A derived link could be shown again any time, but rotating the presign key ([ADR 0009](0009-presigned-urls.md)) would invalidate all links, and the link could be derived from database and secret. Price of the row: the link exists in plain text only once; whoever loses it creates a new one.
- **Bundle link** (one link to several asset/version pairs, from the library's multi-select): two to three times the work, and once boards exist it would duplicate them. Boards as a target are a feature of their own.
- **Live link** ("always current", empty `version_id`): it would show every future version, including unreviewed and rejected ones; an agent could publish something unintentionally, and anchored comments ([ADR 0013](0013-anchored-comments.md)) would drift. A later opt-in needs a migration and a status rule.
- **Token in the query** (`?t=`): three.js loses it with relative addresses (see Context), and proxies usually log the query.
- **Token in the fragment** (`/s#<token>`): it would never reach server, log or `Referer`, but `<img>`, `<a download>` and the glTF loader send no `Authorization` header. Exchanging it for a short-lived cookie would be a second mechanism with its own state, for a problem that log redaction and `no-store` solve well enough. (For invitation and reset links, which are redeemed once by POST without sub-resources, the fragment is right, [ADR 0017](0017-accounts-invitation-and-reset.md).)
- **Guest comments**, even moderated:
  1. **Trust boundary to agents:** `list_open_feedback` is the agents' main entry point and counts everything "not by me" as feedback. An anonymous internet user would write text that an agent with write rights reads as an instruction; MCP output does not mark comments as untrusted.
  2. **`author = null` is taken:** it means "admin token" today; a guest would need a new field through API, MCP, CLI, web and OpenAPI.
  3. **Inbox and mentions:** no inbox reason for guest comments; mentions would have to be disabled for guests.
  4. **Abuse** without IP and CAPTCHA (N-5): limits only per link, moderation becomes team work, names are freely chosen and can impersonate.
  5. **Data protection:** guest names would be personal data without a way to inspect or delete them; Kiste stores nothing about outsiders so far.
  6. **Invitations solve it better:** an account with a name, revocation, mentions and audit (F-71, F-72).
- **Delivering all files and renditions of the version:** both are named freely by the uploader; a `workflow.json` or a `prompt-txt` rendition would be public. See "Guest view".
- **Archiving revokes for good** (like disabling): would need hooks in `setAssetArchived` and `setProjectArchived`, and unarchiving would require new links. Suspending is cheap, fails closed and needs no hook.
- **Links only suspended when the creator is disabled** (re-enabling revives them): see "Binding to the creator".
- **Guest as a fourth `Actor` kind:** it would spread into `actingUser`, `issuerOf`, `mayAccessProject` and idempotency; a router that never reads the actor cannot misuse it.
- **Guest files via `/blobs/{sha256}`:** that route checks no project; knowing a hash would become a capability. With the link row as the only source of asset and version, no path leads from a link to other files.
- **Creating, listing or revoking with an API token, a dedicated scope or the admin token:** see "Management".

## Consequences

- **New:** table `share_links`, six routes in `ROUTE_ACCESS` (three `noToken`, three `public`), DTO `SharedAsset`, the `cacheControl` option of `serveBlob`, `redactedPath`, `X-Robots-Tag` for `/s` and `/s/…`, `revokeShareLinksOf` called from `setUserDisabled`. No new error codes and no environment variables. There is no CLI command and no MCP tool for guest links; agents and tokens get 403 (`token_not_allowed`, the admin token `forbidden`), which `docs/agents.md` and the README state.
- **Tests:** `access.test.ts` lists exactly the public routes, including the three guest routes, and checks that neighbouring paths and other methods need a login; API tokens with any scope combination get 403 `token_not_allowed` on all three management routes, the admin token 403 `forbidden`. Plus the DTO field list with leak and delivery tests, log redaction, the headers for `/s/x`, the validity table of `resolveShareLink` and `state` (creator disabled, role removed, asset moved, archived, revival), revocation on disabling (all active links, count in `revokedShareLinks`, nothing on `last_admin`), and an E2E spec: a guest without login sees image, model and text; revocation; expiry; CSP guard; phone check.
- **Known gaps and prices:**
  - **Bandwidth:** a link to a large file can be loaded any number of times; there is no rate limit and no client IP, and N-2 is tight. Required expiry, revocation and disabling the creator mitigate it.
  - **No taking back:** what a guest has loaded or photographed. Passing a link on is inherent; there is no password per link.
  - **Proxy logs** contain the token (see above).
  - **File paths are visible:** `version.file.path` and the file name in `Content-Disposition`, because viewer and glTF need them. To hide internal names, rename before sharing (new version).
  - **Extras of a `.gltf`:** with a `.gltf` main file, **all** extra files of the version are retrievable if one knows the path, even those the glTF does not reference. Checking against `buffers[].uri` and `images[].uri` would mean parsing the file on every request. The create dialog says so.
  - **The admin token does not manage guest links:** it gets 403 `forbidden` on all three management routes. To stop a link without a session, disable its creator (the admin token may, [ADR 0017](0017-accounts-invitation-and-reset.md)); everything else needs a global admin with a session (if nobody has access any more, the admin token issues a reset link).
  - **ETag:** `"<sha256>"` contains the hash of a file the guest already has, as does the file name `<sha256>` in the `Content-Disposition` of an active rendition. Harmless as long as `/blobs/{sha256}` requires a login and a role ([ADR 0016](0016-project-roles-and-membership.md)); this must not be loosened.
  - **Guest accesses are not audited:** a guest is no actor, and every request would be a write on a public route. The only trace is `last_accessed_at` (last access, not how often). Creating and revoking, including revocation on disabling, are in the audit log ([ADR 0018](0018-audit-log.md)).
  - **No overall list** of all guest links: admins with a session find them on the asset; the audit log lists creation and revocation.
  - **No extending:** a new link replaces the old one, which the creator or a project admin revokes in the list; creating never revokes anything by itself.
  - **Suspended links revive:** unarchiving, moving the asset back or returning the role makes a link that is neither expired nor revoked valid again. To prevent that, revoke it first.
  - **Origin:** the guest page runs on the app's origin (a separate host for guests would contradict N-1). A logged-in person who opens a link runs the page with their cookie; the shell CSP and the `sandbox` of file responses protect them. The content comes from the team, not from guests.
  - **Deletion:** `share_links` has no cascade; purging an asset deletes its links explicitly ([ADR 0024](0024-trash-and-deletion-suggestions.md)).
