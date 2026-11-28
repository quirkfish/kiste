// Eingang (F-115, ADR 0012): was auf einen Benutzer wartet (`me`, „Wartet auf dich“) und was bei Agenten liegt (`agents`,
// „Wartet auf Agenten“). Eine Abfrage über vorhandene Daten; es wird nichts gespeichert, also keine Zuweisung und keine
// Fälligkeit (Anforderungen, Abschnitt 7). Ein Eintrag je Asset bzw. Set, mit allen Gründen.
//
// Gründe `me`: nur, was ohne einen Menschen nicht weitergeht (ADR 0021) — eine kurze Pflichtliste. Was der Agent selbst
// entschieden hat, steht in `pile` („Vorgelegt“, ADR 0022) und wartet dort auf niemanden.
// - `candidates`: Ein Set hat noch keine Entscheidung (ADR 0020, `set_outcome` leer), mindestens einen Kandidaten, keinen
//   Favoriten (ohne Favorit überlässt der Agent die Wahl dem Menschen) und ist nicht überholt: Kein später angelegtes Set
//   desselben Projekts mit demselben Ziel (`set_target_id`) ist entschieden oder aktiv mit Kandidaten, mit oder ohne
//   Favorit (siehe `candidatePoints`). Behaltene Kandidaten zählen nicht; ein überholtes Set bleibt über seine Seite und
//   die Suche erreichbar.
// - `fix_reported`: Ein Wurzelthread des Benutzers ist von einem Agenten in der aktuellen Version des Assets erledigt,
//   und diese ist noch `draft` oder `review`. Der Status `approved` oder `rejected` beendet das Warten, Wiederöffnen auch,
//   ebenso ein neuer offener Wurzelthread des Benutzers an der aktuellen Version: Dann liegt der Ball beim Agenten
//   (`open_thread`). Threads an älteren Versionen, fremde und bloße Antworten ändern daran nichts.
// - `mentioned`: Ein offener Thread, in dem jemand anderes den Benutzer @erwähnt (Wurzel oder Antwort).
// `candidates` wartet auf eine Handlung und erscheint nur in Projekten, in denen der Benutzer handeln darf
// (`actionableProjectIds`, ADR 0016: mindestens Bearbeiter); die übrigen Gründe in allen erlaubten Projekten.
//
// Gründe `pile` (ADR 0022): was ein Agent vorgelegt hat und noch niemand angesehen hat. Nichts davon hält etwas auf, die
// Liste ist freiwillig; sie steht getrennt von `me`, damit die wenigen echten Fragen nicht im Rückstand untergehen.
// - `set_open`: Ein Set mit Favorit, ohne Entscheidung eines Menschen, mit Kandidaten, nicht überholt — dieselbe Abfrage
//   wie `candidates`, nur mit Favorit (siehe `candidatePoints`). Der Favorit gilt; bestätigen darf man ihn trotzdem.
// - `review`: Die aktuelle Version steht auf „In Prüfung“ und stammt nicht vom Benutzer (siehe `reviewPoints`).
// Beide gelten wie `candidates` nur in Projekten, in denen der Benutzer handeln darf.
//
// Gründe `agents` (nur Punkte des Benutzers):
// - `open_thread`: Ein offener Wurzelthread des Benutzers an einer Version oder einem Kandidaten, den ein Agent angelegt hat.
// - `rejected`: Die aktuelle Version eines Agenten, die der Benutzer zuletzt verworfen hat (wie `openRejections`).
// - `outcome`: Ein Set mit Kandidaten eines Agenten, an dem der Benutzer „Keiner passt“ entschieden hat (`none`,
//   ADR 0020), solange kein Folge-Set (`provenance.derivedFrom`) danach angelegt wurde: dasselbe, was
//   `list_open_feedback` dem Agenten zeigt. Eine Entscheidung `picked` wartet auf niemanden.
//
// Zeiten: Jeder Grund hat `since` (ab wann er gilt) und `changedAt` (seine jüngste Änderung durch andere; bei den meisten
// derselbe Zeitpunkt). Der Eintrag nimmt das älteste `since` und das jüngste `changedAt`; danach ist er sortiert, jüngste
// Änderung zuerst. Eigene Handlungen des Benutzers (eigene Antworten) schieben `changedAt` nicht vor.
//
// Aufbau wie `openFeedback`: Erst werden die Gründe ohne Inhalt gesucht (eine Abfrage je Grund, unabhängig von ihrer
// Zahl), dann nur für die Einträge der Seite Assets, Zähler, Vorschauen und Benutzer nachgeladen.
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import {
  type AssetKind,
  type AssetType,
  DomainError,
  INBOX_MAX_PAGE_SIZE,
  INBOX_PAGE_SIZE,
  INBOX_REASONS,
  type InboxReason,
  type InboxSide,
  LIST_THUMBNAIL_KIND,
  type VersionStatus,
} from "../index.ts";
import {
  type CandidateCounts,
  candidateCountsOf,
  setCreatorsOf,
  setsWithFollowUp,
} from "./candidates.ts";
import { getProject, thumbnailsOf } from "./catalog.ts";
import { activeAssets } from "./feedback.ts";
import type { Conn } from "./index.ts";
import { assets, projects, renditions, versions } from "./schema.ts";
import { type UserRef, userRefLookup } from "./users.ts";

export type InboxEntry = {
  kind: AssetKind;
  assetId: string;
  /** `projekt/asset` bzw. `projekt/set`. */
  ref: string;
  projectId: string;
  projectSlug: string;
  slug: string;
  name: string;
  type: AssetType;
  /** Aktuelle Version und ihr Status; bei Kandidaten-Sets `null` (dort ohne fachliche Bedeutung, ADR 0006). */
  currentVersion: number | null;
  status: VersionStatus | null;
  /** Listen-Thumbnail der aktuellen Version; bei Sets das des ersten Kandidaten, der eins hat. */
  thumbnailSha256: string | null;
  /** In der Reihenfolge von `INBOX_REASONS`. */
  reasons: InboxReason[];
  /** Ältester Grund. */
  since: Date;
  /** Jüngste Änderung durch andere; danach ist die Liste sortiert. */
  changedAt: Date;
  /** Wer die aktuelle Version angelegt hat, bei Sets der Ersteller des ersten Kandidaten; `null` ohne Benutzer (Admin-Token). */
  creator: UserRef | null;
  /** Nur bei Kandidaten-Sets: dieselben Zähler wie `getCandidateSet`. */
  counts: CandidateCounts | null;
};

export type Inbox = {
  items: InboxEntry[];
  nextCursor?: string;
};

export type InboxFilter = {
  /** Der Benutzer, dessen Eingang es ist. */
  userId: string;
  side: InboxSide;
  /** Nur dieses Projekt (ID oder Slug); fremd oder unbekannt: `not_found`. */
  project?: string;
  /** Erlaubte Projekte eines Tokens (ADR 0008); nicht Teil der API. */
  projectIds?: readonly string[];
  /**
   * Projekte, in denen der Benutzer handeln darf (ADR 0016: mindestens Bearbeiter, nach Rolle): Nur dort erscheint
   * `candidates`, die übrigen Gründe in allen erlaubten Projekten. Undefiniert heißt alle erlaubten, `[]` keines; nicht
   * Teil der API.
   */
  actionableProjectIds?: readonly string[];
  /** Aus `nextCursor` der vorigen Seite; die übrigen Angaben wiederholen die erste Seite. */
  cursor?: string;
  /** Einträge je Seite, Standard `INBOX_PAGE_SIZE`, höchstens `INBOX_MAX_PAGE_SIZE`. */
  limit?: number;
};

/** Anzahl der Einträge je Sicht; so lang wie die Listen von `inbox`. */
export type InboxCounts = Record<InboxSide, number>;

// ---------------------------------------------------------------- Cursor

/** Sortierschlüssel des letzten Eintrags der Seite. */
type Cursor = { changedAt: number; assetId: string };

const encodeCursor = (c: Cursor) =>
  Buffer.from(JSON.stringify([c.changedAt, c.assetId])).toString("base64url");

function decodeCursor(cursor: string): Cursor {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (Array.isArray(value) && value.length === 2) {
      const [changedAt, assetId] = value;
      if (Number.isSafeInteger(changedAt) && typeof assetId === "string") {
        return { changedAt, assetId };
      }
    }
  } catch {
    // unten: ungültig
  }
  throw new DomainError("invalid", "Ungültiger Cursor");
}

// ---------------------------------------------------------------- Gründe finden

// ponytail: `rejected` durchläuft alle Assets (gemessen rund 20 ms je 25.000 Assets; Liste und Zähler
// bleiben bei 100.000 Versionen unter 100 ms). Ab einigen 100.000 Assets von `versions_created_by` aus führen
// (`users` → `versions` → `assets_current_version`) oder `versions(status, asset_id)` anlegen.

/** Ein Grund für einen Eintrag, ohne Inhalt; Zeiten in Millisekunden. */
type Point = { assetId: string; reason: InboxReason; since: number; changedAt: number };

/** Zeilen einer Abfrage mit einer Zeit `at` (`since` = `changedAt`) zu Gründen machen. */
const atPoints = (reason: InboxReason, rows: { assetId: string; at: number }[]): Point[] =>
  rows.map((r) => ({ assetId: r.assetId, reason, since: r.at, changedAt: r.at }));

const spanPoints = (
  reason: InboxReason,
  rows: { assetId: string; since: number; changedAt: number }[],
): Point[] => rows.map((r) => ({ ...r, reason }));

/**
 * Unentschiedene Sets mit Kandidaten, die nicht überholt sind: Ein später angelegtes Set desselben Projekts mit demselben
 * Ziel nimmt seinen Platz ein (bei gleicher Zeit das mit der größeren ID), wenn es entschieden ist oder aktiv mit
 * Kandidaten, ob mit Favorit oder ohne. Ein leerer Lauf (der Agent brach vor den Kandidaten ab) oder ein verworfener
 * (archiviert, ohne Entscheidung) nimmt niemandem den Platz: Sonst wartete für dieses Ziel gar nichts mehr. Ohne Ziel ist
 * ein Set nie überholt. `assets_set_target` hält die Suche nach dem Nachfolger klein.
 *
 * Der Favorit trennt die beiden Gründe (ADR 0021, ADR 0022), die Abfrage ist sonst dieselbe: Ohne Favorit überlässt der
 * Agent die Wahl dem Menschen, das ist eine Frage (`candidates`, Sicht `me`). Mit Favorit hat er selbst gewählt, und die
 * Wahl gilt — angesehen hat sie aber noch niemand (`set_open`, Sicht `pile`).
 * Zeit sind in beiden Fällen die Anlagezeiten der Kandidaten, der älteste und der jüngste.
 */
const candidatePoints = (db: Conn, assetFilter: SQL, reason: "candidates" | "set_open") =>
  spanPoints(
    reason,
    db.all<{ assetId: string; since: number; changedAt: number }>(sql`
      SELECT a.id AS assetId, min(v.created_at) AS since, max(v.created_at) AS changedAt
      FROM assets a
      JOIN projects p ON p.id = a.project_id
      JOIN versions v ON v.asset_id = a.id
      JOIN candidates c ON c.version_id = v.id
      WHERE a.kind = 'candidate_set' AND a.set_outcome IS NULL AND ${assetFilter}
        AND a.set_favorite_id IS ${reason === "candidates" ? sql`NULL` : sql`NOT NULL`}
        AND NOT EXISTS (SELECT 1 FROM assets n
                        WHERE n.set_target_id = a.set_target_id AND n.project_id = a.project_id
                          AND n.kind = 'candidate_set'
                          AND (n.created_at > a.created_at OR (n.created_at = a.created_at AND n.id > a.id))
                          AND (n.set_outcome IS NOT NULL
                               OR (n.archived_at IS NULL
                                   AND EXISTS (SELECT 1 FROM versions nv JOIN candidates nc ON nc.version_id = nv.id
                                               WHERE nv.asset_id = n.id))))
      GROUP BY a.id`),
  );

/**
 * `review` (ADR 0022, wörtlich zurückgeholt aus der Fassung vor ADR 0021): Die aktuelle Version eines Assets steht auf
 * „In Prüfung“ und stammt nicht vom Benutzer selbst — der Agent hält sie für fertig. Zeit ist der letzte Wechsel zu
 * `review`, ohne Verlauf (Altbestand) die Anlage der Version. Hat der Benutzer an dieser Version einen offenen
 * Wurzelthread, liegt der Ball beim Agenten (`open_thread`) und `review` entfällt; Threads an älteren Versionen,
 * erledigte, fremde und bloße Antworten ändern daran nichts. `r.asset_id = a.id` führt SQLite über `comments_open`, auf
 * `version_id` allein gibt es keinen Index.
 */
const reviewPoints = (db: Conn, userId: string, assetFilter: SQL) =>
  atPoints(
    "review",
    db.all<{ assetId: string; at: number }>(sql`
      SELECT a.id AS assetId,
        coalesce((SELECT max(s.created_at) FROM status_changes s
                  WHERE s.version_id = v.id AND s.to_status = 'review'), v.created_at) AS at
      FROM versions v
      JOIN assets a ON a.current_version_id = v.id
      JOIN projects p ON p.id = a.project_id
      WHERE v.status = 'review' AND v.created_by IS NOT ${userId} AND a.kind = 'asset' AND ${assetFilter}
        AND NOT EXISTS (SELECT 1 FROM comments r
                        WHERE r.state = 'open' AND r.asset_id = a.id AND r.version_id = v.id
                          AND r.parent_id IS NULL AND r.author_id = ${userId})`),
  );

/**
 * `fix_reported`: Zeit ist das Erledigen. Der Fix muss in der aktuellen Version stehen; ein Agent, der ohne Versionsangabe
 * erledigt, meldet keinen Fix, über den sich urteilen ließe. Ohne offenen Wurzelthread des Benutzers an dieser Version:
 * Mit einem Kommentar dort liegt der Ball beim Agenten (`open_thread`). `o.asset_id = a.id` führt SQLite über
 * `comments_open`, auf `version_id` allein gibt es keinen Index.
 */
const fixPoints = (db: Conn, userId: string, assetFilter: SQL) =>
  atPoints(
    "fix_reported",
    db.all<{ assetId: string; at: number }>(sql`
      SELECT a.id AS assetId, r.resolved_at AS at
      FROM comments r
      JOIN assets a ON a.id = r.asset_id
      JOIN projects p ON p.id = a.project_id
      JOIN versions v ON v.id = a.current_version_id
      JOIN users u ON u.id = r.resolved_by
      WHERE r.state = 'resolved' AND r.author_id = ${userId} AND r.resolved_in_version_id = a.current_version_id
        AND a.kind = 'asset' AND v.status IN ('draft', 'review') AND u.kind = 'agent' AND ${assetFilter}
        AND NOT EXISTS (SELECT 1 FROM comments o
                        WHERE o.state = 'open' AND o.asset_id = a.id AND o.version_id = v.id
                          AND o.parent_id IS NULL AND o.author_id = ${userId})`),
  );

/**
 * `mentioned`: je Kommentar mit Erwähnung durch andere, in einem offenen Thread. Seit dem Schreiben, geändert durch
 * Bearbeiten oder Wiederöffnen des Threads; das eigene Wiederöffnen des Erwähnten zählt nicht, eines ohne Urheber schon.
 */
const mentionPoints = (db: Conn, userId: string, assetFilter: SQL) =>
  spanPoints(
    "mentioned",
    db.all<{ assetId: string; since: number; changedAt: number }>(sql`
      SELECT r.asset_id AS assetId, c.created_at AS since,
        max(c.created_at, coalesce(c.edited_at, 0),
            CASE WHEN r.reopened_by IS NOT ${userId} THEN coalesce(r.reopened_at, 0) ELSE 0 END) AS changedAt
      FROM comment_mentions m
      JOIN comments c ON c.id = m.comment_id
      JOIN comments r ON r.id = coalesce(c.parent_id, c.id)
      JOIN assets a ON a.id = r.asset_id
      JOIN projects p ON p.id = a.project_id
      WHERE m.user_id = ${userId} AND c.author_id IS NOT ${userId} AND r.state = 'open' AND ${assetFilter}`),
  );

/**
 * `open_thread`: Wurzelthreads des Benutzers an Versionen und Kandidaten von Agenten, auch an behaltenen. Seit dem
 * Anlegen bzw. Wiederöffnen; geändert durch Antworten anderer (der Agent antwortet), nicht durch eigene.
 */
const threadPoints = (db: Conn, userId: string, assetFilter: SQL) =>
  spanPoints(
    "open_thread",
    db.all<{ assetId: string; since: number; changedAt: number }>(sql`
      SELECT r.asset_id AS assetId, max(r.created_at, coalesce(r.reopened_at, 0)) AS since,
        max(r.created_at, coalesce(r.reopened_at, 0),
            coalesce((SELECT max(coalesce(x.edited_at, x.created_at)) FROM comments x
                      WHERE x.parent_id = r.id AND x.author_id IS NOT ${userId}), 0)) AS changedAt
      FROM comments r
      JOIN versions v ON v.id = r.version_id
      JOIN users u ON u.id = v.created_by
      JOIN assets a ON a.id = r.asset_id
      JOIN projects p ON p.id = a.project_id
      WHERE r.state = 'open' AND r.author_id = ${userId} AND u.kind = 'agent' AND ${assetFilter}`),
  );

/** `rejected`: Zeit ist die letzte Verwerfung der Version; sie muss vom Benutzer stammen. */
const rejectionPoints = (db: Conn, userId: string, assetFilter: SQL) =>
  atPoints(
    "rejected",
    db.all<{ assetId: string; at: number }>(sql`
      SELECT a.id AS assetId, s.created_at AS at
      FROM versions v
      JOIN assets a ON a.current_version_id = v.id
      JOIN projects p ON p.id = a.project_id
      JOIN users u ON u.id = v.created_by
      JOIN status_changes s ON s.id = (SELECT l.id FROM status_changes l
                                       WHERE l.version_id = v.id AND l.to_status = 'rejected'
                                       ORDER BY l.created_at DESC, l.id DESC LIMIT 1)
      WHERE v.status = 'rejected' AND s.actor_id = ${userId} AND u.kind = 'agent' AND a.kind = 'asset'
        AND ${assetFilter}`),
  );

/**
 * `outcome`: Entscheidungen „Keiner passt“ (`none`) des Benutzers an Sets mit Kandidaten eines Agenten, solange kein
 * Folge-Set danach angelegt wurde (`setsWithFollowUp`). Zeit ist die Entscheidung. Eine Entscheidung `picked` (ADR 0020)
 * wartet auf keinen Agenten; eine bei `none` verworfene Wahl erscheint als `rejected` am Ziel.
 */
const outcomePoints = (db: Conn, userId: string, assetFilter: SQL) => {
  const rows = db.all<{ assetId: string; at: number }>(sql`
    SELECT a.id AS assetId, a.set_outcome_at AS at
    FROM assets a
    JOIN projects p ON p.id = a.project_id
    WHERE a.set_outcome = 'none' AND a.set_outcome_at IS NOT NULL
      AND a.set_outcome_by = ${userId}
      AND EXISTS (SELECT 1 FROM versions v JOIN users u ON u.id = v.created_by
                  WHERE v.asset_id = a.id AND u.kind = 'agent')
      AND ${assetFilter}`);
  const followed = setsWithFollowUp(
    db,
    rows.map((r) => ({ setId: r.assetId, at: r.at })),
  );
  return atPoints(
    "outcome",
    rows.filter((r) => !followed.has(r.assetId)),
  );
};

type Group = { assetId: string; reasons: Set<InboxReason>; since: number; changedAt: number };

/** Die Schnittmenge zweier Projektlisten; `undefined` heißt jeweils alle. */
const intersect = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
  a === undefined ? b : b === undefined ? a : a.filter((id) => b.includes(id));

/**
 * Die Gründe einer Sicht als Punkte, ungeordnet. `duty` sind die Punkte von `me`: „Vorgelegt“ zeigt nur, was nicht
 * schon Pflicht ist (steht ein Asset in „Wartet auf dich“, etwa weil ein Agent eine Korrektur gemeldet hat, gehört es
 * dorthin und nicht zweimal in den Eingang). Wer beide Sichten braucht, rechnet `me` einmal und gibt es hier herein;
 * ohne `duty` holt „Vorgelegt“ es selbst.
 */
export function pointsOf(
  db: Conn,
  side: InboxSide,
  userId: string,
  assetFilter: SQL,
  actionableFilter: SQL,
  inactionable: boolean,
  duty?: Point[],
): Point[] {
  // `candidates`, `set_open` und `review` warten auf eine Handlung und gelten nur, wo der Benutzer handeln darf.
  if (side === "me")
    return [
      ...(inactionable ? [] : candidatePoints(db, actionableFilter, "candidates")),
      ...fixPoints(db, userId, assetFilter),
      ...mentionPoints(db, userId, assetFilter),
    ];
  if (side === "agents")
    return [
      ...threadPoints(db, userId, assetFilter),
      ...rejectionPoints(db, userId, assetFilter),
      ...outcomePoints(db, userId, assetFilter),
    ];
  if (inactionable) return [];
  const pflicht = new Set(
    (duty ?? pointsOf(db, "me", userId, assetFilter, actionableFilter, inactionable)).map(
      (p) => p.assetId,
    ),
  );
  return [
    ...candidatePoints(db, actionableFilter, "set_open"),
    ...reviewPoints(db, userId, actionableFilter),
  ].filter((p) => !pflicht.has(p.assetId));
}

/** Die beiden Filter und ob der Benutzer irgendwo handeln darf; aus Reichweite und Handlungsrecht. */
export function scopeOf(
  projectIds: readonly string[] | undefined,
  actionableProjectIds: readonly string[] | undefined,
) {
  const actionable = intersect(projectIds, actionableProjectIds);
  return {
    assetFilter: activeAssets(projectIds),
    actionableFilter: activeAssets(actionable),
    inactionable: actionable?.length === 0,
  };
}

/**
 * Alle Einträge einer Sicht ohne Inhalt, ungeordnet: je Asset die Gründe, das älteste `since`, das jüngste `changedAt`.
 * `candidates`, `set_open` und `review` nur in `projectIds` geschnitten mit `actionableProjectIds`.
 */
function findEntries(
  db: Conn,
  side: InboxSide,
  userId: string,
  projectIds: readonly string[] | undefined,
  actionableProjectIds: readonly string[] | undefined,
): Group[] {
  if (projectIds?.length === 0) return [];
  const { assetFilter, actionableFilter, inactionable } = scopeOf(projectIds, actionableProjectIds);
  return groupPoints(pointsOf(db, side, userId, assetFilter, actionableFilter, inactionable));
}

/** Die Punkte zu Einträgen bündeln: je Asset die Gründe, das älteste `since`, das jüngste `changedAt`. */
export function groupPoints(points: Point[]): Group[] {
  const groups = new Map<string, Group>();
  for (const point of points) {
    const group = groups.get(point.assetId);
    if (group) {
      group.reasons.add(point.reason);
      group.since = Math.min(group.since, point.since);
      group.changedAt = Math.max(group.changedAt, point.changedAt);
    } else {
      groups.set(point.assetId, {
        assetId: point.assetId,
        reasons: new Set([point.reason]),
        since: point.since,
        changedAt: point.changedAt,
      });
    }
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------- Inhalte einer Seite

/**
 * Thumbnail des ersten Kandidaten, der eins hat, je Set (wie die erste Stelle von `previewSha256s`): Ein Set hat keine
 * fachlich aktuelle Version, und der jüngste Kandidat hat sein Thumbnail oft noch nicht.
 */
export function firstCandidateThumbnails(db: Conn, setIds: string[]): Map<string, string> {
  if (setIds.length === 0) return new Map();
  // SQLite: Mit `min()` stammt die übrige Spalte aus der Zeile des kleinsten Werts.
  const rows = db
    .select({
      setId: versions.assetId,
      sha256: renditions.blobSha256,
      first: sql`min(${versions.number})`,
    })
    .from(renditions)
    .innerJoin(versions, eq(versions.id, renditions.versionId))
    .where(and(inArray(versions.assetId, setIds), eq(renditions.kind, LIST_THUMBNAIL_KIND)))
    .groupBy(versions.assetId)
    .all();
  return new Map(rows.map((r) => [r.setId, r.sha256]));
}

/** Assets, Zähler, Vorschauen und Benutzer einer Seite: je eine Abfrage. */
function withContent(db: Conn, page: Group[]): InboxEntry[] {
  if (page.length === 0) return [];
  const info = new Map(
    db
      .select({
        id: assets.id,
        kind: assets.kind,
        projectId: assets.projectId,
        projectSlug: projects.slug,
        slug: assets.slug,
        name: assets.name,
        type: assets.type,
        currentVersion: versions.number,
        status: versions.status,
        createdBy: versions.createdBy,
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
  const idsOf = (kind: AssetKind) =>
    page.map((g) => g.assetId).filter((id) => info.get(id)?.kind === kind);
  const setIds = idsOf("candidate_set");
  const counts = candidateCountsOf(db, setIds);
  const setCreators = setCreatorsOf(db, setIds);
  const thumbnails = new Map([
    ...thumbnailsOf(db, idsOf("asset")),
    ...firstCandidateThumbnails(db, setIds),
  ]);
  const userOf = userRefLookup(
    db,
    [...info.values()].map((a) => a.createdBy),
  );

  return page.map((group): InboxEntry => {
    const asset = info.get(group.assetId);
    if (!asset) throw new Error(`Asset ${group.assetId} verschwand während des Abrufs`);
    const isSet = asset.kind === "candidate_set";
    return {
      kind: asset.kind,
      assetId: asset.id,
      ref: `${asset.projectSlug}/${asset.slug}`,
      projectId: asset.projectId,
      projectSlug: asset.projectSlug,
      slug: asset.slug,
      name: asset.name,
      type: asset.type,
      currentVersion: isSet ? null : asset.currentVersion,
      status: isSet ? null : asset.status,
      thumbnailSha256: thumbnails.get(asset.id) ?? null,
      reasons: INBOX_REASONS.filter((r) => group.reasons.has(r)),
      since: new Date(group.since),
      changedAt: new Date(group.changedAt),
      creator: isSet ? (setCreators.get(asset.id) ?? null) : userOf(asset.createdBy),
      counts: isSet ? (counts.get(asset.id) ?? null) : null,
    };
  });
}

/**
 * Der Eingang des Benutzers `userId` in einer Sicht, jüngste Änderung zuerst (bei gleicher Zeit die größere Asset-ID),
 * geblättert über Einträge. Nur aktive Assets in aktiven Projekten. Wer nach `project` filtert oder blättert, gibt bei
 * jeder Seite dieselben Angaben mit; der Cursor trägt nur die Position.
 */
export function inbox(db: Conn, filter: InboxFilter): Inbox {
  const limit = Math.min(Math.max(filter.limit ?? INBOX_PAGE_SIZE, 1), INBOX_MAX_PAGE_SIZE);
  const cursor = filter.cursor === undefined ? undefined : decodeCursor(filter.cursor);
  const projectId =
    filter.project === undefined ? undefined : getProject(db, filter.project, filter.projectIds).id;
  const projectIds = projectId === undefined ? filter.projectIds : [projectId];

  const sorted = findEntries(
    db,
    filter.side,
    filter.userId,
    projectIds,
    filter.actionableProjectIds,
  )
    .filter(
      (g) =>
        !cursor ||
        g.changedAt < cursor.changedAt ||
        (g.changedAt === cursor.changedAt && g.assetId < cursor.assetId),
    )
    .sort((a, b) => b.changedAt - a.changedAt || (a.assetId < b.assetId ? 1 : -1));
  const page = sorted.slice(0, limit);
  const last = page.at(-1);
  return {
    items: withContent(db, page),
    nextCursor:
      sorted.length > limit && last
        ? encodeCursor({ changedAt: last.changedAt, assetId: last.assetId })
        : undefined,
  };
}

/**
 * Wie viele Einträge jede Sicht hat; dieselben wie die Listen von `inbox` (gleiche Abfragen, gleiche
 * Projektbeschränkung), für die Zähler der Seitenleiste.
 */
export function inboxCounts(
  db: Conn,
  filter: Pick<InboxFilter, "userId" | "projectIds" | "actionableProjectIds">,
): InboxCounts {
  if (filter.projectIds?.length === 0) return { me: 0, pile: 0, agents: 0 };
  const { assetFilter, actionableFilter, inactionable } = scopeOf(
    filter.projectIds,
    filter.actionableProjectIds,
  );
  const points = (side: InboxSide, duty?: Point[]) =>
    pointsOf(db, side, filter.userId, assetFilter, actionableFilter, inactionable, duty);
  // `me` wird einmal gerechnet; „Vorgelegt“ grenzt sich dagegen ab und braucht es nicht noch einmal.
  const duty = points("me");
  return {
    me: groupPoints(duty).length,
    pile: groupPoints(points("pile", duty)).length,
    agents: groupPoints(points("agents")).length,
  };
}
