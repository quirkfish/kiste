// Der MCP-Endpunkt (F-63, ADR 0001, ADR 0008): Streamable HTTP im Server-Prozess, zustandslos, JSON-Antworten. Er liegt
// außerhalb von /api/v1 (wie `/cli/kiste.mjs`, ADR 0010) und prüft das Bearer-Token selbst, mit derselben Logik wie die
// API. Die Werkzeuge (`mcp-tools.ts`) rufen die API mit genau diesem Token auf; was ein Agent über MCP darf, ist so
// genau, was sein Token über REST darf.
import type { Db } from "@kiste/core/db";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Context } from "hono";
import type { RequestIdVariables } from "hono/request-id";
import { API_PREFIX } from "./access.ts";
import { bearerActor, bearerToken } from "./auth.ts";
import { ErrorSchema, errorBody } from "./errors.ts";
import { type Api, ApiCallError, type ApiRequest, createMcpServer } from "./mcp-tools.ts";
import { JSON_BODY_LIMIT } from "./openapi.ts";

/** Pfad des MCP-Endpunkts: `claude mcp add --transport http kiste <KISTE_PUBLIC_URL>/mcp …`. */
export const MCP_PATH = "/mcp";

/** Ein Request an die eigene App, ohne Netzwerk (`app.request`). */
type AppRequest = (path: string, init: RequestInit) => Response | Promise<Response>;

/**
 * Die API-Aufrufe eines Werkzeugs: an die eigene App, mit dem `Authorization`-Header des MCP-Requests und sonst nichts
 * von ihm (keine Cookies, kein `Origin`). Die Request-ID des MCP-Requests geht mit, damit das Log die Aufrufe eines
 * Werkzeugs zusammen zeigt.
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
    // Der Body, wie ihn die Route laut ihrem Schema liefert (siehe `Api`).
    return data as T;
  };
}

/**
 * `ALL /mcp`. Erst wer: ein gültiges Bearer-Token wie bei der API (unbekannt, widerrufen, abgelaufen, Benutzer
 * deaktiviert: 401), nie ein Cookie, also auch keine CSRF-Frage (ADR 0004). Das Admin-Token bekommt 403
 * `api_token_required`, einen Code, den es nur hier gibt (ADR 0008; `GET /feedback/open` lehnt es ebenfalls ab, aber
 * mit `forbidden`): Es hat keinen Benutzer, dem Kiste Uploads, Kommentare und Feedback zuordnen könnte, und gehört
 * nicht in die Konfiguration eines Agenten. Dann nur POST: Ohne Sitzung gibt es
 * keinen SSE-Strom für GET und nichts zu beenden für DELETE (405, wie es die Spezifikation erlaubt). Der Body ist wie
 * bei der API auf 2 MB begrenzt (413).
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
          "Nicht angemeldet oder Token ungültig: MCP braucht `Authorization: Bearer <API-Token>`, ein Cookie genügt nicht",
        ),
        401,
      );
    }
    if (actor.kind === "admin") {
      return c.json(
        errorBody(
          "api_token_required",
          "MCP braucht ein API-Token (eines Agenten oder ein persönliches); das Admin-Token hat keinen Benutzer",
        ),
        403,
      );
    }
    if (c.req.method !== "POST") {
      c.header("Allow", "POST");
      return c.json(
        errorBody("method_not_allowed", "MCP ohne Sitzung: nur POST (Streamable HTTP, JSON)"),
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
      // Größer als 2 MB (`Content-Length` oder beim Lesen gezählt): 413, bevor etwas geparst wird.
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
