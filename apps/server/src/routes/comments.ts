import { createRoute, z } from "@hono/zod-openapi";
import { COMMENTS_MAX_PAGE_SIZE, COMMENTS_PAGE_SIZE } from "@kiste/core";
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
import { actingUser } from "../auth.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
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
const tags = ["Kommentare"];

export function commentRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/comments",
      tags,
      summary:
        "Kommentare aller Versionen, älteste zuerst, seitenweise; Antworten verweisen per `parentId`",
      description: `Höchstens \`limit\` Kommentare je Seite (Standard ${COMMENTS_PAGE_SIZE}); fehlt \`nextCursor\`, war es die letzte. Eine Seite kann einen Thread teilen: Antworten stehen nach ihrem Wurzelkommentar, vielleicht auf der nächsten Seite.`,
      request: {
        params: AssetParam,
        query: z.object({
          version: z.coerce.number().int().min(1).optional().openapi({
            description: "Nur Kommentare zu dieser Versionsnummer",
          }),
          state: CommentState.optional().openapi({
            description: "Nur Threads in diesem Zustand (Wurzelkommentar samt Antworten)",
          }),
          cursor: z
            .string()
            .max(100)
            .optional()
            .openapi({ description: "`nextCursor` der vorigen Seite" }),
          limit: z.coerce
            .number()
            .int()
            .min(1)
            .max(COMMENTS_MAX_PAGE_SIZE)
            .default(COMMENTS_PAGE_SIZE)
            .openapi({
              description: `Kommentare je Seite, höchstens ${COMMENTS_MAX_PAGE_SIZE}; Standard ${COMMENTS_PAGE_SIZE}`,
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
                .openapi({ description: "Nächste Seite (als `cursor`); fehlt auf der letzten" }),
            })
            .openapi("CommentList"),
          "Kommentare",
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
      summary: "Kommentar zu einer Version oder Antwort auf einen Kommentar; zählt als Aktivität",
      request: { params: AssetParam, ...jsonBody(CommentCreate) },
      responses: { 201: json(CommentSchema, "Angelegt"), ...errorResponses(404, 422) },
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
        ...jsonBody(z.object({ body: CommentBody }).openapi("CommentUpdate")),
      },
      responses: { 200: json(CommentSchema, "Geändert"), ...errorResponses(403, 404, 422) },
    }),
    (c) => {
      const comment = updateComment(
        db,
        actingUser(c.get("actor")),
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
      deleteComment(db, actingUser(c.get("actor")), c.req.valid("param").id);
      return c.body(null, 204);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/comments/{id}/resolve",
      tags,
      summary: "Erledigen, optional mit der Version, die den Kommentar behebt; zählt als Aktivität",
      description:
        "Die Version, die den Kommentar behebt, gehört zum selben Asset und ist mindestens die kommentierte; eine ältere ergibt 422 mit dem Code `fixed_in_before_comment`.",
      request: {
        params: CommentParam,
        body: {
          required: false,
          content: {
            "application/json": { schema: CommentResolve },
          },
        },
      },
      responses: { 200: json(CommentSchema, "Erledigt"), ...errorResponses(404, 422) },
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
      summary: "Wieder öffnen; zählt als Aktivität",
      request: { params: CommentParam },
      responses: { 200: json(CommentSchema, "Offen"), ...errorResponses(404, 422) },
    }),
    (c) => c.json(toCommentDto(reopenComment(db, c.req.valid("param").id)), 200),
  );

  return router;
}
