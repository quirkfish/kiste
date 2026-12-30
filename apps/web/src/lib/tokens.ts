import { AGENT_TOKEN_SCOPES, TOKEN_NAME_MAX_LENGTH, TOKEN_SCOPES } from "@kiste/core";
import type { ApiToken, Project, TokenScope } from "@quirkfish/kiste-api";
import { can } from "@/lib/can";

/** Choice of lifetime when creating a token: days or `never`. */
export const EXPIRY_CHOICES = ["30", "90", "365", "never"] as const;
export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number];
/** Default: a token that expires at some point is the safer default. */
export const DEFAULT_EXPIRY: ExpiryChoice = "90";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long creating a token may take before the form gives up (the dialog is locked while the request runs). If the
 * server created it anyway, the token is in the list without its plaintext; the message says to revoke it.
 */
export const TOKEN_CREATE_TIMEOUT_MS = 30_000;

/**
 * Default scopes: read, write and comment. A read-only token is the exception; whoever wants less deselects. `verdict`
 * is never a default (issue #35): a token that approves and rejects in its human's name is ticked on purpose.
 */
export const DEFAULT_SCOPES: readonly TokenScope[] = AGENT_TOKEN_SCOPES;

/**
 * The scopes a personal token can take effect with in `projects` at all (F-72, ADR 0016): any the role allows in at least
 * one of the projects (`can`). A personal token acts as the intersection of scopes, projects and role; a scope no role of
 * the selection has would only yield 403 `insufficient_role`. Global admins get all three (the editor ceiling covers
 * them). Without projects nothing. `verdict` needs the same role as `write`. `projects` is the selection, without a selection the whole list (archived ones too:
 * "all projects" includes them).
 */
export function allowedScopes(
  projects: readonly Pick<Project, "role">[],
  isAdmin: boolean,
): TokenScope[] {
  if (isAdmin) return [...TOKEN_SCOPES];
  return TOKEN_SCOPES.filter((scope) =>
    projects.some((project) =>
      can({ isAdmin: false, role: project.role }, scope === "verdict" ? "write" : scope),
    ),
  );
}

/**
 * Default name: `base` and today's date (`YYYY-MM-DD`, local), e.g. "ComfyUI 2026-10-20". The date keeps the names apart
 * when someone fetches a token per machine and task. A long `base` is shortened so the name fits in
 * `TOKEN_NAME_MAX_LENGTH` and the date is kept.
 */
export function defaultTokenName(base: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const room = TOKEN_NAME_MAX_LENGTH - date.length - 1;
  const head = base.trim().slice(0, room).trimEnd();
  return head ? `${head} ${date}` : date;
}

/** Expiry time (ISO) for the choice, from `now`; `null` means: does not expire. */
export function expiryDate(choice: ExpiryChoice, now = Date.now()): string | null {
  return choice === "never" ? null : new Date(now + Number(choice) * DAY_MS).toISOString();
}

export type TokenState = "active" | "revoked" | "expired";

/** Revoked takes precedence over expired: a revoked token stays revoked, even after it expires. */
export function tokenState(
  token: Pick<ApiToken, "revokedAt" | "expiresAt">,
  now = Date.now(),
): TokenState {
  if (token.revokedAt) return "revoked";
  return token.expiresAt && Date.parse(token.expiresAt) <= now ? "expired" : "active";
}

/**
 * Ready-made snippets for a new token: CLI login (it asks for the token), environment variables for CLI and scripts, MCP
 * for Claude Code (`--scope user`: in every folder, not just the current one). `server` is this Kiste's URL (`window.location.origin`). The token consists of `[A-Za-z0-9_-]`; it
 * needs no quotes in any shell.
 */
export function tokenSnippets(server: string, token: string) {
  return {
    login: `kiste login ${server}`,
    env: `KISTE_SERVER=${server} KISTE_TOKEN=${token}`,
    mcp: `claude mcp add --transport http --scope user kiste ${server}/mcp --header "Authorization: Bearer ${token}"`,
  };
}

/** Names of a token's projects; an unknown one (the list is not there yet) shows its ID. */
export function projectNames(ids: readonly string[], projects: readonly Project[] | undefined) {
  return ids.map((id) => projects?.find((p) => p.id === id)?.name ?? id);
}
