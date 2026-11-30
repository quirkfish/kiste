// Endpunkte der Agenten und API-Tokens für den Fake-Server (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers:
// eigene Tokens, Agenten (nur für Admins, sonst 403 `admin_required`) und deren Tokens; das Klartext-Token steht nur in der
// Antwort auf das Anlegen, 409 für ein Token eines deaktivierten Agenten und für einen vergebenen Handle.
import type { Agent, ApiToken, Project } from "@kiste/api";
import { HANDLE_MAX_LENGTH, HANDLE_PATTERN, RESERVED_HANDLES, TOKEN_SCOPES } from "@kiste/core";

const NOW = "2026-01-01T00:00:00.000Z";

const error = (status: number, code: string, message = code) =>
  Response.json({ error: { code, message } }, { status });

/** Agent mit Standardwerten: aktiv, Name wie Handle, nie aktiv gewesen; `id` folgt aus dem Handle. */
export function agent(handle: string, fields: Partial<Agent> = {}): Agent {
  return {
    id: `agent-${handle}`,
    handle,
    name: handle,
    disabledAt: null,
    createdAt: NOW,
    lastActiveAt: null,
    ...fields,
  };
}

/** Token mit Standardwerten: aktiv, nur `read`, alle Projekte, ohne Ablauf, nie benutzt. */
export function apiToken(id: string, fields: Partial<ApiToken> = {}): ApiToken {
  return {
    id,
    name: id,
    prefix: `${id}`.padEnd(8, "0").slice(0, 8),
    scopes: ["read"],
    projectIds: [],
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: NOW,
    ...fields,
  };
}

/** Präfix des `n`-ten Tokens, das der Fake-Server anlegt (ab 1). */
const prefixOf = (n: number) => `Fake${String(n).padStart(4, "0")}`;
/** Klartext des `n`-ten Tokens, das der Fake-Server anlegt (ab 1): `kiste_` und 43 Zeichen wie beim echten. */
export const secretOf = (n: number) => `kiste_${prefixOf(n)}${"x".repeat(35)}`;

export type TokenData = {
  agents: Agent[];
  /** Eigene Tokens der angemeldeten Person, neueste zuerst. */
  tokens: ApiToken[];
  /** Tokens je Agenten-ID, neueste zuerst. */
  agentTokens: Record<string, ApiToken[]>;
  projects: Project[];
  me: { handle: string; isAdmin: boolean };
  /** Wie viele Tokens der Fake-Server bisher angelegt hat. */
  created: { count: number };
};

/**
 * Prüft die Eingabe wie der Server (Name, Scopes, Projekte, Ablauf in der Zukunft) und legt das Token vorn in `list` an.
 * Die Antwort trägt zusätzlich den Klartext.
 */
function createToken(
  data: TokenData,
  list: ApiToken[],
  body: Record<string, unknown> | undefined,
): Response {
  const scopes = body?.scopes;
  const projects = (body?.projects ?? []) as string[];
  const expiresAt = (body?.expiresAt ?? null) as string | null;
  const name = String(body?.name ?? "").trim();
  if (!name || !Array.isArray(scopes) || scopes.length === 0)
    return error(400, "validation_failed");
  if (!scopes.every((s) => (TOKEN_SCOPES as readonly string[]).includes(s))) {
    return error(400, "validation_failed");
  }
  const found = projects.map((ref) => data.projects.find((p) => p.id === ref || p.slug === ref));
  if (found.includes(undefined)) return error(422, "invalid");
  if (expiresAt && Date.parse(expiresAt) <= Date.now()) return error(422, "invalid");

  data.created.count++;
  const token = apiToken(`t${data.created.count}`, {
    name,
    prefix: prefixOf(data.created.count),
    scopes: TOKEN_SCOPES.filter((s) => scopes.includes(s)),
    projectIds: found.flatMap((p) => (p ? [p.id] : [])),
    expiresAt,
    createdAt: new Date().toISOString(),
  });
  list.unshift(token);
  return Response.json({ ...token, token: secretOf(data.created.count) }, { status: 201 });
}

function revokeToken(list: ApiToken[], id: string): Response {
  const token = list.find((t) => t.id === id);
  if (!token) return error(404, "not_found");
  token.revokedAt ??= new Date().toISOString();
  return Response.json(token);
}

/** `/tokens…` und `/agents…`; `undefined` für alle anderen Routen. */
export function tokensApi(
  data: TokenData,
  route: string,
  body: Record<string, unknown> | undefined,
) {
  const [method, path = ""] = route.split(" ");

  if (path === "/tokens" || path.startsWith("/tokens/")) {
    if (method === "GET" && path === "/tokens") return Response.json({ items: data.tokens });
    if (method === "POST" && path === "/tokens") return createToken(data, data.tokens, body);
    const revoke = path.match(/^\/tokens\/([^/]+)\/revoke$/);
    if (method === "POST" && revoke) return revokeToken(data.tokens, revoke[1] ?? "");
    return undefined;
  }

  const match = path.match(
    /^\/agents(?:\/([^/]+)(?:\/(disable|enable|tokens)(?:\/([^/]+)\/revoke)?)?)?$/,
  );
  if (!match) return undefined;
  if (!data.me.isAdmin) return error(403, "admin_required");
  const [, id, action, tokenId] = match;

  if (!id) {
    if (method === "GET") {
      return Response.json({
        items: [...data.agents].sort((a, b) => a.handle.localeCompare(b.handle)),
      });
    }
    if (method === "POST") {
      const handle = String(body?.handle ?? "");
      const name = String(body?.name ?? "").trim();
      if (!name || !HANDLE_PATTERN.test(handle) || handle.length > HANDLE_MAX_LENGTH) {
        return error(400, "validation_failed");
      }
      if (RESERVED_HANDLES.includes(handle)) return error(422, "handle_reserved");
      if (handle === data.me.handle || data.agents.some((a) => a.handle === handle)) {
        return error(409, "handle_taken");
      }
      const created = agent(handle, { name, createdAt: new Date().toISOString() });
      data.agents.push(created);
      return Response.json(created, { status: 201 });
    }
    return undefined;
  }

  const found = data.agents.find((a) => a.id === id);
  if (!found) return error(404, "not_found");
  const tokens = data.agentTokens[found.id] ?? [];
  data.agentTokens[found.id] = tokens;

  if (!action) {
    if (method !== "PATCH") return undefined;
    // Wie der Server (strikt): nur der Name, ein `handle` im Body ist ein Fehler.
    if (Object.keys(body ?? {}).some((key) => key !== "name") || !String(body?.name ?? "").trim()) {
      return error(400, "validation_failed");
    }
    found.name = String(body?.name).trim();
    return Response.json(found);
  }
  if (method === "POST" && (action === "disable" || action === "enable")) {
    found.disabledAt = action === "disable" ? (found.disabledAt ?? NOW) : null;
    return Response.json(found);
  }
  if (action === "tokens") {
    if (method === "GET" && !tokenId) return Response.json({ items: tokens });
    if (method === "POST" && !tokenId) {
      return found.disabledAt ? error(409, "conflict") : createToken(data, tokens, body);
    }
    if (method === "POST" && tokenId) return revokeToken(tokens, tokenId);
  }
  return undefined;
}
