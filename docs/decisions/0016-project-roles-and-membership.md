# ADR 0016: Project roles and membership

- Status: accepted
- Date: 2026-10-20
- Amended by [ADR 0020](0020-choice-with-agent-favorite.md): agent tokens without a project restriction may create projects (see "Creating projects, moving, moderation").
- Amended by [ADR 0008](0008-api-tokens-scopes-and-project-restriction.md#amendment-2026-12-21-the-scope-verdict-d-2) (amendment 2026-12-21): with a token, approving, rejecting and deciding a set also need the scope `verdict`, which only a human's personal token can have.
- Amended by [ADR 0036](0036-storage-usage.md): project admins read their project's storage usage (session or admin token, never with a token).
- Amended by [ADR 0035](0035-deleting-archived-projects.md): project admins delete an archived project for good (session or admin token, never with a token).
- Amended by [ADR 0033](0033-blob-access-and-judged-versions.md): a blob is read or attached by SHA-256 only if a version in a reachable project references it or the actor's user uploaded it; agents keep judged versions as they are and do not make rejected ones current.
- Amends [ADR 0004](0004-sessions-for-web-tokens-for-agents.md) (one actor per request, now with a role) and [ADR 0008](0008-api-tokens-scopes-and-project-restriction.md) (project checks for sessions, which ADR 0008 deferred).

## Context

F-72 asks for roles per project. Before this ADR only API tokens were restricted (ADR 0008): sessions and the admin token passed every project check, and every signed-in human could do everything except admin actions. That held only while there was a single human. With invitations (ADR 0017) come viewers, commenters and humans without any project, so every route needs an answer to "who may do this in which project".

Some existing behaviour does not carry over directly:

- On a token, an empty project list means "all projects". A human without membership must see nothing.
- Humans issue personal tokens with any scopes and projects (`POST /tokens`). Without intersecting with the role, a viewer could create a `write` token. Unknown and foreign projects also answered differently (an existence oracle).
- `Idempotency-Key` replays a stored response before the handler checks anything (ADR 0011).
- Some responses had no filter that fits roles: the inbox, `GET /users`, `promoted` on candidates, and the raw `provenance` of a set.
- Blobs belong to no project (ADR 0008).

Accounts, invitation and reset are in [ADR 0017](0017-accounts-invitation-and-reset.md), the audit log in [ADR 0018](0018-audit-log.md), guest links in [ADR 0019](0019-guest-links.md).

## Decision

### Roles

- **Four project roles, each includes the ones below:** `viewer`, `commenter`, `editor`, `project_admin` (`PROJECT_ROLES` in `packages/core/src/roles.ts`). In addition there is the **global admin** (`users.is_admin`): acts as project admin in every project without membership, and may do what belongs to no project (create projects, manage agents and accounts). The admin token is a global admin without a user.
- **The role ladder is the scope ladder** (ADR 0008): viewer acts like `read`, commenter adds `comment`, editor adds `write`, project admin is editor plus project management (edit and archive the project, manage members, moderate other people's comments, move an asset out of the project). A route's minimum role follows from its scopes (`minRole(scopes)`); it is stated explicitly only for the exceptions below. The intersection of token and role is mechanical, and the API gets no second vocabulary next to scopes.
- **Approving and rejecting, keeping candidates, recording the decision of a run: editor and above** (`write` scope). A commenter may only comment.

### Role × action

| Action | Viewer | Commenter | Editor | Project admin | Global admin | API token (human, agent) |
|---|---|---|---|---|---|---|
| Read: project, assets, versions, files, renditions, comments, history, sets, search, tags, open feedback, inbox; issue a download URL | yes | yes | yes | yes | yes | yes (`read`) |
| Read a file by SHA-256 (`GET /blobs/{sha256}`, no project: floor rule) | yes | yes | yes | yes | yes | yes (`read`) |
| List users, @ suggestions (`GET /users`, see "Visibility of other humans") | yes | yes | yes | yes | yes | yes (`read`) |
| Comment, reply, resolve and reopen threads, edit or delete own comment | – | yes | yes | yes | yes | yes (`comment`) |
| Upload (blob, tus, upload intent, version, asset, candidates), edit an asset, tags, version note and metadata, make current, regenerate renditions, archive and restore | – | – | yes | yes | yes | yes (`write`) |
| Set status (all four; agents still only `draft` and `review`, ADR 0008) | – | – | yes | yes | yes | yes (`write`) |
| Create a set, keep candidates, record the decision | – | – | yes | yes | yes | yes (`write`) |
| Edit or delete another person's comment (moderation), delete a root with others' replies | – | – | – | yes | yes | no |
| Move an asset or set | – | – | – | in the source; editor suffices in the target | yes | no |
| Edit project (name, description, color), archive, restore | – | – | – | yes | yes | no |
| Change a project's slug | – | – | – | – | yes | no |
| View and change project members (all four routes) | – | – | – | yes | yes | no |
| Create projects, manage agents and their tokens, invite and manage accounts (ADR 0017) | – | – | – | – | yes | no (ADR 0020: unrestricted agent tokens create projects) |
| Read the audit log (`GET /audit`, ADR 0018) | – | – | – | – | yes (session and admin token) | no |
| Create guest links, list an asset's links (ADR 0019) | – | – | yes | yes | yes (session only) | no |
| Revoke a guest link (ADR 0019) | – | – | only own | yes | yes (session only) | no |
| Own account: password, name, own tokens (ADR 0017) | yes | yes | yes | yes | yes (session only) | no |

Later ADRs add further project-admin actions in the same table (`ROUTE_ACCESS`): deleting an asset for good ([ADR 0024](0024-trash-and-deletion-suggestions.md)), removing a consumer ([ADR 0026](0026-consumers-per-project.md)) and deleting an archived project for good ([ADR 0035](0035-deleting-archived-projects.md)).

The admin token may do everything that needs no user. Inbox, open feedback, own tokens, password and name return 403 `forbidden` for it; `POST /setup` works only with it. The guest-link management routes require a session (ADR 0019); the admin token gets 403 `forbidden` there and reaches guest links only by disabling their creator. The "API token" column applies to personal tokens of humans, admins included, and to agent tokens.

A human without membership may use `GET /auth/me` (open to every signed-in actor), their own account and `GET /users`, and sees nothing else.

Without sign-in: `POST /auth/login`, `POST /auth/logout`, `GET /health`, `GET /openapi.json`, `GET /setup`, redeeming presigned URLs (the issuer's rights count, see below), `POST /account-links/lookup` and `POST /account-links/redeem` (ADR 0017; the link is the authorization) and the guest-link routes under `/shared` (ADR 0019; only the link row counts, the guest is no actor).

### Membership: `project_members`

- **Table `project_members`**: `project_id`, `user_id`, `role` (a value of `PROJECT_ROLES`, checked in core), `created_at`; primary key `(project_id, user_id)`, index on `user_id` for the per-request query. One row per human and project; no row means no access.
- **Humans only:** `setMember` rejects agents (422 `invalid`). Global admins may have rows; they take effect after a demotion. Disabling an account leaves its rows in place; they apply again after re-enabling.
- **Functions** in `packages/core/src/db/members.ts` are synchronous and take a `Conn`, so they run inside a transaction. `setMember` and `removeMember` return the previous role, which feeds the audit events `member.*` (ADR 0018). Accepting an invitation writes memberships atomically with the account through the same function (ADR 0017).
- **The last active project admin is protected:** the only active `project_admin` of a project cannot be demoted or removed (409 `last_project_admin`), not even by a global admin. The count runs in the same transaction and counts only active humans. Removing or demoting a disabled project admin is always allowed. A new project has no project admin; while a project has no active one, any change is allowed, and a global admin sets the first. With a second active project admin, one may demote or remove themselves. This differs from `self_change` for accounts (ADR 0017) on purpose: project admin is not an account property, and any other project admin or global admin can undo a mistake.
- **Routes** (all under `/projects/{project}/members`, all require **project admin**, session or admin token only, path rule):
  - `GET` lists `user`, `role`, `disabledAt`, `createdAt` per member, sorted by handle, disabled members included.
  - `POST` with `{ userId, role }` adds (201; already a member: 409 `already_member`).
  - `PATCH …/{userId}` with `{ role }` changes the role (not a member: 404).
  - `DELETE …/{userId}` removes (204; not a member: 404).
  - `PATCH` and `DELETE` also work on disabled members (cleanup). Listing is project admin too, because the list shows the role and disabled state of others.
- **Whom a project admin can add:** only humans they see in `GET /users`, i.e. members of another of their projects. An invisible, unknown or disabled human gives the same 404 "user not found"; an agent gives 422 `invalid`. A project admin of a single project therefore cannot add anyone new. New humans come in through a global admin: an invitation with memberships (ADR 0017) or `POST …/members`. Only global admins invite. A project admin may grant any role up to project admin.
- **A new project has no members.** Its creator is not added; a global admin acts everywhere anyway.

### Actor, reach and role

Besides `kind`, `user`, `isAdmin`, `scopes` and `projectIds`, the actor (ADR 0004, 0008) carries the role per project (`roles` from memberships, or `fixedRole`, one role in every reachable project) and a cap (`ceiling`).

- **`projectIds` is visibility:** `null` means all projects, including ones created later; `[]` means none. "Empty means all" exists only in the stored value `api_tokens.project_ids`; `tokenActor` translates it. `allowedProjects(actor)` passes visibility to the core filters (`null` becomes `undefined`, `[]` stays `[]`).
- **`isAdmin` is the global admin right of this request** (admin token or admin session, never a token). Moderation, project management and moving depend on the project role instead.
- **In `apps/server/src/access.ts`:** `roleOf(actor, projectId)` returns the effective role (`undefined` if the project is invisible, else the role capped at `ceiling`). `can(actor, scope, projectId)` holds if the token has the scope (sessions have all) and the effective role allows it. `canAnywhere(actor, scope)` holds if this is true in at least one reachable project (floor rule). `mayAccessProject` stays as "visible".

| Actor | `projectIds` | Role in a project | `ceiling` | `isAdmin` |
|---|---|---|---|---|
| Admin token | `null` | project admin everywhere, plus global rights | none | yes |
| Session, global admin | `null` | project admin everywhere | none | yes |
| Session, other human | IDs of their memberships (`[]` without) | role of the membership | none | no |
| Token of a human | the human's visibility intersected with the token's projects; stored empty means the human's whole visibility | the human's role (global admin: project admin) | editor | never |
| Token of an agent | the token's projects (stored empty: `null`, all, including later ones) | editor in every reachable project | editor | never |

**Order for tokens:** first translate the stored value into a visibility (empty: the human's visibility, `null` for global admins and agents; otherwise the token's projects), then intersect with the human's visibility. An empty result stays `[]` and never turns back into `null`; otherwise "token on project A, human now only in B" would become a token for all projects.

### Resolution per request

- **When the actor is built, with one query:** `sessionActor` and `tokenActor` read the memberships of the user. The same builders serve sessions, bearer tokens (including `/mcp`) and the issuer of presigned URLs (ADR 0009). The admin token, global admins and agents need no query.
- **No cache:** the server is one process on synchronous SQLite (N-2), sessions and tokens already cost one join per request, and a cache would need invalidation on every change. Role changes apply with the next request; sessions and tokens need not be invalidated.
- **Split:** pure policy in `packages/core/src/roles.ts` (`PROJECT_ROLES`, `roleAtLeast`, `roleAllows`, `minRole`; browser-safe, the web UI imports it), data access in `packages/core/src/db/members.ts`, the HTTP mapping (404, 403) in `access.ts`. Not in each handler (one would be forgotten) and not in core (core knows no actors).

### Token ∩ role, agents, empty reach

- **Human tokens act as the intersection of scopes, projects and role,** fresh on every request. A token without a project list is never more than the human's visibility. The effective role is at most editor. Missing scope gives 403 `insufficient_scope` (first, ADR 0008); a role too low gives 403 `insufficient_role`. A viewer's `write` token therefore gets `insufficient_role`.
- **Cap at editor:** project management, members, moderation and moving work only with a session (or the admin token), even with a project admin's or global admin's token. Editing, archiving and moving give 403 `insufficient_role`, the member routes 403 `token_not_allowed`, moderation 403 `forbidden`. This extends ADR 0008 (token actors are never admin) to project admins: a leaked CLI token must not change members or delete other people's comments.
- **`POST /tokens`** checks the projects against the human's visibility; foreign projects look like unknown ones (422 `invalid`), so the oracle is gone. Agent tokens issued by admins (`POST /agents/{id}/tokens`) stay unrestricted. Scopes are not trimmed at creation: the intersection is computed per request, so it never goes stale.
- **If a role goes away, the token stays valid** (no 401). Its reach shrinks with the next request, after the last role to nothing (`[]`, not "all"); `GET /auth/me` still works. A token with an explicit list `[A]` whose human loses A sees nothing. It is not revoked automatically; if the role returns, it works again. Disabling an account also only suspends personal tokens (ADR 0008, 0017). To revoke: the human revokes their own token (`POST /tokens/{id}/revoke`), an admin revokes an agent's token, or an admin revokes all personal tokens of an account with the `revokeTokens` switch on the reset link (ADR 0017).
- **Agents (`kind = agent`) have no memberships** and stay token-defined: scopes and `project_ids` (empty = all, including later ones; ADR 0008, `docs/agents.md`). Their role is editor in every reachable project, narrowed further by scope. The status rule (`agent_status_forbidden`) is unchanged.
- **A human without membership sees nothing:** their actor has `projectIds = []`, never `null`. List routes answer 200 with an empty list, every route with an object in the path 404, `GET /auth/me` works. Tests ensure that `[]` is never read as "all".

### Check order and error shape

Per request, in this order:

1. **401 `unauthorized`** (`authenticate`).
2. **Token lock and fail closed** (`authorize`, now for every actor; only the admin token passes right after the route lookup). An API route without an entry in `ROUTE_ACCESS` gives 403 for everyone else: tokens get `token_not_allowed` (also for `no-token` routes and entries with `noToken`, before the scope check), sessions get `route_not_registered`. A test that enumerates all registered routes fails if an entry is missing.
3. **403 `insufficient_scope`**, tokens only, with `WWW-Authenticate` (ADR 0008).
4. **404** if the object in the path is unknown or belongs to no visible project, with the route's usual "not found" message. This applies to every actor with `projectIds !== null`.
5. **403 `insufficient_role`** if visible but the effective role is below the minimum; for routes without a project in the path, the floor rule. `details` names `required` and `role`; for a token whose human would have the role, `limitedBy: "token"`.
6. Route middleware (`adminOnly`: 403 `admin_required`; `idempotent`), validation (400/422), handler.

Five places take their project from the body, the target or the link and check it in the handler, i.e. **after** validation: `POST /assets` (project in the body), `POST /upload-intents` (target), the target project of `POST /assets/{id}/move`, `POST /share-links` and `POST /share-links/{id}/revoke`. Each first gives 404 like an unknown project, then 403 `insufficient_role`, before anything is created (`accessibleProject` and `assertProjectRole` in `access.ts`). An invalid body is 400 for every role there. Before that, the path rule (for `move`, with the source's minimum role) or the floor rule already rejects anyone who is an editor nowhere.

- **404 before 403,** because a 403 for an invisible object would reveal that it exists (ADR 0008). For a visible object a 403 reveals nothing and says what is wrong; a 404 would mislead.
- **New codes:** `insufficient_role` and `route_not_registered` (403), and for members `last_project_admin` and `already_member` (409, `DomainError` with `reason`). OpenAPI error descriptions, MCP tool hints, the CLI and the web UI explain them. Dedicated codes are needed because the web UI shows a bare `forbidden` as the CSRF message.

### Minimum role per route, floor rule

- **`ROUTE_ACCESS` stays the single place.** An entry may carry `role` (minimum role; default `minRole(scopes)`), `floor` (floor rule) and `noToken` (never with a token). Explicit `project_admin`: `PATCH /projects/:project`, archive and unarchive, `POST /assets/:id/move` (source) and the four member routes (listing included). Explicit `editor`: `GET /assets/:id/share-links` (ADR 0019). `PATCH` and `DELETE /comments/:id` need commenter; whether the comment is one's own or someone else's is decided in core with `mayModerate`. `noToken: true` makes a token get 403 `token_not_allowed` before the scope check; sessions go through the path rule and minimum role as usual.
- **A test checks the table against an independent oracle:** minimum role from the scope as a literal plus a short, maintained list of exceptions; no writing entry below commenter, no reading entry above viewer (exceptions: the member list and the guest-link list). Routes without a project in the path must be in an explicit list or carry `floor`, otherwise CI fails.
- **Floor rule:** routes without a project in the path that write or serve files require the minimum role of their scope **in at least one project** (`canAnywhere`, table field `floor`), before `idempotent` and the handler; otherwise 403 `insufficient_role`. `GET /blobs/{sha256}` needs viewer; `PUT /blobs`, `ALL /uploads`, `ALL /uploads/*`, `POST /assets`, `POST /upload-intents`, `POST /share-links` and `POST /share-links/{id}/revoke` need editor. Without it, a freshly invited human with no project could read blobs or store files. Global admins, the admin token and an agent token with the scope always pass. An upload intent with the target `blob` (no project) uses the floor rule when it is issued and checks the issuer with `canAnywhere` when it is redeemed. `GET /users` and the reading `handler` routes need no floor rule: their filters return empty lists for an empty reach.
- The floor rule asks for the scope's minimum role somewhere, not just "any role"; otherwise a viewer could store files through `PUT /blobs`.
- **Blobs and tus stay without a project** (ADR 0008: content-addressed, deduplicated, a fresh blob belongs to no version yet). Whoever passes the floor rule and knows a SHA-256 can read the file; see Consequences. *(Amended by ADR 0033: only a blob referenced in a reachable project or uploaded by the actor's user.)* **Guest links never use `/blobs/{sha256}`** (ADR 0019).
- **MCP and CLI need no own permission logic:** every tool calls the REST routes with the token (ADR 0008), and the role applies there. Tool descriptions name the role for their scope, `kiste whoami` shows the role per project, and the CLI explains `insufficient_role`.

### Creating projects, moving, moderation

- **Only global admins create projects,** not with a token. *(Amended by ADR 0020: unrestricted agent tokens with `write` may too.)* Other tokens get 403 `token_not_allowed`, sessions without admin rights 403 `admin_required`.
- **Only global admins change a project's slug** (session or admin token). A project admin sending a different `slug` to `PATCH /projects/{project}` gets 403 `admin_required` with no change; the current slug is a no-op. The slug is the address of every asset in scripts and agents, the web UI never changes it when editing, and the 409 from the slug collision check would let a project admin probe for projects they cannot see.
- **A project is unambiguous:** a slug may not equal a project ID, and lookups resolve an ID before a slug; otherwise `authorize` and the handler could hit different projects.
- **Moving an asset: project admin in the source and editor in the target.** Comments, history, mentions and feedback follow the `asset_id`. The asset disappears for the source's other members, and its comments become readable for the target's members. `authorize` checks the source (404, 403), the handler the target (invisible 404, visible below editor 403). `moveAsset` in core stays role-free.
- **Moderation per project:** `mayModerate(actor, projectId)` in `access.ts` is true for the admin token, or a session with global admin rights or project admin **in the comment's project**; never a token. `CommentActor` carries `mayModerate`, not `isAdmin`, so nobody confuses it with the account flag. Editing and deleting other people's comments and deleting a root with others' replies need moderation rights; any commenter may resolve and reopen any thread (F-51).

### Presigned URLs and idempotent replays

- **Redeeming checks the issuer's rights at redemption time** (ADR 0009): the issuer actor is built with the same builders including the role, and `issuerMay` checks `can(actor, scope, projectId)`. Upload needs editor in the project where the target lies now, download needs viewer; otherwise 403 `issuer_not_authorized`. Issued as editor and demoted afterwards: the `PUT` gets 403 `issuer_not_authorized`.
- **Issuing:** `POST /upload-intents` needs editor in the target project (handler check, see above), `POST /download-urls` needs visibility.
- **Idempotent replays:** `idempotent()` answers with the stored response before the handler (ADR 0011). For routes with the path rule, `authorize` runs before `idempotent`, so a replay after losing the role gets 404 or 403. The two routes with the project in the body (`POST /assets`, `POST /upload-intents`) are covered twice: the floor rule catches anyone who is an editor nowhere; the `replayed(stored, actor)` hook of `idempotent()` re-checks the role in the stored project (for `POST /assets` the `projectId` of the stored response, for upload intents the project where the target lies now). No schema change to `idempotency_keys` is needed. Replays write no second audit event (ADR 0018).

### Visibility of other humans, inbox, leaks

- **`GET /users`:** global admins (session, admin token; never a token, not even an admin's) see all active humans and agents, with `lastActiveAt` for agents. Everyone else sees **humans only from shared projects plus themselves**, **agents globally** (handle and name) and **no `lastActiveAt`** (the field is absent, not `null`, so the UI does not read "never used"). The member API uses the same rule. `?project=` restricts the result to that project's members (plus agents), for @ completion on an asset.
- **Inbox:** reasons that wait for an action (`candidates`) appear only in projects where the actor is at least editor, by role, not by token scope (`InboxFilter.actionableProjectIds`). The other reasons come from all visible projects. The counts use the same function. Otherwise viewers would get "waiting for you" entries they cannot act on.
- **`promoted` on candidates and in feedback marks** appears only if the actor may see the project of the kept asset; otherwise it is `null`. Such a candidate looks un-kept to this actor; keeping it again correctly fails with 409 `conflict`, and the set's counts still include it. The raw `provenance.derivedFrom` of a set drops entries whose set is not in the filtered chain.
- **Mentions** take effect only for active users who take part in the asset's project: members (any role), global admins and agents. Anything else stays plain text and looks like a non-existent handle in the response, so `mentions` is no side channel around `GET /users`. That a global admin with a given handle exists remains detectable; this is intended. @ completion suggests only the project's members (`GET /users?project=`).

### Role in API and web

- **`GET /auth/me`:** no `projectIds` (an empty list read as "all"). Instead `projects: [{ id, slug, role }]` (reachable projects with their effective role after the cap, sorted by slug) and `allProjects` (`projectIds === null`; then `projects` lists every existing project). `kiste whoami` shows `all`, `none` or the projects with role.
- **`Project` has `role`,** the actor's effective role in it, never `null`. The web UI reads it from the project list query, not from `me` (which is cached until the next sign-in).
- **Web:** `useCan(project, action)` (`apps/web/src/lib/can.ts`) uses the same `roleAllows` from `@kiste/core`; `me.isAdmin` wins; while the project list loads or the role is unknown, the answer is "no". What a role may never do is **hidden, not disabled**, including keyboard shortcuts. The file drop zone stays mounted and shows a hint, otherwise the browser would open a dropped file in place of the app. The server always decides; a 403 `insufficient_role` or `admin_required` invalidates the project list and `me`. A human without membership gets an empty state.

### Reasons

- **Scope ladder:** one table to review (ADR 0008); a new route inherits its minimum role from its scope and cannot forget it.
- **Editors approve:** matches `write` (ADR 0008) and closes the loop of requirements §1 for editors. F-24 (several people vote independently, P2) would be the place for commenters to vote.
- **Resolution when building the actor, without cache:** one indexed query per request, in the order of the existing joins; changes apply at once for sessions, tokens and presigned URLs alike.
- **Intersection per request instead of trimming at creation:** never stale, tokens stay untouched by role changes. **Cap at editor:** a token lives in a file or a config; it should not moderate, manage or move.
- **Agents stay token-defined:** no migration of token project lists; no new project stays invisible to an existing agent.
- **Moving needs project admin in the source:** otherwise an editor could silently pull material out, with comments and history. Editor suffices in the target because they could upload there anyway.
- **Moderation per project:** a comment belongs to an asset and therefore to a project; a project admin of another project must not delete it.
- **Inbox by action:** the inbox is "what waits for you"; something waiting for a person who may not act on it is noise.

## Rejected

- **Project checks for sessions without roles ("humans see everything")** (ADR 0008): works only while there is one human.
- **A separate permission matrix with its own terms** next to scopes: two vocabularies for the same thing, and the intersection would need maintenance.
- **Commenters approve,** or **only project admins approve:** the first breaks the ladder (a `comment` token could approve, ADR 0008's status rule would change); the second makes every editor depend on a project admin.
- **Agents as members:** would put "who has access" in one table, but needs a data migration of token project lists and drops "empty = all, including later ones".
- **Storing the role on the token or freezing it at issue time:** goes stale with every role change.
- **Caching roles:** invalidation for no measurable gain (N-2).
- **403 for invisible objects,** or **404 for visible objects with too low a role:** see the 404/403 rule above.
- **Role checks in each handler** or **in core:** easy to forget, and core has no actor.
- **Moving with editor in both projects:** material could be pulled out of a project silently.
- **Editors create projects and become their project admin:** an open door for every invited account.
- **Checking the role before `idempotent` with the project from the body:** would require parsing the body before validation; the `replayed` hook re-checks with the stored project instead.
- **Storing the project per idempotency row:** unnecessary; the stored response of `POST /assets` names it, and the upload intent knows its target.
- **`PUT /projects/{project}/members/{userId}`** (set or change): merges adding and changing into one request; `POST` and `PATCH` keep them apart (409 `already_member`, 404 for a non-member).
- **Leaving the last project admin unprotected:** a mistake would leave the project unmanaged until a global admin notices.
- **Counting disabled project admins:** a disabled sole project admin could then never be removed and would protect a project that nobody can manage.
- **Project admins add any human of the instance** (by handle or ID, even if `GET /users` does not show them): an oracle for handles and IDs; a global admin adds new members instead.
- **Member list from viewer up:** would give every viewer the role and disabled state of others; `GET /users` shows members without these.
- **Project checks for blobs:** deduplication across projects and upload before the version speak against it (ADR 0008).
- **Fail open for sessions on unregistered routes:** with roles, a missing entry is no longer only a token problem; every session would be all-powerful on that route.

## Consequences

- **Every new route needs an entry in `ROUTE_ACCESS`,** now for sessions too. Tests in `apps/server/src/access-roles.test.ts` run each route against sessions without role, viewer, commenter, editor, project admin, a global admin, the admin token, and tokens of an editor, a project admin and an agent.
- **Tokens lost rights:** moving, editing and archiving projects, members and moderation work only with a session. A REST script calling `POST /assets/{id}/move` with a token gets 403 `insufficient_role`. CLI and MCP do not use these routes.
- **Cost of the ladder:** there is no "upload but not approve" and no "approve but not edit". A pure reviewer (client, tester) needs editor; if that hurts, a fifth role is the answer, not a weakened commenter.
- **Agents:** an unrestricted agent token sees every project, including new ones; responsibility lies with the admin who issues it. "Who has access to project X" cannot be read from one table for agents.
- **Blobs, known gap:** anyone who is a viewer somewhere and knows a SHA-256 can read that file, even from a project they cannot see. *(Closed by ADR 0033.)* Hashes appear only in responses one was allowed to see (256 bits); a test covers all reading routes. `PUT /blobs` with `If-None-Match` still reveals whether a file exists, and tus uploads were not bound to the actor. The security review (#8, S-08) found that tus did have a reading path: `GET /uploads/{id}` served a finished upload during the copy into the store. Since #18 the server answers `GET` on `/uploads` and `/uploads/*` with 405 before tus, records the creator (kind, user and token, as for the issuer of a presigned URL) in the upload's metadata on creation and answers `HEAD`, `PATCH` and `DELETE` by anyone else with 404, like an unknown upload; `KISTE_MAX_UPLOAD_BYTES` limits tus uploads too, tus sends no CORS headers, and the request log redacts upload IDs. The floor rule still ends access when the role goes.
- **Provenance in candidate versions, known gap:** each candidate version carries a copy of the set's shared provenance. If the set or its predecessor moved to another project, that copy still names the old project and set slug; the filtering above covers only the set's own provenance. A test pins the current behaviour.
- **Project admins and people:** a project admin of a single project cannot add anyone; a global admin adds new members (invitation with memberships or `POST …/members`). A project without an active project admin is managed by global admins.
- **Role changes:** own comments stay after losing the commenter role but can no longer be edited. Mentions stay stored; the inbox shows them only while the mentioned person sees the project. Someone who becomes a member after a comment was written is not mentioned retroactively; only an edit of the text resolves mentions again. Guest links a human created are suspended while they are not editor in the asset's project and work again when the role returns (ADR 0019; disabling the account revokes them for good, ADR 0017). Files already cached by the browser (`Cache-Control: private, max-age=31536000, immutable`) stay there.
- **Cost:** a session does one more query per request (roles), and routes with an object in the path a second one (`owningProjectId`), which previously only restricted tokens did. Reach enters the filters as `IN (…)`; a load test keeps lists, search, inbox and open feedback within N-3 for many projects.
- **Web:** after a role change, someone may see buttons until the next fetch or focus change; the server rejects with 403 meanwhile.
- OpenAPI does not state the minimum role in machine-readable form; the table is the source, as with scopes.
