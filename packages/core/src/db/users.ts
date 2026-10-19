// Lokale Benutzerkonten und Web-Sessions (F-70, N-4, ADR 0004).
import { createHash, randomBytes } from "node:crypto";
// Argon2id mit den Standardwerten von @node-rs/argon2 (19 MiB, 2 Durchläufe; OWASP-Empfehlung).
import { hash, verify } from "@node-rs/argon2";
import { and, asc, eq, inArray, lt, ne, or, sql } from "drizzle-orm";
import { DomainError, HANDLE_MAX_LENGTH, HANDLE_PATTERN, newId, type UserKind } from "../index.ts";
import type { Conn } from "./index.ts";
import { sessions, users } from "./schema.ts";
import { escapeLike } from "./search.ts";

export type User = { id: string; handle: string; name: string; kind: UserKind; isAdmin: boolean };

/** Kurzform eines Benutzers, z. B. Ersteller einer Version oder Autor eines Kommentars; `kind` trennt Menschen von Agenten. */
export type UserRef = Pick<User, "id" | "handle" | "name" | "kind">;

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Die gleitende Verlängerung schreibt höchstens so oft (N-2: wenig Schreiblast). */
const SESSION_TOUCH_MS = 60 * 60 * 1000;

const sha256 = (token: string) => createHash("sha256").update(token).digest("hex");
const toUser = (u: typeof users.$inferSelect): User => ({
  id: u.id,
  handle: u.handle,
  name: u.name,
  kind: u.kind,
  isAdmin: u.isAdmin,
});

const userRefColumns = { id: users.id, handle: users.handle, name: users.name, kind: users.kind };

/** Schlägt Benutzer zu IDs nach; leere IDs (Admin-Token, ohne Benutzer) und unbekannte ergeben `null`. */
export function userRefLookup(db: Conn, ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((id) => id !== null))];
  const rows =
    unique.length === 0
      ? []
      : db.select(userRefColumns).from(users).where(inArray(users.id, unique)).all();
  const byId = new Map<string, UserRef>(rows.map((u) => [u.id, u]));
  return (id: string | null) => (id ? byId.get(id) : undefined) ?? null;
}

/** Benutzer für die @-Vervollständigung: Handle oder Name beginnt mit `prefix` (ohne Groß/klein), nach Handle. */
export function listUsers(db: Conn, filter: { prefix?: string; limit?: number } = {}): UserRef[] {
  const prefix = filter.prefix?.trim().replace(/^@/, "") ?? "";
  const pattern = `${escapeLike(prefix)}%`;
  return db
    .select(userRefColumns)
    .from(users)
    .where(
      prefix
        ? or(
            sql`${users.handle} LIKE ${pattern} ESCAPE '\\'`,
            sql`${users.name} LIKE ${pattern} ESCAPE '\\'`,
          )
        : undefined,
    )
    .orderBy(asc(users.handle))
    .limit(filter.limit ?? 20)
    .all();
}

let dummyHash: Promise<string> | undefined;

export function getUser(db: Conn, id: string): User {
  const user = db.select().from(users).where(eq(users.id, id)).get();
  if (!user) throw new DomainError("not_found", "Benutzer nicht gefunden");
  return toUser(user);
}

/** true, solange es keinen Menschen gibt, die Ersteinrichtung also noch aussteht. */
export function setupRequired(db: Conn): boolean {
  return !db.select({ id: users.id }).from(users).where(eq(users.kind, "human")).limit(1).get();
}

/** Ersteinrichtung: legt den ersten Menschen als Admin an; danach `conflict`. */
export async function createFirstAdmin(
  db: Conn,
  input: { handle: string; name: string; password: string },
): Promise<User> {
  if (!HANDLE_PATTERN.test(input.handle) || input.handle.length > HANDLE_MAX_LENGTH) {
    throw new DomainError("invalid", `Ungültiger Handle „${input.handle}“`);
  }
  const passwordHash = await hash(input.password);
  return db.transaction((tx) => {
    if (!setupRequired(tx)) throw new DomainError("conflict", "Kiste ist bereits eingerichtet");
    const user = tx
      .insert(users)
      .values({ id: newId(), ...input, kind: "human", passwordHash, isAdmin: true })
      .returning()
      .get();
    return toUser(user);
  });
}

/**
 * Benutzer zu Handle und Passwort oder `undefined`. Unbekannte Handles prüfen gegen einen Dummy-Hash,
 * damit die Laufzeit nicht verrät, ob es den Handle gibt.
 */
export async function verifyPassword(
  db: Conn,
  handle: string,
  password: string,
): Promise<User | undefined> {
  const user = db.select().from(users).where(eq(users.handle, handle)).get();
  dummyHash ??= hash(randomBytes(16).toString("hex"));
  const ok = await verify(user?.passwordHash ?? (await dummyHash), password);
  return ok && user?.passwordHash ? toUser(user) : undefined;
}

/** Setzt ein neues Passwort und beendet alle Sessions des Benutzers außer `keepSessionToken`. */
export async function setPassword(
  db: Conn,
  userId: string,
  password: string,
  keepSessionToken?: string,
) {
  const passwordHash = await hash(password);
  db.transaction((tx) => {
    tx.update(users).set({ passwordHash }).where(eq(users.id, userId)).run();
    const keep = keepSessionToken ? ne(sessions.tokenSha256, sha256(keepSessionToken)) : undefined;
    tx.delete(sessions)
      .where(and(eq(sessions.userId, userId), keep))
      .run();
  });
}

/** Neue Session; liefert das Token fürs Cookie. In der Datenbank liegt nur sein SHA-256. */
export function createSession(db: Conn, userId: string, now = new Date()): string {
  const token = randomBytes(32).toString("base64url");
  // ponytail: abgelaufene Sessions räumt jedes Login weg; ein Job lohnt erst bei vielen Benutzern.
  db.delete(sessions).where(lt(sessions.expiresAt, now)).run();
  db.insert(sessions)
    .values({
      tokenSha256: sha256(token),
      userId,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      lastSeenAt: now,
      createdAt: now,
    })
    .run();
  return token;
}

/**
 * Benutzer zur Session oder `undefined`. Die Laufzeit verlängert sich gleitend auf 30 Tage ab jetzt,
 * geschrieben wird aber höchstens einmal pro Stunde; dann ist `renewed` true (Cookie neu setzen).
 */
export function getSession(
  db: Conn,
  token: string,
  now = new Date(),
): { user: User; renewed: boolean } | undefined {
  const row = db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenSha256, sha256(token)))
    .get();
  if (!row || row.session.expiresAt <= now) return undefined;
  const renewed = now.getTime() - row.session.lastSeenAt.getTime() >= SESSION_TOUCH_MS;
  if (renewed) {
    db.update(sessions)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) })
      .where(eq(sessions.tokenSha256, row.session.tokenSha256))
      .run();
  }
  return { user: toUser(row.user), renewed };
}

export function deleteSession(db: Conn, token: string) {
  db.delete(sessions)
    .where(eq(sessions.tokenSha256, sha256(token)))
    .run();
}
