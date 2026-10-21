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
const tags = ["Kommentare"];

/**
 * Ein Fehler allein im Anker (nur `POST /assets/{id}/comments` hat einen) ist fachlich, kein Formatfehler: 422
 * `anchor_invalid` wie die Prüfung gegen den Dateityp, mit der Meldung auf Deutsch und den Einzelheiten in `details`.
 * Alles andere bleibt eine ungültige Anfrage (400).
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
      description:
        "Mit `anchor` hängt der Kommentar an einer Stelle der Version (Punkt im Bild, Zeilen, Zeit, Stelle am 3D-Modell; F-53). Die Art des Ankers muss zum Dateityp der Version passen (`point`/`rect` Bild, `time` Audio und Video, `lines` Text, Markdown und JSON, `surface` glTF oder die Rendition `preview-glb`), `on` muss eine Rendition der Version nennen, und Antworten tragen keinen Anker. Jeder Fehler im Anker ergibt 422 mit dem Code `anchor_invalid` und einem Hinweis in `message`.",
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
      summary: "Text ändern: nur eigene Kommentare, wer moderiert auch fremde",
      description:
        "Ab Kommentator. Fremde Kommentare ändert nur, wer im Projekt des Kommentars moderiert: Projekt-Admin oder globaler Admin per Anmeldung, oder das Admin-Token; nie ein API-Token (403 `forbidden`).",
      request: {
        params: CommentParam,
        ...jsonBody(z.object({ body: CommentBody }).openapi("CommentUpdate")),
      },
      responses: { 200: json(CommentSchema, "Geändert"), ...errorResponses(403, 404, 422) },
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
        "Löschen: nur eigene Kommentare, wer moderiert auch fremde; ein Wurzelkommentar nimmt seine Antworten mit",
      description:
        "Ab Kommentator. Fremde Kommentare löscht nur, wer im Projekt des Kommentars moderiert: Projekt-Admin oder globaler Admin per Anmeldung, oder das Admin-Token; nie ein API-Token (403 `forbidden`). Hat ein Wurzelkommentar Antworten anderer (auch des Admin-Tokens), löscht ihn ebenfalls nur, wer moderiert; sonst 409.",
      request: { params: CommentParam },
      responses: { 204: { description: "Gelöscht" }, ...errorResponses(403, 404, 409) },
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
