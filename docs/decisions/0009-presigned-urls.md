# ADR 0009: Presigned upload and download URLs

- Status: accepted
- Date: 2026-10-19
- Amended by: [ADR 0016](0016-project-roles-and-membership.md) (issuer rights on use are checked by role instead of project access), [ADR 0018](0018-audit-log.md) (audit log of downloads and redemptions), [ADR 0038](0038-setup-and-connecting-an-agent.md) (without `KISTE_PUBLIC_URL` a URL carries the address of the request that issued it); amended 2026-12-21: URLs issued via a session are bound to that session (last section)

## Context

F-61 requires that large files are transferred via presigned URLs or streaming, not as JSON or Base64. The MCP tools ([ADR 0008](0008-api-tokens-scopes-and-project-restriction.md)) do not transfer files themselves; they return URLs, and the agent uploads or downloads with `curl`. `curl` cannot speak tus, and the token should not appear in every command, in shell history or in proxy logs.

Without presigned URLs, uploads go through `PUT /blobs` (up to 50 MB) or tus `/uploads`, both with a token, followed by the version as JSON with the blob SHAs; downloads go through `GET …/files/{path}` and `GET /blobs/{sha256}`, also with a token. An S3 backend with its own presigned URLs is planned (F-91).

## Decision

### Flow

```sh
# Create an intent (scope write): target, file path, optional MIME type, note, metadata, provenance, renditions
URL=$(curl -fsS -H "Authorization: Bearer $KISTE_TOKEN" -H "Content-Type: application/json" \
  -d '{"target":{"kind":"version","assetId":"…"},"path":"image.png","mime":"image/png"}' \
  "$KISTE_URL/api/v1/upload-intents" | jq -r .url)
# Upload without a token; the response is the new version
curl -sS --fail-with-body -T image.png "$URL"   # not -f: it drops the body of an error response (url_used with details)

# Download URL (scope read) for a file or rendition of a version, then fetch without a token
URL=$(curl -fsS -H "Authorization: Bearer $KISTE_TOKEN" -H "Content-Type: application/json" \
  -d '{"assetId":"…","version":1,"path":"image.png"}' "$KISTE_URL/api/v1/download-urls" | jq -r .url)
curl -fsS -o image.png "$URL"
```

- **`POST /api/v1/upload-intents`** (scope `write`) creates an upload intent and answers `{ id, url, method: "PUT", expiresAt }`. The `target` is one of:
  - `version`: a new version of an asset (for a candidate set, a candidate, as with `POST /assets/{id}/versions`);
  - `asset`: a new asset in a project, with name (optional slug, description, type);
  - `candidate`: a candidate of a set;
  - `blob`: only a blob, without version or project (see below).

  Plus `path` (path of the file in the version) and optionally `mime`, `note`, `metadata`, `provenance` and `renditions` (blobs already uploaded).
- **`PUT /api/v1/upload-intents/{id}?sig=…`** without sign-in: the body is the file. Redeeming creates what the intent describes, with jobs (metadata, thumbnails) like the REST routes; the response is the new version, for target `candidate` the candidate.
- **`POST /api/v1/download-urls`** (scope `read`) with `{ assetId, version, path | rendition }` answers `{ url, method: "GET", expiresAt }`.
- **`GET /api/v1/downloads/{id}?sig=…`** without sign-in serves the file via `serveBlob`: `Range`, `ETag`, CSP `sandbox`, `nosniff`, active types (HTML, SVG, …) as attachment. Headers as for the existing downloads: a file with its name like `GET …/files/{path}`, a rendition like `GET /blobs/{sha256}`.
- The client (`@quirkfish/kiste-api`) offers `createUploadIntent` and `createDownloadUrl`.

### Format

- **Upload:** `<KISTE_PUBLIC_URL>/api/v1/upload-intents/<id>?sig=<signature>`; `id` is the UUIDv7 of the row in `upload_intents`.
- **Download:** `<KISTE_PUBLIC_URL>/api/v1/downloads/<claims>?sig=<signature>`; `claims` is base64url JSON with version, path or rendition, kind, issuing user and token, and expiry. Download URLs have no database row.
- **Signature:** base64url of HMAC-SHA256 over `<purpose>\n<id>`, purpose `upload` or `download`, so the signature of an upload URL never works for a download with the same ID. For a URL issued with the admin token, `\nadmin\n<hex SHA-256 of the admin token>` is appended (see "Permission check on use"). The check compares the string in constant time, not the decoded bytes, because base64url decoding is lenient.
- **Signature only in the query:** the request log writes the path, never the query, and no error message contains the signature (tested). The path is not a secret.
- **Secret:** 32 random bytes, created on first start, stored in `<KISTE_DATA_DIR>/presign.key` (base64url, mode 0600). Unlike the admin token (hash only), the server must be able to read it to sign. It is deliberately not in the database (security review #8, S-07): with the key from a copy of `kiste.db` alone, anyone could sign a download grant for any version. If the file is deleted, the next start creates a new key and all open URLs become invalid; that is how the key is rotated. Up to #17 the key was in `settings` (`presign_hmac_secret`); on the first start after the update the server deletes that row and generates a new key instead of moving the old one, because the old one is in every backup made so far. Open URLs (at most one hour) become invalid once.
- **Expiry is capped on redemption:** a download grant whose expiry lies further ahead than 15 minutes from now is refused like a wrong signature. The server never issues one, so it can only have been signed with a leaked key.

### Validity and single use

- **Upload URLs are valid for one hour** from creation. What counts is the start of the upload; an upload that starts in time may finish later. The route checks this before reading the body, and `fulfilUploadIntent` checks again inside the redeeming transaction against the given start time, so no other caller of the domain logic can redeem an expired intent.
- **Single use:** `used_at` is set in the same transaction that creates the version, with `UPDATE … WHERE used_at IS NULL`. Of two redemptions exactly one wins; every later one gets 403 `url_used`, before the body is read.
- **`url_used` says what was created:** in the same transaction the intent records the created version or candidate (`upload_intents.version_id`). A later `PUT` with a valid signature still gets 403 `url_used`, now with `error.details` = `{ kind: "version" | "candidate", versionId, assetId, ref, number }` as it is now (after a move, the new reference; for a candidate `assetId` is the set ID). Whoever lost the response to their upload simply repeats the `PUT` and learns that the file arrived and which version was created (with `curl` without `-f`, or with `--fail-with-body`; `-f` alone shows only the status). `details` is given only while the issuer may still write to the project the version is in now (the same check as on redemption); otherwise it is `url_used` without details, and the URL reveals nothing else either.
- **At most one upload per intent at a time:** before reading the body, the server claims the intent in an in-process lock (a `Set`, checked and set synchronously, so atomic). A second upload to the same URL while the first runs gets 409 `upload_in_progress` without a byte being read or written. When the first ends, with or without success, the lock is free again. The lock only limits concurrent writes; single use is still guaranteed by the `UPDATE`.
- **A failed attempt does not use up the URL:** too large (413), wrong hash (422), aborted, missing rights (403), conflict on creation (409). The agent can try again within the hour; nothing is left in storage (see below).
- **Download URLs are valid for 15 minutes** and any number of times: `Range` and resumed downloads need several requests.
- Used and expired rows in `upload_intents` stay, like revoked tokens; cleanup only matters when there are many.

### Permission check on use

- **The issuer** is the kind of sign-in (`issuer_kind`: `admin`, `session` or `token`, as for the actor), the user (`issued_by`, empty for the admin token) and the token used to issue (`token_id`, empty for session and admin token). For downloads all three are in the signed claims.
- **Fail closed:** the kind is stored explicitly, not inferred from empty fields. If kind, user and token do not fit together (admin with a user, token without token ID, session without user, unknown kind, a token of another user), the issuer is not valid: 403 `issuer_not_authorized`. So a column emptied later (for example by a future `ON DELETE SET NULL`) never turns into a URL with admin token rights.
- **On redemption, the rights at that moment apply** (ADR 0008): the issuer becomes the actor as it would be now (`issuerActor`, same rules as at sign-in): token not revoked and not expired, user not disabled. It then needs the scope of the transfer (`write` or `read`) and the required role in the project the target is in now (ADR 0016; an asset may have moved). Otherwise 403 `issuer_not_authorized`, also when the target's project cannot be determined.
- For uploads this is checked before reading the body (a 4 GiB upload should not run for nothing) and again in the redeeming transaction.
- **Issued via a session**, the URL is bound to that session (amendment of 2026-12-21, last section): signing out ends it. *Until then the user counted, not the session.* **Issued via the admin token**, it is bound to that token: the signature covers the SHA-256 of the admin token at issuing time, so after a change of `KISTE_ADMIN_TOKEN` the URL gets 403 `invalid_signature` (S-07; the admin token has no row that could be revoked).
- **On issuing**, the rules of the REST routes apply: an unknown or foreign target gives 404 with the same message ("asset/project/candidate set not found"). Path and renditions are checked at this point, so an error does not show up only after the upload.

### Target `blob`

- **Purpose:** renditions for agents that only have MCP and `curl`, no token in the shell (for example a `preview-glb` for a `.blend` file). The flow is hash-first like `kiste push --rendition`: first the rendition as a blob (MCP tool `upload_rendition`), then the version or candidate with `renditions: [{ kind, sha256 }]`. The `PUT` response is `{ sha256, size, mime }`. Creating an intent still checks for existing blobs, so an unknown SHA-256 is noticed before the main file is sent. For target `blob`, `path` names only the file; `note`, `metadata`, `provenance` and `renditions` give 422 `invalid`.
- **Permission by the floor rule instead of a project (ADR 0016):** a blob has no project. Issuing and redeeming require, like `PUT /blobs` and tus, the scope `write` and the editor role in some reachable project (`canAnywhere`), on redemption for the issuer as of then. There is no 404 for this target. The other three targets keep the check in the target's project, and a target whose project cannot be determined stays fail closed.
- **No `details` on `url_used`:** there is no created object the intent could record. The agent knows its file's SHA-256 and can check it with `GET /blobs/{sha256}`.
- **No audit log entry ([ADR 0018](0018-audit-log.md)),** as for `PUT /blobs`. The version and the candidate log their file, not the blob.

### Public routes

- `PUT /upload-intents/{id}` and `GET /downloads/{id}` are `public` in the scope table. `authenticate` matches public routes against the route that answers the request (`endpointKey`, like `authorize`) instead of the exact path. So exactly this route is public, with its method and one path segment; `POST /upload-intents/x` or `GET /downloads/x/y` still need sign-in (tested). `HEAD` follows `GET`.
- The CSRF check stays: a `PUT` with a session cookie or `Origin` that is not the own origin is rejected. An invalid bearer token sent along gives 401, as everywhere. Otherwise the caller does not matter: only signature and issuer count.

### Size limit and streaming

- The body is streamed into a temporary file of the blob store (`BlobStore.stage`), the SHA-256 is computed while writing, nothing is buffered in memory.
- **The file enters storage only when everything else has succeeded:** its `commit` (rename to `ab/cd/<sha256>`, synchronous) is the last step of the transaction that redeems the intent, re-checks the rights, registers the blob and creates the version. If anything fails before that, including the `X-Content-SHA256` check, only the temporary file is discarded. If the rename fails, there is no version. So a version without a file never exists; a file without a row in `blobs` only if the process crashes exactly between rename and commit or the commit itself fails (garbage collection, F-94, would clean it up).
- Deleting instead of holding back would not be safe: equal contents share one blob, and another upload of the same content (`PUT /blobs`, tus, a thumbnail) may already have found the file but not yet registered it.
- **Limit `KISTE_MAX_UPLOAD_BYTES`** (default 4 GiB): a larger `Content-Length` gives 413 without reading the body. Without `Content-Length` the server counts and aborts when the limit is exceeded; the partial file in `blobs/.tmp` is deleted.
- The JSON limit (2 MB) does not apply here, nor for `PUT /blobs`: a file with `Content-Type: application/json` is not a JSON body. These routes are listed in `RAW_BODY_ROUTES` next to the scope table; a test checks that they exist.
- **MIME type:** the intent's `mime`, otherwise the upload's `Content-Type`, otherwise `application/octet-stream`. `curl -T` sends no `Content-Type`, so `mime` belongs in the intent.
- **`X-Content-SHA256`** (optional, hex): if the content differs, 422 `sha256_mismatch`; the file does not enter storage.

### One function for creating

`createVersions` (`packages/core/src/versions.ts`) creates a version, an asset with its first version, or candidates, and enqueues their jobs, in one transaction. `POST /assets/{id}/versions`, `POST /assets` with a version, `POST /candidate-sets/{id}/candidates` and redeeming an intent (`fulfilUploadIntent`) all use it; the MCP tools use it through these routes.

### Later: S3 (F-91)

With an S3 backend, `POST /download-urls` can return a presigned GET URL of the bucket directly; route and client stay. S3 then checks only signature and expiry, no longer the issuer's rights on every fetch, so the lifetime must stay short. For uploads the intent (target, issuer, single use) stays in Kiste: either the server keeps streaming into the bucket, or the agent uploads via a presigned S3 PUT to a temporary key and redemption follows (a completion call or a bucket event). A synchronous `commit` inside the transaction no longer exists with S3 (copying inside the bucket is a network call), so holding the file back until success needs a different order. A separate ADR will decide this.

Reasons:

- **HMAC with one server secret** instead of a random secret per row: download URLs need no database row, so no write load per fetch (N-2) and nothing to clean up; one function checks upload and download URLs, following the pattern of S3 URLs.
- **Upload URL expiry only in the row:** the row is needed for single use anyway; the URL stays short.
- **Redeem at the end instead of consuming at the start:** only a successful upload counts; an aborted one does not cost a new URL, and the atomic `UPDATE` in the creating transaction decides if two get that far.
- **File enters storage only together with the version:** someone who only has the URL cannot pile up files in storage with failed attempts (wrong hash, race, revoked issuer); each attempt holds at most one temporary file until it ends, and only one runs per URL.
- **In-process lock instead of a database lock:** Kiste runs as one process (N-2), like the password lockout and the tus uploads. A database lock (`uploading_until`) would need a timeout matching the longest upload and would stay set after a crash until then; the in-process lock is empty after a restart.
- **Rights on use:** a revoked token, a disabled agent or a withdrawn project take effect at once, also on URLs already issued.

## Rejected

- **Token in the query** (`?token=…`): ends up in shell history and logs and would carry the token's full rights instead of one file.
- **Signature in the path:** would be in the request log.
- **Download URLs as database rows:** one write per issued URL plus cleanup, for no gain; downloads do not need single use.
- **Consuming at the start of the upload:** every abort would need a new intent, and an error after consuming would have to undo it.
- **Storing the file immediately and deleting it on error:** not safe with shared blobs (see size limit and streaming).
- **Resumable presigned uploads:** not needed for F-61; tus remains for that.

## Consequences

- New: table `upload_intents` (with `version_id`), key file `presign.key` (until #17 the setting `presign_hmac_secret`), configuration `KISTE_MAX_UPLOAD_BYTES`, error codes `invalid_signature`, `url_expired`, `url_used`, `issuer_not_authorized` (403), `upload_in_progress` (409), `too_large` (413, here too) and `sha256_mismatch` (422); `BlobStore.stage` next to `put`.
- **`KISTE_PUBLIC_URL` must be correct**, otherwise the URLs point nowhere.
- Whoever has a URL can use it: until it expires it is a secret like a token, only for one file.
- The request log contains the IDs, for downloads therefore version, path, user and token ID in base64url, but never a signature.
- Node ends a request that takes longer than `requestTimeout` (default 5 minutes). An upload via a presigned URL must finish within that time (4 GiB take about 35 seconds on gigabit LAN); for slow connections tus remains.
- Public routes with path parameters are now possible; each must check its permission itself, like these two.
- If several server processes ran (not intended, N-2), the upload lock would apply per process only: single use stays safe, but concurrent uploads to the same URL would again each write a temporary file.
- A blob that no version references stays until a garbage collection removes it (F-94, not implemented yet); `PUT /blobs` and tus behave the same way.

## Amendment 2026-12-21: bound to the issuing session (D-5)

Decided by the owner on 2026-12-21 (issue #38, decision D-5 of the security review #8, option B).

**Context.** A URL issued via a session stayed valid after signing out until it expired (one hour for uploads, 15 minutes for downloads). Signing out on a shared machine should end everything the session handed out. Token issuers were already bound to their token (revoked or expired ends the URL), the admin token since #17 to its hash.

**Decision.**

- **The issuer of a session URL names the session:** `getSession` returns `ref`, a SHA-256 over a fixed prefix and the session's stored hash (`sessions.token_sha256`), so neither the URL nor another table carries the key of the `sessions` table, and the cookie cannot be derived from it. Upload intents store it in `upload_intents.session_ref` (migration `0040_upload_intent_session`); download grants carry it as claim `s`, covered by the signature like the other claims.
- **On use**, `issuerActor` checks that this user still has an unexpired session with that `ref` (one query over the user's sessions, index `sessions_user`), in addition to the existing checks. Signing out, a password change (it ends the other sessions), disabling the account and the session's expiry therefore end the URL: 403 `issuer_not_authorized`, as for a revoked token.
- **Fail closed:** `issuerConsistent` requires `ref` for kind `session` and refuses it for `token` and `admin`. Intents and grants issued before the update have none and no longer apply; that affects at most the URLs of the last hour, once.
- **Tokens** stay bound by their ID (revoking ends the URL, as before); the admin token by its hash in the signature.

**Consequences.** One more indexed query per use of a session URL. A URL a person passed on stops working when they sign out, which is the point. URLs issued via a token are unaffected by signing out in the web UI.
