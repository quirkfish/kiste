import { createRoute, z } from "@hono/zod-openapi";
import { COMMENTS_MAX_PAGE_SIZE, COMMENTS_PAGE_SIZE } from "@kiste/core";
import { anchorMessage } from "@kiste/core/anchors";
import {
  createComment,
  type Db,
  deleteComment,
  getComment,
  listComments,
  reopenComment,
  resolveComment,
  updateComment,
} from "@kiste/core/db";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { errorBody } from "../errors.ts";
import {
  createRouter,
  errorResponses,
  invalidRequestHook,
  json,
  jsonBody,
  type RequestHook,
} from "../openapi.ts";
import {
  CommentBody,
  CommentCreate,
  CommentResolve,
  CommentSchema,
  CommentState,
  toCommentDto,
} from "../schemas.ts";

const AssetParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
const CommentParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
const tags = ["Comments"];

/**
 * An error only in the anchor (only `POST /assets/{id}/comments` has one) is semantic, not a format error: 422
 * `anchor_invalid` like the check against the file type, with the message and the specifics in `details`.
 * Everything else stays an invalid request (400).
 */
const anchorHook: RequestHook = (result, c) => {
  const issues = result.success ? [] : result.error.issues;
  if (issues.length > 0 && issues.every((issue) => issue.path[0] === "anchor")) {
    const message = anchorMessage(issues.map((issue) => ({ ...issue, path: issue.path.slice(1) })));
    return c.json(errorBody("anchor_invalid", message, issues), 422);
  }
  return invalidRequestHook(result, c);
};

export function commentRoutes(db: Db) {
  const router = createRouter(anchorHook);

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/comments",
      tags,
      summary:
        "Comments of all versions, oldest first, page by page; replies reference via `parentId`",
      description: `At most \`limit\` comments per page (default ${COMMENTS_PAGE_SIZE}); if \`nextCursor\` is missing, it was the last one. A page can split a thread: replies come after their root comment, possibly on the next page.`,
      request: {
        params: AssetParam,
        query: z.object({
          version: z.coerce.number().int().min(1).optional().openapi({
            description: "Only comments on this version number",
          }),
          state: CommentState.optional().openapi({
            description: "Only threads in this state (root comment with its replies)",
          }),
          cursor: z
            .string()
            .max(100)
            .optional()
            .openapi({ description: "`nextCursor` of the previous page" }),
          limit: z.coerce
            .number()
            .int()
            .min(1)
            .max(COMMENTS_MAX_PAGE_SIZE)
            .default(COMMENTS_PAGE_SIZE)
            .openapi({
              description: `Comments per page, at most ${COMMENTS_MAX_PAGE_SIZE}; default ${COMMENTS_PAGE_SIZE}`,
            }),
        }),
      },
      responses: {
        200: json(
          z
            .object({
              items: z.array(CommentSchema),
              nextCursor: z
                .string()
                .optional()
                .openapi({ description: "Next page (as `cursor`); missing on the last one" }),
            })
            .openapi("CommentList"),
          "Comments",
        ),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const page = listComments(db, c.req.valid("param").id, c.req.valid("query"));
      return c.json({ items: page.items.map(toCommentDto), nextCursor: page.nextCursor }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/comments",
      tags,
      summary: "Comment on a version or reply to a comment; counts as activity",
      description:
        "With `anchor` the comment is attached to a spot of the version (point in the image, lines, time, spot on the 3D model; F-53). The kind of anchor must fit the file type of the version (`point`/`rect` image, `time` audio and video, `lines` text, Markdown and JSON, `surface` glTF or the rendition `preview-glb`), `on` must name a rendition of the version, and replies carry no anchor. Every error in the anchor yields 422 with the code `anchor_invalid` and a hint in `message`.",
      request: { params: AssetParam, ...jsonBody(CommentCreate) },
      responses: { 201: json(CommentSchema, "Created"), ...errorResponses(404, 422) },
    }),
    (c) => {
      const comment = createComment(db, actingUser(c.get("actor")), {
        ...c.req.valid("json"),
        assetId: c.req.valid("param").id,
      });
      return c.json(toCommentDto(comment), 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/comments/{id}",
      tags,
      request: { params: CommentParam },
      responses: { 200: json(CommentSchema, "Comment"), ...errorResponses(404) },
    }),
    (c) => c.json(toCommentDto(getComment(db, c.req.valid("param").id)), 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/comments/{id}",
      tags,
      summary: "Change the text: only your own comments, moderators also other people's",
      description:
        "From commenter. Other people's comments can only be changed by whoever moderates in the comment's project: project admin or global admin when signed in, or the admin token; never an API token (403 `forbidden`).",
      request: {
        params: CommentParam,
        ...jsonBody(z.object({ body: CommentBody }).openapi("CommentUpdate")),
      },
      responses: { 200: json(CommentSchema, "Changed"), ...errorResponses(403, 404, 422) },
    }),
    (c) => {
      const comment = updateComment(
        db,
        { ...actingUser(c.get("actor"), c.get("projectId")), audit: auditContext(c) },
        c.req.valid("param").id,
        c.req.valid("json").body,
      );
      return c.json(toCommentDto(comment), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/comments/{id}",
      tags,
      summary:
        "Delete: only your own comments, moderators also other people's; a root comment takes its replies with it",
      description:
        "From commenter. Other people's comments can only be deleted by whoever moderates in the comment's project: project admin or global admin when signed in, or the admin token; never an API token (403 `forbidden`). If a root comment has replies by others (the admin token's too), only a moderator can delete it as well; otherwise 409.",
      request: { params: CommentParam },
      responses: { 204: { description: "Deleted" }, ...errorResponses(403, 404, 409) },
    }),
    (c) => {
      const actor = { ...actingUser(c.get("actor"), c.get("projectId")), audit: auditContext(c) };
      deleteComment(db, actor, c.req.valid("param").id);
      return c.body(null, 204);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/comments/{id}/resolve",
      tags,
      summary: "Resolve, optionally with the version that fixes the comment; counts as activity",
      description:
        "The version that fixes the comment belongs to the same asset and is at least the commented one; an older one yields 422 with the code `fixed_in_before_comment`.",
      request: {
        params: CommentParam,
        body: {
          required: false,
          content: {
            "application/json": { schema: CommentResolve },
          },
        },
      },
      responses: { 200: json(CommentSchema, "Resolved"), ...errorResponses(404, 422) },
    }),
    (c) => {
      const comment = resolveComment(
        db,
        actingUser(c.get("actor")),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json(toCommentDto(comment), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/comments/{id}/reopen",
      tags,
      summary: "Reopen; counts as activity",
      request: { params: CommentParam },
      responses: { 200: json(CommentSchema, "Open"), ...errorResponses(404, 422) },
    }),
    (c) =>
      c.json(
        toCommentDto(
          reopenComment(
            db,
            { ...actingUser(c.get("actor")), audit: auditContext(c) },
            c.req.valid("param").id,
          ),
        ),
        200,
      ),
  );

  return router;
}
