// Open feedback (F-64): everything an actor (agent or human) should work on next, grouped by asset or candidate set.
// Basis of `GET /feedback/open`, `kiste feedback` and `list_open_feedback`.
//
// Sources:
// (a) open threads on versions and candidates the actor created; an own root comment counts only once someone else
//     has replied (a note to oneself is not feedback);
// (b) open threads in which someone else @mentions the actor (root or reply);
// (c) open rejections of own versions (`openRejections`);
// (d) a decision on a set (ADR 0020), on a set with candidates of the actor, by someone else: `none` open until a
//     follow-up set (`provenance.derivedFrom` on the set, created after the decision) exists, so without `since`
//     however old it is; `picked` as information only in the window since `since`, without `since` the last 7 days.
//
// Polling in a loop: every point has a change time (thread: last post by others or reopening by others; rejection:
// its time; decision: its time). The actor's own comments, edits and reopenings do not count, nor does their own
// decision; older rows without an author (`reopened_by` empty) count. A poll at time `asOf` reports only points that
// changed before it, with `since` only those from `since` on (inclusive): every change thus falls into exactly one
// window [since, asOf), and `nextSince` = `asOf` continues without a gap. Whatever is created in the same millisecond
// as the poll comes with the next one.
//
// Paging: all pages compute with `asOf`, `since` and project of the first page (in the cursor). Points that change from
// `asOf` on count on no page. Between two pages the key of a group (its oldest point) can thus only grow, except for
// the exceptions below: at worst a group comes twice, but it is never missing, and whatever changes from `asOf` on
// comes with the next poll. Exceptions in which something shows up only in a poll without `since`:
// - Operations without a timestamp of their own (making an older rejected version current again, unarchiving,
//   moving): their points carry old times; `since` does not catch them, and while paging they can lower the key of
//   their group.
// - A reply written from `asOf` on and deleted again while paging: its thread is missing on the later pages. If its
//   change time without the reply is before `asOf` (= `nextSince`), the next poll with `since` does not report it
//   either, otherwise it does. If it reappears while paging, it can lower the key of its group.
import { asc, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { type Anchor, type AnchorPx, anchorPixels } from "../anchors.ts";
import {
  type AssetKind,
  type CommentSystemKind,
  DomainError,
  FEEDBACK_MAX_PAGE_SIZE,
  FEEDBACK_PAGE_SIZE,
  FEEDBACK_PICKED_WINDOW_MS,
  FEEDBACK_REASONS,
  type FeedbackReason,
  type ProjectRole,
  type SetDecisionKind,
  type VersionStatus,
} from "../index.ts";
import { type SetDecision, setChoicesOf, setsWithFollowUp, toSetDecision } from "./candidates.ts";
import { getProject } from "./catalog.ts";
import { anchorSizeOf, imageSizeOf } from "./comments.ts";
import type { Conn } from "./index.ts";
import { actingRoleLookup } from "./members.ts";
import { assets, comments, projects, versions } from "./schema.ts";
import { type OpenRejection, openRejections } from "./status.ts";
import { type UserRef, userRefLookup } from "./users.ts";

export type FeedbackComment = {
  id: string;
  /** `null` if the admin token commented. */
  author: UserRef | null;
  /** The role the author acts with in the project now (`actingRoleLookup`); `null` without one. */
  authorRole: ProjectRole | null;
  /** Markdown, as stored. */
  body: string;
  createdAt: Date;
  editedAt: Date | null;
};

export type FeedbackThread = {
  /** ID of the root comment: reply to it (`parentId`) and resolve it. */
  id: string;
  /** The commented version or candidate. */
  version: number;
  versionId: string;
  /** Place of the root comment on the version (F-53, ADR 0013); `null` without a place. */
  anchor: Anchor | null;
  /** The place in pixels of the main file, for an image of known size, otherwise `null`. */
  anchorPx: AnchorPx | null;
  /** Why the thread is included; both if it is on an own version and mentions the actor. */
  reasons: FeedbackReason[];
  /** Since when the thread is open (root comment created). */
  createdAt: Date;
  /** Last change by others (comment, reply, edit) or last reopening; `since` checks it. */
  changedAt: Date;
  /**
   * Written by the server (S-15): `pick` for the "Picked: …" thread of a decision; `null` for a user's thread, whatever
   * its words.
   */
  system: CommentSystemKind | null;
  /** Root comment first, then the replies, oldest first. */
  comments: FeedbackComment[];
};

export type FeedbackRejection = Pick<
  OpenRejection,
  "version" | "versionId" | "reason" | "rejectedBy" | "rejectedAt"
>;

export type FeedbackGroup = {
  kind: AssetKind;
  assetId: string;
  projectSlug: string;
  slug: string;
  /** `project/asset` or `project/set`. */
  ref: string;
  name: string;
  /** Only for candidate sets: a raw set (ADR 0021); `false` for assets. */
  raw: boolean;
  /** Current version and its status; `null` for candidate sets (meaningless there, ADR 0006). */
  currentVersion: number | null;
  status: VersionStatus | null;
  /** Oldest point of the group: threads by `createdAt`, rejection by `rejectedAt`, decision by `at`. */
  oldestAt: Date;
  threads: FeedbackThread[];
  /** Only for assets; a set has no current version in the domain sense. */
  rejection: FeedbackRejection | null;
  /**
   * Only for candidate sets: someone else's decision (ADR 0020). `none` is there until a follow-up set came, `picked`
   * only in the poll's window (`since`, without `since` seven days); otherwise `null`.
   */
  decision: SetDecision | null;
};

export type OpenFeedback = {
  items: FeedbackGroup[];
  nextCursor?: string;
  /**
   * Server time at the start of the poll, the same value on all pages: `since` for the next poll, after the last
   * page.
   */
  nextSince: Date;
};

export type FeedbackFilter = {
  /** The actor: their versions, candidates and mentions. */
  userId: string;
  /** Only this project (ID or slug); foreign or unknown: `not_found`. No effect with `cursor`. */
  project?: string;
  /** Allowed projects of a token (ADR 0008); not part of the API. Applies with `cursor` too. */
  projectIds?: readonly string[];
  /** Only changes from this time on (inclusive). No effect with `cursor`. */
  since?: Date;
  /** From `nextCursor` of the previous page; carries poll time, `since` and project of the first page. */
  cursor?: string;
  /** Groups per page, default `FEEDBACK_PAGE_SIZE`, at most `FEEDBACK_MAX_PAGE_SIZE`. */
  limit?: number;
  /** For tests: server time of the poll. */
  now?: Date;
};

// ---------------------------------------------------------------- Cursor

/**
 * What all pages of a poll have in common (poll time, `since` and project of the first page) and the sort key of the
 * last group (oldest point, asset ID).
 */
type Cursor = {
  asOf: number;
  since: number | null;
  projectId: string | null;
  oldest: number;
  assetId: string;
};

const encodeCursor = (c: Cursor) =>
  Buffer.from(JSON.stringify([c.asOf, c.since, c.projectId, c.oldest, c.assetId])).toString(
    "base64url",
  );

function decodeCursor(cursor: string): Cursor {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (Array.isArray(value) && value.length === 5) {
      const [asOf, since, projectId, oldest, assetId] = value;
      if (
        Number.isSafeInteger(asOf) &&
        (since === null || Number.isSafeInteger(since)) &&
        (projectId === null || typeof projectId === "string") &&
        Number.isSafeInteger(oldest) &&
        typeof assetId === "string"
      ) {
        return { asOf, since, projectId, oldest, assetId };
      }
    }
  } catch {
    // below: invalid
  }
  throw new DomainError("invalid", "Invalid cursor");
}

// ---------------------------------------------------------------- Finding points

/** An open thread, without content; times in milliseconds. */
type ThreadPoint = {
  id: string;
  assetId: string;
  createdAt: number;
  changedAt: number;
  reasons: string;
};

/**
 * A set with a reported decision, without content; `at` is its time in milliseconds, `kind` the value of
 * `set_outcome`.
 */
type DecisionPoint = { assetId: string; at: number; kind: SetDecisionKind };

/** Only active assets in active projects, possibly only allowed projects (aliases `a` and `p`). */
export const activeAssets = (projectIds: readonly string[] | undefined) => sql`
  a.archived_at IS NULL AND p.archived_at IS NULL
  ${
    projectIds
      ? sql`AND a.project_id IN (${sql.join(
          projectIds.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql``
  }`;

/**
 * Open threads from (a) and (b), one row per thread with all reasons. `changedAt`: latest post by others (created or
 * edited) or last reopening, unless the actor reopened it themselves (without an author it counts). The query goes via
 * the open root comments (`comments_open`) and the actor's mentions (`comment_mentions_user`).
 */
function threadPoints(db: Conn, userId: string, assetFilter: SQL): ThreadPoint[] {
  return db.all<ThreadPoint>(sql`
    WITH matched (root_id, reason) AS (
      SELECT r.id, 'own_version'
      FROM comments r JOIN versions v ON v.id = r.version_id
      WHERE r.state = 'open' AND v.created_by = ${userId}
        AND (r.author_id IS NOT ${userId}
             OR EXISTS (SELECT 1 FROM comments x WHERE x.parent_id = r.id AND x.author_id IS NOT ${userId}))
      UNION
      SELECT coalesce(c.parent_id, c.id), 'mentioned'
      FROM comment_mentions m JOIN comments c ON c.id = m.comment_id
      WHERE m.user_id = ${userId} AND c.author_id IS NOT ${userId}
    )
    SELECT r.id AS id, r.asset_id AS assetId, r.created_at AS createdAt,
      group_concat(m.reason) AS reasons,
      max(
        CASE WHEN r.author_id IS NOT ${userId} THEN coalesce(r.edited_at, r.created_at) ELSE 0 END,
        CASE WHEN r.reopened_by IS NOT ${userId} THEN coalesce(r.reopened_at, 0) ELSE 0 END,
        coalesce((SELECT max(coalesce(x.edited_at, x.created_at)) FROM comments x
                  WHERE x.parent_id = r.id AND x.author_id IS NOT ${userId}), 0)
      ) AS changedAt
    FROM matched m
    JOIN comments r ON r.id = m.root_id
    JOIN assets a ON a.id = r.asset_id
    JOIN projects p ON p.id = a.project_id
    WHERE r.state = 'open' AND ${assetFilter}
    GROUP BY r.id`);
}

/**
 * Sets with a decision (d) in which the actor created candidates, decided by someone else (one's own decision is not
 * feedback to oneself): all `picked` (the caller checks the window), `none` only without a follow-up set
 * (`setsWithFollowUp`). The query goes via the index on the decided sets; the `+` before `v.created_by` keeps SQLite
 * from using the index `versions_created_by`, which would run through all of the actor's versions.
 */
function decisionPoints(db: Conn, userId: string, assetFilter: SQL): DecisionPoint[] {
  const rows = db.all<DecisionPoint>(sql`
    SELECT a.id AS assetId, a.set_outcome_at AS at, a.set_outcome AS kind
    FROM assets a
    JOIN projects p ON p.id = a.project_id
    WHERE a.set_outcome IS NOT NULL AND a.set_outcome_at IS NOT NULL AND a.set_outcome_by IS NOT ${userId}
      AND EXISTS (SELECT 1 FROM versions v WHERE v.asset_id = a.id AND +v.created_by = ${userId})
      AND ${assetFilter}`);
  const followed = setsWithFollowUp(
    db,
    rows.filter((r) => r.kind === "none").map((r) => ({ setId: r.assetId, at: r.at })),
  );
  return rows.filter((r) => r.kind === "picked" || !followed.has(r.assetId));
}

type Group = {
  assetId: string;
  oldest: number;
  threads: ThreadPoint[];
  rejection?: OpenRejection;
  /** Time of the decision, if it is reported. */
  decisionAt?: number;
};

// ---------------------------------------------------------------- Content of a page

/**
 * Open feedback of user `userId`, grouped by asset or set, oldest points first (groups by their oldest point, within
 * each point by its time). A thread comes only once, even if it stems from several sources; only active assets in
 * active projects. Paging goes by groups.
 *
 * First all points are searched without content (one query per source, independent of their number), then assets,
 * comments, decisions and users are loaded only for the groups of the page, one query each.
 */
export function openFeedback(db: Conn, filter: FeedbackFilter): OpenFeedback {
  const { userId } = filter;
  const limit = Math.min(Math.max(filter.limit ?? FEEDBACK_PAGE_SIZE, 1), FEEDBACK_MAX_PAGE_SIZE);
  // With a cursor, poll time, `since` and project of the first page apply; different values do not count.
  const cursor = filter.cursor === undefined ? undefined : decodeCursor(filter.cursor);
  const asOf = cursor ? cursor.asOf : (filter.now ?? new Date()).getTime();
  const sinceMs = cursor ? (cursor.since ?? undefined) : filter.since?.getTime();
  const project = cursor ? (cursor.projectId ?? undefined) : filter.project;
  const nextSince = new Date(asOf);
  // The actor must be allowed to see a project from the cursor too.
  const projectId =
    project === undefined ? undefined : getProject(db, project, filter.projectIds).id;
  const projectIds = projectId === undefined ? filter.projectIds : [projectId];
  if (projectIds?.length === 0) return { items: [], nextSince };
  const assetFilter = activeAssets(projectIds);
  /** In the window of this poll: changed before `asOf` and, with `since`, from `since` on. */
  const inWindow = (changedAt: number) =>
    changedAt < asOf && (sinceMs === undefined || changedAt >= sinceMs);

  const groups = new Map<string, Group>();
  const groupOf = (assetId: string) => {
    let group = groups.get(assetId);
    if (!group) {
      group = { assetId, oldest: Number.POSITIVE_INFINITY, threads: [] };
      groups.set(assetId, group);
    }
    return group;
  };

  for (const thread of threadPoints(db, userId, assetFilter)) {
    if (!inWindow(thread.changedAt)) continue;
    const group = groupOf(thread.assetId);
    group.threads.push(thread);
    group.oldest = Math.min(group.oldest, thread.createdAt);
  }
  for (const rejection of openRejections(db, { createdBy: userId, projectIds })) {
    // Without history (legacy data) a rejection has no time: open yes, changed since `since` never.
    const at = rejection.rejectedAt?.getTime() ?? 0;
    if (!inWindow(at) || (sinceMs !== undefined && rejection.rejectedAt === null)) continue;
    const group = groupOf(rejection.asset.id);
    group.rejection = rejection;
    group.oldest = Math.min(group.oldest, at);
  }
  /** Start of the window for `picked` decisions: `since`, otherwise seven days before the poll. */
  const from = sinceMs ?? asOf - FEEDBACK_PICKED_WINDOW_MS;
  for (const decision of decisionPoints(db, userId, assetFilter)) {
    const picked = decision.kind === "picked";
    if (picked ? decision.at < from || decision.at >= asOf : !inWindow(decision.at)) continue;
    const group = groupOf(decision.assetId);
    group.decisionAt = decision.at;
    group.oldest = Math.min(group.oldest, decision.at);
  }

  const sorted = [...groups.values()]
    .filter(
      (g) =>
        !cursor ||
        g.oldest > cursor.oldest ||
        (g.oldest === cursor.oldest && g.assetId > cursor.assetId),
    )
    .sort((a, b) => a.oldest - b.oldest || (a.assetId < b.assetId ? -1 : 1));
  const page = sorted.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    sorted.length > limit && last
      ? encodeCursor({
          asOf,
          since: sinceMs ?? null,
          projectId: projectId ?? null,
          oldest: last.oldest,
          assetId: last.assetId,
        })
      : undefined;
  return { items: withContent(db, page), nextCursor, nextSince };
}

/** Assets, threads and decisions of a page: one query each, plus one for all users. */
function withContent(db: Conn, page: Group[]): FeedbackGroup[] {
  if (page.length === 0) return [];
  const info = new Map(
    db
      .select({
        id: assets.id,
        kind: assets.kind,
        slug: assets.slug,
        name: assets.name,
        projectId: assets.projectId,
        projectSlug: projects.slug,
        currentVersion: versions.number,
        status: versions.status,
        setOutcome: assets.setOutcome,
        setOutcomeReasons: assets.setOutcomeReasons,
        setOutcomeNote: assets.setOutcomeNote,
        setOutcomeBy: assets.setOutcomeBy,
        setOutcomeAt: assets.setOutcomeAt,
        setTargetId: assets.setTargetId,
        setRaw: assets.setRaw,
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

  const rootIds = page.flatMap((g) => g.threads.map((t) => t.id));
  const commentRows =
    rootIds.length === 0
      ? []
      : db
          .select({
            id: comments.id,
            parentId: comments.parentId,
            versionId: comments.versionId,
            version: versions.number,
            anchor: comments.anchor,
            anchorSize: anchorSizeOf(comments.anchor, versions.metadata),
            authorId: comments.authorId,
            body: comments.body,
            system: comments.system,
            createdAt: comments.createdAt,
            editedAt: comments.editedAt,
          })
          .from(comments)
          .innerJoin(versions, eq(versions.id, comments.versionId))
          .where(or(inArray(comments.id, rootIds), inArray(comments.parentId, rootIds)))
          .orderBy(asc(comments.createdAt), asc(comments.id))
          .all();

  const decided = page.filter((g) => g.decisionAt !== undefined).map((g) => g.assetId);
  const choicesOf = setChoicesOf(db, decided);
  const userOf = userRefLookup(db, [
    ...commentRows.map((c) => c.authorId),
    ...decided.map((id) => info.get(id)?.setOutcomeBy ?? null),
  ]);
  const roleOf = actingRoleLookup(
    db,
    commentRows.map((c) => c.authorId),
  );
  const threadComments = new Map<string, typeof commentRows>();
  for (const row of commentRows) {
    const rootId = row.parentId ?? row.id;
    threadComments.set(rootId, [...(threadComments.get(rootId) ?? []), row]);
  }

  return page.map((group): FeedbackGroup => {
    const asset = info.get(group.assetId);
    if (!asset) throw new Error(`Asset ${group.assetId} disappeared during the query`);
    const isSet = asset.kind === "candidate_set";
    const threads = group.threads
      .map((point): FeedbackThread => {
        const rows = threadComments.get(point.id) ?? [];
        const root = rows.find((r) => r.id === point.id);
        if (!root) throw new Error(`Comment ${point.id} disappeared during the query`);
        return {
          id: point.id,
          version: root.version,
          versionId: root.versionId,
          anchor: root.anchor,
          anchorPx: root.anchor && anchorPixels(root.anchor, imageSizeOf(root.anchorSize)),
          reasons: FEEDBACK_REASONS.filter((r) => point.reasons.split(",").includes(r)),
          createdAt: new Date(point.createdAt),
          changedAt: new Date(point.changedAt),
          system: root.system,
          // Root first, even if a reply has the same time.
          comments: [root, ...rows.filter((r) => r !== root)].map((r) => ({
            id: r.id,
            author: userOf(r.authorId),
            authorRole: roleOf(asset.projectId, r.authorId),
            body: r.body,
            createdAt: r.createdAt,
            editedAt: r.editedAt,
          })),
        };
      })
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
    const { rejection } = group;
    return {
      kind: asset.kind,
      assetId: asset.id,
      projectSlug: asset.projectSlug,
      slug: asset.slug,
      ref: `${asset.projectSlug}/${asset.slug}`,
      name: asset.name,
      raw: isSet && asset.setRaw,
      currentVersion: isSet ? null : asset.currentVersion,
      status: isSet ? null : asset.status,
      oldestAt: new Date(group.oldest),
      threads,
      rejection: rejection
        ? {
            version: rejection.version,
            versionId: rejection.versionId,
            reason: rejection.reason,
            rejectedBy: rejection.rejectedBy,
            rejectedAt: rejection.rejectedAt,
          }
        : null,
      decision:
        group.decisionAt === undefined
          ? null
          : toSetDecision(
              asset,
              choicesOf.get(asset.id) ?? { favorite: null, pick: null, target: null },
              userOf,
            ),
    };
  });
}
