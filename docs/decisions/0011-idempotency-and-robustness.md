# ADR 0011: Idempotency of creating requests, robustness of uploads and jobs

- Status: accepted
- Date: 2026-10-19
- Amended by [ADR 0016](0016-project-roles-and-membership.md) (role check on a replay), [ADR 0018](0018-audit-log.md) (audit log on replays) and [ADR 0037](0037-media-duration-from-container-headers.md) (audio and video read in ranges in the server process, above 100 MB too).

## Context

Agents upload in large numbers, often over shaky connections. If the response to `POST /assets` is lost after the server created the asset, the retry creates a second asset (`anchor-2`); with `POST /assets/{id}/versions`, a second version. The client cannot tell the difference: without a response it does not know whether the server got the request.

There were gaps elsewhere too: the upload client retried a fixed three times (about 7 s) and threw network errors as a raw `TypeError` and protocol errors as `Error`. Expired locks in the job queue were handed out again without looking at `maxAttempts`, also at startup (`releaseRunningJobs`); an image that makes sharp hang or crashes the process could block the queue indefinitely. The thumbnail job had no time limit. Metadata warnings and job errors were German sentences and showed up as such in the English UI. The web UI polled the renditions of a version every 3 s without an upper bound.

## Decision

### `Idempotency-Key`

- **Header `Idempotency-Key`** (optional) on the routes that create something or record a decision: `POST /projects`, `POST /assets`, `POST /assets/{id}/versions`, `POST /projects/{project}/candidate-sets`, `POST /candidate-sets/{id}/candidates`, `POST /candidate-sets/{id}/promote`, `PUT /candidate-sets/{id}/favorite`, `PUT /candidate-sets/{id}/built`, `PUT /candidate-sets/{id}/decision` and `POST /upload-intents` (ADR 0009). The value: 1 to 255 visible ASCII characters without spaces, otherwise 400 `invalid_idempotency_key`; usually a random ID per operation.
- **Same key, same actor, same route, same request** returns the stored response of the first request (status and body) instead of creating again, with the header `Idempotent-Replayed: true`.
- **Actor** is the admin token (`admin`), the user of a session (`user:<id>`) or an API token as user **and** token (`token:<user>:<token>`). Another token of the same agent is another actor: it never sees the first token's responses, and the same key there is a separate operation. Two sessions of the same human share their keys.
- **One name space per route**: the key is (actor, route, key), with the route as in the scope table (`POST /api/v1/assets/:id/versions`).
- **Fingerprint**: SHA-256 over method, path with query, and body, exactly as received (a retry sends the same bytes). The same key with another path (for example another asset) or another body gives 422 `idempotency_key_reused`, and nothing is created.
- **Concurrency**: the middleware claims the key in a transaction (a row without a response). A second request with the same key while the first is running gets 409 `idempotency_in_progress`; the client retries later. Of two concurrent requests exactly one claims the key, and only it creates. The body has already been read at that point: the JSON limit in `app.ts` reads every body that is not a file (at most 2 MB, issue #9), so the middleware never hashes an unbounded stream. Two requests whose bodies are still in transit both get in; whichever claims first creates, the other gets 409 or the stored response.
- **Only success is stored** (2xx). After an error of the route (4xx, 5xx before the commit, abort while reading the body), the key is free again; a retry after fixing the problem creates.
- **After a successful response the key is never released**, even if storing the response fails afterwards (the client then gets 500): what the route created already exists. A retry gets 409 until the claim expires. **Residual risk:** if exactly this storing fails, or the process crashes between the route's commit and it, retries get 409 for the duration of the claim (10 minutes); after that a retry can create a second time.
- **Expiry**: responses are kept for 24 hours from the response. A claim without a response (the process crashed mid-request) expires after 10 minutes. No request runs longer: Node aborts a request whose body has not arrived after 5 minutes (`requestTimeout`), and the routes then work synchronously in one transaction. Completing and releasing only apply to one's own claim (`claim`), so a late request never overwrites the response of a newer one.
- **Cleanup on write**: every claim first deletes expired rows (index on `expires_at`). No timer, no job.
- **Order**: the middleware is attached to the routes (`createRoute({ middleware })`), so it runs after `authenticate` and `authorize` and before validation. A replay also needs a valid login, the scope and, for the path rule, the project; a revoked token gets 401, not a stored asset. **Checks inside the handler do not run on a replay:** the project from the body in `POST /assets`, the target asset when promoting, and the target's project in `POST /upload-intents`. A token whose project access is revoked after it created something there can still see that response for 24 hours. This cannot be exploited: it only gets its own earlier response, which it already knew; nothing new is created, and a replayed upload URL checks the issuer's rights again on `PUT` (ADR 0009), so nothing is uploaded after the revocation.
- **Table `idempotency_keys`**: `actor`, `route`, `key` (primary key), `claim`, `fingerprint`, `response_status`, `response_body` (JSON), `expires_at`, `created_at`. The logic is in `packages/core/src/db/idempotency.ts`, the HTTP side in `apps/server/src/idempotency.ts`.

### Upload intents without a signature in the database

- For `POST /upload-intents` the middleware stores only the intent's ID, never the signed URL. A replay derives the response again from the stored intent (`id`, `url` with a fresh signature, `method`, `expiresAt`); the signature depends only on the secret and the ID (ADR 0009) and is the same. Someone reading the database finds no usable upload URL.
- **Expired or gone:** if the intent expired unused or no longer exists, the replay gives 410 `intent_expired` instead of a URL that no longer works; the client creates a new one with a new key. A used intent returns the same URL; its `PUT` answers `url_used`.
- **Lost response to the `PUT`.** The URL can be used once (ADR 0009). If the upload arrived but the response did not, a second `PUT` gives 403 `url_used`, and `error.details` names the version or candidate that was created (`{ kind, versionId, assetId, ref, number }`). Replaying `POST /upload-intents` with the same key returns the same, already used URL, so its `PUT` gives the same information. The descriptions of the MCP tools `upload_version` and `add_candidates` explain this.

### Clients

- **`@quirkfish/kiste-api`**: `uploadVersion` and `createUploadIntent` send a key automatically, a new one per call (`newIdempotencyKey`: 128 random bits as hex from `crypto.getRandomValues`, because browsers offer `randomUUID` only in secure contexts and Kiste also runs over `http://` on a LAN). A caller that repeats an operation across calls (a new run of `kiste push` after a failure) passes `idempotencyKey`.
- **Web UI**: each upload in the upload bar has one key that stays the same across retries ("Retry" and resuming after `online`); a new upload of the same file gets a new one.

### Error kinds and retries in the upload client

- The helpers (`uploadBlob`, `uploadVersion`, `createUploadIntent`, `createDownloadUrl`, downloads) throw three distinguishable error kinds, by `instanceof` or `kind`: `KisteApiError` (`http`, a response with an error status, `status` and `code`), `KisteNetworkError` (`network`, no response, the `fetch` error in `cause`) and `KisteProtocolError` (`protocol`, a response that does not fit: no JSON, invalid upload offset, no progress, missing hash, a location outside the API). A cancellation stays the signal's reason. `api` (openapi-fetch) is unchanged: errors are in the result, and `unwrap` turns them into `KisteApiError`.
- **Retried** is what can change on a retry (`isTransient`): network and protocol errors, 502, 503, 504 and 409 `idempotency_in_progress`. The exception is an upload location outside the API (`KisteProtocolError` with `transient: false`): each attempt would only create another tus upload, and the web UI does not resume such an upload by itself either. Other errors, including the timeout of a caller's own `fetch` (CLI), go to the caller at once. Retried are the tus chunks (resumed via HEAD), `PUT /blobs` (same content, same blob) and the creating step in `uploadVersion` and `createUploadIntent` (with a key).
- **Configurable budget**: `retries` (default 3 per step) and `retryDelayMs` (default 1 s, doubling, at most 30 s). The web UI and the CLI use 6 retries (about one minute), so that a server restart does not make an upload fail.
- **The web UI resumes**: when the browser reports `online`, the upload bar retries the uploads that failed on the connection or a transient response; refused (4xx, 500) and unreadable files stay as they are. After a protocol error it forgets the file's tus state, and the next attempt starts from the beginning (otherwise resuming would lead back to the same error, for example a missing hash).
- The CLI (ADR 0010) maps the three kinds to its own errors with `describeFailure` (`server`, `network`, `unauthorized` …), without printing helper messages that could quote values from the response.

### Jobs

- **`maxAttempts` always applies**: when the lock of a running job expires and it has no attempts left, it fails (`job_interrupted`) instead of being handed out again; the same at startup in `releaseRunningJobs`. A job that crashes the process can therefore crash it at most `maxAttempts` times; since #11 a lost job gets at most 2 attempts (`MAX_INTERRUPTED_ATTEMPTS`), while an error that is reported normally is still retried up to `maxAttempts`. `claimJob` only writes when such a job exists, so a pass without work (every second) stays a read.
- **Parsers in a process of their own** (#11): the time limits are timers on the server's one event loop and cannot fire while synchronous code holds it, so a crafted file could freeze the whole instance (S-02 of the security review, #8). The parsers of `extractMetadata` (PNG text chunks, generators, glTF metrics; `packages/core/src/metadata-parse.ts`) therefore run in a child process (`metadata-child.ts`) with a heap limit of 256 MB (`PARSER_HEAP_MB`); at the time limit it is killed (warning `metadata_timeout` or `preview_timeout`, as before), and if it runs out of memory only it ends (warning `metadata_unreadable`). A worker thread with `resourceLimits` was tried first and rejected: V8 aborts the whole process when a worker's heap limit is hit while it allocates strings. Up to two processes stay ready for the next file, so a run of many images does not start one process per image; the file goes over IPC as a copy; sharp (image size, thumbnails) already works off the main thread and stays there, OBJ and STL are read as a stream that yields between chunks.
- **Time limit per job**: 5 minutes by default, 2 minutes for thumbnails (`VERSION_JOB_TIME_LIMITS`). After that the job fails for good (`job_timeout`, no retry: the same image would hang again), and the worker moves on. A handler cannot be aborted; the worker fires its `signal`, after which `createThumbnails` and `applyAutoMetadata` write nothing more, and each sharp run for thumbnails has the same limit (`timeout`) so it does not occupy a thread forever. Every limit must be shorter than the lock (`leaseMs`, 10 minutes), otherwise another pass would take over a job that is still running; `createWorker` checks this.
- Also final, without retry, is what a new attempt cannot change: an image over 100 MB (`image_too_large`) and an unknown job type (`unknown_job_type`). Every other error (`job_failed`) is retried up to `maxAttempts`.
- **In one transaction**: whoever creates versions enqueues their jobs in the same transaction (`createVersions`, ADR 0009, also for many candidates at once); this includes promoting (`promote` in `packages/core/src/versions.ts`) and regenerating renditions.

### Notices and errors as codes

- Metadata warnings (`metadata.auto.warnings`) and job errors are **codes with parameters** instead of sentences: `{ code, params? }` (`Notice`); parameters are values (`maxMb`, `seconds`, `type`, a library's message as `detail`). Kiste's own errors (`DomainError`) never appear as a sentence in `detail`, only with their code (`errorDetail`); a file missing in storage has its own code (`blob_missing`). Notices and job errors share their texts, and a code may be in both lists. The codes live in `@kiste/core` (`METADATA_WARNING_CODES`, `JOB_ERROR_CODES`); a new code goes there and, with texts under `notices.<code>`, into both locale files of the web UI. A test checks that the texts exist.
- Jobs store the code in `jobs.error_code` and `jobs.error_params`; `jobs.error` stays the technical message for logs. `RenditionList.error` is a `Notice`, or the plain text for rows from before the codes.
- **Old data**: the web UI recognises the German sentences the server used to store and shows them as codes in the UI language (`apps/web/src/lib/notices.ts`); any other text (for example a sharp message) stays as it is. The data itself is unchanged.

### Web: polling renditions

- While renditions are being generated, the web UI polls with backoff: a quarter of the time waited so far, at least 2 s, at most 30 s, and not at all after 15 minutes (a focus change still triggers a fetch). It counts the time since the first `pending` response, not the number of polls, because the upload watcher polls the same cache entry.

### Reasons

- **The key comes from the client** instead of the server detecting equal requests: only the client knows whether two equal requests are one operation or two (two uploads of the same file are allowed and give two versions). The pattern is common (Stripe, the IETF draft `Idempotency-Key`).
- **Actor including the token**: otherwise an agent with several tokens (for example one per machine) could see the responses of another token through a guessed or reused key, including one restricted to other projects.
- **Claim in a transaction**: the simplest lock that works across processes (primary key and transaction). It used to happen before the body was read, to also cover slow bodies; since issue #9 the bounded body comes first, because hashing an unread body of any content type let one request make the server buffer without limit.
- **Store only success**: an error is usually fixable (blob missing, slug taken); if it were stored, the client would need a new key after the fix and lose the protection.
- **Derive the signature again**: keeps secrets that are valid for up to an hour out of the database, without the client noticing.
- **Codes instead of sentences**: the UI decides the language, not the server, and agents can react to codes. A sentence in the database would have stayed German in the English UI.
- **Final time limit**: an image on which sharp hangs for two minutes hangs again on the next attempt; five attempts would block the queue for ten minutes. Regenerating (F-85) stays possible.

## Rejected

- **Mandatory key**: would break all existing scripts; without a key the routes behave as before.
- **Storing errors** (Stripe also stores 4xx): see reasons.
- **In-process lock** (a `Set` as for uploads, ADR 0009): would only hold per process, and the row for the response is needed anyway.
- **Storing the response with the URL**: a secret in the database.
- **Fingerprint over normalised JSON**: a retry sends the same bytes; normalising costs time and would hide real differences (order of candidates).
- **Rewriting old sentences into codes by migration**: rebuilding JSON in `versions.metadata` with SQL is error-prone; the web UI recognises the few known sentences.
- **Aborting a hanging job**: a running promise cannot be stopped in Node; a separate process per job would be too heavy for N-2.

## Consequences

- New: table `idempotency_keys`, columns `jobs.error_code` and `jobs.error_params`, error codes `invalid_idempotency_key` (400), `idempotency_in_progress` (409), `intent_expired` (410), `idempotency_key_reused` (422), header `Idempotent-Replayed` (documented on the responses in OpenAPI). `RenditionList.error` is `Notice | string` instead of `string`; `metadata.auto.warnings` contains `Notice` objects instead of sentences.
- A replay returns the state of back then (for example the asset as it was when created), not the current one.
- One row per successful request with a key, for 24 hours; with many agents the table grows with a day's upload rate.
- A job that takes longer than its limit fails, even if it would have finished; the limit has to fit the hardware.
- If several server processes run (not planned, N-2), idempotency stays safe (database), but `releaseRunningJobs` at startup would still take the other processes' jobs.
- If a handler throws **after** committing its change (for example while building the response), `idempotent()` releases the key (`releaseIdempotencyKey` in `apps/server/src/idempotency.ts`), and a retry with the same key creates a second time. No route reaches this today; the routes for invitations, members and reset links deliberately have no `idempotent()`. There is no clean generic solution. Whoever attaches `idempotent()` to a new creating route checks that its handler cannot throw after the commit.
