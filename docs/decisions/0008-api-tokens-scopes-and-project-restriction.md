# ADR 0008: API tokens, scopes and project restriction

- Status: accepted
- Date: 2026-10-19
- Amended by: [ADR 0016](0016-project-roles-and-membership.md) (project roles, project checks for sessions, minimum role per route, floor rule for blob routes), [ADR 0017](0017-accounts-invitation-and-reset.md) (accounts, disabled users), [ADR 0018](0018-audit-log.md) (audit log), [ADR 0020](0020-choice-with-agent-favorite.md) (agents create projects), [ADR 0033](0033-blob-access-and-judged-versions.md) (blobs only with access: referenced in a reachable project or uploaded by the actor's user); amended 2026-12-21 by the scope `verdict` (last section); [ADR 0033](0033-blob-access-and-judged-versions.md), amendment: without `verdict` a token also does not change a judged version, and a token with a project list reads only the blobs it uploaded itself; [ADR 0038](0038-setup-and-connecting-an-agent.md) (connecting an agent hands it its token inside a text)

## Context

Agents need their own identities with restricted, revocable tokens (F-73); people need personal tokens for CLI and MCP (F-74). [ADR 0004](0004-sessions-for-web-tokens-for-agents.md) announced bearer tokens stored only as hashes; N-4 requires this.

Permission checks must not be scattered across route files, and nothing may let a route forget its permission. The API has many operations, plus hand-registered routes (files of a version, tus uploads).

## Decision

### Identities and tokens

- **Agents are users** with `kind = agent`: no password, never admin, they work only with tokens. Only an admin session or the admin token may create (name, handle), rename and disable them (`/agents`). **Renaming changes only the name**: the handle stays stable because @mentions, history and the creator search use it.
- **`users.disabled_at`**: a disabled user cannot sign in (same answer as a wrong password), their sessions are not valid (disabling an agent deletes them), none of their tokens are valid, and they are missing from `GET /users`. They stay visible as author and creator. Re-enabled, their tokens that are neither revoked nor expired are valid again.
- **Table `api_tokens`**: `user_id`, `name`, `token_sha256` (hex, unique), `prefix`, `scopes` (JSON), `project_ids` (JSON, empty = all), `expires_at` (empty = never), `revoked_at`, `last_used_at`, `created_at`.
- **Format:** `kiste_` + 32 random bytes as base64url (43 characters). Only the SHA-256 is stored, plus the first eight characters after `kiste_` as a visible prefix so a token can be recognized in lists. The plain token appears exactly once in a response, at creation.
- **Revoking** sets `revoked_at`; the row stays so the list shows what existed. **`last_used_at`** is written at most once per minute (N-2), like `last_seen_at` for sessions once per hour.
- **Who manages tokens:** every person manages their own tokens with their session (`/tokens`); the admin token has no user and so no tokens of its own. Admins (session or admin token) manage agent tokens (`/agents/{id}/tokens`), so with the admin token also by script. **Tokens never manage tokens or agents**, not even an admin's personal token.

### Checking a bearer token

- `authenticate` first compares every bearer token in constant time with the admin token. Any other token is looked up as an API token by its SHA-256, and the hit is compared again with `timingSafeEqual`.
- **No oracle:** unknown, revoked, expired, or user disabled all give the same answer: 401 `unauthorized` with the same message. The index lookup can at most reveal through timing how many characters of a hash match; that does not help to find a token with 256 random bits.

### Actor

- One actor per request (ADR 0004), now with origin, rights and projects:

  | `kind` | Origin | Scopes | Projects | `isAdmin` |
  |---|---|---|---|---|
  | `admin` | admin token, no user | all | all | yes |
  | `session` | session cookie | all | by role (ADR 0016) | as the account |
  | `token` | API token | the token's | the token's (empty = all), limited by role (ADR 0016) | **never** |

- **Token actors are never admin**, not even an admin's personal token: a lost CLI or MCP token must not create agents, issue new tokens or edit other people's comments. Admin actions need an admin session or the admin token. `user.isAdmin` remains a property of the account.
- `actingUser(actor)` is the single mapping to the domain logic (acting user, moderation rights).
- **`GET /auth/me`** works with every actor, even with a token without a matching scope (the basis for `kiste whoami`): kind of sign-in (`auth`), user (`null` for the admin token), `isAdmin` of this request, scopes, projects and the token used (name, prefix, expiry).

### Scopes

- Three scopes (F-73): **`read`** reads (including files, renditions, comments, history); **`write`** creates, uploads (`/blobs`, tus), changes, archives, moves, sets status and tags, and regenerates renditions; **`comment`** creates, edits, deletes, resolves and reopens comments.
- **One central table** `ROUTE_ACCESS` (`apps/server/src/scopes.ts`). Key: the registered method and path of the route as Hono knows it (`GET /api/v1/assets/:id`, `ALL /api/v1/uploads/*`). Values: `public` (no sign-in), `any` (any actor), `no-token` (never with an API token), or scopes plus a project rule. If a route needs several scopes, a token needs all of them.
- **The `authorize` middleware** runs right after `authenticate`. A token without the scope gets 403 `insufficient_scope` with `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` (RFC 6750) before the handler or validation runs. For `no-token`: 403 `token_not_allowed`. How sessions are checked against the same table is defined in ADR 0016.
- **Fail closed:** if a registered API route has no entry, every token gets 403 `token_not_allowed` (a session gets 403 `route_not_registered`). A test lists all registered routes, including the hand-registered ones, and fails if one is missing or an entry belongs to no route. The middleware finds the route that answers a request among the matching routes: the first one under `/api/v1` that is not a middleware marked with `apiMiddleware`. A later `router.all("/*")` would therefore also be a route that needs an entry.
- The table also defines the public routes (`PUBLIC_ROUTES` for `authenticate`).

### Project restriction

- `project_ids` is a JSON array on the token, not a join table. At creation, IDs or slugs are accepted; checked IDs are stored. Empty means all projects.
- **One check** `mayAccessProject(actor, projectId)` (`apps/server/src/access.ts`); the filters of the core functions take the same list of allowed projects (`projectIds` for `listAssets`, `searchAssets`, `suggestTags`, `listProjects`, `getProject`, `getAssetByRef`; not part of the API).
- **Foreign means 404, not 403**, with exactly the answer the route gives for an unknown object. So a restricted token does not reveal whether a project or asset exists.
- The table names the **project rule** per route:
  - `path`: the path names the object (`/projects/{project}`, `/assets/{id}`, `/candidate-sets/{id}`, `/comments/{id}`). `authorize` looks up its project; foreign or unknown gives 404 "project/asset/candidate set/comment not found" before the handler runs.
  - `handler`: the project comes from query or body, or the route returns a list. `GET /projects`, `GET /assets`, `GET /search` and `GET /tags` filter; `?project=`, `POST /assets` and the target of `POST /assets/{id}/move` (the path checks the source) give 404 like an unknown project. **Creating projects** is open only to agent tokens without project restriction ([ADR 0020](0020-choice-with-agent-favorite.md)); every other token gets 403 `token_not_allowed`.
  - `none`: the route has no project (`/users`, `/blobs`, `/uploads`).
- **Blob routes without a project:** `GET /blobs/{sha256}` needs `read`, `PUT /blobs` and tus need `write`, but there is no project check (ADR 0016 adds a floor rule: the role in at least one reachable project). Blobs are content-addressed and deduplicated, so they often belong to versions in several projects; a freshly uploaded blob belongs to no version yet, because the upload comes before the version is created. Only someone who has the file, or saw its SHA-256 in a response they were allowed to see, knows it. Checking all versions and renditions on every download would cost a query with joins and gain little. *(Amended by ADR 0033: a blob is readable and attachable only if a version in a reachable project references it or the actor's user uploaded it; otherwise 404 or "Unknown blobs".)*

### Status rule

- Actors whose user has `kind = agent` may only set `draft` and `review`; `approved` and `rejected` give 403 `agent_status_forbidden`, even if the version already has that status. The rule lives in `setVersionStatus` (core) and so applies to every path, not only to tokens.

### Error codes

New: `insufficient_scope`, `token_not_allowed`, `admin_required` (403 for agent management without admin rights) and `agent_status_forbidden`, with German and English texts in the web UI. `DomainError` has an optional, more precise `reason` that the API reports instead of `code`.

### MCP

- **`/mcp`** (F-63, [ADR 0001](0001-tech-stack.md)): Streamable HTTP inside the server process, using `@modelcontextprotocol/sdk`. **Stateless**: a new MCP server and transport per request, no session ID, responses as JSON instead of SSE. Only `POST`; `GET` (SSE stream) and `DELETE` (end session) do not exist without sessions and get 405, as the specification allows.
- **MCP tools are API calls made with the caller's token.** Each tool calls the app's own REST API (`app.request`, no network) and passes exactly the `Authorization` header of the MCP request, nothing else from it (no cookies, no `Origin`). So the scope table, project restriction, status rule, validation, idempotency ([ADR 0011](0011-idempotency-and-robustness.md)) and error codes of the routes apply unchanged; no tool has its own permission check or reaches the database past the API. The request ID of the MCP request is passed on, so the log shows a tool's calls together.
- A tool can therefore do at most what **all its calls together** need. Tools that take a reference `project/asset` (or an ID) resolve it via `GET /assets/by-ref` or `GET /assets/{id}` and so also need `read`, for example `upload_version` (`read` and `write`) or `add_comment` (`read` and `comment`). Tools without a reference need only their own scope, for example `create_asset` (`write`) or `resolve_comment` (`comment`). Each tool description names its scopes.
- **Sign-in at the endpoint** uses the same logic as the API (`bearerActor`): a valid bearer token, otherwise 401 with `WWW-Authenticate`. **Cookies do not count**, not even with a matching `Origin`: a browser never sends the token by itself, so CSRF is ruled out, and a preflight (`OPTIONS`) also gets 401 without CORS headers.
- **The admin token gets 403 `api_token_required`.** `GET /feedback/open` rejects it for the same reason, but with 403 `forbidden`; the code `api_token_required` exists only at the MCP endpoint. The admin token has no user to whom Kiste could attribute uploads, comments and open feedback (creator and author would be empty, `list_open_feedback` would never work), it could approve and reject, and it does not belong in an agent's configuration, which often sits as plain text in a file (`.mcp.json`). MCP uses agent tokens with scopes and projects, or personal tokens for people.
- **Outside the scope table**, like `GET /cli/kiste.mjs` ([ADR 0010](0010-cli-as-bundle.md)): `/mcp` is not under `/api/v1`, and the API routes the tools call do the permission checks. It is registered before the web app, so it gets neither the app shell CSP nor the SPA fallback; every response is JSON.
- **Body limit** 2 MB, like the API's JSON limit (`JSON_BODY_LIMIT`); larger gives 413 before anything is parsed. Files never go through MCP but through presigned URLs ([ADR 0009](0009-presigned-urls.md)).
- **Output** is compact JSON as text: references and absolute links into the web UI instead of internal fields, users as handles, no raw metadata (`auto.raw`), free-form values (provenance, custom metadata) over 2000 characters replaced by a note. **Errors** are text with the API's code and HTTP status (`Error insufficient_scope (HTTP 403): …`), with an English hint for known codes, and `isError`. Descriptions and hints are in English, like the CLI's output; the server's own messages are German.
- **Tools with `idempotencyKey`** pass it to the route as `Idempotency-Key`, **in a namespace per tool**: `<tool>:<key>`, and for `add_candidates` (one request per file) `add_candidates:<key>:<n>` with the position in the list starting at 1. `upload_version` and `add_candidates` call the same route with the same actor; with the key unchanged and only a number appended, `x-1` in `upload_version` would be the first entry of `x` in `add_candidates` (422 `idempotency_key_reused` instead of a URL). A tool's key is therefore at most 200 characters long. There are no tools for agents, tokens or other administration.
- **Partial success in `add_candidates`:** if the API rejects an entry, the URLs of the entries before it are valid. The error names the entry, and the URLs already issued come along as a second content item (JSON, with a hint on how to continue), so an agent without `idempotencyKey` does not lose them. With a key, after fixing the list the agent gets them back unchanged with the same key and the same list.
- **`resolve_comment` returns no link and no reference**, only ID, asset ID, version and state: both would need another call with `read`, and the tool should work with `comment` alone.
- **`/.well-known/*` answers 404 (JSON)** instead of the web app: MCP clients such as Claude Code look for OAuth metadata there after a 401 (`oauth-protected-resource`, `oauth-authorization-server`); the app shell (200, HTML) would look like broken metadata. Kiste offers no OAuth. The 401 from `/mcp` is therefore a plain bearer challenge (`WWW-Authenticate: Bearer realm="kiste"`, like the API) without `resource_metadata`, which would point to metadata that does not exist.
- Tool inputs come from the same Zod schemas as the routes' (`schemas.ts`); the parameter descriptions are written separately, for agents.
- New error code: `api_token_required` (403), only at the MCP endpoint.

Reasons:

- **One table instead of scopes on each route:** one place where a review sees all rights at once; the hand-registered routes without `createRoute` are included. The test enforces completeness, the runtime blocks when in doubt.
- **Check before the handler:** a token without the scope learns nothing about objects, not even whether an ID is valid. The path rule covers most project-bound routes without the handler having to think about it.
- **404 for foreign projects:** with IDs, slugs and references, 403 would hint that the object exists.
- **JSON instead of a join table:** a token has few projects, the list is read only together with the token, and nobody ever asks "which tokens may access project X".
- **Hash as key:** with 256 random bits the SHA-256 is a sufficient unique key; a token ID inside the token is not needed.
- **MCP through the own API instead of core functions:** the checks live in one place; a tool that rebuilds logic would sooner or later forget one (project of a target asset, idempotency, status rule). F-60 requires the REST API as the only interface, MCP included. The detour costs one routing step per call in the same app, no network.
- **Stateless:** no session store in the process that is lost on restart or grows; every request carries its token. Server-to-agent notifications, which would need sessions, do not exist.

## Rejected

- **Scope as a property on `createRoute`** (OpenAPI extension): spread over many files, and the hand-registered routes would not have it.
- **403 instead of 404 for foreign projects:** reveals existence (see reasons).
- **Finer scopes** (`upload`, `status`, `admin`): F-73 names read, write, comment; finer rights come when a use case needs them.
- **Admin rights for admins' tokens:** privilege escalation through a lost token; admin work goes through the web UI or the admin token.
- **MCP with sessions and SSE:** state in the process for nothing the tools need.
- **Allowing the admin token for MCP:** see above; scripts with the admin token use the API.
- **Tools without `read` for references** (IDs only): agents know assets as `project/asset`, and an agent without `read` cannot read its feedback anyway.

## Consequences

- **Every new route needs an entry in `ROUTE_ACCESS`**, otherwise `access.test.ts` fails and tokens get 403. If a route takes its project from query or body, it is marked `handler` and must check or filter itself (`accessibleProject`, `allowedProjects`, `mayAccessProject`).
- The OpenAPI document does not state a route's scope in machine-readable form; the table is the source.
- A token without `read` can only do what it has a scope for, plus `GET /auth/me`; reading comments needs `read`.
- Anyone who has a file can check with any token with `read` or `write` whether it exists in Kiste (`GET /blobs/{sha256}`, `If-None-Match`); that is the price of deduplication across projects. *(Closed by ADR 0033: a foreign blob answers like an unknown one.)*
- Reading requests write `last_used_at` at most once per minute and token.
- Revoked and expired tokens stay in the table; cleanup only matters with many tokens.
- Presigned URLs check the issuer's token again when they are used: revoked, expired, user disabled, scope, project ([ADR 0009](0009-presigned-urls.md)).
- A new MCP tool needs no entry in `ROUTE_ACCESS`, but every route it calls does. What a route checks applies over MCP too; what it does not check, does not.
- For Claude Code: `claude mcp add --transport http kiste <KISTE_PUBLIC_URL>/mcp --header "Authorization: Bearer <token>"` (see [docs/agents.md](../agents.md)).

## Amendment 2026-12-21: the scope `verdict` (D-2)

Decided by the owner on 2026-12-21 (issue #35, decision D-2 of the security review #8, option C).

**Context.** An AI agent that runs with a human's personal token at `/mcp` could approve and reject versions in that human's name: the status rule only stops tokens of agents (`kind = agent`), and a personal token carried all of its human's rights. Verdicts are the one thing the review flow reserves for humans (ADR 0022, ADR 0025).

**Decision.**

- **A fourth scope `verdict`** (`TOKEN_SCOPES`). It covers the verdicts: `approved` and `rejected` with `POST /assets/{id}/versions/{n}/status`, and a decision on a candidate set (`PUT /candidate-sets/{id}/decision`, both kinds; "None fits" also needs `comment`). It comes on top of `write`, never instead: the routes still need `write` in the scope table, and the handler adds `verdict` with `requireScope` (403 `insufficient_scope`, `WWW-Authenticate` names e.g. `scope="write verdict"`). The check sits in the handler, after the agent rule, so an agent still gets `agent_status_forbidden` and `agent_decision_forbidden` and is not told to get a broader token. `minRole(["verdict"])` is editor, like `write`.
- **Never by default.** The token form of the web UI offers it from editor but never ticks it; `POST /tokens` takes only what is listed. Sessions and the admin token have it (all scopes), as before.
- **Agent tokens cannot have it:** `createApiToken` refuses it for an agent with 422 `invalid`, and the agent token form does not offer it (`AGENT_TOKEN_SCOPES`). Agents never judge; the status rule stays as the second line.
- **MCP:** `/mcp` builds the server per request knowing the token's scopes. Without `verdict`, `set_status` lists and accepts only `draft` and `review` (the SDK rejects anything else as invalid input); with it, all four. The REST route checks again on every call, so the listing is convenience, not the guard.
- **Existing tokens** were created when the scope did not exist and have only `read`, `write`, `comment`: after the update none of them can approve, reject or decide. Whoever wants that creates a new token with `verdict`. No migration: `api_tokens.scopes` is a JSON list, and a missing entry is a missing scope.

**Rejected.** Never offering verdict tools at `/mcp` for any token (option B): a person who drives Kiste through an AI client on purpose could then never judge from there. Keeping the token's full rights (option A): exactly the risk above.
