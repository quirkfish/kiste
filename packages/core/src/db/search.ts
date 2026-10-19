// Tags und Volltextsuche (F-40–F-43) mit SQLite FTS5.
// Die exportierten Funktionen sind die Schnittstelle; eine Postgres-Variante (P2) ersetzt nur dieses Modul.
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
  DomainError,
  newId,
  normalizeTag,
  type SearchSort,
  type VersionStatus,
} from "../index.ts";
import {
  type ArchiveFilter,
  type Asset,
  assetsByIds,
  getAsset,
  getProject,
  thumbnailsOf,
  touchAsset,
} from "./catalog.ts";
import type { Conn } from "./index.ts";
import { assets, assetTags, searchDocs, tags, users, versions } from "./schema.ts";

// ---------------------------------------------------------------- Tags

/** Ersetzt die Tags eines Assets; eine Änderung zählt als Aktivität. */
export function setAssetTags(db: Conn, assetId: string, names: string[]): Asset {
  const asset = getAsset(db, assetId);
  const normalized = [...new Set(names.map(normalizeTag))];
  const changed =
    normalized.length !== asset.tags.length ||
    normalized.some((name) => !asset.tags.includes(name));
  if (!changed) return asset;
  db.transaction((tx) => {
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

/** Tags je Asset, alphabetisch. */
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

/** `%`, `_` und `\\` für `LIKE … ESCAPE '\\'` maskieren. */
export const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Vorschläge beim Tippen: Tags mit Präfix, nach Häufigkeit unter aktiven Assets (ohne Kandidaten-Sets). `projectIds`
 * zählt nur Assets dieser Projekte (erlaubte Projekte eines Tokens, ADR 0008); Tags, die es nur anderswo gibt, fehlen.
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

// ---------------------------------------------------------------- Volltextindex

/**
 * Eine Quelle für Einzel- und Gesamt-Indizierung. Prompt der aktuellen Version (`versions.search_prompt`, aus
 * Auto-Metadaten und Herkunft), bei Kandidaten-Sets die Prompts aller Kandidaten (gleiche nur einmal, ein Lauf hat oft
 * nur einen); Kommentare aller Versionen (auch erledigte und Antworten). Die Metadaten selbst liest der Index nicht: Sie
 * tragen bei ComfyUI-Bildern den ganzen Workflow (`auto.raw`).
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
 * Ändern Kandidaten (`versionId`, Prompt vorher und nachher, wie in `versions.search_prompt`) den Index ihres Sets? Dort
 * stehen die verschiedenen Prompts aller Kandidaten (`indexRows`); er ändert sich nur, wenn ein Prompt dazukommt, den
 * kein anderer Kandidat hat, oder einer wegfällt, den sonst keiner mehr hat. Ein Lauf mit einem Prompt und 100 Seeds
 * indiziert so einmal statt 100-mal. Liest nur `search_prompt` über den Index `versions_asset_prompt`.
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

/** Asset neu indizieren; nach Änderungen an Name, Beschreibung, Tags, Kommentaren oder aktueller Version. */
export function indexAsset(db: Conn, assetId: string) {
  db.insert(searchDocs).values({ assetId }).onConflictDoNothing().run();
  db.run(
    sql`DELETE FROM asset_fts WHERE rowid = (SELECT id FROM search_docs WHERE asset_id = ${assetId})`,
  );
  db.run(indexRows(sql`a.id = ${assetId}`));
}

/** Gesamten Index neu aufbauen, z. B. nach einer Migration oder einem Import. */
export function rebuildSearchIndex(db: Conn) {
  db.transaction((tx) => {
    tx.run(sql`INSERT OR IGNORE INTO search_docs (asset_id) SELECT id FROM assets`);
    tx.run(sql`DELETE FROM asset_fts`);
    tx.run(indexRows(sql`1 = 1`));
  });
}

/**
 * Baut den Index auf, wenn er nicht zu den Assets passt, z. B. nach dem Update auf diese Version. Migrationen, die
 * `asset_fts` neu anlegen (FTS5 kennt kein ALTER), hinterlassen eine leere Tabelle und lösen so den Neuaufbau aus.
 */
export function ensureSearchIndex(db: Conn) {
  const counts = db.get<{ assets: number; indexed: number }>(
    sql`SELECT (SELECT count(*) FROM assets) AS assets, (SELECT count(*) FROM asset_fts) AS indexed`,
  );
  if (counts && counts.assets !== counts.indexed) rebuildSearchIndex(db);
}

// ---------------------------------------------------------------- Suche

export type SearchFilter = {
  q?: string;
  /** Standard `asset`; `candidate_set` sucht nur Kandidaten-Sets (ADR 0006). */
  kind?: AssetKind;
  project?: string;
  /**
   * Nur Assets dieser Projekte (erlaubte Projekte eines Tokens, ADR 0008); nicht Teil der API. Ein anderes `project`
   * gilt als nicht gefunden.
   */
  projectIds?: readonly string[];
  type?: AssetType;
  /** Status der aktuellen Version; bei `kind = candidate_set` ohne Wirkung (ADR 0006: Status hat für Sets keine Bedeutung). */
  status?: VersionStatus;
  /** Trifft auch Unter-Tags: `stil` findet `stil/lowpoly`. */
  tag?: string;
  /**
   * Ersteller der aktuellen Version: Benutzer-ID oder Handle; ein unbekannter Benutzer trifft nichts. Bei
   * `kind = candidate_set` der Ersteller des Sets, also des ersten Kandidaten (wie `CandidateSet.creator`).
   */
  creator?: string;
  /** true: nur Assets mit offenen Kommentaren; false: nur ohne. */
  openComments?: boolean;
  /** Angelegt ab bzw. bis (einschließlich). */
  from?: Date;
  to?: Date;
  sort?: SearchSort;
  archive?: ArchiveFilter;
  cursor?: string;
  limit?: number;
};

const HIGHLIGHT_FIELDS = ["name", "description", "tags", "prompt", "comments"] as const;
export type Highlights = Partial<Record<(typeof HIGHLIGHT_FIELDS)[number], string>>;
export type SearchHit = Asset & {
  highlights?: Highlights;
  /** SHA-256 des Thumbnails der aktuellen Version (`LIST_THUMBNAIL_KIND`); `null`, solange keins vorliegt. */
  thumbnailSha256: string | null;
};

/** Freitext → FTS5-Ausdruck: jedes Wort als Präfix, alle müssen vorkommen. Keine Operatoren von außen. */
function ftsQuery(q: string): string | undefined {
  const terms = q.normalize("NFKC").match(/[\p{L}\p{N}_]+/gu) ?? [];
  return terms.length > 0 ? terms.map((t) => `"${t}"*`).join(" ") : undefined;
}

const encodeCursor = (value: unknown, id: string) =>
  Buffer.from(JSON.stringify([value, id])).toString("base64url");
function decodeCursor(cursor: string): [number | string, string] {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[1] === "string") {
      return parsed as [number | string, string];
    }
  } catch {}
  throw new DomainError("invalid", "Ungültiger Cursor");
}

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
/** Treffer als `<mark>`; der Rest ist HTML-escaped und damit sicher einzubetten. */
const toMarkHtml = (s: string) =>
  escapeHtml(s).replaceAll("\u0001", "<mark>").replaceAll("\u0002", "</mark>");

export function searchAssets(db: Conn, f: SearchFilter = {}) {
  const limit = f.limit ?? 50;
  const match = f.q ? ftsQuery(f.q) : undefined;
  if (f.q?.trim() && !match) return { items: [] as SearchHit[], nextCursor: undefined };
  const sort = f.sort ?? (match ? "relevance" : "created");
  if (sort === "relevance" && !match)
    throw new DomainError("invalid", "Sortierung nach Relevanz braucht q");

  const key = {
    // Gewichte in Spaltenreihenfolge: name, description, tags, prompt, comments.
    relevance: sql`bm25(asset_fts, 10.0, 2.0, 5.0, 3.0, 1.0)`,
    created: sql`a.created_at`,
    updated: sql`a.updated_at`,
    name: sql`a.name COLLATE NOCASE`,
  }[sort];
  const ascending = sort === "relevance" || sort === "name";

  const kind = f.kind ?? "asset";
  const where: SQL[] = [sql`a.kind = ${kind}`];
  if (match) where.push(sql`asset_fts MATCH ${match}`);
  const archive = f.archive ?? "active";
  if (archive !== "all")
    where.push(archive === "active" ? sql`a.archived_at IS NULL` : sql`a.archived_at IS NOT NULL`);
  if (f.project) where.push(sql`a.project_id = ${getProject(db, f.project, f.projectIds).id}`);
  if (f.projectIds) {
    const ids = f.projectIds.map((id) => sql`${id}`);
    where.push(ids.length > 0 ? sql`a.project_id IN (${sql.join(ids, sql`, `)})` : sql`1 = 0`);
  }
  if (f.type) where.push(sql`a.type = ${f.type}`);
  if (f.status && kind === "asset") where.push(sql`v.status = ${f.status}`);
  if (f.creator) {
    const creator = db
      .select({ id: users.id })
      .from(users)
      .where(or(eq(users.id, f.creator), eq(users.handle, f.creator.toLowerCase())))
      .get();
    // Ein Set hat keinen eigenen Ersteller; es ist der des ersten Kandidaten, wie ihn die Karte zeigt (`creatorsOf`).
    where.push(
      !creator
        ? sql`1 = 0`
        : kind === "candidate_set"
          ? sql`EXISTS (SELECT 1 FROM versions fv
              WHERE fv.asset_id = a.id AND fv.number = 1 AND fv.created_by = ${creator.id})`
          : sql`v.created_by = ${creator.id}`,
    );
  }
  if (f.openComments !== undefined) {
    const open = sql`EXISTS (SELECT 1 FROM comments c WHERE c.state = 'open' AND c.asset_id = a.id)`;
    where.push(f.openComments ? open : sql`NOT ${open}`);
  }
  if (f.from) where.push(sql`a.created_at >= ${f.from.getTime()}`);
  if (f.to) where.push(sql`a.created_at <= ${f.to.getTime()}`);
  if (f.tag) {
    const tag = normalizeTag(f.tag);
    where.push(sql`EXISTS (SELECT 1 FROM asset_tags at JOIN tags t ON t.id = at.tag_id
      WHERE at.asset_id = a.id AND (t.name = ${tag} OR t.name LIKE ${`${escapeLike(tag)}/%`} ESCAPE '\\'))`);
  }

  const source = match
    ? sql`asset_fts JOIN search_docs d ON d.id = asset_fts.rowid JOIN assets a ON a.id = d.asset_id`
    : sql`assets a`;
  const [cursorValue, cursorId] = f.cursor ? decodeCursor(f.cursor) : [];
  const after = !f.cursor
    ? sql`1 = 1`
    : ascending
      ? sql`(sort_value > ${cursorValue} OR (sort_value = ${cursorValue} AND id > ${cursorId}))`
      : sql`(sort_value < ${cursorValue} OR (sort_value = ${cursorValue} AND id < ${cursorId}))`;
  const direction = ascending ? sql`ASC` : sql`DESC`;

  // Außen sortieren und blättern, weil bm25() nur im Ergebnis der FTS-Abfrage erlaubt ist.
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
  const thumbnails = thumbnailsOf(
    db,
    page.map((r) => r.id),
  );
  const items: SearchHit[] = page.flatMap((r) => {
    const asset = found.get(r.id);
    return asset
      ? [
          {
            ...asset,
            highlights: highlights.get(r.id),
            thumbnailSha256: thumbnails.get(r.id) ?? null,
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

/** Hervorhebungen nur für die Treffer der aktuellen Seite berechnen. */
function highlightsFor(db: Conn, match: string, ids: string[]) {
  const result = new Map<string, Highlights>();
  if (ids.length === 0) return result;
  // Spaltenindizes wie in Migration 0008: name, description, tags, prompt, comments.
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
