// Besetzung eines Projekts und die Marke „gesehen bis“ (ADR 0025, Abschnitte 1 und 2). Die Domänenlogik steckt in `cast`,
// `castCounts` und `setProjectSeen` (core); hier kommen Akteur, Projektbeschränkung und Rechte dazu.
import { createRoute, z } from "@hono/zod-openapi";
import { cast, castCounts, type Db, setProjectSeen, trashCast } from "@kiste/core/db";
import { accessibleProject, actionableProjects, allowedProjects } from "../access.ts";
import { auditContext } from "../audit.ts";
import type { Actor } from "../auth.ts";
import { ApiError } from "../errors.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import {
  CastCountsSchema,
  CastQuery,
  CastSchema,
  CastSeenBody,
  CastSeenSchema,
  CastTrashBody,
  CastTrashSchema,
  toCastCountsDto,
  toCastDto,
} from "../schemas.ts";

const tags = ["Besetzung"];

const ProjectParam = z.object({
  project: z
    .string()
    .openapi({ param: { name: "project", in: "path" }, description: "ID oder Slug" }),
});

/** Der Benutzer, dessen Besetzung es ist; das Admin-Token hat keinen. */
function castUser(actor: Actor) {
  if (!actor.user) {
    throw new ApiError(
      403,
      "forbidden",
      "Die Besetzung gibt es nur für Benutzer; das Admin-Token hat keinen",
    );
  }
  return actor.user;
}

const CAST_DESCRIPTION = `Die Besetzung eines Projekts (ADR 0025): jedes Asset der Art \`asset\` genau einmal, mit genau einem Zustand für den Aufrufer (\`waiting\`, \`new\`, \`in_game\`, \`left_game\`, \`never\`). Kandidaten-Sets haben keine eigenen Einträge, außer einem aktiven Set ohne Ziel, das auf eine Entscheidung wartet (\`kind = candidate_set\`, \`waiting\`).

Ohne \`state\` nach dem Rang des Zustands, innerhalb eines Zustands jüngste Änderung zuerst (in \`new\` Assets im Spiel zuerst), geblättert mit \`cursor\`. \`counts\` nennt die Einträge je Zustand und folgt \`type\`, nicht \`state\`. \`asOf\` ist der Wert, den „Alles gesehen“ als \`until\` an \`PUT /projects/{project}/seen\` gibt. Archivierte Assets und Assets im Papierkorb fehlen. Mit Session oder Token (\`read\`); das Admin-Token hat keinen Benutzer und bekommt 403.`;

export function castRoutes(db: Db, publicUrl: string) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}/cast",
      tags,
      summary: "Besetzung des Projekts: jedes Asset einmal mit seinem Zustand",
      description: CAST_DESCRIPTION,
      request: { params: ProjectParam, query: CastQuery },
      responses: {
        200: json(CastSchema, "Einträge einer Seite und die Zähler"),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const user = castUser(actor);
      const project = accessibleProject(db, actor, c.req.valid("param").project, "viewer");
      const result = cast(db, {
        ...c.req.valid("query"),
        userId: user.id,
        project: project.id,
        projectIds: allowedProjects(actor),
        actionableProjectIds: actionableProjects(actor),
      });
      return c.json(toCastDto(result, project.slug, publicUrl), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "put",
      path: "/projects/{project}/seen",
      tags,
      summary: "Alles gesehen: die Marke „gesehen bis“ des Benutzers im Projekt setzen",
      description:
        "Setzt den letzten Durchgang des Benutzers in diesem Projekt auf `until` (ADR 0025), nie rückwärts und nie in die Zukunft; was danach eintraf, bleibt neu. Nur mit Anmeldung (ein API-Token bekommt 403 `token_not_allowed`), mit jeder Rolle ab Betrachter. Es ist ein persönlicher Anzeigezustand und kein Eintrag im Audit-Log.",
      request: { params: ProjectParam, ...jsonBody(CastSeenBody) },
      responses: {
        200: json(CastSeenSchema, "Die gespeicherte Marke"),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const user = castUser(actor);
      // Sichtbarkeit und Rolle vor dem Schreiben: `setProjectSeen` prüft beides nicht.
      const project = accessibleProject(db, actor, c.req.valid("param").project, "viewer");
      const seenAt = setProjectSeen(db, user.id, project.id, new Date(c.req.valid("json").until));
      return c.json({ seenAt: seenAt.toISOString() }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/projects/{project}/cast/trash",
      tags,
      summary: "Aufräumen: einen Zustand der Besetzung in den Papierkorb legen",
      description:
        "Legt alle Assets in den Papierkorb, die die Besetzung des Aufrufers gerade im Zustand `left_game` oder `never` (und mit `type` nur dieses Typs) zeigt, mit ihren Läufen (ADR 0027), in einer Transaktion. Neues, Wartendes und Assets im Spiel trifft es nie. Ohne Abgleich mit dem Spiel 409 `not_synced`. Rechte wie `POST /assets/{id}/trash`: ab Bearbeiter, nur per Session.",
      request: { params: ProjectParam, ...jsonBody(CastTrashBody) },
      responses: {
        200: json(CastTrashSchema, "So viele liegen jetzt im Papierkorb"),
        ...errorResponses(404, 409),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const user = castUser(actor);
      const project = accessibleProject(db, actor, c.req.valid("param").project, "editor");
      const result = trashCast(db, {
        ...c.req.valid("json"),
        userId: user.id,
        project: project.id,
        projectIds: allowedProjects(actor),
        actionableProjectIds: actionableProjects(actor),
        by: user.id,
        audit: auditContext(c),
      });
      return c.json(result, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/cast/counts",
      tags,
      summary: "Besetzungszahlen je Projekt für Start und Seitenleiste",
      description:
        "So viele Assets haben die Besetzungen der Projekte in jedem Zustand (`counts`, alle sechs; dieselbe Rechnung wie `counts` von `GET /projects/{project}/cast` ohne `type` und `state`) und wann das Projekt zuletzt mit dem Spiel abgeglichen wurde (`syncedAt`, `null`: nie), mit derselben Projektbeschränkung wie `GET /inbox/counts`; nur sichtbare, aktive Projekte, nach Name. Eine Abfrage für alle Projekte, damit der Start nicht je Projekt fragt. Mit Session oder Token (`read`); das Admin-Token hat keinen Benutzer und bekommt 403.",
      responses: { 200: json(CastCountsSchema, "Zähler je Projekt"), ...errorResponses() },
    }),
    (c) => {
      const actor = c.get("actor");
      const items = castCounts(db, {
        userId: castUser(actor).id,
        projectIds: allowedProjects(actor),
        actionableProjectIds: actionableProjects(actor),
      });
      return c.json(toCastCountsDto(items), 200);
    },
  );

  return router;
}
