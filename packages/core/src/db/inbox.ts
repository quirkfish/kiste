// Inbox (F-115, ADR 0012): what waits for a user (`me`, "Waiting for you") and what is with agents (`agents`, "Waiting
// for agents"). A query over existing data; nothing is stored, so no assignment and no due dates (requirements,
// section 7). One entry per asset or set, with all reasons.
//
// Reasons `me`: only what cannot go on without a human (ADR 0021), a short must-do list. What the agent decided itself
// does not show up here (ADR 0025: "New" is what came in since the last pass).
// - `candidates`: a set has no decision yet (ADR 0020, `set_outcome` empty), at least one candidate, no favorite
//   (without a favorite the agent leaves the pick to the human) and is not superseded: no later set of the same project
//   with the same target (`set_target_id`) is decided or active with candidates, with or without a favorite (see
//   `candidatePoints`). Kept candidates do not count; a superseded set stays reachable via its page and the search.
// - `fix_reported`: a root thread of the user was resolved by an agent in the asset's current version, and that version
//   is still `draft` or `review`. The status `approved` or `rejected` ends the wait, as does reopening, and so does a
//   new open root thread of the user on the current version: then the ball is in the agent's court (`open_thread`).
//   Threads on older versions, others' threads and mere replies change nothing.
// - `mentioned`: an open thread in which someone else @mentions the user (root or reply).
// `candidates` waits for an action and appears only in projects where the user may act (`actionableProjectIds`,
// ADR 0016: at least editor); the other reasons in all allowed projects.
//
// Reasons `agents` (only the user's points):
// - `open_thread`: an open root thread of the user on a version or a candidate an agent created.
// - `rejected`: an agent's current version that the user last rejected (like `openRejections`).
// - `outcome`: a set with candidates of an agent on which the user decided "None fits" (`none`, ADR 0020), as long as no
//   follow-up set (`provenance.derivedFrom`) was created afterwards: the same that `list_open_feedback` shows the
//   agent. A `picked` decision waits for nobody.
//
// Times: every reason has `since` (from when it applies) and `changedAt` (its latest change by others; mostly the same
// time). The entry takes the oldest `since` and the latest `changedAt`; it is sorted by that, latest change first. The
// user's own actions (own replies) do not move `changedAt` forward.
//
// Built like `openFeedback`: first the reasons are searched without content (one query per reason, independent of their
// number), then assets, counters, previews and users are loaded only for the entries of the page.
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import {
  type AssetKind,
  type AssetType,
  DomainError,
  INBOX_MAX_PAGE_SIZE,
  INBOX_PAGE_SIZE,
  INBOX_REASONS,
  type InboxReason,
  type InboxSide,
  LIST_THUMBNAIL_KIND,
  type VersionStatus,
} from "../index.ts";
import {
  type CandidateCounts,
  candidateCountsOf,
  setCreatorsOf,
  setsWithFollowUp,
} from "./candidates.ts";
import { getProject, thumbnailsOf } from "./catalog.ts";
import { activeAssets } from "./feedback.ts";
import type { Conn } from "./index.ts";
import { assets, projects, renditions, versions } from "./schema.ts";
import { type UserRef, userRefLookup } from "./users.ts";

export type InboxEntry = {
  kind: AssetKind;
  assetId: string;
  /** `project/asset` or `project/set`. */
  ref: string;
  projectId: string;
  projectSlug: string;
  slug: string;
  name: string;
  type: AssetType;
  /** Current version and its status; `null` for candidate sets (meaningless there, ADR 0006). */
  currentVersion: number | null;
  status: VersionStatus | null;
  /** List thumbnail of the current version; for sets that of the first candidate that has one. */
  thumbnailSha256: string | null;
  /** In the order of `INBOX_REASONS`. */
  reasons: InboxReason[];
  /** Oldest reason. */
  since: Date;
  /** Latest change by others; the list is sorted by it. */
  changedAt: Date;
  /** Who created the current version, for sets the creator of the first candidate; `null` without a user (admin token). */
  creator: UserRef | null;
  /** Only for candidate sets: the same counters as `getCandidateSet`. */
  counts: CandidateCounts | null;
};

export type Inbox = {
  items: InboxEntry[];
  nextCursor?: string;
};

export type InboxFilter = {
  /** The user whose inbox it is. */
  userId: string;
  side: InboxSide;
  /** Only this project (ID or slug); foreign or unknown: `not_found`. */
  project?: string;
  /** Allowed projects of a token (ADR 0008); not part of the API. */
  projectIds?: readonly string[];
  /**
   * Projects in which the user may act (ADR 0016: at least editor, by role): only there does `candidates` appear, the
   * other reasons in all allowed projects. Undefined means all allowed ones, `[]` none; not part of the API.
   */
  actionableProjectIds?: readonly string[];
  /** From `nextCursor` of the previous page; the other values repeat the first page. */
  cursor?: string;
  /** Entries per page, default `INBOX_PAGE_SIZE`, at most `INBOX_MAX_PAGE_SIZE`. */
  limit?: number;
};

/** Number of entries per view; as long as the lists of `inbox`. */
export type InboxCounts = Record<InboxSide, number>;

// ---------------------------------------------------------------- Cursor

/** Sort key of the last entry of the page. */
type Cursor = { changedAt: number; assetId: string };

const encodeCursor = (c: Cursor) =>
  Buffer.from(JSON.stringify([c.changedAt, c.assetId])).toString("base64url");

function decodeCursor(cursor: string): Cursor {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (Array.isArray(value) && value.length === 2) {
      const [changedAt, assetId] = value;
      if (Number.isSafeInteger(changedAt) && typeof assetId === "string") {
        return { changedAt, assetId };
      }
    }
  } catch {
    // below: invalid
  }
  throw new DomainError("invalid", "Invalid cursor");
}

// ---------------------------------------------------------------- Finding reasons

// ponytail: `rejected` runs through all assets (measured about 20 ms per 25,000 assets; list and counters stay under
// 100 ms with 100,000 versions). From several 100,000 assets on, start from `versions_created_by`
// (`users` → `versions` → `assets_current_version`) or create `versions(status, asset_id)`.

/** A reason for an entry, without content; times in milliseconds. */
type Point = { assetId: string; reason: InboxReason; since: number; changedAt: number };

/** Turns the rows of a query with a time `at` (`since` = `changedAt`) into reasons. */
const atPoints = (reason: InboxReason, rows: { assetId: string; at: number }[]): Point[] =>
  rows.map((r) => ({ assetId: r.assetId, reason, since: r.at, changedAt: r.at }));

const spanPoints = (
  reason: InboxReason,
  rows: { assetId: string; since: number; changedAt: number }[],
): Point[] => rows.map((r) => ({ ...r, reason }));

/**
 * Undecided sets with candidates that are not superseded: a later set of the same project with the same target takes
 * its place (at the same time the one with the larger ID) if it is decided or active with candidates, with or without a
 * favorite. An empty run (the agent stopped before the candidates) or a discarded one (archived, without a decision)
 * takes nobody's place: otherwise nothing would wait for this target at all. Without a target a set is never
 * superseded. `assets_set_target` keeps the search for the successor small.
 *
 * Without a favorite the agent leaves the pick to the human; that is a question (`candidates`, ADR 0021); with a
 * favorite it picked itself, and the pick counts. The times are the candidates' creation times, the oldest and the newest.
 */
const candidatePoints = (db: Conn, assetFilter: SQL) =>
  spanPoints(
    "candidates",
    db.all<{ assetId: string; since: number; changedAt: number }>(sql`
      SELECT a.id AS assetId, min(v.created_at) AS since, max(v.created_at) AS changedAt
      FROM assets a
      JOIN projects p ON p.id = a.project_id
      JOIN versions v ON v.asset_id = a.id
      JOIN candidates c ON c.version_id = v.id
      WHERE a.kind = 'candidate_set' AND a.set_outcome IS NULL AND ${assetFilter}
        AND a.set_favorite_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM assets n
                        WHERE n.set_target_id = a.set_target_id AND n.project_id = a.project_id
                          AND n.kind = 'candidate_set'
                          AND (n.created_at > a.created_at OR (n.created_at = a.created_at AND n.id > a.id))
                          AND (n.set_outcome IS NOT NULL
                               OR (n.archived_at IS NULL
                                   AND EXISTS (SELECT 1 FROM versions nv JOIN candidates nc ON nc.version_id = nv.id
                                               WHERE nv.asset_id = n.id))))
      GROUP BY a.id`),
  );

/**
 * `fix_reported`: the time is the resolving. The fix must be in the current version; an agent that resolves without a
 * version reports no fix that could be judged. Without an open root thread of the user on this version: with a comment
 * there the ball is in the agent's court (`open_thread`). `o.asset_id = a.id` leads SQLite via `comments_open`; there is
 * no index on `version_id` alone.
 */
const fixPoints = (db: Conn, userId: string, assetFilter: SQL) =>
  atPoints(
    "fix_reported",
    db.all<{ assetId: string; at: number }>(sql`
      SELECT a.id AS assetId, r.resolved_at AS at
      FROM comments r
      JOIN assets a ON a.id = r.asset_id
      JOIN projects p ON p.id = a.project_id
      JOIN versions v ON v.id = a.current_version_id
      JOIN users u ON u.id = r.resolved_by
      WHERE r.state = 'resolved' AND r.author_id = ${userId} AND r.resolved_in_version_id = a.current_version_id
        AND a.kind = 'asset' AND v.status IN ('draft', 'review') AND u.kind = 'agent' AND ${assetFilter}
        AND NOT EXISTS (SELECT 1 FROM comments o
                        WHERE o.state = 'open' AND o.asset_id = a.id AND o.version_id = v.id
                          AND o.parent_id IS NULL AND o.author_id = ${userId})`),
  );

/**
 * `mentioned`: per comment with a mention by others, in an open thread. Since it was written, changed by editing or
 * reopening the thread; the mentioned user's own reopening does not count, one without an author does.
 */
const mentionPoints = (db: Conn, userId: string, assetFilter: SQL) =>
  spanPoints(
    "mentioned",
    db.all<{ assetId: string; since: number; changedAt: number }>(sql`
      SELECT r.asset_id AS assetId, c.created_at AS since,
        max(c.created_at, coalesce(c.edited_at, 0),
            CASE WHEN r.reopened_by IS NOT ${userId} THEN coalesce(r.reopened_at, 0) ELSE 0 END) AS changedAt
      FROM comment_mentions m
      JOIN comments c ON c.id = m.comment_id
      JOIN comments r ON r.id = coalesce(c.parent_id, c.id)
      JOIN assets a ON a.id = r.asset_id
      JOIN projects p ON p.id = a.project_id
      WHERE m.user_id = ${userId} AND c.author_id IS NOT ${userId} AND r.state = 'open' AND ${assetFilter}`),
  );

/**
 * `open_thread`: root threads of the user on versions and candidates of agents, kept ones too. Since creation or
 * reopening; changed by replies of others (the agent replies), not by one's own.
 */
const threadPoints = (db: Conn, userId: string, assetFilter: SQL) =>
  spanPoints(
    "open_thread",
    db.all<{ assetId: string; since: number; changedAt: number }>(sql`
      SELECT r.asset_id AS assetId, max(r.created_at, coalesce(r.reopened_at, 0)) AS since,
        max(r.created_at, coalesce(r.reopened_at, 0),
            coalesce((SELECT max(coalesce(x.edited_at, x.created_at)) FROM comments x
                      WHERE x.parent_id = r.id AND x.author_id IS NOT ${userId}), 0)) AS changedAt
      FROM comments r
      JOIN versions v ON v.id = r.version_id
      JOIN users u ON u.id = v.created_by
      JOIN assets a ON a.id = r.asset_id
      JOIN projects p ON p.id = a.project_id
      WHERE r.state = 'open' AND r.author_id = ${userId} AND u.kind = 'agent' AND ${assetFilter}`),
  );

/** `rejected`: the time is the version's last rejection; it must be the user's. */
const rejectionPoints = (db: Conn, userId: string, assetFilter: SQL) =>
  atPoints(
    "rejected",
    db.all<{ assetId: string; at: number }>(sql`
      SELECT a.id AS assetId, s.created_at AS at
      FROM versions v
      JOIN assets a ON a.current_version_id = v.id
      JOIN projects p ON p.id = a.project_id
      JOIN users u ON u.id = v.created_by
      JOIN status_changes s ON s.id = (SELECT l.id FROM status_changes l
                                       WHERE l.version_id = v.id AND l.to_status = 'rejected'
                                       ORDER BY l.created_at DESC, l.id DESC LIMIT 1)
      WHERE v.status = 'rejected' AND s.actor_id = ${userId} AND u.kind = 'agent' AND a.kind = 'asset'
        AND ${assetFilter}`),
  );

/**
 * `outcome`: the user's "None fits" decisions (`none`) on sets with candidates of an agent, as long as no follow-up set
 * was created afterwards (`setsWithFollowUp`). The time is the decision. A `picked` decision (ADR 0020) waits for no
 * agent; a pick rejected with `none` appears as `rejected` on the target.
 */
const outcomePoints = (db: Conn, userId: string, assetFilter: SQL) => {
  const rows = db.all<{ assetId: string; at: number }>(sql`
    SELECT a.id AS assetId, a.set_outcome_at AS at
    FROM assets a
    JOIN projects p ON p.id = a.project_id
    WHERE a.set_outcome = 'none' AND a.set_outcome_at IS NOT NULL
      AND a.set_outcome_by = ${userId}
      AND EXISTS (SELECT 1 FROM versions v JOIN users u ON u.id = v.created_by
                  WHERE v.asset_id = a.id AND u.kind = 'agent')
      AND ${assetFilter}`);
  const followed = setsWithFollowUp(
    db,
    rows.map((r) => ({ setId: r.assetId, at: r.at })),
  );
  return atPoints(
    "outcome",
    rows.filter((r) => !followed.has(r.assetId)),
  );
};

type Group = { assetId: string; reasons: Set<InboxReason>; since: number; changedAt: number };

/** The intersection of two project lists; `undefined` means all in each case. */
const intersect = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
  a === undefined ? b : b === undefined ? a : a.filter((id) => b.includes(id));

/**
 * The reasons of a view as points, unordered.
 */
export function pointsOf(
  db: Conn,
  side: InboxSide,
  userId: string,
  assetFilter: SQL,
  actionableFilter: SQL,
  inactionable: boolean,
): Point[] {
  // `candidates` waits for an action and applies only where the user may act.
  if (side === "me")
    return [
      ...(inactionable ? [] : candidatePoints(db, actionableFilter)),
      ...fixPoints(db, userId, assetFilter),
      ...mentionPoints(db, userId, assetFilter),
    ];
  return [
    ...threadPoints(db, userId, assetFilter),
    ...rejectionPoints(db, userId, assetFilter),
    ...outcomePoints(db, userId, assetFilter),
  ];
}

/** The two filters and whether the user may act anywhere; from reach and right to act. */
export function scopeOf(
  projectIds: readonly string[] | undefined,
  actionableProjectIds: readonly string[] | undefined,
) {
  const actionable = intersect(projectIds, actionableProjectIds);
  return {
    assetFilter: activeAssets(projectIds),
    actionableFilter: activeAssets(actionable),
    inactionable: actionable?.length === 0,
  };
}

/**
 * All entries of a view without content, unordered: per asset the reasons, the oldest `since`, the latest `changedAt`.
 * `candidates` only in `projectIds` intersected with `actionableProjectIds`.
 */
function findEntries(
  db: Conn,
  side: InboxSide,
  userId: string,
  projectIds: readonly string[] | undefined,
  actionableProjectIds: readonly string[] | undefined,
): Group[] {
  if (projectIds?.length === 0) return [];
  const { assetFilter, actionableFilter, inactionable } = scopeOf(projectIds, actionableProjectIds);
  return groupPoints(pointsOf(db, side, userId, assetFilter, actionableFilter, inactionable));
}

/** Bundles the points into entries: per asset the reasons, the oldest `since`, the latest `changedAt`. */
export function groupPoints(points: Point[]): Group[] {
  const groups = new Map<string, Group>();
  for (const point of points) {
    const group = groups.get(point.assetId);
    if (group) {
      group.reasons.add(point.reason);
      group.since = Math.min(group.since, point.since);
      group.changedAt = Math.max(group.changedAt, point.changedAt);
    } else {
      groups.set(point.assetId, {
        assetId: point.assetId,
        reasons: new Set([point.reason]),
        since: point.since,
        changedAt: point.changedAt,
      });
    }
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------- Content of a page

/**
 * Thumbnail of the first candidate that has one, per set (like the first place of `previewSha256s`): a set has no
 * current version in the domain sense, and the newest candidate often does not have its thumbnail yet.
 */
export function firstCandidateThumbnails(db: Conn, setIds: string[]): Map<string, string> {
  if (setIds.length === 0) return new Map();
  // SQLite: with `min()` the other column comes from the row of the smallest value.
  const rows = db
    .select({
      setId: versions.assetId,
      sha256: renditions.blobSha256,
      first: sql`min(${versions.number})`,
    })
    .from(renditions)
    .innerJoin(versions, eq(versions.id, renditions.versionId))
    .where(and(inArray(versions.assetId, setIds), eq(renditions.kind, LIST_THUMBNAIL_KIND)))
    .groupBy(versions.assetId)
    .all();
  return new Map(rows.map((r) => [r.setId, r.sha256]));
}

/** Assets, counters, previews and users of a page: one query each. */
function withContent(db: Conn, page: Group[]): InboxEntry[] {
  if (page.length === 0) return [];
  const info = new Map(
    db
      .select({
        id: assets.id,
        kind: assets.kind,
        projectId: assets.projectId,
        projectSlug: projects.slug,
        slug: assets.slug,
        name: assets.name,
        type: assets.type,
        currentVersion: versions.number,
        status: versions.status,
        createdBy: versions.createdBy,
      })
      .from(assets)
      .innerJoin(projects, eq(projects.id, assets.projectId))
      .leftJoin(versions, eq(versions.id, assets.currentVersionId))
      .where(
        inArray(
          assets.id,
          page.map((g) => g.assetId),
        ),
      )
      .all()
      .map((a) => [a.id, a]),
  );
  const idsOf = (kind: AssetKind) =>
    page.map((g) => g.assetId).filter((id) => info.get(id)?.kind === kind);
  const setIds = idsOf("candidate_set");
  const counts = candidateCountsOf(db, setIds);
  const setCreators = setCreatorsOf(db, setIds);
  const thumbnails = new Map([
    ...thumbnailsOf(db, idsOf("asset")),
    ...firstCandidateThumbnails(db, setIds),
  ]);
  const userOf = userRefLookup(
    db,
    [...info.values()].map((a) => a.createdBy),
  );

  return page.map((group): InboxEntry => {
    const asset = info.get(group.assetId);
    if (!asset) throw new Error(`Asset ${group.assetId} disappeared during the query`);
    const isSet = asset.kind === "candidate_set";
    return {
      kind: asset.kind,
      assetId: asset.id,
      ref: `${asset.projectSlug}/${asset.slug}`,
      projectId: asset.projectId,
      projectSlug: asset.projectSlug,
      slug: asset.slug,
      name: asset.name,
      type: asset.type,
      currentVersion: isSet ? null : asset.currentVersion,
      status: isSet ? null : asset.status,
      thumbnailSha256: thumbnails.get(asset.id) ?? null,
      reasons: INBOX_REASONS.filter((r) => group.reasons.has(r)),
      since: new Date(group.since),
      changedAt: new Date(group.changedAt),
      creator: isSet ? (setCreators.get(asset.id) ?? null) : userOf(asset.createdBy),
      counts: isSet ? (counts.get(asset.id) ?? null) : null,
    };
  });
}

/**
 * The inbox of user `userId` in one view, latest change first (at the same time the larger asset ID), paged by entries.
 * Only active assets in active projects. Whoever filters by `project` or pages passes the same values with every page;
 * the cursor carries only the position.
 */
export function inbox(db: Conn, filter: InboxFilter): Inbox {
  const limit = Math.min(Math.max(filter.limit ?? INBOX_PAGE_SIZE, 1), INBOX_MAX_PAGE_SIZE);
  const cursor = filter.cursor === undefined ? undefined : decodeCursor(filter.cursor);
  const projectId =
    filter.project === undefined ? undefined : getProject(db, filter.project, filter.projectIds).id;
  const projectIds = projectId === undefined ? filter.projectIds : [projectId];

  const sorted = findEntries(
    db,
    filter.side,
    filter.userId,
    projectIds,
    filter.actionableProjectIds,
  )
    .filter(
      (g) =>
        !cursor ||
        g.changedAt < cursor.changedAt ||
        (g.changedAt === cursor.changedAt && g.assetId < cursor.assetId),
    )
    .sort((a, b) => b.changedAt - a.changedAt || (a.assetId < b.assetId ? 1 : -1));
  const page = sorted.slice(0, limit);
  const last = page.at(-1);
  return {
    items: withContent(db, page),
    nextCursor:
      sorted.length > limit && last
        ? encodeCursor({ changedAt: last.changedAt, assetId: last.assetId })
        : undefined,
  };
}

/**
 * How many entries each view has; the same as the lists of `inbox` (same queries, same project restriction), for the
 * sidebar counters.
 */
export function inboxCounts(
  db: Conn,
  filter: Pick<InboxFilter, "userId" | "projectIds" | "actionableProjectIds">,
): InboxCounts {
  if (filter.projectIds?.length === 0) return { me: 0, agents: 0 };
  const { assetFilter, actionableFilter, inactionable } = scopeOf(
    filter.projectIds,
    filter.actionableProjectIds,
  );
  const points = (side: InboxSide) =>
    pointsOf(db, side, filter.userId, assetFilter, actionableFilter, inactionable);
  return {
    me: groupPoints(points("me")).length,
    agents: groupPoints(points("agents")).length,
  };
}
