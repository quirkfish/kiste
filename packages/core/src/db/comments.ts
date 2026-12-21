// Comments on versions (F-50, F-51): threads with one level of replies, open/resolved, @mentions.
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
  type CommentSystemKind,
  DomainError,
  newId,
  type ProjectRole,
} from "../index.ts";
import { mentionedHandles } from "../mentions.ts";
import { assetTarget, recordAudit } from "./audit.ts";
import { getAsset, getVersionById, listRenditions, touchAsset } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { actingRoleLookup } from "./members.ts";
import { assets, commentMentions, comments, users, versions } from "./schema.ts";
import { indexAsset } from "./search.ts";
import { type UserRef, userRefLookup } from "./users.ts";

/**
 * Who acts: a user or the admin token (`userId: null`). Whoever moderates (`mayModerate`: admin token, global admin or
 * project admin in the comment's project, never via API token; ADR 0016) may also edit and delete other people's
 * comments. `audit`: context for the audit log (deleting, editing others', reopening; ADR 0018).
 */
export type CommentActor = { userId: string | null; mayModerate: boolean; audit?: AuditContext };

export type Comment = {
  id: string;
  assetId: string;
  versionId: string;
  /** Number of the commented version. */
  version: number;
  /** Root comment this one replies to; `null` for root comments. */
  parentId: string | null;
  /** `null` if the admin token commented. */
  author: UserRef | null;
  /** The role the author acts with in the asset's project now (`actingRoleLookup`); `null` without one. */
  authorRole: ProjectRole | null;
  /** Written by the server (S-15), e.g. `pick`; `null` for what a user wrote. */
  system: CommentSystemKind | null;
  body: string;
  /** Place on the version (F-53, ADR 0013); only root comments have one, otherwise `null`. */
  anchor: Anchor | null;
  /** The place in pixels of the main file, for an image of known size (`anchorPixels`), otherwise `null`. */
  anchorPx: AnchorPx | null;
  /** Only root comments have a state; replies `null`. */
  state: CommentState | null;
  /** Handles of the resolved @mentions, alphabetical. */
  mentions: string[];
  resolvedBy: UserRef | null;
  resolvedAt: Date | null;
  /** Number of the version that fixes the comment. */
  resolvedInVersion: number | null;
  createdAt: Date;
  editedAt: Date | null;
  /**
   * Who last changed the text; `null` while it is unchanged, if the admin token edited it, or for older edits without
   * an author (`editedAt` tells them apart).
   */
  editedBy: UserRef | null;
};

const commentVersion = alias(versions, "comment_version");
const fixVersion = alias(versions, "fix_version");
const parent = alias(comments, "parent");

/**
 * Image size of the version for an anchor as a JSON list `[width, height, width, height]`: first the extracted one
 * (`metadata.auto.image`), then the supplied one (`metadata.width`/`height`); `imageSizeOf` reads it. Only for anchored
 * comments; otherwise the metadata stays unread (with ComfyUI images `auto.raw` holds the whole workflow). Metadata that
 * is not valid JSON for SQLite (nested deeper than 1000, S-18 of #8) gives no size instead of an error.
 */
export const anchorSizeOf = (anchor: AnyColumn, metadata: AnyColumn) =>
  sql<
    string | null
  >`CASE WHEN ${anchor} IS NULL OR NOT json_valid(${metadata}) THEN NULL ELSE json_extract(${metadata}, '$.auto.image.width', '$.auto.image.height', '$.width', '$.height') END`;

const isSize = (value: unknown): value is number => typeof value === "number" && value > 0;

/** The size from `anchorSizeOf`: the extracted one, otherwise the supplied one; `null` without usable values. */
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
      projectId: assets.projectId,
      version: commentVersion.number,
      resolvedInVersion: fixVersion.number,
      anchorSize: anchorSizeOf(comments.anchor, commentVersion.metadata),
    })
    .from(comments)
    .innerJoin(assets, eq(assets.id, comments.assetId))
    .innerJoin(commentVersion, eq(commentVersion.id, comments.versionId))
    .leftJoin(fixVersion, eq(fixVersion.id, comments.resolvedInVersionId))
    .leftJoin(parent, eq(parent.id, comments.parentId));

type CommentRow = NonNullable<ReturnType<ReturnType<typeof commentSelect>["get"]>>;

/** Looks up authors, resolvers and mentions for all rows at once. */
function toComments(db: Conn, rows: CommentRow[]): Comment[] {
  const userOf = userRefLookup(
    db,
    rows.flatMap((r) => [r.authorId, r.resolvedBy, r.editedBy]),
  );
  const roleOf = actingRoleLookup(
    db,
    rows.map((r) => r.authorId),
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
    authorRole: roleOf(r.projectId, r.authorId),
    system: r.system,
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
  if (!comment) throw new DomainError("not_found", "Comment not found");
  return comment;
}

function commentRow(db: Conn, id: string) {
  const row = db.select().from(comments).where(eq(comments.id, id)).get();
  if (!row) throw new DomainError("not_found", "Comment not found");
  return row;
}

/** Position in the list: `createdAt` (ms) and ID of the last comment of the previous page. */
const CURSOR = /^(\d{1,15})-([0-9a-f-]{36})$/;
/** The cursor that continues after the comment; also for whoever cuts a page short themselves (MCP `list_comments`). */
export const encodeCommentCursor = (createdAt: Date, id: string) => `${createdAt.getTime()}-${id}`;

/**
 * Comments of an asset across all versions, oldest first, paged: `cursor` is `nextCursor` of the previous page, `limit`
 * at most `COMMENTS_MAX_PAGE_SIZE`. `state` filters threads (replies follow their root). A page can split a thread; the
 * replies point to their root via `parentId`.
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
    if (ms === undefined || id === undefined) throw new DomainError("invalid", "Invalid cursor");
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

/** Number of open root comments per asset; assets without open ones are missing. One query for a whole page. */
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

// ---------------------------------------------------------------- Mentions

/**
 * Replaces a comment's mentions (`mentionedHandles` from `@kiste/core/mentions`, the same parser as in the web UI). A
 * mention is effective only for active users who take part in the asset's project `projectId` (ADR 0016): members (any
 * role, via the primary key of `project_members`), global admins and agents. Anything else stays plain text and looks
 * like an unknown handle in `Comment.mentions`; otherwise the response would reveal whom `GET /users` keeps quiet about.
 * Stored mentions of older comments stay until someone changes the text.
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

// ---------------------------------------------------------------- Writing

function checkBody(body: string) {
  if (body.trim().length === 0) throw new DomainError("invalid", "Comment is empty");
  if (body.length > COMMENT_MAX_LENGTH) {
    throw new DomainError("invalid", `Comment is longer than ${COMMENT_MAX_LENGTH} characters`);
  }
}

/** Target `comment` with the reference `project/asset` of its asset, plus `project_id`. */
function commentTarget(db: Conn, commentId: string, assetId: string) {
  const { projectId, target } = assetTarget(db, assetId);
  const comment: AuditTarget = { type: "comment", id: commentId, ref: target.ref };
  return { projectId, target: comment };
}

/** The author's handle at the time, `null` for the admin token or if the author no longer exists. */
function authorHandle(db: Conn, authorId: string | null) {
  return userRefLookup(db, [authorId])(authorId)?.handle ?? null;
}

function checkMayChange(actor: CommentActor, comment: { authorId: string | null }) {
  if (actor.mayModerate || (actor.userId !== null && actor.userId === comment.authorId)) return;
  throw new DomainError("forbidden", "Only your own comments can be changed or deleted");
}

/** ID of version `number` of the same asset; a version number in the body is invalid if it does not exist. */
function versionIdOf(db: Conn, assetId: string, number: number): string {
  const row = db
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.assetId, assetId), eq(versions.number, number)))
    .get();
  if (!row) throw new DomainError("invalid", `Version ${number} does not belong to this asset`);
  return row.id;
}

export type CommentInput = {
  assetId: string;
  body: string;
  /** Commented version; if omitted the current one. Replies belong to the version of their root comment. */
  version?: number;
  /** Reply to this root comment (one level). */
  parentId?: string;
  /**
   * Place on the version (F-53, ADR 0013), root comments only: shape, values and file type are checked
   * (`anchor_invalid`), and it never changes afterwards.
   */
  anchor?: Anchor;
};

/** Main file and renditions of a version that an anchor is checked against. */
function anchorVersionOf(db: Conn, versionId: string): AnchorVersion {
  const main = getVersionById(db, versionId).files.find((f) => f.role === "main");
  if (!main) throw new Error(`Version ${versionId} has no main file`);
  return { main, renditions: listRenditions(db, versionId) };
}

/**
 * Creates a comment or reply; root comments start open. Counts as activity. `system` marks a thread the server writes
 * itself (S-15); only domain code passes it, never a request.
 */
export function createComment(
  db: Conn,
  actor: CommentActor,
  input: CommentInput,
  system: CommentSystemKind | null = null,
): Comment {
  checkBody(input.body);
  if (input.anchor !== undefined && input.parentId !== undefined) {
    throw new DomainError(
      "invalid",
      "Replies carry no anchor: it belongs to the root comment",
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
        throw new DomainError("invalid", "Reply to a comment that does not exist on this asset");
      }
      if (root.parentId !== null) {
        throw new DomainError("invalid", "Replies go only to root comments");
      }
      if (
        input.version !== undefined &&
        versionIdOf(tx, asset.id, input.version) !== root.versionId
      ) {
        throw new DomainError("invalid", "A reply belongs to the version of its comment");
      }
      versionId = root.versionId;
    } else if (input.version !== undefined) {
      versionId = versionIdOf(tx, asset.id, input.version);
    } else {
      if (!asset.currentVersionId) throw new DomainError("invalid", "The asset has no version yet");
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
        system,
      })
      .run();
    saveMentions(tx, id, input.body, asset.projectId);
    touchAsset(tx, asset.id);
    indexAsset(tx, asset.id);
    return getComment(tx, id);
  });
}

/**
 * Changes the text (own comments only; whoever moderates, others' too); mentions are resolved again. Only a changed text
 * sets `edited_at` and `edited_by` (empty for the admin token). `actor.audit`: `comment.edited_by_other` when someone
 * other than the author changes the text (without the text).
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
      if (!asset) throw new Error(`Asset ${comment.assetId} of the comment is missing`);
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
 * Deletes (own comments only; whoever moderates, others' too); a root comment takes its replies with it. If there are
 * replies from others below it (including the admin token's), only a moderator may do that; otherwise `conflict`, so
 * nobody deletes other people's posts via their own root comment. `actor.audit`: `comment.deleted` with author, version
 * and number of replies deleted along, never with text (ADR 0018).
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
        "The comment has replies from others; only an admin can delete it then",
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
    // A set that remembered the "Picked: … instead of …" thread (ADR 0020) forgets it.
    tx.update(assets).set({ setPickThreadId: null }).where(eq(assets.setPickThreadId, id)).run();
    tx.delete(comments).where(eq(comments.parentId, id)).run();
    tx.delete(comments).where(eq(comments.id, id)).run();
    indexAsset(tx, comment.assetId);
  });
}

function rootRow(db: Conn, id: string) {
  const comment = commentRow(db, id);
  if (comment.parentId !== null) {
    throw new DomainError("invalid", "Only root comments are open or resolved");
  }
  return comment;
}

/**
 * Resolves, optionally with the number of the version that fixes the comment: a version of the same asset, at least the
 * commented one (an older one cannot fix what was noticed only afterwards; otherwise `fixed_in_before_comment`). Anyone
 * may resolve (F-51: person or agent); resolving again overwrites who, when and version.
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
          `Version ${input.version} is older than the commented version ${commented.number}`,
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
    touchAsset(tx, comment.assetId); // The state is not in the full-text index.
    return getComment(tx, id);
  });
}

/**
 * Reopens; an open comment stays unchanged. `reopened_at` remembers the time so open feedback with `since` reports the
 * thread again, `reopened_by` the actor (empty for the admin token) so one's own reopening does not count there. Anyone
 * may reopen, like resolving. `actor.audit`: `comment.reopened` with the previous resolver, only on a change.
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
