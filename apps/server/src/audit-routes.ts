// Which API route writes which rows to the audit log (F-75, ADR 0018): a table like `ROUTE_ACCESS` (`scopes.ts`), so a
// forgotten route is a red test instead of a silent gap. `audit-routes.test.ts` checks that every route except `GET`
// has an entry, of the `GET` routes exactly the two file routes (`AUDITED_READS`), and that every entry belongs to a
// route. A file of its own so that `scopes.ts` does not become a conflict point.
//
// Keys as in `ROUTE_ACCESS`: the method the route is registered with (`ALL` for `router.all`) and its path as Hono
// knows it. Every other `GET` route has no entry, `GET /blobs/:sha256` too (a named gap, ADR 0018).
import type { AuditAction } from "@kiste/core";

/**
 * Groups whose hooks are still missing; empty since the last one (`accounts`) was wired up. If a new group comes
 * along, its change replaces the entries with actions and removes it again; as long as the list is empty, the test
 * also checks that every catalog action appears in an entry.
 */
export const ALLOWED_PENDING = [] as const;
export type PendingGroup = (typeof ALLOWED_PENDING)[number];

export type RouteAudit =
  /** The actions the route can write depending on the outcome. */
  | readonly AuditAction[]
  /** Deliberately not logged, with the reason in one sentence. */
  | { none: string }
  /** Only as a transition: the route writes, its hook comes with the change for the group. */
  | { pending: PendingGroup };

/** The only `GET` routes with an entry: they serve files (`file.downloaded`). */
export const AUDITED_READS: ReadonlySet<string> = new Set([
  "GET /api/v1/assets/:id/versions/:n{[0-9]+}/files/:path{.+}",
  "GET /api/v1/downloads/:id",
]);

/** Actions no route writes. */
export const AUDIT_WITHOUT_ROUTE: readonly AuditAction[] = [
  // The cleanup runs in the background.
  "audit.pruned",
  // The outcome of a run (ADR 0014) with its routes `PUT`/`DELETE /candidate-sets/:id/outcome` was dropped; old rows
  // stay in the catalog so they remain readable and filterable.
  "set.outcome_set",
  "set.outcome_cleared",
];

export const ROUTE_AUDIT: ReadonlyMap<string, RouteAudit> = new Map(
  Object.entries({
    // System and sign-in. Sign-in and password change write `login.locked` via the guard, only when the lock of an
    // existing handle kicks in; successful sign-ins and simple failed attempts are only in the request log.
    "POST /api/v1/setup": ["setup.completed"],
    "POST /api/v1/auth/login": ["login.locked"],
    "POST /api/v1/auth/logout": { none: "Signing out only changes one's own session." },
    "POST /api/v1/auth/password": ["password.changed", "login.locked"],

    // Tokens and agents; disabling an agent is `user.disabled` with `kind: "agent"`.
    "POST /api/v1/tokens": ["token.created"],
    "POST /api/v1/tokens/:id/revoke": ["token.revoked"],
    "POST /api/v1/agents": ["agent.created"],
    "PATCH /api/v1/agents/:id": ["agent.renamed"],
    "POST /api/v1/agents/:id/disable": ["user.disabled"],
    "POST /api/v1/agents/:id/enable": ["user.enabled"],
    "POST /api/v1/agents/:id/tokens": ["token.created"],
    "POST /api/v1/agents/:id/tokens/:tokenId/revoke": ["token.revoked"],

    // Accounts: one row per changed field; demoting revokes the open invitations, one row each.
    "PATCH /api/v1/accounts/:id": [
      "user.renamed",
      "user.admin_granted",
      "user.admin_revoked",
      "invitation.revoked",
    ],
    // Disabling a human revokes their active guest links, one row per link (ADR 0019).
    "POST /api/v1/accounts/:id/disable": [
      "user.disabled",
      "share_link.revoked",
      "invitation.revoked",
    ],
    "POST /api/v1/accounts/:id/enable": ["user.enabled"],
    "POST /api/v1/accounts/:id/password-reset": ["reset.issued"],
    "PATCH /api/v1/auth/me": ["user.renamed"],
    // Invitations; acceptance writes `user.created`, `invitation.redeemed` and `member.added` per membership,
    // redeeming a reset link `reset.redeemed`, both with the account as the actor (`via = account_link`).
    "POST /api/v1/invitations": ["invitation.created"],
    "POST /api/v1/invitations/:id/revoke": ["invitation.revoked"],
    "POST /api/v1/account-links/redeem": [
      "user.created",
      "invitation.redeemed",
      "member.added",
      "reset.redeemed",
    ],
    "POST /api/v1/account-links/lookup": { none: "Looking up uses nothing up." },

    // Members; the same role writes nothing.
    "POST /api/v1/projects/:project/members": ["member.added"],
    "PATCH /api/v1/projects/:project/members/:userId": ["member.role_changed"],
    "DELETE /api/v1/projects/:project/members/:userId": ["member.removed"],

    // Guest links; the list (`GET`) and the guests' fetches are not here (ADR 0018, 0019).
    "POST /api/v1/share-links": ["share_link.created"],
    "POST /api/v1/share-links/:id/revoke": ["share_link.revoked"],

    // Projects
    "POST /api/v1/projects": ["project.created"],
    "PATCH /api/v1/projects/:project": ["project.updated"],
    "POST /api/v1/projects/:project/archive": ["project.archived"],
    "POST /api/v1/projects/:project/unarchive": ["project.unarchived"],
    "DELETE /api/v1/projects/:project": ["project.deleted"],

    // Assets; tags on creation write no row of their own.
    "POST /api/v1/assets": ["asset.created", "version.created"],
    "PATCH /api/v1/assets/:id": ["asset.updated"],
    "POST /api/v1/assets/:id/archive": ["asset.archived"],
    "POST /api/v1/assets/:id/unarchive": ["asset.unarchived"],
    "POST /api/v1/assets/:id/trash": ["asset.trashed"],
    "POST /api/v1/assets/:id/restore": ["asset.restored"],
    "POST /api/v1/projects/:project/cast/trash": ["asset.trashed"],
    "PUT /api/v1/assets/:id/needed": ["asset.needed_set"],
    "DELETE /api/v1/assets/:id/needed": ["asset.needed_cleared"],
    "DELETE /api/v1/assets/:id": ["asset.purged"],
    "PUT /api/v1/assets/:id/deletion-suggestion": ["asset.deletion_suggested"],
    "DELETE /api/v1/assets/:id/deletion-suggestion": ["asset.deletion_suggestion_cleared"],
    "POST /api/v1/assets/:id/move": ["asset.moved"],
    "PUT /api/v1/assets/:id/tags": ["asset.tags_changed"],

    // Versions, status and files; a version of a candidate set is a candidate.
    "POST /api/v1/assets/:id/versions": ["version.created", "candidates.added"],
    "PATCH /api/v1/assets/:id/versions/:n": ["version.updated"],
    "POST /api/v1/assets/:id/versions/:n/make-current": ["version.made_current"],
    "POST /api/v1/assets/:id/versions/:n/status": ["version.status_changed"],
    // Renditions change how a version looks (#23); those that come along when a version is created are part of
    // `version.created`.
    "POST /api/v1/assets/:id/versions/:n/renditions": ["version.rendition_added"],
    "POST /api/v1/assets/:id/versions/:n/renditions/regenerate": ["version.renditions_regenerated"],
    // Showing in the viewer counts like downloading; only `GET` with 200 or 206 (`deliversContent`).
    "GET /api/v1/assets/:id/versions/:n{[0-9]+}/files/:path{.+}": ["file.downloaded"],

    // Comments: author and time of own comments are in `comments`; what others do is logged.
    "POST /api/v1/assets/:id/comments": { none: "Author and time are in `comments`." },
    "PATCH /api/v1/comments/:id": ["comment.edited_by_other"],
    "DELETE /api/v1/comments/:id": ["comment.deleted"],
    "POST /api/v1/comments/:id/resolve": {
      none: "Who resolved it and when is in `comments`.",
    },
    "POST /api/v1/comments/:id/reopen": ["comment.reopened"],

    // Candidate sets
    "POST /api/v1/projects/:project/candidate-sets": ["candidate_set.created"],
    "POST /api/v1/candidate-sets/:id/candidates": ["candidates.added"],
    // Keeping creates a new asset and writes `asset.created` for it (ADR 0018, 0020).
    "POST /api/v1/candidate-sets/:id/promote": ["candidates.promoted", "asset.created"],
    // A favorite or pick without a target creates one (`asset.created`); the decision sets the status of the pick
    // (`version.status_changed`: rejected with `none`, back from rejected to draft with `picked`).
    "PUT /api/v1/candidate-sets/:id/favorite": ["set.favorite_set", "asset.created"],
    // Reporting a built version is pure bookkeeping (ADR 0021); it never creates a new target.
    "PUT /api/v1/candidate-sets/:id/built": ["set.built"],
    // "In game" (ADR 0023): only when the list changes.
    "PUT /api/v1/projects/:project/usage": ["usage.synced"],
    "DELETE /api/v1/projects/:project/consumers/:consumer": ["usage.consumer_removed"],
    // The "seen until" mark (ADR 0025) is personal display state and changes nothing about content.
    "PUT /api/v1/projects/:project/seen": {
      none: "Personal display state, no change to content.",
    },
    "PUT /api/v1/candidate-sets/:id/decision": [
      "set.decided",
      "asset.created",
      "version.status_changed",
    ],

    // Files and uploads: the version logs the file, not its way into the store.
    "PUT /api/v1/blobs": { none: "The version logs the file." },
    "ALL /api/v1/uploads": { none: "The version logs the file." },
    "ALL /api/v1/uploads/*": { none: "The version logs the file." },

    // Presigned URLs: redeeming logs, with the issuer as the actor (`issuerContext`).
    "POST /api/v1/upload-intents": { none: "Only redeeming the upload URL logs." },
    "PUT /api/v1/upload-intents/:id": ["version.created", "asset.created", "candidates.added"],
    "POST /api/v1/download-urls": ["download_url.issued"],
    "GET /api/v1/downloads/:id": ["file.downloaded"],
  } satisfies Record<string, RouteAudit>),
);
