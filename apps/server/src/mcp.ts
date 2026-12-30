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
import { readBody } from "./body.ts";
import { ErrorSchema, errorBody } from "./errors.ts";
import { type Api, ApiCallError, type ApiRequest, createMcpServer } from "./mcp-tools.ts";
import { JSON_BODY_LIMIT } from "./openapi.ts";
import type { PublicUrl } from "./public-url.ts";

/** Path of the MCP endpoint: `claude mcp add --transport http --scope user kiste <address>/mcp …`. */
export const MCP_PATH = "/mcp";

/** A request to the own app, without network (`app.request`). */
type AppRequest = (url: string, init: RequestInit) => Response | Promise<Response>;

/**
 * The API calls of a tool: to the own app, with the `Authorization` header of the MCP request and nothing else from
 * it (no cookies, no `Origin`). `address` is the one the MCP client used, so presigned URLs point where it can reach
 * them. The request ID of the MCP request goes along so the log shows a tool's calls together.
 */
function apiFor(
  request: AppRequest,
  address: string,
  authorization: string,
  requestId: string,
): Api {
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
    const res = await request(new URL(`${API_PREFIX}${path}${search}`, address).href, {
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

/** A JSON-RPC error without an `id`, in the shape the SDK transport uses for its own refusals. */
const rpcError = (c: Context, status: 400 | 408 | 413, code: number, message: string) =>
  c.json({ jsonrpc: "2.0", error: { code, message }, id: null }, status);

/**
 * `ALL /mcp`. First who: a valid bearer token as with the API (unknown, revoked, expired, user disabled: 401), never
 * a cookie, so no CSRF question either (ADR 0004). The admin token gets 403 `api_token_required`, a code that only
 * exists here (ADR 0008; `GET /feedback/open` rejects it too, but with `forbidden`): it has no user to whom Kiste
 * could attribute uploads, comments and feedback, and it does not belong in an agent's configuration. Then only POST:
 * without a session there is no SSE stream for GET and nothing to end for DELETE (405, as the specification allows).
 * The body is limited to 2 MB as with the API (413), and it holds one JSON-RPC message, never a batch (400).
 */
export function mcpRoute(options: {
  db: Db;
  adminTokenHash: Buffer;
  publicUrl: PublicUrl;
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

    // One request, one message: the SDK would run a JSON-RPC batch (up to 100 tool calls) concurrently and hold every
    // result until the last is done, so one small request could fill the heap. The current MCP specification has no
    // batches; they are refused before any tool runs.
    const body = await readBody(c.req.raw, JSON_BODY_LIMIT);
    if (body.state === "too_large") {
      return rpcError(c, 413, -32000, `Request body larger than ${JSON_BODY_LIMIT} bytes`);
    }
    if (body.state === "timeout") {
      return rpcError(c, 408, -32000, "The request body took too long to arrive");
    }
    let message: unknown;
    try {
      message = JSON.parse(new TextDecoder().decode(body.bytes));
    } catch {
      return rpcError(c, 400, -32700, "Parse error: Invalid JSON");
    }
    if (Array.isArray(message)) {
      return rpcError(
        c,
        400,
        -32600,
        "Invalid Request: batches are not supported, one message per request",
      );
    }

    const address = publicUrl(c);
    const server = createMcpServer(apiFor(request, address, authorization, c.get("requestId")), {
      publicUrl: address,
      version,
      // Verdict tools only for a token with the scope `verdict` (issue #35); the route checks it again on every call.
      verdict: actor.scopes.includes("verdict"),
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw, { parsedBody: message });
    } finally {
      await server.close();
    }
  };
}
