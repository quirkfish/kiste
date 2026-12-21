# ADR 0018: Audit log (F-75)

- Status: accepted
- Date: 2026-10-20
- Amended by [ADR 0020](0020-choice-with-agent-favorite.md): marking candidates and the outcome of a run are gone. No route writes `set.outcome_set` or `set.outcome_cleared` any more; old rows stay readable and filterable. New actions are `set.favorite_set` and `set.decided`.
- Amended by [ADR 0024](0024-trash-and-deletion-suggestions.md): assets can now be trashed and purged for good (`asset.trashed`, `asset.restored`, `asset.purged`). The audit log keeps its rows about a purged asset.

## Context

F-75 asks who uploaded, downloaded, approved or deleted something. Before this ADR there was no event table. "Who" was scattered over columns like `versions.created_by` or `status_changes.actor_id`, which mostly hold only the **last** actor, and `NULL` meant "admin token or unknown". Many changes left no trace at all: project and asset edits, archiving, moving, tags, "make current", account and token management, every download. The request log (stdout) had method, path, status and duration, but no actor and no error code.

With several people in the same projects, with roles ([ADR 0016](0016-project-roles-and-membership.md)), invited accounts ([ADR 0017](0017-accounts-invitation-and-reset.md)) and guest links ([ADR 0019](0019-guest-links.md)), questions like "who archived this, who granted that role, who created this link" need one answer.

Constraints:

- N-2 (one process, SQLite, 1 CPU core, 512 MB), N-3 (lists and search under 300 ms at 100,000 versions), N-5 (no telemetry, no external services).
- All foreign keys are `ON DELETE no action` with `foreign_keys = ON`. A log with foreign keys to projects, assets or versions would block deleting them.
- MCP tools call the app's own REST routes ([ADR 0008](0008-api-tokens-scopes-and-project-restriction.md)), so whatever routes and domain log, MCP is covered too. Those inner calls have no client IP.
- The `idempotent` middleware ([ADR 0011](0011-idempotency-and-robustness.md)) answers a replay before the handler and the domain run.
- Download URLs have no database row; their actor is the issuer ([ADR 0009](0009-presigned-urls.md)). `GET /blobs/{sha256}` has no project.

## Decision

### Principles

- **One source for "who did what"**: an append-only table `audit_events` in the same SQLite file. Domain logic (open feedback, inbox) **never reads it**, so retention, compaction and maintenance cannot change a feature. Where domain logic needs "who", the domain table gets a column (see "Extra columns").
- **Change and row in one commit.** If the change fails, there is no row; if it succeeds, exactly one row per fact. Changes are never logged "best effort".
- **Only real changes** (a no-op writes nothing), **one fact per row**, small `details` **without free text**: no comment, note, reason or description text, no metadata, no prompts, never a secret, token, hash, password or link. Names, slugs, handles, tags and file paths are allowed; they are part of the reference.
- **Codes, not sentences** ([ADR 0011](0011-idempotency-and-robustness.md)): rows store action codes and values; the web UI translates `audit.action.<code>`.
- **Accesses** (file downloads, issued download URLs, `login.locked`) are compacted and fail-open.
- **Unauthenticated requests write nothing** to `audit_events`. Whoever presents nothing valid (no account, no valid signature, no valid link) creates no row. The only exception is `login.locked` (see "Failed attempts"), which is compacted to at most one row per existing handle and day. What a valid one-time link or valid signed URL triggers (accepting an invitation, redeeming an upload URL) is an ordinary event.

### Where rows are written: in the domain, in the transaction

- **The domain function writes the row**, at the place that knows whether something changed (it has the before and after state; a route handler does not). `recordAudit(db, ctx, event)` in `packages/core/src/db/audit.ts` takes a connection or transaction and a function that builds the event, so building the event costs nothing when there is no context. `AuditEvent` is a discriminated union with typed `details` per action.
- The catalog (`AUDIT_CATALOG`, `AuditDetailsMap`, `AuditContext`) lives in `packages/core/src/audit.ts` without database or Node imports, so `@kiste/core` stays usable in the browser. Each action has a class: `security` and `content` (events) or `access`.
- **`AuditContext`** says who acts:

  ```ts
  type AuditContext = {
    auth: "admin" | "session" | "token" | "system"; // admin token, session, API token, Kiste itself
    actorId: string | null; // users.id; null for admin and system
    tokenId: string | null; // for auth = token
    via: "direct" | "presigned" | "account_link";
    requestId: string | null;
  };
  ```

  `recordAudit` reads the handle and token prefix from `users` and `api_tokens` when it writes (two primary-key lookups), so the snapshot always has one source. The server builds the context in `apps/server/src/audit.ts`: `auditContext(c)` from the request's actor; `issuerContext` for presigned URLs (the issuer acts, `via = presigned`); `accountLinkContext` when an invitation or reset link is accepted (the new or reset account acts, `auth = session`, `via = account_link`); `systemContext` for `login.locked`, `audit.pruned` and the trash purge.
- **The context is optional on every domain function.** Without it (tests, scripts) the function writes nothing. A required parameter would have touched hundreds of test calls for no gain; `ROUTE_AUDIT` (below) catches a handler that forgets to pass it.
- **Nested calls: one change, one row.** A function that only delegates passes the context on; a function that builds the row itself does not pass it on, or the row would appear twice. Example: creating a candidate set calls `createAsset` without context and writes `candidate_set.created` itself.
- **Idempotency replays write nothing:** `idempotent` answers before the handler runs. If the process dies after the commit and a replay creates the object a second time ([ADR 0011](0011-idempotency-and-robustness.md)), the log shows two real creations. The log records what happened, not what was requested.
- **Upload URLs:** redeeming `PUT /upload-intents/{id}` writes `version.created` (or `asset.created`, `candidates.added`) with the issuer as actor and `details.intentId`. The row is written before the file is committed to storage; if writing fails, there is neither version nor file.

### Completeness: `ROUTE_AUDIT`

An optional parameter can be forgotten, and a log with silent gaps is worse than none, because it pretends to be complete. So, like `ROUTE_ACCESS` ([ADR 0008](0008-api-tokens-scopes-and-project-restriction.md)), there is a table and a test that enforces it.

- **`ROUTE_AUDIT`** in `apps/server/src/audit-routes.ts`. The key is the method and registered path as in `ROUTE_ACCESS`; the value is the list of actions the route can write, or `{ none: "reason" }`:

  ```ts
  "POST /api/v1/assets/:id/move": ["asset.moved"],
  "PUT /api/v1/blobs": { none: "The version logs the file." },
  ```

- **The test** (`audit-routes.test.ts`):
  1. Every registered API route except `GET` has an entry (including the `ALL` routes of tus), and every entry belongs to a route. Of the `GET` routes, exactly the two file routes have entries (`GET …/versions/:n/files/:path`, `GET /api/v1/downloads/:id`). All other `GET` routes, including `GET /api/v1/audit`, `GET /api/v1/blobs/:sha256` and the guest routes, have none.
  2. Every action of the catalog appears in an entry or in `AUDIT_WITHOUT_ROUTE` (`audit.pruned` and the legacy `set.outcome_*`).
  3. Per route with actions, a fixture runs over HTTP: a change writes exactly one row per fact with an action from the list; a no-op or an error writes none; for idempotent routes a replay leaves `count(*)` unchanged.
  4. Worst-case `details` stay at most 2 KB with the longest allowed ASCII values; a fixture with recognisable values in comment, note, reason, description, prompt and guest-link label finds none of them in any row.
  5. Every code has `audit.action.<code>` in `de.json` and `en.json`.
- **Limit:** the test checks what its fixtures reach. A route without an entry is caught; a new read route without logging is not (reads are not logged in general, see "Known gaps").

### Table `audit_events`

Deliberately **without foreign keys**, not even to `users`: the log survives the deletion of its targets and keeps handle, slug and reference as they were. No API route ever changes or deletes a row.

| Column | Content |
|---|---|
| `id` | text, primary key, UUIDv7 (`newId`): time-ordered, used as cursor and tie-breaker. `newId` keeps IDs strictly increasing within the process, even if the clock goes backwards |
| `created_at` | ms, derived from the ID's timestamp (no second clock), so column, sort order and time filter agree |
| `action` | code from the catalog, e.g. `asset.archived` |
| `auth` | `admin`, `session`, `token`, `system` |
| `actor_id`, `actor_handle` | user ID and handle **at that time**; `NULL` for `admin` and `system`. No display name: handles never change, names do |
| `token_id`, `token_prefix` | for `auth = token`, also when a presigned URL issued by that token is redeemed; the prefix is the eight characters shown in token lists |
| `via` | `direct`, `presigned`, `account_link` |
| `project_id` | denormalised; `NULL` for events without a project (accounts, tokens, locks) |
| `target_type`, `target_id`, `target_ref` | `project`, `asset`, `version`, `comment`, `user`, `token`, `invitation`, `share_link`; the ID; a readable reference at that time (`project/asset`, `project/asset@n`, `@handle`, token prefix). A candidate set is an `asset`; a comment carries its asset's reference |
| `details` | JSON, typed per action, small. Lists are capped and paired with a counter (for example at most 10 tags of at most 60 characters, at most 20 memberships or project IDs). Above 4 KB (possible with multi-byte names) `recordAudit` stores `{ truncated: true }` instead of failing the change |
| `request_id` | the ID from the request log |
| `count`, `last_at` | compaction, accesses only (default 1 and `NULL`) |
| `dedupe_key` | accesses only: a hash of action, auth, actor (token ID, else user ID), `via`, target, file or rendition, and the time window |
| `expires_at` | end of retention, else `NULL` |

Indexes: `audit_project (project_id, id)`, `audit_actor (actor_id, id)`, `audit_target (target_type, target_id, id)`, `audit_action (action, id)`, unique partial `audit_dedupe (dedupe_key) WHERE dedupe_key IS NOT NULL`, partial `audit_expires (expires_at) WHERE expires_at IS NOT NULL`.

### Event catalog

The authoritative list of actions, their class, target type and `details` shape is `AUDIT_CATALOG` and `AuditDetailsMap` in `packages/core/src/audit.ts`; `ROUTE_AUDIT` says which route writes which action. Later ADRs added actions in the same pattern (trash, needed for, in game, consumers, favorite, decision, built). The groups and the rules that are not obvious from the code:

**Accounts, tokens, members, guest links** (class `security`): `setup.completed`, `password.changed`, `token.created`, `token.revoked`, `agent.created`, `agent.renamed`, `user.created`, `user.renamed`, `user.disabled`, `user.enabled`, `user.admin_granted`, `user.admin_revoked`, `invitation.created`, `invitation.revoked`, `invitation.redeemed`, `reset.issued`, `reset.redeemed`, `member.added`, `member.role_changed`, `member.removed`, `share_link.created`, `share_link.revoked`, `audit.pruned`.

- `token.created` records name, scopes, project restriction, expiry and owner, never the token or its hash. `invitation.created` and `reset.issued` never record the link.
- `password.changed` comes only from `POST /auth/password`. Accepting a reset link writes `reset.redeemed` instead, never both.
- Accepting an invitation writes `user.created`, `invitation.redeemed` and one `member.added` per membership, all with the new account as actor and `via = account_link`.
- `PATCH /accounts/{id}` changes name and admin flag in one transaction and writes one row per changed field. If a check fails (`self_change`, `last_admin`), nothing changes and nothing is written.
- `user.disabled` counts ended sessions, revoked reset links (`revokedLinks`) and revoked guest links (`revokedShareLinks`, always `0` for agents). Disabling a human revokes their active guest links in the same transaction and writes one `share_link.revoked` per link, with the admin as actor ([ADR 0019](0019-guest-links.md)).
- `share_link.created` records version number and expiry; neither row records the token or the label.

**Content** (class `content`): projects, assets, versions, candidate sets and comments, for example `project.updated`, `asset.archived`, `asset.moved`, `asset.tags_changed`, `version.created`, `candidates.added`, `version.status_changed`, `candidates.promoted`, `comment.deleted`.

- Edits record which fields changed (`{name: {from, to}}`), and only `description: true` for descriptions; never the text.
- `asset.moved` writes **two rows**, one with the source project's `project_id` (`direction: "out"`) and one with the target's (`"in"`), so both projects see it.
- `candidates.added` writes **one row per request** (count, first and last number), not one per candidate.
- `version.status_changed` refers to the `status_changes` row; the reason text stays there.
- Renditions change how a version looks, also after a human judged it (#23): `version.rendition_added` (`POST …/renditions`, with kind, SHA-256 and type) and `version.renditions_regenerated` (`POST …/renditions/regenerate`). The thumbnails the job then makes are not logged; it replaces only generated ones.
- `version.updated` names `metadata.auto` among the changed fields when a `PATCH` overwrites what the server read from the file (#23); a change of the job itself is not logged.
- Archiving, "make current" or a `PATCH` without an actual change writes nothing.
- `comment.deleted` records comment ID, asset, version, author and number of replies, **never the text** (see below). `comment.edited_by_other` is written only when the editor is not the author.

**Accesses** (class `access`): compacted, fail-open, own retention.

| Action | Actor | Target | `details` | Written by |
|---|---|---|---|---|
| `file.downloaded` | user, token, admin token; for a redeemed URL the issuer (`via = presigned`) | `version` | `{number, path}` or `{number, rendition}` | `GET /assets/{id}/versions/{n}/files/{path}`, `GET /downloads/{id}` |
| `download_url.issued` | user, token, admin token | `version` | as above, without expiry | `POST /download-urls` |
| `login.locked` | system | `user`, only an existing one | `{lockedUntil}` of the first lock that day | the password guard (login and password change) |

**Deliberately not logged:**

- Creating and resolving comments: `comments` holds author and time. Only deleting, reopening and editing someone else's comment would lose the trace.
- Blob uploads (`PUT /blobs`, tus) and `POST /upload-intents`: meaningless without a version; the version logs the file.
- Renditions that come along when a version is created: part of `version.created`. Attaching one later and regenerating are logged (see below).
- `POST /account-links/lookup`: checks a link and consumes nothing.
- `PUT /projects/{project}/seen`: personal display state.
- Successful logins and logouts: without IP and user agent, "@x logged in" has little evidential value but is a personal time series. Active sessions are in `sessions`.
- Token use (`last_used_at`), session renewal, jobs, guest accesses ([ADR 0019](0019-guest-links.md)), and all reads except files and download URLs.
- Failed attempts (next section), except `login.locked`.

### Downloads: compacted and fail-open

- **What counts:** what a person or agent means by "get a file" and what has a project: the file route and redeemed presigned URLs (`file.downloaded`), plus issuing URLs (`download_url.issued`). The web viewer uses the same route, so `file.downloaded` means "file delivered", not "saved". Only `GET` with status 200 or 206 counts (`deliversContent`); 304, 416 and `HEAD` do not.
- **Valid signature first:** an invalid, expired or no longer authorised URL writes nothing. Spam without a valid URL creates no row.
- **Compaction:** one row per action, actor, `via`, file and 10-minute window, as a single upsert without a prior read (`INSERT … ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO UPDATE SET count = count + 1, last_at = excluded.created_at`). `count` counts responses, not completed downloads (a video with many range requests counts several times). `download_url.issued` is compacted too, because otherwise a token with `read` could write unlimited rows. That is also why its `details` have no expiry. A 404 writes nothing.
- **Fail-open:** the server calls `recordAccess` through `createAccessRecorder`, which catches every error and logs it with `warn`. A failing write (lock timeout, full disk) never aborts a download. The row is written when `serveBlob` has built the response, so an aborted download still counts. Changes are the opposite: there, the transaction decides.
- **Why not every access:** a library page shows up to 50 cards and a contact sheet up to 100 candidates, each with a thumbnail. Logging every `GET /blobs/{sha256}` would mean millions of rows a year for a small team, more rows than versions.

### Failed attempts: log, not database

- **Request log only (pino, `warn`):** wrong passwords (401 `invalid_credentials`, 422 `wrong_password`); a 401 when credentials were sent and rejected; every 403; invalid, expired or used signatures; invalid invitation, reset and guest links; 429. A table that unauthenticated clients can fill at will would itself be an attack path (the disk).
- **Only exception `login.locked`:** the guard locks a handle after 10 failures within 15 minutes. When a lock starts for an **existing** user (never for an unknown handle), the server writes an access row compacted to **one row per handle and day** (`count` counts the locks, `last_at` the last one), with the access retention. An unauthenticated attacker can thus create at most one row per existing handle and day. Writing it is fail-open; the 429 stays.
- **The request log:** every line has `reqId`, method, path (without query, guest tokens redacted, [ADR 0019](0019-guest-links.md)), status and duration. For 4xx it adds `code` (the error code of the response) and, if authenticated, `actor` (`auth`, `userId`, `tokenId`). Level `warn` applies to 403, 429, a 401 with rejected credentials, the codes in `SUSPICIOUS_CODES` (`link_invalid`, `invalid_credentials`, `wrong_password`) and requests marked with `markSuspicious` (such as an invalid guest link). A 401 without any credentials stays at `info`, because the web UI asks `GET /auth/me` on every visit while logged out. Never password, token or signature, never the handle of an unknown account.

### Retention and pruning

- **Events forever, accesses 90 days**, both configurable: `KISTE_AUDIT_RETENTION_DAYS` (default `0`) and `KISTE_AUDIT_ACCESS_RETENTION_DAYS` (default `90`), whole numbers from 0, `0` meaning unlimited. Events are small and serve as evidence; accesses are per-person behavioural data. `login.locked` is an access because an unauthenticated client can trigger it.
- `recordAudit` sets `expires_at` when writing (`created_at` plus the days, else `NULL`). **A later change of the setting only affects new rows**; retroactive shortening would need a class column and a query without the cheap partial index.
- **Pruning after an API response**, at most once per hour per process, with no timer of its own and no job ([ADR 0011](0011-idempotency-and-robustness.md)): a middleware (`audit-prune.ts`) checks an in-memory timestamp after each response and starts a run without waiting for it. The timestamp is set before the run, so a failing run does not restart on every request. A run deletes in blocks of 1,000 (`DELETE … WHERE id IN (SELECT id … WHERE expires_at <= ? LIMIT 1000)`, because `DELETE … LIMIT` is not available in every SQLite build), at most 5 blocks, and yields the event loop between blocks. The rest follows an hour later. Errors are logged and swallowed. The same run also empties the trash ([ADR 0024](0024-trash-and-deletion-suggestions.md)).
- Each run that deleted something writes one `audit.pruned` row (`{deleted, olderThan}`). The file does not shrink (SQLite only reuses pages); there is no `VACUUM`.

### Reading: `GET /api/v1/audit`

- **Global admins only:** an admin's session and the admin token can read. Every API token gets 403 `token_not_allowed` (also an admin's token, [ADR 0008](0008-api-tokens-scopes-and-project-restriction.md)); a session without the admin flag, including a project admin's, gets 403 `admin_required`. No MCP tool, no CLI command. No export.
- **Filters:** `project` (ID or slug, unknown is 404), `actor` (user ID or handle, also of a disabled user), `action` (exact code or a prefix ending with a dot, such as `asset.`), `target` (`type:id`), `from`, `to`, `cursor`, `limit` (default 50, at most 200). The answer is `{ items, nextCursor? }`. Each item has `id`, `at`, `action`, `actor` (`auth`, `id`, `handle`, today's `kind` and `disabled`), `via`, `project` (`id` and today's slug, or `null`), `target`, `details`, `count`, `lastAt`, `requestId`; never `dedupe_key`, `expires_at` or token IDs.
- **Queries (N-3):** cursor over `id` (`ORDER BY id DESC`, `id < cursor`), no `OFFSET`, no `COUNT(*)`. A prefix is resolved to a list of codes and queried as `action IN (…)`, not with `LIKE` or a range: measured on 500,000 rows, `LIKE` and ranges took 10 to 190 ms, the list 0.1 to 0.2 ms. `from` and `to` become UUIDv7 boundaries on the primary key instead of a filter on `created_at`.
- **Display:** handles come from the snapshot. Today's project slugs and user state (`kind`, disabled) are looked up per page with one `WHERE id IN (…)` query each, **never a join in the main query**, so the page query keeps its plan. If the user or project is gone, the snapshot remains. `auth = admin` shows as "admin token", so `NULL` is no longer confused with "unknown".
- **Not yet:** project admins reading rows of their projects. That needs its own check; `project_id` and the index `audit_project` are ready for it. An activity feed for members would read the same table without accesses and with its own rights.

### No IP, no user agent

- The server reads neither, and there is no trusted-proxy setting. Behind a reverse proxy the socket address is the proxy's, and an unchecked `X-Forwarded-For` would let clients choose their IP. MCP's inner calls have no IP at all. N-5 and data minimisation argue against it anyway.
- **Instead:** `token_id` and `token_prefix` name the token, `request_id` links to the request log, `auth` separates web (`session`) from API, CLI and MCP (`token`). The reverse proxy's access log has the IP. `request_id` is **no proof**: the server accepts a client-supplied `X-Request-Id`.
- **The honest counter-argument:** with a stolen token, the IP is the best clue, and the log does not have it. If wanted later: an opt-in setting together with an explicit proxy setting, with truncated addresses. That would be a new ADR.
- Personal data remains: `actor_handle`, file paths and especially per-person read accesses are behavioural data. Hence no free text, 90 days for accesses by default, and a note in [docs/features.md](../features.md#privacy-and-audit-log) that this can matter for employee co-determination and data protection in a company (not legally reviewed).

### Extra columns for domain logic

Where domain logic needs "who", the domain table gets a column (foreign key to `users`, `NULL` for the admin token) instead of reading the log: `candidates.promoted_by`, `comments.edited_by` (set when someone changes a comment's text) and `comments.reopened_by`. Open feedback uses them to exclude one's own reopenings and promotions. The log complements them: the column holds the last actor, the log every change by someone else.

### No backfill

The migration creates an empty table. Inventing rows from `created_at` and `*_by` columns would guess actors (`NULL` meant admin token or unknown) and fake completeness. The log starts with the migration; earlier history stays in the domain tables.

### Deleting a comment without its text

`comment.deleted` records who deleted which comment when (ID, asset, version, author, number of replies), not its wording. Text in a log that keeps events forever would undo the deletion (people delete a comment precisely because it contained something confidential) and turn the log into a second comment table. The price: in a dispute about moderation the log shows who, when and whose, not what. If moderation becomes important, it needs a tombstone in the comment itself.

### Known gaps

1. **`GET /blobs/{sha256}` is not logged.** The route has no project, most requests are thumbnails, and a blob often belongs to versions in several projects. **Anyone with `read` and any role fetches renditions, thumbnails and the 3D preview (`preview-glb`) without a trace;** main files via `files/` and download URLs are logged. F-75 ("who downloaded what") holds for files, not for renditions.
2. **`synchronous` is `NORMAL`.** `openDb` sets `journal_mode = WAL`, `foreign_keys` and `busy_timeout`, but not `synchronous`; in WAL mode the bundled SQLite defaults to `NORMAL` (verified on new and existing databases). A commit costs no fsync. On power loss or an OS crash the **last commits can be missing**; the file stays consistent, and a process crash loses nothing. This applies to the whole database. Because change and row share one commit, they go missing **together**: the log never claims something that did not happen and never hides something that stayed. Kiste does not set `FULL` (one fsync per commit); the README says so.
3. **The browser cache hides repeats.** `serveBlob` sends `Cache-Control: private, max-age=31536000, immutable`. `file.downloaded` shows that someone fetched a file, not how often they looked at it.
4. **Guest accesses are not logged** ([ADR 0019](0019-guest-links.md)); the trace is `last_accessed_at` on the link.
5. **No tamper protection** against someone with write access to the SQLite file: no hash chain, no triggers, since retention deletes and compaction updates rows. The protection is that no API route changes or deletes rows, and `audit.pruned` records every pruning run.
6. **Actions with the admin token** are recognisable (`auth = admin`) but cannot be attributed to a person. Whoever shares the token shares the responsibility. The token belongs in scripts, not in hands (README).

## Rejected

- **Audit in a middleware around the routes** (response-based): no before/after state, no no-op detection, no project, and it would count idempotency replays (the stored answer is a 2xx).
- **Database triggers:** no actor, no request, no accesses.
- **A required context parameter**, even only on new functions: a forgotten context would be a compiler error, but every core test would have to carry it, and the case the compiler cannot see (a handler that does not pass `auditContext(c)`) is only caught by `ROUTE_AUDIT` anyway.
- **Foreign keys to projects, assets, versions or `users`:** would block deleting them.
- **The log as the source for feedback, inbox or activity:** would tie them to retention and compaction; columns instead.
- **Logging every download and every `GET /blobs/{sha256}`:** far too many rows, and nothing meaningful about thumbnails.
- **Assigning `GET /blobs/{sha256}` to the "first" project of a blob:** the first project of a shared blob is not "the" project.
- **Storing IP and user agent:** see above; at most later, behind a proxy setting.
- **Logging successful logins:** see "Deliberately not logged".
- **Failed attempts (login, 403, signatures) in the database:** a write path for unauthenticated clients.
- **One row per candidate mark:** high-frequency and reversible.
- **Comment text in the log, or a tombstone now:** see "Deleting a comment without its text".
- **Hash chain, immutable file, export:** not needed for F-75; the protection is an API without write access.
- **Read access for project admins now:** a second role path for cross-project data is a data leak as soon as that check has a bug. Admin-only is a test (403 for everyone else), not role logic.
- **Read access with API tokens, as MCP tool or CLI command:** a lost token must not be able to read the log ([ADR 0008](0008-api-tokens-scopes-and-project-restriction.md)).
- **Backfill from the domain tables:** see "No backfill".
- **Pruning with `setInterval` or a job:** [ADR 0011](0011-idempotency-and-robustness.md), no timer of its own; hourly pruning after an API response is enough.
- **`synchronous = FULL`:** one fsync per commit, for a gap that affects all other data as well.

## Consequences

- **New:** the table `audit_events` with its migration; `packages/core/src/audit.ts` (catalog, `AuditContext`, UUIDv7 time boundaries) and `packages/core/src/db/audit.ts` (`recordAudit`, `recordAccess`, `listAudit`, `pruneAudit`, target helpers); `apps/server/src/audit.ts` (contexts, access and lock recorders), `apps/server/src/audit-routes.ts` (`ROUTE_AUDIT`), `apps/server/src/audit-prune.ts`; the route `GET /api/v1/audit` with OpenAPI and generated client; the two environment variables; the extended request log. No new error codes.
- **Changes:** many domain functions got a transaction, no-op detection and an optional `audit` parameter; the routes pass `auditContext(c)`.
- **Web:** the page `/admin/audit` as a tab of the admin area (filters in the URL, cursor pages, translated action codes), visible to admins only; it follows the phone layout rules ([ADR 0015](0015-phone-layout.md)).
- **Docs:** `docs/features.md` describes the two variables, what is and is not logged, the gaps (`GET /blobs/{sha256}`, `synchronous`), data protection and the admin token.
- **Tests:** `audit-routes.test.ts` as above; core tests per function (row, no-op, rollback); compaction (two accesses in one window give one row with `count` 2, a third in the next window a second row) and fail-open (a write error still delivers the file); pruning (only expired rows, at most 5 blocks, at most one run per hour, `audit.pruned`); `login.locked` (existing users only, one row per day); access to `GET /audit`. **Load test:** 100,000 versions and 500,000 rows, first page of `GET /audit` per filter under 300 ms, with `EXPLAIN QUERY PLAN` as evidence. Lists, search, inbox and feedback never join `audit_events`.
- **Size:** about 0.8 KB per row with the six indexes (measured on 500,000 synthetic rows: about 400 MB). At 100 events a day that is about 29 MB a year, at 10,000 (many agents) about 2.9 GB. Hence one row per candidate request, compaction, and 90 days for accesses. A change costs one extra row with six index entries in the same commit (about 10 to 20 µs, measured).
- **Prices:** the retention setting only affects new rows. The file does not shrink after pruning. The client can choose `request_id`. The wording of a deleted comment cannot be recovered. `reset.redeemed` names the account whose link was used, not the person who used it. Pseudonymising users (for a data protection request) is possible with an `UPDATE` of `actor_handle` and `actor_id`, since no foreign key prevents it, but it intervenes in an append-only log and needs its own ADR. Accesses can only be analysed by `count` and window. The gaps are listed above.
