import { createRoute, z } from "@hono/zod-openapi";
import { type Db, listStatusChanges, setVersionStatus } from "@kiste/core/db";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { createRouter, errorResponse, errorResponses, json, jsonBody } from "../openapi.ts";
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
        "Jeder Wechsel zu einem anderen Status ist erlaubt. Beim gleichen Status ändert sich nichts: keine Verlaufszeile, 200 mit der unveränderten Version (sicheres Wiederholen). Ausnahme: Eine schon verworfene Version erneut mit einer nicht leeren Begründung verwerfen, die von der Begründung der letzten Verwerfung abweicht (fehlt dort eine, gilt sie als leer), ergibt 409 mit dem Code `already_rejected`; `error.details` nennt die bestehende Verwerfung (`reason`, `by`, `at`), nichts ändert sich. Mit gleicher oder ohne Begründung bleibt es bei 200. Eine Verwerfung ist offen, solange die verworfene Version die aktuelle des Assets ist. Agenten setzen nur `draft` und `review`; `approved` und `rejected` ergeben für sie 403 mit dem Code `agent_status_forbidden`. Dasselbe gilt für jeden Wechsel eines Agenten an einer Version, die schon `approved` oder `rejected` ist: Ein Mensch hat sie beurteilt, der Weg des Agenten ist eine neue Version.",
      request: { params: VersionParams, ...jsonBody(StatusUpdate) },
      responses: {
        200: json(VersionSchema, "Version mit dem neuen Status"),
        ...errorResponses(404),
        409: errorResponse(
          "Schon verworfen, mit anderer Begründung (`already_rejected`); `error.details`: `reason` (oder `null`), `by` (Benutzer oder `null`) und `at` (ISO-Zeit oder `null`) der bestehenden Verwerfung",
        ),
      },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      const actor = { ...actingUser(c.get("actor")), audit: auditContext(c) };
      const version = setVersionStatus(db, actor, id, n, c.req.valid("json"));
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
