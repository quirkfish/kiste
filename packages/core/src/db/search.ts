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

/** Höchstens `AUDIT_TAGS_MAX` Tags mit je höchstens `AUDIT_TAG_MAX_LENGTH` Zeichen für `asset.tags_changed`. */
const auditTags = (names: string[]) =>
  names.slice(0, AUDIT_TAGS_MAX).map((name) => [...name].slice(0, AUDIT_TAG_MAX_LENGTH).join(""));

/**
 * Ersetzt die Tags eines Assets; eine Änderung zählt als Aktivität. `audit`: `asset.tags_changed` mit hinzugefügten und
 * entfernten Tags (Listen gekürzt, die Zähler nennen alle); dieselben Tags schreiben nichts.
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
  /**
   * Standard `all`: Alle Wörter müssen vorkommen. `any`: Es genügt eines; bei den Sortierungen `relevance` und
   * `approved` stehen Treffer mit mehr getroffenen Wörtern vorn, bei gleicher Zahl entscheidet `bm25`. Wirkt nur mit
   * `q`.
   */
  match?: SearchMatch;
  /**
   * Standard `asset`; `candidate_set` sucht nur Kandidaten-Sets (ADR 0006), `any` beides in einer Liste. Der Status
   * betrifft nur Assets: Ein Set zählt beim Rang von `approved` wie ein Entwurf, ein Statusfilter schließt Sets aus.
   */
  kind?: SearchKind;
  project?: string;
  /**
   * Nur Assets dieser Projekte (erlaubte Projekte eines Tokens, ADR 0008); nicht Teil der API. Ein anderes `project`
   * gilt als nicht gefunden.
   */
  projectIds?: readonly string[];
  type?: AssetType;
  /**
   * Status der aktuellen Version; bei `kind = candidate_set` ohne Wirkung (ADR 0006: Status hat für Sets keine
   * Bedeutung), bei `kind = any` trifft er nur Assets.
   */
  status?: VersionStatus;
  /** Trifft auch Unter-Tags: `stil` findet `stil/lowpoly`. */
  tag?: string;
  /**
   * Ersteller der aktuellen Version: Benutzer-ID oder Handle; ein unbekannter Benutzer trifft nichts. Bei Sets
   * (`kind = candidate_set` oder `any`) der Ersteller des Sets, also des ersten Kandidaten (wie `CandidateSet.creator`).
   */
  creator?: string;
  /** true: nur Assets mit offenen Kommentaren; false: nur ohne. */
  openComments?: boolean;
  /** „Im Spiel“ (ADR 0023); trifft nur Assets, nie Kandidaten-Sets. */
  inGame?: UsageState;
  /** true: nur Assets mit Löschvorschlag (ADR 0024). */
  deletionSuggested?: boolean;
  /** Angelegt ab bzw. bis (einschließlich). */
  from?: Date;
  to?: Date;
  sort?: SearchSort;
  archive?: ArchiveFilter;
  cursor?: string;
  limit?: number;
};

/** Felder des Volltextindex in Spaltenreihenfolge (Migration 0008). */
const HIGHLIGHT_FIELDS = ["name", "description", "tags", "prompt", "comments"] as const;
export type Highlights = Partial<Record<(typeof HIGHLIGHT_FIELDS)[number], string>>;
/** Suchwörter, die in einem Feld getroffen haben, so geschrieben wie in der Anfrage und in deren Reihenfolge. */
export type MatchedTerms = Partial<Record<(typeof HIGHLIGHT_FIELDS)[number], string[]>>;
export type SearchHit = Asset & {
  highlights?: Highlights;
  matchedTerms?: MatchedTerms;
  /** SHA-256 des Thumbnails der aktuellen Version (`LIST_THUMBNAIL_KIND`); `null`, solange keins vorliegt. */
  thumbnailSha256: string | null;
  /** Das Raster der aktuellen Version, wenn sie ein (gültiges) `metadata.spritesheet` hat; sonst fehlt es. */
  spritesheet?: SpriteSheet;
  /**
   * Ersteller der aktuellen Version, bei Sets der des ersten Kandidaten (wie `CandidateSet.creator`); `null` ohne Version
   * bzw. Kandidaten oder wenn sie ohne Benutzer entstand (Admin-Token).
   */
  creator: UserRef | null;
  /** Nur bei Kandidaten-Sets: Anzahl der Kandidaten und der behaltenen (wie `CandidateSet.counts`), sonst `null`. */
  counts: CandidateCounts | null;
  /** Nur bei Kandidaten-Sets: Nummer der Wahl (ADR 0020, wie `CandidateSet.pick`); `null` ohne Wahl und bei Assets. */
  pick: number | null;
  /**
   * Nur bei Kandidaten-Sets: die Art der Entscheidung (wie `CandidateSet.decision.kind`); `null` ohne Entscheidung und bei
   * Assets. Bei `none` ist die Version der Wahl verworfen.
   */
  decision: SetDecisionKind | null;
};

/** Die Art der Entscheidung eines Sets (wie `toSetDecision`), sonst `null`. */
const decisionKind = (asset: Asset): SetDecisionKind | null =>
  asset.kind !== "candidate_set" || asset.setOutcomeAt === null ? null : asset.setOutcome;

/** Wörter einer Anfrage: Buchstaben, Ziffern und `_`. Operatoren von außen gibt es nicht, auch `OR` ist ein Wort. */
const termsOf = (q: string) => q.normalize("NFKC").match(/[\p{L}\p{N}_]+/gu) ?? [];

const phrase = (term: string) => `"${term}"*`;

/** Jedes Wort einmal, ohne Rücksicht auf Groß- und Kleinschreibung; die erste Schreibweise bleibt. */
function distinctTerms(terms: string[]) {
  const seen = new Set<string>();
  return terms.filter((term) => {
    const key = term.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Wörter → FTS5-Ausdruck: jedes als Präfix; `all`: alle müssen vorkommen (in FTS5 heißt ein Leerzeichen UND), `any`: eines genügt. */
const ftsQuery = (terms: string[], match: SearchMatch) =>
  terms.map(phrase).join(match === "any" ? " OR " : " ");

/**
 * Rang des Status für `approved`: freigegeben, in Prüfung, Entwurf, verworfen. Sets haben keinen Status und zählen wie
 * Entwürfe, ebenso Assets ohne Version.
 */
const STATUS_RANK = sql`CASE WHEN a.kind = 'asset'
  THEN CASE v.status WHEN 'approved' THEN 0 WHEN 'review' THEN 1 WHEN 'rejected' THEN 3 ELSE 2 END
  ELSE 2 END`;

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
  const mode = f.match ?? "all";
  const terms = f.q ? termsOf(f.q) : [];
  if (f.q?.trim() && terms.length === 0) return { items: [] as SearchHit[], nextCursor: undefined };
  // Bei `any` zählt ein wiederholtes Wort einmal; bei `all` bleibt die Anfrage, wie sie war.
  const words = mode === "any" ? distinctTerms(terms) : terms;
  const match = words.length > 0 ? ftsQuery(words, mode) : undefined;
  const sort = f.sort ?? (match ? "relevance" : "created");
  if (sort === "relevance" && !match)
    throw new DomainError("invalid", "Sortierung nach Relevanz braucht q");
  // Die Zahl der getroffenen Wörter je Zeile braucht nur `any` mit mehreren Wörtern, und nur zum Sortieren nach Relevanz.
  // ponytail: 250 Wörter (das Maximum bei 500 Zeichen) kosten damit rund 190 statt 50 ms; bei Bedarf die Wörter begrenzen.
  const counted =
    mode === "any" && words.length > 1 && (sort === "relevance" || sort === "approved");

  // Gewichte in Spaltenreihenfolge: name, description, tags, prompt, comments.
  const bm25 = sql`bm25(asset_fts, 10.0, 2.0, 5.0, 3.0, 1.0)`;
  // Ein Sortierwert je Treffer, damit der Cursor bei einem Wert bleibt. `bm25` ist negativ (kleiner ist besser) und nach
  // oben offen; `scaled` bildet es streng monoton auf (-1, 0] ab. `any` zieht davon die Zahl der getroffenen Wörter ab
  // (1 bis `words.length`): Jede Zahl hat ihr eigenes Intervall, mehr Wörter stehen immer vorn, innerhalb einer Zahl
  // ordnet `bm25`.
  const scaled = sql`1.0 / (1 - ${bm25}) - 1`;
  const byWords = counted ? sql`${scaled} - h.n` : scaled;
  const key = {
    relevance: counted ? byWords : bm25,
    created: sql`a.created_at`,
    updated: sql`a.updated_at`,
    name: sql`a.name COLLATE NOCASE`,
    // Rang vor Relevanz: Der Rang verschiebt um mehr als die Breite der Relevanz, die Gruppen überlappen nicht. Ohne
    // Suchwort zählt statt der Relevanz das Anlegedatum (ms, die Verschiebung ist größer als jeder Zeitstempel).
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
    // Ein Set hat keinen eigenen Ersteller; es ist der des ersten Kandidaten, wie ihn die Karte zeigt (`creatorsOf`).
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

  // Je Wort die Zeilen, in denen es vorkommt (nur die IDs, ohne `bm25`), zusammengezählt je Zeile.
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
  // Ersteller und Zähler, je Art eine Abfrage für die ganze Seite: Ein Set hat keine fachlich aktuelle Version, sein
  // Ersteller ist der des ersten Kandidaten.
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

/** So viele verschiedene Suchwörter prüft `matchedTerms`, die ersten der Anfrage; die Suche selbst kennt keine Grenze. */
const MATCHED_TERMS_MAX = 32;

/**
 * Welche der Suchwörter in welchem Feld getroffen haben, nur für die Treffer der aktuellen Seite. Je Wort eine Abfrage,
 * die FTS5 selbst beantwortet (Wortanfang, Groß-/Kleinschreibung und Akzente wie bei der Suche).
 * ponytail: eine Abfrage mit den Markierungen aus `highlight()` käme mit einem Durchlauf aus, müsste aber den Tokenizer
 * im Code nachbauen; lohnt sich erst, wenn Seiten mit vielen Wörtern spürbar kosten (`MATCHED_TERMS_MAX`).
 */
function matchedTermsFor(db: Conn, terms: string[], ids: string[]) {
  const result = new Map<string, MatchedTerms>();
  if (ids.length === 0) return result;
  const inPage = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  for (const term of terms) {
    // Spaltenindizes wie in Migration 0008: name, description, tags, prompt, comments.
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
