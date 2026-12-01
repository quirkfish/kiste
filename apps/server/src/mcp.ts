// The MCP endpoint (F-63, ADR 0001, ADR 0008): Streamable HTTP in the server process, stateless, JSON responses. It
// lies outside /api/v1 (like `/cli/kiste.mjs`, ADR 0010) and checks the bearer token itself, with the same logic as
// the API. The tools (`mcp-tools.ts`) call the API with exactly this token; what an agent may do via MCP is thus
// exactly what its token may do via REST.
import type { Db } from "@kiste/core/db";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Context } from "hono";
import type { RequestIdVariables } from "hono/request-id";
import { API_PREFIX } from "./access.ts";
import { bearerActor, bearerToken } from "./auth.ts";
import { ErrorSchema, errorBody } from "./errors.ts";
import { type Api, ApiCallError, type ApiRequest, createMcpServer } from "./mcp-tools.ts";
import { JSON_BODY_LIMIT } from "./openapi.ts";

/** Path of the MCP endpoint: `claude mcp add --transport http kiste <KISTE_PUBLIC_URL>/mcp …`. */
export const MCP_PATH = "/mcp";

/** A request to the own app, without network (`app.request`). */
type AppRequest = (path: string, init: RequestInit) => Response | Promise<Response>;

/**
 * The API calls of a tool: to the own app, with the `Authorization` header of the MCP request and nothing else from
 * it (no cookies, no `Origin`). The request ID of the MCP request goes along so the log shows a tool's calls together.
 */
function apiFor(request: AppRequest, authorization: string, requestId: string): Api {
  return async <T>({ method, path, query, body, idempotencyKey }: ApiRequest) => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined) params.set(name, String(value));
    }
    const headers: Record<string, string> = {
      Authorization: authorization,
      "X-Request-Id": requestId,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey !== undefined) headers["Idempotency-Key"] = idempotencyKey;
    const search = params.size > 0 ? `?${params}` : "";
    const res = await request(`${API_PREFIX}${path}${search}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data: unknown = res.headers.get("content-type")?.includes("json")
      ? await res.json()
      : undefined;
    if (!res.ok) {
      const error = ErrorSchema.safeParse(data).data?.error;
      throw new ApiCallError(
        res.status,
        error?.code ?? "http_error",
        error?.message ?? `HTTP ${res.status}`,
        error?.details,
      );
    }
    // The body as the route returns it according to its schema (see `Api`).
    return data as T;
  };
}

/**
 * `ALL /mcp`. First who: a valid bearer token as with the API (unknown, revoked, expired, user disabled: 401), never
 * a cookie, so no CSRF question either (ADR 0004). The admin token gets 403 `api_token_required`, a code that only
 * exists here (ADR 0008; `GET /feedback/open` rejects it too, but with `forbidden`): it has no user to whom Kiste
 * could attribute uploads, comments and feedback, and it does not belong in an agent's configuration. Then only POST:
 * without a session there is no SSE stream for GET and nothing to end for DELETE (405, as the specification allows).
 * The body is limited to 2 MB as with the API (413).
 */
export function mcpRoute(options: {
  db: Db;
  adminTokenHash: Buffer;
  publicUrl: string;
  version: string;
  request: AppRequest;
}) {
  const { db, adminTokenHash, publicUrl, version, request } = options;

  return async (c: Context<{ Variables: RequestIdVariables }>) => {
    const authorization = c.req.header("authorization");
    const actor =
      authorization === undefined
        ? undefined
        : bearerActor(db, adminTokenHash, bearerToken(authorization));
    if (!actor || authorization === undefined) {
      c.header("WWW-Authenticate", 'Bearer realm="kiste"');
      return c.json(
        errorBody(
          "unauthorized",
          "Not signed in or token invalid: MCP needs `Authorization: Bearer <API token>`, a cookie is not enough",
        ),
        401,
      );
    }
    if (actor.kind === "admin") {
      return c.json(
        errorBody(
          "api_token_required",
          "MCP needs an API token (an agent's or a personal one); the admin token has no user",
        ),
        403,
      );
    }
    if (c.req.method !== "POST") {
      c.header("Allow", "POST");
      return c.json(
        errorBody("method_not_allowed", "MCP without a session: POST only (Streamable HTTP, JSON)"),
        405,
      );
    }

    const server = createMcpServer(apiFor(request, authorization, c.get("requestId")), {
      publicUrl,
      version,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      // Larger than 2 MB (`Content-Length` or counted while reading): 413 before anything is parsed.
      maxRequestBodySize: JSON_BODY_LIMIT,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      await server.close();
    }
  };
}
