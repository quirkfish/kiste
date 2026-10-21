// Lokale Benutzerkonten, Agenten und Web-Sessions (F-70, F-73, N-4, ADR 0004, ADR 0008).
import { createHash, randomBytes } from "node:crypto";
// Argon2id mit den Standardwerten von @node-rs/argon2 (19 MiB, 2 Durchläufe; OWASP-Empfehlung).
import { hash, verify } from "@node-rs/argon2";
import { and, asc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import {
  DomainError,
  HANDLE_MAX_LENGTH,
  HANDLE_PATTERN,
  newId,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  RESERVED_HANDLES,
  type UserKind,
} from "../index.ts";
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

/**
 * Ein Benutzer in `listUsers`. `lastActiveAt` gibt es nur bei Agenten: die jüngste Nutzung eines ihrer Tokens
 * (F-73), `null` ohne Nutzung; bei Menschen fehlt das Feld.
 */
export type ListedUser = UserRef & { lastActiveAt?: Date | null };

/**
 * Aktive Benutzer für die @-Vervollständigung: Handle oder Name beginnt mit `prefix` (ohne Groß/klein), nach Handle.
 * Deaktivierte fehlen.
 */
export function listUsers(
  db: Conn,
  filter: { prefix?: string; limit?: number } = {},
): ListedUser[] {
  const prefix = filter.prefix?.trim().replace(/^@/, "") ?? "";
  const pattern = `${escapeLike(prefix)}%`;
  const rows = db
    .select({
      ...userRefColumns,
      // Auch widerrufene und abgelaufene Tokens: Wann der Agent zuletzt etwas getan hat, bleibt wahr. `users.id` steht
      // ausgeschrieben da: Drizzle lässt den Tabellennamen bei einer Tabelle weg, und `id` meinte hier `t.id`.
      lastUsedAt: sql<
        number | null
      >`(SELECT max(t.last_used_at) FROM api_tokens t WHERE t.user_id = users.id)`,
    })
    .from(users)
    .where(
      and(
        isNull(users.disabledAt),
        prefix
          ? or(
              sql`${users.handle} LIKE ${pattern} ESCAPE '\\'`,
              sql`${users.name} LIKE ${pattern} ESCAPE '\\'`,
            )
          : undefined,
      ),
    )
    .orderBy(asc(users.handle))
    .limit(filter.limit ?? 20)
    .all();
  return rows.map(({ lastUsedAt, ...user }) =>
    user.kind === "agent"
      ? { ...user, lastActiveAt: lastUsedAt === null ? null : new Date(lastUsedAt) }
      : user,
  );
}

let dummyHash: Promise<string> | undefined;

export function getUser(db: Conn, id: string): User {
  const user = db.select().from(users).where(eq(users.id, id)).get();
  if (!user) throw new DomainError("not_found", "Benutzer nicht gefunden");
  return toUser(user);
}

/** Benutzer per ID, wenn es ihn gibt und er nicht deaktiviert ist; sonst `undefined`. */
export function getActiveUser(db: Conn, id: string): User | undefined {
  const user = db
    .select()
    .from(users)
    .where(and(eq(users.id, id), isNull(users.disabledAt)))
    .get();
  return user && toUser(user);
}

/** true, solange es keinen Menschen gibt, die Ersteinrichtung also noch aussteht. */
export function setupRequired(db: Conn): boolean {
  return !db.select({ id: users.id }).from(users).where(eq(users.kind, "human")).limit(1).get();
}

/**
 * Handle eines neuen Kontos (ADR 0017): Muster, Länge und Sperrliste (`handle_reserved`). Vorhandene Konten prüft
 * niemand nach.
 */
export function checkHandle(handle: string) {
  if (!HANDLE_PATTERN.test(handle) || handle.length > HANDLE_MAX_LENGTH) {
    throw new DomainError("invalid", `Ungültiger Handle „${handle}“`);
  }
  if (RESERVED_HANDLES.includes(handle)) {
    throw new DomainError("invalid", `Der Handle „${handle}“ ist reserviert`, "handle_reserved");
  }
}

/** `conflict` mit `handle_taken`, wenn ein Mensch oder Agent den Handle schon trägt. */
export function assertHandleFree(db: Conn, handle: string) {
  if (db.select({ id: users.id }).from(users).where(eq(users.handle, handle)).get()) {
    throw new DomainError(
      "conflict",
      `Der Handle „${handle}“ ist bereits vergeben`,
      "handle_taken",
    );
  }
}

/** Länge eines neuen Passworts (ADR 0017); das Login prüft sie nicht, ältere kürzere Passwörter bleiben gültig. */
export function checkNewPassword(password: string) {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new DomainError(
      "invalid",
      `Das Passwort braucht mindestens ${PASSWORD_MIN_LENGTH} Zeichen`,
      "password_too_short",
    );
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new DomainError(
      "invalid",
      `Das Passwort darf höchstens ${PASSWORD_MAX_LENGTH} Zeichen haben`,
      "password_too_long",
    );
  }
}

/** Ersteinrichtung: legt den ersten Menschen als Admin an; danach `conflict`. */
export async function createFirstAdmin(
  db: Conn,
  input: { handle: string; name: string; password: string },
): Promise<User> {
  checkHandle(input.handle);
  checkNewPassword(input.password);
  const passwordHash = await hash(input.password);
  return db.transaction((tx) => {
    // Erst „bereits eingerichtet“, dann der Handle: Nach dem Setup soll niemand erfahren, welche Handles es gibt.
    if (!setupRequired(tx)) throw new DomainError("conflict", "Kiste ist bereits eingerichtet");
    assertHandleFree(tx, input.handle);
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
 * damit die Laufzeit nicht verrät, ob es den Handle gibt. Deaktivierte Benutzer bekommen dieselbe Antwort wie bei
 * einem falschen Passwort.
 */
export async function verifyPassword(
  db: Conn,
  handle: string,
  password: string,
): Promise<User | undefined> {
  const user = db.select().from(users).where(eq(users.handle, handle)).get();
  dummyHash ??= hash(randomBytes(16).toString("hex"));
  const ok = await verify(user?.passwordHash ?? (await dummyHash), password);
  return ok && user?.passwordHash && !user.disabledAt ? toUser(user) : undefined;
}

/** Setzt ein neues Passwort und beendet alle Sessions des Benutzers außer `keepSessionToken`. */
export async function setPassword(
  db: Conn,
  userId: string,
  password: string,
  keepSessionToken?: string,
) {
  checkNewPassword(password);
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
 * Benutzer zur Session oder `undefined`, auch wenn er deaktiviert ist. Die Laufzeit verlängert sich gleitend auf
 * 30 Tage ab jetzt, geschrieben wird aber höchstens einmal pro Stunde; dann ist `renewed` true (Cookie neu setzen).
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
  if (!row || row.session.expiresAt <= now || row.user.disabledAt) return undefined;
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

// ---------------------------------------------------------------- Agenten

/** Agent (Service-Account, F-73) für die Verwaltung; `disabledAt` ist gesetzt, solange er deaktiviert ist. */
export type Agent = Pick<User, "id" | "handle" | "name"> & {
  disabledAt: Date | null;
  createdAt: Date;
};

const agentColumns = {
  id: users.id,
  handle: users.handle,
  name: users.name,
  disabledAt: users.disabledAt,
  createdAt: users.createdAt,
};

function checkName(name: string) {
  if (name.trim().length === 0) throw new DomainError("invalid", "Der Name darf nicht leer sein");
}

/** Agent per ID; Menschen gelten als nicht gefunden. */
export function getAgent(db: Conn, id: string): Agent {
  const agent = db
    .select(agentColumns)
    .from(users)
    .where(and(eq(users.id, id), eq(users.kind, "agent")))
    .get();
  if (!agent) throw new DomainError("not_found", "Agent nicht gefunden");
  return agent;
}

/** Alle Agenten, auch deaktivierte, nach Handle. */
export function listAgents(db: Conn): Agent[] {
  return db
    .select(agentColumns)
    .from(users)
    .where(eq(users.kind, "agent"))
    .orderBy(asc(users.handle))
    .all();
}

/**
 * Neuer Agent ohne Passwort und nie Admin; er arbeitet nur mit Tokens. Ein vergebener Handle ergibt `conflict` mit
 * `handle_taken`, ein reservierter `invalid` mit `handle_reserved`.
 */
export function createAgent(db: Conn, input: { handle: string; name: string }): Agent {
  checkHandle(input.handle);
  checkName(input.name);
  return db.transaction((tx) => {
    assertHandleFree(tx, input.handle);
    const id = newId();
    tx.insert(users)
      .values({ id, handle: input.handle, name: input.name, kind: "agent", isAdmin: false })
      .run();
    return getAgent(tx, id);
  });
}

/**
 * Nur der Name ist änderbar. Der Handle bleibt, weil @Erwähnungen in Kommentaren und die Ersteller-Suche ihn
 * verwenden.
 */
export function renameAgent(db: Conn, id: string, name: string): Agent {
  checkName(name);
  getAgent(db, id);
  db.update(users).set({ name }).where(eq(users.id, id)).run();
  return getAgent(db, id);
}

/**
 * Deaktiviert einen Agenten oder aktiviert ihn wieder. Solange er deaktiviert ist, gilt keines seiner Tokens; sie
 * bleiben aber erhalten und gelten nach dem Aktivieren wieder, sofern nicht widerrufen oder abgelaufen. Sessions
 * (die Agenten normalerweise nicht haben) enden.
 */
export function setAgentDisabled(db: Conn, id: string, disabled: boolean): Agent {
  return db.transaction((tx) => {
    const agent = getAgent(tx, id);
    if (disabled === (agent.disabledAt !== null)) return agent;
    tx.update(users)
      .set({ disabledAt: disabled ? new Date() : null })
      .where(eq(users.id, id))
      .run();
    if (disabled) tx.delete(sessions).where(eq(sessions.userId, id)).run();
    return getAgent(tx, id);
  });
}
