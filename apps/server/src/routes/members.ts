// Mitglieder eines Projekts (F-72, ADR 0016): auflisten, hinzufügen, Rolle ändern, entfernen. Alle vier Routen ab
// Projekt-Admin und nie mit einem API-Token (`noToken` in `scopes.ts`); Pfadregel und Mindestrolle prüft `authorize`
// vor Validierung und Handler. Nur Menschen; die Regeln (Sichtbarkeit, letzter Projekt-Admin) stehen in `members.ts`.
import { createRoute, z } from "@hono/zod-openapi";
import { DomainError } from "@kiste/core";
import {
  addMember,
  changeMemberRole,
  type Db,
  getProject,
  listMembers,
  type Member,
  removeMember,
} from "@kiste/core/db";
import { userViewOf } from "../access.ts";
import { auditContext } from "../audit.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import { ProjectRole, UserRef } from "../schemas.ts";

const MemberSchema = z
  .object({
    user: UserRef,
    role: ProjectRole,
    disabledAt: z
      .string()
      .nullable()
      .openapi({ description: "Gesetzt, solange das Konto deaktiviert ist" }),
    createdAt: z.string().openapi({ description: "Seit wann die Person Mitglied ist" }),
  })
  .openapi("Member");

const toMemberDto = (m: Member): z.infer<typeof MemberSchema> => ({
  user: m.user,
  role: m.role,
  disabledAt: m.disabledAt?.toISOString() ?? null,
  createdAt: m.createdAt.toISOString(),
});

const MemberCreate = z
  .object({
    userId: z.string().openapi({ description: "ID eines Menschen, wie `GET /users` sie liefert" }),
    role: ProjectRole,
  })
  .strict()
  .openapi("MemberCreate");

const MemberUpdate = z.object({ role: ProjectRole }).strict().openapi("MemberUpdate");

const ProjectParam = z.object({
  project: z
    .string()
    .openapi({ param: { name: "project", in: "path" }, description: "ID oder Slug" }),
});
const MemberParam = ProjectParam.extend({
  userId: z
    .string()
    .openapi({ param: { name: "userId", in: "path" }, description: "ID des Mitglieds" }),
});

const tags = ["Mitglieder"];
const WHO =
  "Ab Projekt-Admin (globale Admins in jedem Projekt), nur per Anmeldung oder Admin-Token: jedes API-Token 403 `token_not_allowed`, auch das eines Admins. Ein Projekt, das der Akteur nicht sieht, ergibt 404 wie ein unbekanntes.";
const LAST_ADMIN =
  "Der einzige aktive Projekt-Admin lässt sich nicht herabstufen oder entfernen (409 `last_project_admin`), auch nicht von einem globalen Admin; ein Deaktivierter zählt nicht mit.";

export function memberRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}/members",
      tags,
      summary: "Mitglieder des Projekts nach Handle, auch deaktivierte",
      description: WHO,
      request: { params: ProjectParam },
      responses: {
        200: json(z.object({ items: z.array(MemberSchema) }).openapi("MemberList"), "Mitglieder"),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const project = getProject(db, c.req.valid("param").project);
      return c.json({ items: listMembers(db, project.id).map(toMemberDto) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/projects/{project}/members",
      tags,
      summary: "Einen Menschen mit einer Rolle hinzufügen",
      description: `${WHO} Ein Projekt-Admin kann nur Menschen eintragen, die er in \`GET /users\` sieht (Mitglieder seiner anderen Projekte); globale Admins jeden aktiven Menschen. Ein Mensch, den der Akteur nicht sieht, ein unbekannter und ein deaktivierter ergeben dieselbe 404 „Benutzer nicht gefunden“; ein Agent 422 \`invalid\`; wer schon Mitglied ist, 409 \`already_member\`.`,
      request: { params: ProjectParam, ...jsonBody(MemberCreate) },
      responses: { 201: json(MemberSchema, "Hinzugefügt"), ...errorResponses(404, 409, 422) },
    }),
    (c) => {
      const project = getProject(db, c.req.valid("param").project);
      const member = addMember(
        db,
        { projectId: project.id, ...c.req.valid("json") },
        userViewOf(c.get("actor")),
        auditContext(c),
      );
      return c.json(toMemberDto(member), 201);
    },
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/projects/{project}/members/{userId}",
      tags,
      summary: "Rolle eines Mitglieds ändern, auch eines deaktivierten",
      description: `${WHO} Dieselbe Rolle ändert nichts (200). Kein Mitglied: 404 „Mitglied nicht gefunden“. ${LAST_ADMIN}`,
      request: { params: MemberParam, ...jsonBody(MemberUpdate) },
      responses: { 200: json(MemberSchema, "Geändert"), ...errorResponses(404, 409) },
    }),
    (c) => {
      const { project: idOrSlug, userId } = c.req.valid("param");
      const project = getProject(db, idOrSlug);
      const { member } = changeMemberRole(
        db,
        { projectId: project.id, userId, role: c.req.valid("json").role },
        auditContext(c),
      );
      return c.json(toMemberDto(member), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/projects/{project}/members/{userId}",
      tags,
      summary: "Mitglied entfernen, auch ein deaktiviertes",
      description: `${WHO} Kein Mitglied: 404 „Mitglied nicht gefunden“. ${LAST_ADMIN} Die Tokens der Person bleiben gültig, reichen aber nicht mehr in dieses Projekt.`,
      request: { params: MemberParam },
      responses: { 204: { description: "Entfernt" }, ...errorResponses(404, 409) },
    }),
    (c) => {
      const { project: idOrSlug, userId } = c.req.valid("param");
      const project = getProject(db, idOrSlug);
      if (!removeMember(db, project.id, userId, auditContext(c))) {
        throw new DomainError("not_found", "Mitglied nicht gefunden");
      }
      return c.body(null, 204);
    },
  );

  return router;
}
