// Kandidaten-Sets (F-20–F-22, ADR 0006): Ein Set ist ein Asset der Art `candidate_set`, jeder Kandidat eine Version
// davon. Metadaten, Thumbnails, Renditions, Kommentare und Volltext laufen dadurch wie bei jeder Version.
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
 * Wer behält, einen Favoriten setzt oder entscheidet: ein Benutzer oder das Admin-Token (`userId: null`). `audit`: Kontext
 * für das Audit-Log (ADR 0018).
 */
export type CandidateActor = { userId: string | null; audit?: AuditContext };

/** Anzahl der Kandidaten eines Sets, insgesamt und davon als eigenes Asset behalten (ADR 0020). */
export type CandidateCounts = { total: number; kept: number };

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
 * `version` ist die Nummer der Version der Wahl dort, `null` ohne Wahl; `currentVersion` die aktuelle Version des Ziels,
 * `null` ohne Version (ADR 0021: Weicht sie von `version` ab, hat etwas die Wahl verdrängt, und „Nehmen“ holt sie zurück).
 * Ein Ziel in einem anderen Projekt als das Set (es wurde verschoben) bleibt verborgen, wie ein Vorgänger in
 * `derivedFrom`: Das Projekt ist die Grenze der Rechte.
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
  currentVersion: number | null;
};

/**
 * Die Wahl in einer Entscheidung (ADR 0020, ADR 0021): `number` ist immer gesetzt. Ref und Slugs nennen das Ziel, `null`
 * heißt: noch kein Ziel. `version` ist die Version der Wahl dort (bei `none` die verworfene), `null` heißt: noch nicht
 * gebaut (in einem Rohmaterial-Set).
 */
export type SetDecisionPick = {
  number: number;
  ref: string | null;
  projectSlug: string | null;
  slug: string | null;
  version: number | null;
};

/**
 * Die Entscheidung eines Menschen über ein Set (ADR 0020): `picked` oder `none`. `pick` ist die gespeicherte Wahl
 * (`SetDecisionPick`), `null` ohne Wahl oder mit verborgenem Ziel (siehe `SetTarget`); `favorite` die Nummer des
 * Favoriten des Agenten. `by` ist `null` beim Admin-Token.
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
 * Ein Set ist ein Asset; `sharedProvenance` ist seine gemeinsame Herkunft.
 *
 * - `creator`: Ein Set hat keinen eigenen Ersteller (nur Kandidaten haben `createdBy`); es ist der des ersten Kandidaten,
 *   `null` ohne Kandidaten oder ohne Benutzer (Admin-Token).
 * - `previewSha256s`: die Thumbnails (`LIST_THUMBNAIL_KIND`) der ersten Kandidaten, die eins haben, höchstens
 *   `SET_PREVIEW_SIZE`, nach Nummer; so braucht die Karte in der Liste keine Anfrage je Set.
 * - `previewPending`: Die Vorschau kann sich noch ändern, weil ein Thumbnail-Job eines Kandidaten wartet oder läuft, der
 *   in sie gehört (vor dem letzten Vorschaubild oder, solange sie nicht voll ist, irgendeiner). Kandidaten ohne
 *   Thumbnail-Job (3D-Modelle, Audio) halten sie nicht offen.
 * - `derivedFrom`: die Kandidaten, aus denen dieses Set hervorging (`provenance.derivedFrom`), leer ohne Vorgänger.
 * - `favorite`, `pick`: Nummern des Favoriten des Agenten und der Wahl (ADR 0020), `null` ohne.
 * - `target`: das Ziel, `null` ohne (oder verborgen, siehe `SetTarget`).
 * - `decision`: die Entscheidung eines Menschen, `null` ohne.
 * - `raw`: ein Rohmaterial-Set (ADR 0021, `assets.set_raw`); Kiste kopiert dort nie einen Kandidaten ins Ziel.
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

/** Ein Kandidat ist eine Version; seine `metadata` hat kein `auto.raw` (siehe `listVersionColumns`). */
export type Candidate = Version & {
  /**
   * Die Version, die beim Behalten (ADR 0020) als eigenes Asset entstand; `ref` ist `projekt/asset`. `projectId` ist das heutige Projekt des Ziels
   * (es kann seitdem umgezogen sein): Wer es nicht sehen darf, bekommt in der Antwort `null` (siehe `toCandidateDto`).
   */
  promoted: {
    versionId: string;
    assetId: string;
    projectId: string;
    ref: string;
    version: number;
    /** Wer behalten hat; `null` beim Admin-Token und bei älteren Übernahmen ohne Urheber. */
    by: UserRef | null;
    at: Date;
  } | null;
  /**
   * Die Version des Kandidaten im Ziel seines Sets (ADR 0020), seit er Favorit oder Wahl war; in einem Rohmaterial-Set
   * (ADR 0021) nur, seit der Agent sie mit `setBuilt` meldete, und eine solche Meldung für einen anderen Kandidaten
   * desselben Sets nimmt sie ihm wieder (eine nicht gebaute Wahl hat keine). `ref` ist `projekt/asset`, `projectId` das
   * heutige Projekt des Ziels (wer es nicht sehen darf, bekommt in der Antwort `null`).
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

const noCandidates = (): CandidateCounts => ({ total: 0, kept: 0 });

/** Zähler für eine ganze Seite von Sets, eine Abfrage. */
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

/** Die Spalten eines Assets, aus denen die Entscheidung entsteht. */
type DecisionColumns = Pick<
  Asset,
  | "setOutcome"
  | "setOutcomeReasons"
  | "setOutcomeNote"
  | "setOutcomeBy"
  | "setOutcomeAt"
  | "setTargetId"
>;

/** Favorit, Wahl und Ziel eines Sets (ADR 0020), wie sie `setChoicesOf` liest. */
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
 * Favorit, Wahl und Ziel je Set, eine Abfrage für alle Sets. Ein Ziel in einem anderen Projekt als das Set bleibt
 * verborgen (`target: null`, siehe `SetTarget`); `target.version` nennt die Version der Wahl nur, wenn sie im Ziel liegt,
 * `target.currentVersion` die aktuelle des Ziels.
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
 * Die Entscheidung aus den Spalten eines Sets und seinen `choices`; `null` ohne. `userOf` kommt von `userRefLookup` über
 * `setOutcomeBy`. Die Wahl steht darin, sobald das Set eine hat (ADR 0021), auch ohne Version oder Ziel; nur ein Ziel in
 * einem anderen Projekt verbirgt sie wie das Ziel selbst.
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
 * Zähler, Ersteller, Vorschau, Kette, Wahl und Entscheidung für ganze Seiten von Sets: je eine Abfrage, unabhängig von der Zahl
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
 * Ob ein Set ohne Angabe `raw` Rohmaterial ist (ADR 0021): Es erbt das Kennzeichen seiner Vorgänger, wenn sie
 * übereinstimmen, wie das Ziel (`inheritedTarget`); ohne Vorgänger ist es `false`. Sind sie teils Rohmaterial, teils
 * nicht, ergibt es `invalid` mit `details: { field: "raw" }`: Dann sagt der Aufrufer `raw`. Die Angabe unterscheidet
 * diesen Fehler von den anderen `invalid` beim Anlegen, deren Meldungen Refs zitieren (die CLI gibt nur hier den Hinweis
 * auf `--raw`/`--no-raw`).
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
      "Die Vorgänger in provenance.derivedFrom sind teils Rohmaterial-Sets, teils nicht; raw sagt, ob dieses Set eines ist",
      undefined,
      { field: "raw" },
    );
  }
  return values.has(true);
}

/**
 * Neues, leeres Set in einem Projekt. `provenance` ist die gemeinsame Herkunft (z. B. Werkzeug, Workflow); sie geht
 * in jeden Kandidaten ein, der später dazukommt. `provenance.derivedFrom` (`[{ ref: "projekt/set", number: 17 }]`) nennt
 * die Kandidaten, aus denen dieses Set entsteht (ADR 0014): Der Aufruf prüft sie (`resolveDerivedFrom`) und scheitert mit
 * `invalid`, ohne dass etwas entsteht. `target` (ID oder `projekt/asset`) ist das Ziel des Sets (ADR 0020): ein Asset
 * der Art `asset` im selben Projekt, nicht archiviert (sonst `invalid`); ohne `target` erbt ein Set mit `derivedFrom` das
 * eine Ziel seiner Vorgänger in diesem Projekt (verschiedene: `invalid`, die Meldung nennt sie). Das Ziel ändert sich
 * danach nicht mehr. `raw` macht das Set zum Rohmaterial-Set (ADR 0021); ohne Angabe erbt es das Kennzeichen seiner
 * Vorgänger (`inheritedRaw`, verschiedene: `invalid`), sonst `false`, und es ändert sich danach nie. `tags` entstehen
 * wie bei `createAsset` mit dem Set; ein ungültiger Tag lässt das Anlegen scheitern. `audit`: genau eine Zeile
 * `candidate_set.created` (`createAsset` läuft ohne Kontext).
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
      if (inherited) targetId = checkTarget(tx, project.id, inherited, "Ziel der Vorgänger");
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

/** Sets eines Projekts, neueste zuerst, mit Zählern; blättert wie `listAssets`. */
export function listCandidateSets(
  db: Conn,
  filter: { project: string; archive?: ArchiveFilter; cursor?: string; limit?: number },
) {
  const page = listAssets(db, { ...filter, kind: "candidate_set" });
  return { items: withSetDetails(db, page.items), nextCursor: page.nextCursor };
}

/**
 * Ein Lauf eines Assets (ADR 0021, „Das Asset zeigt seine Läufe“): ein Set, dessen Ziel das Asset ist, mit Ref, Slugs und
 * Name von heute.
 *
 * - `candidates`: Anzahl seiner Kandidaten, mindestens 1.
 * - `favorite`, `pick`: Nummern des Favoriten des Agenten und der Wahl wie am Set (`setChoicesOf`), `null` ohne.
 * - `decision`: die Art der Entscheidung eines Menschen, `null` ohne.
 * - `raw`: ein Rohmaterial-Set (`assets.set_raw`).
 * - `current`: Die Version der Wahl im Ziel (`candidates.target_version_id`) ist die aktuelle Version des Assets. Weil
 *   eine Version höchstens einem Kandidaten gehört, gilt das für höchstens einen Lauf.
 */
export type AssetRun = {
  id: string;
  projectSlug: string;
  slug: string;
  /** `projekt/set`. */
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
 * Die Läufe des Assets `assetId` (ADR 0021): die Sets mit diesem Ziel (`set_target_id`) im Projekt des Assets, nicht
 * archiviert, mit mindestens einem Kandidaten; ein Set in einem anderen Projekt fehlt wie bei `setChoicesOf`. Der Lauf der
 * aktuellen Version (`current`) steht zuerst, die übrigen neueste zuerst. Ohne Blättern: Ein Asset hat wenige Läufe, und
 * die Abfragen sind je eine für alle (Index `assets_set_target`). Ein unbekanntes Asset ergibt `not_found`; ein Set ist
 * nie Ziel und hat eine leere Liste.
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
  if (!asset) throw new DomainError("not_found", "Asset nicht gefunden");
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
 * Ein Verweis nennt ein Kandidaten-Set **desselben Projekts** (wie das Ziel: So verrät die Antwort nie Name oder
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
 * (siehe `listVersionColumns`); wer die vollständigen Metadaten braucht (Behalten, Favorit, Wahl), liest sie gesondert.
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

/** Dateien, Ersteller, Behaltende und Thumbnails für alle Zeilen auf einmal. */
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

/** Kandidaten eines Sets nach Nummer (älteste zuerst). `cursor` ist die Nummer des letzten Kandidaten der vorigen Seite. */
export function listCandidates(
  db: Conn,
  setId: string,
  filter: { cursor?: string; limit?: number } = {},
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

// ---------------------------------------------------------------- Kandidaten anlegen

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

// ---------------------------------------------------------------- Entschiedene Sets

/**
 * Das Set, wenn es nicht archiviert ist; ein archiviertes Set ändert weder Favorit noch Entscheidung (wie beim
 * Behalten). `purpose` ergänzt die Meldung.
 */
function activeSetOf(db: Conn, id: string, purpose: string): Asset {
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

/** Gründe und Notiz einer Entscheidung `none`: nur bekannte Gründe, jeder einmal, in Listenreihenfolge. */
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

// ---------------------------------------------------------------- Behalten

/**
 * Legt den Kandidaten als neue, aktuelle Version von `targetId` an (Behalten, Favorit, Wahl): dieselben Blobs, Notiz,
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

/**
 * Ziel beim Behalten (ADR 0020): ein neues Asset im Projekt des Sets. In ein bestehendes Asset kommt ein Kandidat nur als
 * Favorit oder Wahl (`setFavorite`, `decideSet`).
 */
export type PromoteTarget = {
  kind: "new-asset";
  name: string;
  slug?: string;
  description?: string;
};

/**
 * Behält Kandidaten (F-22, ADR 0020) als neues Asset, in der angegebenen Reihenfolge als dessen Versionen. Jede neue
 * Version verweist auf dieselben Blobs und bekommt Notiz, Metadaten (samt `auto`) und Renditions des Kandidaten, braucht
 * also nichts neu zu berechnen. Ihre Herkunft ist die des Kandidaten plus `candidate: { set, number }`, Ersteller bleibt,
 * wer den Kandidaten angelegt hat; wer behält, steht in `promoted_by` (beim Admin-Token leer), mit einem gemeinsamen
 * Zeitpunkt für alle Kandidaten der Anfrage. Jeder Kandidat lässt sich nur einmal behalten, die Wahl des Sets gar nicht
 * (`conflict`, sie liegt schon im Ziel; ein Kandidat, der erst danach die Wahl wird, bleibt behalten). Ein archiviertes
 * Set ergibt `conflict` (`set_archived`): erst wiederherstellen. Die gelieferten Versionen haben wie Listen kein
 * `auto.raw` (siehe `listVersionColumns`). `actor.audit`: `asset.created` (`createAsset` mit dem Kontext, ADR 0018),
 * danach eine Zeile `candidates.promoted` am Set.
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
  if (input.target.kind !== "new-asset") {
    throw new DomainError("invalid", "Kandidaten lassen sich nur als neues Asset behalten");
  }
  return db.transaction((tx) => {
    const set = setOf(tx, setId);
    if (set.archivedAt) {
      throw new DomainError(
        "conflict",
        "Das Set ist archiviert; zum Behalten erst wiederherstellen",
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
        `Bereits behalten: Kandidat ${done.map((c) => c.number).join(", ")}`,
      );
    }
    // Die Wahl liegt schon im Ziel (auch die bei „Keiner passt“ verworfene); ein verdrängter Favorit lässt sich behalten.
    const pick = chosen.find((c) => c.id === set.setPickId);
    if (pick) {
      throw new DomainError(
        "conflict",
        `Kandidat ${pick.number} ist die Wahl des Sets und liegt schon im Ziel; behalten lassen sich die anderen`,
      );
    }

    const { kind: _, ...asset } = input.target;
    const targetId = createAsset(tx, { ...asset, project: set.projectId }, actor.audit).id;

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
          target: { assetId: targetId, ref: assetTarget(tx, targetId).target.ref, isNew: true },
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

/** Wo eine Wahl im Ziel liegt: das Ziel und die Version des Kandidaten dort. */
type PickPlace = {
  targetId: string;
  /** Das Ziel entstand eben (Name aus dem Set, `suggestName`). */
  targetIsNew: boolean;
  versionId: string;
  versionNumber: number;
  /**
   * Die Version wurde angelegt; sonst lag sie schon im Ziel (bei `makePick` wurde sie wieder aktuell, bei `confirmPick`
   * bleibt die aktuelle Version des Ziels).
   */
  created: boolean;
};

/**
 * Was `makePick` oder `confirmPick` ergab: der Kandidat und seine Version im Ziel. `place` ist `null` bei einem nicht
 * gebauten Kandidaten eines Rohmaterial-Sets (ADR 0021, `pickUnbuilt`): Er wurde nur die Wahl.
 */
type Picked = { candidate: Candidate; place: PickPlace | null };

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
 * Die Version, die „Keiner passt“ verwirft: die der Wahl im Ziel; ist die Wahl in einem Rohmaterial-Set nicht gebaut, die
 * des Favoriten (ADR 0021). `null` ohne Wahl oder ohne Version.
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
 * „Keiner passt“ an einem Set mit Wahl (ADR 0020): Die Version der Wahl im Ziel wird verworfen, mit `note` als
 * Begründung; ist die Wahl in einem Rohmaterial-Set nicht gebaut, die Version des Favoriten im Ziel, wenn es eine gibt
 * (ADR 0021). Eine schon verworfene bleibt, wie sie ist; ein Ziel, das inzwischen in einem anderen Projekt liegt, ändert
 * das Set nicht (wie `checkPickTarget`), die Entscheidung gilt trotzdem. Ohne Wahl geschieht nichts.
 */
function rejectPick(tx: Conn, actor: CandidateActor, set: Asset, note: string, shown?: number) {
  const version = rejectedPickVersion(tx, set);
  // `shown`: die Version, die der Mensch ansieht (wie `version` bei `picked`). Weicht sie ab (der Agent hat die Wahl
  // verlegt), bricht die Transaktion ab, auch die Entscheidung wird nicht geschrieben.
  if (shown !== undefined && version?.version !== shown) {
    throw new DomainError(
      "conflict",
      `Die Version der Wahl im Ziel hat sich geändert (angezeigt: ${shown}, jetzt: ${version?.version ?? "keine"})`,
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
 * Ein nicht gebauter Kandidat eines Rohmaterial-Sets wird die Wahl (ADR 0021), und nur das: Kiste kopiert nichts, legt
 * kein Ziel an und lässt die aktuelle Version des Ziels, wie sie ist. Bauen wird ihn der Agent; darum bittet ihn der
 * Thread aus `syncPickThread`.
 */
function pickUnbuilt(tx: Conn, set: Asset, candidate: Candidate): Picked {
  tx.update(assets).set({ setPickId: candidate.id }).where(eq(assets.id, set.id)).run();
  return { candidate, place: null };
}

/**
 * Macht den Kandidaten zur Wahl des Sets (ADR 0020): Liegt er schon als Version im Ziel (`target_version_id`), wird
 * diese wieder aktuell; sonst wird er eine neue, aktuelle Version des Ziels (`copyCandidate`). Hat das Set noch kein
 * Ziel, entsteht vorher eines im Projekt des Sets, benannt nach dem Set ohne Laufangabe (`suggestName`; `audit`:
 * `asset.created`), und wird das Ziel des Sets. In einem Rohmaterial-Set wird ein nicht gebauter Kandidat nur die Wahl
 * (`pickUnbuilt`, ADR 0021). Ohne eigene Transaktion, ohne Jobs.
 */
function makePick(tx: Conn, set: Asset, candidate: Candidate, audit?: AuditContext): Picked {
  if (!candidate.targetVersion && set.setRaw) return pickUnbuilt(tx, set, candidate);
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
  return { candidate, place: { ...place, targetIsNew } };
}

/** Die Art des Benutzers `userId`; `undefined` beim Admin-Token (`null`). */
const kindOf = (db: Conn, userId: string | null) =>
  userId === null
    ? undefined
    : db.select({ kind: users.kind }).from(users).where(eq(users.id, userId)).get()?.kind;

/** Ziel und Version einer Wahl für das Audit-Log. */
const pickTargetOf = (tx: Conn, place: PickPlace) => ({
  target: {
    assetId: place.targetId,
    ref: assetTarget(tx, place.targetId).target.ref,
    isNew: place.targetIsNew,
  },
  versionNumber: place.versionNumber,
});

/** Nur Benutzer der Art `agent` (sonst `forbidden`, `agent_only`, auch beim Admin-Token); `what` setzt die Meldung fort. */
function checkAgent(db: Conn, actor: CandidateActor, what: string) {
  if (kindOf(db, actor.userId) !== "agent") {
    throw new DomainError(
      "forbidden",
      `Nur Agenten ${what}; Menschen entscheiden mit PUT /candidate-sets/{id}/decision`,
      "agent_only",
    );
  }
}

/**
 * Der Agent setzt seinen Favoriten im Set (ADR 0020): Kandidat `number` wird die Wahl (`makePick`: eine neue, aktuelle
 * Version des Ziels oder seine schon vorhandene dort wieder aktuell, ohne Ziel ein neues Asset) und der Favorit; ein
 * früherer Favorit wird so ersetzt. In einem Rohmaterial-Set (ADR 0021) nur ein gebauter Kandidat (sonst `invalid`,
 * `not_built`); seine gebaute Version wird die aktuelle, kopiert wird nie. Nur Benutzer der Art `agent` (sonst
 * `forbidden`, `agent_only`, auch beim Admin-Token); ein entschiedenes Set (irgendein `set_outcome`) ergibt `conflict`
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
    checkAgent(tx, actor, "setzen einen Favoriten");
    const set = activeSetOf(tx, setId, "für einen Favoriten");
    if (set.setOutcome !== null) {
      throw new DomainError(
        "conflict",
        "Das Set ist schon entschieden; für einen neuen Favoriten ein Folge-Set anlegen",
        "set_decided",
      );
    }
    const candidate = candidateByNumber(tx, setId, number);
    if (set.setRaw && !candidate.targetVersion) {
      throw new DomainError(
        "invalid",
        `Kandidat ${number} ist noch nicht gebaut; erst die gebaute Version ins Ziel hochladen und mit PUT /candidate-sets/{id}/built melden`,
        "not_built",
      );
    }
    const previous = numberOf(tx, set.setFavoriteId);
    const { place } = makePick(tx, set, candidate, actor.audit);
    // Außerhalb von Rohmaterial-Sets legt `makePick` die Version an, darin ist der Kandidat gebaut (oben geprüft).
    if (!place) throw new Error(`Favorit ${number} des Sets ${setId} ohne Version im Ziel`);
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

/** Was der Agent mit `setBuilt` meldet (ADR 0021): den Kandidaten, das Ziel (ID oder `projekt/asset`) und die Version. */
export type SetBuiltInput = { number: number; asset?: string; version?: number };

/**
 * Was `setBuilt` ergab: das Set, der Kandidat `number`, die Nummer seiner Version im Ziel und ob er die Wahl des Sets ist
 * (sonst hat ein Mensch inzwischen anders gewählt).
 */
export type SetBuiltResult = {
  set: CandidateSet;
  number: number;
  version: number;
  isPick: boolean;
};

/**
 * Das Ziel einer gebauten Version (`setBuilt`): Hat das Set eins, nennt `asset` es oder fehlt (sonst `invalid`,
 * `target_mismatch`), und es muss die Version aufnehmen können (`checkPickTarget`). Ohne Ziel nennt `asset` eines (sonst
 * `invalid`), geprüft wie `target` beim Anlegen (`checkTarget`); es wird das Ziel des Sets.
 */
function builtTarget(tx: Conn, set: Asset, asset: string | undefined): string {
  if (set.setTargetId !== null) {
    if (asset !== undefined && findAsset(tx, asset)?.id !== set.setTargetId) {
      throw new DomainError(
        "invalid",
        "asset ist nicht das Ziel des Sets; ohne asset gilt das Ziel",
        "target_mismatch",
      );
    }
    checkPickTarget(tx, set, set.setTargetId);
    return set.setTargetId;
  }
  if (asset === undefined) {
    throw new DomainError(
      "invalid",
      "Das Set hat noch kein Ziel; asset nennt das Asset, in das die Version gebaut wurde",
    );
  }
  const targetId = checkTarget(tx, set.projectId, asset, "asset");
  tx.update(assets).set({ setTargetId: targetId }).where(eq(assets.id, set.id)).run();
  return targetId;
}

/**
 * Der Agent meldet, dass er aus Kandidat `number` eines Rohmaterial-Sets eine Version des Ziels gebaut hat (ADR 0021):
 * `version` (ohne Angabe die aktuelle des Ziels) wird die Version des Kandidaten im Ziel (`target_version_id`). Hat das
 * Set noch kein Ziel, wird `asset` es (`builtTarget`). Eine Version gehört höchstens einem Kandidaten: Hatte sie ein
 * anderer Kandidat desselben Sets, verliert er sie; gehört sie einem Kandidaten eines anderen Sets, ergibt es `conflict`
 * (`version_taken`). Favorit, Wahl, Entscheidung, die aktuelle Version des Ziels und der Thread „Gewählt …“ bleiben, wie
 * sie sind; erlaubt ist es auch nach einer Entscheidung.
 *
 * Nur Benutzer der Art `agent` (sonst `forbidden`, `agent_only`, auch beim Admin-Token); ein archiviertes Set ergibt
 * `conflict` (`set_archived`), ein Set, das kein Rohmaterial ist, `conflict` (`set_not_raw`), ein unbekannter Kandidat
 * oder eine unbekannte Version `invalid`. Alles in einer Transaktion. `actor.audit`: `set.built`.
 */
export function setBuilt(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  input: SetBuiltInput,
): SetBuiltResult {
  return db.transaction((tx) => {
    checkAgent(tx, actor, "melden gebaute Versionen");
    const set = activeSetOf(tx, setId, "für eine gebaute Version");
    if (!set.setRaw) {
      throw new DomainError(
        "conflict",
        "Das Set ist kein Rohmaterial-Set; dort wird der Favorit selbst die Version im Ziel (PUT /candidate-sets/{id}/favorite)",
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
          ? "Das Ziel hat noch keine Version; erst die gebaute Version hochladen"
          : `Das Ziel hat keine Version ${input.version}`,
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
        `Version ${version.number} des Ziels gehört schon einem Kandidaten eines anderen Sets`,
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
 * Eine Entscheidung (ADR 0020, ADR 0021): einen Kandidaten nehmen (`picked`) oder „Keiner passt“ (`none`) mit Gründen
 * und Notiz. `makeCurrent` bei `picked`: „Nehmen“ (`true`) macht die Version des Kandidaten zur aktuellen des Ziels,
 * „Passt“ (`false`, ohne Angabe) bestätigt ihn nur als Wahl.
 */
export type DecisionInput =
  | { kind: "picked"; number: number; makeCurrent?: boolean; version?: number }
  | { kind: "none"; reasons?: readonly OutcomeReason[]; note?: string; version?: number };

/**
 * Der Text des Threads „Gewählt …“ (ADR 0021): wenn ein Mensch einen anderen Kandidaten als den Favoriten des Agenten
 * wählt („Passt“ oder „Nehmen“) oder in einem Rohmaterial-Set einen nicht gebauten (`build`; dann soll der Agent daraus
 * eine neue Version bauen). Ohne Favoriten, oder wenn er die Wahl ist, fehlt „statt …“.
 */
export const pickThreadBody = (pick: number, favorite: number | null, build = false) => {
  const choice =
    favorite === null || favorite === pick
      ? `Gewählt: #${pick}.`
      : `Gewählt: #${pick} statt deines Favoriten #${favorite}.`;
  return build ? `${choice} Bau daraus eine neue Version.` : choice;
};

/**
 * „Passt“ (ADR 0021): Der Kandidat wird die Wahl des Sets, und am Ziel ändert sich nichts, auch nicht die aktuelle
 * Version. Er muss schon als Version im Ziel liegen (sonst `conflict`, `not_in_target`: Nur „Nehmen“ kopiert); das Ziel
 * prüft `checkPickTarget` wie bei `makePick`. In einem Rohmaterial-Set wird ein nicht gebauter Kandidat einfach die Wahl
 * (`pickUnbuilt`). Ohne eigene Transaktion.
 */
function confirmPick(tx: Conn, set: Asset, candidate: Candidate): Picked {
  if (!candidate.targetVersion) {
    if (set.setRaw) return pickUnbuilt(tx, set, candidate);
    throw new DomainError(
      "conflict",
      `Kandidat ${candidate.number} liegt noch nicht als Version im Ziel; „Nehmen“ (makeCurrent: true) macht ihn dazu`,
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
 * Ziel und Version einer Entscheidung `picked` für das Audit-Log: wie beim Favoriten; bei einer nicht gebauten Wahl
 * (ADR 0021) ohne Version und mit Ziel nur, wenn das Set eins hat.
 */
function decidedTargetOf(tx: Conn, set: Asset, picked: Picked) {
  if (picked.place) return pickTargetOf(tx, picked.place);
  if (set.setTargetId === null) return {};
  const ref = assetTarget(tx, set.setTargetId).target.ref;
  return { target: { assetId: set.setTargetId, ref, isNew: false } };
}

/**
 * Ein Mensch entscheidet über das Set (ADR 0020, ADR 0021); eine frühere Entscheidung wird ersetzt, samt
 * Art, Gründen, Notiz, Urheber und Zeit. Nicht für Benutzer der Art `agent` (`forbidden`, `agent_decision_forbidden`);
 * ein archiviertes Set ergibt `conflict` (`set_archived`).
 *
 * - `picked` mit `makeCurrent` („Nehmen“): Kandidat `number` wird die Wahl (`makePick`), seine Version im Ziel die
 *   aktuelle, auch bei der bisherigen Wahl.
 * - `picked` ohne `makeCurrent` („Passt“): Kandidat `number` wird die Wahl (`confirmPick`), die aktuelle Version des
 *   Ziels bleibt; ohne Version im Ziel `conflict` (`not_in_target`).
 * - Beide: Die Version der Wahl im Ziel wird freigegeben (`approved`, ADR 0025), auch eine verworfene; eine schon
 *   freigegebene bleibt ohne neuen Verlaufseintrag. In einem Rohmaterial-Set nur, wenn `version` die Version nennt, die
 *   der Mensch ansieht; ohne `version` dort wird eine verworfene wieder Entwurf. Nennt `version` eine andere (oder gibt
 *   es keine): `conflict` (`version_changed`), nichts wird geschrieben.
 * - Beide in einem Rohmaterial-Set mit einem nicht gebauten Kandidaten: Er wird nur die Wahl (`pickUnbuilt`), ohne
 *   Kopie, ohne Ziel, ohne Änderung an der aktuellen Version und ohne Freigabe; der Thread bittet den
 *   Agenten, ihn zu bauen.
 * - `none`: Gibt es eine Wahl, wird ihre Version im Ziel verworfen (bei einer nicht gebauten Wahl die des Favoriten,
 *   `rejectPick`), mit der Notiz als Begründung (eine schon verworfene bleibt, wie sie ist; spätere Versionen auch; ein
 *   Ziel in einem anderen Projekt bleibt unberührt). Die Wahl bleibt gespeichert. Nennt `version` eine andere als die
 *   Version, die verworfen würde (oder gibt es keine): `conflict` (`version_changed`), nichts wird geschrieben.
 *
 * Danach folgt der Thread „Gewählt: …“ aus der Entscheidung (`syncPickThread`). Alles in einer Transaktion.
 * `actor.audit`: `set.decided` mit Art, Nummer, `makeCurrent` und der ersetzten Entscheidung, dazu `asset.created` für ein
 * neues Ziel und `version.status_changed` für einen Statuswechsel. Die Jobs einer neuen Version reiht `decide` ein
 * (`versions.ts`).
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
      const candidate = candidateByNumber(tx, setId, input.number);
      picked = input.makeCurrent
        ? makePick(tx, set, candidate, actor.audit)
        : confirmPick(tx, set, candidate);
      number = input.number;
      const { place } = picked;
      // `version`: die Version im Ziel, die der Mensch ansieht. Passt sie nicht mehr (der Agent hat den Kandidaten mit
      // `set_built` umgehängt), bricht die Transaktion ab, auch die Entscheidung wird nicht geschrieben.
      if (input.version !== undefined && place?.versionNumber !== input.version) {
        throw new DomainError(
          "conflict",
          `Die Version im Ziel hat sich geändert (angezeigt: ${input.version}, jetzt: ${place?.versionNumber ?? "keine"})`,
          "version_changed",
        );
      }
      if (place) {
        // ADR 0025: Die Entscheidung eines Menschen gibt die Version der Wahl frei, die er gesehen hat. In einem
        // Rohmaterial-Set bestimmt der Agent mit `set_built`, welche Version zum Kandidaten gehört; dort nur, wenn
        // die Anfrage sie nennt (`version`). Sonst: wie vor ADR 0025, eine verworfene wird Entwurf. Eine schon
        // freigegebene bleibt (`setVersionStatus` schreibt dann nichts). Nicht-Rohmaterial: die Version ist die Kopie
        // des Kandidaten (`makePick`), `set_built` weist solche Sets ab (`set_not_raw`).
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
    // `updated_at` rückt von selbst vor: Die Entscheidung zählt als Aktivität des Sets.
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
 * Der Text des Threads, den der Stand eines Sets verlangt (ADR 0021), `null` ohne: Ist die Entscheidung `picked` und
 * weicht die Wahl vom Favoriten des Agenten ab oder ist sie in einem Rohmaterial-Set nicht gebaut (`unbuilt`), fragt ein
 * Thread den Agenten nach. Die eine Stelle für diese Bedingung.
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
 * Der Thread zur Wahl folgt aus der Entscheidung (ADR 0021), am Ende jeder `decideSet`. Verlangt sie einen
 * (`pickThreadText`), gibt es danach genau einen offenen zur Wahl: Der offene in `set_pick_thread_id` bleibt, wenn er
 * zur Wahl gehört (an ihrem Kandidaten oder, bei älteren Threads, an ihrer Version im Ziel); sonst wird er erledigt, und
 * am Kandidaten der Wahl entsteht ein neuer, den sich das Set merkt. Der Kandidat ist vom Agenten des Sets, so steht der
 * Thread in dessen offenem Feedback (Gruppe des Sets). Verlangt sie keinen, wird ein offener erledigt. Autor und wer
 * erledigt, ist der Mensch (`userId`, beim Admin-Token leer).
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
  if (!set) throw new Error(`Set ${setId} fehlt`);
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
  const comment = createComment(tx, actor, { assetId: setId, version: pick.number, body: text });
  tx.update(assets).set({ setPickThreadId: comment.id }).where(eq(assets.id, setId)).run();
}
