// Agents as service accounts (F-73, ADR 0008): create, rename, disable and manage their tokens, only with an admin
// session or the admin token. Tokens manage no agents (`no-token` in the scope table).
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
      .openapi({ description: "Set as long as the agent is disabled" }),
    createdAt: z.string(),
    lastActiveAt: z.string().nullable().openapi({
      description:
        "Most recent use of one of its tokens (revoked ones too); `null` as long as none was used",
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
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID of the agent" }),
});
const tags = ["Agents"];
const ADMIN_ONLY = "Only with admin sign-in or admin token.";

export function agentRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/agents",
      tags,
      middleware: [adminOnly] as const,
      summary: "All agents, including disabled ones, by handle",
      description: ADMIN_ONLY,
      responses: {
        200: json(z.object({ items: z.array(AgentSchema) }).openapi("AgentList"), "Agents"),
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
      summary: "Create an agent: its own identity without a password, works only with tokens",
      description: `${ADMIN_ONLY} The handle is fixed afterwards (see \`PATCH /agents/{id}\`). If a human or agent already has it: 409 \`handle_taken\`; reserved handles (e.g. \`admin\`, \`team\`): 422 \`handle_reserved\`.`,
      request: jsonBody(z.object({ handle: Handle, name: Name }).strict().openapi("AgentCreate")),
      responses: { 201: json(AgentSchema, "Created"), ...errorResponses(403, 409, 422) },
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
      summary: "Rename an agent; only the name changes",
      description: `${ADMIN_ONLY} The handle stays stable because @mentions in comments, the history and the creator search use it; the route rejects a \`handle\` in the body with 400.`,
      request: {
        params: AgentParam,
        ...jsonBody(z.object({ name: Name }).strict().openapi("AgentUpdate")),
      },
      responses: { 200: json(AgentSchema, "Changed"), ...errorResponses(403, 404, 422) },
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
            ? "Disable an agent: none of its tokens applies anymore, it is missing from `GET /users`"
            : "Enable an agent again: its tokens that are not revoked or expired apply again",
        description: ADMIN_ONLY,
        request: { params: AgentParam },
        responses: {
          200: json(AgentSchema, action === "disable" ? "Disabled" : "Enabled"),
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
      summary: "Tokens of an agent, newest first, including revoked and expired ones",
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
      summary: "Create a token for an agent; the token appears only in this response",
      description: `${ADMIN_ONLY} A disabled agent gets no token (409).`,
      request: { params: AgentParam, ...jsonBody(ApiTokenCreate) },
      responses: { 201: json(ApiTokenCreated, "Created"), ...errorResponses(403, 404, 409, 422) },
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
      summary: "Revoke a token of an agent; it stops working immediately",
      description: ADMIN_ONLY,
      request: {
        params: AgentParam.extend({
          tokenId: z.string().openapi({ param: { name: "tokenId", in: "path" } }),
        }),
      },
      responses: { 200: json(ApiTokenSchema, "Revoked"), ...errorResponses(403, 404) },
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
