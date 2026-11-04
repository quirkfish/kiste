// Kandidaten-Sets (F-20–F-22, ADR 0006): Ein Set ist ein Asset der Art `candidate_set`, jeder Kandidat eine Version
// davon. Metadaten, Thumbnails, Renditions, Kommentare und Volltext laufen dadurch wie bei jeder Version.
import { and, asc, count, eq, gt, inArray, isNull, like, max, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import {
  AUDIT_BASIS_MAX,
  type AuditContext,
  CANDIDATE_MARKS,
  CANDIDATES_PER_REQUEST,
  type CandidateMark,
  DERIVED_FROM_MAX,
  DomainError,
  LIST_THUMBNAIL_KIND,
  OUTCOME_NOTE_MAX_LENGTH,
  OUTCOME_REASONS,
  type OutcomeReason,
  RUN_OUTCOMES,
  SET_DECISIONS,
  SET_PREVIEW_SIZE,
  type SetDecisionKind,
  type SetOutcomeKind,
  suggestName,
} from "../index.ts";
import { assetTarget, recordAudit } from "./audit.ts";
import {
  type ArchiveFilter,
  type Asset,
  type AssetInput,
  assetsByIds,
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
 * Wer markiert, übernimmt oder den Ausgang setzt: ein Benutzer oder das Admin-Token (`userId: null`). `audit`: Kontext
 * für das Audit-Log (Übernehmen, Ausgang; Markieren wird bewusst nicht protokolliert, ADR 0018).
 */
export type CandidateActor = { userId: string | null; audit?: AuditContext };

/** Anzahl der Kandidaten je Markierung, insgesamt und übernommen. */
export type CandidateCounts = Record<CandidateMark, number> & { total: number; promoted: number };

/**
 * Der Ausgang eines Laufs (F-25, ADR 0014): „Neuer Lauf“ (`refine`) oder „Keiner passt“ (`none`). `basis` sind die Nummern
 * der Favoriten zum Zeitpunkt der Entscheidung, `by` ist `null`, wenn das Admin-Token entschied.
 */
export type SetOutcome = {
  kind: SetOutcomeKind;
  reasons: OutcomeReason[];
  note: string;
  basis: number[];
  by: UserRef | null;
  at: Date;
};

/**
 * Eine Stufe der Herkunftskette (ADR 0014): der Kandidat `number` des Sets `assetId`, aus dem ein Set hervorging. Ref,
 * Slugs und Name sind die von heute; ein umbenanntes oder verschobenes Set bleibt in der Kette.
 */
export type DerivedFrom = {
  assetId: string;
  /** `projekt/set`. */
  ref: string;
  projectSlug: string;
  slug: string;
  name: string;
  number: number;
};

/**
 * Das Ziel eines Sets (ADR 0020): das normale Asset, in dem die Wahl als Version liegt, mit Ref, Slugs und Name von heute.
 * `version` ist die Nummer der Version der Wahl dort, `null` ohne Wahl. Ein Ziel in einem anderen Projekt als das Set
 * (es wurde verschoben) bleibt verborgen, wie ein Vorgänger in `derivedFrom`: Das Projekt ist die Grenze der Rechte.
 */
export type SetTarget = {
  assetId: string;
  projectId: string;
  projectSlug: string;
  slug: string;
  /** `projekt/asset`. */
  ref: string;
  name: string;
  version: number | null;
};

/**
 * Die Entscheidung eines Menschen über ein Set (ADR 0020): `picked` oder `none`; ein alter Ausgang `refine` (ADR 0014)
 * gilt als `none`. `pick` ist die gespeicherte Wahl mit ihrer Version im Ziel (bei `none` die verworfene), `null` ohne
 * Wahl oder mit verborgenem Ziel; `favorite` die Nummer des Favoriten des Agenten. `by` ist `null` beim Admin-Token.
 */
export type SetDecision = {
  kind: SetDecisionKind;
  pick: { number: number; ref: string; projectSlug: string; slug: string; version: number } | null;
  favorite: number | null;
  reasons: OutcomeReason[];
  note: string;
  by: UserRef | null;
  at: Date;
};

/**
 * Ein Set ist ein Asset; `sharedProvenance` ist seine gemeinsame Herkunft.
 *
 * - `creator`: Ein Set hat keinen eigenen Ersteller (nur Kandidaten haben `createdBy`); es ist der des ersten Kandidaten,
 *   `null` ohne Kandidaten oder ohne Benutzer (Admin-Token).
 * - `previewSha256s`: die Thumbnails (`LIST_THUMBNAIL_KIND`) der ersten Kandidaten, die eins haben, höchstens
 *   `SET_PREVIEW_SIZE`, nach Nummer; so braucht die Karte in der Liste keine Anfrage je Set.
 * - `previewPending`: Die Vorschau kann sich noch ändern, weil ein Thumbnail-Job eines Kandidaten wartet oder läuft, der
 *   in sie gehört (vor dem letzten Vorschaubild oder, solange sie nicht voll ist, irgendeiner). Kandidaten ohne
 *   Thumbnail-Job (3D-Modelle, Audio) halten sie nicht offen.
 * - `outcome`: der Ausgang des Laufs (`refine` oder `none`); `null`, solange keiner festgehalten ist, und bei einer
 *   Entscheidung `picked`.
 * - `derivedFrom`: die Kandidaten, aus denen dieses Set hervorging (`provenance.derivedFrom`), leer ohne Vorgänger.
 * - `favorite`, `pick`: Nummern des Favoriten des Agenten und der Wahl (ADR 0020), `null` ohne.
 * - `target`: das Ziel, `null` ohne (oder verborgen, siehe `SetTarget`).
 * - `decision`: die Entscheidung eines Menschen, `null` ohne.
 */
export type CandidateSet = Asset & {
  counts: CandidateCounts;
  creator: UserRef | null;
  previewSha256s: string[];
  previewPending: boolean;
  outcome: SetOutcome | null;
  derivedFrom: DerivedFrom[];
  favorite: number | null;
  pick: number | null;
  target: SetTarget | null;
  decision: SetDecision | null;
};

/** Ein Kandidat ist eine Version; seine `metadata` hat kein `auto.raw` (siehe `listVersionColumns`). */
export type Candidate = Version & {
  mark: CandidateMark;
  /** `null`, solange niemand markiert hat oder wenn das Admin-Token markiert hat. */
  markedBy: UserRef | null;
  markedAt: Date | null;
  /**
   * Die Version, die beim Übernehmen entstand; `ref` ist `projekt/asset`. `projectId` ist das heutige Projekt des Ziels
   * (es kann seitdem umgezogen sein): Wer es nicht sehen darf, bekommt in der Antwort `null` (siehe `toCandidateDto`).
   */
  promoted: {
    versionId: string;
    assetId: string;
    projectId: string;
    ref: string;
    version: number;
    /** Wer übernommen hat; `null` beim Admin-Token und bei älteren Übernahmen ohne Urheber. */
    by: UserRef | null;
    at: Date;
  } | null;
  /**
   * Die Version des Kandidaten im Ziel seines Sets (ADR 0020), seit er Favorit oder Wahl war; `ref` ist `projekt/asset`,
   * `projectId` das heutige Projekt des Ziels (wer es nicht sehen darf, bekommt in der Antwort `null`).
   */
  targetVersion: {
    versionId: string;
    assetId: string;
    projectId: string;
    ref: string;
    version: number;
  } | null;
  /** SHA-256 des Listen-Thumbnails (`LIST_THUMBNAIL_KIND`); `null`, solange keins vorliegt. */
  thumbnailSha256: string | null;
};

const notFound = () => new DomainError("not_found", "Kandidaten-Set nicht gefunden");

/** Das Set; ein normales Asset mit dieser ID gilt als nicht gefunden. */
function setOf(db: Conn, id: string): Asset {
  const asset = assetsByIds(db, [id]).get(id);
  if (asset?.kind !== "candidate_set") throw notFound();
  return asset;
}

const noCandidates = (): CandidateCounts => ({
  none: 0,
  favorite: 0,
  rejected: 0,
  total: 0,
  promoted: 0,
});

/** Zähler für eine ganze Seite von Sets, eine Abfrage. */
export function candidateCountsOf(db: Conn, setIds: string[]): Map<string, CandidateCounts> {
  const result = new Map(setIds.map((id) => [id, noCandidates()]));
  if (setIds.length === 0) return result;
  const rows = db
    .select({
      setId: versions.assetId,
      mark: candidates.mark,
      n: count(),
      promoted: count(candidates.promotedVersionId),
    })
    .from(candidates)
    .innerJoin(versions, eq(versions.id, candidates.versionId))
    .where(inArray(versions.assetId, setIds))
    .groupBy(versions.assetId, candidates.mark)
    .all();
  for (const r of rows) {
    const counts = result.get(r.setId);
    if (!counts) continue;
    counts[r.mark] = r.n;
    counts.total += r.n;
    counts.promoted += r.promoted;
  }
  return result;
}

/** Ersteller des ersten Kandidaten je Set, eine Abfrage für alle Sets. */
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
 * Die ersten `SET_PREVIEW_SIZE` Thumbnails je Set (nach Kandidaten-Nummer) und ob noch eins dazukommen kann: zwei
 * Abfragen für alle Sets.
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
  // Wartende oder laufende Thumbnail-Jobs; ein gescheiterter liefert keins mehr (dann bleibt die Zelle leer).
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
    // Ist die Vorschau voll, ändert sie nur noch ein Kandidat vor ihrem letzten Bild.
    const last = shown.length >= SET_PREVIEW_SIZE ? shown.at(-1)?.number : undefined;
    result.set(id, {
      sha256s: shown.map((p) => p.sha256),
      pending: next !== undefined && (last === undefined || next < last),
    });
  }
  return result;
}

/** Die Spalten eines Assets, aus denen Ausgang und Entscheidung entstehen. */
type DecisionColumns = Pick<
  Asset,
  | "setOutcome"
  | "setOutcomeReasons"
  | "setOutcomeNote"
  | "setOutcomeBasis"
  | "setOutcomeBy"
  | "setOutcomeAt"
>;

/**
 * Der Ausgang aus den Spalten eines Assets; `null` ohne Ausgang und bei einer Entscheidung `picked` (die ist kein
 * Ausgang, ADR 0020). `userOf` kommt von `userRefLookup` über `setOutcomeBy`.
 */
export function toSetOutcome(
  row: DecisionColumns,
  userOf: (id: string | null) => UserRef | null,
): SetOutcome | null {
  if (row.setOutcome === null || row.setOutcome === "picked" || row.setOutcomeAt === null) {
    return null;
  }
  return {
    kind: row.setOutcome,
    reasons: row.setOutcomeReasons ?? [],
    note: row.setOutcomeNote ?? "",
    basis: row.setOutcomeBasis ?? [],
    by: userOf(row.setOutcomeBy),
    at: row.setOutcomeAt,
  };
}

/** Favorit, Wahl und Ziel eines Sets (ADR 0020), wie sie `setChoicesOf` liest. */
export type SetChoices = { favorite: number | null; pick: number | null; target: SetTarget | null };

const NO_CHOICES: SetChoices = { favorite: null, pick: null, target: null };

const favoriteVersion = alias(versions, "favorite_version");
const pickVersion = alias(versions, "pick_version");
const pickCandidate = alias(candidates, "pick_candidate");
const pickTargetVersion = alias(versions, "pick_target_version");
const setTarget = alias(assets, "set_target");
const setTargetProject = alias(projects, "set_target_project");

/**
 * Favorit, Wahl und Ziel je Set, eine Abfrage für alle Sets. Ein Ziel in einem anderen Projekt als das Set bleibt
 * verborgen (`target: null`, siehe `SetTarget`); `target.version` nennt die Version der Wahl nur, wenn sie im Ziel liegt.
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
          }
        : null;
      return [r.setId, { favorite: r.favorite, pick: r.pick, target }];
    }),
  );
}

/**
 * Die Entscheidung aus den Spalten eines Sets und seinen `choices`; `null` ohne. Ein alter Ausgang `refine` gilt als
 * `none` (ADR 0020). `userOf` wie bei `toSetOutcome`.
 */
export function toSetDecision(
  row: DecisionColumns,
  choices: SetChoices,
  userOf: (id: string | null) => UserRef | null,
): SetDecision | null {
  if (row.setOutcome === null || row.setOutcomeAt === null) return null;
  const { target } = choices;
  return {
    kind: row.setOutcome === "picked" ? "picked" : "none",
    pick:
      choices.pick !== null && target?.version != null
        ? {
            number: choices.pick,
            ref: target.ref,
            projectSlug: target.projectSlug,
            slug: target.slug,
            version: target.version,
          }
        : null,
    favorite: choices.favorite,
    reasons: row.setOutcomeReasons ?? [],
    note: row.setOutcomeNote ?? "",
    by: userOf(row.setOutcomeBy),
    at: row.setOutcomeAt,
  };
}

/**
 * Zähler, Ersteller, Vorschau, Ausgang, Kette und Wahl für ganze Seiten von Sets: je eine Abfrage, unabhängig von der Zahl
 * der Sets.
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
      outcome: toSetOutcome(s, decidedBy),
      derivedFrom: chain.get(s.id) ?? [],
      ...choices,
      decision: toSetDecision(s, choices, decidedBy),
    };
  });
};

export function getCandidateSet(db: Conn, id: string): CandidateSet {
  return withSetDetails(db, [setOf(db, id)])[0] as CandidateSet;
}

/**
 * Das Asset zu `value`, einer ID oder `projekt/asset`, ohne Rechte zu prüfen; `undefined`, wenn es keins gibt. Für das
 * Ziel eines Sets: Die Route prüft damit, ob der Akteur das Projekt sehen darf, bevor `createCandidateSet` es prüft.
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
 * Prüft das Ziel `value` (ID oder `projekt/asset`) eines neuen Sets im Projekt `projectId`: ein Asset der Art `asset`
 * desselben Projekts, nicht archiviert; sonst `invalid`. `label` beginnt die Meldung (geerbtes oder angegebenes Ziel).
 */
function checkTarget(db: Conn, projectId: string, value: string, label: string): string {
  const asset = findAsset(db, value);
  if (!asset) throw new DomainError("invalid", `${label}: Ziel-Asset nicht gefunden`);
  if (asset.kind !== "asset") {
    throw new DomainError("invalid", `${label}: Ziel muss ein Asset sein, kein Kandidaten-Set`);
  }
  if (asset.projectId !== projectId) {
    throw new DomainError("invalid", `${label}: Ziel-Asset muss im Projekt des Sets liegen`);
  }
  if (asset.archivedAt) {
    throw new DomainError("invalid", `${label}: Das Ziel-Asset ist archiviert`);
  }
  return asset.id;
}

/**
 * Das Ziel, das ein Set im Projekt `projectId` von seinen Vorgängern erbt (ADR 0020): das eine Ziel, das sie haben; ohne
 * Ziel bei allen `undefined`. Nennen sie verschiedene, ergibt es `invalid`: Dann sagt der Aufrufer `target`. Ein Ziel,
 * das inzwischen in einem anderen Projekt liegt, zählt nicht, wie es auch der Vorgänger selbst verbirgt
 * (`setChoicesOf`); so nennt die Meldung kein Asset, das der Aufrufer vielleicht nicht sehen darf.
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
      `Die Vorgänger in provenance.derivedFrom haben verschiedene Ziele (${refs.join(", ")}); target nennt das Ziel dieses Sets`,
    );
  }
  return distinct[0];
}

/**
 * Neues, leeres Set in einem Projekt. `provenance` ist die gemeinsame Herkunft (z. B. Werkzeug, Workflow); sie geht
 * in jeden Kandidaten ein, der später dazukommt. `provenance.derivedFrom` (`[{ ref: "projekt/set", number: 17 }]`) nennt
 * die Kandidaten, aus denen dieses Set entsteht (ADR 0014): Der Aufruf prüft sie (`resolveDerivedFrom`) und scheitert mit
 * `invalid`, ohne dass etwas entsteht. `target` (ID oder `projekt/asset`) ist das Ziel des Sets (ADR 0020): ein Asset
 * der Art `asset` im selben Projekt, nicht archiviert (sonst `invalid`); ohne `target` erbt ein Set mit `derivedFrom` das
 * eine Ziel seiner Vorgänger in diesem Projekt (verschiedene: `invalid`, die Meldung nennt sie). Das Ziel ändert sich
 * danach nicht mehr. `tags` entstehen wie bei `createAsset` mit dem Set; ein ungültiger Tag lässt das Anlegen scheitern.
 * `audit`: genau eine Zeile `candidate_set.created` (`createAsset` läuft ohne Kontext).
 */
export function createCandidateSet(
  db: Conn,
  input: Omit<AssetInput, "type"> & { provenance?: Record<string, unknown>; target?: string },
  audit?: AuditContext,
): CandidateSet {
  const { provenance, target, ...asset } = input;
  return db.transaction((tx) => {
    const project = getProject(tx, asset.project);
    const shared =
      provenance && "derivedFrom" in provenance
        ? { ...provenance, derivedFrom: resolveDerivedFrom(tx, project, provenance.derivedFrom) }
        : (provenance ?? {});
    let targetId: string | undefined;
    if (target !== undefined) {
      targetId = checkTarget(tx, project.id, target, "target");
    } else {
      const inherited = inheritedTarget(tx, project.id, storedDerivedFrom(shared));
      if (inherited) targetId = checkTarget(tx, project.id, inherited, "Ziel der Vorgänger");
    }
    const created = createAsset(tx, {
      ...asset,
      project: project.id,
      kind: "candidate_set",
      sharedProvenance: shared,
    });
    if (targetId) {
      tx.update(assets).set({ setTargetId: targetId }).where(eq(assets.id, created.id)).run();
    }
    recordAudit(tx, audit, () => {
      const derivedFrom = storedDerivedFrom(shared).length;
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

/** Sets eines Projekts, neueste zuerst, mit Zählern; blättert wie `listAssets`. */
export function listCandidateSets(
  db: Conn,
  filter: { project: string; archive?: ArchiveFilter; cursor?: string; limit?: number },
) {
  const page = listAssets(db, { ...filter, kind: "candidate_set" });
  return { items: withSetDetails(db, page.items), nextCursor: page.nextCursor };
}

// ---------------------------------------------------------------- Herkunftskette

/** Wie ein Verweis aus `provenance.derivedFrom` in `shared_provenance` steht; die `set`-ID zählt, die Ref war die von damals. */
type StoredDerivedFrom = { ref: string; number: number; set: string };

const DerivedFromInput = z
  .array(z.object({ ref: z.string().min(1), number: z.number().int().min(1) }))
  .max(DERIVED_FROM_MAX);

/** Das Set zu `ref` (`projekt/set`) im Projekt `project` mit der Nummer seines jüngsten Kandidaten; sonst `undefined`. */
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
 * Prüft `provenance.derivedFrom` eines neuen Sets im Projekt `project` und liefert, was in `shared_provenance` steht:
 * je Verweis die Ref, die Nummer und die ID des Sets (die Ref ändert sich beim Umbenennen oder Verschieben, die ID nicht).
 * Ein Verweis nennt ein Kandidaten-Set **desselben Projekts** (wie beim Übernehmen: So verrät die Antwort nie Name oder
 * Link eines Sets, das ein auf Projekte beschränktes Token nicht sehen darf) und einen Kandidaten, den es gibt.
 * Ein unbekanntes Set, eines aus einem fremden Projekt und ein Asset, das kein Set ist, ergeben dieselbe Meldung; bei
 * einem Kandidaten, den das Set nicht hat, nennt sie die gültigen Nummern. Doppelte Verweise zählen einmal, die
 * Reihenfolge bleibt.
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
      `provenance.derivedFrom: erwartet eine Liste (höchstens ${DERIVED_FROM_MAX}) von { ref: "projekt/set", number: 17 }`,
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
        `provenance.derivedFrom: „${ref}“ ist kein Kandidaten-Set in diesem Projekt`,
      );
    }
    if (number > set.last) {
      throw new DomainError(
        "invalid",
        set.last === 0
          ? `provenance.derivedFrom: „${ref}“ hat noch keine Kandidaten`
          : `provenance.derivedFrom: „${ref}“ hat keinen Kandidaten ${number}; vorhanden sind 1 bis ${set.last}`,
      );
    }
    if (seen.has(`${set.id}#${number}`)) continue;
    seen.add(`${set.id}#${number}`);
    result.push({ ref: `${project.slug}/${set.slug}`, number, set: set.id });
  }
  return result;
}

/**
 * Die Verweise aus `shared_provenance.derivedFrom`, die `resolveDerivedFrom` abgelegt hat. Was anders aussieht (ein freies
 * `derivedFrom` aus der Zeit davor, von Hand geändert), zählt nicht: Lesen bricht daran nie.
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
 * Die Kette je Set, mit Ref, Slugs und Name von heute: eine Abfrage für alle Vorgänger einer Seite. Ein Vorgänger in einem
 * anderen Projekt als das Set (eines der beiden wurde verschoben) bleibt verborgen: Das Projekt ist die Grenze der Rechte,
 * und diese Antwort kennt den Aufrufer nicht. Verschiebt man beide, ist die Kette wieder da.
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

// ---------------------------------------------------------------- Kandidaten lesen

const promotedVersion = alias(versions, "promoted_version");
const promotedAsset = alias(assets, "promoted_asset");
const promotedProject = alias(projects, "promoted_project");
const targetVersion = alias(versions, "target_version");
const targetAsset = alias(assets, "target_asset");
const targetProject = alias(projects, "target_project");

/**
 * Versionen samt Kandidaten-Zeile; `where` grenzt ein, sortiert wird nach Nummer. Die `metadata` kommt ohne `auto.raw`
 * (siehe `listVersionColumns`); wer die vollständigen Metadaten braucht (Übernehmen), liest sie gesondert.
 */
const candidateSelect = (db: Conn) =>
  db
    .select({
      version: listVersionColumns(),
      mark: candidates.mark,
      markedBy: candidates.markedBy,
      markedAt: candidates.markedAt,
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

/** Dateien, Ersteller, Markierende und Thumbnails für alle Zeilen auf einmal. */
function toCandidates(db: Conn, rows: CandidateRow[]): Candidate[] {
  if (rows.length === 0) return [];
  const details = withVersionDetails(
    db,
    rows.map((r) => r.version),
  );
  const userOf = userRefLookup(
    db,
    rows.flatMap((r) => [r.markedBy, r.promotedBy]),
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
      mark: r.mark,
      markedBy: userOf(r.markedBy),
      markedAt: r.markedAt,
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

/** Kandidaten per ID in der Reihenfolge von `ids`; jede muss zum Set gehören. */
function candidatesOf(db: Conn, setId: string, ids: string[]): Candidate[] {
  const unique = [...new Set(ids)];
  const rows = candidateSelect(db)
    .where(and(eq(versions.assetId, setId), inArray(versions.id, unique)))
    .all();
  const found = new Set(rows.map((r) => r.version.id));
  const missing = unique.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new DomainError("invalid", `Keine Kandidaten dieses Sets: ${missing.join(", ")}`);
  }
  const byId = new Map(toCandidates(db, rows).map((c) => [c.id, c]));
  return unique.map((id) => byId.get(id) as Candidate);
}

/**
 * Kandidaten eines Sets nach Nummer (älteste zuerst), optional nur mit einer Markierung. `cursor` ist die Nummer des
 * letzten Kandidaten der vorigen Seite.
 */
export function listCandidates(
  db: Conn,
  setId: string,
  filter: { mark?: CandidateMark; cursor?: string; limit?: number } = {},
) {
  setOf(db, setId);
  const limit = filter.limit ?? 100;
  if (filter.cursor !== undefined && !/^\d{1,9}$/.test(filter.cursor)) {
    throw new DomainError("invalid", "Ungültiger Cursor");
  }
  const rows = candidateSelect(db)
    .where(
      and(
        eq(versions.assetId, setId),
        filter.mark ? eq(candidates.mark, filter.mark) : undefined,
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

// ---------------------------------------------------------------- Kandidaten anlegen und markieren

/**
 * Legt bis zu `CANDIDATES_PER_REQUEST` Kandidaten in einem Zug an (alle oder keiner); die Blobs müssen hochgeladen
 * sein. Die gemeinsame Herkunft des Sets geht in jede Kandidaten-Herkunft ein, deren eigene Werte gewinnen.
 */
export function addCandidates(
  db: Conn,
  setId: string,
  inputs: VersionInput[],
  createdBy?: string,
): Candidate[] {
  if (inputs.length === 0) throw new DomainError("invalid", "Mindestens ein Kandidat");
  if (inputs.length > CANDIDATES_PER_REQUEST) {
    throw new DomainError(
      "invalid",
      `Höchstens ${CANDIDATES_PER_REQUEST} Kandidaten je Request, es waren ${inputs.length}`,
    );
  }
  return db.transaction((tx) => {
    setOf(tx, setId);
    // Alle fehlenden Blobs auf einmal melden, nicht nur die des ersten Kandidaten.
    const missing = missingBlobs(tx, inputs);
    if (missing.length > 0) {
      throw new DomainError("invalid", `Unbekannte Blobs: ${missing.join(", ")}`);
    }
    const created = inputs.map((input) =>
      insertVersion(tx, { ...input, assetId: setId, createdBy }),
    );
    // Nur ein neuer Prompt ändert den Index des Sets; meist kommt er ohnehin erst mit dem Metadaten-Job.
    const prompts = created.map((v) => ({ versionId: v.id, before: "", after: v.searchPrompt }));
    if (setPromptsChanged(tx, setId, prompts)) indexAsset(tx, setId);
    return candidatesOf(
      tx,
      setId,
      created.map((v) => v.id),
    );
  });
}

/**
 * Markiert einen oder mehrere Kandidaten (Favorit, verworfen oder wieder `none`). Kandidaten, die schon so markiert
 * sind, bleiben unverändert; eine Änderung zählt als Aktivität des Sets.
 */
export function markCandidates(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  input: { ids: string[]; mark: CandidateMark },
): Candidate[] {
  if (!CANDIDATE_MARKS.includes(input.mark)) {
    throw new DomainError("invalid", `Ungültige Markierung „${input.mark}“`);
  }
  return db.transaction((tx) => {
    setOf(tx, setId);
    const changed = candidatesOf(tx, setId, input.ids).filter((c) => c.mark !== input.mark);
    if (changed.length > 0) {
      tx.update(candidates)
        .set({ mark: input.mark, markedBy: actor.userId, markedAt: new Date() })
        .where(
          inArray(
            candidates.versionId,
            changed.map((c) => c.id),
          ),
        )
        .run();
      touchAsset(tx, setId);
    }
    return candidatesOf(tx, setId, input.ids);
  });
}

// ---------------------------------------------------------------- Ausgang eines Laufs

/**
 * Das Set, wenn es nicht archiviert ist; ein archiviertes Set ändert weder Ausgang noch Favorit noch Entscheidung (wie
 * beim Übernehmen). `purpose` ergänzt die Meldung.
 */
function activeSetOf(db: Conn, id: string, purpose = "für den Ausgang"): Asset {
  const set = setOf(db, id);
  if (set.archivedAt) {
    throw new DomainError(
      "conflict",
      `Das Set ist archiviert; ${purpose} erst wiederherstellen`,
      "set_archived",
    );
  }
  return set;
}

/** Gründe und Notiz eines Ausgangs oder einer Entscheidung `none`: nur bekannte Gründe, jeder einmal, in Listenreihenfolge. */
function checkReasons(input: { reasons?: readonly OutcomeReason[]; note?: string }) {
  const unknown = (input.reasons ?? []).filter((r) => !OUTCOME_REASONS.includes(r));
  if (unknown.length > 0) {
    throw new DomainError("invalid", `Ungültige Gründe: ${unknown.join(", ")}`);
  }
  const note = input.note ?? "";
  if (note.length > OUTCOME_NOTE_MAX_LENGTH) {
    throw new DomainError("invalid", `Die Notiz hat höchstens ${OUTCOME_NOTE_MAX_LENGTH} Zeichen`);
  }
  return { reasons: OUTCOME_REASONS.filter((r) => input.reasons?.includes(r)), note };
}

/**
 * Hält den Ausgang des Laufs am Set fest (F-25, ADR 0014): „Neuer Lauf“ (`refine`) oder „Keiner passt“ (`none`), mit
 * Gründen (einmal je Lauf, in der Reihenfolge von `OUTCOME_REASONS`) und Notiz. Ein vorhandener Ausgang wird ersetzt, samt
 * Urheber und Zeit: Wer erneut entscheidet, öffnet den Punkt für den Agenten neu. Die Favoriten zum Zeitpunkt der
 * Entscheidung werden die `basis`; sie bleibt, auch wenn später anders markiert wird. Mit `rejectAll` werden in derselben
 * Transaktion alle noch offenen Kandidaten verworfen (ohne Markierung und nicht übernommen; Favoriten und schon
 * Verworfene bleiben): Scheitert etwas, ändert sich nichts. Hat das Set eine Wahl (ADR 0020, Favorit des Agenten oder
 * `picked`), wird ihre Version im Ziel verworfen wie bei `decideSet` mit `none`. Ein archiviertes Set ergibt `conflict`
 * (`set_archived`), ein Asset oder eine unbekannte ID `not_found`. `actor.audit`: eine Zeile `set.outcome_set` bei jedem Aufruf (auch mit
 * demselben Ausgang, dann mit `replaced`), mit der Zahl der verworfenen Kandidaten, nie mit der Notiz.
 */
export function setCandidateSetOutcome(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  input: {
    kind: SetOutcomeKind;
    reasons?: readonly OutcomeReason[];
    note?: string;
    rejectAll?: boolean;
  },
): CandidateSet {
  if (!RUN_OUTCOMES.includes(input.kind)) {
    throw new DomainError("invalid", `Ungültiger Ausgang „${input.kind}“`);
  }
  const { reasons, note } = checkReasons(input);
  return db.transaction((tx) => {
    const set = activeSetOf(tx, setId);
    const basis = tx
      .select({ number: versions.number })
      .from(candidates)
      .innerJoin(versions, eq(versions.id, candidates.versionId))
      .where(and(eq(versions.assetId, setId), eq(candidates.mark, "favorite")))
      .orderBy(asc(versions.number))
      .all()
      .map((r) => r.number);
    // Ein Set mit Wahl (ADR 0020) verwirft sie wie `decideSet` mit `none`; ein alter `refine` gilt dort als `none`.
    rejectPick(tx, actor, set, note);
    const now = new Date();
    let rejected = 0;
    if (input.rejectAll) {
      ({ changes: rejected } = tx
        .update(candidates)
        .set({ mark: "rejected", markedBy: actor.userId, markedAt: now })
        .where(
          and(
            eq(candidates.mark, "none"),
            isNull(candidates.promotedVersionId),
            inArray(
              candidates.versionId,
              tx.select({ id: versions.id }).from(versions).where(eq(versions.assetId, setId)),
            ),
          ),
        )
        .run());
    }
    // `updated_at` rückt von selbst vor: Der Ausgang zählt als Aktivität des Sets.
    tx.update(assets)
      .set({
        setOutcome: input.kind,
        setOutcomeReasons: reasons,
        setOutcomeNote: note,
        setOutcomeBasis: basis,
        setOutcomeBy: actor.userId,
        setOutcomeAt: now,
      })
      .where(eq(assets.id, setId))
      .run();
    recordAudit(tx, actor.audit, () => ({
      action: "set.outcome_set",
      ...assetTarget(tx, setId),
      details: {
        outcome: input.kind,
        reasons,
        basis: basis.slice(0, AUDIT_BASIS_MAX),
        basisCount: basis.length,
        rejectAll: input.rejectAll === true,
        rejected,
        ...(set.setOutcome === null
          ? {}
          : { replaced: { outcome: set.setOutcome, byId: set.setOutcomeBy } }),
      },
    }));
    return getCandidateSet(tx, setId);
  });
}

/**
 * Nimmt den Ausgang zurück: Der Punkt entfällt auch für den Agenten. Markierungen, die dazu gesetzt wurden, bleiben. Ohne
 * Ausgang ändert sich nichts; sonst wie `setCandidateSetOutcome` (archiviert: `conflict`, kein Set: `not_found`). Eine
 * Entscheidung mit Wahl (ADR 0020: `picked` oder `none` an einem Set mit Favorit oder Wahl) bleibt: `conflict`
 * (`set_decided`); sonst überschriebe der nächste Favorit des Agenten die Wahl eines Menschen.
 * `audit`: `set.outcome_cleared` mit dem bisherigen Ausgang, nur wenn einer bestand.
 */
export function clearCandidateSetOutcome(
  db: Conn,
  setId: string,
  audit?: AuditContext,
): CandidateSet {
  return db.transaction((tx) => {
    const set = activeSetOf(tx, setId);
    if (set.setOutcome !== null && (set.setOutcome === "picked" || set.setPickId !== null)) {
      throw new DomainError(
        "conflict",
        "Eine Entscheidung mit Wahl lässt sich nicht zurücknehmen; eine neue Entscheidung ersetzt sie (PUT /candidate-sets/{id}/decision)",
        "set_decided",
      );
    }
    if (set.setOutcome !== null) {
      tx.update(assets)
        .set({
          setOutcome: null,
          setOutcomeReasons: null,
          setOutcomeNote: null,
          setOutcomeBasis: null,
          setOutcomeBy: null,
          setOutcomeAt: null,
        })
        .where(eq(assets.id, setId))
        .run();
      const previous = { outcome: set.setOutcome, byId: set.setOutcomeBy };
      recordAudit(tx, audit, () => ({
        action: "set.outcome_cleared",
        ...assetTarget(tx, setId),
        details: { previous },
      }));
    }
    return getCandidateSet(tx, setId);
  });
}

/**
 * Die Sets unter `decided` (ID und Zeit der Entscheidung in Millisekunden), auf die ein Folge-Set folgte: ein Set mit
 * `provenance.derivedFrom` darauf, das nach der Entscheidung angelegt wurde. Damit endet das Warten auf den Agenten.
 * Auch ein archiviertes Folge-Set zählt. Eine Abfrage über die Sets, die seit der ältesten Entscheidung entstanden und
 * `derivedFrom` nennen; gelesen wird die Herkunft mit `storedDerivedFrom`.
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

// ---------------------------------------------------------------- Übernehmen

/**
 * Legt den Kandidaten als neue, aktuelle Version von `targetId` an, wie beim Übernehmen: dieselben Blobs, Notiz,
 * `metadata` (vollständig, samt `auto`) und Renditions des Kandidaten, Herkunft die des Kandidaten plus
 * `candidate: { set, number }`, Ersteller der des Kandidaten, Status Entwurf. Ohne Index und Jobs (Sache des Aufrufers).
 */
function copyCandidate(
  tx: Conn,
  setId: string,
  candidate: Candidate,
  into: { targetId: string; metadata: Record<string, unknown>; createdAt?: Date },
): string {
  const version = insertVersion(tx, {
    assetId: into.targetId,
    files: candidate.files.map((f) => ({ path: f.path, sha256: f.sha256, role: f.role })),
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

/** Ziel beim Übernehmen: ein neues Asset im Projekt des Sets oder neue Versionen eines bestehenden Assets. */
export type PromoteTarget =
  | { kind: "new-asset"; name: string; slug?: string; description?: string }
  | { kind: "new-version"; assetId: string };

/**
 * Übernimmt Kandidaten (F-22) in der angegebenen Reihenfolge als neue Versionen des Ziels. Jede neue Version verweist
 * auf dieselben Blobs und bekommt Notiz, Metadaten (samt `auto`) und Renditions des Kandidaten, braucht also nichts
 * neu zu berechnen. Ihre Herkunft ist die des Kandidaten plus `candidate: { set, number }`, Ersteller bleibt, wer
 * den Kandidaten angelegt hat; wer übernimmt, steht in `promoted_by` (beim Admin-Token leer), mit einem gemeinsamen
 * Zeitpunkt für alle Kandidaten der Anfrage. Jeder Kandidat lässt sich nur einmal übernehmen. Ein archiviertes Set und ein
 * archiviertes Ziel-Asset ergeben `conflict` (`set_archived`, `target_archived`): erst wiederherstellen. Die gelieferten
 * Versionen haben wie Listen kein `auto.raw` (siehe `listVersionColumns`). `actor.audit`: eine Zeile
 * `candidates.promoted` am Set; bei Ziel neues Asset davor `asset.created` (`createAsset` mit dem Kontext, ADR 0018).
 */
export function promoteCandidates(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  input: { ids: string[]; target: PromoteTarget },
): { asset: Asset; versions: Version[] } {
  if (input.ids.length === 0) throw new DomainError("invalid", "Mindestens ein Kandidat");
  if (new Set(input.ids).size !== input.ids.length) {
    throw new DomainError("invalid", "Jeden Kandidaten nur einmal angeben");
  }
  return db.transaction((tx) => {
    const set = setOf(tx, setId);
    if (set.archivedAt) {
      throw new DomainError(
        "conflict",
        "Das Set ist archiviert; zum Übernehmen erst wiederherstellen",
        "set_archived",
      );
    }
    const chosen = candidatesOf(tx, setId, input.ids);
    // Die Kandidaten aus `candidatesOf` haben keine `auto.raw`; die neue Version bekommt die Metadaten vollständig.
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
        `Bereits übernommen: Kandidat ${done.map((c) => c.number).join(", ")}`,
      );
    }

    let targetId: string;
    const { target } = input;
    if (target.kind === "new-asset") {
      const { kind: _, ...asset } = target;
      targetId = createAsset(tx, { ...asset, project: set.projectId }, actor.audit).id;
    } else {
      const asset = tx
        .select({
          id: assets.id,
          kind: assets.kind,
          projectId: assets.projectId,
          archivedAt: assets.archivedAt,
        })
        .from(assets)
        .where(eq(assets.id, target.assetId))
        .get();
      if (!asset) throw new DomainError("invalid", "Ziel-Asset nicht gefunden");
      if (asset.kind !== "asset") {
        throw new DomainError("invalid", "Ziel muss ein Asset sein, kein Kandidaten-Set");
      }
      if (asset.projectId !== set.projectId) {
        throw new DomainError("invalid", "Ziel-Asset muss im Projekt des Sets liegen");
      }
      if (asset.archivedAt) {
        throw new DomainError(
          "conflict",
          "Das Ziel-Asset ist archiviert; zum Übernehmen erst wiederherstellen",
          "target_archived",
        );
      }
      targetId = asset.id;
    }

    // Ein Zeitpunkt für die ganze Anfrage: `promoted_at` und zugleich `created_at` der neuen Versionen.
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
          target: {
            assetId: targetId,
            ref: assetTarget(tx, targetId).target.ref,
            isNew: target.kind === "new-asset",
          },
          versionNumbers: created.map((id) => numbers.get(id) as number),
        },
      };
    });
    // Wie in Listen ohne `auto.raw`: Die Antwort nennt bis zu 100 Versionen; die rohen Chunks stehen in jeder einzeln.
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

// ---------------------------------------------------------------- Favorit und Entscheidung (ADR 0020)

/** Was ein Favorit oder eine Entscheidung ergab: das Set und die neu angelegten Versionen im Ziel (für ihre Jobs). */
export type PickResult = { set: CandidateSet; createdVersionIds: string[] };

/** Was `makePick` tat: das Ziel und die Version des Kandidaten dort. */
type Picked = {
  candidate: Candidate;
  targetId: string;
  /** Das Ziel entstand eben (Name aus dem Set, `suggestName`). */
  targetIsNew: boolean;
  versionId: string;
  versionNumber: number;
  /** Die Version wurde angelegt; sonst lag sie schon im Ziel und wurde wieder aktuell. */
  created: boolean;
};

/** Der Kandidat `number` des Sets; `invalid`, wenn es ihn nicht gibt. */
function candidateByNumber(db: Conn, setId: string, number: number): Candidate {
  const [candidate] = toCandidates(
    db,
    candidateSelect(db)
      .where(and(eq(versions.assetId, setId), eq(versions.number, number)))
      .all(),
  );
  if (!candidate) {
    throw new DomainError("invalid", `Das Set hat keinen Kandidaten ${number}`);
  }
  return candidate;
}

/** Die Nummer der Version mit der ID `id`; `null` ohne. */
function numberOf(db: Conn, id: string | null): number | null {
  if (id === null) return null;
  return (
    db.select({ n: versions.number }).from(versions).where(eq(versions.id, id)).get()?.n ?? null
  );
}

/** Der Status der Version mit der ID `id`. */
const statusOf = (db: Conn, id: string) =>
  db.select({ status: versions.status }).from(versions).where(eq(versions.id, id)).get()?.status;

/**
 * „Keiner passt“ an einem Set mit Wahl (ADR 0020): Die Version der Wahl im Ziel wird verworfen, mit `note` als
 * Begründung. Eine schon verworfene bleibt, wie sie ist; ein Ziel, das inzwischen in einem anderen Projekt liegt, ändert
 * das Set nicht (wie `checkPickTarget`), die Entscheidung gilt trotzdem. Ohne Wahl geschieht nichts.
 */
function rejectPick(tx: Conn, actor: CandidateActor, set: Asset, note: string) {
  const number = numberOf(tx, set.setPickId);
  if (number === null) return;
  const pick = candidateByNumber(tx, set.id, number).targetVersion;
  if (pick && pick.projectId === set.projectId && statusOf(tx, pick.versionId) !== "rejected") {
    setVersionStatus(tx, actor, pick.assetId, pick.version, { status: "rejected", reason: note });
  }
}

/**
 * Das Ziel eines Sets nimmt eine Wahl auf: nicht archiviert (`conflict`, `target_archived`) und im Projekt des Sets
 * (`conflict`, `target_moved`: es wurde verschoben, und das Set schreibt nicht in ein anderes Projekt).
 */
function checkPickTarget(db: Conn, set: Asset, targetId: string) {
  const target = db
    .select({ projectId: assets.projectId, archivedAt: assets.archivedAt })
    .from(assets)
    .where(eq(assets.id, targetId))
    .get();
  if (!target) throw new Error(`Ziel ${targetId} des Sets ${set.id} fehlt`);
  if (target.archivedAt) {
    throw new DomainError(
      "conflict",
      "Das Ziel-Asset des Sets ist archiviert; erst wiederherstellen",
      "target_archived",
    );
  }
  if (target.projectId !== set.projectId) {
    throw new DomainError(
      "conflict",
      "Das Ziel-Asset des Sets liegt inzwischen in einem anderen Projekt; zurück verschieben oder ein neues Set anlegen",
      "target_moved",
    );
  }
}

/**
 * Macht den Kandidaten `number` zur Wahl des Sets (ADR 0020): Liegt er schon als Version im Ziel (`target_version_id`),
 * wird diese wieder aktuell; sonst wird er wie beim Übernehmen eine neue, aktuelle Version des Ziels (`copyCandidate`).
 * Hat das Set noch kein Ziel, entsteht vorher eines im Projekt des Sets, benannt nach dem Set ohne Laufangabe
 * (`suggestName`; `audit`: `asset.created`), und wird das Ziel des Sets. Ohne eigene Transaktion, ohne Jobs.
 */
function makePick(tx: Conn, set: Asset, number: number, audit?: AuditContext): Picked {
  const candidate = candidateByNumber(tx, set.id, number);
  let targetIsNew = false;
  let place: { targetId: string; versionId: string; versionNumber: number; created: boolean };
  if (candidate.targetVersion) {
    const { assetId, versionId, version } = candidate.targetVersion;
    checkPickTarget(tx, set, assetId);
    makeVersionCurrent(tx, assetId, version);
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
    // Die Kandidaten aus `candidateSelect` haben kein `auto.raw`; die neue Version bekommt die Metadaten vollständig.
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
  return { ...place, candidate, targetIsNew };
}

/** Die Art des Benutzers `userId`; `undefined` beim Admin-Token (`null`). */
const kindOf = (db: Conn, userId: string | null) =>
  userId === null
    ? undefined
    : db.select({ kind: users.kind }).from(users).where(eq(users.id, userId)).get()?.kind;

/** Ziel und Version einer Wahl für das Audit-Log. */
const pickTargetOf = (tx: Conn, picked: Picked) => ({
  target: {
    assetId: picked.targetId,
    ref: assetTarget(tx, picked.targetId).target.ref,
    isNew: picked.targetIsNew,
  },
  versionNumber: picked.versionNumber,
});

/**
 * Der Agent setzt seinen Favoriten im Set (ADR 0020): Kandidat `number` wird die Wahl (`makePick`: eine neue, aktuelle
 * Version des Ziels oder seine schon vorhandene dort wieder aktuell, ohne Ziel ein neues Asset) und der Favorit; ein
 * früherer Favorit wird so ersetzt. Nur Benutzer der Art `agent` (sonst `forbidden`, `agent_only`, auch beim
 * Admin-Token); ein entschiedenes Set (irgendein `set_outcome`, auch ein alter Ausgang) ergibt `conflict`
 * (`set_decided`), ein archiviertes `set_archived`, ein unbekannter Kandidat `invalid`. Alles in einer Transaktion.
 * `actor.audit`: `set.favorite_set`, dazu `asset.created` für ein neues Ziel. Die Jobs einer neuen Version reiht
 * `favorite` ein (`versions.ts`).
 */
export function setFavorite(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  number: number,
): PickResult {
  return db.transaction((tx) => {
    if (kindOf(tx, actor.userId) !== "agent") {
      throw new DomainError(
        "forbidden",
        "Nur Agenten setzen einen Favoriten; Menschen entscheiden mit PUT /candidate-sets/{id}/decision",
        "agent_only",
      );
    }
    const set = activeSetOf(tx, setId, "für einen Favoriten");
    if (set.setOutcome !== null) {
      throw new DomainError(
        "conflict",
        "Das Set ist schon entschieden; für einen neuen Favoriten ein Folge-Set anlegen",
        "set_decided",
      );
    }
    const previous = numberOf(tx, set.setFavoriteId);
    const picked = makePick(tx, set, number, actor.audit);
    tx.update(assets).set({ setFavoriteId: picked.candidate.id }).where(eq(assets.id, setId)).run();
    recordAudit(tx, actor.audit, () => ({
      action: "set.favorite_set",
      ...assetTarget(tx, setId),
      details: { number, ...pickTargetOf(tx, picked), created: picked.created, previous },
    }));
    return {
      set: getCandidateSet(tx, setId),
      createdVersionIds: picked.created ? [picked.versionId] : [],
    };
  });
}

/** Eine Entscheidung (ADR 0020): einen Kandidaten nehmen (`picked`) oder „Keiner passt“ (`none`) mit Gründen und Notiz. */
export type DecisionInput =
  | { kind: "picked"; number: number }
  | { kind: "none"; reasons?: readonly OutcomeReason[]; note?: string };

/** Der Text des Threads, wenn ein Mensch einen anderen Kandidaten als den Favoriten des Agenten nimmt. */
export const pickThreadBody = (pick: number, favorite: number) =>
  `Gewählt: #${pick} statt deines Favoriten #${favorite}.`;

/**
 * Ein Mensch entscheidet über das Set (ADR 0020); eine frühere Entscheidung (auch ein alter Ausgang) wird ersetzt, samt
 * Art, Gründen, Notiz, Urheber und Zeit. Nicht für Benutzer der Art `agent` (`forbidden`, `agent_decision_forbidden`);
 * ein archiviertes Set ergibt `conflict` (`set_archived`).
 *
 * - `picked`: Kandidat `number` wird die Wahl (`makePick`). War seine Version im Ziel verworfen, setzt der Mensch sie auf
 *   Entwurf zurück. Gibt es einen Favoriten, wird ein offener Thread „Gewählt: … statt …“ einer früheren Wahl erledigt;
 *   weicht die Wahl vom Favoriten ab, entsteht an ihrer Version ein neuer, Autor ist der Mensch.
 * - `none`: Gibt es eine Wahl, wird ihre Version im Ziel verworfen, mit der Notiz als Begründung (eine schon verworfene
 *   bleibt, wie sie ist; spätere Versionen auch; ein Ziel in einem anderen Projekt bleibt unberührt). Die Wahl bleibt
 *   gespeichert.
 *
 * Alles in einer Transaktion. `actor.audit`: `set.decided` mit Art, Nummer und der ersetzten Entscheidung, dazu
 * `asset.created` für ein neues Ziel und `version.status_changed` für einen Statuswechsel. Die Jobs einer neuen Version
 * reiht `decide` ein (`versions.ts`).
 */
export function decideSet(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  input: DecisionInput,
): PickResult {
  if (!SET_DECISIONS.includes(input.kind)) {
    throw new DomainError("invalid", `Ungültige Entscheidung „${input.kind}“`);
  }
  const { reasons, note } =
    input.kind === "none" ? checkReasons(input) : { reasons: [] as OutcomeReason[], note: "" };
  return db.transaction((tx) => {
    if (kindOf(tx, actor.userId) === "agent") {
      throw new DomainError(
        "forbidden",
        "Agenten entscheiden nicht über ein Set; sie setzen ihren Favoriten (PUT /candidate-sets/{id}/favorite)",
        "agent_decision_forbidden",
      );
    }
    const set = activeSetOf(tx, setId, "für eine Entscheidung");
    const statusActor = { userId: actor.userId, audit: actor.audit };
    let picked: Picked | undefined;
    let number = numberOf(tx, set.setPickId);
    if (input.kind === "picked") {
      picked = makePick(tx, set, input.number, actor.audit);
      number = input.number;
      if (statusOf(tx, picked.versionId) === "rejected") {
        setVersionStatus(tx, statusActor, picked.targetId, picked.versionNumber, {
          status: "draft",
        });
      }
      const favorite = numberOf(tx, set.setFavoriteId);
      if (favorite !== null) answerFavorite(tx, actor.userId, set, picked, favorite);
    } else {
      rejectPick(tx, statusActor, set, note);
    }
    // `updated_at` rückt von selbst vor: Die Entscheidung zählt als Aktivität des Sets.
    tx.update(assets)
      .set({
        setOutcome: input.kind,
        setOutcomeReasons: reasons,
        setOutcomeNote: note,
        setOutcomeBasis: [],
        setOutcomeBy: actor.userId,
        setOutcomeAt: new Date(),
      })
      .where(eq(assets.id, setId))
      .run();
    recordAudit(tx, actor.audit, () => ({
      action: "set.decided",
      ...assetTarget(tx, setId),
      details: {
        kind: input.kind,
        number,
        reasons,
        ...(picked ? pickTargetOf(tx, picked) : {}),
        ...(set.setOutcome === null
          ? {}
          : { replaced: { kind: set.setOutcome, byId: set.setOutcomeBy } }),
      },
    }));
    return {
      set: getCandidateSet(tx, setId),
      createdVersionIds: picked?.created ? [picked.versionId] : [],
    };
  });
}

/**
 * Der Thread zur Wahl eines Menschen, wenn der Agent einen Favoriten hat: Ein offener Thread „Gewählt: … statt …“ einer
 * früheren Wahl wird erledigt; weicht die Wahl vom Favoriten ab, entsteht an ihrer Version im Ziel ein neuer, Autor ist
 * der Mensch (`userId`, beim Admin-Token leer), und das Set merkt ihn sich. Steht der offene Thread schon an der Version
 * dieser Wahl (dieselbe Wahl noch einmal, der Favorit ändert sich nach einer Entscheidung nicht), bleibt er, wie er ist.
 */
function answerFavorite(
  tx: Conn,
  userId: string | null,
  set: Asset,
  picked: Picked,
  favorite: number,
) {
  const actor = { userId, mayModerate: false };
  const threadId = set.setPickThreadId;
  if (threadId !== null) {
    const thread = tx
      .select({ state: comments.state, versionId: comments.versionId })
      .from(comments)
      .where(eq(comments.id, threadId))
      .get();
    if (thread?.state === "open") {
      if (thread.versionId === picked.versionId) return;
      resolveComment(tx, actor, threadId);
    }
  }
  if (favorite === picked.candidate.number) return;
  const comment = createComment(tx, actor, {
    assetId: picked.targetId,
    version: picked.versionNumber,
    body: pickThreadBody(picked.candidate.number, favorite),
  });
  tx.update(assets).set({ setPickThreadId: comment.id }).where(eq(assets.id, set.id)).run();
}
