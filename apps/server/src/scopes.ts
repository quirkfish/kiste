// Which API route needs which permission (ADR 0008): one table for all routes under /api/v1, including the
// hand-registered ones (files of a version, tus uploads). `access.test.ts` checks that every registered route has an
// entry and every entry a route; at runtime an API token gets 403 for a route without an entry (fail closed).
//
// The key is the method the route is registered with (`ALL` for `router.all`) and its path as Hono knows it
// (`routePath(c)` from `hono/route`): with `/api/v1` in front and `:param` instead of `{param}`.
import type { ProjectRole, TokenScope } from "@kiste/core";

/** Where a token's project restriction takes the project of a route from. */
export type ProjectRule =
  /**
   * From the path: `/projects/{project}…`, `/assets/{id}…`, `/candidate-sets/{id}…`, `/comments/{id}…`. Checked by
   * the `authorize` middleware before the handler runs.
   */
  | "path"
  /** From query or body, or the route filters a list; the handler takes care of it (helpers in `access.ts`). */
  | "handler"
  /** The route has no project: files by SHA-256, uploads, users. */
  | "none";

export type RouteAccess =
  /** Without sign-in. */
  | "public"
  /** Any signed-in actor, even a token without a matching scope (`GET /auth/me` for `kiste whoami`). */
  | "any"
  /**
   * Never with an API token: own account, tokens, agents, initial setup. Whether session or admin token suffices is
   * checked by the route.
   */
  | "no-token"
  /**
   * A token needs all these scopes (usually one); admin token and session have all. Plus the role (ADR 0016):
   * - `role`: minimum role in the project; if not given, `minRole(scopes)`. Only at the exceptions to the ladder.
   * - `floor`: floor rule; the actor needs the minimum role in some reachable project before `idempotent` and the
   *   handler run (routes whose project only the body names, or that have none).
   * - `noToken`: never with an API token (403 `token_not_allowed` even before the scope); sessions go through the path
   *   rule and minimum role as usual, the admin token passes.
   * - `tokens: "unrestricted-agent"`: of the API tokens only those of agents without a project restriction (stored
   *   project list empty, ADR 0020); any other gets 403 `token_not_allowed` even before the scope. Sessions and admin
   *   token as usual; which of them may is checked by the route.
   */
  | {
      scopes: readonly TokenScope[];
      project: ProjectRule;
      role?: ProjectRole;
      floor?: true;
      noToken?: true;
      tokens?: "unrestricted-agent";
    };

const read = (project: ProjectRule) => ({ scopes: ["read"], project }) as const;
const write = (project: ProjectRule) => ({ scopes: ["write"], project }) as const;
const comment = (project: ProjectRule) => ({ scopes: ["comment"], project }) as const;
/** Project administration and moving (ADR 0016): `write`, but only from project admin; a token never gets that far. */
const projectAdmin = (project: ProjectRule) =>
  ({ scopes: ["write"], project, role: "project_admin" }) as const;
/** Managing members (ADR 0016): from project admin, reading too, and never with an API token. */
const members = (scope: "read" | "write") =>
  ({ scopes: [scope], project: "path", role: "project_admin", noToken: true }) as const;
/**
 * Writing with the project from the body or without a project: floor rule before `idempotent`, the handler checks a
 * project in the body afterwards.
 */
const writeWithFloor = (project: ProjectRule) =>
  ({ scopes: ["write"], project, floor: true }) as const;
/** Reading without a project (files by SHA-256): floor rule, i.e. viewer in some project. */
const readWithFloor = (project: ProjectRule) =>
  ({ scopes: ["read"], project, floor: true }) as const;
/**
 * Managing guest links (ADR 0019): from editor and never with an API token; the route rejects the admin token (no
 * session). The list is read-only and still editor; creating and revoking take their project from the body or link.
 */
const shareLinks = (scope: "read" | "write") =>
  scope === "read"
    ? ({ scopes: ["read"], project: "path", role: "editor", noToken: true } as const)
    : ({ scopes: ["write"], project: "handler", floor: true, noToken: true } as const);

export const ROUTE_ACCESS: ReadonlyMap<string, RouteAccess> = new Map(
  Object.entries({
    // System and sign-in
    "GET /api/v1/health": "public",
    "GET /api/v1/openapi.json": "public",
    "GET /api/v1/setup": "public",
    "POST /api/v1/setup": "no-token",
    "POST /api/v1/auth/login": "public",
    "POST /api/v1/auth/logout": "public",
    "GET /api/v1/auth/me": "any",
    "POST /api/v1/auth/password": "no-token",

    // Tokens and agents: tokens manage neither tokens nor agents.
    "GET /api/v1/tokens": "no-token",
    "POST /api/v1/tokens": "no-token",
    "POST /api/v1/tokens/:id/revoke": "no-token",
    "GET /api/v1/agents": "no-token",
    "POST /api/v1/agents": "no-token",
    "PATCH /api/v1/agents/:id": "no-token",
    "POST /api/v1/agents/:id/disable": "no-token",
    "POST /api/v1/agents/:id/enable": "no-token",
    "GET /api/v1/agents/:id/tokens": "no-token",
    "POST /api/v1/agents/:id/tokens": "no-token",
    "POST /api/v1/agents/:id/tokens/:tokenId/revoke": "no-token",

    // Accounts and invitations (ADR 0017): global admins only (`adminOnly`), their own name every human via session.
    "GET /api/v1/accounts": "no-token",
    "PATCH /api/v1/accounts/:id": "no-token",
    "POST /api/v1/accounts/:id/disable": "no-token",
    "POST /api/v1/accounts/:id/enable": "no-token",
    "POST /api/v1/accounts/:id/password-reset": "no-token",
    "PATCH /api/v1/auth/me": "no-token",
    "GET /api/v1/invitations": "no-token",
    "POST /api/v1/invitations": "no-token",
    "POST /api/v1/invitations/:id/revoke": "no-token",
    // Looking up and accepting a link without sign-in; the token is in the body, never in the path.
    "POST /api/v1/account-links/lookup": "public",
    "POST /api/v1/account-links/redeem": "public",

    // Projects: the list filters. Creating: global admins and agent tokens without project restriction (ADR 0020; the
    // route checks which sessions and admin token), no other token; project admins change and archive, only global
    // admins change the slug (checked by the route).
    "GET /api/v1/projects": read("handler"),
    "POST /api/v1/projects": { scopes: ["write"], project: "none", tokens: "unrestricted-agent" },
    "GET /api/v1/projects/:project": read("path"),
    "PATCH /api/v1/projects/:project": projectAdmin("path"),
    "POST /api/v1/projects/:project/archive": projectAdmin("path"),
    "POST /api/v1/projects/:project/unarchive": projectAdmin("path"),
    // Deleting for good (ADR 0035): a human's decision, never with a token.
    "GET /api/v1/projects/:project/deletion-preview": {
      scopes: ["read"],
      project: "path",
      role: "project_admin",
      noToken: true,
    },
    "DELETE /api/v1/projects/:project": { ...projectAdmin("path"), noToken: true },
    // Storage usage (ADR 0036): the project's numbers for its project admins, all projects for global admins.
    "GET /api/v1/projects/:project/storage": {
      scopes: ["read"],
      project: "path",
      role: "project_admin",
      noToken: true,
    },
    "GET /api/v1/storage": "no-token",

    // Members: from project admin, the list too (it names the others' role and deactivation); a token gets
    // 403 `token_not_allowed` before the scope, even that of a project admin or global admin.
    "GET /api/v1/projects/:project/members": members("read"),
    "POST /api/v1/projects/:project/members": members("write"),
    "PATCH /api/v1/projects/:project/members/:userId": members("write"),
    "DELETE /api/v1/projects/:project/members/:userId": members("write"),

    // Assets: list and reference filter or check in the handler, as does the project in the body.
    "GET /api/v1/assets": read("handler"),
    "POST /api/v1/assets": writeWithFloor("handler"),
    "GET /api/v1/assets/by-ref": read("handler"),
    "GET /api/v1/assets/:id": read("path"),
    "PATCH /api/v1/assets/:id": write("path"),
    "POST /api/v1/assets/:id/archive": write("path"),
    "POST /api/v1/assets/:id/unarchive": write("path"),
    // Trash (ADR 0024): humans via session only; only project admins delete permanently ahead of time.
    "POST /api/v1/assets/:id/trash": { ...write("path"), noToken: true },
    "POST /api/v1/assets/:id/restore": { ...write("path"), noToken: true },
    "PUT /api/v1/assets/:id/needed": write("path"),
    "DELETE /api/v1/assets/:id/needed": write("path"),
    "DELETE /api/v1/assets/:id": { ...projectAdmin("path"), noToken: true },
    "PUT /api/v1/assets/:id/deletion-suggestion": write("path"),
    "DELETE /api/v1/assets/:id/deletion-suggestion": write("path"),
    // Source from the path (project admin); the handler checks the target project in the body (editor).
    "POST /api/v1/assets/:id/move": projectAdmin("path"),

    // Versions and files
    "GET /api/v1/assets/:id/versions": read("path"),
    "POST /api/v1/assets/:id/versions": write("path"),
    "GET /api/v1/assets/:id/versions/:n": read("path"),
    "PATCH /api/v1/assets/:id/versions/:n": write("path"),
    "POST /api/v1/assets/:id/versions/:n/make-current": write("path"),
    "GET /api/v1/assets/:id/versions/:n/renditions": read("path"),
    "POST /api/v1/assets/:id/versions/:n/renditions": write("path"),
    "POST /api/v1/assets/:id/versions/:n/renditions/regenerate": write("path"),
    "GET /api/v1/assets/:id/versions/:n{[0-9]+}/files/:path{.+}": read("path"),

    // Status: `approved` and `rejected` are verdicts and also need `verdict`; the handler checks it (issue #35).
    "POST /api/v1/assets/:id/versions/:n/status": write("path"),
    "GET /api/v1/assets/:id/versions/:n/status-history": read("path"),
    "GET /api/v1/assets/:id/status-history": read("path"),

    // Tags and search
    "PUT /api/v1/assets/:id/tags": write("path"),
    "GET /api/v1/tags": read("handler"),
    "GET /api/v1/search": read("handler"),

    // Comments
    "GET /api/v1/assets/:id/comments": read("path"),
    "POST /api/v1/assets/:id/comments": comment("path"),
    "GET /api/v1/comments/:id": read("path"),
    // Changing and deleting your own from commenter; other people's only for moderators (decided by core, `mayModerate`).
    "PATCH /api/v1/comments/:id": comment("path"),
    "DELETE /api/v1/comments/:id": comment("path"),
    "POST /api/v1/comments/:id/resolve": comment("path"),
    "POST /api/v1/comments/:id/reopen": comment("path"),

    // Candidate sets: keeping, favorite and decision are writes.
    "POST /api/v1/projects/:project/candidate-sets": write("path"),
    // "In game" (ADR 0023): `kiste sync` replaces the list, from editor; reading per asset.
    "PUT /api/v1/projects/:project/usage": write("path"),
    "GET /api/v1/assets/:id/usage": read("path"),
    "GET /api/v1/projects/:project/consumers": read("path"),
    // Unregistering (ADR 0026): from project admin and never with an API token, like permanent deletion.
    "DELETE /api/v1/projects/:project/consumers/:consumer": {
      ...projectAdmin("path"),
      noToken: true,
    },
    "GET /api/v1/projects/:project/candidate-sets": read("path"),
    "GET /api/v1/candidate-sets/:id": read("path"),
    // Runs of an asset (ADR 0021): the sets with this target, asset from the path.
    "GET /api/v1/assets/:id/runs": read("path"),
    "POST /api/v1/candidate-sets/:id/candidates": write("path"),
    // Keeping (ADR 0020): set from the path, the new asset is created in its project.
    "POST /api/v1/candidate-sets/:id/promote": write("path"),
    // Favorite (agents only) and decision (humans only), ADR 0020; a decision is a verdict and also needs `verdict`,
    // `none` also `comment`: the handler checks both, after the agent rule (issue #35).
    "PUT /api/v1/candidate-sets/:id/favorite": write("path"),
    // Report a built version of a raw set (agents only, ADR 0021).
    "PUT /api/v1/candidate-sets/:id/built": write("path"),
    "PUT /api/v1/candidate-sets/:id/decision": write("path"),

    // Open feedback of the actor: the domain logic filters by the allowed projects and checks `?project`.
    "GET /api/v1/feedback/open": read("handler"),

    // Inbox of the actor and its counters: filtered by the allowed projects, the domain logic checks `?project`.
    "GET /api/v1/inbox": read("handler"),
    "GET /api/v1/inbox/counts": read("handler"),

    // Cast of a project (ADR 0025): reading also with a token; the "seen until" mark is personal display state.
    "GET /api/v1/projects/:project/cast": read("path"),
    "PUT /api/v1/projects/:project/seen": { ...read("path"), noToken: true },
    "POST /api/v1/projects/:project/cast/trash": { ...write("path"), noToken: true },
    "GET /api/v1/cast/counts": read("handler"),

    // Users: global, for @mentions.
    "GET /api/v1/users": read("none"),

    // Files and uploads have no project (ADR 0008): reading needs `read`, writing `write`, plus the floor rule
    // (ADR 0016): reading from viewer, writing from editor in some project.
    "PUT /api/v1/blobs": writeWithFloor("none"),
    "GET /api/v1/blobs/:sha256": readWithFloor("none"),
    // tus: creating, resuming (HEAD), uploading (PATCH) and aborting all count as writing. Uploads are not bound to the
    // actor; the floor rule applies to every request, resuming too.
    "ALL /api/v1/uploads": writeWithFloor("none"),
    "ALL /api/v1/uploads/*": writeWithFloor("none"),

    // Presigned URLs (ADR 0009): issuing needs the scope of the transfer, the handler checks the target. Redeeming
    // works without sign-in; the route checks the signature and the issuer's permissions (scope, project) again.
    "POST /api/v1/upload-intents": writeWithFloor("handler"),
    "PUT /api/v1/upload-intents/:id": "public",
    "POST /api/v1/download-urls": read("handler"),
    "GET /api/v1/downloads/:id": "public",

    // Guest links (F-76, ADR 0019): only humans with a session from editor; the creator, project admins and global
    // admins may revoke (checked by the route).
    "POST /api/v1/share-links": shareLinks("write"),
    "GET /api/v1/assets/:id/share-links": shareLinks("read"),
    "POST /api/v1/share-links/:id/revoke": shareLinks("write"),
    // Guest routes (ADR 0019): without sign-in; the route checks the token itself (`resolveShareLink`), asset and
    // version come from the link row. No actor, no role.
    "GET /api/v1/shared/:token": "public",
    "GET /api/v1/shared/:token/files/:path{.+}": "public",
    "GET /api/v1/shared/:token/renditions/:kind": "public",

    // Audit log (F-75, ADR 0018): admin session and admin token only, never an API token; `adminOnly` on the route.
    "GET /api/v1/audit": "no-token",
  } satisfies Record<string, RouteAccess>),
);

/**
 * Routes whose body is a file and has its own limit: they stream it. Every other API request is a JSON body (or none)
 * and is read with the JSON limit (2 MB), whatever its `Content-Type` says. Keys as in `ROUTE_ACCESS`;
 * `access.test.ts` checks that the routes exist.
 */
export const RAW_BODY_ROUTES: ReadonlySet<string> = new Set([
  "PUT /api/v1/blobs",
  "PUT /api/v1/upload-intents/:id",
  "ALL /api/v1/uploads",
  "ALL /api/v1/uploads/*",
]);

/**
 * Routes without sign-in (see `authenticate`). Compared with the route that answers the request (as in `authorize`),
 * not with the path: the presigned URLs have an ID in the path, the route checks their signature.
 */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set(
  [...ROUTE_ACCESS].filter(([, access]) => access === "public").map(([key]) => key),
);
