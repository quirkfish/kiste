# ADR 0017: Accounts, invitations and password reset

- Status: accepted
- Date: 2026-10-20
- Amends [ADR 0004](0004-sessions-for-web-tokens-for-agents.md) (checks at first setup; the login lock can be reset from outside) and [ADR 0008](0008-api-tokens-scopes-and-project-restriction.md) (disabled users, token revocation).
- Amended 2026-12-21: session hygiene and the login lock, decisions D-7 and D-9 of the security review (see the last section).
- Amended by: [ADR 0038](0038-setup-and-connecting-an-agent.md) (first setup with a setup code; without `KISTE_PUBLIC_URL` a link carries the address its issuer uses)

## Context

F-70 and F-71 ask for accounts for several humans: invitation by link from admins, password reset by an admin. Until this ADR exactly one human came into being through the API, the first admin via `POST /setup` (ADR 0004); agents are created with `POST /agents` (ADR 0008). There was no way to create, edit, disable or demote humans, and none to set someone else's password. If the only admin lost their password, only a database edit helped. Project roles ([ADR 0016](0016-project-roles-and-membership.md)) make further accounts necessary.

Some gaps in the existing code would have multiplied with a second way to create accounts: the minimum password length was checked only in the route, not in core; first setup did not check whether an agent already had the chosen handle (500 on the UNIQUE violation); there were no reserved handles; the login lock could not be reset from outside. The request logger writes the path of every request (never query, body or fragment), so a token in the path would end up in every log, including reverse-proxy logs.

N-5 requires that Kiste works without external services, and sending email is P2 (F-71): the admin passes the link on through a channel of their choice.

## Decision

### Ways to get an account

| Account | Way | Who |
|---|---|---|
| first human | `POST /setup` (ADR 0004; handle and password rules as below) | admin token, once |
| further humans | invitation (`account_links.kind = invite`) | global admins: admin session or admin token (`adminOnly`) |
| agents | `POST /agents` (ADR 0008) | global admins |

- No initial password, no self-registration, no links for several people. Only global admins invite. Project admins can add humans they see in `GET /users` to their projects (ADR 0016); everyone else, especially new accounts, is added by a global admin, either with the invitation's memberships or with `POST /projects/{project}/members`.
- **Agents are not invited,** have no password and therefore no reset link. An agent as the target of an `/accounts` route is 404, mirroring how agent routes reject humans. Agents have no memberships (ADR 0016).
- **An invitation is single-use and never carries the admin flag.** Promotion happens afterwards with `PATCH /accounts/{id}`. Optionally it carries memberships `[{ project, role }]` (project as ID or slug, role one of the four project roles, at most 100 entries, each project at most once). When issuing: unknown or duplicate project 422 `invalid`; an unknown role or more than 100 entries 400; an archived project is valid. The memberships are created in the account's transaction via `setMember` (ADR 0016). Without memberships the new account sees nothing. A project that no longer exists at acceptance is skipped instead of failing the acceptance.
- **The invited person picks handle and name when accepting.** The admin can suggest a name (`suggestedName`) but cannot reserve a handle; a reservation would need a second namespace made of open invitations. The web UI pre-fills the handle from the name.
- **A password reset is a single-use link** from the same table (`kind = reset`), not a temporary password: no admin ever knows a password, and no "change on first login" flag is needed.

### Table `account_links`

| Column | Type | Meaning |
|---|---|---|
| `id` | text, PK | UUIDv7 |
| `kind` | text, not null | `invite` or `reset` |
| `token_sha256` | text, not null, unique | SHA-256 of the token, hex (like `api_tokens`) |
| `user_id` | text → `users`, null | `reset` only: the account |
| `created_by` | text → `users`, null | issuer; `null` = admin token |
| `note` | text, not null, default `''` | note for the admin list, at most 200 characters; the recipient never sees it |
| `suggested_name` | text, null | `invite` only: pre-filled name |
| `memberships` | json, not null, default `[]` | `invite` only: `[{ projectId, role }]`, stored as checked IDs |
| `expires_at` | integer (ms), not null | |
| `used_at` | integer (ms), null | |
| `used_by` | text → `users`, null | `invite`: the new user; `reset`: the same account |
| `revoked_at` | integer (ms), null | |
| `created_at` | integer (ms), not null | |

Indexes on `user_id` and `expires_at`; `CHECK ((kind = 'reset') = (user_id IS NOT NULL))`. **Deliberately no `is_admin` and no `handle`:** a link can carry neither an admin account nor a pre-assigned name. One table instead of two, because creation, hash lookup, single use, expiry and revocation are the same; only acceptance branches.

### Token and link

- **Format:** `inv_` (invitation) or `rst_` (reset) plus 32 random bytes as base64url (43 characters), i.e. 256 bits. Not `kiste_`: a link token must never look like an API token, and a mixed-up one works nowhere.
- **Only the SHA-256 is stored** (hex); lookup goes through the unique index and is confirmed with `timingSafeEqual` (as for API tokens, ADR 0008). No Argon2: the secret has 256 bits. The token appears **in plain text exactly once**, in the response that issues it (`token` and `url`). There is no "show link again"; the admin revokes and issues a new one.
- **Link:** `<KISTE_PUBLIC_URL>/invitation#t=<token>` for both kinds (the page adapts to the kind that `lookup` reports). It is built from `KISTE_PUBLIC_URL`, never from the `Host` header. The page `/invitation` has **no path parameter**: a token in the path would land in the request log and in every proxy log.
- **Token in the fragment, acceptance by `POST` with the token in the body.** A fragment never reaches the server. The page reads it once, removes it from the address bar and keeps it only in component memory: never in the query cache, `localStorage`, `sessionStorage` or any URL. A reload afterwards shows the error state; the link from the message opens again, because only acceptance consumes it. The app shell also sets `Referrer-Policy: same-origin`. A test asserts that the token appears in no log line and in no response other than the issuing one, including the `details` of a `validation_failed`.
- **No `Idempotency-Key`** on these routes: ADR 0011 stores the response, and it would contain the token. If the response was lost, the admin revokes and issues again.

### Lifecycle

| Status (derived, never stored) | Condition, checked in this order |
|---|---|
| `used` | `used_at` set |
| `revoked` | `revoked_at` set |
| `expired` | `expires_at <= now` |
| `pending` | otherwise |

- **Expiry, never unlimited:** invitation `expiresInDays` ∈ {1, 7, 30}, default 7; reset `expiresInHours` 1 to 168, default 24.
- **Single use through an atomic claim** with all conditions in the `WHERE`:

  ```sql
  UPDATE account_links SET used_at = :now
  WHERE id = :id AND used_at IS NULL AND revoked_at IS NULL AND expires_at > :now
  RETURNING *
  ```

  A link that expires or is revoked between `lookup` and acceptance no longer redeems.
- **A new reset link revokes open reset links of the same account** in the same transaction (at most one is open). Disabling the account revokes them too.
- **Revocation** sets `revoked_at`, is idempotent and leaves a used link used.
- **Cleanup on issue** (no job, like sessions): each issue deletes rows that expired more than 30 days ago. Who did what and when is in the audit log (ADR 0018), not in this table.

### Routes

All under `/api/v1`. "Admin" means `adminOnly`: admin session or admin token, never an API token (ADR 0008).

| Route | `ROUTE_ACCESS` | Who | Purpose |
|---|---|---|---|
| `POST /invitations` | `no-token` | admin | Issue an invitation. Body `{ note?, suggestedName?, expiresInDays?, memberships? }`; 201 `{ id, url, token, expiresAt, … }`. **409 `setup_required` while no human exists** (otherwise acceptance could create the first human without admin rights, and `/setup` would close) |
| `GET /invitations` | `no-token` | admin | Invitations, newest first, with `status`, issuer, user and memberships (with project names); never token or hash |
| `POST /invitations/{id}/revoke` | `no-token` | admin | Revoke |
| `GET /accounts` | `no-token` | admin | `{ items }`: all humans, disabled ones included, by handle: `id, handle, name, isAdmin, disabledAt, createdAt, lastActiveAt` and `resetLink` (`{ expiresAt }` for an open reset link, else `null`; never the token) |
| `PATCH /accounts/{id}` | `no-token` | admin | `{ name?, isAdmin? }`, at least one field, strict (a `handle` or `email` in the body gives 400); both fields in one transaction |
| `POST /accounts/{id}/disable`, `…/enable` | `no-token` | admin | Disable, enable; idempotent (200) |
| `POST /accounts/{id}/password-reset` | `no-token` | admin | Issue a reset link. Body `{ revokeTokens?, expiresInHours? }`, strict; 201 `{ id, url, token, expiresAt, revokedTokens }`; 409 `account_disabled` for a disabled account |
| `PATCH /auth/me` | `no-token` | session only | `{ name }`, strict: own name; the handle stays fixed; the admin token gets 403 `forbidden` |
| `POST /account-links/lookup` | **`public`** | anyone | Body `{ token }`; 200 `{ kind, expiresAt, suggestedName?, invitedBy?, account? }`, otherwise 404 |
| `POST /account-links/redeem` | **`public`** | anyone | Acceptance (below); sets the session cookie |

- `lookup` consumes nothing and checks validity like acceptance (status `pending`; for `reset`, account not disabled). For `invite` it returns the suggested name and the issuer (`invitedBy`: handle and name, `null` for the admin token); for `reset` the account (handle and name). **Never projects, note or role:** a leaked link must reveal nothing about projects.
- `lastActiveAt` is the latest of `sessions.last_seen_at` (written at most hourly) and `api_tokens.last_used_at` (at most every minute), `null` without use.
- **The origin check applies to both public POST routes:** `authenticate` runs it before the public-route test, as for `POST /auth/login`. A POST with a cookie or `Origin` that does not match the origin of `KISTE_PUBLIC_URL` gives 403 `forbidden`; without both (curl) it is processed. Requests with an `Authorization` header are exempt (ADR 0004). This matters because acceptance sets a cookie: without the check, a foreign page could sign a browser into the attacker's account (login CSRF, ADR 0004).

### Acceptance (`redeem`): cheap before expensive

Body `{ token, password, handle?, name? }`; `handle` and `name` only for `invite`.

1. **Schema (400):** `token` at most 200 characters, `handle` (trimmed, lower-cased, pattern, at most 32), `name`, `password` (12 to 1000 characters).
2. **Check the token:** SHA-256, find the row, status `pending`, for `reset` the account must not be disabled. Otherwise **404 `link_invalid`**, always with the same body. No Argon2 yet. Only now: for `invite` a missing `handle` or `name`, or for `reset` either one present, gives 422 `invalid`.
3. **Check the handle** (`invite` only): reserved 422 `handle_reserved`, taken 409 `handle_taken`, both **before** hashing.
4. **Hash the password** outside the transaction.
5. **Transaction** (synchronous): for `invite` there must already be a human, otherwise 404 `link_invalid` (second safeguard next to the 409 of `POST /invitations`). Then the claim; no hit means 404 `link_invalid` (a concurrent request was faster). `invite`: check the handle again, insert the `users` row (`kind human`, not admin), memberships, `used_by`, audit events. `reset`: set the password hash, **delete all sessions of the account**, `used_by`, audit. **If anything throws, everything rolls back and the link stays valid:** a handle collision does not burn the invitation.
6. **Route:** if the request has a session cookie, that session is deleted (like logout). New session and cookie as at login; 201 with `User` (`invite`) or 200 (`reset`). For `reset`, the login lock for the handle is reset.

Two concurrent acceptances both hash, and the second loses the claim: transactions run one after another on the single SQLite connection (`better-sqlite3`), and the event loop does not interrupt a synchronous transaction. A test runs two acceptances in parallel.

### Handle and password (rules in core, not only in the route)

- **Reserved handles `RESERVED_HANDLES`** in `@kiste/core` (browser-safe): `admin`, `root`, `system`, `kiste`, `me`, `all`, `everyone`, `here`, `channel`, `team`, `anonymous`. `admin` is the display name for actions with the admin token; `root`, `system` and `kiste` are confusing; `me` and `anonymous` are placeholders; `all`, `everyone`, `here`, `channel`, `team` must stay free for future group mentions. Pattern, length (32) and this list are checked for **every new account**: setup, acceptance, `POST /agents` (422 `handle_reserved`). Existing handles are not affected.
- **`assertHandleFree`** runs in the transaction for setup, acceptance and agents (409 `handle_taken`); this also fixes the 500 on a setup/agent collision. In setup it comes after the "already set up" check: a second setup still answers 409 `conflict`. Rows in `users` are never deleted, so a handle stays taken forever, also after disabling. The handle is immutable (mentions, `?creator=`, CLI, MCP), for humans too. No minimum length: `@a` is valid.
- **Password:** `PASSWORD_MIN_LENGTH = 12` and `PASSWORD_MAX_LENGTH = 1000` in `@kiste/core`; **no composition rules and no list of common passwords.** This applies to new passwords: setup, acceptance (invitation and reset) and `POST /auth/password`. Login checks no minimum length, so older shorter passwords keep working until the next change. Core checks the length with `checkNewPassword` (`invalid` with reason `password_too_short` or `password_too_long`); over HTTP the route schema rejects it first with 400 `validation_failed`. The web UI reads the same constants.

### Password reset by an admin

- `POST /accounts/{id}/password-reset` issues a reset link for a human (not disabled, otherwise 409 `account_disabled`); open reset links of the account are revoked.
- **Switch `revokeTokens`, default `false`:** with `true`, all non-revoked personal tokens of the account are revoked **immediately** at issue, not at acceptance; the response gives the count (`revokedTokens`). This also kills presigned URLs issued with those tokens (ADR 0009 re-checks the issuer's token at redemption). Off by default, because a forgotten password should not stop the CLI and MCP setup.
- Acceptance ends **all sessions of the account** and signs the redeemer in with a new one. Personal tokens stay unless revoked by the switch.

### Account management

- **Disabling** (`setUserDisabled`, shared by humans and agents) sets `disabled_at`, **deletes all sessions** (otherwise they would apply again after re-enabling), and for humans revokes open reset links and all active guest links they created (ADR 0019). Personal tokens do not work while the account is disabled but come back on enabling (as for agents, ADR 0008); disabling revokes none. Explicit revocation: the owner via `POST /tokens/{id}/revoke`, an admin for an agent via `POST /agents/{id}/tokens/{tokenId}/revoke`, and an admin for a human's tokens via `revokeTokens` on the reset link. Enabling only clears `disabled_at`. Disabling or enabling twice changes nothing. Authorship stays visible. Everything happens in **one** transaction: if a check fails (`self_change`, `last_admin`), sessions, links and account stay unchanged.
- **Guest links are revoked for good on disabling:** re-enabling would otherwise bring back public access up to 90 days old that no overall list shows.
- **Last admin:** the change is applied in the transaction and counted afterwards: `kind = 'human' AND is_admin AND disabled_at IS NULL AND password_hash IS NOT NULL` must match at least one account, otherwise 409 `last_admin` and rollback. Applies to `isAdmin: false` and to disabling. Since transactions run one after another on the one connection, two concurrent changes never both see the old state.
- **No self-change:** nobody disables or demotes themselves (409 `self_change`), even if other admins exist; this check comes before `last_admin`, so a sole admin sees `self_change`. Renaming and promoting oneself are fine. This is policy, not correctness: the count protects against loss, the lock against accidents. It needs a known acting user; the admin token has none and is subject only to the count. A demoted admin loses rights at once, because `isAdmin` is read fresh on every request.
- **`PATCH /accounts/{id}`** changes only name and `isAdmin`, both **in one transaction** opened by a core function, not the handler. If a check fails, the name stays unchanged too. Each changed field writes one audit row in the same transaction (`user.renamed`, `user.admin_granted`, `user.admin_revoked`); a failed check writes none. Names are not unique; where authorship matters, the web UI shows the handle next to the name.

### Admin token as fallback

The admin token passes `adminOnly` and is the documented way back if all admins lost their password: `GET /accounts`, then `POST /accounts/{id}/password-reset` for an admin, open the link in the browser. If the token itself is lost, a new `KISTE_ADMIN_TOKEN` (it takes precedence over the stored hash) and a restart suffice; no database edit. The token can therefore take over any account; the [configuration docs](../features.md#configuration-and-operations) recommend at least 32 random characters (e.g. `openssl rand -hex 32`). The configured minimum stays 16.

### Login lock

`createPasswordGuard` returns `{ check, reset }` and is built **once** in `createApp`, shared by `authRoutes` and the link routes. `check(handle, password)` is used by login and `POST /auth/password`, which share one counter per handle. `reset(handle)` clears the counter of one handle; accepting a reset calls it, so a user locked out by someone else's attempts does not keep waiting after the admin reset. The limits (10 failures, 15 minutes, in memory) stay (ADR 0004). Acceptance itself has **no lock:** guessing 256 bits is pointless, the expensive step (Argon2) runs only after a valid token and a free handle, and the server knows no client IP (no `Forwarded`, no proxy configuration). The admin token has no lock either (see Consequences).

### Error codes

As `DomainError` with `reason`. New codes have texts in both web UI languages under `errors.*`, because the generic `errors.conflict` says "Kiste is already set up".

| Code | Status | When |
|---|---|---|
| `link_invalid` | 404 | `lookup`, `redeem`: unknown, used, expired or revoked; **one** body for all four |
| `handle_taken` | 409 | handle taken (setup, acceptance, `POST /agents`) |
| `handle_reserved` | 422 | handle on the reserved list |
| `password_too_short` | 422 | core: password under 12 characters; over HTTP the schema catches it first (400 `validation_failed`) |
| `password_too_long` | 422 | core: password over 1000 characters; likewise caught by the schema over HTTP |
| `setup_required` | 409 | `POST /invitations` while no human exists |
| `account_disabled` | 409 | reset link for a disabled account |
| `last_admin` | 409 | the change would leave no active admin |
| `self_change` | 409 | an admin disables or demotes themselves |

Unchanged: `admin_required` and `token_not_allowed` (403) for non-admins and API tokens, `locked` (429), `conflict` (409) for a second setup, `invalid` (422) for a missing `handle` or `name` when accepting an invitation and for `handle` or `name` on a reset link.

### Audit log

Every write function of this ADR takes the optional audit context (ADR 0018) and writes its event in the transaction of the change; if acceptance fails, there is no row either. Events: `invitation.created`, `invitation.revoked`, `invitation.redeemed` (with `user.created` and one `member.added` per membership), `reset.issued` (with the number of revoked tokens), `reset.redeemed` (with the number of ended sessions; no `password.changed`: one change, one row), `user.disabled` and `user.enabled` (humans and agents, `kind` in the details; `user.disabled` counts ended sessions, revoked reset links and revoked guest links, each revoked guest link also writes `share_link.revoked`), `user.admin_granted`, `user.admin_revoked`, `user.renamed` (also from `PATCH /auth/me`), `password.changed` (only `POST /auth/password`), `setup.completed`; the guard writes `login.locked`. ADR 0018 defines names and scope. The token never appears in an event. The actor of an acceptance is the new or reset account itself.

### Reasons

- **Invitation instead of an initial password:** the admin never knows a password, and there is no forced-change flag. Multi-use team links would be a right to create accounts lying around in a chat history.
- **Reset link instead of a temporary password:** same machinery as the invitation, no password in a chat, no forced change.
- **Fragment and body instead of path:** the request logger writes the path. As a side effect, messenger link previews consume nothing: they fetch the page, but only acceptance consumes, and it needs form input. **Guest links (ADR 0019) do carry their token in the path,** because they must work as a plain `GET` without script and only grant viewing; this link creates an account.
- **Hash and 256 bits:** like API tokens and sessions; reading the database yields no usable link.
- **One 404 for all states:** distinguishing unknown, used, expired and revoked would be an oracle (ADR 0008). The price: the page cannot tell "expired" from "already used"; it lists the possible reasons and suggests asking for a new link.
- **Claim with all conditions:** expiry and revocation in the `WHERE`, not checked beforehand, otherwise a link revoked between check and acceptance would still redeem.
- **Handle chosen at acceptance:** the invited person knows their name best, and a collision does not burn the link because claim and insert roll back together.
- **No admin flag in links:** a leaked link must never create an admin account. Promoting afterwards costs one click.
- **Only global admins invite:** as F-71 says; creating accounts is an operator task. Can be extended if a use case needs it.
- **12 characters:** the lock allows about 960 attempts per handle and day (10 per 15 minutes), and handles are listable (`GET /users`). Eight lower-case characters are too weak for that. 12 is a floor, not a strength measure; a list of common passwords would need a dependency or data and is not worth it for a small team.
- **Cheap before expensive, no lock on acceptance:** a global lock would let anyone lock out legitimate invitees; an IP lock is impossible without the IP.
- **`revokeTokens` immediately and as a switch:** on suspected abuse, revocation should not wait for acceptance; for a simply forgotten password it should not stop the CLI.
- **Count inside the transaction:** only there can no concurrent change overtake the count.
- **Always delete sessions on disabling:** otherwise they would come back on enabling, which nobody expects. Personal tokens come back, as for agents.

## Rejected

- **Account with an initial password set by the admin** (also as an option): the admin knows a password, and a forced-change flag is needed.
- **Temporary password on reset:** see Reasons.
- **Admin sets or reserves the handle:** a second namespace, for no gain the admin needs.
- **Admin flag in the invitation:** see Reasons.
- **Multi-use links** (with a count or unlimited): see Reasons.
- **Token in the path** (`GET /invitations/{token}` or a page `/invitation/<token>`): request log and every proxy log.
- **Two tables** (`invitations`, `password_resets`): duplicated code for hash, claim, expiry, revocation and listing.
- **Different responses per state** (404/410/409): oracle.
- **Invitations by project admins:** F-71 names global admins; creating accounts is an operator task. A project admin adds humans they see in `GET /users`, but not new accounts or humans from foreign projects. Adding invisible humans by handle would be a handle oracle (ADR 0016).
- **Sending email:** P2 (F-71), and N-5 requires no external services; `users.email` stays unused, since an address without a use is just extra personal data.
- **`Idempotency-Key` on the link routes:** the stored response would contain the token.
- **Only suspending guest links on disabling** (valid again after enabling): see "Account management".
- **Deleting accounts:** many tables reference `users` by foreign key; only disabling exists. Deletion is decided under F-94.
- **Changeable handles:** mentions are stored as text in comments; a new handle would need rewriting or leave orphaned mentions.
- **Reset always or never revokes tokens:** see Reasons.
- **Keeping the minimum password length at 8, or 10:** see Reasons; 10 would be the compromise if 12 proves a burden.
- **A lock or rate limit on `redeem`:** see Reasons.

## Consequences

- **Visible changes to existing behaviour:** new passwords need 12 characters (setup, change); `admin` and the other reserved handles are no longer possible for new accounts, also not for the first admin; the setup/agent collision gives 409 `handle_taken` instead of 500; creating an agent with a taken handle reports `handle_taken` instead of `conflict`.
- **Web:** a root route `/invitation` like `/login` (outside the app layout, without path parameter). Acceptance, login and setup clear the query cache, so nothing of the previous user stays in the same browser; if someone is already signed in, the page says that acceptance switches the account. Admin area `/admin` with tabs (users, agents), an invitation dialog that shows the link once (like the token display), account page `/account` for name and password. If `KISTE_PUBLIC_URL` is not HTTPS and not `localhost`, the UI warns when issuing a link (the cookie is then not `Secure`, and the password would travel in clear text); if it points to `localhost`, it warns that others cannot reach it. The `url` returned by the server counts, not `window.location`.
- **Price: an admin can take over any account** by issuing a reset link and redeeming it themselves (the admin token too). The audit log shows `reset.issued`, but not who redeemed it: there is no IP and no user agent. Admins are trusted; the same would hold for a temporary password.
- **Gap: sessions live until acceptance.** A reset link ends other sessions only when redeemed; `revokeTokens` affects only tokens. On suspected abuse, first disable (ends sessions at once and revokes guest links), then enable and immediately issue a link with `revokeTokens`; between enabling and issuing, the tokens are briefly valid again. If that is a problem: add `revokeTokens` to `enable` as well.
- **Gap: open invitations of a disabled admin stay valid;** they belong to the operation, not the issuer. They can be revoked one by one.
- **Gap: the admin token has no lock on failed attempts** (bearer attempts are not counted), and with reset links it can take over any account. A lock under a fixed key would, without an IP, let anyone lock out every unauthenticated request with ten attempts per 15 minutes, including the correct token and thus the fallback. The configured minimum stays 16 characters; a generated token has 43.
- **Known cost of the lock** (ADR 0004): ten failures lock a known handle for 15 minutes; with more accounts this gets more likely. A reset lifts the lock; it lives in memory and is empty after a restart.
- A link is shown only once and, without email, is only as reliable as the admin's channel; expiry and revocation limit the damage.
- The handle namespace stays global: `handle_taken` tells the holder of a valid link that a handle exists, including handles of humans in foreign projects and of disabled accounts (ADR 0016 only limits whom `GET /users` shows).
- **Argon2 is capped (issue #13, verified):** many parallel logins did fill the libuv thread pool (19 MiB per check, the pool shared with all file I/O); 1000 queued attempts made a legitimate login and an `fs.stat` wait seconds. Now at most 2 hashes or checks run at a time (`packages/core/src/db/password-hash.ts`), at most 16 more wait, and anything beyond that gets 429 `busy` with `Retry-After: 2` before any work and before it counts toward the lock: login, password change, first setup and accepting a link alike. The lock map holds at most 10,000 handles; beyond that the oldest entry (by last attempt) goes, instead of a scan of the whole map per attempt. A flood with fresh handles can thereby push out an older lock; a lock per client address would stop that, but the server trusts no proxy header (decision D-7 in issue #8). Remaining gap: a flood still slows sign-in for everyone (the queue is shared), it just no longer stalls file access.

## Amendment 2026-12-21: session hygiene and the login lock (D-7, D-9)

Decided by the owner on 2026-12-21 (issues #40 and #42, from the security review #8).

**Login lock stays per handle (D-7, #40).** Ten failed attempts lock a handle for 15 minutes, whoever makes them, also for the only admin. Kept on purpose:

- **The admin token is the recovery path.** It is never locked (see Consequences) and issues a reset link or does the admin's work through the API ([recovery without an admin account](../features.md#recovery-without-an-admin-account)). An attacker can therefore delay a sign-in, but not take an instance away from its operator.
- **No lock per client address:** Kiste trusts no proxy headers (no `Forwarded`, no trusted-proxy setting). Behind a reverse proxy every request comes from the proxy's address, so a lock per (handle, IP) would be a lock per proxy: the same as now, plus a false sense of protection. A trusted-proxy setting would be a configuration trap of its own.
- **Revisit** with an exponential delay instead of a hard lock (option C in #40) if people report lockouts.

**Session hygiene (D-9, #42).**

- **Own password change revokes open reset links.** `setPassword` (only `POST /auth/password`) ends the other sessions as before and now also revokes the account's open reset link in the same transaction: otherwise a link issued earlier (perhaps because the account was thought compromised) would still replace the password just chosen. `password.changed` counts it (`revokedLinks`).
- **Login ends the replaced session.** `POST /auth/login` deletes the session of a session cookie sent along before it sets the new one, as accepting a link already did (step 6 of acceptance). A failed login leaves it alone. So a shared browser does not leave a valid session row behind that only the cookie forgot.
- **Disabling revokes the invitations the human issued.** An invitation creates an account with memberships its issuer chose; a disabled admin's must not. Disabling a human revokes their open invitations in the same transaction (one `invitation.revoked` row each, `user.disabled` counts them as `revokedInvitations`). Final like guest links: enabling does not revive them, the admin issues new ones.
- **Demoting does too** (added after the security review of #66 and #71). Only admins invite, so taking a human's admin rights away revokes their open invitations in the same way (`user.admin_revoked` counts them as `revokedInvitations`); granting the rights again does not revive them. As a second safeguard, looking up and redeeming an invitation checks that its issuer is still an active admin (`link_invalid` otherwise); an invitation of the admin token (no issuer) stays valid.
- **`Cache-Control` of files on session routes** was already `private, max-age=31536000, immutable` (`IMMUTABLE_CACHE` in `download.ts`, since the files were first served): a shared cache never stores them, the browser keeps them because a SHA-256 never changes. Kept as it is; a test now covers the header on the file routes of a session.
