// Tags and full-text search (F-40–F-43) with SQLite FTS5.
// The exported functions are the interface; a Postgres variant (P2) replaces only this module.
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  type AssetKind,
  type AssetType,
  AUDIT_TAG_MAX_LENGTH,
  AUDIT_TAGS_MAX,
  type AuditContext,
  DomainError,
  newId,
  normalizeTag,
  type SearchKind,
  type SearchMatch,
  type SearchSort,
  type SetDecisionKind,
  type UsageState,
  type VersionStatus,
} from "../index.ts";
import type { SpriteSheet } from "../spritesheet.ts";
import { assetTarget, recordAudit } from "./audit.ts";
import {
  type CandidateCounts,
  candidateCountsOf,
  setChoicesOf,
  setCreatorsOf,
} from "./candidates.ts";
import {
  type ArchiveFilter,
  type Asset,
  assetsByIds,
  currentCreatorsOf,
  currentVersionTimesOf,
  getAsset,
  getProject,
  spriteSheetsOf,
  thumbnailsOf,
  touchAsset,
} from "./catalog.ts";
import type { Conn } from "./index.ts";
import { assets, assetTags, searchDocs, tags, users, versions } from "./schema.ts";
import type { UserRef } from "./users.ts";

// ---------------------------------------------------------------- Tags

/** At most `AUDIT_TAGS_MAX` tags of at most `AUDIT_TAG_MAX_LENGTH` characters each for `asset.tags_changed`. */
const auditTags = (names: string[]) =>
  names.slice(0, AUDIT_TAGS_MAX).map((name) => [...name].slice(0, AUDIT_TAG_MAX_LENGTH).join(""));

/**
 * Replaces an asset's tags; a change counts as activity. `audit`: `asset.tags_changed` with added and removed tags (lists
 * cut, the counters name all); the same tags write nothing.
 */
export function setAssetTags(
  db: Conn,
  assetId: string,
  names: string[],
  audit?: AuditContext,
): Asset {
  const asset = getAsset(db, assetId);
  const normalized = [...new Set(names.map(normalizeTag))];
  const changed =
    normalized.length !== asset.tags.length ||
    normalized.some((name) => !asset.tags.includes(name));
  if (!changed) return asset;
  db.transaction((tx) => {
    recordAudit(tx, audit, () => {
      const added = normalized.filter((name) => !asset.tags.includes(name)).sort();
      const removed = asset.tags.filter((name) => !normalized.includes(name));
      return {
        action: "asset.tags_changed",
        ...assetTarget(tx, assetId),
        details: {
          added: auditTags(added),
          removed: auditTags(removed),
          addedCount: added.length,
          removedCount: removed.length,
        },
      };
    });
    for (const name of normalized) {
      tx.insert(tags).values({ id: newId(), name }).onConflictDoNothing().run();
    }
    tx.delete(assetTags).where(eq(assetTags.assetId, assetId)).run();
    if (normalized.length > 0) {
      const ids = tx.select({ id: tags.id }).from(tags).where(inArray(tags.name, normalized)).all();
      tx.insert(assetTags)
        .values(ids.map(({ id }) => ({ assetId, tagId: id })))
        .run();
    }
    touchAsset(tx, assetId);
    indexAsset(tx, assetId);
  });
  return getAsset(db, assetId);
}

/** Tags per asset, alphabetical. */
export function tagsOf(db: Conn, assetIds: string[]): Map<string, string[]> {
  const result = new Map(assetIds.map((id) => [id, [] as string[]]));
  if (assetIds.length === 0) return result;
  const rows = db
    .select({ assetId: assetTags.assetId, name: tags.name })
    .from(assetTags)
    .innerJoin(tags, eq(tags.id, assetTags.tagId))
    .where(inArray(assetTags.assetId, assetIds))
    .orderBy(asc(tags.name))
    .all();
  for (const row of rows) result.get(row.assetId)?.push(row.name);
  return result;
}

/** Escapes `%`, `_` and `\\` for `LIKE … ESCAPE '\\'`. */
export const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Suggestions while typing: tags with a prefix, by frequency among active assets (without candidate sets). `projectIds`
 * counts only assets of these projects (allowed projects of a token, ADR 0008); tags that exist only elsewhere are missing.
 */
export function suggestTags(db: Conn, prefix = "", limit = 20, projectIds?: readonly string[]) {
  const clean = prefix.normalize("NFKC").toLowerCase().trim();
  return db
    .select({ name: tags.name, count: count(assets.id) })
    .from(tags)
    .innerJoin(assetTags, eq(assetTags.tagId, tags.id))
    .innerJoin(
      assets,
      and(
        eq(assets.id, assetTags.assetId),
        isNull(assets.archivedAt),
        eq(assets.kind, "asset"),
        projectIds ? inArray(assets.projectId, [...projectIds]) : undefined,
      ),
    )
    .where(clean ? sql`${tags.name} LIKE ${`${escapeLike(clean)}%`} ESCAPE '\\'` : undefined)
    .groupBy(tags.id)
    .orderBy(desc(count(assets.id)), asc(tags.name))
    .limit(limit)
    .all();
}

// ---------------------------------------------------------------- Full-text index

/**
 * One source for single and full indexing. Prompt of the current version (`versions.search_prompt`, from auto metadata
 * and provenance), for candidate sets the prompts of all candidates (identical ones only once, a run often has only one);
 * comments of all versions (including resolved ones and replies). The index does not read the metadata itself: with
 * ComfyUI images it carries the whole workflow (`auto.raw`).
 */
const indexRows = (where: SQL) => sql`
  INSERT INTO asset_fts (rowid, name, description, tags, prompt, comments)
  SELECT d.id, a.name, a.description,
    coalesce((SELECT group_concat(t.name, ' ') FROM asset_tags at JOIN tags t ON t.id = at.tag_id
              WHERE at.asset_id = a.id), ''),
    CASE WHEN a.kind = 'candidate_set'
      THEN coalesce((SELECT group_concat(DISTINCT nullif(cv.search_prompt, ''))
                     FROM versions cv WHERE cv.asset_id = a.id), '')
      ELSE coalesce(v.search_prompt, '') END,
    coalesce((SELECT group_concat(c.body, char(10)) FROM comments c WHERE c.asset_id = a.id), '')
  FROM assets a
  JOIN search_docs d ON d.asset_id = a.id
  LEFT JOIN versions v ON v.id = a.current_version_id
  WHERE ${where}`;

/**
 * Do candidates (`versionId`, prompt before and after, as in `versions.search_prompt`) change their set's index? It holds
 * the distinct prompts of all candidates (`indexRows`); it changes only if a prompt is added that no other candidate has,
 * or one is dropped that no other has anymore. A run with one prompt and 100 seeds thus indexes once instead of 100
 * times. Reads only `search_prompt` via the index `versions_asset_prompt`.
 */
export function setPromptsChanged(
  db: Conn,
  setId: string,
  changes: { versionId: string; before: string; after: string }[],
): boolean {
  const changed = changes.map((c) => c.versionId);
  const elsewhere = (prompt: string) =>
    prompt === "" ||
    db
      .select({ id: versions.id })
      .from(versions)
      .where(
        and(
          eq(versions.assetId, setId),
          eq(versions.searchPrompt, prompt),
          notInArray(versions.id, changed),
        ),
      )
      .limit(1)
      .get() !== undefined;
  return changes.some((c) => c.before !== c.after && !(elsewhere(c.after) && elsewhere(c.before)));
}

/** Re-indexes an asset; after changes to name, description, tags, comments or current version. */
export function indexAsset(db: Conn, assetId: string) {
  db.insert(searchDocs).values({ assetId }).onConflictDoNothing().run();
  db.run(
    sql`DELETE FROM asset_fts WHERE rowid = (SELECT id FROM search_docs WHERE asset_id = ${assetId})`,
  );
  db.run(indexRows(sql`a.id = ${assetId}`));
}

/** Rebuilds the whole index, e.g. after a migration or an import. */
export function rebuildSearchIndex(db: Conn) {
  db.transaction((tx) => {
    tx.run(sql`INSERT OR IGNORE INTO search_docs (asset_id) SELECT id FROM assets`);
    tx.run(sql`DELETE FROM asset_fts`);
    tx.run(indexRows(sql`1 = 1`));
  });
}

/**
 * Builds the index if it does not match the assets, e.g. after updating to this version. Migrations that recreate
 * `asset_fts` (FTS5 has no ALTER) leave an empty table and thus trigger the rebuild.
 */
export function ensureSearchIndex(db: Conn) {
  const counts = db.get<{ assets: number; indexed: number }>(
    sql`SELECT (SELECT count(*) FROM assets) AS assets, (SELECT count(*) FROM asset_fts) AS indexed`,
  );
  if (counts && counts.assets !== counts.indexed) rebuildSearchIndex(db);
}

// ---------------------------------------------------------------- Search

export type SearchFilter = {
  q?: string;
  /**
   * Default `all`: all words must occur. `any`: one is enough; with the sort orders `relevance` and `approved`, hits with
   * more matched words come first, with the same number `bm25` decides. Only effective with `q`.
   */
  match?: SearchMatch;
  /**
   * Default `asset`; `candidate_set` searches only candidate sets (ADR 0006), `any` both in one list. The status concerns
   * only assets: a set ranks like a draft for `approved`, a status filter excludes sets.
   */
  kind?: SearchKind;
  project?: string;
  /**
   * Only assets of these projects (allowed projects of a token, ADR 0008); not part of the API. Another `project`
   * counts as not found.
   */
  projectIds?: readonly string[];
  type?: AssetType;
  /**
   * Status of the current version; no effect with `kind = candidate_set` (ADR 0006: status has no meaning for sets),
   * with `kind = any` it only hits assets.
   */
  status?: VersionStatus;
  /** Also hits sub-tags: `style` finds `style/lowpoly`. */
  tag?: string;
  /**
   * Creator of the current version: user ID or handle; an unknown user hits nothing. For sets (`kind = candidate_set` or
   * `any`) the set's creator, i.e. that of the first candidate (like `CandidateSet.creator`).
   */
  creator?: string;
  /** true: only assets with open comments; false: only without. */
  openComments?: boolean;
  /** "In game" (ADR 0023); hits only assets, never candidate sets. */
  inGame?: UsageState;
  /** true: only assets with a deletion suggestion (ADR 0024). */
  deletionSuggested?: boolean;
  /** Created from or until (inclusive). */
  from?: Date;
  to?: Date;
  sort?: SearchSort;
  archive?: ArchiveFilter;
  cursor?: string;
  limit?: number;
};

/** Fields of the full-text index in column order (migration 0008). */
const HIGHLIGHT_FIELDS = ["name", "description", "tags", "prompt", "comments"] as const;
export type Highlights = Partial<Record<(typeof HIGHLIGHT_FIELDS)[number], string>>;
/** Search words that matched in a field, written as in the query and in its order. */
export type MatchedTerms = Partial<Record<(typeof HIGHLIGHT_FIELDS)[number], string[]>>;
export type SearchHit = Asset & {
  highlights?: Highlights;
  matchedTerms?: MatchedTerms;
  /** SHA-256 of the current version's thumbnail (`LIST_THUMBNAIL_KIND`); `null` while there is none. */
  thumbnailSha256: string | null;
  /**
   * When the current version was uploaded, for candidate sets the newest candidate; `null` without one. The sort order
   * `version` uses it (and `createdAt` where it is `null`).
   */
  currentVersionCreatedAt: Date | null;
  /** The grid of the current version if it has a (valid) `metadata.spritesheet`; otherwise missing. */
  spritesheet?: SpriteSheet;
  /**
   * Creator of the current version, for sets that of the first candidate (like `CandidateSet.creator`); `null` without a
   * version or candidates or if it was created without a user (admin token).
   */
  creator: UserRef | null;
  /** Only for candidate sets: number of candidates and of kept ones (like `CandidateSet.counts`), otherwise `null`. */
  counts: CandidateCounts | null;
  /** Only for candidate sets: number of the pick (ADR 0020, like `CandidateSet.pick`); `null` without a pick and for assets. */
  pick: number | null;
  /**
   * Only for candidate sets: the kind of decision (like `CandidateSet.decision.kind`); `null` without a decision and for
   * assets. With `none` the pick's version is rejected.
   */
  decision: SetDecisionKind | null;
};

/** The kind of a set's decision (like `toSetDecision`), otherwise `null`. */
const decisionKind = (asset: Asset): SetDecisionKind | null =>
  asset.kind !== "candidate_set" || asset.setOutcomeAt === null ? null : asset.setOutcome;

/** Words of a query: letters, digits and `_`. There are no operators from outside; `OR` is a word too. */
const termsOf = (q: string) => q.normalize("NFKC").match(/[\p{L}\p{N}_]+/gu) ?? [];

const phrase = (term: string) => `"${term}"*`;

/** Each word once, case-insensitive; the first spelling stays. */
function distinctTerms(terms: string[]) {
  const seen = new Set<string>();
  return terms.filter((term) => {
    const key = term.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Words → FTS5 expression: each as a prefix; `all`: all must occur (in FTS5 a space means AND), `any`: one is enough. */
const ftsQuery = (terms: string[], match: SearchMatch) =>
  terms.map(phrase).join(match === "any" ? " OR " : " ");

/**
 * Rank of the status for `approved`: approved, in review, draft, rejected. Sets have no status and rank like drafts, as
 * do assets without a version.
 */
const STATUS_RANK = sql`CASE WHEN a.kind = 'asset'
  THEN CASE v.status WHEN 'approved' THEN 0 WHEN 'review' THEN 1 WHEN 'rejected' THEN 3 ELSE 2 END
  ELSE 2 END`;

const encodeCursor = (value: unknown, id: string) =>
  Buffer.from(JSON.stringify([value, id])).toString("base64url");
function decodeCursor(cursor: string): [number | string, string] {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    // The value is bound as an SQL parameter: an object or `null` there would throw instead of being a bad cursor.
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      (typeof parsed[0] === "number" || typeof parsed[0] === "string") &&
      typeof parsed[1] === "string"
    ) {
      return parsed as [number | string, string];
    }
  } catch {}
  throw new DomainError("invalid", "Invalid cursor");
}

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
/** Hits as `<mark>`; the rest is HTML-escaped and thus safe to embed. */
const toMarkHtml = (s: string) =>
  escapeHtml(s).replaceAll("\u0001", "<mark>").replaceAll("\u0002", "</mark>");

export function searchAssets(db: Conn, f: SearchFilter = {}) {
  const limit = f.limit ?? 50;
  const mode = f.match ?? "all";
  const terms = f.q ? termsOf(f.q) : [];
  if (f.q?.trim() && terms.length === 0) return { items: [] as SearchHit[], nextCursor: undefined };
  // With `any` a repeated word counts once; with `all` the query stays as it was.
  const words = mode === "any" ? distinctTerms(terms) : terms;
  const match = words.length > 0 ? ftsQuery(words, mode) : undefined;
  const sort = f.sort ?? (match ? "relevance" : "created");
  if (sort === "relevance" && !match)
    throw new DomainError("invalid", "Sorting by relevance needs q");
  // The number of matched words per row is needed only for `any` with several words, and only for sorting by relevance.
  // ponytail: 250 words (the maximum at 500 characters) cost about 190 instead of 50 ms; limit the words if needed.
  const counted =
    mode === "any" && words.length > 1 && (sort === "relevance" || sort === "approved");

  // Weights in column order: name, description, tags, prompt, comments.
  const bm25 = sql`bm25(asset_fts, 10.0, 2.0, 5.0, 3.0, 1.0)`;
  // One sort value per hit, so the cursor stays with one value. `bm25` is negative (smaller is better) and open at the
  // top; `scaled` maps it strictly monotonically onto (-1, 0]. `any` subtracts the number of matched words from it
  // (1 to `words.length`): every number has its own interval, more words always come first, within a number `bm25`
  // orders.
  const scaled = sql`1.0 / (1 - ${bm25}) - 1`;
  const byWords = counted ? sql`${scaled} - h.n` : scaled;
  const key = {
    relevance: counted ? byWords : bm25,
    created: sql`a.created_at`,
    // An asset or set without a version takes its place by its own creation date instead of ending up last.
    // Two tables, so no index can order it: SQLite reads all current versions by primary key, 25 ms with 24,550 of them.
    version: sql`coalesce(v.created_at, a.created_at)`,
    updated: sql`a.updated_at`,
    name: sql`a.name COLLATE NOCASE`,
    // Rank before relevance: the rank shifts by more than the width of the relevance, the groups do not overlap. Without
    // a search word the creation date counts instead of relevance (ms; the shift is larger than any timestamp).
    approved: match
      ? sql`${STATUS_RANK} * ${words.length + 1} + ${byWords}`
      : sql`${STATUS_RANK} * 100000000000000 - a.created_at`,
  }[sort];
  const ascending = sort === "relevance" || sort === "name" || sort === "approved";

  const kind = f.kind ?? "asset";
  const where: SQL[] = [kind === "any" ? sql`1 = 1` : sql`a.kind = ${kind}`];
  if (match) where.push(sql`asset_fts MATCH ${match}`);
  const archive = f.archive ?? "active";
  if (archive === "trash") where.push(sql`a.deleted_at IS NOT NULL`);
  else {
    where.push(sql`a.deleted_at IS NULL`);
    if (archive !== "all")
      where.push(
        archive === "active" ? sql`a.archived_at IS NULL` : sql`a.archived_at IS NOT NULL`,
      );
  }
  if (f.project) where.push(sql`a.project_id = ${getProject(db, f.project, f.projectIds).id}`);
  if (f.projectIds) {
    const ids = f.projectIds.map((id) => sql`${id}`);
    where.push(ids.length > 0 ? sql`a.project_id IN (${sql.join(ids, sql`, `)})` : sql`1 = 0`);
  }
  if (f.type) where.push(sql`a.type = ${f.type}`);
  if (f.status && kind !== "candidate_set") {
    where.push(
      kind === "any"
        ? sql`(a.kind = 'asset' AND v.status = ${f.status})`
        : sql`v.status = ${f.status}`,
    );
  }
  if (f.creator) {
    const creator = db
      .select({ id: users.id })
      .from(users)
      .where(or(eq(users.id, f.creator), eq(users.handle, f.creator.toLowerCase())))
      .get();
    // A set has no creator of its own; it is that of the first candidate, as the card shows it (`creatorsOf`).
    const ofSet = (id: string) => sql`EXISTS (SELECT 1 FROM versions fv
      WHERE fv.asset_id = a.id AND fv.number = 1 AND fv.created_by = ${id})`;
    where.push(
      !creator
        ? sql`1 = 0`
        : kind === "candidate_set"
          ? ofSet(creator.id)
          : kind === "any"
            ? sql`((a.kind = 'asset' AND v.created_by = ${creator.id})
                OR (a.kind = 'candidate_set' AND ${ofSet(creator.id)}))`
            : sql`v.created_by = ${creator.id}`,
    );
  }
  if (f.openComments !== undefined) {
    const open = sql`EXISTS (SELECT 1 FROM comments c WHERE c.state = 'open' AND c.asset_id = a.id)`;
    where.push(f.openComments ? open : sql`NOT ${open}`);
  }
  if (f.inGame) {
    const open = sql`EXISTS (SELECT 1 FROM usage u WHERE u.asset_id = a.id AND u.until IS NULL)`;
    const any = sql`EXISTS (SELECT 1 FROM usage u WHERE u.asset_id = a.id)`;
    where.push(sql`a.kind = 'asset'`);
    where.push(
      f.inGame === "in_game"
        ? open
        : f.inGame === "left_game"
          ? sql`${any} AND NOT ${open}`
          : sql`NOT ${any}`,
    );
  }
  if (f.deletionSuggested) where.push(sql`a.deletion_suggested_at IS NOT NULL`);
  if (f.from) where.push(sql`a.created_at >= ${f.from.getTime()}`);
  if (f.to) where.push(sql`a.created_at <= ${f.to.getTime()}`);
  if (f.tag) {
    const tag = normalizeTag(f.tag);
    where.push(sql`EXISTS (SELECT 1 FROM asset_tags at JOIN tags t ON t.id = at.tag_id
      WHERE at.asset_id = a.id AND (t.name = ${tag} OR t.name LIKE ${`${escapeLike(tag)}/%`} ESCAPE '\\'))`);
  }

  // Per word the rows it occurs in (only the IDs, without `bm25`), summed per row.
  const counts = counted
    ? sql`JOIN (SELECT r, count(*) AS n FROM (${sql.join(
        words.map((w) => sql`SELECT rowid AS r FROM asset_fts WHERE asset_fts MATCH ${phrase(w)}`),
        sql` UNION ALL `,
      )}) GROUP BY r) h ON h.r = asset_fts.rowid`
    : sql``;
  const source = match
    ? sql`asset_fts JOIN search_docs d ON d.id = asset_fts.rowid JOIN assets a ON a.id = d.asset_id ${counts}`
    : sql`assets a`;
  const [cursorValue, cursorId] = f.cursor ? decodeCursor(f.cursor) : [];
  const after = !f.cursor
    ? sql`1 = 1`
    : ascending
      ? sql`(sort_value > ${cursorValue} OR (sort_value = ${cursorValue} AND id > ${cursorId}))`
      : sql`(sort_value < ${cursorValue} OR (sort_value = ${cursorValue} AND id < ${cursorId}))`;
  const direction = ascending ? sql`ASC` : sql`DESC`;

  // Sort and page outside, because bm25() is only allowed in the result of the FTS query.
  const rows = db.all<{ id: string; sort_value: number | string }>(sql`
    SELECT id, sort_value FROM (
      SELECT a.id AS id, ${key} AS sort_value
      FROM ${source}
      LEFT JOIN versions v ON v.id = a.current_version_id
      WHERE ${sql.join(where, sql` AND `)}
    )
    WHERE ${after}
    ORDER BY sort_value ${direction}, id ${direction}
    LIMIT ${limit + 1}`);

  const page = rows.slice(0, limit);
  const found = assetsByIds(
    db,
    page.map((r) => r.id),
  );
  const highlights = match
    ? highlightsFor(
        db,
        match,
        page.map((r) => r.id),
      )
    : new Map<string, Highlights>();
  const matchedTerms = match
    ? matchedTermsFor(
        db,
        distinctTerms(terms).slice(0, MATCHED_TERMS_MAX),
        page.map((r) => r.id),
      )
    : new Map<string, MatchedTerms>();
  const thumbnails = thumbnailsOf(
    db,
    page.map((r) => r.id),
  );
  const sheets = spriteSheetsOf(
    db,
    page.map((r) => r.id),
  );
  const versionTimes = currentVersionTimesOf(
    db,
    page.map((r) => r.id),
  );
  // Creators and counters, one query per kind for the whole page: a set has no current version in the domain sense, its
  // creator is that of the first candidate.
  const idsOf = (kind: AssetKind) =>
    page.map((r) => r.id).filter((id) => found.get(id)?.kind === kind);
  const setIds = idsOf("candidate_set");
  const setCreators = setCreatorsOf(db, setIds);
  const setCounts = candidateCountsOf(db, setIds);
  const setChoices = setChoicesOf(db, setIds);
  const assetCreators = currentCreatorsOf(db, idsOf("asset"));
  const items: SearchHit[] = page.flatMap((r) => {
    const asset = found.get(r.id);
    return asset
      ? [
          {
            ...asset,
            highlights: highlights.get(r.id),
            matchedTerms: match ? (matchedTerms.get(r.id) ?? {}) : undefined,
            thumbnailSha256: thumbnails.get(r.id) ?? null,
            currentVersionCreatedAt: versionTimes.get(r.id) ?? null,
            spritesheet: sheets.get(r.id),
            creator:
              (asset.kind === "candidate_set" ? setCreators : assetCreators).get(r.id) ?? null,
            counts: asset.kind === "candidate_set" ? (setCounts.get(r.id) ?? null) : null,
            pick: asset.kind === "candidate_set" ? (setChoices.get(r.id)?.pick ?? null) : null,
            decision: decisionKind(asset),
          },
        ]
      : [];
  });
  const last = page.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last ? encodeCursor(last.sort_value, last.id) : undefined,
  };
}

/** `matchedTerms` checks this many distinct search words, the first of the query; the search itself knows no limit. */
const MATCHED_TERMS_MAX = 32;

/**
 * Which of the search words matched in which field, only for the hits of the current page. One query per word, answered
 * by FTS5 itself (word start, case and accents as in the search).
 * ponytail: one query with the markers from `highlight()` would need a single pass, but would have to rebuild the
 * tokenizer in code; only worth it once pages with many words cost noticeably (`MATCHED_TERMS_MAX`).
 */
function matchedTermsFor(db: Conn, terms: string[], ids: string[]) {
  const result = new Map<string, MatchedTerms>();
  if (ids.length === 0) return result;
  const inPage = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  for (const term of terms) {
    // Column indices as in migration 0008: name, description, tags, prompt, comments.
    const rows = db.all<{ id: string } & Record<(typeof HIGHLIGHT_FIELDS)[number], number>>(sql`
      SELECT d.asset_id AS id,
        instr(highlight(asset_fts, 0, char(1), char(2)), char(1)) > 0 AS name,
        instr(highlight(asset_fts, 1, char(1), char(2)), char(1)) > 0 AS description,
        instr(highlight(asset_fts, 2, char(1), char(2)), char(1)) > 0 AS tags,
        instr(highlight(asset_fts, 3, char(1), char(2)), char(1)) > 0 AS prompt,
        instr(highlight(asset_fts, 4, char(1), char(2)), char(1)) > 0 AS comments
      FROM asset_fts JOIN search_docs d ON d.id = asset_fts.rowid
      WHERE asset_fts MATCH ${phrase(term)} AND d.asset_id IN (${inPage})`);
    for (const row of rows) {
      const found = result.get(row.id) ?? {};
      for (const field of HIGHLIGHT_FIELDS) {
        if (row[field]) found[field] = [...(found[field] ?? []), term];
      }
      result.set(row.id, found);
    }
  }
  return result;
}

/** Computes highlights only for the hits of the current page. */
function highlightsFor(db: Conn, match: string, ids: string[]) {
  const result = new Map<string, Highlights>();
  if (ids.length === 0) return result;
  // Column indices as in migration 0008: name, description, tags, prompt, comments.
  const rows = db.all<{ id: string } & Record<(typeof HIGHLIGHT_FIELDS)[number], string>>(sql`
    SELECT d.asset_id AS id,
      highlight(asset_fts, 0, char(1), char(2)) AS name,
      snippet(asset_fts, 1, char(1), char(2), '…', 16) AS description,
      highlight(asset_fts, 2, char(1), char(2)) AS tags,
      snippet(asset_fts, 3, char(1), char(2), '…', 16) AS prompt,
      snippet(asset_fts, 4, char(1), char(2), '…', 16) AS comments
    FROM asset_fts JOIN search_docs d ON d.id = asset_fts.rowid
    WHERE asset_fts MATCH ${match} AND d.asset_id IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})`);
  for (const row of rows) {
    const h: Highlights = {};
    for (const field of HIGHLIGHT_FIELDS) {
      if (row[field]?.includes("\u0001")) h[field] = toMarkHtml(row[field]);
    }
    result.set(row.id, h);
  }
  return result;
}
