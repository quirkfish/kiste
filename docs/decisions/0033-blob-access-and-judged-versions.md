# ADR 0033: Blobs only with access; agents keep judged versions as they are

- Status: accepted
- Date: 2026-12-21
- Amends [ADR 0008](0008-api-tokens-scopes-and-project-restriction.md) and [ADR 0016](0016-project-roles-and-membership.md) (blobs readable by any role anywhere), [ADR 0025](0025-cast-and-pass.md) (an agent never overrides a human's verdict)
- Amended 2026-12-21 after the security review of #66 and #71 (last section): the rules for judged versions also bind a human's token without `verdict`; restricted tokens read only their own uploads; uploads no longer reveal the stored MIME type; two known limits (timing, the stored MIME type on reading).

## Context

The security review (#8) left three questions to the owner:

- **D-1 (#34):** ADR 0008 and ADR 0016 let anyone who passes the floor rule read a blob (`GET /blobs/{sha256}`) and attach it to a version, as long as they know its SHA-256. A hash is not a secret: it appears in exports, logs and `kiste.json`. Once the repository is public, instances with several unrelated teams become likely, and a leaked hash would be a read capability across projects.
- **D-4 (#37):** an agent token could make any older version current again, a rejected one included; it then shows in the library and to guest links.
- **#23 (follow-up):** an agent could still change note, metadata and renditions of a version a human had approved or rejected. ADR 0025 only stopped status changes.

## Decision

### Blobs only with access (D-1)

- A blob can be read or attached by its SHA-256 only if a **file or rendition of a version in a project the actor can see** references it (any asset, sets and trashed assets included), **or the actor's user uploaded it**. Everything else answers exactly like an unknown blob: 404 for `GET /blobs/{sha256}` (and `HEAD`), 422 `invalid` "Unknown blobs" when attaching.
- "Can see" is the project reach of ADR 0016: every project for the admin token, global admins and agent tokens without a project list; otherwise the projects in which the actor has a role (restricted by the token's project list).
- **Uploader:** table `blob_uploaders` (user, SHA-256). Every upload path records the acting user: `PUT /blobs`, tus (the creator recorded since #18), and a presigned upload (the issuer, for every target). The admin token has no user and reads everything anyway. The row is per user, not per token: whoever has the bytes may use them with any of their tokens or their session.
- **Every path that takes a hash checks it:** `POST /assets` with a version, `POST /assets/{id}/versions`, `POST /candidate-sets/{id}/candidates`, `POST /upload-intents` (its `renditions`, checked again with the issuer's rights when the URL is redeemed), `POST …/versions/{n}/renditions`, and `GET /blobs/{sha256}`. MCP calls the same routes. Internal paths (copying a candidate into its target, thumbnails) do not check: the blob is already in the project.
- **`PUT /blobs` with `If-None-Match`:** a blob the actor may not read counts as missing. The body is read and stored (deduplicated), the uploader is recorded, and the answer is 201 like for a new file, so the route no longer tells whether someone else's file exists.
- **Storage deduplication stays global:** identical content is stored once, whoever uploads it. Only the right to use a hash is checked.

### Agents and judged versions (D-4, #23)

- **Making a version current (D-4):** an agent (a user of kind `agent`, whatever the path: REST, CLI or MCP) may make an older version current only if it is **not rejected**: otherwise 403 `forbidden` with the reason `agent_rejected_version`. This also applies to a favorite (`set_favorite`) whose version already lies in the target and was rejected there. Humans may make any version current.
- **Judged versions stay as the human saw them (#23):** once a version is `approved` or `rejected`, an agent no longer changes its note or metadata (`PATCH …/versions/{n}`) or its renditions (`POST …/renditions`, `POST …/renditions/regenerate`): 403 `forbidden` with the reason `agent_verdict_locked`. Files and provenance are immutable for everyone anyway. Humans may still change them. The agent's way forward is a new version, as for the status (ADR 0025).
- Both rules live in the domain logic (`makeVersionCurrent`, `updateVersion`, `addSuppliedRendition`, `regenerateRenditions`), next to the status rule in `setVersionStatus`.

## Rejected

- **Keep blobs open (D-1 option A):** a leaked hash stays a read capability across teams.
- **Blob namespaces per project (D-1 option C):** loses deduplication across projects and makes moving assets copy files.
- **Only humans change the current version (D-4 option C):** agents legitimately roll back their own drafts.
- **A 403 for foreign blobs:** it would confirm that the file exists; foreign objects answer like unknown ones everywhere else (ADR 0008).

## Consequences

- `GET /blobs/{sha256}` now costs one indexed query per request (references by project, uploads by user); for actors that see every project only the existence check. ADR 0008 had rejected this as not worth it; with several teams per instance it is.
- A blob uploaded before this change by someone whose projects do not reference it cannot be attached by them until they upload it again (the upload deduplicates and records them). Blobs referenced in a reachable project are unaffected.
- `blob_uploaders` rows of a blob are deleted when the blob itself is purged with its last referencing asset; otherwise they stay (a few bytes per upload).
- New error reasons `agent_rejected_version` and `agent_verdict_locked` (403), documented in `docs/agents.md` with hints for MCP.
- Agents that edited metadata of approved versions (e.g. to add a check result) must upload a new version instead.

## Amendment 2026-12-21: review of #66 and #71

A security review of the two pull requests that implemented this ADR found gaps; the owner decided to close four and document one.

- **Judged versions bind every actor that may not judge.** The three rules above (status of an `approved` or `rejected` version, note, metadata and renditions of a judged version, making a rejected version current) only checked for agents. A human's personal token without the scope `verdict` (ADR 0008, D-2) could therefore undo a verdict, e.g. `approved` → `draft`, which is exactly what the scope keeps from it. Now the rules hold for everyone who **may not judge**: agents (always) and a human's token without `verdict`. Sessions, the admin token and tokens with `verdict` may. The server passes `mayJudge` from the actor into the domain logic (`setVersionStatus`, `assertMayEditJudged`, `makeVersionCurrent`). Agents keep their codes (`agent_status_forbidden`, `agent_verdict_locked`, `agent_rejected_version`); a human's token gets 403 `insufficient_scope` with `error.details.scope` = `verdict` and `WWW-Authenticate` naming the scope, so the person knows which token to create.
- **A token restricted to projects reads only its own uploads.** The uploader grant was per user, so a token for project A could read and attach every blob its human had uploaded with any other token or the session, from any project. A new table `blob_token_uploaders` (token, SHA-256) records the API token of every upload (`PUT /blobs`, tus, presigned URLs issued with a token); a token with a project list counts only its own rows. Tokens without a project list and sessions keep counting all of the user's uploads (`blob_uploaders`). No backfill: a restricted token that uploaded a blob before this change uploads it again to attach it.
- **Uploads no longer reveal the stored MIME type.** `PUT /blobs` and a presigned upload with target `blob` answered with `blobs.mime`, the type of the first upload: for a blob someone else had uploaded first, a differing type showed that the file existed. They now answer with the caller's own normalized type unless the caller could read the blob before.
- **Known limit: timing.** `GET /blobs/{sha256}` answers 404 for an unknown and for someone else's existing blob alike, but the second takes measurably longer (about 0.14 ms on a LAN: the existence check finds a row and then looks for references). The same holds for "Unknown blobs" when attaching. Telling them apart needs the exact hash, many requests over a quiet network, and reveals only that a file with that hash exists somewhere on the instance, not its content or project. Making both paths equally slow is not worth the cost for a self-hosted team tool; it stays documented here.
- **Known limit: the stored MIME type on reading.** After an upload the uploader may read the blob, and `GET /blobs/{sha256}` serves the MIME type stored with its first upload, as every blob route does. If someone else uploaded the same file first with another type, the type served differs from the one just sent, which shows that the file existed before. Like the timing limit, this needs the file itself (not only its hash) and reveals only that it exists somewhere on the instance, not its project or who uploaded it. Serving each uploader their own type would need a MIME type per uploader; it stays documented here.
