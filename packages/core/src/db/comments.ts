// Kommentare an Versionen (F-50, F-51): Threads mit einer Ebene Antworten, offen/erledigt, @Erwähnungen.
import { and, asc, count, eq, getTableColumns, gt, inArray, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  COMMENT_MAX_LENGTH,
  COMMENTS_MAX_PAGE_SIZE,
  COMMENTS_PAGE_SIZE,
  type CommentState,
  DomainError,
  newId,
} from "../index.ts";
import { mentionedHandles } from "../mentions.ts";
import { getAsset, touchAsset } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { commentMentions, comments, users, versions } from "./schema.ts";
import { indexAsset } from "./search.ts";
import { type UserRef, userRefLookup } from "./users.ts";

/**
 * Wer handelt: ein Benutzer oder das Admin-Token (`userId: null`). Admins (Admin-Token oder `isAdmin`) dürfen
 * auch fremde Kommentare bearbeiten und löschen.
 */
export type CommentActor = { userId: string | null; isAdmin: boolean };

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
};

const commentVersion = alias(versions, "comment_version");
const fixVersion = alias(versions, "fix_version");
const parent = alias(comments, "parent");

const commentSelect = (db: Conn) =>
  db
    .select({
      ...getTableColumns(comments),
      version: commentVersion.number,
      resolvedInVersion: fixVersion.number,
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
    rows.flatMap((r) => [r.authorId, r.resolvedBy]),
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
    state: r.state,
    mentions: mentions.get(r.id) ?? [],
    resolvedBy: userOf(r.resolvedBy),
    resolvedAt: r.resolvedAt,
    resolvedInVersion: r.resolvedInVersion,
    createdAt: r.createdAt,
    editedAt: r.editedAt,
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
const encodeCursor = (c: Comment) => `${c.createdAt.getTime()}-${c.id}`;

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
  return { items, nextCursor: rows.length > limit && last ? encodeCursor(last) : undefined };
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
 * Web-UI); unbekannte Handles bleiben nur Text. Gespeicherte Erwähnungen älterer Kommentare bleiben, bis jemand den
 * Text ändert.
 */
function saveMentions(db: Conn, commentId: string, body: string) {
  db.delete(commentMentions).where(eq(commentMentions.commentId, commentId)).run();
  const handles = mentionedHandles(body);
  if (handles.length === 0) return;
  const found = db.select({ id: users.id }).from(users).where(inArray(users.handle, handles)).all();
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

function checkMayChange(actor: CommentActor, comment: { authorId: string | null }) {
  if (actor.isAdmin || (actor.userId !== null && actor.userId === comment.authorId)) return;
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
};

/** Kommentar oder Antwort anlegen; Wurzelkommentare beginnen offen. Zählt als Aktivität. */
export function createComment(db: Conn, actor: CommentActor, input: CommentInput): Comment {
  checkBody(input.body);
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

    const id = newId();
    tx.insert(comments)
      .values({
        id,
        assetId: asset.id,
        versionId,
        parentId: input.parentId ?? null,
        authorId: actor.userId,
        body: input.body,
        state: input.parentId === undefined ? "open" : null,
      })
      .run();
    saveMentions(tx, id, input.body);
    touchAsset(tx, asset.id);
    indexAsset(tx, asset.id);
    return getComment(tx, id);
  });
}

/** Text ändern (nur eigene, Admins auch fremde); Erwähnungen werden neu aufgelöst. */
export function updateComment(db: Conn, actor: CommentActor, id: string, body: string): Comment {
  checkBody(body);
  return db.transaction((tx) => {
    const comment = commentRow(tx, id);
    checkMayChange(actor, comment);
    if (body !== comment.body) {
      tx.update(comments).set({ body, editedAt: new Date() }).where(eq(comments.id, id)).run();
      saveMentions(tx, id, body);
      indexAsset(tx, comment.assetId);
    }
    return getComment(tx, id);
  });
}

/**
 * Löschen (nur eigene, Admins auch fremde); ein Wurzelkommentar nimmt seine Antworten mit. Stehen darunter
 * Antworten anderer (auch des Admin-Tokens), darf das nur ein Admin – sonst `conflict`, damit niemand über den
 * eigenen Wurzelkommentar fremde Beiträge löscht.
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
    if (!actor.isAdmin && replies.some((r) => r.authorId !== actor.userId)) {
      throw new DomainError(
        "conflict",
        "Der Kommentar hat Antworten anderer; löschen kann ihn dann nur ein Admin",
      );
    }
    tx.delete(commentMentions)
      .where(inArray(commentMentions.commentId, [id, ...replies.map((r) => r.id)]))
      .run();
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
 * Feedback mit `since` den Thread wieder meldet (#51).
 */
export function reopenComment(db: Conn, id: string): Comment {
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
        })
        .where(eq(comments.id, id))
        .run();
      touchAsset(tx, comment.assetId);
    }
    return getComment(tx, id);
  });
}
