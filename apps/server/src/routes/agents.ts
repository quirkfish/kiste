// Agenten als Service-Accounts (F-73, ADR 0008): anlegen, umbenennen, deaktivieren und ihre Tokens verwalten, nur mit
// Admin-Session oder Admin-Token. Tokens verwalten keine Agenten (`no-token` in der Scope-Tabelle).
import { createRoute, z } from "@hono/zod-openapi";
import {
  type Agent,
  createAgent,
  createApiToken,
  type Db,
  getAgent,
  listAgents,
  listApiTokens,
  renameAgent,
  revokeApiToken,
  setUserDisabled,
} from "@kiste/core/db";
import { adminOnly } from "../access.ts";
import { auditContext } from "../audit.ts";
import { createRouter, errorResponses, json, jsonBody, Name } from "../openapi.ts";
import { ApiTokenCreate, ApiTokenCreated, ApiTokenSchema, toApiTokenDto } from "../schemas.ts";
import { Handle } from "./auth.ts";
import { TokenList, tokenInput } from "./tokens.ts";

const AgentSchema = z
  .object({
    id: z.string(),
    handle: z.string().openapi({ example: "comfy-bot" }),
    name: z.string(),
    disabledAt: z
      .string()
      .nullable()
      .openapi({ description: "Gesetzt, solange der Agent deaktiviert ist" }),
    createdAt: z.string(),
    lastActiveAt: z.string().nullable().openapi({
      description:
        "Jüngste Nutzung eines seiner Tokens (auch widerrufener); `null`, solange keines benutzt wurde",
    }),
  })
  .openapi("Agent");

const toAgentDto = (a: Agent): z.infer<typeof AgentSchema> => ({
  id: a.id,
  handle: a.handle,
  name: a.name,
  disabledAt: a.disabledAt?.toISOString() ?? null,
  createdAt: a.createdAt.toISOString(),
  lastActiveAt: a.lastActiveAt?.toISOString() ?? null,
});

const AgentParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID des Agenten" }),
});
const tags = ["Agenten"];
const ADMIN_ONLY = "Nur mit Admin-Anmeldung oder Admin-Token.";

export function agentRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/agents",
      tags,
      middleware: [adminOnly] as const,
      summary: "Alle Agenten, auch deaktivierte, nach Handle",
      description: ADMIN_ONLY,
      responses: {
        200: json(z.object({ items: z.array(AgentSchema) }).openapi("AgentList"), "Agenten"),
        ...errorResponses(403),
      },
    }),
    (c) => {
      return c.json({ items: listAgents(db).map(toAgentDto) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/agents",
      tags,
      middleware: [adminOnly] as const,
      summary: "Agenten anlegen: eigene Identität ohne Passwort, arbeitet nur mit Tokens",
      description: `${ADMIN_ONLY} Der Handle ist danach fest (siehe \`PATCH /agents/{id}\`). Trägt ihn schon ein Mensch oder Agent: 409 \`handle_taken\`; reservierte Handles (z. B. \`admin\`, \`team\`): 422 \`handle_reserved\`.`,
      request: jsonBody(z.object({ handle: Handle, name: Name }).strict().openapi("AgentCreate")),
      responses: { 201: json(AgentSchema, "Angelegt"), ...errorResponses(403, 409, 422) },
    }),
    (c) => {
      return c.json(toAgentDto(createAgent(db, c.req.valid("json"), auditContext(c))), 201);
    },
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/agents/{id}",
      tags,
      middleware: [adminOnly] as const,
      summary: "Agenten umbenennen; nur der Name ändert sich",
      description: `${ADMIN_ONLY} Der Handle bleibt stabil, weil @Erwähnungen in Kommentaren, der Verlauf und die Ersteller-Suche ihn verwenden; ein \`handle\` im Body lehnt die Route mit 400 ab.`,
      request: {
        params: AgentParam,
        ...jsonBody(z.object({ name: Name }).strict().openapi("AgentUpdate")),
      },
      responses: { 200: json(AgentSchema, "Geändert"), ...errorResponses(403, 404, 422) },
    }),
    (c) => {
      const agent = renameAgent(
        db,
        c.req.valid("param").id,
        c.req.valid("json").name,
        auditContext(c),
      );
      return c.json(toAgentDto(agent), 200);
    },
  );

  for (const action of ["disable", "enable"] as const) {
    router.openapi(
      createRoute({
        method: "post",
        path: `/agents/{id}/${action}`,
        tags,
        middleware: [adminOnly] as const,
        summary:
          action === "disable"
            ? "Agenten deaktivieren: keines seiner Tokens gilt mehr, er fehlt in `GET /users`"
            : "Agenten wieder aktivieren: seine nicht widerrufenen, nicht abgelaufenen Tokens gelten wieder",
        description: ADMIN_ONLY,
        request: { params: AgentParam },
        responses: {
          200: json(AgentSchema, action === "disable" ? "Deaktiviert" : "Aktiviert"),
          ...errorResponses(403, 404),
        },
      }),
      (c) => {
        const { id } = c.req.valid("param");
        setUserDisabled(db, id, "agent", action === "disable", null, auditContext(c));
        return c.json(toAgentDto(getAgent(db, id)), 200);
      },
    );
  }

  router.openapi(
    createRoute({
      method: "get",
      path: "/agents/{id}/tokens",
      tags,
      middleware: [adminOnly] as const,
      summary: "Tokens eines Agenten, neueste zuerst, auch widerrufene und abgelaufene",
      description: ADMIN_ONLY,
      request: { params: AgentParam },
      responses: { 200: json(TokenList, "Tokens"), ...errorResponses(403, 404) },
    }),
    (c) => {
      const agent = getAgent(db, c.req.valid("param").id);
      return c.json({ items: listApiTokens(db, agent.id).map(toApiTokenDto) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/agents/{id}/tokens",
      tags,
      middleware: [adminOnly] as const,
      summary: "Token für einen Agenten anlegen; das Token steht nur in dieser Antwort",
      description: `${ADMIN_ONLY} Ein deaktivierter Agent bekommt kein Token (409).`,
      request: { params: AgentParam, ...jsonBody(ApiTokenCreate) },
      responses: { 201: json(ApiTokenCreated, "Angelegt"), ...errorResponses(403, 404, 409, 422) },
    }),
    (c) => {
      const agent = getAgent(db, c.req.valid("param").id);
      const { token, apiToken } = createApiToken(
        db,
        tokenInput(agent.id, c.req.valid("json")),
        undefined,
        auditContext(c),
      );
      return c.json({ ...toApiTokenDto(apiToken), token }, 201);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/agents/{id}/tokens/{tokenId}/revoke",
      tags,
      middleware: [adminOnly] as const,
      summary: "Token eines Agenten widerrufen; es gilt sofort nicht mehr",
      description: ADMIN_ONLY,
      request: {
        params: AgentParam.extend({
          tokenId: z.string().openapi({ param: { name: "tokenId", in: "path" } }),
        }),
      },
      responses: { 200: json(ApiTokenSchema, "Widerrufen"), ...errorResponses(403, 404) },
    }),
    (c) => {
      const { id, tokenId } = c.req.valid("param");
      const agent = getAgent(db, id);
      const revoked = revokeApiToken(db, agent.id, tokenId, undefined, auditContext(c));
      return c.json(toApiTokenDto(revoked), 200);
    },
  );

  return router;
}
