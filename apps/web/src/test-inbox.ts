// The start page's lists in the fake server (see `test-utils.tsx`): `GET /inbox` and `GET /inbox/counts` from the test's
// entries, paged like the server (the cursor here is the number of entries already delivered). Give the entries in
// response order (most recent change first). An asset whose status has changed since the entry (approve, reject) no
// longer waits for the user unless another reason still holds it; the same goes for a set that has been decided since
// (ADR 0020).

import type { InboxSide } from "@kiste/core";
import type { Comment, SearchHit } from "@quirkfish/kiste-api";
import type { InboxEntry } from "@/lib/inbox";

export type InboxState = { me?: InboxEntry[]; agents?: InboxEntry[] };

const NOW = "2026-01-01T00:00:00.000Z";

/**
 * Entry with defaults: an image whose first version (in review) reports your feedback as fixed (`fix_reported`);
 * `assetId` and `ref` derive from project and name.
 */
export function inboxEntry(
  projectSlug: string,
  name: string,
  fields: Partial<InboxEntry> = {},
): InboxEntry {
  const slug = name.toLowerCase().replace(/\W+/g, "-");
  const set = fields.kind === "candidate_set";
  return {
    kind: "asset",
    assetId: `a-${projectSlug}-${slug}`,
    ref: `${projectSlug}/${slug}`,
    projectId: `id-${projectSlug}`,
    projectSlug,
    slug,
    name,
    type: "image",
    currentVersion: set ? null : 1,
    // Sets have no status.
    status: set ? null : "review",
    thumbnailSha256: null,
    reasons: [set ? "candidates" : "fix_reported"],
    since: NOW,
    changedAt: NOW,
    creator: null,
    counts: set ? { total: 1, kept: 0 } : null,
    ...fields,
  };
}

/**
 * `GET /inbox?side=&project=&limit=&cursor=` and `GET /inbox/counts`. The fake knows two server rules: if the user has
 * an open root thread (their comment) on the version that reports their feedback as fixed, `fix_reported` no longer
 * applies and the entry moves to "waiting for agents" (`open_thread`). That is how an entry moves between the lists
 * after a comment.
 */
export function inboxApi(
  data: {
    inbox: InboxState;
    assets: SearchHit[];
    comments: Comment[];
    me: { id: string };
    /** The sets (by ID) that have been decided. */
    decided: (setId: string) => boolean;
  },
  route: string,
  query: URLSearchParams,
) {
  if (route !== "GET /inbox" && route !== "GET /inbox/counts") return undefined;
  const commented = (entry: InboxEntry) =>
    data.comments.some(
      (c) =>
        c.assetId === entry.assetId &&
        c.parentId === null &&
        c.state === "open" &&
        c.author?.id === data.me.id &&
        c.version === entry.currentVersion,
    );
  // Archived assets drop out of every list, as on the server (`activeAssets`).
  const active = (entry: InboxEntry) =>
    !data.assets.find((a) => a.id === entry.assetId)?.archivedAt;
  const waiting = (side: InboxSide): InboxEntry[] => waitingAll(side).filter(active);
  const waitingAll = (side: InboxSide): InboxEntry[] => {
    const own = data.inbox[side] ?? [];
    if (side === "agents") {
      const known = new Set(own.map((entry) => entry.assetId));
      const moved = (data.inbox.me ?? []).filter(
        (entry) => entry.kind === "asset" && commented(entry) && !known.has(entry.assetId),
      );
      return [...moved.map((entry) => ({ ...entry, reasons: ["open_thread" as const] })), ...own];
    }
    return own
      .map((entry) => {
        const asset = data.assets.find((a) => a.id === entry.assetId);
        const decided = asset && entry.kind === "asset" && asset.status !== entry.status;
        // Approving, rejecting and an own comment end `fix_reported`; another reason (a mention) keeps the entry.
        const gone = (reason: string) =>
          ((decided || commented(entry)) && reason === "fix_reported") ||
          (reason === "candidates" && data.decided(entry.assetId));
        return { ...entry, reasons: entry.reasons.filter((reason) => !gone(reason)) };
      })
      .filter((entry) => entry.reasons.length > 0);
  };

  if (route === "GET /inbox/counts") {
    return Response.json({
      me: waiting("me").length,
      agents: waiting("agents").length,
    });
  }
  const project = query.get("project");
  const asked = query.get("side");
  const entries = waiting(asked === "agents" ? "agents" : "me").filter(
    (entry) => !project || entry.projectSlug === project || entry.projectId === project,
  );
  const start = Number(query.get("cursor") ?? 0);
  const limit = Number(query.get("limit") ?? 50);
  return Response.json({
    items: entries.slice(start, start + limit),
    nextCursor: start + limit < entries.length ? String(start + limit) : undefined,
  });
}
