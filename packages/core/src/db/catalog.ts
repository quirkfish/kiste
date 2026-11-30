// Projekte, Assets, Blobs und Versionen.
// ponytail: synchron, weil better-sqlite3 nur synchrone Transaktionen kennt; für Postgres (P2) async machen.
import { isDeepStrictEqual } from "node:util";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  or,
  sql,
} from "drizzle-orm";
import { checkChecks } from "../checks-schema.ts";
import {
  type AssetKind,
  type AssetType,
  type AuditContext,
  DomainError,
  deriveAssetType,
  LIST_THUMBNAIL_KIND,
  newId,
  nextProjectColor,
  normalizeMime,
  type ProjectColor,
  slugify,
  type VersionStatus,
} from "../index.ts";
import type { ModelOrientation } from "../model-orientation.ts";
import { checkModelOrientation, parseModelOrientation } from "../model-orientation-schema.ts";
import type { SpriteSheet } from "../spritesheet.ts";
import { checkMetadata, parseSpriteSheet, SpriteSheetSchema } from "../spritesheet-schema.ts";
import { assetTarget, projectTarget, recordAudit, versionTarget } from "./audit.ts";
import { openCommentsOf } from "./comments.ts";
import type { Conn } from "./index.ts";
import {
  assets,
  blobs,
  candidates,
  comments,
  projects,
  renditions,
  versionFiles,
  versions,
} from "./schema.ts";
import { indexAsset, setAssetTags, setPromptsChanged, tagsOf } from "./search.ts";
import { type AssetUsage, usageOf } from "./usage.ts";
import { type UserRef, userRefLookup } from "./users.ts";

/** Erster freier Slug: `base`, `base-2`, `base-3`, … */
function freeSlug(base: string, taken: (slug: string) => boolean): string {
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!taken(slug)) return slug;
  }
}

function checkSlug(slug: string, taken: boolean) {
  if (slugify(slug) !== slug) throw new DomainError("invalid", `Ungültiger Slug „${slug}“`);
  if (taken) throw new DomainError("conflict", `Slug „${slug}“ ist bereits vergeben`);
}

/**
 * Archiv-Filter für Listen: nur aktive, nur archivierte oder alle. `trash` (nur Assets, ADR 0024): der Papierkorb;
 * Assets darin sind auch archiviert, erscheinen aber weder unter `archived` noch unter `all`.
 */
export type ArchiveFilter = "active" | "archived" | "all" | "trash";

function archiveCondition(
  column: typeof projects.archivedAt | typeof assets.archivedAt,
  filter: ArchiveFilter,
) {
  if (filter === "active") return isNull(column);
  if (filter === "archived") return isNotNull(column);
  return undefined;
}

/** Wie `archiveCondition` für Assets, mit dem Papierkorb (ADR 0024). */
function assetArchiveCondition(filter: ArchiveFilter) {
  if (filter === "trash") return isNotNull(assets.deletedAt);
  return and(archiveCondition(assets.archivedAt, filter), isNull(assets.deletedAt));
}

// ---------------------------------------------------------------- Projekte

export type Project = typeof projects.$inferSelect;

/** Vergeben ist ein Slug, den ein Projekt trägt oder der die ID eines Projekts ist: Ein Projekt gilt eindeutig. */
const projectSlugTaken = (db: Conn, slug: string) =>
  db
    .select({ id: projects.id })
    .from(projects)
    .where(or(eq(projects.slug, slug), eq(projects.id, slug)))
    .get() !== undefined;

/**
 * Projekt per ID oder Slug, die ID zuerst (ADR 0016): Glich ein Slug früher der ID eines anderen Projekts, träfen
 * `authorize` und Handler sonst verschiedene Projekte.
 */
const findProject = (db: Conn, idOrSlug: string) =>
  db.select().from(projects).where(eq(projects.id, idOrSlug)).get() ??
  db.select().from(projects).where(eq(projects.slug, idOrSlug)).get();

/**
 * Was gilt, wenn der Slug eines neuen Projekts schon vergeben ist: `suffix` (Web-UI) nimmt für einen Slug aus dem Namen
 * den ersten freien mit angehängter Zahl (`space-boys-2`), ein angegebener ergibt 409 `conflict`. `fail` (Agenten,
 * ADR 0020) ergibt für beide 409 `slug_taken` mit dem vorhandenen Projekt in `details.project` (`id`, `slug`, `name`):
 * So erkennt ein Agent in einer neuen Sitzung, dass es das Projekt schon gibt.
 */
export type TakenSlug = "suffix" | "fail";

/**
 * `color`: ohne Angabe die nächste freie Farbe der Palette (`nextProjectColor`) über alle Projekte, auch archivierte
 * (ADR 0029). `audit`: Kontext des Handelnden; dann steht `project.created` im Audit-Log, in derselben Transaktion.
 * `takenSlug`: siehe `TakenSlug`, Standard `suffix`.
 */
export function createProject(
  db: Conn,
  input: { name: string; slug?: string; description?: string; color?: ProjectColor },
  audit?: AuditContext,
  options: { takenSlug?: TakenSlug } = {},
) {
  return db.transaction((tx) => {
    const wanted = input.slug ?? slugify(input.name);
    // Das Projekt, das der Slug als Referenz träfe (eine ID zuerst, wie `getProject`): damit arbeitet der Agent weiter.
    const existing = options.takenSlug === "fail" ? findProject(tx, wanted) : undefined;
    if (existing) {
      throw new DomainError(
        "conflict",
        `Slug „${wanted}“ ist bereits vergeben: Projekt „${existing.name}“ (${existing.slug})`,
        "slug_taken",
        { project: { id: existing.id, slug: existing.slug, name: existing.name } },
      );
    }
    const slug = input.slug ?? freeSlug(wanted, (s) => projectSlugTaken(tx, s));
    if (input.slug) checkSlug(slug, projectSlugTaken(tx, slug));
    const color =
      input.color ??
      nextProjectColor(
        tx
          .select({ color: projects.color })
          .from(projects)
          .all()
          .map((p) => p.color),
      );
    const project = tx
      .insert(projects)
      .values({ id: newId(), slug, name: input.name, description: input.description ?? "", color })
      .returning()
      .get();
    recordAudit(tx, audit, () => ({
      action: "project.created",
      ...projectTarget(tx, project.id),
      details: { name: project.name, slug: project.slug },
    }));
    return project;
  });
}

/**
 * Projekt per ID oder Slug (eine ID gewinnt). Mit `allowed` (erlaubte Projekt-IDs eines beschränkten Tokens, ADR 0008)
 * gilt ein anderes Projekt als nicht gefunden, mit derselben Meldung, damit nichts über fremde Projekte durchsickert.
 */
export function getProject(db: Conn, idOrSlug: string, allowed?: readonly string[]): Project {
  const project = findProject(db, idOrSlug);
  if (!project || (allowed && !allowed.includes(project.id))) {
    throw new DomainError("not_found", "Projekt nicht gefunden");
  }
  return project;
}

/** Projekte nach Name; `ids` beschränkt auf diese (erlaubte Projekte eines Tokens). */
export function listProjects(
  db: Conn,
  filter: { archive?: ArchiveFilter; ids?: readonly string[] } = {},
): Project[] {
  return db
    .select()
    .from(projects)
    .where(
      and(
        archiveCondition(projects.archivedAt, filter.archive ?? "active"),
        filter.ids ? inArray(projects.id, [...filter.ids]) : undefined,
      ),
    )
    .orderBy(projects.name)
    .all();
}

/** Worauf eine Route verweist: Projekt (ID oder Slug), Asset, Kandidaten-Set oder Kommentar. */
export type ProjectBound = "project" | "asset" | "candidate_set" | "comment";

/**
 * ID des Projekts, zu dem das Objekt gehört, oder `undefined`, wenn es das Objekt nicht gibt. Grundlage der
 * Projektbeschränkung von Tokens (ADR 0008); ein Kandidaten-Set ist nur ein Asset der Art `candidate_set`.
 */
export function owningProjectId(db: Conn, kind: ProjectBound, id: string): string | undefined {
  if (kind === "project") return findProject(db, id)?.id;
  if (kind === "comment") {
    return db
      .select({ projectId: assets.projectId })
      .from(comments)
      .innerJoin(assets, eq(assets.id, comments.assetId))
      .where(eq(comments.id, id))
      .get()?.projectId;
  }
  return db
    .select({ projectId: assets.projectId })
    .from(assets)
    .where(
      and(
        eq(assets.id, id),
        kind === "candidate_set" ? eq(assets.kind, "candidate_set") : undefined,
      ),
    )
    .get()?.projectId;
}

/** Name, Slug, Typ bzw. Farbe als `{ from, to }`, nur die Felder aus `keys`, deren Wert sich ändert. */
function changedFields<T, K extends keyof T>(before: T, patch: Partial<T>, keys: readonly K[]) {
  const changed: { [P in K]?: { from: T[P]; to: T[P] } } = {};
  for (const key of keys) {
    const to = patch[key];
    if (to !== undefined && to !== before[key])
      changed[key] = { from: before[key], to: to as T[K] };
  }
  return changed;
}

/** Ob `patch` die Beschreibung ändert; im Audit-Log steht dann nur `description: true`, nie der Text. */
const descriptionChanged = (before: { description: string }, patch: { description?: string }) =>
  patch.description !== undefined && patch.description !== before.description;

/**
 * Ändert Name, Slug, Beschreibung oder Farbe. `audit`: `project.updated` mit den geänderten Feldern; ändert sich kein
 * Wert, steht nichts im Audit-Log.
 */
export function updateProject(
  db: Conn,
  idOrSlug: string,
  patch: { name?: string; slug?: string; description?: string; color?: ProjectColor },
  audit?: AuditContext,
): Project {
  return db.transaction((tx) => {
    const project = getProject(tx, idOrSlug);
    if (patch.slug !== undefined && patch.slug !== project.slug) {
      checkSlug(patch.slug, projectSlugTaken(tx, patch.slug));
    }
    if (Object.keys(patch).length === 0) return project;
    const updated = tx
      .update(projects)
      .set(patch)
      .where(eq(projects.id, project.id))
      .returning()
      .get();
    const changed = changedFields(project, patch, ["name", "slug", "color"] as const);
    const description = descriptionChanged(project, patch);
    if (Object.keys(changed).length > 0 || description) {
      recordAudit(tx, audit, () => ({
        action: "project.updated",
        ...projectTarget(tx, project.id),
        details: { ...changed, ...(description ? { description: true as const } : {}) },
      }));
    }
    return updated;
  });
}

/**
 * Archiviert ein Projekt oder holt es zurück; `archived_at` wird bei jedem Aufruf neu gesetzt. `audit`:
 * `project.archived` bzw. `project.unarchived`, nur bei einem Wechsel des Zustands.
 */
export function setProjectArchived(
  db: Conn,
  idOrSlug: string,
  archived: boolean,
  audit?: AuditContext,
): Project {
  return db.transaction((tx) => {
    const project = getProject(tx, idOrSlug);
    const updated = tx
      .update(projects)
      .set({ archivedAt: archived ? new Date() : null })
      .where(eq(projects.id, project.id))
      .returning()
      .get();
    if ((project.archivedAt !== null) !== archived) {
      recordAudit(tx, audit, () => ({
        action: archived ? "project.archived" : "project.unarchived",
        ...projectTarget(tx, project.id),
        details: {},
      }));
    }
    return updated;
  });
}

// ---------------------------------------------------------------- Assets

const assetSlugTaken = (db: Conn, projectId: string, slug: string) =>
  db
    .select({ id: assets.id })
    .from(assets)
    .where(and(eq(assets.projectId, projectId), eq(assets.slug, slug)))
    .get() !== undefined;

/** Asset mit Projekt-Slug und Status/Nummer der aktuellen Version. */
const assetSelect = (db: Conn) =>
  db
    .select({
      ...getTableColumns(assets),
      projectSlug: projects.slug,
      status: versions.status,
      currentVersion: versions.number,
    })
    .from(assets)
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .leftJoin(versions, eq(versions.id, assets.currentVersionId));

type AssetRow = NonNullable<ReturnType<ReturnType<typeof assetSelect>["get"]>>;
/** Löschvorschlag (ADR 0024): seit wann, von wem (`null` beim Admin-Token) und warum. */
export type DeletionSuggestion = { at: Date; by: UserRef | null; reason: string };
/** „Gebraucht für“ (ADR 0028): Zweck, seit wann, von wem (`null` beim Admin-Token). */
export type Needed = { purpose: string; at: Date; by: UserRef | null };
/**
 * `openComments`: Anzahl offener Wurzelkommentare über alle Versionen; `usage`: „im Spiel“ (ADR 0023);
 * `deletionSuggestion`: `null` ohne Vorschlag; `needed`: `null` ohne „Gebraucht für“.
 */
export type Asset = AssetRow & {
  tags: string[];
  openComments: number;
  usage: AssetUsage;
  deletionSuggestion: DeletionSuggestion | null;
  needed: Needed | null;
};

const NEVER_USED: AssetUsage = { state: "never", versions: [], modified: false };

/** Tags und Kommentarzähler für eine ganze Seite, je eine Abfrage. */
function withDetails(db: Conn, rows: AssetRow[]): Asset[] {
  const ids = rows.map((r) => r.id);
  const tags = tagsOf(db, ids);
  const open = openCommentsOf(db, ids);
  const used = usageOf(db, ids);
  const userOf = userRefLookup(
    db,
    rows.flatMap((r) => [r.deletionSuggestedBy, r.neededBy]),
  );
  return rows.map((r) => ({
    ...r,
    tags: tags.get(r.id) ?? [],
    openComments: open.get(r.id) ?? 0,
    usage: used.get(r.id) ?? NEVER_USED,
    deletionSuggestion: r.deletionSuggestedAt
      ? {
          at: r.deletionSuggestedAt,
          by: userOf(r.deletionSuggestedBy),
          reason: r.deletionSuggestionReason ?? "",
        }
      : null,
    needed:
      r.neededFor !== null && r.neededAt
        ? { purpose: r.neededFor, at: r.neededAt, by: userOf(r.neededBy) }
        : null,
  }));
}

export function getAsset(db: Conn, id: string): Asset {
  const [asset] = withDetails(db, assetSelect(db).where(eq(assets.id, id)).all());
  if (!asset) throw new DomainError("not_found", "Asset nicht gefunden");
  return asset;
}

/** Mehrere Assets per ID, z. B. für Suchtreffer. */
export function assetsByIds(db: Conn, ids: string[]): Map<string, Asset> {
  if (ids.length === 0) return new Map();
  return new Map(
    withDetails(db, assetSelect(db).where(inArray(assets.id, ids)).all()).map((a) => [a.id, a]),
  );
}

/** SHA-256 des Listen-Thumbnails der aktuellen Version je Asset; Assets ohne Thumbnail fehlen. */
export function thumbnailsOf(db: Conn, assetIds: string[]): Map<string, string> {
  if (assetIds.length === 0) return new Map();
  const rows = db
    .select({ assetId: assets.id, sha256: renditions.blobSha256 })
    .from(assets)
    .innerJoin(
      renditions,
      and(
        eq(renditions.versionId, assets.currentVersionId),
        eq(renditions.kind, LIST_THUMBNAIL_KIND),
      ),
    )
    .where(inArray(assets.id, assetIds))
    .all();
  return new Map(rows.map((r) => [r.assetId, r.sha256]));
}

/**
 * Das Raster (`metadata.spritesheet`) der aktuellen Version je Asset, eine Abfrage für alle; wie `thumbnailsOf` über
 * `current_version_id`. Nur gültige Raster, so wie sie gespeichert sind (ohne aufgelöste Standardwerte).
 */
export function spriteSheetsOf(db: Conn, assetIds: string[]): Map<string, SpriteSheet> {
  if (assetIds.length === 0) return new Map();
  const rows = db
    .select({
      assetId: assets.id,
      sheet: sql<string | null>`json_extract(${versions.metadata}, '$.spritesheet')`,
    })
    .from(assets)
    .innerJoin(versions, eq(versions.id, assets.currentVersionId))
    .where(
      and(
        inArray(assets.id, assetIds),
        sql`json_type(${versions.metadata}, '$.spritesheet') = 'object'`,
      ),
    )
    .all();
  const result = new Map<string, SpriteSheet>();
  for (const row of rows) {
    const parsed = SpriteSheetSchema.safeParse(row.sheet === null ? null : JSON.parse(row.sheet));
    if (parsed.success) result.set(row.assetId, parsed.data);
  }
  return result;
}

/**
 * Ersteller der aktuellen Version je Asset, eine Abfrage für alle (Kandidaten-Sets: `setCreatorsOf`); `null` ohne Version
 * oder wenn sie ohne Benutzer entstand (Admin-Token).
 */
export function currentCreatorsOf(db: Conn, assetIds: string[]): Map<string, UserRef | null> {
  if (assetIds.length === 0) return new Map();
  const rows = db
    .select({ assetId: assets.id, createdBy: versions.createdBy })
    .from(assets)
    .innerJoin(versions, eq(versions.id, assets.currentVersionId))
    .where(inArray(assets.id, assetIds))
    .all();
  const userOf = userRefLookup(
    db,
    rows.map((r) => r.createdBy),
  );
  return new Map(rows.map((r) => [r.assetId, userOf(r.createdBy)]));
}

/** Asset per Referenz `projekt-slug/asset-slug`; mit `allowed` gilt eines aus einem anderen Projekt als nicht gefunden. */
export function getAssetByRef(db: Conn, ref: string, allowed?: readonly string[]): Asset {
  const [projectSlug, assetSlug, ...rest] = ref.split("/");
  const row =
    projectSlug && assetSlug && rest.length === 0
      ? assetSelect(db)
          .where(and(eq(projects.slug, projectSlug), eq(assets.slug, assetSlug)))
          .get()
      : undefined;
  if (!row || (allowed && !allowed.includes(row.projectId))) {
    throw new DomainError("not_found", `Asset „${ref}“ nicht gefunden`);
  }
  return getAsset(db, row.id);
}

export type AssetInput = {
  project: string;
  name: string;
  type?: AssetType;
  slug?: string;
  description?: string;
  /** Wie bei `setAssetTags` normalisiert; ein ungültiger Tag lässt das ganze Anlegen scheitern (`invalid`). */
  tags?: string[];
};

/**
 * Neues Asset; `kind` und `sharedProvenance` setzt nur `createCandidateSet` (ADR 0006). `audit`: `asset.created`; die
 * Tags beim Anlegen schreiben keine eigene Zeile.
 */
export function createAsset(
  db: Conn,
  input: AssetInput & { kind?: AssetKind; sharedProvenance?: Record<string, unknown> },
  audit?: AuditContext,
): Asset {
  // Eine Transaktion: Scheitert ein Tag, gibt es auch das Asset nicht.
  return db.transaction((tx) => {
    const project = getProject(tx, input.project);
    const slug =
      input.slug ?? freeSlug(slugify(input.name), (s) => assetSlugTaken(tx, project.id, s));
    if (input.slug) checkSlug(slug, assetSlugTaken(tx, project.id, slug));
    const { id } = tx
      .insert(assets)
      .values({
        id: newId(),
        projectId: project.id,
        slug,
        name: input.name,
        type: input.type ?? "other",
        typeAuto: input.type === undefined,
        description: input.description ?? "",
        kind: input.kind ?? "asset",
        sharedProvenance: input.sharedProvenance,
      })
      .returning({ id: assets.id })
      .get();
    if (input.tags?.length) setAssetTags(tx, id, input.tags);
    indexAsset(tx, id);
    const asset = getAsset(tx, id);
    recordAudit(tx, audit, () => assetCreatedEvent(tx, asset));
    return asset;
  });
}

/** Die Zeile `asset.created` zu einem eben angelegten Asset (auch für `createVersions` mit Ziel `asset`). */
export function assetCreatedEvent(db: Conn, asset: { id: string; name: string; type: AssetType }) {
  return {
    action: "asset.created" as const,
    ...assetTarget(db, asset.id),
    details: { name: asset.name, type: asset.type },
  };
}

export type AssetFilter = {
  project?: string;
  /**
   * Nur Assets dieser Projekte (erlaubte Projekte eines Tokens, ADR 0008); nicht Teil der API. Ein anderes `project`
   * gilt als nicht gefunden.
   */
  projectIds?: readonly string[];
  /** Standard `asset`: Kandidaten-Sets erscheinen nur, wenn ausdrücklich verlangt (ADR 0006). */
  kind?: AssetKind;
  type?: AssetType;
  status?: VersionStatus;
  archive?: ArchiveFilter;
  /** ID des letzten Assets der vorigen Seite. */
  cursor?: string;
  limit?: number;
};

/**
 * Neueste zuerst. Die Seite endet vor `cursor`; da IDs zeitlich sortiert sind,
 * verschieben neu angelegte Assets keine späteren Seiten.
 */
export function listAssets(db: Conn, filter: AssetFilter = {}) {
  const limit = filter.limit ?? 50;
  const projectId = filter.project
    ? getProject(db, filter.project, filter.projectIds).id
    : undefined;
  const rows = assetSelect(db)
    .where(
      and(
        projectId ? eq(assets.projectId, projectId) : undefined,
        filter.projectIds ? inArray(assets.projectId, [...filter.projectIds]) : undefined,
        eq(assets.kind, filter.kind ?? "asset"),
        filter.type ? eq(assets.type, filter.type) : undefined,
        filter.status ? eq(versions.status, filter.status) : undefined,
        assetArchiveCondition(filter.archive ?? "active"),
        filter.cursor ? lt(assets.id, filter.cursor) : undefined,
      ),
    )
    .orderBy(desc(assets.id))
    .limit(limit + 1)
    .all();
  const items = withDetails(db, rows.slice(0, limit));
  return { items, nextCursor: rows.length > limit ? items.at(-1)?.id : undefined };
}

/**
 * Ändert Name, Slug, Beschreibung oder Typ. `audit`: `asset.updated` mit den geänderten Feldern; ändert sich kein Wert,
 * steht nichts im Audit-Log.
 */
export function updateAsset(
  db: Conn,
  id: string,
  patch: { name?: string; slug?: string; description?: string; type?: AssetType },
  audit?: AuditContext,
): Asset {
  return db.transaction((tx) => {
    const asset = getAsset(tx, id);
    if (patch.slug !== undefined && patch.slug !== asset.slug) {
      checkSlug(patch.slug, assetSlugTaken(tx, asset.projectId, patch.slug));
    }
    if (Object.keys(patch).length > 0) {
      // Ein ausdrücklich gesetzter Typ bleibt, auch wenn spätere Versionen andere Dateien haben.
      const typeAuto = patch.type === undefined ? asset.typeAuto : false;
      tx.update(assets)
        .set({ ...patch, typeAuto })
        .where(eq(assets.id, id))
        .run();
      indexAsset(tx, id);
    }
    const changed = changedFields(asset, patch, ["name", "slug", "type"] as const);
    const description = descriptionChanged(asset, patch);
    if (Object.keys(changed).length > 0 || description) {
      recordAudit(tx, audit, () => ({
        action: "asset.updated",
        ...assetTarget(tx, id),
        details: { ...changed, ...(description ? { description: true as const } : {}) },
      }));
    }
    return getAsset(tx, id);
  });
}

/** Aktivität (F-43): Kommentare, Statuswechsel und Tags setzen `updated_at`, auf das die Sortierung `updated` schaut. */
export function touchAsset(db: Conn, assetId: string) {
  db.update(assets).set({ updatedAt: new Date() }).where(eq(assets.id, assetId)).run();
}

/**
 * Archiviert ein Asset oder holt es zurück; `archived_at` wird bei jedem Aufruf neu gesetzt. `audit`: `asset.archived`
 * bzw. `asset.unarchived`, nur bei einem Wechsel des Zustands.
 */
export function setAssetArchived(
  db: Conn,
  id: string,
  archived: boolean,
  audit?: AuditContext,
): Asset {
  return db.transaction((tx) => {
    const before = getAsset(tx, id);
    if (before.deletedAt) {
      throw new DomainError(
        "conflict",
        "Das Asset liegt im Papierkorb; zurückholen statt aus dem Archiv holen",
        "trashed",
      );
    }
    tx.update(assets)
      .set({ archivedAt: archived ? new Date() : null })
      .where(eq(assets.id, id))
      .run();
    if ((before.archivedAt !== null) !== archived) {
      recordAudit(tx, audit, () => ({
        action: archived ? "asset.archived" : "asset.unarchived",
        ...assetTarget(tx, id),
        details: {},
      }));
    }
    return getAsset(tx, id);
  });
}

/**
 * Verschiebt ein Asset; ist der Slug im Zielprojekt vergeben, bekommt es einen freien. `audit`: zwei Zeilen
 * `asset.moved`, `out` im Quell- und `in` im Zielprojekt (Referenz vorher bzw. nachher); im eigenen Projekt keine.
 */
export function moveAsset(db: Conn, id: string, project: string, audit?: AuditContext): Asset {
  return db.transaction((tx) => {
    const asset = getAsset(tx, id);
    const target = getProject(tx, project);
    if (target.id === asset.projectId) return asset;
    const before = audit && assetTarget(tx, id);
    const slug = freeSlug(asset.slug, (s) => assetSlugTaken(tx, target.id, s));
    tx.update(assets).set({ projectId: target.id, slug }).where(eq(assets.id, id)).run();
    const details = {
      from: { projectId: asset.projectId, projectSlug: asset.projectSlug },
      to: { projectId: target.id, projectSlug: target.slug },
      slugBefore: asset.slug,
      slugAfter: slug,
    };
    if (before) {
      recordAudit(tx, audit, () => ({
        action: "asset.moved",
        ...before,
        details: { direction: "out", ...details },
      }));
    }
    recordAudit(tx, audit, () => ({
      action: "asset.moved",
      ...assetTarget(tx, id),
      details: { direction: "in", ...details },
    }));
    return getAsset(tx, id);
  });
}

// ---------------------------------------------------------------- Blobs und Versionen

/**
 * Legt den Datensatz zu einem gespeicherten Blob an; vorhandene Blobs bleiben unverändert. Den MIME-Typ normalisiert
 * sie (`normalizeMime`), was der Uploader auch als `Content-Type` schickte: `blobs.mime` hat nie Parameter oder
 * Großbuchstaben, und fehlt er, steht dort `application/octet-stream`.
 */
export function registerBlob(
  db: Conn,
  blob: { sha256: string; size: number; mime: string | null | undefined },
) {
  db.insert(blobs)
    .values({ ...blob, mime: normalizeMime(blob.mime) })
    .onConflictDoNothing()
    .run();
  return db.select().from(blobs).where(eq(blobs.sha256, blob.sha256)).get();
}

export function getBlob(db: Conn, sha256: string) {
  const blob = db.select().from(blobs).where(eq(blobs.sha256, sha256)).get();
  return blob && { sha256: blob.sha256, size: blob.size, mime: blob.mime };
}

export type VersionFileInput = { path: string; sha256: string; role: "main" | "extra" };

/** Relativer Pfad mit `/`, ohne `..`, `.` oder leere Teile (Pfade landen später in Downloads und Exporten). */
function checkPath(path: string) {
  const parts = path.split("/");
  if (path.includes("\\") || parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new DomainError("invalid", `Ungültiger Dateipfad „${path}“`);
  }
}

export type RenditionInput = { kind: string; sha256: string };

export type VersionInput = {
  files: VersionFileInput[];
  /** Vom Uploader mitgelieferte Renditions (F-82); für diese Arten wird nichts erzeugt. */
  renditions?: RenditionInput[];
  note?: string;
  metadata?: Record<string, unknown>;
  provenance?: Record<string, unknown>;
  createdBy?: string;
};

/**
 * Prüft eine Version ohne Datenbank: genau eine Hauptdatei, gültige und eindeutige Pfade und Rendition-Arten, ein gültiges
 * `metadata.spritesheet`, gültige `metadata.checks` und ein gültiges `metadata.model` (falls angegeben).
 */
export function checkVersionInput(input: VersionInput) {
  const { files } = input;
  const main = files.filter((f) => f.role === "main");
  if (main.length !== 1 || !main[0]) {
    throw new DomainError("invalid", "Eine Version braucht genau eine Hauptdatei");
  }
  for (const f of files) checkPath(f.path);
  checkMetadata(input.metadata);
  checkChecks(input.metadata);
  checkModelOrientation(input.metadata);
  const uploaded = input.renditions ?? [];
  for (const r of uploaded) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(r.kind)) {
      throw new DomainError("invalid", `Ungültige Rendition-Art „${r.kind}“`);
    }
  }
  if (new Set(uploaded.map((r) => r.kind)).size !== uploaded.length) {
    throw new DomainError("invalid", "Jede Rendition-Art nur einmal");
  }
  if (new Set(files.map((f) => f.path)).size !== files.length) {
    throw new DomainError("invalid", "Dateipfade müssen eindeutig sein");
  }
  return main[0];
}

/** Blobs, die (noch) nicht hochgeladen sind, unter den Dateien und Renditions einer oder mehrerer Versionen. */
export function missingBlobs(db: Conn, inputs: VersionInput[]): string[] {
  const shas = [
    ...new Set(inputs.flatMap((v) => [...v.files, ...(v.renditions ?? [])].map((f) => f.sha256))),
  ];
  if (shas.length === 0) return [];
  const known = new Set(
    db
      .select({ sha256: blobs.sha256 })
      .from(blobs)
      .where(inArray(blobs.sha256, shas))
      .all()
      .map((b) => b.sha256),
  );
  return shas.filter((sha) => !known.has(sha));
}

/** Text eines Werts, wenn er einer ist; alles andere (Zahl, Objekt, fehlt) zählt nicht. */
const textOf = (value: unknown) => (typeof value === "string" ? value : "");
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/**
 * Prompt einer Version für den Volltextindex (`versions.search_prompt`): `metadata.auto.generator.prompt` (aus der Datei
 * ausgelesen, z. B. ComfyUI) und `provenance.prompt`, mit Leerzeichen dazwischen, außen ohne. Wie die Migration 0018,
 * die ältere Zeilen damit füllt.
 */
export function searchPromptOf(
  metadata: Record<string, unknown>,
  provenance: Record<string, unknown>,
): string {
  const generated = textOf(fieldOf(fieldOf(metadata.auto, "generator"), "prompt"));
  return `${generated} ${textOf(provenance.prompt)}`.replace(/^ +| +$/g, "");
}

/**
 * Index nachführen, nachdem sich der Prompt einer Version geändert haben kann (`before` → `after`). Ein normales Asset
 * zeigt den Prompt der aktuellen Version, ein Kandidaten-Set die aller Kandidaten (`setPromptsChanged`).
 */
function indexAfterPromptChange(db: Conn, versionId: string, before: string, after: string) {
  if (before === after) return;
  const asset = db
    .select({ id: assets.id, kind: assets.kind, currentVersionId: assets.currentVersionId })
    .from(versions)
    .innerJoin(assets, eq(assets.id, versions.assetId))
    .where(eq(versions.id, versionId))
    .get();
  if (!asset) return;
  const changed =
    asset.kind === "candidate_set"
      ? setPromptsChanged(db, asset.id, [{ versionId, before, after }])
      : asset.currentVersionId === versionId;
  if (changed) indexAsset(db, asset.id);
}

/**
 * Legt eine Version an und macht sie zur aktuellen, ohne eigene Transaktion und ohne den Volltextindex
 * (`indexAsset`); beides ist Sache des Aufrufers. Bei einem Kandidaten-Set (ADR 0006) entsteht dazu der Kandidat,
 * und die gemeinsame Herkunft des Sets geht in seine ein (eigene Werte gewinnen); `candidate` sagt es dem Aufrufer. Ein
 * entschiedenes Set (ADR 0020) ergibt `conflict` mit dem Grund `set_decided`.
 * `createdAt` setzt nur das Behalten (ein Zeitpunkt für alle Versionen einer Anfrage), sonst gilt die Uhr.
 */
export function insertVersion(
  db: Conn,
  input: VersionInput & { assetId: string; createdAt?: Date },
) {
  const mainFile = checkVersionInput(input);
  const { files } = input;
  const uploaded = input.renditions ?? [];
  const asset = db
    .select({
      id: assets.id,
      typeAuto: assets.typeAuto,
      kind: assets.kind,
      sharedProvenance: assets.sharedProvenance,
      setOutcome: assets.setOutcome,
    })
    .from(assets)
    .where(eq(assets.id, input.assetId))
    .get();
  if (!asset) throw new DomainError("not_found", "Asset nicht gefunden");
  // Ein entschiedenes Set bekommt keine Kandidaten mehr (ADR 0020), auf keinem Weg: Der Agent legt ein Folge-Set an.
  if (asset.kind === "candidate_set" && asset.setOutcome !== null) {
    throw new DomainError(
      "conflict",
      "Das Set ist schon entschieden; weitere Kandidaten gehören in ein Folge-Set (provenance.derivedFrom)",
      "set_decided",
    );
  }

  const missing = missingBlobs(db, [input]);
  if (missing.length > 0) {
    throw new DomainError("invalid", `Unbekannte Blobs: ${missing.join(", ")}`);
  }

  const isCandidate = asset.kind === "candidate_set";
  const last = db
    .select({ n: max(versions.number) })
    .from(versions)
    .where(eq(versions.assetId, input.assetId))
    .get();
  const metadata = input.metadata ?? {};
  const provenance = isCandidate
    ? { ...asset.sharedProvenance, ...input.provenance }
    : (input.provenance ?? {});
  const version = db
    .insert(versions)
    .values({
      id: newId(),
      assetId: input.assetId,
      number: (last?.n ?? 0) + 1,
      note: input.note ?? "",
      metadata,
      provenance,
      searchPrompt: searchPromptOf(metadata, provenance),
      createdBy: input.createdBy,
      createdAt: input.createdAt,
    })
    .returning({
      id: versions.id,
      number: versions.number,
      searchPrompt: versions.searchPrompt,
      createdAt: versions.createdAt,
    })
    .get();
  db.insert(versionFiles)
    .values(
      files.map((f) => ({
        versionId: version.id,
        path: f.path,
        blobSha256: f.sha256,
        role: f.role,
      })),
    )
    .run();

  if (uploaded.length > 0) {
    db.insert(renditions)
      .values(
        uploaded.map((r) => ({
          versionId: version.id,
          kind: r.kind,
          blobSha256: r.sha256,
          source: "uploaded" as const,
        })),
      )
      .run();
  }
  if (isCandidate) db.insert(candidates).values({ versionId: version.id }).run();

  const mainMime =
    db.select({ mime: blobs.mime }).from(blobs).where(eq(blobs.sha256, mainFile.sha256)).get()
      ?.mime ?? "";
  db.update(assets)
    .set({
      currentVersionId: version.id,
      ...(asset.typeAuto ? { type: deriveAssetType(mainMime, mainFile.path) } : {}),
    })
    .where(eq(assets.id, input.assetId))
    .run();
  return { ...version, candidate: isCandidate };
}

/**
 * Neue, unveränderliche Version; wird zur aktuellen Version des Assets. Bei einem Kandidaten-Set ist sie ein neuer
 * Kandidat (siehe `insertVersion`).
 */
export function createVersion(db: Conn, input: VersionInput & { assetId: string }): Version {
  return db.transaction((tx) => {
    const version = insertVersion(tx, input);
    // Ein Asset zeigt im Index die neue, jetzt aktuelle Version. Bei einem Set ändert ein neuer Kandidat den Index nur
    // mit einem Prompt, den noch kein Kandidat hat (wie `addCandidates`).
    const prompt = { versionId: version.id, before: "", after: version.searchPrompt };
    if (!version.candidate || setPromptsChanged(tx, input.assetId, [prompt])) {
      indexAsset(tx, input.assetId);
    }
    return getVersion(tx, input.assetId, version.number);
  });
}

/** Asset samt erster Version in einer Transaktion: scheitert die Version, gibt es auch kein Asset. */
export function createAssetWithVersion(db: Conn, asset: AssetInput, version: VersionInput) {
  return db.transaction((tx) => {
    const { id } = createAsset(tx, asset);
    const created = createVersion(tx, { ...version, assetId: id });
    return { asset: getAsset(tx, id), version: created };
  });
}

export type Version = ReturnType<typeof getVersion>;

const versionFilesOf = (db: Conn, versionIds: string[]) =>
  db
    .select({
      versionId: versionFiles.versionId,
      path: versionFiles.path,
      sha256: versionFiles.blobSha256,
      role: versionFiles.role,
      size: blobs.size,
      mime: blobs.mime,
    })
    .from(versionFiles)
    .innerJoin(blobs, eq(blobs.sha256, versionFiles.blobSha256))
    .where(inArray(versionFiles.versionId, versionIds))
    .orderBy(desc(versionFiles.role), asc(versionFiles.path))
    .all();

function withFiles(db: Conn, version: typeof versions.$inferSelect | undefined, label: string) {
  if (!version) throw new DomainError("not_found", `Version ${label} nicht gefunden`);
  const files = versionFilesOf(db, [version.id]).map(({ versionId: _, ...f }) => f);
  return { ...version, files, creator: userRefLookup(db, [version.createdBy])(version.createdBy) };
}

/** Version `number` eines Assets mit Dateien (Hauptdatei zuerst). */
export function getVersion(db: Conn, assetId: string, number: number) {
  const version = db
    .select()
    .from(versions)
    .where(and(eq(versions.assetId, assetId), eq(versions.number, number)))
    .get();
  return withFiles(db, version, String(number));
}

export function getVersionById(db: Conn, id: string) {
  return withFiles(db, db.select().from(versions).where(eq(versions.id, id)).get(), id);
}

export type Rendition = ReturnType<typeof listRenditions>[number];

export function listRenditions(db: Conn, versionId: string) {
  return db
    .select({
      kind: renditions.kind,
      sha256: renditions.blobSha256,
      source: renditions.source,
      size: blobs.size,
      mime: blobs.mime,
    })
    .from(renditions)
    .innerJoin(blobs, eq(blobs.sha256, renditions.blobSha256))
    .where(eq(renditions.versionId, versionId))
    .orderBy(asc(renditions.kind))
    .all();
}

/** Erzeugte Rendition speichern; eine vorhandene (z. B. mitgelieferte) bleibt unangetastet. */
export function addGeneratedRendition(db: Conn, versionId: string, kind: string, sha256: string) {
  db.insert(renditions)
    .values({ versionId, kind, blobSha256: sha256, source: "generated" })
    .onConflictDoNothing()
    .run();
}

/**
 * Mitgelieferte Rendition an eine Version hängen, die es schon gibt. Beim Anlegen einer Version gehen Renditions mit
 * (`renditions` an `createVersion`); für alles, was vorher hochgeladen wurde, gab es keinen Weg — und damit für die
 * Audio- und Video-Versionen keine Wellenform, denn `createThumbnails` erzeugt nur aus Bildern (ADR 0022).
 *
 * Eine vorhandene Art bleibt, wie sie ist: `false` heißt „gab es schon“, nichts wurde überschrieben. So ist ein
 * wiederholter Lauf harmlos, und `renditions/regenerate` (nur erzeugte) kommt dieser nicht in die Quere.
 */
export function addUploadedRendition(
  db: Conn,
  versionId: string,
  kind: string,
  sha256: string,
): boolean {
  const known = db
    .select({ sha256: blobs.sha256 })
    .from(blobs)
    .where(eq(blobs.sha256, sha256))
    .get();
  if (!known) throw new DomainError("invalid", `Unbekannte Blobs: ${sha256}`);
  return (
    db
      .insert(renditions)
      .values({ versionId, kind, blobSha256: sha256, source: "uploaded" })
      .onConflictDoNothing()
      .run().changes > 0
  );
}

/** Vor dem Neu-Erzeugen: nur erzeugte Renditions entfernen, mitgelieferte behalten. */
export function deleteGeneratedRenditions(db: Conn, versionId: string) {
  db.delete(renditions)
    .where(and(eq(renditions.versionId, versionId), eq(renditions.source, "generated")))
    .run();
}

/**
 * Spalten einer Version für Listen: `metadata` ohne `auto.raw`, die unveränderten PNG-Textchunks (bei ComfyUI der ganze
 * Workflow, schnell Zehntausende Bytes je Bild). Eine Liste mit 100 Kandidaten wäre sonst Megabytes groß, und die
 * Web-App lädt sie oft neu. SQLite entfernt den Schlüssel, `raw` gelangt gar nicht erst nach JavaScript. Vollständig
 * steht `metadata` nur bei einer einzelnen Version (`getVersion`).
 */
export const listVersionColumns = () => ({
  ...getTableColumns(versions),
  metadata: sql<Record<string, unknown>>`json_remove(${versions.metadata}, '$.auto.raw')`.mapWith(
    versions.metadata,
  ),
});

/** Versionen mit Dateien (Hauptdatei zuerst) und Ersteller, je eine Abfrage für alle; Reihenfolge wie `rows`. */
export function withVersionDetails(db: Conn, rows: (typeof versions.$inferSelect)[]): Version[] {
  if (rows.length === 0) return [];
  const files = new Map<string, Version["files"]>();
  for (const { versionId, ...f } of versionFilesOf(
    db,
    rows.map((v) => v.id),
  )) {
    files.set(versionId, [...(files.get(versionId) ?? []), f]);
  }
  const creatorOf = userRefLookup(
    db,
    rows.map((v) => v.createdBy),
  );
  return rows.map((v) => ({ ...v, files: files.get(v.id) ?? [], creator: creatorOf(v.createdBy) }));
}

/** Alle Versionen eines Assets, älteste zuerst; ihre `metadata` ohne `auto.raw` (siehe `listVersionColumns`). */
export function listVersions(db: Conn, assetId: string): Version[] {
  getAsset(db, assetId);
  const rows = db
    .select(listVersionColumns())
    .from(versions)
    .where(eq(versions.assetId, assetId))
    .orderBy(asc(versions.number))
    .all();
  return withVersionDetails(db, rows);
}

/**
 * Macht eine ältere Version wieder zur aktuellen (F-12); nichts wird gelöscht. Ein Kandidaten-Set hat keine
 * fachlich aktuelle Version, dort ist das ungültig. `audit`: `version.made_current`, nur wenn sich die aktuelle Version
 * tatsächlich ändert.
 */
export function makeVersionCurrent(
  db: Conn,
  assetId: string,
  number: number,
  audit?: AuditContext,
): Asset {
  return db.transaction((tx) => {
    const asset = getAsset(tx, assetId);
    if (asset.kind === "candidate_set") {
      throw new DomainError(
        "invalid",
        "Ein Kandidaten-Set hat keine aktuelle Version; ein Kandidat kommt als Favorit oder Wahl ins Ziel oder wird als eigenes Asset behalten",
      );
    }
    const version = getVersion(tx, assetId, number);
    const previousId = asset.currentVersionId;
    tx.update(assets).set({ currentVersionId: version.id }).where(eq(assets.id, assetId)).run();
    indexAsset(tx, assetId);
    if (previousId !== version.id) {
      recordAudit(tx, audit, () => ({
        action: "version.made_current",
        ...versionTarget(tx, assetId, number),
        details: {
          number,
          previousNumber: previousId
            ? (tx
                .select({ number: versions.number })
                .from(versions)
                .where(eq(versions.id, previousId))
                .get()?.number ?? null)
            : null,
        },
      }));
    }
    return getAsset(tx, assetId);
  });
}

/** Schreibt automatisch ermittelte Metadaten nach `metadata.auto`; vom Nutzer gesetzte Werte dort gewinnen. */
export function setAutoMetadata(db: Conn, versionId: string, auto: Record<string, unknown>) {
  const row = db
    .select({
      metadata: versions.metadata,
      provenance: versions.provenance,
      searchPrompt: versions.searchPrompt,
    })
    .from(versions)
    .where(eq(versions.id, versionId))
    .get();
  if (!row) throw new DomainError("not_found", "Version nicht gefunden");
  const userAuto = (row.metadata.auto ?? {}) as Record<string, unknown>;
  const metadata = { ...row.metadata, auto: { ...auto, ...userAuto } };
  const searchPrompt = searchPromptOf(metadata, row.provenance);
  db.update(versions).set({ metadata, searchPrompt }).where(eq(versions.id, versionId)).run();
  // Der Prompt kommt oft erst hier an (Job). Neu indiziert wird nur, wenn er sich ändert und im Index steht: bei der
  // aktuellen Version, bei einem Kandidaten nur, wenn das Set damit einen Prompt gewinnt oder verliert. Sonst indizierte
  // jeder Job eines Sets alle Kandidaten neu, bei einem Lauf mit 100 Bildern 100-mal.
  indexAfterPromptChange(db, versionId, row.searchPrompt, searchPrompt);
}

/** Nutzer-Metadaten ohne `auto`: Nur sie zählen im Audit-Log als geänderte Metadaten. */
function userMetadata(metadata: Record<string, unknown> | null | undefined) {
  const { auto: _, ...rest } = metadata ?? {};
  return rest;
}

/**
 * Nur Notiz und Metadaten sind änderbar; Dateien und Herkunft bleiben unveränderlich, der Status ändert sich
 * allein über `setVersionStatus` (mit Verlauf). `metadata` ersetzt die Nutzer-Metadaten, `metadata.auto` bleibt
 * erhalten, wenn es nicht mitkommt. `spritesheet` setzt (bzw. mit `null` entfernt) nur `metadata.spritesheet` und lässt
 * die übrigen Metadaten stehen; ein ungültiges Raster, auch in `metadata`, ist `invalid`, ebenso ungültige `metadata.checks`.
 * `model` setzt bzw. entfernt ebenso nur `metadata.model` (Ausrichtung und Einheit eines OBJ/STL, #286); ungültig ist
 * es `invalid`, auch in `metadata`. `audit`: `version.updated` mit den geänderten Feldern (`note`, `metadata` ohne
 * `auto`), nie ihr Inhalt; ändert sich keins, steht nichts im Audit-Log.
 */
export function updateVersion(
  db: Conn,
  assetId: string,
  number: number,
  patch: {
    note?: string;
    metadata?: Record<string, unknown>;
    spritesheet?: SpriteSheet | null;
    model?: ModelOrientation | null;
  },
  audit?: AuditContext,
): Version {
  checkMetadata(patch.metadata);
  checkChecks(patch.metadata);
  checkModelOrientation(patch.metadata);
  const spritesheet = patch.spritesheet && parseSpriteSheet(patch.spritesheet);
  const model = patch.model && parseModelOrientation(patch.model);
  return db.transaction((tx) => {
    const version = getVersion(tx, assetId, number);
    let metadata: Record<string, unknown> | undefined = patch.metadata && {
      auto: version.metadata.auto,
      ...patch.metadata,
    };
    if (patch.spritesheet !== undefined) {
      // Nur das Raster: Die übrigen Metadaten (die mitgeschickten oder die gespeicherten) bleiben, wie sie sind.
      const { spritesheet: _, ...rest } = metadata ?? version.metadata;
      metadata = spritesheet ? { ...rest, spritesheet } : rest;
    }
    if (patch.model !== undefined) {
      // Ebenso nur Ausrichtung und Einheit.
      const { model: _, ...rest } = metadata ?? version.metadata;
      metadata = model ? { ...rest, model } : rest;
    }
    const searchPrompt = metadata
      ? searchPromptOf(metadata, version.provenance)
      : version.searchPrompt;
    const set = {
      ...(patch.note === undefined ? {} : { note: patch.note }),
      ...(metadata ? { metadata, searchPrompt } : {}),
    };
    if (Object.keys(set).length > 0) {
      tx.update(versions).set(set).where(eq(versions.id, version.id)).run();
    }
    // Eigene Werte in `metadata.auto` können den Prompt ersetzen.
    indexAfterPromptChange(tx, version.id, version.searchPrompt, searchPrompt);
    const fields: ("note" | "metadata")[] = [];
    if (patch.note !== undefined && patch.note !== version.note) fields.push("note");
    if (metadata && !isDeepStrictEqual(userMetadata(version.metadata), userMetadata(metadata))) {
      fields.push("metadata");
    }
    if (fields.length > 0) {
      recordAudit(tx, audit, () => ({
        action: "version.updated",
        ...versionTarget(tx, assetId, number),
        details: { number, fields },
      }));
    }
    return getVersion(tx, assetId, number);
  });
}
