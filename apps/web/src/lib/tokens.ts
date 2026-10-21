import type { ApiToken, Project, TokenScope } from "@kiste/api";
import { TOKEN_NAME_MAX_LENGTH, TOKEN_SCOPES } from "@kiste/core";
import { can } from "@/lib/can";

/** Wahl der Laufzeit beim Anlegen eines Tokens: Tage oder `never`. */
export const EXPIRY_CHOICES = ["30", "90", "365", "never"] as const;
export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number];
/** Vorbelegung: Ein Token, das irgendwann abläuft, ist die sicherere Voreinstellung. */
export const DEFAULT_EXPIRY: ExpiryChoice = "90";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Vorbelegte Scopes: alle drei. Ein Token nur zum Lesen ist die Ausnahme; wer weniger will, wählt ab (#116).
 */
export const DEFAULT_SCOPES: readonly TokenScope[] = TOKEN_SCOPES;

/**
 * Die Scopes, die ein persönliches Token in `projects` überhaupt wirken lassen kann (F-72, ADR 0016): jeder, den die Rolle
 * in mindestens einem der Projekte zulässt (`can`). Ein persönliches Token wirkt als Schnittmenge aus Scopes, Projekten und
 * Rolle; ein Scope, den keine Rolle der Auswahl hat, brächte nur 403 `insufficient_role`. Globale Admins bekommen alle drei
 * (die Obergrenze Bearbeiter deckt sie). Ohne Projekte nichts. `projects` ist die Auswahl, ohne Auswahl die ganze Liste
 * (auch archivierte: „alle Projekte“ umfasst sie).
 */
export function allowedScopes(
  projects: readonly Pick<Project, "role">[],
  isAdmin: boolean,
): TokenScope[] {
  if (isAdmin) return [...TOKEN_SCOPES];
  return TOKEN_SCOPES.filter((scope) =>
    projects.some((project) => can({ isAdmin: false, role: project.role }, scope)),
  );
}

/**
 * Vorbelegter Name: `base` und das heutige Datum (`YYYY-MM-DD`, lokal), z. B. „ComfyUI 2026-10-20“. Das Datum hält
 * die Namen auseinander, wenn jemand je Rechner und Aufgabe ein eigenes Token holt. Ein langer `base` wird gekürzt,
 * damit der Name in `TOKEN_NAME_MAX_LENGTH` passt und das Datum erhalten bleibt.
 */
export function defaultTokenName(base: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const room = TOKEN_NAME_MAX_LENGTH - date.length - 1;
  const head = base.trim().slice(0, room).trimEnd();
  return head ? `${head} ${date}` : date;
}

/** Ablaufzeitpunkt (ISO) zur Wahl, ab `now`; `null` heißt: läuft nicht ab. */
export function expiryDate(choice: ExpiryChoice, now = Date.now()): string | null {
  return choice === "never" ? null : new Date(now + Number(choice) * DAY_MS).toISOString();
}

export type TokenState = "active" | "revoked" | "expired";

/** Widerrufen geht vor abgelaufen: Ein widerrufenes Token bleibt es, auch nach seinem Ablauf. */
export function tokenState(
  token: Pick<ApiToken, "revokedAt" | "expiresAt">,
  now = Date.now(),
): TokenState {
  if (token.revokedAt) return "revoked";
  return token.expiresAt && Date.parse(token.expiresAt) <= now ? "expired" : "active";
}

/**
 * Fertige Schnipsel für ein neues Token: Anmeldung der CLI (sie fragt nach dem Token), Umgebungsvariablen für CLI und
 * Skripte, MCP für Claude Code. `server` ist die Adresse dieser Kiste (`window.location.origin`). Das Token besteht
 * aus `[A-Za-z0-9_-]`; es braucht in keiner Shell Anführungszeichen.
 */
export function tokenSnippets(server: string, token: string) {
  return {
    login: `kiste login ${server}`,
    env: `KISTE_SERVER=${server} KISTE_TOKEN=${token}`,
    mcp: `claude mcp add --transport http kiste ${server}/mcp --header "Authorization: Bearer ${token}"`,
  };
}

/** Namen der Projekte eines Tokens; ein unbekanntes (die Liste ist noch nicht da) zeigt seine ID. */
export function projectNames(ids: readonly string[], projects: readonly Project[] | undefined) {
  return ids.map((id) => projects?.find((p) => p.id === id)?.name ?? id);
}
