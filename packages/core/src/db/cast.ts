// Besetzung eines Projekts (ADR 0025, Abschnitte 1 und 2): jedes Asset der Art `asset` genau einmal, mit genau einem
// Zustand für den Betrachter, in dieser Rangfolge:
// - `waiting`: Das Asset oder ein Set mit diesem Ziel hat einen Grund der Sicht `me` (dieselben Abfragen wie der Eingang,
//   `pointsOf` in `inbox.ts`; Sichtbarkeit und Handlungsrecht wie `InboxFilter`). Ein Set ohne Ziel mit dem Grund
//   `candidates` ist ein eigener Eintrag (`kind = candidate_set`); andere Sets haben nie einen Eintrag.
// - `new`: nicht beurteilt und seit dem letzten Durchgang (`project_seen.seen_at`) geändert; ohne Zeile alles nicht
//   Beurteilte. Beurteilt ist die aktuelle Version, wenn ihr Status `approved` oder `rejected` ist oder ein Mensch (kein
//   Agent) an ihr einen offenen Wurzelthread hat, oder wenn die Entscheidung `picked` eines Menschen nach ihr auf einen
//   ungebauten Kandidaten eines Laufs fiel (ADR 0025, Nachtrag). Ein Asset ohne Version ist nie `new`.
// - sonst der Zustand „im Spiel“ (`usage`, ADR 0023), über alle Verbraucher (ADR 0026).
//
// `changedAt` ist das spätere von (a) dem Anlegen der aktuellen Version und (b) dem frühesten `since` aller `usage`-Zeilen
// (offen oder geschlossen) einer Version im Spiel, bei mehreren Versionen im Spiel der späteste dieser Werte. So macht
// ein umbenannter Pfad derselben Version (`syncUsage` schließt die alte Zeile und beginnt eine neue) nichts neu.
//
// Aufbau wie `inbox`: Erst werden die Zustände aller Assets ohne Inhalt bestimmt (eine Abfrage je Baustein, unabhängig
// von ihrer Zahl), dann nur für die Einträge der Seite Inhalte, Läufe und „Bisher“ nachgeladen.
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
 * „Im Spiel“ eines Eintrags über alle Verbraucher (ADR 0026): `consumer`, `version` und `path` der gezeigten Zeile, bei
 * `in_game` der ersten offenen, deren Version nicht die aktuelle ist, dann nach Verbraucher und Pfad (so zeigt die Zeile,
 * dass irgendein Verbraucher zurückliegt, #379), bei `left_game` der zuletzt geschlossenen (bei gleicher Zeit die
 * alphabetisch erste nach Verbraucher und Pfad; für die Gruppen nach Ordner, ADR 0025), bei `never` `null`. `morePaths`
 * die übrigen offenen Zeilen aller Verbraucher (sonst 0), `until` nur bei `left_game` (wann das Asset zuletzt aus dem
 * Spiel fiel), `consumers` die Zahl der Verbraucher mit offener Zeile (bei `left_game` und `never` 0).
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
 * Der Lauf der aktuellen Version (`AssetRun.current`, ADR 0021): das Set, aus dessen Wahl sie stammt. `note` ist die
 * Beschreibung des Sets.
 */
export type CastRun = {
  id: string;
  /** `projekt/set`. */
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
  /** `projekt/asset` bzw. `projekt/set`. */
  ref: string;
  slug: string;
  name: string;
  type: AssetType;
  /** Aktuelle Version und ihr Status; bei Kandidaten-Sets `null` (wie `InboxEntry`). */
  currentVersion: number | null;
  status: VersionStatus | null;
  /** Listen-Thumbnail der aktuellen Version; bei Sets das des ersten Kandidaten, der eins hat. */
  thumbnailSha256: string | null;
  /** Wer die aktuelle Version angelegt hat, bei Sets der Ersteller des ersten Kandidaten; `null` ohne Benutzer. */
  creator: UserRef | null;
  state: CastState;
  /** Nur bei `waiting`, in der Reihenfolge von `INBOX_REASONS`; sonst leer. */
  reasons: InboxReason[];
  /**
   * Nur bei `waiting`: `projekt/slug` des Eintrags der Sicht `me` im Eingang, der den Zustand verursacht (das Asset selbst
   * oder ein Set mit diesem Ziel; bei mehreren der mit der jüngsten Änderung); sonst `null`.
   */
  waitingRef: string | null;
  /** Siehe Kopf der Datei; bei Sets ohne Ziel die jüngste Anlage eines Kandidaten. */
  changedAt: Date;
  usage: CastUsage;
  /**
   * „Bisher“: die Version im Spiel, wenn sie eine andere ist als die aktuelle; sonst die Version der zuletzt geschlossenen
   * `usage`-Zeile mit einer anderen Version; sonst die größte vorhandene Versionsnummer unter der aktuellen; sonst `null`.
   */
  compareVersion: number | null;
  /** Läufe des Assets wie `listAssetRuns` (nicht archiviert, mit Kandidaten, im selben Projekt). */
  runs: number;
  currentRun: CastRun | null;
  /** Beschreibung von `currentRun`, sonst die Notiz der aktuellen Version (bei Sets die Beschreibung des Sets). */
  note: string;
  deletionSuggested: boolean;
  /** „Gebraucht für“ (ADR 0028): der Zweck, sonst `null`; auch in anderen Zuständen als `needed` gesetzt. */
  neededFor: string | null;
};

export type Cast = {
  items: CastEntry[];
  nextCursor: string | null;
  /** Einträge je Zustand, mit `type` gefiltert, ohne `state`. */
  counts: Record<CastState, number>;
  /** 1 ms vor dem Beginn der Abfrage: der Wert, den „Alles gesehen“ als `until` an `setProjectSeen` gibt. */
  asOf: Date;
  /** Letzter Durchgang des Betrachters, `null` ohne. */
  seenAt: Date | null;
  /** `projects.usage_synced_at`: letzter `kiste sync`, `null`, solange nie gemeldet wurde. */
  syncedAt: Date | null;
};

export type CastFilter = {
  /** Der Betrachter. */
  userId: string;
  /** Projekt (ID oder Slug); fremd oder unbekannt: `not_found`. */
  project: string;
  /** Erlaubte Projekte eines Tokens bzw. die Reichweite (wie `InboxFilter`); nicht Teil der API. */
  projectIds?: readonly string[];
  /** Projekte, in denen der Benutzer handeln darf (wie `InboxFilter`): nur dort wartet `candidates`. */
  actionableProjectIds?: readonly string[];
  /** Nur dieser Zustand; die Zähler bleiben die aller Zustände. */
  state?: CastState;
  /** Nur dieser Typ; gilt auch für die Zähler. */
  type?: AssetType;
  /** Aus `nextCursor` der vorigen Seite; die übrigen Angaben wiederholen die erste Seite. */
  cursor?: string;
  /** Einträge je Seite, Standard `CAST_PAGE_SIZE`, höchstens `CAST_MAX_PAGE_SIZE`. */
  limit?: number;
};

/** Die Besetzungszahlen eines sichtbaren aktiven Projekts, für den Start und die Seitenleiste (`castCounts`). */
export type CastCount = {
  projectId: string;
  projectSlug: string;
  /** Einträge je Zustand, alle sechs: dieselben wie `Cast.counts` des Projekts ohne `type` und `state`. */
  counts: Record<CastState, number>;
  /** `projects.usage_synced_at`: letzter `kiste sync`, `null`, solange nie gemeldet wurde (wie `Cast.syncedAt`). */
  syncedAt: Date | null;
};

// ---------------------------------------------------------------- Zustände ohne Inhalt

/** Was die Seite über „im Spiel“ eines Assets braucht; Zeiten in Millisekunden. */
type UsageFacts = {
  state: UsageState;
  /** Offene Zeilen aller Verbraucher: erst die, deren Version nicht die aktuelle ist, dann nach Verbraucher und Pfad. */
  open: { versionId: string; number: number; path: string; consumer: string }[];
  /** Die gezeigte Zeile: bei `in_game` die erste von `open`, bei `left_game` die zuletzt geschlossene. */
  shown: { number: number; path: string; consumer: string } | null;
  until: number | null;
  /** Spätester erster Einsatz einer Version im Spiel; `null` ohne Version im Spiel. */
  firstUsed: number | null;
  /** „Bisher“ aus `usage`, `null` ohne. */
  compare: number | null;
};

/** Ein Eintrag ohne Inhalt; Zeiten in Millisekunden. */
type Row = {
  assetId: string;
  projectId: string;
  kind: AssetKind;
  state: CastState;
  reasons: Set<InboxReason>;
  /** Asset bzw. Set des Eingangs, das den Zustand `waiting` verursacht; sonst `null`. */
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

/** Die Zeilen in `usage` der Assets in `assetFilter` zu `UsageFacts` je Asset; `currentOf` nennt die aktuelle Version. */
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

  // Nach Verbraucher, dann Pfad (ADR 0026).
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
    // Wer zurückliegt, steht vorn (#379); sonst nach Verbraucher und Pfad.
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
 * Die Einträge der Projekte `projectIds` für `userId` ohne Inhalt, ungeordnet. `seenOf` nennt den letzten Durchgang je
 * Projekt (`null` ohne). `type` beschränkt auf diesen Typ.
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

  // Beurteilt durch einen offenen Wurzelthread eines Menschen an der aktuellen Version (über `comments_open`).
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

  // Beurteilt durch eine ungebaute Wahl (ADR 0025, Nachtrag): Die Entscheidung `picked` eines Menschen zeigt auf einen
  // Kandidaten ohne Version im Ziel und fiel nach dem Anlegen der aktuellen Version; der Agent ist dran (er baut ihn).
  // Nur entschiedene Sets (Index `assets_set_outcome`), im Projekt ihres Ziels wie bei den Läufen.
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

  // „Wartet auf dich“: die Gründe der Sicht `me`; die eines Sets mit Ziel gehören dem Ziel.
  const {
    assetFilter: meFilter,
    actionableFilter,
    inactionable,
  } = scopeOf(projectIds, actionableProjectIds);
  const groups = groupPoints(pointsOf(db, "me", userId, meFilter, actionableFilter, inactionable));
  // Je wartendem Asset die Gründe und der Eintrag des Eingangs, der sie bringt (bei mehreren der jüngste).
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
    if (info?.kind !== "candidate_set") continue; // ein Asset eines anderen Typs
    if (info.targetId !== null) {
      // Ein Ziel in einem anderen Projekt bleibt verborgen (wie `listAssetRuns`).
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
    // Ohne Version gibt es nichts zu beurteilen: nie `new` (ADR 0025, Nachtrag).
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

// ---------------------------------------------------------------- Sortierung und Cursor

/** Sortierschlüssel: Rang des Zustands, in `new` im Spiel zuerst (0), jüngste Änderung, größere ID zuerst. */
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
    // unten: ungültig
  }
  throw new DomainError("invalid", "Ungültiger Cursor");
}

// ---------------------------------------------------------------- Inhalte einer Seite

const pickCandidate = alias(candidates, "pick_candidate");

/** Läufe je Asset der Seite: ihre Zahl und der Lauf der aktuellen Version; je eine Abfrage für alle. */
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

/** Die größte vorhandene Versionsnummer unter der aktuellen, je Asset; eine Abfrage. */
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

/** Assets, Vorschauen, Benutzer, Läufe und „Bisher“ einer Seite: je eine Abfrage. */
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
  // Die Einträge des Eingangs, die ein Warten verursachen, sind oft Sets außerhalb der Seite.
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
    if (!asset) throw new Error(`Asset ${row.assetId} verschwand während des Abrufs`);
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
      // Eine leere Beschreibung des Laufs verdeckt die Notiz der Version nicht.
      note: isSet ? asset.description : run?.current?.note || asset.note || "",
      deletionSuggested: asset.deletionSuggestedAt !== null,
      neededFor: asset.neededFor,
    };
  });
}

// ---------------------------------------------------------------- Öffentlich

/** Letzter Durchgang von `userId` je Projekt, in Millisekunden. */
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
 * Die Besetzung des Projekts `filter.project` für `filter.userId` (ADR 0025): ohne `state` nach dem Rang des Zustands,
 * innerhalb eines Zustands jüngste Änderung zuerst (in `new` Assets im Spiel vor den übrigen; bei gleicher Zeit die
 * größere ID), geblättert über Einträge. Archivierte Assets, Assets im Papierkorb und Assets archivierter Projekte fehlen.
 */
export function cast(db: Conn, filter: CastFilter): Cast {
  // 1 ms vor der Abfrage: Gesehen ist, was sich bis `asOf` geändert hat (`changedAt > seen` ist neu); eine Version aus
  // derselben Millisekunde, die nach der Abfrage entstand, bleibt so neu.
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

/** Zustände, die sich auf der Projektseite auf einmal aufräumen lassen (ADR 0027). */
export const CAST_TRASH_STATES = ["left_game", "never"] as const;

/**
 * Legt alles in den Papierkorb, was die Besetzung von `userId` im Zustand `state` (und Typ `type`) gerade zeigt, in einer
 * Transaktion, mit den Läufen jedes Assets (`trashAsset`, ADR 0027). Ohne Abgleich ist alles „Bestand“: `not_synced`.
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
        "Das Projekt hat nie mit dem Spiel abgeglichen (`kiste sync`); ohne Abgleich ist nichts „nie im Spiel“",
        "not_synced",
      );
    }
    // `waiting` und `new` hängen am Betrachter; die Zustände hier nicht, aber ein Asset bekommt nur einen.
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
 * Die Zahl der Assets je Zustand der Besetzung für `userId` in jedem sichtbaren aktiven Projekt (`counts`: dieselbe
 * Rechnung wie `cast(…).counts` ohne `type`) und der letzte Abgleich mit dem Spiel (`syncedAt`), nach Projektname. Alle
 * Projekte in einer Rechnung (`castRows` mit allen Projekt-IDs), nicht eine je Projekt: Der Start fragt alle auf einmal.
 * `projectIds` ist die Reichweite (undefiniert: alle), `actionableProjectIds` wie bei `cast`.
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
 * Setzt den letzten Durchgang von `userId` im Projekt `project` (ID oder Slug) auf `max(bisher, min(until, jetzt))`:
 * nie rückwärts, nie in die Zukunft. Liefert den gespeicherten Wert. Rechte prüft die Route (ADR 0025: nur Session, Rolle
 * ab Betrachter).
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
    if (!stored) throw new Error("project_seen verschwand während des Schreibens");
    return stored.seenAt;
  });
}
