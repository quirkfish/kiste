// Candidate sets (F-20–F-22, ADR 0006): a set is an asset of kind `candidate_set`, each candidate a version of it.
// Metadata, thumbnails, renditions, comments and full text therefore work as for any version.
import { and, asc, count, desc, eq, gt, inArray, isNull, like, max, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import {
  type AuditContext,
  CANDIDATES_PER_REQUEST,
  DERIVED_FROM_MAX,
  DomainError,
  LIST_THUMBNAIL_KIND,
  OUTCOME_NOTE_MAX_LENGTH,
  OUTCOME_REASONS,
  type OutcomeReason,
  SET_DECISIONS,
  SET_PREVIEW_SIZE,
  type SetDecisionKind,
  suggestName,
} from "../index.ts";
import { assetTarget, recordAudit } from "./audit.ts";
import {
  type ArchiveFilter,
  type Asset,
  type AssetInput,
  assetsByIds,
  checkFreeJsonSize,
  checkJsonDepth,
  createAsset,
  getAsset,
  getProject,
  insertVersion,
  listAssets,
  listVersionColumns,
  makeVersionCurrent,
  missingBlobs,
  touchAsset,
  type Version,
  type VersionInput,
  withVersionDetails,
} from "./catalog.ts";
import { createComment, resolveComment } from "./comments.ts";
import type { Conn } from "./index.ts";
import { JOB_TYPES } from "./jobs.ts";
import {
  assets,
  candidates,
  comments,
  jobs,
  projects,
  renditions,
  users,
  versions,
} from "./schema.ts";
import { indexAsset, setPromptsChanged } from "./search.ts";
import { setVersionStatus } from "./status.ts";
import { type UserRef, userRefLookup } from "./users.ts";

/**
 * Who keeps, sets a favorite or decides: a user or the admin token (`userId: null`). `audit`: context for the audit log
 * (ADR 0018).
 */
export type CandidateActor = { userId: string | null; audit?: AuditContext };

/** Number of a set's candidates, in total and kept as their own asset (ADR 0020). */
export type CandidateCounts = { total: number; kept: number };

/**
 * One step of the provenance chain (ADR 0014): candidate `number` of set `assetId` that a set came from. Ref, slugs and
 * name are today's; a renamed or moved set stays in the chain.
 */
export type DerivedFrom = {
  assetId: string;
  /** `project/set`. */
  ref: string;
  projectSlug: string;
  slug: string;
  name: string;
  number: number;
};

/**
 * The target of a set (ADR 0020): the normal asset in which the pick lies as a version, with today's ref, slugs and name.
 * `version` is the number of the pick's version there, `null` without a pick; `currentVersion` the target's current
 * version, `null` without a version (ADR 0021: if it differs from `version`, something has displaced the pick, and "Take"
 * brings it back). A target in a project other than the set's (it was moved) stays hidden, like a predecessor in
 * `derivedFrom`: the project is the boundary of rights.
 */
export type SetTarget = {
  assetId: string;
  projectId: string;
  projectSlug: string;
  slug: string;
  /** `project/asset`. */
  ref: string;
  name: string;
  version: number | null;
  currentVersion: number | null;
};

/**
 * The pick in a decision (ADR 0020, ADR 0021): `number` is always set. Ref and slugs name the target; `null` means no
 * target yet. `version` is the pick's version there (for `none` the rejected one); `null` means not built yet (in a raw
 * set).
 */
export type SetDecisionPick = {
  number: number;
  ref: string | null;
  projectSlug: string | null;
  slug: string | null;
  version: number | null;
};

/**
 * A human's decision on a set (ADR 0020): `picked` or `none`. `pick` is the stored pick (`SetDecisionPick`), `null`
 * without a pick or with a hidden target (see `SetTarget`); `favorite` the number of the agent's favorite. `by` is `null`
 * for the admin token.
 */
export type SetDecision = {
  kind: SetDecisionKind;
  pick: SetDecisionPick | null;
  favorite: number | null;
  reasons: OutcomeReason[];
  note: string;
  by: UserRef | null;
  at: Date;
};

/**
 * A set is an asset; `sharedProvenance` is its shared provenance.
 *
 * - `creator`: a set has no creator of its own (only candidates have `createdBy`); it is that of the first candidate,
 *   `null` without candidates or without a user (admin token).
 * - `previewSha256s`: the thumbnails (`LIST_THUMBNAIL_KIND`) of the first candidates that have one, at most
 *   `SET_PREVIEW_SIZE`, by number; so the card in the list needs no request per set.
 * - `previewPending`: the preview may still change because a thumbnail job of a candidate that belongs in it is waiting
 *   or running (before the last preview image or, while it is not full, any). Candidates without a thumbnail job (3D
 *   models, audio) do not keep it open.
 * - `derivedFrom`: the candidates this set came from (`provenance.derivedFrom`), empty without predecessors.
 * - `favorite`, `pick`: numbers of the agent's favorite and of the pick (ADR 0020), `null` without.
 * - `target`: the target, `null` without (or hidden, see `SetTarget`).
 * - `decision`: a human's decision, `null` without.
 * - `raw`: a raw set (ADR 0021, `assets.set_raw`); Kiste never copies a candidate into the target there.
 */
export type CandidateSet = Asset & {
  counts: CandidateCounts;
  creator: UserRef | null;
  previewSha256s: string[];
  previewPending: boolean;
  derivedFrom: DerivedFrom[];
  favorite: number | null;
  pick: number | null;
  target: SetTarget | null;
  decision: SetDecision | null;
  raw: boolean;
};

/** A candidate is a version; its `metadata` has no `auto.raw` (see `listVersionColumns`). */
export type Candidate = Version & {
  /**
   * The version that was created as an asset of its own when keeping (ADR 0020); `ref` is `project/asset`. `projectId`
   * is the target's current project (it may have moved since): whoever may not see it gets `null` in the response (see
   * `toCandidateDto`).
   */
  promoted: {
    versionId: string;
    assetId: string;
    projectId: string;
    ref: string;
    version: number;
    /** Who kept it; `null` for the admin token and for older promotions without an author. */
    by: UserRef | null;
    at: Date;
  } | null;
  /**
   * The candidate's version in its set's target (ADR 0020), since it was favorite or pick; in a raw set (ADR 0021) only
   * since the agent reported it with `setBuilt`, and such a report for another candidate of the same set takes it away
   * again (an unbuilt pick has none). `ref` is `project/asset`, `projectId` the target's current project (whoever may not
   * see it gets `null` in the response).
   */
  targetVersion: {
    versionId: string;
    assetId: string;
    projectId: string;
    ref: string;
    version: number;
  } | null;
  /** SHA-256 of the list thumbnail (`LIST_THUMBNAIL_KIND`); `null` while there is none. */
  thumbnailSha256: string | null;
};

const notFound = () => new DomainError("not_found", "Candidate set not found");

/** The set; a normal asset with this ID counts as not found. */
function setOf(db: Conn, id: string): Asset {
  const asset = assetsByIds(db, [id]).get(id);
  if (asset?.kind !== "candidate_set") throw notFound();
  return asset;
}

const noCandidates = (): CandidateCounts => ({ total: 0, kept: 0 });

/** Counters for a whole page of sets, one query. */
export function candidateCountsOf(db: Conn, setIds: string[]): Map<string, CandidateCounts> {
  const result = new Map(setIds.map((id) => [id, noCandidates()]));
  if (setIds.length === 0) return result;
  const rows = db
    .select({
      setId: versions.assetId,
      total: count(),
      kept: count(candidates.promotedVersionId),
    })
    .from(candidates)
    .innerJoin(versions, eq(versions.id, candidates.versionId))
    .where(inArray(versions.assetId, setIds))
    .groupBy(versions.assetId)
    .all();
  for (const { setId, total, kept } of rows) result.set(setId, { total, kept });
  return result;
}

/** Creator of the first candidate per set, one query for all sets. */
export function setCreatorsOf(db: Conn, setIds: string[]): Map<string, UserRef | null> {
  if (setIds.length === 0) return new Map();
  const rows = db
    .select({ setId: versions.assetId, createdBy: versions.createdBy })
    .from(versions)
    .where(and(inArray(versions.assetId, setIds), eq(versions.number, 1)))
    .all();
  const userOf = userRefLookup(
    db,
    rows.map((r) => r.createdBy),
  );
  return new Map(rows.map((r) => [r.setId, userOf(r.createdBy)]));
}

/**
 * The first `SET_PREVIEW_SIZE` thumbnails per set (by candidate number) and whether another one may still come: two
 * queries for all sets.
 */
function previewsOf(
  db: Conn,
  setIds: string[],
): Map<string, { sha256s: string[]; pending: boolean }> {
  const ranked = db
    .select({
      setId: versions.assetId,
      number: versions.number,
      sha256: renditions.blobSha256,
      rank: sql<number>`row_number() over (partition by ${versions.assetId} order by ${versions.number})`.as(
        "rank",
      ),
    })
    .from(renditions)
    .innerJoin(versions, eq(versions.id, renditions.versionId))
    .where(and(inArray(versions.assetId, setIds), eq(renditions.kind, LIST_THUMBNAIL_KIND)))
    .as("ranked");
  const rows = db
    .select({ setId: ranked.setId, number: ranked.number, sha256: ranked.sha256 })
    .from(ranked)
    .where(sql`${ranked.rank} <= ${SET_PREVIEW_SIZE}`)
    .orderBy(ranked.setId, sql`${ranked.rank}`)
    .all();
  const previews = new Map<string, { number: number; sha256: string }[]>();
  for (const r of rows) previews.set(r.setId, [...(previews.get(r.setId) ?? []), r]);
  // Waiting or running thumbnail jobs; a failed one delivers none anymore (then the cell stays empty).
  const waiting = db
    .select({ setId: versions.assetId, number: versions.number })
    .from(jobs)
    .innerJoin(versions, eq(versions.id, jobs.ref))
    .where(
      and(
        inArray(versions.assetId, setIds),
        eq(jobs.type, JOB_TYPES.thumbnail),
        inArray(jobs.status, ["pending", "running"]),
      ),
    )
    .all();
  const firstWaiting = new Map<string, number>();
  for (const w of waiting) {
    firstWaiting.set(w.setId, Math.min(w.number, firstWaiting.get(w.setId) ?? w.number));
  }
  const result = new Map<string, { sha256s: string[]; pending: boolean }>();
  for (const id of setIds) {
    const shown = previews.get(id) ?? [];
    const next = firstWaiting.get(id);
    // Once the preview is full, only a candidate before its last image changes it.
    const last = shown.length >= SET_PREVIEW_SIZE ? shown.at(-1)?.number : undefined;
    result.set(id, {
      sha256s: shown.map((p) => p.sha256),
      pending: next !== undefined && (last === undefined || next < last),
    });
  }
  return result;
}

/** The columns of an asset the decision is built from. */
type DecisionColumns = Pick<
  Asset,
  | "setOutcome"
  | "setOutcomeReasons"
  | "setOutcomeNote"
  | "setOutcomeBy"
  | "setOutcomeAt"
  | "setTargetId"
>;

/** Favorite, pick and target of a set (ADR 0020), as `setChoicesOf` reads them. */
export type SetChoices = { favorite: number | null; pick: number | null; target: SetTarget | null };

const NO_CHOICES: SetChoices = { favorite: null, pick: null, target: null };

const favoriteVersion = alias(versions, "favorite_version");
const pickVersion = alias(versions, "pick_version");
const pickCandidate = alias(candidates, "pick_candidate");
const pickTargetVersion = alias(versions, "pick_target_version");
const setTarget = alias(assets, "set_target");
const setTargetProject = alias(projects, "set_target_project");
const setTargetCurrent = alias(versions, "set_target_current");

/**
 * Favorite, pick and target per set, one query for all sets. A target in a project other than the set's stays hidden
 * (`target: null`, see `SetTarget`); `target.version` names the pick's version only if it lies in the target,
 * `target.currentVersion` the target's current one.
 */
export function setChoicesOf(db: Conn, setIds: string[]): Map<string, SetChoices> {
  if (setIds.length === 0) return new Map();
  const rows = db
    .select({
      setId: assets.id,
      projectId: assets.projectId,
      favorite: favoriteVersion.number,
      pick: pickVersion.number,
      targetId: setTarget.id,
      targetProjectId: setTarget.projectId,
      targetSlug: setTarget.slug,
      targetName: setTarget.name,
      targetProjectSlug: setTargetProject.slug,
      targetCurrent: setTargetCurrent.number,
      pickAssetId: pickTargetVersion.assetId,
      pickNumber: pickTargetVersion.number,
    })
    .from(assets)
    .leftJoin(favoriteVersion, eq(favoriteVersion.id, assets.setFavoriteId))
    .leftJoin(pickVersion, eq(pickVersion.id, assets.setPickId))
    .leftJoin(pickCandidate, eq(pickCandidate.versionId, assets.setPickId))
    .leftJoin(pickTargetVersion, eq(pickTargetVersion.id, pickCandidate.targetVersionId))
    .leftJoin(setTarget, eq(setTarget.id, assets.setTargetId))
    .leftJoin(setTargetProject, eq(setTargetProject.id, setTarget.projectId))
    .leftJoin(setTargetCurrent, eq(setTargetCurrent.id, setTarget.currentVersionId))
    .where(inArray(assets.id, setIds))
    .all();
  return new Map(
    rows.map((r) => {
      const visible =
        r.targetId !== null &&
        r.targetProjectId === r.projectId &&
        r.targetSlug !== null &&
        r.targetName !== null &&
        r.targetProjectSlug !== null;
      const target: SetTarget | null = visible
        ? {
            assetId: r.targetId as string,
            projectId: r.projectId,
            projectSlug: r.targetProjectSlug as string,
            slug: r.targetSlug as string,
            ref: `${r.targetProjectSlug}/${r.targetSlug}`,
            name: r.targetName as string,
            version: r.pickAssetId === r.targetId ? r.pickNumber : null,
            currentVersion: r.targetCurrent,
          }
        : null;
      return [r.setId, { favorite: r.favorite, pick: r.pick, target }];
    }),
  );
}

/**
 * The decision from a set's columns and its `choices`; `null` without. `userOf` comes from `userRefLookup` via
 * `setOutcomeBy`. The pick is in it as soon as the set has one (ADR 0021), even without a version or target; only a
 * target in another project hides it, like the target itself.
 */
export function toSetDecision(
  row: DecisionColumns,
  choices: SetChoices,
  userOf: (id: string | null) => UserRef | null,
): SetDecision | null {
  if (row.setOutcome === null || row.setOutcomeAt === null) return null;
  const { target } = choices;
  const hidden = row.setTargetId !== null && target === null;
  return {
    kind: row.setOutcome,
    pick:
      choices.pick === null || hidden
        ? null
        : {
            number: choices.pick,
            ref: target?.ref ?? null,
            projectSlug: target?.projectSlug ?? null,
            slug: target?.slug ?? null,
            version: target?.version ?? null,
          },
    favorite: choices.favorite,
    reasons: row.setOutcomeReasons ?? [],
    note: row.setOutcomeNote ?? "",
    by: userOf(row.setOutcomeBy),
    at: row.setOutcomeAt,
  };
}

/**
 * Counters, creator, preview, chain, pick and decision for whole pages of sets: one query each, independent of the
 * number of sets.
 */
const withSetDetails = (db: Conn, sets: Asset[]): CandidateSet[] => {
  if (sets.length === 0) return [];
  const ids = sets.map((s) => s.id);
  const counts = candidateCountsOf(db, ids);
  const creators = setCreatorsOf(db, ids);
  const previews = previewsOf(db, ids);
  const decidedBy = userRefLookup(
    db,
    sets.map((s) => s.setOutcomeBy),
  );
  const chain = derivedFromOf(db, sets);
  const choicesOf = setChoicesOf(db, ids);
  return sets.map((s) => {
    const choices = choicesOf.get(s.id) ?? NO_CHOICES;
    return {
      ...s,
      counts: counts.get(s.id) ?? noCandidates(),
      creator: creators.get(s.id) ?? null,
      previewSha256s: previews.get(s.id)?.sha256s ?? [],
      previewPending: previews.get(s.id)?.pending ?? false,
      derivedFrom: chain.get(s.id) ?? [],
      ...choices,
      decision: toSetDecision(s, choices, decidedBy),
      raw: s.setRaw,
    };
  });
};

export function getCandidateSet(db: Conn, id: string): CandidateSet {
  return withSetDetails(db, [setOf(db, id)])[0] as CandidateSet;
}

/**
 * The asset for `value`, an ID or `project/asset`, without checking rights; `undefined` if there is none. For a set's
 * target: the route uses it to check whether the actor may see the project before `createCandidateSet` checks it.
 */
export function findAsset(db: Conn, value: string) {
  const columns = {
    id: assets.id,
    projectId: assets.projectId,
    kind: assets.kind,
    archivedAt: assets.archivedAt,
  };
  const [projectSlug, slug, ...rest] = value.split("/");
  if (rest.length > 0) return undefined;
  if (slug === undefined) {
    return db.select(columns).from(assets).where(eq(assets.id, value)).get();
  }
  return db
    .select(columns)
    .from(assets)
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .where(and(eq(projects.slug, projectSlug ?? ""), eq(assets.slug, slug)))
    .get();
}

/**
 * Checks the target `value` (ID or `project/asset`) of a new set in project `projectId`: an asset of kind `asset` in the
 * same project, not archived; otherwise `invalid`. `label` starts the message (inherited or given target).
 */
function checkTarget(db: Conn, projectId: string, value: string, label: string): string {
  const asset = findAsset(db, value);
  if (!asset) throw new DomainError("invalid", `${label}: target asset not found`);
  if (asset.kind !== "asset") {
    throw new DomainError("invalid", `${label}: the target must be an asset, not a candidate set`);
  }
  if (asset.projectId !== projectId) {
    throw new DomainError("invalid", `${label}: the target asset must be in the set's project`);
  }
  if (asset.archivedAt) {
    throw new DomainError("invalid", `${label}: the target asset is archived`);
  }
  return asset.id;
}

/**
 * The target a set in project `projectId` inherits from its predecessors (ADR 0020): the one target they have;
 * `undefined` if none of them has one. If they name different ones, the result is `invalid`: then the caller gives
 * `target`. A target that now lies in another project does not count, just as the predecessor itself hides it
 * (`setChoicesOf`); so the message names no asset the caller may not be allowed to see.
 */
function inheritedTarget(
  db: Conn,
  projectId: string,
  chain: StoredDerivedFrom[],
): string | undefined {
  const setIds = [...new Set(chain.map((e) => e.set))];
  if (setIds.length === 0) return undefined;
  const distinct = [
    ...new Set(
      db
        .select({ targetId: setTarget.id })
        .from(assets)
        .innerJoin(setTarget, eq(setTarget.id, assets.setTargetId))
        .where(and(inArray(assets.id, setIds), eq(setTarget.projectId, projectId)))
        .all()
        .map((r) => r.targetId),
    ),
  ];
  if (distinct.length > 1) {
    const refs = db
      .select({ ref: sql<string>`${projects.slug} || '/' || ${assets.slug}` })
      .from(assets)
      .innerJoin(projects, eq(projects.id, assets.projectId))
      .where(inArray(assets.id, distinct))
      .all()
      .map((r) => r.ref)
      .sort();
    throw new DomainError(
      "invalid",
      `The predecessors in provenance.derivedFrom have different targets (${refs.join(", ")}); target names this set's target`,
    );
  }
  return distinct[0];
}

/**
 * Whether a set without a `raw` value is raw material (ADR 0021): it inherits the flag of its predecessors if they agree,
 * like the target (`inheritedTarget`); without predecessors it is `false`. If some are raw sets and some are not, the
 * result is `invalid` with `details: { field: "raw" }`: then the caller gives `raw`. The value distinguishes this error
 * from the other `invalid` errors on creation, whose messages quote refs (the CLI gives the hint about
 * `--raw`/`--no-raw` only here).
 */
function inheritedRaw(db: Conn, chain: StoredDerivedFrom[]): boolean {
  const setIds = [...new Set(chain.map((e) => e.set))];
  if (setIds.length === 0) return false;
  const values = new Set(
    db
      .select({ raw: assets.setRaw })
      .from(assets)
      .where(inArray(assets.id, setIds))
      .all()
      .map((r) => r.raw),
  );
  if (values.size > 1) {
    throw new DomainError(
      "invalid",
      "The predecessors in provenance.derivedFrom are partly raw sets, partly not; raw says whether this set is one",
      undefined,
      { field: "raw" },
    );
  }
  return values.has(true);
}

/**
 * New, empty set in a project. `provenance` is the shared provenance (e.g. tool, workflow); it goes into every candidate
 * added later. `provenance.derivedFrom` (`[{ ref: "project/set", number: 17 }]`) names the candidates this set comes
 * from (ADR 0014): the call checks them (`resolveDerivedFrom`) and fails with `invalid` without creating anything.
 * `target` (ID or `project/asset`) is the set's target (ADR 0020): an asset of kind `asset` in the same project, not
 * archived (otherwise `invalid`); without `target` a set with `derivedFrom` inherits the one target of its predecessors
 * in this project (different ones: `invalid`, the message names them). The target never changes afterwards. `raw` makes
 * the set a raw set (ADR 0021); if omitted it inherits its predecessors' flag (`inheritedRaw`, different ones:
 * `invalid`), otherwise `false`, and it never changes afterwards. `tags` are created with the set as in `createAsset`;
 * an invalid tag makes creation fail. `audit`: exactly one `candidate_set.created` row (`createAsset` runs without
 * context).
 */
export function createCandidateSet(
  db: Conn,
  input: Omit<AssetInput, "type"> & {
    provenance?: Record<string, unknown>;
    target?: string;
    raw?: boolean;
  },
  audit?: AuditContext,
): CandidateSet {
  const { provenance, target, raw: rawInput, ...asset } = input;
  checkJsonDepth(provenance, "provenance");
  checkFreeJsonSize("provenance", provenance);
  return db.transaction((tx) => {
    const project = getProject(tx, asset.project);
    const shared =
      provenance && "derivedFrom" in provenance
        ? { ...provenance, derivedFrom: resolveDerivedFrom(tx, project, provenance.derivedFrom) }
        : (provenance ?? {});
    const chain = storedDerivedFrom(shared);
    let targetId: string | undefined;
    if (target !== undefined) {
      targetId = checkTarget(tx, project.id, target, "target");
    } else {
      const inherited = inheritedTarget(tx, project.id, chain);
      if (inherited)
        targetId = checkTarget(tx, project.id, inherited, "Target of the predecessors");
    }
    const raw = rawInput ?? inheritedRaw(tx, chain);
    const created = createAsset(tx, {
      ...asset,
      project: project.id,
      kind: "candidate_set",
      sharedProvenance: shared,
    });
    if (targetId || raw) {
      tx.update(assets)
        .set({ setTargetId: targetId ?? null, setRaw: raw })
        .where(eq(assets.id, created.id))
        .run();
    }
    recordAudit(tx, audit, () => {
      const derivedFrom = chain.length;
      return {
        action: "candidate_set.created",
        ...assetTarget(tx, created.id),
        details: {
          name: created.name,
          ...(derivedFrom > 0 ? { derivedFrom } : {}),
          ...(targetId
            ? { target: { assetId: targetId, ref: assetTarget(tx, targetId).target.ref } }
            : {}),
        },
      };
    });
    return getCandidateSet(tx, created.id);
  });
}

/** Sets of a project, newest first, with counters; pages like `listAssets`. */
export function listCandidateSets(
  db: Conn,
  filter: { project: string; archive?: ArchiveFilter; cursor?: string; limit?: number },
) {
  const page = listAssets(db, { ...filter, kind: "candidate_set" });
  return { items: withSetDetails(db, page.items), nextCursor: page.nextCursor };
}

/**
 * A run of an asset (ADR 0021, "The asset shows its runs"): a set whose target is the asset, with today's ref, slugs and
 * name.
 *
 * - `candidates`: number of its candidates, at least 1.
 * - `favorite`, `pick`: numbers of the agent's favorite and of the pick as on the set (`setChoicesOf`), `null` without.
 * - `decision`: the kind of a human's decision, `null` without.
 * - `raw`: a raw set (`assets.set_raw`).
 * - `current`: the pick's version in the target (`candidates.target_version_id`) is the asset's current version. Since a
 *   version belongs to at most one candidate, this holds for at most one run.
 */
export type AssetRun = {
  id: string;
  projectSlug: string;
  slug: string;
  /** `project/set`. */
  ref: string;
  name: string;
  createdAt: Date;
  candidates: number;
  favorite: number | null;
  pick: number | null;
  decision: SetDecisionKind | null;
  raw: boolean;
  current: boolean;
};

/**
 * The runs of asset `assetId` (ADR 0021): the sets with this target (`set_target_id`) in the asset's project, not
 * archived, with at least one candidate; a set in another project is missing, as with `setChoicesOf`. The run of the
 * current version (`current`) comes first, the others newest first. No paging: an asset has few runs, and there is one
 * query each for all (index `assets_set_target`). An unknown asset gives `not_found`; a set is never a target and has an
 * empty list.
 */
export function listAssetRuns(db: Conn, assetId: string): AssetRun[] {
  const asset = db
    .select({
      kind: assets.kind,
      projectId: assets.projectId,
      currentVersionId: assets.currentVersionId,
    })
    .from(assets)
    .where(eq(assets.id, assetId))
    .get();
  if (!asset) throw new DomainError("not_found", "Asset not found");
  if (asset.kind !== "asset") return [];
  const rows = db
    .select({
      id: assets.id,
      projectSlug: projects.slug,
      slug: assets.slug,
      name: assets.name,
      createdAt: assets.createdAt,
      decision: assets.setOutcome,
      raw: assets.setRaw,
      pickTargetVersionId: pickCandidate.targetVersionId,
    })
    .from(assets)
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .leftJoin(pickCandidate, eq(pickCandidate.versionId, assets.setPickId))
    .where(
      and(
        eq(assets.setTargetId, assetId),
        eq(assets.projectId, asset.projectId),
        eq(assets.kind, "candidate_set"),
        isNull(assets.archivedAt),
      ),
    )
    .orderBy(desc(assets.createdAt), desc(assets.id))
    .all();
  const ids = rows.map((r) => r.id);
  const counts = candidateCountsOf(db, ids);
  const choicesOf = setChoicesOf(db, ids);
  const runs: AssetRun[] = [];
  for (const { pickTargetVersionId, ...r } of rows) {
    const candidates = counts.get(r.id)?.total ?? 0;
    if (candidates === 0) continue;
    const { favorite, pick } = choicesOf.get(r.id) ?? NO_CHOICES;
    runs.push({
      ...r,
      ref: `${r.projectSlug}/${r.slug}`,
      candidates,
      favorite,
      pick,
      current: pickTargetVersionId !== null && pickTargetVersionId === asset.currentVersionId,
    });
  }
  return [...runs.filter((r) => r.current), ...runs.filter((r) => !r.current)];
}

// ---------------------------------------------------------------- Provenance chain

/** How a reference from `provenance.derivedFrom` is stored in `shared_provenance`; the `set` ID counts, the ref was the one at the time. */
type StoredDerivedFrom = { ref: string; number: number; set: string };

const DerivedFromInput = z
  .array(z.object({ ref: z.string().min(1), number: z.number().int().min(1) }))
  .max(DERIVED_FROM_MAX);

/** The set for `ref` (`project/set`) in project `project` with the number of its latest candidate; otherwise `undefined`. */
function derivedSetOf(db: Conn, project: { id: string; slug: string }, ref: string) {
  const [projectSlug, slug, ...rest] = ref.split("/");
  if (projectSlug !== project.slug || !slug || rest.length > 0) return undefined;
  const row = db
    .select({ id: assets.id, slug: assets.slug, kind: assets.kind })
    .from(assets)
    .where(and(eq(assets.projectId, project.id), eq(assets.slug, slug)))
    .get();
  if (row?.kind !== "candidate_set") return undefined;
  const last = db
    .select({ n: max(versions.number) })
    .from(versions)
    .where(eq(versions.assetId, row.id))
    .get()?.n;
  return { id: row.id, slug: row.slug, last: last ?? 0 };
}

/**
 * Checks `provenance.derivedFrom` of a new set in project `project` and returns what goes into `shared_provenance`: per
 * reference the ref, the number and the set's ID (the ref changes on renaming or moving, the ID does not). A reference
 * names a candidate set **of the same project** (like the target: so the response never reveals the name or link of a
 * set that a token limited to projects may not see) and a candidate that exists. An unknown set, one from another
 * project and an asset that is not a set give the same message; for a candidate the set does not have, it names the
 * valid numbers. Duplicate references count once, the order stays.
 */
function resolveDerivedFrom(
  db: Conn,
  project: { id: string; slug: string },
  value: unknown,
): StoredDerivedFrom[] {
  const parsed = DerivedFromInput.safeParse(value);
  if (!parsed.success) {
    throw new DomainError(
      "invalid",
      `provenance.derivedFrom: expected a list (at most ${DERIVED_FROM_MAX}) of { ref: "project/set", number: 17 }`,
    );
  }
  const sets = new Map<string, ReturnType<typeof derivedSetOf>>();
  const seen = new Set<string>();
  const result: StoredDerivedFrom[] = [];
  for (const { ref, number } of parsed.data) {
    if (!sets.has(ref)) sets.set(ref, derivedSetOf(db, project, ref));
    const set = sets.get(ref);
    if (!set) {
      throw new DomainError(
        "invalid",
        `provenance.derivedFrom: "${ref}" is not a candidate set in this project`,
      );
    }
    if (number > set.last) {
      throw new DomainError(
        "invalid",
        set.last === 0
          ? `provenance.derivedFrom: "${ref}" has no candidates yet`
          : `provenance.derivedFrom: "${ref}" has no candidate ${number}; there are 1 to ${set.last}`,
      );
    }
    if (seen.has(`${set.id}#${number}`)) continue;
    seen.add(`${set.id}#${number}`);
    result.push({ ref: `${project.slug}/${set.slug}`, number, set: set.id });
  }
  return result;
}

/**
 * The references from `shared_provenance.derivedFrom` that `resolveDerivedFrom` stored. Anything that looks different
 * (a free-form `derivedFrom` from before, changed by hand) does not count: reading never breaks on it.
 */
export function storedDerivedFrom(provenance: Record<string, unknown> | null): StoredDerivedFrom[] {
  const list = provenance?.derivedFrom;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown): StoredDerivedFrom[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const { ref, number, set } = entry as Record<string, unknown>;
    return typeof ref === "string" && typeof set === "string" && Number.isInteger(number)
      ? [{ ref, number: number as number, set }]
      : [];
  });
}

/**
 * The chain per set, with today's ref, slugs and name: one query for all predecessors of a page. A predecessor in a
 * project other than the set's (one of the two was moved) stays hidden: the project is the boundary of rights, and this
 * response does not know the caller. If both are moved, the chain is back.
 */
function derivedFromOf(db: Conn, sets: Asset[]): Map<string, DerivedFrom[]> {
  const stored = new Map(sets.map((s) => [s.id, storedDerivedFrom(s.sharedProvenance)]));
  const projectOf = new Map(sets.map((s) => [s.id, s.projectId]));
  const parentIds = [...new Set([...stored.values()].flatMap((list) => list.map((e) => e.set)))];
  if (parentIds.length === 0) return new Map();
  const parents = new Map(
    db
      .select({
        id: assets.id,
        projectId: assets.projectId,
        slug: assets.slug,
        name: assets.name,
        projectSlug: projects.slug,
      })
      .from(assets)
      .innerJoin(projects, eq(projects.id, assets.projectId))
      .where(inArray(assets.id, parentIds))
      .all()
      .map((p) => [p.id, p]),
  );
  return new Map(
    [...stored].map(([id, list]) => [
      id,
      list.flatMap((e): DerivedFrom[] => {
        const parent = parents.get(e.set);
        return parent && parent.projectId === projectOf.get(id)
          ? [
              {
                assetId: parent.id,
                ref: `${parent.projectSlug}/${parent.slug}`,
                projectSlug: parent.projectSlug,
                slug: parent.slug,
                name: parent.name,
                number: e.number,
              },
            ]
          : [];
      }),
    ]),
  );
}

// ---------------------------------------------------------------- Reading candidates

const promotedVersion = alias(versions, "promoted_version");
const promotedAsset = alias(assets, "promoted_asset");
const promotedProject = alias(projects, "promoted_project");
const targetVersion = alias(versions, "target_version");
const targetAsset = alias(assets, "target_asset");
const targetProject = alias(projects, "target_project");

/**
 * Versions with their candidate row; `where` narrows down, sorted by number. The `metadata` comes without `auto.raw`
 * (see `listVersionColumns`); whoever needs the full metadata (keeping, favorite, pick) reads it separately.
 */
const candidateSelect = (db: Conn) =>
  db
    .select({
      version: listVersionColumns(),
      promotedVersionId: candidates.promotedVersionId,
      promotedAt: candidates.promotedAt,
      promotedBy: candidates.promotedBy,
      promotedAssetId: promotedAsset.id,
      promotedProjectId: promotedAsset.projectId,
      promotedRef: sql<string | null>`${promotedProject.slug} || '/' || ${promotedAsset.slug}`,
      promotedNumber: promotedVersion.number,
      targetVersionId: candidates.targetVersionId,
      targetAssetId: targetAsset.id,
      targetProjectId: targetAsset.projectId,
      targetRef: sql<string | null>`${targetProject.slug} || '/' || ${targetAsset.slug}`,
      targetNumber: targetVersion.number,
    })
    .from(versions)
    .innerJoin(candidates, eq(candidates.versionId, versions.id))
    .leftJoin(promotedVersion, eq(promotedVersion.id, candidates.promotedVersionId))
    .leftJoin(promotedAsset, eq(promotedAsset.id, promotedVersion.assetId))
    .leftJoin(promotedProject, eq(promotedProject.id, promotedAsset.projectId))
    .leftJoin(targetVersion, eq(targetVersion.id, candidates.targetVersionId))
    .leftJoin(targetAsset, eq(targetAsset.id, targetVersion.assetId))
    .leftJoin(targetProject, eq(targetProject.id, targetAsset.projectId));

type CandidateRow = ReturnType<ReturnType<typeof candidateSelect>["all"]>[number];

/** Files, creators, keepers and thumbnails for all rows at once. */
function toCandidates(db: Conn, rows: CandidateRow[]): Candidate[] {
  if (rows.length === 0) return [];
  const details = withVersionDetails(
    db,
    rows.map((r) => r.version),
  );
  const userOf = userRefLookup(
    db,
    rows.map((r) => r.promotedBy),
  );
  const thumbs = new Map(
    db
      .select({ versionId: renditions.versionId, sha256: renditions.blobSha256 })
      .from(renditions)
      .where(
        and(
          inArray(
            renditions.versionId,
            rows.map((r) => r.version.id),
          ),
          eq(renditions.kind, LIST_THUMBNAIL_KIND),
        ),
      )
      .all()
      .map((t) => [t.versionId, t.sha256]),
  );
  return rows.map((r, i) => {
    const version = details[i] as Version;
    return {
      ...version,
      promoted:
        r.promotedVersionId &&
        r.promotedAt &&
        r.promotedAssetId &&
        r.promotedProjectId &&
        r.promotedRef &&
        r.promotedNumber !== null
          ? {
              versionId: r.promotedVersionId,
              assetId: r.promotedAssetId,
              projectId: r.promotedProjectId,
              ref: r.promotedRef,
              version: r.promotedNumber,
              by: userOf(r.promotedBy),
              at: r.promotedAt,
            }
          : null,
      targetVersion:
        r.targetVersionId &&
        r.targetAssetId &&
        r.targetProjectId &&
        r.targetRef &&
        r.targetNumber !== null
          ? {
              versionId: r.targetVersionId,
              assetId: r.targetAssetId,
              projectId: r.targetProjectId,
              ref: r.targetRef,
              version: r.targetNumber,
            }
          : null,
      thumbnailSha256: thumbs.get(r.version.id) ?? null,
    };
  });
}

/** Candidates by ID in the order of `ids`; each must belong to the set. */
function candidatesOf(db: Conn, setId: string, ids: string[]): Candidate[] {
  const unique = [...new Set(ids)];
  const rows = candidateSelect(db)
    .where(and(eq(versions.assetId, setId), inArray(versions.id, unique)))
    .all();
  const found = new Set(rows.map((r) => r.version.id));
  const missing = unique.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new DomainError("invalid", `Not candidates of this set: ${missing.join(", ")}`);
  }
  const byId = new Map(toCandidates(db, rows).map((c) => [c.id, c]));
  return unique.map((id) => byId.get(id) as Candidate);
}

/** Candidates of a set by number (oldest first). `cursor` is the number of the last candidate of the previous page. */
export function listCandidates(
  db: Conn,
  setId: string,
  filter: { cursor?: string; limit?: number } = {},
) {
  setOf(db, setId);
  const limit = filter.limit ?? 100;
  if (filter.cursor !== undefined && !/^\d{1,9}$/.test(filter.cursor)) {
    throw new DomainError("invalid", "Invalid cursor");
  }
  const rows = candidateSelect(db)
    .where(
      and(
        eq(versions.assetId, setId),
        filter.cursor === undefined ? undefined : gt(versions.number, Number(filter.cursor)),
      ),
    )
    .orderBy(asc(versions.number))
    .limit(limit + 1)
    .all();
  const items = toCandidates(db, rows.slice(0, limit));
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? String(last.number) : undefined };
}

// ---------------------------------------------------------------- Creating candidates

/**
 * Creates up to `CANDIDATES_PER_REQUEST` candidates in one go (all or none); the blobs must be uploaded. The set's shared
 * provenance goes into every candidate's provenance; the candidate's own values win.
 */
export function addCandidates(
  db: Conn,
  setId: string,
  inputs: VersionInput[],
  createdBy?: string,
): Candidate[] {
  if (inputs.length === 0) throw new DomainError("invalid", "At least one candidate");
  if (inputs.length > CANDIDATES_PER_REQUEST) {
    throw new DomainError(
      "invalid",
      `At most ${CANDIDATES_PER_REQUEST} candidates per request, there were ${inputs.length}`,
    );
  }
  return db.transaction((tx) => {
    setOf(tx, setId);
    // Report all missing blobs at once, not only those of the first candidate.
    const missing = missingBlobs(tx, inputs);
    if (missing.length > 0) {
      throw new DomainError("invalid", `Unknown blobs: ${missing.join(", ")}`);
    }
    const created = inputs.map((input) =>
      insertVersion(tx, { ...input, assetId: setId, createdBy }),
    );
    // Only a new prompt changes the set's index; it usually comes with the metadata job anyway.
    const prompts = created.map((v) => ({ versionId: v.id, before: "", after: v.searchPrompt }));
    if (setPromptsChanged(tx, setId, prompts)) indexAsset(tx, setId);
    return candidatesOf(
      tx,
      setId,
      created.map((v) => v.id),
    );
  });
}

// ---------------------------------------------------------------- Decided sets

/**
 * The set if it is not archived; an archived set changes neither favorite nor decision (as with keeping). `purpose`
 * completes the message.
 */
function activeSetOf(db: Conn, id: string, purpose: string): Asset {
  const set = setOf(db, id);
  if (set.archivedAt) {
    throw new DomainError(
      "conflict",
      `The set is archived; restore it first ${purpose}`,
      "set_archived",
    );
  }
  return set;
}

/** Reasons and note of a `none` decision: only known reasons, each once, in list order. */
function checkReasons(input: { reasons?: readonly OutcomeReason[]; note?: string }) {
  const unknown = (input.reasons ?? []).filter((r) => !OUTCOME_REASONS.includes(r));
  if (unknown.length > 0) {
    throw new DomainError("invalid", `Invalid reasons: ${unknown.join(", ")}`);
  }
  const note = input.note ?? "";
  if (note.length > OUTCOME_NOTE_MAX_LENGTH) {
    throw new DomainError("invalid", `The note has at most ${OUTCOME_NOTE_MAX_LENGTH} characters`);
  }
  return { reasons: OUTCOME_REASONS.filter((r) => input.reasons?.includes(r)), note };
}

/**
 * The sets under `decided` (ID and time of the decision in milliseconds) that a follow-up set followed: a set with
 * `provenance.derivedFrom` on it, created after the decision. This ends the wait for the agent. An archived follow-up set
 * counts too. One query over the sets created since the oldest decision that name `derivedFrom`; the provenance is read
 * with `storedDerivedFrom`.
 */
export function setsWithFollowUp(db: Conn, decided: { setId: string; at: number }[]): Set<string> {
  if (decided.length === 0) return new Set();
  const at = new Map(decided.map((d) => [d.setId, d.at]));
  const rows = db
    .select({ createdAt: assets.createdAt, provenance: assets.sharedProvenance })
    .from(assets)
    .where(
      and(
        eq(assets.kind, "candidate_set"),
        gt(assets.createdAt, new Date(Math.min(...at.values()))),
        like(assets.sharedProvenance, '%"derivedFrom"%'),
      ),
    )
    .all();
  const followed = new Set<string>();
  for (const row of rows) {
    for (const entry of storedDerivedFrom(row.provenance)) {
      const from = at.get(entry.set);
      if (from !== undefined && row.createdAt.getTime() > from) followed.add(entry.set);
    }
  }
  return followed;
}

// ---------------------------------------------------------------- Keeping

/**
 * Creates the candidate as a new, current version of `targetId` (keeping, favorite, pick): the candidate's blobs, note,
 * `metadata` (complete, with `auto`) and renditions, its provenance plus `candidate: { set, number }`, its creator,
 * status draft. Without index and jobs (the caller's business).
 */
function copyCandidate(
  tx: Conn,
  setId: string,
  candidate: Candidate,
  into: { targetId: string; metadata: Record<string, unknown>; createdAt?: Date },
): string {
  const version = insertVersion(tx, {
    assetId: into.targetId,
    files: candidate.files.map((f) => ({
      path: f.path,
      sha256: f.sha256,
      role: f.role,
      mime: f.mime,
    })),
    note: candidate.note,
    metadata: into.metadata,
    provenance: {
      ...candidate.provenance,
      candidate: { set: setId, number: candidate.number },
    },
    createdBy: candidate.createdBy ?? undefined,
    createdAt: into.createdAt,
  });
  const copies = tx
    .select({
      kind: renditions.kind,
      blobSha256: renditions.blobSha256,
      source: renditions.source,
      mime: renditions.mime,
    })
    .from(renditions)
    .where(eq(renditions.versionId, candidate.id))
    .all();
  if (copies.length > 0) {
    tx.insert(renditions)
      .values(copies.map((r) => ({ ...r, versionId: version.id })))
      .run();
  }
  return version.id;
}

/**
 * Target when keeping (ADR 0020): a new asset in the set's project. A candidate goes into an existing asset only as
 * favorite or pick (`setFavorite`, `decideSet`).
 */
export type PromoteTarget = {
  kind: "new-asset";
  name: string;
  slug?: string;
  description?: string;
};

/**
 * Keeps candidates (F-22, ADR 0020) as a new asset, as its versions in the given order. Every new version points to the
 * same blobs and gets the candidate's note, metadata (with `auto`) and renditions, so nothing needs to be computed again.
 * Its provenance is the candidate's plus `candidate: { set, number }`; the creator stays whoever created the candidate;
 * whoever keeps is in `promoted_by` (empty for the admin token), with one shared time for all candidates of the request.
 * Each candidate can be kept only once, the set's pick not at all (`conflict`, it is already in the target; a candidate
 * that becomes the pick only afterwards stays kept). An archived set gives `conflict` (`set_archived`): restore it first.
 * Like lists, the returned versions have no `auto.raw` (see `listVersionColumns`). `actor.audit`: `asset.created`
 * (`createAsset` with the context, ADR 0018), then one `candidates.promoted` row on the set.
 */
export function promoteCandidates(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  input: { ids: string[]; target: PromoteTarget },
): { asset: Asset; versions: Version[] } {
  if (input.ids.length === 0) throw new DomainError("invalid", "At least one candidate");
  if (new Set(input.ids).size !== input.ids.length) {
    throw new DomainError("invalid", "Give each candidate only once");
  }
  if (input.target.kind !== "new-asset") {
    throw new DomainError("invalid", "Candidates can only be kept as a new asset");
  }
  return db.transaction((tx) => {
    const set = setOf(tx, setId);
    if (set.archivedAt) {
      throw new DomainError(
        "conflict",
        "The set is archived; restore it first to keep candidates",
        "set_archived",
      );
    }
    const chosen = candidatesOf(tx, setId, input.ids);
    // The candidates from `candidatesOf` have no `auto.raw`; the new version gets the complete metadata.
    const metadataOf = new Map(
      tx
        .select({ id: versions.id, metadata: versions.metadata })
        .from(versions)
        .where(
          inArray(
            versions.id,
            chosen.map((c) => c.id),
          ),
        )
        .all()
        .map((v) => [v.id, v.metadata]),
    );
    const done = chosen.filter((c) => c.promoted !== null);
    if (done.length > 0) {
      throw new DomainError(
        "conflict",
        `Already kept: candidate ${done.map((c) => c.number).join(", ")}`,
      );
    }
    // The pick is already in the target (also the one rejected with "None fits"); a displaced favorite can be kept.
    const pick = chosen.find((c) => c.id === set.setPickId);
    if (pick) {
      throw new DomainError(
        "conflict",
        `Candidate ${pick.number} is the set's pick and already in the target; the others can be kept`,
      );
    }

    const { kind: _, ...asset } = input.target;
    const targetId = createAsset(tx, { ...asset, project: set.projectId }, actor.audit).id;

    // One time for the whole request: `promoted_at` and also `created_at` of the new versions.
    const promotedAt = new Date();
    const created = chosen.map((candidate) => {
      const versionId = copyCandidate(tx, setId, candidate, {
        targetId,
        metadata: metadataOf.get(candidate.id) ?? candidate.metadata,
        createdAt: promotedAt,
      });
      tx.update(candidates)
        .set({ promotedVersionId: versionId, promotedAt, promotedBy: actor.userId })
        .where(eq(candidates.versionId, candidate.id))
        .run();
      return versionId;
    });
    indexAsset(tx, targetId);
    touchAsset(tx, setId);
    recordAudit(tx, actor.audit, () => {
      const numbers = new Map(
        tx
          .select({ id: versions.id, number: versions.number })
          .from(versions)
          .where(inArray(versions.id, created))
          .all()
          .map((v) => [v.id, v.number]),
      );
      return {
        action: "candidates.promoted",
        ...assetTarget(tx, setId),
        details: {
          numbers: chosen.map((c) => c.number),
          target: { assetId: targetId, ref: assetTarget(tx, targetId).target.ref, isNew: true },
          versionNumbers: created.map((id) => numbers.get(id) as number),
        },
      };
    });
    // As in lists without `auto.raw`: the response names up to 100 versions; the raw chunks are in each one separately.
    const versionRows = tx
      .select(listVersionColumns())
      .from(versions)
      .where(inArray(versions.id, created))
      .all();
    const byId = new Map(withVersionDetails(tx, versionRows).map((v) => [v.id, v]));
    return {
      asset: getAsset(tx, targetId),
      versions: created.map((id) => byId.get(id) as Version),
    };
  });
}

// ---------------------------------------------------------------- Favorite and decision (ADR 0020)

/** What a favorite or a decision produced: the set and the newly created versions in the target (for their jobs). */
export type PickResult = { set: CandidateSet; createdVersionIds: string[] };

/** Where a pick lies in the target: the target and the candidate's version there. */
type PickPlace = {
  targetId: string;
  /** The target was just created (name from the set, `suggestName`). */
  targetIsNew: boolean;
  versionId: string;
  versionNumber: number;
  /**
   * The version was created; otherwise it was already in the target (with `makePick` it became current again, with
   * `confirmPick` the target's current version stays).
   */
  created: boolean;
};

/**
 * What `makePick` or `confirmPick` produced: the candidate and its version in the target. `place` is `null` for an
 * unbuilt candidate of a raw set (ADR 0021, `pickUnbuilt`): it only became the pick.
 */
type Picked = { candidate: Candidate; place: PickPlace | null };

/** Candidate `number` of the set; `invalid` if it does not exist. */
function candidateByNumber(db: Conn, setId: string, number: number): Candidate {
  const [candidate] = toCandidates(
    db,
    candidateSelect(db)
      .where(and(eq(versions.assetId, setId), eq(versions.number, number)))
      .all(),
  );
  if (!candidate) {
    throw new DomainError("invalid", `The set has no candidate ${number}`);
  }
  return candidate;
}

/** The number of the version with ID `id`; `null` without. */
function numberOf(db: Conn, id: string | null): number | null {
  if (id === null) return null;
  return (
    db.select({ n: versions.number }).from(versions).where(eq(versions.id, id)).get()?.n ?? null
  );
}

/** The status of the version with ID `id`. */
const statusOf = (db: Conn, id: string) =>
  db.select({ status: versions.status }).from(versions).where(eq(versions.id, id)).get()?.status;

/**
 * The version "None fits" rejects: the pick's version in the target; if the pick in a raw set is not built, the
 * favorite's (ADR 0021). `null` without a pick or without a version.
 */
function rejectedPickVersion(tx: Conn, set: Asset) {
  const number = numberOf(tx, set.setPickId);
  if (number === null) return null;
  const version = candidateByNumber(tx, set.id, number).targetVersion;
  if (version || !set.setRaw) return version;
  const favorite = numberOf(tx, set.setFavoriteId);
  return favorite === null ? null : candidateByNumber(tx, set.id, favorite).targetVersion;
}

/**
 * "None fits" on a set with a pick (ADR 0020): the pick's version in the target is rejected, with `note` as the reason;
 * if the pick in a raw set is not built, the favorite's version in the target, if there is one (ADR 0021). An already
 * rejected one stays as it is; a target that now lies in another project does not change the set (like
 * `checkPickTarget`), the decision still counts. Without a pick nothing happens.
 */
function rejectPick(tx: Conn, actor: CandidateActor, set: Asset, note: string, shown?: number) {
  const version = rejectedPickVersion(tx, set);
  // `shown`: the version the human is looking at (like `version` for `picked`). If it differs (the agent moved the
  // pick), the transaction aborts, and the decision is not written either.
  if (shown !== undefined && version?.version !== shown) {
    throw new DomainError(
      "conflict",
      `The pick's version in the target has changed (shown: ${shown}, now: ${version?.version ?? "none"})`,
      "version_changed",
    );
  }
  if (
    version &&
    version.projectId === set.projectId &&
    statusOf(tx, version.versionId) !== "rejected"
  ) {
    setVersionStatus(tx, actor, version.assetId, version.version, {
      status: "rejected",
      reason: note,
    });
  }
}

/**
 * The target of a set takes a pick: not archived (`conflict`, `target_archived`) and in the set's project (`conflict`,
 * `target_moved`: it was moved, and the set does not write into another project).
 */
function checkPickTarget(db: Conn, set: Asset, targetId: string) {
  const target = db
    .select({ projectId: assets.projectId, archivedAt: assets.archivedAt })
    .from(assets)
    .where(eq(assets.id, targetId))
    .get();
  if (!target) throw new Error(`Target ${targetId} of set ${set.id} is missing`);
  if (target.archivedAt) {
    throw new DomainError(
      "conflict",
      "The set's target asset is archived; restore it first",
      "target_archived",
    );
  }
  if (target.projectId !== set.projectId) {
    throw new DomainError(
      "conflict",
      "The set's target asset is now in another project; move it back or create a new set",
      "target_moved",
    );
  }
}

/**
 * An unbuilt candidate of a raw set becomes the pick (ADR 0021), and only that: Kiste copies nothing, creates no target
 * and leaves the target's current version as it is. The agent will build it; the thread from `syncPickThread` asks it
 * to.
 */
function pickUnbuilt(tx: Conn, set: Asset, candidate: Candidate): Picked {
  tx.update(assets).set({ setPickId: candidate.id }).where(eq(assets.id, set.id)).run();
  return { candidate, place: null };
}

/**
 * Makes the candidate the set's pick (ADR 0020): if it already lies in the target as a version (`target_version_id`),
 * that version becomes current again; otherwise it becomes a new, current version of the target (`copyCandidate`). If
 * the set has no target yet, one is created first in the set's project, named after the set without the run suffix
 * (`suggestName`; `audit`: `asset.created`), and becomes the set's target. In a raw set an unbuilt candidate only
 * becomes the pick (`pickUnbuilt`, ADR 0021). Without its own transaction, without jobs.
 */
function makePick(tx: Conn, set: Asset, candidate: Candidate, actor: CandidateActor): Picked {
  const { audit } = actor;
  if (!candidate.targetVersion && set.setRaw) return pickUnbuilt(tx, set, candidate);
  let targetIsNew = false;
  let place: { targetId: string; versionId: string; versionNumber: number; created: boolean };
  if (candidate.targetVersion) {
    const { assetId, versionId, version } = candidate.targetVersion;
    checkPickTarget(tx, set, assetId);
    // An agent's favorite does not bring back a version a human rejected (D-4, #37).
    makeVersionCurrent(tx, assetId, version, undefined, actor);
    place = { targetId: assetId, versionId, versionNumber: version, created: false };
  } else {
    let targetId = set.setTargetId;
    if (targetId === null) {
      targetId = createAsset(tx, { project: set.projectId, name: suggestName(set.name) }, audit).id;
      targetIsNew = true;
      tx.update(assets).set({ setTargetId: targetId }).where(eq(assets.id, set.id)).run();
    } else {
      checkPickTarget(tx, set, targetId);
    }
    // The candidates from `candidateSelect` have no `auto.raw`; the new version gets the complete metadata.
    const metadata =
      tx
        .select({ metadata: versions.metadata })
        .from(versions)
        .where(eq(versions.id, candidate.id))
        .get()?.metadata ?? candidate.metadata;
    const versionId = copyCandidate(tx, set.id, candidate, { targetId, metadata });
    tx.update(candidates)
      .set({ targetVersionId: versionId })
      .where(eq(candidates.versionId, candidate.id))
      .run();
    indexAsset(tx, targetId);
    place = { targetId, versionId, versionNumber: numberOf(tx, versionId) ?? 0, created: true };
  }
  tx.update(assets).set({ setPickId: candidate.id }).where(eq(assets.id, set.id)).run();
  return { candidate, place: { ...place, targetIsNew } };
}

/** The kind of user `userId`; `undefined` for the admin token (`null`). */
const kindOf = (db: Conn, userId: string | null) =>
  userId === null
    ? undefined
    : db.select({ kind: users.kind }).from(users).where(eq(users.id, userId)).get()?.kind;

/** Target and version of a pick for the audit log. */
const pickTargetOf = (tx: Conn, place: PickPlace) => ({
  target: {
    assetId: place.targetId,
    ref: assetTarget(tx, place.targetId).target.ref,
    isNew: place.targetIsNew,
  },
  versionNumber: place.versionNumber,
});

/** Only users of kind `agent` (otherwise `forbidden`, `agent_only`, also for the admin token); `what` continues the message. */
function checkAgent(db: Conn, actor: CandidateActor, what: string) {
  if (kindOf(db, actor.userId) !== "agent") {
    throw new DomainError(
      "forbidden",
      `Only agents ${what}; humans decide with PUT /candidate-sets/{id}/decision`,
      "agent_only",
    );
  }
}

/**
 * The agent sets its favorite in the set (ADR 0020): candidate `number` becomes the pick (`makePick`: a new, current
 * version of the target or its existing one there current again, without a target a new asset) and the favorite; an
 * earlier favorite is replaced. In a raw set (ADR 0021) only a built candidate (otherwise `invalid`, `not_built`); its
 * built version becomes the current one, nothing is ever copied. Only users of kind `agent` (otherwise `forbidden`,
 * `agent_only`, also for the admin token); a decided set (any `set_outcome`) gives `conflict` (`set_decided`), an
 * archived one `set_archived`, an unknown candidate `invalid`. All in one transaction. `actor.audit`:
 * `set.favorite_set`, plus `asset.created` for a new target. `favorite` queues the jobs of a new version
 * (`versions.ts`).
 */
export function setFavorite(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  number: number,
): PickResult {
  return db.transaction((tx) => {
    checkAgent(tx, actor, "set a favorite");
    const set = activeSetOf(tx, setId, "to set a favorite");
    if (set.setOutcome !== null) {
      throw new DomainError(
        "conflict",
        "The set is already decided; create a follow-up set for a new favorite",
        "set_decided",
      );
    }
    const candidate = candidateByNumber(tx, setId, number);
    if (set.setRaw && !candidate.targetVersion) {
      throw new DomainError(
        "invalid",
        `Candidate ${number} is not built yet; first upload the built version to the target and report it with PUT /candidate-sets/{id}/built`,
        "not_built",
      );
    }
    const previous = numberOf(tx, set.setFavoriteId);
    const { place } = makePick(tx, set, candidate, actor);
    // Outside raw sets `makePick` creates the version; inside them the candidate is built (checked above).
    if (!place)
      throw new Error(`Favorite ${number} of set ${setId} without a version in the target`);
    tx.update(assets).set({ setFavoriteId: candidate.id }).where(eq(assets.id, setId)).run();
    recordAudit(tx, actor.audit, () => ({
      action: "set.favorite_set",
      ...assetTarget(tx, setId),
      details: { number, ...pickTargetOf(tx, place), created: place.created, previous },
    }));
    return {
      set: getCandidateSet(tx, setId),
      createdVersionIds: place.created ? [place.versionId] : [],
    };
  });
}

/** What the agent reports with `setBuilt` (ADR 0021): the candidate, the target (ID or `project/asset`) and the version. */
export type SetBuiltInput = { number: number; asset?: string; version?: number };

/**
 * What `setBuilt` produced: the set, candidate `number`, the number of its version in the target and whether it is the
 * set's pick (otherwise a human has picked differently in the meantime).
 */
export type SetBuiltResult = {
  set: CandidateSet;
  number: number;
  version: number;
  isPick: boolean;
};

/**
 * The target of a built version (`setBuilt`): if the set has one, `asset` names it or is omitted (otherwise `invalid`,
 * `target_mismatch`), and it must be able to take the version (`checkPickTarget`). Without a target `asset` names one
 * (otherwise `invalid`), checked like `target` on creation (`checkTarget`); it becomes the set's target.
 */
function builtTarget(tx: Conn, set: Asset, asset: string | undefined): string {
  if (set.setTargetId !== null) {
    if (asset !== undefined && findAsset(tx, asset)?.id !== set.setTargetId) {
      throw new DomainError(
        "invalid",
        "asset is not the set's target; without asset the target applies",
        "target_mismatch",
      );
    }
    checkPickTarget(tx, set, set.setTargetId);
    return set.setTargetId;
  }
  if (asset === undefined) {
    throw new DomainError(
      "invalid",
      "The set has no target yet; asset names the asset the version was built into",
    );
  }
  const targetId = checkTarget(tx, set.projectId, asset, "asset");
  tx.update(assets).set({ setTargetId: targetId }).where(eq(assets.id, set.id)).run();
  return targetId;
}

/**
 * The agent reports that it built a version of the target from candidate `number` of a raw set (ADR 0021): `version`
 * (if omitted the target's current one) becomes the candidate's version in the target (`target_version_id`). If the set
 * has no target yet, `asset` becomes it (`builtTarget`). A version belongs to at most one candidate: if another
 * candidate of the same set had it, that one loses it; if it belongs to a candidate of another set, the result is
 * `conflict` (`version_taken`). Favorite, pick, decision, the target's current version and the "Picked …" thread stay
 * as they are; it is allowed even after a decision.
 *
 * Only users of kind `agent` (otherwise `forbidden`, `agent_only`, also for the admin token); an archived set gives
 * `conflict` (`set_archived`), a set that is not raw `conflict` (`set_not_raw`), an unknown candidate or an unknown
 * version `invalid`. All in one transaction. `actor.audit`: `set.built`.
 */
export function setBuilt(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  input: SetBuiltInput,
): SetBuiltResult {
  return db.transaction((tx) => {
    checkAgent(tx, actor, "report built versions");
    const set = activeSetOf(tx, setId, "to report a built version");
    if (!set.setRaw) {
      throw new DomainError(
        "conflict",
        "The set is not a raw set; there the favorite itself becomes the version in the target (PUT /candidate-sets/{id}/favorite)",
        "set_not_raw",
      );
    }
    const candidate = candidateByNumber(tx, setId, input.number);
    const targetId = builtTarget(tx, set, input.asset);
    const columns = { id: versions.id, number: versions.number };
    const version =
      input.version === undefined
        ? tx
            .select(columns)
            .from(assets)
            .innerJoin(versions, eq(versions.id, assets.currentVersionId))
            .where(eq(assets.id, targetId))
            .get()
        : tx
            .select(columns)
            .from(versions)
            .where(and(eq(versions.assetId, targetId), eq(versions.number, input.version)))
            .get();
    if (!version) {
      throw new DomainError(
        "invalid",
        input.version === undefined
          ? "The target has no version yet; upload the built version first"
          : `The target has no version ${input.version}`,
      );
    }
    const holder = tx
      .select({ versionId: candidates.versionId, setId: versions.assetId })
      .from(candidates)
      .innerJoin(versions, eq(versions.id, candidates.versionId))
      .where(eq(candidates.targetVersionId, version.id))
      .get();
    if (holder && holder.setId !== setId) {
      throw new DomainError(
        "conflict",
        `Version ${version.number} of the target already belongs to a candidate of another set`,
        "version_taken",
      );
    }
    if (holder && holder.versionId !== candidate.id) {
      tx.update(candidates)
        .set({ targetVersionId: null })
        .where(eq(candidates.versionId, holder.versionId))
        .run();
    }
    tx.update(candidates)
      .set({ targetVersionId: version.id })
      .where(eq(candidates.versionId, candidate.id))
      .run();
    touchAsset(tx, setId);
    recordAudit(tx, actor.audit, () => ({
      action: "set.built",
      ...assetTarget(tx, setId),
      details: {
        number: input.number,
        target: { assetId: targetId, ref: assetTarget(tx, targetId).target.ref },
        versionNumber: version.number,
      },
    }));
    return {
      set: getCandidateSet(tx, setId),
      number: input.number,
      version: version.number,
      isPick: set.setPickId === candidate.id,
    };
  });
}

/**
 * A decision (ADR 0020, ADR 0021): take a candidate (`picked`) or "None fits" (`none`) with reasons and note.
 * `makeCurrent` for `picked`: "Take" (`true`) makes the candidate's version the target's current one, "Looks good"
 * (`false`, the default) only confirms it as the pick.
 */
export type DecisionInput =
  | { kind: "picked"; number: number; makeCurrent?: boolean; version?: number }
  | { kind: "none"; reasons?: readonly OutcomeReason[]; note?: string; version?: number };

/**
 * The text of the "Picked …" thread (ADR 0021): when a human picks a candidate other than the agent's favorite ("Looks
 * good" or "Take") or, in a raw set, an unbuilt one (`build`; then the agent should build a new version from it).
 * Without a favorite, or if the favorite is the pick, "instead of …" is left out.
 */
export const pickThreadBody = (pick: number, favorite: number | null, build = false) => {
  const choice =
    favorite === null || favorite === pick
      ? `Picked: #${pick}.`
      : `Picked: #${pick} instead of your favorite #${favorite}.`;
  return build ? `${choice} Build a new version from it.` : choice;
};

/**
 * "Looks good" (ADR 0021): the candidate becomes the set's pick, and nothing changes on the target, not even the current
 * version. It must already lie in the target as a version (otherwise `conflict`, `not_in_target`: only "Take" copies);
 * `checkPickTarget` checks the target as with `makePick`. In a raw set an unbuilt candidate simply becomes the pick
 * (`pickUnbuilt`). Without its own transaction.
 */
function confirmPick(tx: Conn, set: Asset, candidate: Candidate): Picked {
  if (!candidate.targetVersion) {
    if (set.setRaw) return pickUnbuilt(tx, set, candidate);
    throw new DomainError(
      "conflict",
      `Candidate ${candidate.number} is not in the target as a version yet; "Take" (makeCurrent: true) puts it there`,
      "not_in_target",
    );
  }
  const { assetId, versionId, version } = candidate.targetVersion;
  checkPickTarget(tx, set, assetId);
  tx.update(assets).set({ setPickId: candidate.id }).where(eq(assets.id, set.id)).run();
  return {
    candidate,
    place: {
      targetId: assetId,
      targetIsNew: false,
      versionId,
      versionNumber: version,
      created: false,
    },
  };
}

/**
 * Target and version of a `picked` decision for the audit log: as with the favorite; for an unbuilt pick (ADR 0021)
 * without a version, and with a target only if the set has one.
 */
function decidedTargetOf(tx: Conn, set: Asset, picked: Picked) {
  if (picked.place) return pickTargetOf(tx, picked.place);
  if (set.setTargetId === null) return {};
  const ref = assetTarget(tx, set.setTargetId).target.ref;
  return { target: { assetId: set.setTargetId, ref, isNew: false } };
}

/**
 * A human decides on the set (ADR 0020, ADR 0021); an earlier decision is replaced, with kind, reasons, note, author and
 * time. Not for users of kind `agent` (`forbidden`, `agent_decision_forbidden`); an archived set gives `conflict`
 * (`set_archived`).
 *
 * - `picked` with `makeCurrent` ("Take"): candidate `number` becomes the pick (`makePick`), its version in the target
 *   the current one, also for the previous pick.
 * - `picked` without `makeCurrent` ("Looks good"): candidate `number` becomes the pick (`confirmPick`), the target's
 *   current version stays; without a version in the target `conflict` (`not_in_target`).
 * - Both: the pick's version in the target is approved (`approved`, ADR 0025), also a rejected one; an already approved
 *   one stays without a new history entry. In a raw set only if `version` names the version the human is looking at;
 *   without `version` a rejected one becomes draft again there. If `version` names another one (or there is none):
 *   `conflict` (`version_changed`), nothing is written.
 * - Both in a raw set with an unbuilt candidate: it only becomes the pick (`pickUnbuilt`), without a copy, without a
 *   target, without a change to the current version and without approval; the thread asks the agent to build it.
 * - `none`: if there is a pick, its version in the target is rejected (for an unbuilt pick the favorite's,
 *   `rejectPick`), with the note as the reason (an already rejected one stays as it is; later versions too; a target in
 *   another project stays untouched). The pick stays stored. If `version` names a version other than the one that
 *   would be rejected (or there is none): `conflict` (`version_changed`), nothing is written.
 *
 * Then the "Picked: …" thread follows from the decision (`syncPickThread`). All in one transaction. `actor.audit`:
 * `set.decided` with kind, number, `makeCurrent` and the replaced decision, plus `asset.created` for a new target and
 * `version.status_changed` for a status change. `decide` queues the jobs of a new version (`versions.ts`).
 */
export function decideSet(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  input: DecisionInput,
): PickResult {
  if (!SET_DECISIONS.includes(input.kind)) {
    throw new DomainError("invalid", `Invalid decision "${input.kind}"`);
  }
  const { reasons, note } =
    input.kind === "none" ? checkReasons(input) : { reasons: [] as OutcomeReason[], note: "" };
  return db.transaction((tx) => {
    if (kindOf(tx, actor.userId) === "agent") {
      throw new DomainError(
        "forbidden",
        "Agents do not decide on a set; they set their favorite (PUT /candidate-sets/{id}/favorite)",
        "agent_decision_forbidden",
      );
    }
    const set = activeSetOf(tx, setId, "to decide");
    const statusActor = { userId: actor.userId, audit: actor.audit };
    let picked: Picked | undefined;
    let number = numberOf(tx, set.setPickId);
    if (input.kind === "picked") {
      const candidate = candidateByNumber(tx, setId, input.number);
      picked = input.makeCurrent
        ? makePick(tx, set, candidate, actor)
        : confirmPick(tx, set, candidate);
      number = input.number;
      const { place } = picked;
      // `version`: the version in the target the human is looking at. If it no longer fits (the agent moved the
      // candidate with `set_built`), the transaction aborts, and the decision is not written either.
      if (input.version !== undefined && place?.versionNumber !== input.version) {
        throw new DomainError(
          "conflict",
          `The version in the target has changed (shown: ${input.version}, now: ${place?.versionNumber ?? "none"})`,
          "version_changed",
        );
      }
      if (place) {
        // ADR 0025: a human's decision approves the pick's version they saw. In a raw set the agent decides with
        // `set_built` which version belongs to the candidate; there only if the request names it (`version`).
        // Otherwise: as before ADR 0025, a rejected one becomes draft. An already approved one stays
        // (`setVersionStatus` then writes nothing). Not raw: the version is the candidate's copy (`makePick`), and
        // `set_built` refuses such sets (`set_not_raw`).
        if (!set.setRaw || input.version !== undefined) {
          setVersionStatus(tx, statusActor, place.targetId, place.versionNumber, {
            status: "approved",
          });
        } else if (statusOf(tx, place.versionId) === "rejected") {
          setVersionStatus(tx, statusActor, place.targetId, place.versionNumber, {
            status: "draft",
          });
        }
      }
    } else {
      rejectPick(tx, statusActor, set, note, input.version);
    }
    // `updated_at` advances by itself: the decision counts as activity of the set.
    tx.update(assets)
      .set({
        setOutcome: input.kind,
        setOutcomeReasons: reasons,
        setOutcomeNote: note,
        setOutcomeBy: actor.userId,
        setOutcomeAt: new Date(),
      })
      .where(eq(assets.id, setId))
      .run();
    syncPickThread(tx, actor.userId, setId);
    recordAudit(tx, actor.audit, () => ({
      action: "set.decided",
      ...assetTarget(tx, setId),
      details: {
        kind: input.kind,
        number,
        reasons,
        ...(input.kind === "picked" ? { makeCurrent: input.makeCurrent === true } : {}),
        ...(picked ? decidedTargetOf(tx, set, picked) : {}),
        ...(set.setOutcome === null
          ? {}
          : { replaced: { kind: set.setOutcome, byId: set.setOutcomeBy } }),
      },
    }));
    const created = picked?.place?.created ? [picked.place.versionId] : [];
    return { set: getCandidateSet(tx, setId), createdVersionIds: created };
  });
}

/**
 * The thread text a set's state calls for (ADR 0021), `null` without: if the decision is `picked` and the pick differs
 * from the agent's favorite or is unbuilt in a raw set (`unbuilt`), a thread follows up with the agent. The one place
 * for this condition.
 */
function pickThreadText(state: {
  decision: SetDecisionKind | null;
  pick: number | null;
  favorite: number | null;
  unbuilt: boolean;
}): string | null {
  const { decision, pick, favorite, unbuilt } = state;
  if (decision !== "picked" || pick === null) return null;
  if (unbuilt) return pickThreadBody(pick, favorite, true);
  if (favorite === null || pick === favorite) return null;
  return pickThreadBody(pick, favorite);
}

/**
 * The pick's thread follows from the decision (ADR 0021), at the end of every `decideSet`. If it calls for one
 * (`pickThreadText`), there is exactly one open thread for the pick afterwards: the open one in `set_pick_thread_id`
 * stays if it belongs to the pick (on its candidate or, for older threads, on its version in the target); otherwise it
 * is resolved, and a new one is created on the pick's candidate, which the set remembers. The candidate is from the
 * set's agent, so the thread is in that agent's open feedback (the set's group). If it calls for none, an open one is
 * resolved. Author and resolver is the human (`userId`, empty for the admin token).
 */
function syncPickThread(tx: Conn, userId: string | null, setId: string) {
  const set = tx
    .select({
      decision: assets.setOutcome,
      pickId: assets.setPickId,
      favoriteId: assets.setFavoriteId,
      threadId: assets.setPickThreadId,
      raw: assets.setRaw,
    })
    .from(assets)
    .where(eq(assets.id, setId))
    .get();
  if (!set) throw new Error(`Set ${setId} is missing`);
  const pick =
    set.pickId === null
      ? undefined
      : tx
          .select({ number: versions.number, targetVersionId: candidates.targetVersionId })
          .from(versions)
          .innerJoin(candidates, eq(candidates.versionId, versions.id))
          .where(eq(versions.id, set.pickId))
          .get();
  const text = pickThreadText({
    decision: set.decision,
    pick: pick?.number ?? null,
    favorite: numberOf(tx, set.favoriteId),
    unbuilt: set.raw && pick !== undefined && pick.targetVersionId === null,
  });
  const actor = { userId, mayModerate: false };
  if (set.threadId !== null) {
    const open = tx
      .select({ versionId: comments.versionId })
      .from(comments)
      .where(and(eq(comments.id, set.threadId), eq(comments.state, "open")))
      .get();
    if (open) {
      const ofPick =
        open.versionId === set.pickId ||
        (pick?.targetVersionId != null && open.versionId === pick.targetVersionId);
      if (text !== null && ofPick) return;
      resolveComment(tx, actor, set.threadId);
    }
  }
  if (text === null || !pick) return;
  const comment = createComment(
    tx,
    actor,
    { assetId: setId, version: pick.number, body: text },
    "pick",
  );
  tx.update(assets).set({ setPickThreadId: comment.id }).where(eq(assets.id, setId)).run();
}
