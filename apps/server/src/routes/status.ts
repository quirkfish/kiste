import { createRoute, z } from "@hono/zod-openapi";
import { type Db, listStatusChanges, setVersionStatus } from "@kiste/core/db";
import type { Actor } from "../auth.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import {
  StatusChangeSchema,
  StatusUpdate,
  toStatusChangeDto,
  toVersionDto,
  VersionSchema,
} from "../schemas.ts";

const AssetParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
const VersionParams = AssetParam.extend({
  n: z.coerce
    .number()
    .int()
    .min(1)
    .openapi({ param: { name: "n", in: "path" }, description: "Versionsnummer" }),
});
const tags = ["Status"];

const StatusHistory = z.object({ items: z.array(StatusChangeSchema) }).openapi("StatusHistory");

/** Das Admin-Token handelt ohne Benutzer; der Verlauf zeigt dann keinen Akteur. */
const statusActor = (actor: Actor) => ({ userId: actor.kind === "admin" ? null : actor.id });

export function statusRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/versions/{n}/status",
      tags,
      summary:
        "Status einer Version setzen (draft, review, approved, rejected), optional mit Begründung; zählt als Aktivität",
      description:
        "Jeder Wechsel zu einem anderen Status ist erlaubt. Beim gleichen Status ändert sich nichts: keine Verlaufszeile, 200 mit der unveränderten Version. Eine Verwerfung ist offen, solange die verworfene Version die aktuelle des Assets ist.",
      request: { params: VersionParams, ...jsonBody(StatusUpdate) },
      responses: {
        200: json(VersionSchema, "Version mit dem neuen Status"),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      const version = setVersionStatus(db, statusActor(c.get("actor")), id, n, c.req.valid("json"));
      return c.json(toVersionDto(version), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/versions/{n}/status-history",
      tags,
      summary: "Statuswechsel einer Version mit Akteur, Zeit und Begründung, älteste zuerst",
      request: { params: VersionParams },
      responses: { 200: json(StatusHistory, "Verlauf"), ...errorResponses(404) },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      return c.json(
        { items: listStatusChanges(db, id, { version: n }).map(toStatusChangeDto) },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/status-history",
      tags,
      summary: "Statuswechsel aller Versionen eines Assets, älteste zuerst",
      request: { params: AssetParam },
      responses: { 200: json(StatusHistory, "Verlauf"), ...errorResponses(404) },
    }),
    (c) =>
      c.json({ items: listStatusChanges(db, c.req.valid("param").id).map(toStatusChangeDto) }, 200),
  );

  return router;
}
