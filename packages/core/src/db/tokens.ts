// API-Tokens für Menschen (CLI, MCP) und Agenten (F-73, F-74, ADR 0008). Wie bei Sessions liegt nur der SHA-256 des
// Tokens in der Datenbank (N-4); das Token selbst gibt es genau einmal, beim Anlegen.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, type SQL } from "drizzle-orm";
import {
  AUDIT_TOKEN_PROJECTS_MAX,
  type AuditContext,
  DomainError,
  newId,
  TOKEN_NAME_MAX_LENGTH,
  TOKEN_PREFIX,
  TOKEN_PREFIX_LENGTH,
  TOKEN_SCOPES,
  type TokenScope,
} from "../index.ts";
import { recordAudit } from "./audit.ts";
import { getProject } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { apiTokens, users } from "./schema.ts";
import type { User } from "./users.ts";

/** `last_used_at` wird höchstens so oft geschrieben (N-2: wenig Schreiblast), wie `last_seen_at` bei Sessions. */
const TOKEN_TOUCH_MS = 60 * 1000;

/** Ein Token ohne seinen Hash. Leere `projectIds` heißen: alle Projekte. */
export type ApiToken = Omit<typeof apiTokens.$inferSelect, "tokenSha256">;

const sha256 = (token: string) => createHash("sha256").update(token).digest();

const tokenColumns = {
  id: apiTokens.id,
  userId: apiTokens.userId,
  name: apiTokens.name,
  prefix: apiTokens.prefix,
  scopes: apiTokens.scopes,
  projectIds: apiTokens.projectIds,
  expiresAt: apiTokens.expiresAt,
  revokedAt: apiTokens.revokedAt,
  lastUsedAt: apiTokens.lastUsedAt,
  createdAt: apiTokens.createdAt,
};

export type ApiTokenInput = {
  userId: string;
  name: string;
  /** Mindestens ein Scope; doppelte zählen einmal. */
  scopes: TokenScope[];
  /** IDs oder Slugs der erlaubten Projekte; leer oder ohne Angabe: alle Projekte. */
  projects?: string[];
  /**
   * Projekt-IDs, die `projects` nennen darf (was der Aussteller erreicht); ohne Angabe: jedes vorhandene. Ein Projekt
   * außerhalb gilt als unbekannt, damit `POST /tokens` keine fremden Slugs verrät.
   */
  allowedProjects?: readonly string[];
  /** Ohne Angabe läuft das Token nicht ab. */
  expiresAt?: Date | null;
};

/**
 * Legt ein Token an und liefert es im Klartext, das einzige Mal. Das Token ist `kiste_` plus 32 Zufallsbytes als
 * base64url; gespeichert werden sein SHA-256 und die ersten acht Zeichen nach `kiste_` als Präfix. Projekte müssen
 * existieren und in `allowedProjects` liegen, ein deaktivierter Benutzer bekommt kein Token (`conflict`). Mit Kontext
 * `token.created` (Ziel das Token mit Präfix, nie Token oder Hash); der Akteur kann ein anderer sein als der Besitzer.
 */
export function createApiToken(
  db: Conn,
  input: ApiTokenInput,
  now = new Date(),
  audit?: AuditContext,
): { token: string; apiToken: ApiToken } {
  const name = input.name.trim();
  if (name.length === 0 || name.length > TOKEN_NAME_MAX_LENGTH) {
    throw new DomainError("invalid", `Der Name braucht 1 bis ${TOKEN_NAME_MAX_LENGTH} Zeichen`);
  }
  const scopes = TOKEN_SCOPES.filter((scope) => input.scopes.includes(scope));
  if (scopes.length === 0 || input.scopes.some((s) => !TOKEN_SCOPES.includes(s))) {
    throw new DomainError("invalid", `Scopes: mindestens einer aus ${TOKEN_SCOPES.join(", ")}`);
  }
  if (input.expiresAt && input.expiresAt <= now) {
    throw new DomainError("invalid", "Das Ablaufdatum muss in der Zukunft liegen");
  }
  return db.transaction((tx) => {
    const user = tx
      .select({ handle: users.handle, disabledAt: users.disabledAt })
      .from(users)
      .where(eq(users.id, input.userId))
      .get();
    if (!user) throw new DomainError("not_found", "Benutzer nicht gefunden");
    if (user.disabledAt) throw new DomainError("conflict", "Der Benutzer ist deaktiviert");
    const projectIds = [
      ...new Set((input.projects ?? []).map((p) => resolveProject(tx, p, input.allowedProjects))),
    ];

    const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const apiToken = tx
      .insert(apiTokens)
      .values({
        id: newId(),
        userId: input.userId,
        name,
        tokenSha256: sha256(token).toString("hex"),
        prefix: token.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + TOKEN_PREFIX_LENGTH),
        scopes,
        projectIds,
        expiresAt: input.expiresAt ?? null,
        createdAt: now,
      })
      .returning(tokenColumns)
      .get();
    recordAudit(tx, audit, () => ({
      action: "token.created",
      projectId: null,
      target: { type: "token", id: apiToken.id, ref: apiToken.prefix },
      details: {
        name: apiToken.name,
        scopes: apiToken.scopes,
        projectCount: apiToken.projectIds.length,
        projectIds: apiToken.projectIds.slice(0, AUDIT_TOKEN_PROJECTS_MAX),
        expiresAt: apiToken.expiresAt?.toISOString() ?? null,
        ownerHandle: user.handle,
      },
    }));
    return { token, apiToken };
  });
}

/**
 * Projekt-ID zu ID oder Slug; ein unbekanntes Projekt ist eine ungültige Eingabe, kein fehlendes Objekt der Route. Eines
 * außerhalb von `allowed` sieht genauso aus wie ein unbekanntes.
 */
function resolveProject(db: Conn, idOrSlug: string, allowed?: readonly string[]): string {
  try {
    return getProject(db, idOrSlug, allowed).id;
  } catch (err) {
    if (err instanceof DomainError && err.code === "not_found") {
      throw new DomainError("invalid", `Unbekanntes Projekt „${idOrSlug}“`);
    }
    throw err;
  }
}

/** Alle Tokens eines Benutzers, auch widerrufene und abgelaufene, neueste zuerst. */
export function listApiTokens(db: Conn, userId: string): ApiToken[] {
  return db
    .select(tokenColumns)
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.id))
    .all();
}

export function getApiToken(db: Conn, id: string): ApiToken {
  const token = db.select(tokenColumns).from(apiTokens).where(eq(apiTokens.id, id)).get();
  if (!token) throw new DomainError("not_found", "Token nicht gefunden");
  return token;
}

/**
 * Widerruft ein Token des Benutzers `userId`; ein Token eines anderen gilt als nicht gefunden. Ein schon
 * widerrufenes bleibt unverändert; nur ein echter Widerruf schreibt mit Kontext `token.revoked`.
 */
export function revokeApiToken(
  db: Conn,
  userId: string,
  id: string,
  now = new Date(),
  audit?: AuditContext,
): ApiToken {
  return db.transaction((tx) => {
    const row = tx
      .select({ token: tokenColumns, ownerHandle: users.handle })
      .from(apiTokens)
      .innerJoin(users, eq(users.id, apiTokens.userId))
      .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId)))
      .get();
    if (!row) throw new DomainError("not_found", "Token nicht gefunden");
    const { token, ownerHandle } = row;
    if (token.revokedAt) return token;
    const revoked = tx
      .update(apiTokens)
      .set({ revokedAt: now })
      .where(eq(apiTokens.id, id))
      .returning(tokenColumns)
      .get();
    recordAudit(tx, audit, () => ({
      action: "token.revoked",
      projectId: null,
      target: { type: "token", id: token.id, ref: token.prefix },
      details: { name: token.name, ownerHandle },
    }));
    return revoked;
  });
}

/** Token samt Benutzer; `where` wählt genau eine Zeile (Hash oder ID). */
const tokenRow = (db: Conn, where: SQL) =>
  db
    .select({ token: tokenColumns, hash: apiTokens.tokenSha256, user: users })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(where)
    .get();

/** Token und Benutzer, wenn das Token gilt: nicht widerrufen, nicht abgelaufen, der Benutzer nicht deaktiviert. */
function usable(
  row: NonNullable<ReturnType<typeof tokenRow>>,
  now: Date,
): { apiToken: ApiToken; user: User } | undefined {
  const { token: apiToken, user } = row;
  const expired = apiToken.expiresAt !== null && apiToken.expiresAt <= now;
  if (apiToken.revokedAt || expired || user.disabledAt) return undefined;
  return {
    apiToken,
    user: {
      id: user.id,
      handle: user.handle,
      name: user.name,
      kind: user.kind,
      isAdmin: user.isAdmin,
    },
  };
}

/**
 * Token und Benutzer zu einem Token im Klartext oder `undefined`: unbekannt, widerrufen, abgelaufen oder der Benutzer
 * ist deaktiviert. Alle Fälle sehen für den Aufrufer gleich aus (kein Orakel). Gesucht wird über den SHA-256 (der
 * Index verrät per Laufzeit höchstens Teile des Hashes, nicht des Tokens); der Treffer wird wie beim Admin-Token in
 * konstanter Zeit verglichen. `lastUsedAt` wird höchstens einmal pro Minute geschrieben.
 */
export function verifyApiToken(
  db: Conn,
  token: string,
  now = new Date(),
): { apiToken: ApiToken; user: User } | undefined {
  const hash = sha256(token);
  const row = tokenRow(db, eq(apiTokens.tokenSha256, hash.toString("hex")));
  if (!row || !timingSafeEqual(Buffer.from(row.hash, "hex"), hash)) return undefined;
  const found = usable(row, now);
  if (!found) return undefined;

  const { apiToken } = found;
  const last = apiToken.lastUsedAt?.getTime();
  if (last === undefined || now.getTime() - last >= TOKEN_TOUCH_MS) {
    db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, apiToken.id)).run();
    apiToken.lastUsedAt = now;
  }
  return found;
}

/**
 * Token per ID samt Benutzer, wenn es gilt (dieselben Regeln wie `verifyApiToken`), sonst `undefined`. Für
 * vorsignierte URLs (ADR 0009), die beim Einlösen das Token ihres Ausstellers erneut prüfen; `lastUsedAt` bleibt.
 */
export function getUsableApiToken(
  db: Conn,
  id: string,
  now = new Date(),
): { apiToken: ApiToken; user: User } | undefined {
  const row = tokenRow(db, eq(apiTokens.id, id));
  return row && usable(row, now);
}
