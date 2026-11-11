// Offenes Feedback (F-64, #51): alles, was ein Akteur (Agent oder Mensch) als Nächstes bearbeiten soll, gruppiert
// nach Asset bzw. Kandidaten-Set. Grundlage für `GET /feedback/open`, `kiste feedback` und `list_open_feedback`.
//
// Quellen:
// (a) offene Threads an Versionen und Kandidaten, die der Akteur angelegt hat; ein eigener Wurzelkommentar zählt
//     erst, wenn jemand anderes geantwortet hat (eine eigene Notiz ist kein Feedback);
// (b) offene Threads, in denen jemand anderes den Akteur @erwähnt (Wurzel oder Antwort);
// (c) offene Verwerfungen eigener Versionen (`openRejections`);
// (d) Entscheidung über ein Set (ADR 0020), an einem Set mit Kandidaten des Akteurs, von jemand anderem: `none` offen,
//     bis ein Folge-Set (`provenance.derivedFrom` auf das Set, angelegt nach der Entscheidung) existiert, ohne `since`
//     also wie alt es auch ist; `picked` als Information nur im Fenster seit `since`, ohne `since` der letzten 7 Tage.
//
// Abrufe im Kreis: Jeder Punkt hat eine Änderungszeit (Thread: letzter Beitrag anderer oder Wiederöffnen durch andere,
// Verwerfung: ihr Zeitpunkt, Entscheidung: ihr Zeitpunkt). Eigene Kommentare, Bearbeitungen und Wiederöffnen des
// Akteurs zählen nicht, ebenso wenig seine eigene Entscheidung; ältere Zeilen ohne Urheber (`reopened_by` leer, #185)
// zählen. Ein Abruf zur Zeit `asOf` meldet nur Punkte, die sich davor geändert haben, mit `since` nur die ab `since`
// (einschließlich): Jede Änderung fällt so in genau ein Fenster [since, asOf), und `nextSince` = `asOf` schließt
// lückenlos an. Was in derselben Millisekunde wie der Abruf entsteht, kommt mit dem nächsten.
//
// Blättern: Alle Seiten rechnen mit `asOf`, `since` und Projekt der ersten Seite (im Cursor). Punkte, die sich ab
// `asOf` ändern, zählen auf keiner Seite. Zwischen zwei Seiten kann der Schlüssel einer Gruppe (ihr ältester Punkt) so
// nur wachsen, außer durch die Ausnahmen unten: Eine Gruppe kommt schlimmstenfalls zweimal, fehlt aber nie, und was sich
// ab `asOf` ändert, kommt mit dem nächsten Abruf. Ausnahmen, in denen etwas nur noch ein Abruf ohne `since` zeigt:
// - Vorgänge ohne eigenen Zeitstempel (eine ältere verworfene Version wieder aktuell machen, aus dem Archiv holen,
//   verschieben): Ihre Punkte tragen alte Zeiten; `since` erfasst sie nicht, und beim Blättern können sie den
//   Schlüssel ihrer Gruppe senken.
// - Eine Antwort, die ab `asOf` geschrieben und während des Blätterns wieder gelöscht wird: Ihr Thread fehlt auf den
//   späteren Seiten. Liegt seine Änderungszeit ohne die Antwort vor `asOf` (= `nextSince`), meldet ihn auch der
//   nächste Abruf mit `since` nicht, sonst schon. Taucht er noch während des Blätterns wieder auf, kann er den
//   Schlüssel seiner Gruppe senken.
import { asc, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { type Anchor, type AnchorPx, anchorPixels } from "../anchors.ts";
import {
  type AssetKind,
  DomainError,
  FEEDBACK_MAX_PAGE_SIZE,
  FEEDBACK_PAGE_SIZE,
  FEEDBACK_PICKED_WINDOW_MS,
  FEEDBACK_REASONS,
  type FeedbackReason,
  type SetDecisionKind,
  type VersionStatus,
} from "../index.ts";
import { type SetDecision, setChoicesOf, setsWithFollowUp, toSetDecision } from "./candidates.ts";
import { getProject } from "./catalog.ts";
import { anchorSizeOf, imageSizeOf } from "./comments.ts";
import type { Conn } from "./index.ts";
import { assets, comments, projects, versions } from "./schema.ts";
import { type OpenRejection, openRejections } from "./status.ts";
import { type UserRef, userRefLookup } from "./users.ts";

export type FeedbackComment = {
  id: string;
  /** `null`, wenn das Admin-Token kommentiert hat. */
  author: UserRef | null;
  /** Markdown, wie gespeichert. */
  body: string;
  createdAt: Date;
  editedAt: Date | null;
};

export type FeedbackThread = {
  /** ID des Wurzelkommentars: darauf antworten (`parentId`) und ihn erledigen. */
  id: string;
  /** Die kommentierte Version bzw. der kommentierte Kandidat. */
  version: number;
  versionId: string;
  /** Ort des Wurzelkommentars an der Version (F-53, ADR 0013); `null` ohne Ort. */
  anchor: Anchor | null;
  /** Der Ort in Pixeln der Hauptdatei, bei einem Bild bekannter Größe, sonst `null`. */
  anchorPx: AnchorPx | null;
  /** Warum der Thread dabei ist; beides, wenn er an einer eigenen Version steht und den Akteur erwähnt. */
  reasons: FeedbackReason[];
  /** Seit wann der Thread offen ist (Wurzelkommentar angelegt). */
  createdAt: Date;
  /** Letzte Änderung durch andere (Kommentar, Antwort, Bearbeitung) oder letztes Wiederöffnen; `since` prüft sie. */
  changedAt: Date;
  /** Wurzelkommentar zuerst, dann die Antworten, älteste zuerst. */
  comments: FeedbackComment[];
};

export type FeedbackRejection = Pick<
  OpenRejection,
  "version" | "versionId" | "reason" | "rejectedBy" | "rejectedAt"
>;

export type FeedbackGroup = {
  kind: AssetKind;
  assetId: string;
  projectSlug: string;
  slug: string;
  /** `projekt/asset` bzw. `projekt/set`. */
  ref: string;
  name: string;
  /** Nur bei Kandidaten-Sets: ein Rohmaterial-Set (ADR 0021); bei Assets `false`. */
  raw: boolean;
  /** Aktuelle Version und ihr Status; bei Kandidaten-Sets `null` (dort ohne fachliche Bedeutung, ADR 0006). */
  currentVersion: number | null;
  status: VersionStatus | null;
  /** Ältester Punkt der Gruppe: Threads nach `createdAt`, Verwerfung nach `rejectedAt`, Entscheidung nach `at`. */
  oldestAt: Date;
  threads: FeedbackThread[];
  /** Nur bei Assets; ein Set hat keine fachlich aktuelle Version. */
  rejection: FeedbackRejection | null;
  /**
   * Nur bei Kandidaten-Sets: die Entscheidung eines anderen (ADR 0020). `none` steht da, bis ein Folge-Set folgte,
   * `picked` nur im Fenster des Abrufs (`since`, ohne `since` sieben Tage); sonst `null`.
   */
  decision: SetDecision | null;
};

export type OpenFeedback = {
  items: FeedbackGroup[];
  nextCursor?: string;
  /**
   * Serverzeit zu Beginn des Abrufs, auf allen Seiten derselbe Wert: `since` für den nächsten Abruf, nach der letzten
   * Seite.
   */
  nextSince: Date;
};

export type FeedbackFilter = {
  /** Der Akteur: seine Versionen, Kandidaten und Erwähnungen. */
  userId: string;
  /** Nur dieses Projekt (ID oder Slug); fremd oder unbekannt: `not_found`. Mit `cursor` ohne Wirkung. */
  project?: string;
  /** Erlaubte Projekte eines Tokens (ADR 0008); nicht Teil der API. Gilt auch mit `cursor`. */
  projectIds?: readonly string[];
  /** Nur Änderungen ab diesem Zeitpunkt (einschließlich). Mit `cursor` ohne Wirkung. */
  since?: Date;
  /** Aus `nextCursor` der vorigen Seite; trägt Abrufzeit, `since` und Projekt der ersten Seite. */
  cursor?: string;
  /** Gruppen je Seite, Standard `FEEDBACK_PAGE_SIZE`, höchstens `FEEDBACK_MAX_PAGE_SIZE`. */
  limit?: number;
  /** Für Tests: Serverzeit des Abrufs. */
  now?: Date;
};

// ---------------------------------------------------------------- Cursor

/**
 * Was alle Seiten eines Abrufs gemeinsam haben (Abrufzeit, `since` und Projekt der ersten Seite) und der
 * Sortierschlüssel der letzten Gruppe (ältester Punkt, Asset-ID).
 */
type Cursor = {
  asOf: number;
  since: number | null;
  projectId: string | null;
  oldest: number;
  assetId: string;
};

const encodeCursor = (c: Cursor) =>
  Buffer.from(JSON.stringify([c.asOf, c.since, c.projectId, c.oldest, c.assetId])).toString(
    "base64url",
  );

function decodeCursor(cursor: string): Cursor {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (Array.isArray(value) && value.length === 5) {
      const [asOf, since, projectId, oldest, assetId] = value;
      if (
        Number.isSafeInteger(asOf) &&
        (since === null || Number.isSafeInteger(since)) &&
        (projectId === null || typeof projectId === "string") &&
        Number.isSafeInteger(oldest) &&
        typeof assetId === "string"
      ) {
        return { asOf, since, projectId, oldest, assetId };
      }
    }
  } catch {
    // unten: ungültig
  }
  throw new DomainError("invalid", "Ungültiger Cursor");
}

// ---------------------------------------------------------------- Punkte finden

/** Ein offener Thread, ohne Inhalt; Zeiten in Millisekunden. */
type ThreadPoint = {
  id: string;
  assetId: string;
  createdAt: number;
  changedAt: number;
  reasons: string;
};

/**
 * Ein Set mit gemeldeter Entscheidung, ohne Inhalt; `at` ist ihre Zeit in Millisekunden, `kind` der Wert von
 * `set_outcome`.
 */
type DecisionPoint = { assetId: string; at: number; kind: SetDecisionKind };

/** Nur aktive Assets in aktiven Projekten, ggf. nur erlaubte Projekte (Aliase `a` und `p`). */
export const activeAssets = (projectIds: readonly string[] | undefined) => sql`
  a.archived_at IS NULL AND p.archived_at IS NULL
  ${
    projectIds
      ? sql`AND a.project_id IN (${sql.join(
          projectIds.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql``
  }`;

/**
 * Offene Threads aus (a) und (b), je Thread eine Zeile mit allen Gründen. `changedAt`: jüngster Beitrag anderer
 * (angelegt oder bearbeitet) oder letztes Wiederöffnen, außer der Akteur hat selbst wieder geöffnet (ohne Urheber zählt
 * es). Die Abfrage geht über die offenen Wurzelkommentare
 * (`comments_open`) und die Erwähnungen des Akteurs (`comment_mentions_user`).
 */
function threadPoints(db: Conn, userId: string, assetFilter: SQL): ThreadPoint[] {
  return db.all<ThreadPoint>(sql`
    WITH matched (root_id, reason) AS (
      SELECT r.id, 'own_version'
      FROM comments r JOIN versions v ON v.id = r.version_id
      WHERE r.state = 'open' AND v.created_by = ${userId}
        AND (r.author_id IS NOT ${userId}
             OR EXISTS (SELECT 1 FROM comments x WHERE x.parent_id = r.id AND x.author_id IS NOT ${userId}))
      UNION
      SELECT coalesce(c.parent_id, c.id), 'mentioned'
      FROM comment_mentions m JOIN comments c ON c.id = m.comment_id
      WHERE m.user_id = ${userId} AND c.author_id IS NOT ${userId}
    )
    SELECT r.id AS id, r.asset_id AS assetId, r.created_at AS createdAt,
      group_concat(m.reason) AS reasons,
      max(
        CASE WHEN r.author_id IS NOT ${userId} THEN coalesce(r.edited_at, r.created_at) ELSE 0 END,
        CASE WHEN r.reopened_by IS NOT ${userId} THEN coalesce(r.reopened_at, 0) ELSE 0 END,
        coalesce((SELECT max(coalesce(x.edited_at, x.created_at)) FROM comments x
                  WHERE x.parent_id = r.id AND x.author_id IS NOT ${userId}), 0)
      ) AS changedAt
    FROM matched m
    JOIN comments r ON r.id = m.root_id
    JOIN assets a ON a.id = r.asset_id
    JOIN projects p ON p.id = a.project_id
    WHERE r.state = 'open' AND ${assetFilter}
    GROUP BY r.id`);
}

/**
 * Sets mit Entscheidung (d), in denen der Akteur Kandidaten angelegt hat, von jemand anderem entschieden (die eigene
 * Entscheidung ist kein Feedback an einen selbst): `picked` alle (das Fenster prüft der Aufrufer), `none` nur ohne
 * Folge-Set (`setsWithFollowUp`). Die Abfrage geht über den Index auf den entschiedenen Sets; das `+` vor `v.created_by`
 * hält SQLite vom Index `versions_created_by` ab, der alle Versionen des Akteurs durchliefe.
 */
function decisionPoints(db: Conn, userId: string, assetFilter: SQL): DecisionPoint[] {
  const rows = db.all<DecisionPoint>(sql`
    SELECT a.id AS assetId, a.set_outcome_at AS at, a.set_outcome AS kind
    FROM assets a
    JOIN projects p ON p.id = a.project_id
    WHERE a.set_outcome IS NOT NULL AND a.set_outcome_at IS NOT NULL AND a.set_outcome_by IS NOT ${userId}
      AND EXISTS (SELECT 1 FROM versions v WHERE v.asset_id = a.id AND +v.created_by = ${userId})
      AND ${assetFilter}`);
  const followed = setsWithFollowUp(
    db,
    rows.filter((r) => r.kind === "none").map((r) => ({ setId: r.assetId, at: r.at })),
  );
  return rows.filter((r) => r.kind === "picked" || !followed.has(r.assetId));
}

type Group = {
  assetId: string;
  oldest: number;
  threads: ThreadPoint[];
  rejection?: OpenRejection;
  /** Zeit der Entscheidung, wenn sie gemeldet wird. */
  decisionAt?: number;
};

// ---------------------------------------------------------------- Inhalte einer Seite

/**
 * Offenes Feedback des Benutzers `userId`, gruppiert nach Asset bzw. Set, älteste Punkte zuerst (Gruppen nach ihrem
 * ältesten Punkt, darin jeder Punkt nach seiner Zeit). Ein Thread kommt nur einmal, auch wenn er aus mehreren
 * Quellen stammt; nur aktive Assets in aktiven Projekten. Geblättert wird über Gruppen.
 *
 * Erst werden alle Punkte ohne Inhalt gesucht (eine Abfrage je Quelle, unabhängig von ihrer Zahl), dann nur für die
 * Gruppen der Seite Assets, Kommentare, Entscheidungen und Benutzer nachgeladen, je eine Abfrage.
 */
export function openFeedback(db: Conn, filter: FeedbackFilter): OpenFeedback {
  const { userId } = filter;
  const limit = Math.min(Math.max(filter.limit ?? FEEDBACK_PAGE_SIZE, 1), FEEDBACK_MAX_PAGE_SIZE);
  // Mit Cursor gelten Abrufzeit, `since` und Projekt der ersten Seite; abweichende Angaben zählen nicht.
  const cursor = filter.cursor === undefined ? undefined : decodeCursor(filter.cursor);
  const asOf = cursor ? cursor.asOf : (filter.now ?? new Date()).getTime();
  const sinceMs = cursor ? (cursor.since ?? undefined) : filter.since?.getTime();
  const project = cursor ? (cursor.projectId ?? undefined) : filter.project;
  const nextSince = new Date(asOf);
  // Auch ein Projekt aus dem Cursor muss der Akteur sehen dürfen.
  const projectId =
    project === undefined ? undefined : getProject(db, project, filter.projectIds).id;
  const projectIds = projectId === undefined ? filter.projectIds : [projectId];
  if (projectIds?.length === 0) return { items: [], nextSince };
  const assetFilter = activeAssets(projectIds);
  /** Im Fenster dieses Abrufs: geändert vor `asOf` und, mit `since`, ab `since`. */
  const inWindow = (changedAt: number) =>
    changedAt < asOf && (sinceMs === undefined || changedAt >= sinceMs);

  const groups = new Map<string, Group>();
  const groupOf = (assetId: string) => {
    let group = groups.get(assetId);
    if (!group) {
      group = { assetId, oldest: Number.POSITIVE_INFINITY, threads: [] };
      groups.set(assetId, group);
    }
    return group;
  };

  for (const thread of threadPoints(db, userId, assetFilter)) {
    if (!inWindow(thread.changedAt)) continue;
    const group = groupOf(thread.assetId);
    group.threads.push(thread);
    group.oldest = Math.min(group.oldest, thread.createdAt);
  }
  for (const rejection of openRejections(db, { createdBy: userId, projectIds })) {
    // Ohne Verlauf (Altbestand) hat eine Verwerfung keine Zeit: offen ja, geändert seit `since` nie.
    const at = rejection.rejectedAt?.getTime() ?? 0;
    if (!inWindow(at) || (sinceMs !== undefined && rejection.rejectedAt === null)) continue;
    const group = groupOf(rejection.asset.id);
    group.rejection = rejection;
    group.oldest = Math.min(group.oldest, at);
  }
  /** Beginn des Fensters für Entscheidungen `picked`: `since`, sonst sieben Tage vor dem Abruf. */
  const from = sinceMs ?? asOf - FEEDBACK_PICKED_WINDOW_MS;
  for (const decision of decisionPoints(db, userId, assetFilter)) {
    const picked = decision.kind === "picked";
    if (picked ? decision.at < from || decision.at >= asOf : !inWindow(decision.at)) continue;
    const group = groupOf(decision.assetId);
    group.decisionAt = decision.at;
    group.oldest = Math.min(group.oldest, decision.at);
  }

  const sorted = [...groups.values()]
    .filter(
      (g) =>
        !cursor ||
        g.oldest > cursor.oldest ||
        (g.oldest === cursor.oldest && g.assetId > cursor.assetId),
    )
    .sort((a, b) => a.oldest - b.oldest || (a.assetId < b.assetId ? -1 : 1));
  const page = sorted.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    sorted.length > limit && last
      ? encodeCursor({
          asOf,
          since: sinceMs ?? null,
          projectId: projectId ?? null,
          oldest: last.oldest,
          assetId: last.assetId,
        })
      : undefined;
  return { items: withContent(db, page), nextCursor, nextSince };
}

/** Assets, Threads und Entscheidungen einer Seite: je eine Abfrage, dazu eine für alle Benutzer. */
function withContent(db: Conn, page: Group[]): FeedbackGroup[] {
  if (page.length === 0) return [];
  const info = new Map(
    db
      .select({
        id: assets.id,
        kind: assets.kind,
        slug: assets.slug,
        name: assets.name,
        projectSlug: projects.slug,
        currentVersion: versions.number,
        status: versions.status,
        setOutcome: assets.setOutcome,
        setOutcomeReasons: assets.setOutcomeReasons,
        setOutcomeNote: assets.setOutcomeNote,
        setOutcomeBy: assets.setOutcomeBy,
        setOutcomeAt: assets.setOutcomeAt,
        setTargetId: assets.setTargetId,
        setRaw: assets.setRaw,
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

  const rootIds = page.flatMap((g) => g.threads.map((t) => t.id));
  const commentRows =
    rootIds.length === 0
      ? []
      : db
          .select({
            id: comments.id,
            parentId: comments.parentId,
            versionId: comments.versionId,
            version: versions.number,
            anchor: comments.anchor,
            anchorSize: anchorSizeOf(comments.anchor, versions.metadata),
            authorId: comments.authorId,
            body: comments.body,
            createdAt: comments.createdAt,
            editedAt: comments.editedAt,
          })
          .from(comments)
          .innerJoin(versions, eq(versions.id, comments.versionId))
          .where(or(inArray(comments.id, rootIds), inArray(comments.parentId, rootIds)))
          .orderBy(asc(comments.createdAt), asc(comments.id))
          .all();

  const decided = page.filter((g) => g.decisionAt !== undefined).map((g) => g.assetId);
  const choicesOf = setChoicesOf(db, decided);
  const userOf = userRefLookup(db, [
    ...commentRows.map((c) => c.authorId),
    ...decided.map((id) => info.get(id)?.setOutcomeBy ?? null),
  ]);
  const threadComments = new Map<string, typeof commentRows>();
  for (const row of commentRows) {
    const rootId = row.parentId ?? row.id;
    threadComments.set(rootId, [...(threadComments.get(rootId) ?? []), row]);
  }

  return page.map((group): FeedbackGroup => {
    const asset = info.get(group.assetId);
    if (!asset) throw new Error(`Asset ${group.assetId} verschwand während des Abrufs`);
    const isSet = asset.kind === "candidate_set";
    const threads = group.threads
      .map((point): FeedbackThread => {
        const rows = threadComments.get(point.id) ?? [];
        const root = rows.find((r) => r.id === point.id);
        if (!root) throw new Error(`Kommentar ${point.id} verschwand während des Abrufs`);
        return {
          id: point.id,
          version: root.version,
          versionId: root.versionId,
          anchor: root.anchor,
          anchorPx: root.anchor && anchorPixels(root.anchor, imageSizeOf(root.anchorSize)),
          reasons: FEEDBACK_REASONS.filter((r) => point.reasons.split(",").includes(r)),
          createdAt: new Date(point.createdAt),
          changedAt: new Date(point.changedAt),
          // Wurzel zuerst, auch wenn eine Antwort dieselbe Zeit hat.
          comments: [root, ...rows.filter((r) => r !== root)].map((r) => ({
            id: r.id,
            author: userOf(r.authorId),
            body: r.body,
            createdAt: r.createdAt,
            editedAt: r.editedAt,
          })),
        };
      })
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
    const { rejection } = group;
    return {
      kind: asset.kind,
      assetId: asset.id,
      projectSlug: asset.projectSlug,
      slug: asset.slug,
      ref: `${asset.projectSlug}/${asset.slug}`,
      name: asset.name,
      raw: isSet && asset.setRaw,
      currentVersion: isSet ? null : asset.currentVersion,
      status: isSet ? null : asset.status,
      oldestAt: new Date(group.oldest),
      threads,
      rejection: rejection
        ? {
            version: rejection.version,
            versionId: rejection.versionId,
            reason: rejection.reason,
            rejectedBy: rejection.rejectedBy,
            rejectedAt: rejection.rejectedAt,
          }
        : null,
      decision:
        group.decisionAt === undefined
          ? null
          : toSetDecision(
              asset,
              choicesOf.get(asset.id) ?? { favorite: null, pick: null, target: null },
              userOf,
            ),
    };
  });
}
