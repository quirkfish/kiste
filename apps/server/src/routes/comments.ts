import { createRoute, z } from "@hono/zod-openapi";
import { COMMENT_MAX_LENGTH } from "@kiste/core";
import {
  type CommentActor,
  createComment,
  type Db,
  deleteComment,
  getComment,
  listComments,
  reopenComment,
  resolveComment,
  updateComment,
} from "@kiste/core/db";
import type { Actor } from "../auth.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import { CommentSchema, CommentState, toCommentDto } from "../schemas.ts";

const AssetParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
const CommentParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
const VersionNumber = z.number().int().min(1);
const Body = z
  .string()
  .min(1)
  .max(COMMENT_MAX_LENGTH)
  .openapi({ description: "Markdown; `@handle` erwähnt einen Benutzer" });

const CommentCreate = z
  .object({
    body: Body,
    version: VersionNumber.optional().openapi({
      description:
        "Nummer der kommentierten Version; Standard: die aktuelle. Antworten gehören zur Version ihres Kommentars",
    }),
    parentId: z
      .string()
      .optional()
      .openapi({ description: "Antwort auf diesen Wurzelkommentar (eine Ebene)" }),
  })
  .openapi("CommentCreate");

const tags = ["Kommentare"];

/** Das Admin-Token handelt ohne Benutzer, darf aber wie ein Admin auch fremde Kommentare ändern. */
const commentActor = (actor: Actor): CommentActor =>
  actor.kind === "admin"
    ? { userId: null, isAdmin: true }
    : { userId: actor.id, isAdmin: actor.isAdmin };

export function commentRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/comments",
      tags,
      summary: "Kommentare aller Versionen, älteste zuerst; Antworten verweisen per `parentId`",
      request: {
        params: AssetParam,
        query: z.object({
          version: z.coerce.number().int().min(1).optional().openapi({
            description: "Nur Kommentare zu dieser Versionsnummer",
          }),
          state: CommentState.optional().openapi({
            description: "Nur Threads in diesem Zustand (Wurzelkommentar samt Antworten)",
          }),
        }),
      },
      responses: {
        200: json(z.object({ items: z.array(CommentSchema) }), "Kommentare"),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const items = listComments(db, c.req.valid("param").id, c.req.valid("query"));
      return c.json({ items: items.map(toCommentDto) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/comments",
      tags,
      summary: "Kommentar zu einer Version oder Antwort auf einen Kommentar; zählt als Aktivität",
      request: { params: AssetParam, ...jsonBody(CommentCreate) },
      responses: { 201: json(CommentSchema, "Angelegt"), ...errorResponses(404, 422) },
    }),
    (c) => {
      const comment = createComment(db, commentActor(c.get("actor")), {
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
      responses: { 200: json(CommentSchema, "Kommentar"), ...errorResponses(404) },
    }),
    (c) => c.json(toCommentDto(getComment(db, c.req.valid("param").id)), 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/comments/{id}",
      tags,
      summary: "Text ändern: nur eigene Kommentare, Admins auch fremde",
      request: {
        params: CommentParam,
        ...jsonBody(z.object({ body: Body }).openapi("CommentUpdate")),
      },
      responses: { 200: json(CommentSchema, "Geändert"), ...errorResponses(403, 404, 422) },
    }),
    (c) => {
      const comment = updateComment(
        db,
        commentActor(c.get("actor")),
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
        "Löschen: nur eigene Kommentare, Admins auch fremde; ein Wurzelkommentar nimmt seine Antworten mit",
      description:
        "Hat ein Wurzelkommentar Antworten anderer (auch des Admin-Tokens), löscht ihn nur ein Admin; sonst 409.",
      request: { params: CommentParam },
      responses: { 204: { description: "Gelöscht" }, ...errorResponses(403, 404, 409) },
    }),
    (c) => {
      deleteComment(db, commentActor(c.get("actor")), c.req.valid("param").id);
      return c.body(null, 204);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/comments/{id}/resolve",
      tags,
      summary: "Erledigen, optional mit der Version, die den Kommentar behebt; zählt als Aktivität",
      request: {
        params: CommentParam,
        body: {
          required: false,
          content: {
            "application/json": {
              schema: z
                .object({
                  version: VersionNumber.optional().openapi({
                    description: "Nummer der Version desselben Assets, die den Kommentar behebt",
                  }),
                })
                .openapi("CommentResolve"),
            },
          },
        },
      },
      responses: { 200: json(CommentSchema, "Erledigt"), ...errorResponses(404, 422) },
    }),
    (c) => {
      const comment = resolveComment(
        db,
        commentActor(c.get("actor")),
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
      summary: "Wieder öffnen; zählt als Aktivität",
      request: { params: CommentParam },
      responses: { 200: json(CommentSchema, "Offen"), ...errorResponses(404, 422) },
    }),
    (c) => c.json(toCommentDto(reopenComment(db, c.req.valid("param").id)), 200),
  );

  return router;
}
