// A project's cast (ADR 0025, sections 1 and 2): every asset of kind `asset` exactly once, with exactly one state for
// the viewer, in this order of precedence:
// - `waiting`: the asset or a set with this target has a reason of view `me` (the same queries as the inbox, `pointsOf`
//   in `inbox.ts`; visibility and right to act as in `InboxFilter`). A set without a target with the reason
//   `candidates` is an entry of its own (`kind = candidate_set`); other sets never have an entry.
// - `new`: not judged and changed since the last pass (`project_seen.seen_at`); without a row, everything not judged.
//   The current version is judged if its status is `approved` or `rejected`, or a human (not an agent) has an open root
//   thread on it, or if a human's `picked` decision after it fell on an unbuilt candidate of a run (ADR 0025,
//   addendum). An asset without a version is never `new`.
// - otherwise the "in game" state (`usage`, ADR 0023), across all consumers (ADR 0026).
//
// `changedAt` is the later of (a) the creation of the current version and (b) the earliest `since` of all `usage` rows
// (open or closed) of a version in game; with several versions in game, the latest of these values. So a renamed path
// of the same version (`syncUsage` closes the old row and starts a new one) makes nothing new.
//
// Built like `inbox`: first the states of all assets are determined without content (one query per building block,
// independent of their number), then content, runs and "Previously" are loaded only for the entries of the page.
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  type AssetKind,
  type AssetType,
  type AuditContext,
  CAST_MAX_PAGE_SIZE,
  CAST_PAGE_SIZE,
  CAST_STATES,
  type CastState,
  DomainError,
  INBOX_REASONS,
  type InboxReason,
  type SetDecisionKind,
  type UsageState,
  type VersionStatus,
} from "../index.ts";
import { candidateCountsOf, setChoicesOf, setCreatorsOf } from "./candidates.ts";
import { getProject, listProjects, thumbnailsOf } from "./catalog.ts";
import { activeAssets } from "./feedback.ts";
import { firstCandidateThumbnails, groupPoints, pointsOf, scopeOf } from "./inbox.ts";
import type { Conn } from "./index.ts";
import { assets, candidates, projectSeen, projects, versions } from "./schema.ts";
import { trashAsset } from "./trash.ts";
import { type UserRef, userRefLookup } from "./users.ts";

/**
 * "In game" of an entry across all consumers (ADR 0026): `consumer`, `version` and `path` of the row shown; for
 * `in_game` the first open one whose version is not the current one, then by consumer and path (so the row shows that
 * some consumer is behind); for `left_game` the most recently closed one (at the same time the alphabetically first by
 * consumer and path; for the groups by folder, ADR 0025); for `never` `null`. `morePaths` the other open rows of all
 * consumers (otherwise 0), `until` only for `left_game` (when the asset last left the game), `consumers` the number of
 * consumers with an open row (0 for `left_game` and `never`).
 */
export type CastUsage = {
  state: UsageState;
  version: number | null;
  path: string | null;
  morePaths: number;
  until: Date | null;
  consumer: string | null;
  consumers: number;
};

/**
 * The run of the current version (`AssetRun.current`, ADR 0021): the set whose pick it comes from. `note` is the set's
 * description.
 */
export type CastRun = {
  id: string;
  /** `project/set`. */
  ref: string;
  name: string;
  candidates: number;
  favorite: number | null;
  pick: number | null;
  decision: SetDecisionKind | null;
  raw: boolean;
  note: string;
};

export type CastEntry = {
  kind: AssetKind;
  assetId: string;
  /** `project/asset` or `project/set`. */
  ref: string;
  slug: string;
  name: string;
  type: AssetType;
  /** Current version and its status; `null` for candidate sets (like `InboxEntry`). */
  currentVersion: number | null;
  status: VersionStatus | null;
  /** List thumbnail of the current version; for sets that of the first candidate that has one. */
  thumbnailSha256: string | null;
  /** Who created the current version, for sets the creator of the first candidate; `null` without a user. */
  creator: UserRef | null;
  state: CastState;
  /** Only for `waiting`, in the order of `INBOX_REASONS`; otherwise empty. */
  reasons: InboxReason[];
  /**
   * Only for `waiting`: `project/slug` of the inbox entry of view `me` that causes the state (the asset itself or a set
   * with this target; with several, the one with the latest change); otherwise `null`.
   */
  waitingRef: string | null;
  /** See the head of the file; for sets without a target the latest creation of a candidate. */
  changedAt: Date;
  usage: CastUsage;
  /**
   * "Previously": the version in game if it is not the current one; otherwise the version of the most recently closed
   * `usage` row with another version; otherwise the highest existing version number below the current one; otherwise `null`.
   */
  compareVersion: number | null;
  /** Runs of the asset like `listAssetRuns` (not archived, with candidates, in the same project). */
  runs: number;
  currentRun: CastRun | null;
  /** Description of `currentRun`, otherwise the note of the current version (for sets the set's description). */
  note: string;
  deletionSuggested: boolean;
  /** "Needed for" (ADR 0028): the purpose, otherwise `null`; also set in states other than `needed`. */
  neededFor: string | null;
};

export type Cast = {
  items: CastEntry[];
  nextCursor: string | null;
  /** Entries per state, filtered by `type`, without `state`. */
  counts: Record<CastState, number>;
  /** 1 ms before the query began: the value "Seen everything" passes to `setProjectSeen` as `until`. */
  asOf: Date;
  /** The viewer's last pass, `null` without. */
  seenAt: Date | null;
  /** `projects.usage_synced_at`: last `kiste sync`, `null` as long as nothing was ever reported. */
  syncedAt: Date | null;
};

export type CastFilter = {
  /** The viewer. */
  userId: string;
  /** Project (ID or slug); foreign or unknown: `not_found`. */
  project: string;
  /** Allowed projects of a token or the reach (like `InboxFilter`); not part of the API. */
  projectIds?: readonly string[];
  /** Projects in which the user may act (like `InboxFilter`): only there does `candidates` wait. */
  actionableProjectIds?: readonly string[];
  /** Only this state; the counters stay those of all states. */
  state?: CastState;
  /** Only this type; applies to the counters too. */
  type?: AssetType;
  /** From `nextCursor` of the previous page; the other values repeat the first page. */
  cursor?: string;
  /** Entries per page, default `CAST_PAGE_SIZE`, at most `CAST_MAX_PAGE_SIZE`. */
  limit?: number;
};

/** The cast counts of a visible active project, for the start page and the sidebar (`castCounts`). */
export type CastCount = {
  projectId: string;
  projectSlug: string;
  /** Entries per state, all six: the same as the project's `Cast.counts` without `type` and `state`. */
  counts: Record<CastState, number>;
  /** `projects.usage_synced_at`: last `kiste sync`, `null` as long as nothing was ever reported (like `Cast.syncedAt`). */
  syncedAt: Date | null;
};

// ---------------------------------------------------------------- States without content

/** What the page needs to know about an asset's "in game"; times in milliseconds. */
type UsageFacts = {
  state: UsageState;
  /** Open rows of all consumers: first those whose version is not the current one, then by consumer and path. */
  open: { versionId: string; number: number; path: string; consumer: string }[];
  /** The row shown: for `in_game` the first of `open`, for `left_game` the most recently closed one. */
  shown: { number: number; path: string; consumer: string } | null;
  until: number | null;
  /** Latest first use of a version in game; `null` without a version in game. */
  firstUsed: number | null;
  /** "Previously" from `usage`, `null` without. */
  compare: number | null;
};

/** An entry without content; times in milliseconds. */
type Row = {
  assetId: string;
  projectId: string;
  kind: AssetKind;
  state: CastState;
  reasons: Set<InboxReason>;
  /** Asset or set of the inbox that causes the `waiting` state; otherwise `null`. */
  waitingSource: string | null;
  changedAt: number;
  usage: UsageFacts | null;
  currentVersionId: string | null;
};

const NEVER: UsageFacts = {
  state: "never",
  open: [],
  shown: null,
  until: null,
  firstUsed: null,
  compare: null,
};

/** The `usage` rows of the assets in `assetFilter` as `UsageFacts` per asset; `currentOf` names the current version. */
function usageFacts(
  db: Conn,
  assetFilter: SQL,
  currentOf: (assetId: string) => string | null,
): Map<string, UsageFacts> {
  const rows = db.all<{
    assetId: string;
    versionId: string;
    number: number;
    path: string;
    consumer: string;
    since: number;
    until: number | null;
  }>(sql`
    SELECT u.asset_id AS assetId, u.version_id AS versionId, v.number AS number, u.path AS path,
      u.consumer AS consumer, u.since AS since, u.until AS until
    FROM usage u
    JOIN assets a ON a.id = u.asset_id
    JOIN projects p ON p.id = a.project_id
    JOIN versions v ON v.id = u.version_id
    WHERE a.kind = 'asset' AND a.deleted_at IS NULL AND ${assetFilter}`);
  const byAsset = new Map<string, typeof rows>();
  for (const r of rows) byAsset.set(r.assetId, [...(byAsset.get(r.assetId) ?? []), r]);

  // By consumer, then path (ADR 0026).
  const byName = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    a.consumer < b.consumer
      ? -1
      : a.consumer > b.consumer
        ? 1
        : a.path < b.path
          ? -1
          : a.path > b.path
            ? 1
            : 0;
  const result = new Map<string, UsageFacts>();
  for (const [assetId, list] of byAsset) {
    const current = currentOf(assetId);
    // Whoever is behind comes first; otherwise by consumer and path.
    const behind = (r: (typeof rows)[number]) => (r.versionId === current ? 1 : 0);
    const open = list
      .filter((r) => r.until === null)
      .sort((a, b) => behind(a) - behind(b) || byName(a, b));
    const firstSince = new Map<string, number>();
    for (const r of list) {
      firstSince.set(r.versionId, Math.min(r.since, firstSince.get(r.versionId) ?? r.since));
    }
    const closed = list.filter((r) => r.until !== null);
    const lastClosedOther = closed
      .filter((r) => r.versionId !== current)
      .sort((a, b) => (b.until ?? 0) - (a.until ?? 0) || b.since - a.since)[0];
    const inGameOther = open[0]?.versionId === current ? undefined : open[0];
    const lastClosed = [...closed].sort(
      (a, b) => (b.until ?? 0) - (a.until ?? 0) || byName(a, b),
    )[0];
    const shown = open[0] ?? lastClosed;
    result.set(assetId, {
      state: open.length > 0 ? "in_game" : "left_game",
      open,
      shown: shown ? { number: shown.number, path: shown.path, consumer: shown.consumer } : null,
      until: open.length > 0 ? null : (lastClosed?.until ?? null),
      firstUsed:
        open.length > 0
          ? Math.max(...open.map((r) => firstSince.get(r.versionId) ?? r.since))
          : null,
      compare: inGameOther?.number ?? lastClosedOther?.number ?? null,
    });
  }
  return result;
}

/**
 * The entries of projects `projectIds` for `userId` without content, unordered. `seenOf` names the last pass per
 * project (`null` without). `type` limits to this type.
 */
function castRows(
  db: Conn,
  userId: string,
  projectIds: readonly string[],
  actionableProjectIds: readonly string[] | undefined,
  seenOf: (projectId: string) => number | null,
  type: AssetType | undefined,
): Row[] {
  if (projectIds.length === 0) return [];
  const assetFilter = activeAssets(projectIds);
  const typeFilter = type === undefined ? sql`` : sql`AND a.type = ${type}`;

  const base = db.all<{
    assetId: string;
    projectId: string;
    assetCreated: number;
    currentVersionId: string | null;
    status: VersionStatus | null;
    versionCreated: number | null;
    neededFor: string | null;
  }>(sql`
    SELECT a.id AS assetId, a.project_id AS projectId, a.created_at AS assetCreated,
      a.current_version_id AS currentVersionId, v.status AS status, v.created_at AS versionCreated,
      a.needed_for AS neededFor
    FROM assets a
    JOIN projects p ON p.id = a.project_id
    LEFT JOIN versions v ON v.id = a.current_version_id
    WHERE a.kind = 'asset' AND a.deleted_at IS NULL AND ${assetFilter} ${typeFilter}`);
  const baseById = new Map(base.map((b) => [b.assetId, b]));

  // Judged by a human's open root thread on the current version (via `comments_open`).
  const threaded = new Set(
    db
      .all<{ assetId: string }>(sql`
        SELECT DISTINCT a.id AS assetId
        FROM comments r
        JOIN assets a ON a.id = r.asset_id AND a.current_version_id = r.version_id
        JOIN projects p ON p.id = a.project_id
        JOIN users u ON u.id = r.author_id
        WHERE r.state = 'open' AND r.parent_id IS NULL AND u.kind <> 'agent' AND a.kind = 'asset'
          AND ${assetFilter}`)
      .map((r) => r.assetId),
  );

  // Judged by an unbuilt pick (ADR 0025, addendum): a human's `picked` decision points to a candidate without a version
  // in the target and came after the current version was created; it is the agent's turn (it builds it). Only decided
  // sets (index `assets_set_outcome`), in their target's project as with the runs.
  const pickedUnbuilt = new Set(
    db
      .all<{ assetId: string }>(sql`
        SELECT DISTINCT a.id AS assetId
        FROM assets s
        JOIN candidates c ON c.version_id = s.set_pick_id
        JOIN assets a ON a.id = s.set_target_id AND a.project_id = s.project_id
        JOIN projects p ON p.id = a.project_id
        LEFT JOIN versions v ON v.id = a.current_version_id
        LEFT JOIN users u ON u.id = s.set_outcome_by
        WHERE s.set_outcome = 'picked' AND s.kind = 'candidate_set' AND s.archived_at IS NULL
          AND s.deleted_at IS NULL AND c.target_version_id IS NULL
          AND (u.kind IS NULL OR u.kind <> 'agent')
          AND s.set_outcome_at > coalesce(v.created_at, 0) AND a.kind = 'asset' AND ${assetFilter}`)
      .map((r) => r.assetId),
  );

  const usage = usageFacts(db, assetFilter, (id) => baseById.get(id)?.currentVersionId ?? null);

  // "Waiting for you": the reasons of view `me`; those of a set with a target belong to the target.
  const {
    assetFilter: meFilter,
    actionableFilter,
    inactionable,
  } = scopeOf(projectIds, actionableProjectIds);
  const groups = groupPoints(pointsOf(db, "me", userId, meFilter, actionableFilter, inactionable));
  // Per waiting asset the reasons and the inbox entry that brings them (with several, the latest).
  const waiting = new Map<
    string,
    { reasons: Set<InboxReason>; source: string; sourceChangedAt: number }
  >();
  const addWaiting = (
    assetId: string,
    reasons: Iterable<InboxReason>,
    source: string,
    sourceChangedAt: number,
  ) => {
    const known = waiting.get(assetId);
    const entry = known ?? { reasons: new Set<InboxReason>(), source, sourceChangedAt };
    for (const r of reasons) entry.reasons.add(r);
    if (known && sourceChangedAt > known.sourceChangedAt) {
      entry.source = source;
      entry.sourceChangedAt = sourceChangedAt;
    }
    waiting.set(assetId, entry);
  };
  const others = groups.filter((g) => !baseById.has(g.assetId));
  const otherInfo = new Map(
    (others.length === 0
      ? []
      : db
          .select({
            id: assets.id,
            kind: assets.kind,
            projectId: assets.projectId,
            targetId: assets.setTargetId,
            type: assets.type,
          })
          .from(assets)
          .where(
            inArray(
              assets.id,
              others.map((g) => g.assetId),
            ),
          )
          .all()
    ).map((a) => [a.id, a]),
  );
  const setRows: Row[] = [];
  for (const group of groups) {
    if (baseById.has(group.assetId)) {
      addWaiting(group.assetId, group.reasons, group.assetId, group.changedAt);
      continue;
    }
    const info = otherInfo.get(group.assetId);
    if (info?.kind !== "candidate_set") continue; // an asset of another type
    if (info.targetId !== null) {
      // A target in another project stays hidden (like `listAssetRuns`).
      if (baseById.get(info.targetId)?.projectId === info.projectId) {
        addWaiting(info.targetId, group.reasons, group.assetId, group.changedAt);
      }
    } else if (group.reasons.has("candidates") && (type === undefined || info.type === type)) {
      setRows.push({
        assetId: info.id,
        projectId: info.projectId,
        kind: "candidate_set",
        state: "waiting",
        reasons: group.reasons,
        waitingSource: info.id,
        changedAt: group.changedAt,
        usage: null,
        currentVersionId: null,
      });
    }
  }

  const rows = base.map((b): Row => {
    const facts = usage.get(b.assetId) ?? NEVER;
    const changedAt = Math.max(b.versionCreated ?? b.assetCreated, facts.firstUsed ?? 0);
    const waits = waiting.get(b.assetId);
    const judged =
      b.status === "approved" ||
      b.status === "rejected" ||
      threaded.has(b.assetId) ||
      pickedUnbuilt.has(b.assetId);
    const seen = seenOf(b.projectId);
    // Without a version there is nothing to judge: never `new` (ADR 0025, addendum).
    const state: CastState = waits
      ? "waiting"
      : b.currentVersionId !== null && !judged && (seen === null || changedAt > seen)
        ? "new"
        : facts.state !== "in_game" && b.neededFor !== null
          ? "needed"
          : facts.state;
    return {
      assetId: b.assetId,
      projectId: b.projectId,
      kind: "asset",
      state,
      reasons: waits?.reasons ?? new Set(),
      waitingSource: waits?.source ?? null,
      changedAt,
      usage: facts,
      currentVersionId: b.currentVersionId,
    };
  });
  return [...rows, ...setRows];
}

// ---------------------------------------------------------------- Sorting and cursor

/** Sort key: rank of the state, in `new` in-game first (0), latest change, larger ID first. */
type Key = { rank: number; group: number; changedAt: number; assetId: string };

const keyOf = (row: Row): Key => ({
  rank: CAST_STATES.indexOf(row.state),
  group: row.state === "new" && row.usage?.state === "in_game" ? 0 : 1,
  changedAt: row.changedAt,
  assetId: row.assetId,
});

const compareKeys = (a: Key, b: Key) =>
  a.rank - b.rank ||
  a.group - b.group ||
  b.changedAt - a.changedAt ||
  (a.assetId < b.assetId ? 1 : a.assetId > b.assetId ? -1 : 0);

const encodeCursor = (k: Key) =>
  Buffer.from(JSON.stringify([k.rank, k.group, k.changedAt, k.assetId])).toString("base64url");

function decodeCursor(cursor: string): Key {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (Array.isArray(value) && value.length === 4) {
      const [rank, group, changedAt, assetId] = value;
      if (
        Number.isSafeInteger(rank) &&
        Number.isSafeInteger(group) &&
        Number.isSafeInteger(changedAt) &&
        typeof assetId === "string"
      ) {
        return { rank, group, changedAt, assetId };
      }
    }
  } catch {
    // below: invalid
  }
  throw new DomainError("invalid", "Invalid cursor");
}

// ---------------------------------------------------------------- Content of a page

const pickCandidate = alias(candidates, "pick_candidate");

/** Runs per asset of the page: their number and the run of the current version; one query each for all. */
function runsOf(
  db: Conn,
  page: { assetId: string; projectId: string; currentVersionId: string | null }[],
): Map<string, { runs: number; current: CastRun | null }> {
  const result = new Map<string, { runs: number; current: CastRun | null }>();
  if (page.length === 0) return result;
  const targets = new Map(page.map((p) => [p.assetId, p]));
  const rows = db
    .select({
      id: assets.id,
      targetId: assets.setTargetId,
      projectId: assets.projectId,
      projectSlug: projects.slug,
      slug: assets.slug,
      name: assets.name,
      description: assets.description,
      decision: assets.setOutcome,
      raw: assets.setRaw,
      pickTargetVersionId: pickCandidate.targetVersionId,
    })
    .from(assets)
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .leftJoin(pickCandidate, eq(pickCandidate.versionId, assets.setPickId))
    .where(
      and(
        inArray(assets.setTargetId, [...targets.keys()]),
        eq(assets.kind, "candidate_set"),
        isNull(assets.archivedAt),
      ),
    )
    .all()
    .filter((r) => r.targetId !== null && targets.get(r.targetId)?.projectId === r.projectId);
  const ids = rows.map((r) => r.id);
  const counts = candidateCountsOf(db, ids);
  const choices = setChoicesOf(db, ids);
  for (const r of rows) {
    const total = counts.get(r.id)?.total ?? 0;
    if (total === 0 || r.targetId === null) continue;
    const entry = result.get(r.targetId) ?? { runs: 0, current: null };
    entry.runs++;
    const current = targets.get(r.targetId)?.currentVersionId ?? null;
    if (r.pickTargetVersionId !== null && r.pickTargetVersionId === current) {
      const choice = choices.get(r.id);
      entry.current = {
        id: r.id,
        ref: `${r.projectSlug}/${r.slug}`,
        name: r.name,
        candidates: total,
        favorite: choice?.favorite ?? null,
        pick: choice?.pick ?? null,
        decision: r.decision,
        raw: r.raw,
        note: r.description,
      };
    }
    result.set(r.targetId, entry);
  }
  return result;
}

/** The highest existing version number below the current one, per asset; one query. */
function previousVersions(db: Conn, assetIds: string[]): Map<string, number> {
  if (assetIds.length === 0) return new Map();
  const rows = db.all<{ assetId: string; number: number }>(sql`
    SELECT v.asset_id AS assetId, max(v.number) AS number
    FROM assets a
    JOIN versions c ON c.id = a.current_version_id
    JOIN versions v ON v.asset_id = a.id AND v.number < c.number
    WHERE a.id IN (${sql.join(
      assetIds.map((id) => sql`${id}`),
      sql`, `,
    )})
    GROUP BY v.asset_id`);
  return new Map(rows.map((r) => [r.assetId, r.number]));
}

const toUsage = (facts: UsageFacts | null): CastUsage => {
  const shown = facts?.shown;
  return {
    state: facts?.state ?? "never",
    version: shown?.number ?? null,
    path: shown?.path ?? null,
    morePaths: Math.max((facts?.open.length ?? 0) - 1, 0),
    until: facts?.until === null || facts?.until === undefined ? null : new Date(facts.until),
    consumer: shown?.consumer ?? null,
    consumers: new Set(facts?.open.map((r) => r.consumer)).size,
  };
};

/** Assets, previews, users, runs and "Previously" of a page: one query each. */
function withContent(db: Conn, page: Row[]): CastEntry[] {
  if (page.length === 0) return [];
  const info = new Map(
    db
      .select({
        id: assets.id,
        kind: assets.kind,
        projectSlug: projects.slug,
        slug: assets.slug,
        name: assets.name,
        type: assets.type,
        description: assets.description,
        deletionSuggestedAt: assets.deletionSuggestedAt,
        neededFor: assets.neededFor,
        currentVersion: versions.number,
        status: versions.status,
        createdBy: versions.createdBy,
        note: versions.note,
      })
      .from(assets)
      .innerJoin(projects, eq(projects.id, assets.projectId))
      .leftJoin(versions, eq(versions.id, assets.currentVersionId))
      .where(
        inArray(
          assets.id,
          page.map((r) => r.assetId),
        ),
      )
      .all()
      .map((a) => [a.id, a]),
  );
  // The inbox entries that cause a wait are often sets outside the page.
  const sourceIds = [
    ...new Set(page.map((r) => r.waitingSource).filter((id): id is string => id !== null)),
  ];
  const sourceRefs = new Map(
    (sourceIds.length === 0
      ? []
      : db
          .select({ id: assets.id, projectSlug: projects.slug, slug: assets.slug })
          .from(assets)
          .innerJoin(projects, eq(projects.id, assets.projectId))
          .where(inArray(assets.id, sourceIds))
          .all()
    ).map((a) => [a.id, `${a.projectSlug}/${a.slug}`]),
  );
  const assetRows = page.filter((r) => r.kind === "asset");
  const setIds = page.filter((r) => r.kind === "candidate_set").map((r) => r.assetId);
  const thumbnails = new Map([
    ...thumbnailsOf(
      db,
      assetRows.map((r) => r.assetId),
    ),
    ...firstCandidateThumbnails(db, setIds),
  ]);
  const setCreators = setCreatorsOf(db, setIds);
  const userOf = userRefLookup(
    db,
    [...info.values()].map((a) => a.createdBy),
  );
  const runs = runsOf(db, assetRows);
  const previous = previousVersions(
    db,
    assetRows.filter((r) => r.usage?.compare == null).map((r) => r.assetId),
  );

  return page.map((row): CastEntry => {
    const asset = info.get(row.assetId);
    if (!asset) throw new Error(`Asset ${row.assetId} disappeared during the query`);
    const isSet = row.kind === "candidate_set";
    const run = runs.get(row.assetId);
    return {
      kind: row.kind,
      assetId: row.assetId,
      ref: `${asset.projectSlug}/${asset.slug}`,
      slug: asset.slug,
      name: asset.name,
      type: asset.type,
      currentVersion: isSet ? null : asset.currentVersion,
      status: isSet ? null : asset.status,
      thumbnailSha256: thumbnails.get(row.assetId) ?? null,
      creator: isSet ? (setCreators.get(row.assetId) ?? null) : userOf(asset.createdBy),
      state: row.state,
      reasons: row.state === "waiting" ? INBOX_REASONS.filter((r) => row.reasons.has(r)) : [],
      waitingRef:
        row.state === "waiting" && row.waitingSource !== null
          ? (sourceRefs.get(row.waitingSource) ?? null)
          : null,
      changedAt: new Date(row.changedAt),
      usage: toUsage(row.usage),
      compareVersion: isSet ? null : (row.usage?.compare ?? previous.get(row.assetId) ?? null),
      runs: run?.runs ?? 0,
      currentRun: run?.current ?? null,
      // An empty run description does not hide the version's note.
      note: isSet ? asset.description : run?.current?.note || asset.note || "",
      deletionSuggested: asset.deletionSuggestedAt !== null,
      neededFor: asset.neededFor,
    };
  });
}

// ---------------------------------------------------------------- Public

/** Last pass of `userId` per project, in milliseconds. */
function seenMap(db: Conn, userId: string): Map<string, number> {
  return new Map(
    db
      .select({ projectId: projectSeen.projectId, seenAt: projectSeen.seenAt })
      .from(projectSeen)
      .where(eq(projectSeen.userId, userId))
      .all()
      .map((r) => [r.projectId, r.seenAt.getTime()]),
  );
}

const emptyCounts = (): Record<CastState, number> =>
  Object.fromEntries(CAST_STATES.map((s) => [s, 0])) as Record<CastState, number>;

/**
 * The cast of project `filter.project` for `filter.userId` (ADR 0025): without `state` by the rank of the state, within
 * a state latest change first (in `new` assets in game before the others; at the same time the larger ID), paged by
 * entries. Archived assets, assets in the trash and assets of archived projects are missing.
 */
export function cast(db: Conn, filter: CastFilter): Cast {
  // 1 ms before the query: seen is what changed up to `asOf` (`changedAt > seen` is new); a version from the same
  // millisecond that was created after the query thus stays new.
  const asOf = new Date(Date.now() - 1);
  const limit = Math.min(Math.max(filter.limit ?? CAST_PAGE_SIZE, 1), CAST_MAX_PAGE_SIZE);
  const cursor = filter.cursor === undefined ? undefined : decodeCursor(filter.cursor);
  const project = getProject(db, filter.project, filter.projectIds);
  const seenAt =
    db
      .select({ seenAt: projectSeen.seenAt })
      .from(projectSeen)
      .where(and(eq(projectSeen.userId, filter.userId), eq(projectSeen.projectId, project.id)))
      .get()?.seenAt ?? null;

  const rows = castRows(
    db,
    filter.userId,
    [project.id],
    filter.actionableProjectIds,
    () => seenAt?.getTime() ?? null,
    filter.type,
  );
  const counts = emptyCounts();
  for (const row of rows) counts[row.state]++;

  const sorted = rows
    .filter((r) => filter.state === undefined || r.state === filter.state)
    .map((row) => ({ row, key: keyOf(row) }))
    .filter(({ key }) => !cursor || compareKeys(key, cursor) > 0)
    .sort((a, b) => compareKeys(a.key, b.key));
  const page = sorted.slice(0, limit);
  const last = page.at(-1);
  return {
    items: withContent(
      db,
      page.map((p) => p.row),
    ),
    nextCursor: sorted.length > limit && last ? encodeCursor(last.key) : null,
    counts,
    asOf,
    seenAt,
    syncedAt: project.usageSyncedAt,
  };
}

/** States that can be cleaned up at once on the project page (ADR 0027). */
export const CAST_TRASH_STATES = ["left_game", "never"] as const;

/**
 * Moves everything the cast of `userId` currently shows in state `state` (and type `type`) to the trash, in one
 * transaction, with the runs of each asset (`trashAsset`, ADR 0027). Without a sync everything is "Inventory": `not_synced`.
 */
export function trashCast(
  db: Conn,
  filter: Omit<CastFilter, "state" | "cursor" | "limit"> & {
    state: (typeof CAST_TRASH_STATES)[number];
    by: string;
    audit?: AuditContext;
  },
): { trashed: number } {
  return db.transaction((tx) => {
    const project = getProject(tx, filter.project, filter.projectIds);
    if (!project.usageSyncedAt) {
      throw new DomainError(
        "conflict",
        'The project has never synced with the game (`kiste sync`); without a sync nothing is "never in the game"',
        "not_synced",
      );
    }
    // `waiting` and `new` depend on the viewer; the states here do not, but an asset gets only one.
    const seenAt =
      tx
        .select({ seenAt: projectSeen.seenAt })
        .from(projectSeen)
        .where(and(eq(projectSeen.userId, filter.userId), eq(projectSeen.projectId, project.id)))
        .get()?.seenAt ?? null;
    const ids = castRows(
      tx,
      filter.userId,
      [project.id],
      filter.actionableProjectIds,
      () => seenAt?.getTime() ?? null,
      filter.type,
    )
      .filter((r) => r.state === filter.state && r.kind === "asset")
      .map((r) => r.assetId);
    for (const id of ids) trashAsset(tx, id, filter.by, filter.audit);
    return { trashed: ids.length };
  });
}

/**
 * The number of assets per cast state for `userId` in every visible active project (`counts`: the same computation as
 * `cast(…).counts` without `type`) and the last sync with the game (`syncedAt`), by project name. All projects in one
 * computation (`castRows` with all project IDs), not one per project: the start page asks for all at once.
 * `projectIds` is the reach (undefined: all), `actionableProjectIds` as with `cast`.
 */
export function castCounts(
  db: Conn,
  filter: Pick<CastFilter, "userId" | "projectIds" | "actionableProjectIds">,
): CastCount[] {
  const visible = listProjects(db, { ids: filter.projectIds });
  if (visible.length === 0) return [];
  const seen = seenMap(db, filter.userId);
  const rows = castRows(
    db,
    filter.userId,
    visible.map((p) => p.id),
    filter.actionableProjectIds,
    (projectId) => seen.get(projectId) ?? null,
    undefined,
  );
  const result = visible.map(
    (p): CastCount => ({
      projectId: p.id,
      projectSlug: p.slug,
      counts: emptyCounts(),
      syncedAt: p.usageSyncedAt,
    }),
  );
  const byProject = new Map(result.map((entry) => [entry.projectId, entry]));
  for (const row of rows) {
    const entry = byProject.get(row.projectId);
    if (entry) entry.counts[row.state]++;
  }
  return result;
}

/**
 * Sets the last pass of `userId` in project `project` (ID or slug) to `max(previous, min(until, now))`: never backwards,
 * never into the future. Returns the stored value. The route checks rights (ADR 0025: session only, role viewer and
 * up).
 */
export function setProjectSeen(db: Conn, userId: string, project: string, until: Date): Date {
  return db.transaction((tx) => {
    const { id: projectId } = getProject(tx, project);
    const value = new Date(Math.min(until.getTime(), Date.now()));
    tx.insert(projectSeen)
      .values({ userId, projectId, seenAt: value })
      .onConflictDoUpdate({
        target: [projectSeen.userId, projectSeen.projectId],
        set: { seenAt: sql`max(${projectSeen.seenAt}, excluded.seen_at)` },
      })
      .run();
    const stored = tx
      .select({ seenAt: projectSeen.seenAt })
      .from(projectSeen)
      .where(and(eq(projectSeen.userId, userId), eq(projectSeen.projectId, projectId)))
      .get();
    if (!stored) throw new Error("project_seen disappeared while writing");
    return stored.seenAt;
  });
}
