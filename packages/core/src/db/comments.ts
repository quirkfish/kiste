// Kommentare an Versionen (F-50, F-51): Threads mit einer Ebene Antworten, offen/erledigt, @Erwähnungen.
import {
  type AnyColumn,
  and,
  asc,
  count,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  type Anchor,
  type AnchorPx,
  type AnchorVersion,
  anchorPixels,
  checkAnchorTarget,
  parseAnchor,
} from "../anchors.ts";
import {
  type AuditContext,
  type AuditTarget,
  COMMENT_MAX_LENGTH,
  COMMENTS_MAX_PAGE_SIZE,
  COMMENTS_PAGE_SIZE,
  type CommentState,
  DomainError,
  newId,
} from "../index.ts";
import { mentionedHandles } from "../mentions.ts";
import { assetTarget, recordAudit } from "./audit.ts";
import { getAsset, getVersionById, listRenditions, touchAsset } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { assets, commentMentions, comments, users, versions } from "./schema.ts";
import { indexAsset } from "./search.ts";
import { type UserRef, userRefLookup } from "./users.ts";

/**
 * Wer handelt: ein Benutzer oder das Admin-Token (`userId: null`). Wer moderiert (`mayModerate`: Admin-Token, globaler
 * Admin oder Projekt-Admin im Projekt des Kommentars, nie per API-Token; ADR 0016), darf auch fremde Kommentare
 * bearbeiten und löschen. `audit`: Kontext für das Audit-Log (Löschen, fremd Ändern, Wiederöffnen; ADR 0018).
 */
export type CommentActor = { userId: string | null; mayModerate: boolean; audit?: AuditContext };

export type Comment = {
  id: string;
  assetId: string;
  versionId: string;
  /** Nummer der kommentierten Version. */
  version: number;
  /** Wurzelkommentar, auf den dieser antwortet; `null` bei Wurzelkommentaren. */
  parentId: string | null;
  /** `null`, wenn das Admin-Token kommentiert hat. */
  author: UserRef | null;
  body: string;
  /** Ort an der Version (F-53, ADR 0013); nur Wurzelkommentare haben einen, sonst `null`. */
  anchor: Anchor | null;
  /** Der Ort in Pixeln der Hauptdatei, bei einem Bild bekannter Größe (`anchorPixels`), sonst `null`. */
  anchorPx: AnchorPx | null;
  /** Nur Wurzelkommentare haben einen Zustand; Antworten `null`. */
  state: CommentState | null;
  /** Handles der aufgelösten @Erwähnungen, alphabetisch. */
  mentions: string[];
  resolvedBy: UserRef | null;
  resolvedAt: Date | null;
  /** Nummer der Version, die den Kommentar behebt. */
  resolvedInVersion: number | null;
  createdAt: Date;
  editedAt: Date | null;
  /**
   * Wer den Text zuletzt geändert hat; `null`, solange er unverändert ist, wenn das Admin-Token bearbeitet hat oder bei
   * älteren Bearbeitungen ohne Urheber (`editedAt` unterscheidet).
   */
  editedBy: UserRef | null;
};

const commentVersion = alias(versions, "comment_version");
const fixVersion = alias(versions, "fix_version");
const parent = alias(comments, "parent");

/**
 * Bildgröße der Version zu einem Anker als JSON-Liste `[Breite, Höhe, Breite, Höhe]`: erst die ausgelesene
 * (`metadata.auto.image`), dann die gelieferte (`metadata.width`/`height`); `imageSizeOf` liest sie. Nur zu verorteten
 * Kommentaren, sonst bleiben die Metadaten ungelesen (bei ComfyUI-Bildern steht in `auto.raw` der ganze Workflow).
 */
export const anchorSizeOf = (anchor: AnyColumn, metadata: AnyColumn) =>
  sql<
    string | null
  >`CASE WHEN ${anchor} IS NULL THEN NULL ELSE json_extract(${metadata}, '$.auto.image.width', '$.auto.image.height', '$.width', '$.height') END`;

const isSize = (value: unknown): value is number => typeof value === "number" && value > 0;

/** Die Größe aus `anchorSizeOf`: die ausgelesene, sonst die gelieferte; ohne brauchbare Werte `null`. */
export function imageSizeOf(json: string | null): { width: number; height: number } | null {
  if (json === null) return null;
  const [width, height, givenWidth, givenHeight] = JSON.parse(json) as unknown[];
  if (isSize(width) && isSize(height)) return { width, height };
  return isSize(givenWidth) && isSize(givenHeight)
    ? { width: givenWidth, height: givenHeight }
    : null;
}

const commentSelect = (db: Conn) =>
  db
    .select({
      ...getTableColumns(comments),
      version: commentVersion.number,
      resolvedInVersion: fixVersion.number,
      anchorSize: anchorSizeOf(comments.anchor, commentVersion.metadata),
    })
    .from(comments)
    .innerJoin(commentVersion, eq(commentVersion.id, comments.versionId))
    .leftJoin(fixVersion, eq(fixVersion.id, comments.resolvedInVersionId))
    .leftJoin(parent, eq(parent.id, comments.parentId));

type CommentRow = NonNullable<ReturnType<ReturnType<typeof commentSelect>["get"]>>;

/** Autoren, Erledigende und Erwähnungen für alle Zeilen auf einmal nachschlagen. */
function toComments(db: Conn, rows: CommentRow[]): Comment[] {
  const userOf = userRefLookup(
    db,
    rows.flatMap((r) => [r.authorId, r.resolvedBy, r.editedBy]),
  );
  const mentions = new Map<string, string[]>();
  if (rows.length > 0) {
    const found = db
      .select({ commentId: commentMentions.commentId, handle: users.handle })
      .from(commentMentions)
      .innerJoin(users, eq(users.id, commentMentions.userId))
      .where(
        inArray(
          commentMentions.commentId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(users.handle))
      .all();
    for (const m of found)
      mentions.set(m.commentId, [...(mentions.get(m.commentId) ?? []), m.handle]);
  }
  return rows.map((r) => ({
    id: r.id,
    assetId: r.assetId,
    versionId: r.versionId,
    version: r.version,
    parentId: r.parentId,
    author: userOf(r.authorId),
    body: r.body,
    anchor: r.anchor,
    anchorPx: r.anchor && anchorPixels(r.anchor, imageSizeOf(r.anchorSize)),
    state: r.state,
    mentions: mentions.get(r.id) ?? [],
    resolvedBy: userOf(r.resolvedBy),
    resolvedAt: r.resolvedAt,
    resolvedInVersion: r.resolvedInVersion,
    createdAt: r.createdAt,
    editedAt: r.editedAt,
    editedBy: userOf(r.editedBy),
  }));
}

export function getComment(db: Conn, id: string): Comment {
  const [comment] = toComments(db, commentSelect(db).where(eq(comments.id, id)).all());
  if (!comment) throw new DomainError("not_found", "Kommentar nicht gefunden");
  return comment;
}

function commentRow(db: Conn, id: string) {
  const row = db.select().from(comments).where(eq(comments.id, id)).get();
  if (!row) throw new DomainError("not_found", "Kommentar nicht gefunden");
  return row;
}

/** Position in der Liste: `createdAt` (ms) und ID des letzten Kommentars der vorigen Seite. */
const CURSOR = /^(\d{1,15})-([0-9a-f-]{36})$/;
/** Der Cursor, der hinter dem Kommentar fortsetzt; auch für den, der eine Seite selbst kürzt (MCP `list_comments`). */
export const encodeCommentCursor = (createdAt: Date, id: string) => `${createdAt.getTime()}-${id}`;

/**
 * Kommentare eines Assets über alle Versionen, älteste zuerst, seitenweise: `cursor` ist `nextCursor` der vorigen Seite,
 * `limit` höchstens `COMMENTS_MAX_PAGE_SIZE`. `state` filtert Threads (Antworten folgen ihrer Wurzel). Eine Seite kann
 * einen Thread teilen; die Antworten verweisen per `parentId` auf ihre Wurzel.
 */
export function listComments(
  db: Conn,
  assetId: string,
  filter: { version?: number; state?: CommentState; cursor?: string; limit?: number } = {},
): { items: Comment[]; nextCursor?: string } {
  getAsset(db, assetId);
  const limit = Math.min(filter.limit ?? COMMENTS_PAGE_SIZE, COMMENTS_MAX_PAGE_SIZE);
  const where: (SQL | undefined)[] = [eq(comments.assetId, assetId)];
  if (filter.version !== undefined) where.push(eq(commentVersion.number, filter.version));
  if (filter.state) where.push(sql`coalesce(${parent.state}, ${comments.state}) = ${filter.state}`);
  if (filter.cursor !== undefined) {
    const [, ms, id] = CURSOR.exec(filter.cursor) ?? [];
    if (ms === undefined || id === undefined) throw new DomainError("invalid", "Ungültiger Cursor");
    const after = new Date(Number(ms));
    where.push(
      or(gt(comments.createdAt, after), and(eq(comments.createdAt, after), gt(comments.id, id))),
    );
  }
  const rows = commentSelect(db)
    .where(and(...where))
    .orderBy(asc(comments.createdAt), asc(comments.id))
    .limit(limit + 1)
    .all();
  const items = toComments(db, rows.slice(0, limit));
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > limit && last ? encodeCommentCursor(last.createdAt, last.id) : undefined,
  };
}

/** Anzahl offener Wurzelkommentare je Asset; Assets ohne offene fehlen. Eine Abfrage für eine ganze Seite. */
export function openCommentsOf(db: Conn, assetIds: string[]): Map<string, number> {
  if (assetIds.length === 0) return new Map();
  const rows = db
    .select({ assetId: comments.assetId, n: count() })
    .from(comments)
    .where(and(eq(comments.state, "open"), inArray(comments.assetId, assetIds)))
    .groupBy(comments.assetId)
    .all();
  return new Map(rows.map((r) => [r.assetId, r.n]));
}

// ---------------------------------------------------------------- Erwähnungen

/**
 * Ersetzt die Erwähnungen eines Kommentars (`mentionedHandles` aus `@kiste/core/mentions`, derselbe Parser wie in der
 * Web-UI). Wirksam ist eine Erwähnung nur bei aktiven Benutzern, die im Projekt `projectId` des Assets mitwirken
 * (ADR 0016): Mitglieder (jede Rolle, über den Primärschlüssel von `project_members`), globale Admins und Agenten. Alles
 * andere bleibt nur Text und sieht in `Comment.mentions` aus wie ein unbekannter Handle, sonst verriete die Antwort, wen
 * `GET /users` verschweigt. Gespeicherte Erwähnungen älterer Kommentare bleiben, bis jemand den Text ändert.
 */
function saveMentions(db: Conn, commentId: string, body: string, projectId: string) {
  db.delete(commentMentions).where(eq(commentMentions.commentId, commentId)).run();
  const handles = mentionedHandles(body);
  if (handles.length === 0) return;
  const found = db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        inArray(users.handle, handles),
        isNull(users.disabledAt),
        or(
          eq(users.kind, "agent"),
          eq(users.isAdmin, true),
          sql`EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = ${projectId} AND m.user_id = ${users.id})`,
        ),
      ),
    )
    .all();
  if (found.length > 0) {
    db.insert(commentMentions)
      .values(found.map((u) => ({ commentId, userId: u.id })))
      .run();
  }
}

// ---------------------------------------------------------------- Schreiben

function checkBody(body: string) {
  if (body.trim().length === 0) throw new DomainError("invalid", "Kommentar ist leer");
  if (body.length > COMMENT_MAX_LENGTH) {
    throw new DomainError("invalid", `Kommentar ist länger als ${COMMENT_MAX_LENGTH} Zeichen`);
  }
}

/** Ziel `comment` mit der Referenz `projekt/asset` seines Assets, dazu `project_id`. */
function commentTarget(db: Conn, commentId: string, assetId: string) {
  const { projectId, target } = assetTarget(db, assetId);
  const comment: AuditTarget = { type: "comment", id: commentId, ref: target.ref };
  return { projectId, target: comment };
}

/** Handle des Autors zum Zeitpunkt, `null` beim Admin-Token oder wenn es ihn nicht mehr gibt. */
function authorHandle(db: Conn, authorId: string | null) {
  return userRefLookup(db, [authorId])(authorId)?.handle ?? null;
}

function checkMayChange(actor: CommentActor, comment: { authorId: string | null }) {
  if (actor.mayModerate || (actor.userId !== null && actor.userId === comment.authorId)) return;
  throw new DomainError("forbidden", "Nur eigene Kommentare lassen sich ändern oder löschen");
}

/** ID der Version `number` desselben Assets; eine Versionsnummer im Body ist fachlich ungültig, wenn es sie nicht gibt. */
function versionIdOf(db: Conn, assetId: string, number: number): string {
  const row = db
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.assetId, assetId), eq(versions.number, number)))
    .get();
  if (!row) throw new DomainError("invalid", `Version ${number} gehört nicht zu diesem Asset`);
  return row.id;
}

export type CommentInput = {
  assetId: string;
  body: string;
  /** Kommentierte Version; ohne Angabe die aktuelle. Antworten gehören zur Version ihres Wurzelkommentars. */
  version?: number;
  /** Antwort auf diesen Wurzelkommentar (eine Ebene). */
  parentId?: string;
  /**
   * Ort an der Version (F-53, ADR 0013), nur bei Wurzelkommentaren: Form, Werte und Dateityp werden geprüft
   * (`anchor_invalid`), und er ändert sich nicht mehr.
   */
  anchor?: Anchor;
};

/** Hauptdatei und Renditions einer Version, gegen die ein Anker geprüft wird. */
function anchorVersionOf(db: Conn, versionId: string): AnchorVersion {
  const main = getVersionById(db, versionId).files.find((f) => f.role === "main");
  if (!main) throw new Error(`Version ${versionId} hat keine Hauptdatei`);
  return { main, renditions: listRenditions(db, versionId) };
}

/** Kommentar oder Antwort anlegen; Wurzelkommentare beginnen offen. Zählt als Aktivität. */
export function createComment(db: Conn, actor: CommentActor, input: CommentInput): Comment {
  checkBody(input.body);
  if (input.anchor !== undefined && input.parentId !== undefined) {
    throw new DomainError(
      "invalid",
      "Antworten tragen keinen Anker: Er gehört zum Wurzelkommentar",
      "anchor_invalid",
    );
  }
  const anchor = input.anchor === undefined ? undefined : parseAnchor(input.anchor);
  return db.transaction((tx) => {
    const asset = getAsset(tx, input.assetId);
    let versionId: string;
    if (input.parentId !== undefined) {
      const root = tx.select().from(comments).where(eq(comments.id, input.parentId)).get();
      if (!root || root.assetId !== asset.id) {
        throw new DomainError(
          "invalid",
          "Antwort auf einen Kommentar, den es an diesem Asset nicht gibt",
        );
      }
      if (root.parentId !== null) {
        throw new DomainError("invalid", "Antworten gehen nur an Wurzelkommentare");
      }
      if (
        input.version !== undefined &&
        versionIdOf(tx, asset.id, input.version) !== root.versionId
      ) {
        throw new DomainError("invalid", "Eine Antwort gehört zur Version ihres Kommentars");
      }
      versionId = root.versionId;
    } else if (input.version !== undefined) {
      versionId = versionIdOf(tx, asset.id, input.version);
    } else {
      if (!asset.currentVersionId)
        throw new DomainError("invalid", "Das Asset hat noch keine Version");
      versionId = asset.currentVersionId;
    }
    if (anchor) checkAnchorTarget(anchor, anchorVersionOf(tx, versionId));

    const id = newId();
    tx.insert(comments)
      .values({
        id,
        assetId: asset.id,
        versionId,
        parentId: input.parentId ?? null,
        authorId: actor.userId,
        body: input.body,
        anchor,
        state: input.parentId === undefined ? "open" : null,
      })
      .run();
    saveMentions(tx, id, input.body, asset.projectId);
    touchAsset(tx, asset.id);
    indexAsset(tx, asset.id);
    return getComment(tx, id);
  });
}

/**
 * Text ändern (nur eigene, wer moderiert auch fremde); Erwähnungen werden neu aufgelöst. Nur ein geänderter Text setzt
 * `edited_at` und `edited_by` (beim Admin-Token leer). `actor.audit`: `comment.edited_by_other`, wenn ein anderer als
 * der Autor den Text ändert (ohne Text).
 */
export function updateComment(db: Conn, actor: CommentActor, id: string, body: string): Comment {
  checkBody(body);
  return db.transaction((tx) => {
    const comment = commentRow(tx, id);
    checkMayChange(actor, comment);
    if (body !== comment.body) {
      tx.update(comments)
        .set({ body, editedAt: new Date(), editedBy: actor.userId })
        .where(eq(comments.id, id))
        .run();
      const asset = tx
        .select({ projectId: assets.projectId })
        .from(assets)
        .where(eq(assets.id, comment.assetId))
        .get();
      if (!asset) throw new Error(`Asset ${comment.assetId} des Kommentars fehlt`);
      saveMentions(tx, id, body, asset.projectId);
      indexAsset(tx, comment.assetId);
      if (actor.userId !== comment.authorId) {
        recordAudit(tx, actor.audit, () => ({
          action: "comment.edited_by_other",
          ...commentTarget(tx, id, comment.assetId),
          details: {
            assetId: comment.assetId,
            authorId: comment.authorId,
            authorHandle: authorHandle(tx, comment.authorId),
          },
        }));
      }
    }
    return getComment(tx, id);
  });
}

/**
 * Löschen (nur eigene, wer moderiert auch fremde); ein Wurzelkommentar nimmt seine Antworten mit. Stehen darunter
 * Antworten anderer (auch des Admin-Tokens), darf das nur, wer moderiert – sonst `conflict`, damit niemand über den
 * eigenen Wurzelkommentar fremde Beiträge löscht. `actor.audit`: `comment.deleted` mit Autor, Version und Zahl der
 * mitgelöschten Antworten, nie mit Text (ADR 0018).
 */
export function deleteComment(db: Conn, actor: CommentActor, id: string) {
  db.transaction((tx) => {
    const comment = commentRow(tx, id);
    checkMayChange(actor, comment);
    const replies = tx
      .select({ id: comments.id, authorId: comments.authorId })
      .from(comments)
      .where(eq(comments.parentId, id))
      .all();
    if (!actor.mayModerate && replies.some((r) => r.authorId !== actor.userId)) {
      throw new DomainError(
        "conflict",
        "Der Kommentar hat Antworten anderer; löschen kann ihn dann nur ein Admin",
      );
    }
    tx.delete(commentMentions)
      .where(inArray(commentMentions.commentId, [id, ...replies.map((r) => r.id)]))
      .run();
    recordAudit(tx, actor.audit, () => ({
      action: "comment.deleted",
      ...commentTarget(tx, id, comment.assetId),
      details: {
        assetId: comment.assetId,
        version:
          tx
            .select({ number: versions.number })
            .from(versions)
            .where(eq(versions.id, comment.versionId))
            .get()?.number ?? 0,
        authorId: comment.authorId,
        authorHandle: authorHandle(tx, comment.authorId),
        replies: replies.length,
      },
    }));
    // Ein Set, das sich den Thread „Gewählt: … statt …“ merkte (ADR 0020), vergisst ihn.
    tx.update(assets).set({ setPickThreadId: null }).where(eq(assets.setPickThreadId, id)).run();
    tx.delete(comments).where(eq(comments.parentId, id)).run();
    tx.delete(comments).where(eq(comments.id, id)).run();
    indexAsset(tx, comment.assetId);
  });
}

function rootRow(db: Conn, id: string) {
  const comment = commentRow(db, id);
  if (comment.parentId !== null) {
    throw new DomainError("invalid", "Nur Wurzelkommentare sind offen oder erledigt");
  }
  return comment;
}

/**
 * Erledigen, optional mit der Nummer der Version, die den Kommentar behebt: eine Version desselben Assets, mindestens
 * die kommentierte (eine ältere kann nicht beheben, was erst danach auffiel; sonst `fixed_in_before_comment`). Jeder darf
 * erledigen (F-51: Person oder Agent); nochmals erledigen überschreibt Wer, Wann und Version.
 */
export function resolveComment(
  db: Conn,
  actor: CommentActor,
  id: string,
  input: { version?: number } = {},
): Comment {
  return db.transaction((tx) => {
    const comment = rootRow(tx, id);
    const resolvedInVersionId =
      input.version === undefined ? null : versionIdOf(tx, comment.assetId, input.version);
    if (input.version !== undefined) {
      const commented = tx
        .select({ number: versions.number })
        .from(versions)
        .where(eq(versions.id, comment.versionId))
        .get();
      if (commented && input.version < commented.number) {
        throw new DomainError(
          "invalid",
          `Version ${input.version} ist älter als die kommentierte Version ${commented.number}`,
          "fixed_in_before_comment",
        );
      }
    }
    tx.update(comments)
      .set({
        state: "resolved",
        resolvedBy: actor.userId,
        resolvedAt: new Date(),
        resolvedInVersionId,
      })
      .where(eq(comments.id, id))
      .run();
    touchAsset(tx, comment.assetId); // Der Zustand steht nicht im Volltextindex.
    return getComment(tx, id);
  });
}

/**
 * Wieder öffnen; ein offener Kommentar bleibt unverändert. `reopened_at` merkt sich den Zeitpunkt, damit offenes
 * Feedback mit `since` den Thread wieder meldet (#51), `reopened_by` den Akteur (beim Admin-Token leer), damit das eigene
 * Wiederöffnen dort nicht zählt (#185). Jeder darf wieder öffnen, wie erledigen. `actor.audit`: `comment.reopened` mit
 * dem bisherigen Erledigenden, nur bei einem Wechsel.
 */
export function reopenComment(db: Conn, actor: CommentActor, id: string): Comment {
  return db.transaction((tx) => {
    const comment = rootRow(tx, id);
    if (comment.state !== "open") {
      tx.update(comments)
        .set({
          state: "open",
          resolvedBy: null,
          resolvedAt: null,
          resolvedInVersionId: null,
          reopenedAt: new Date(),
          reopenedBy: actor.userId,
        })
        .where(eq(comments.id, id))
        .run();
      touchAsset(tx, comment.assetId);
      recordAudit(tx, actor.audit, () => ({
        action: "comment.reopened",
        ...commentTarget(tx, id, comment.assetId),
        details: { assetId: comment.assetId, previousResolvedById: comment.resolvedBy },
      }));
    }
    return getComment(tx, id);
  });
}
