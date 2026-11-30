// Lokale Benutzerkonten, Agenten und Web-Sessions (F-70, F-73, N-4, ADR 0004, ADR 0008).
import { createHash, randomBytes } from "node:crypto";
// Argon2id mit den Standardwerten von @node-rs/argon2 (19 MiB, 2 Durchläufe; OWASP-Empfehlung).
import { hash, verify } from "@node-rs/argon2";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  type AuditContext,
  DomainError,
  HANDLE_MAX_LENGTH,
  HANDLE_PATTERN,
  newId,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  RESERVED_HANDLES,
  type UserKind,
} from "../index.ts";
import { recordAudit, userTarget } from "./audit.ts";
import type { Conn } from "./index.ts";
import { accountLinks, apiTokens, sessions, users } from "./schema.ts";
import { revokeShareLinksOf } from "./share-links.ts";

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
 * Ein Benutzer in `listUsers`. `lastActiveAt` gibt es nur bei Agenten und nur für globale Admins (`UserView` `all`): die
 * jüngste Nutzung eines ihrer Tokens (F-73), `null` ohne Nutzung; sonst fehlt das Feld (es ist nicht `null`).
 */
export type ListedUser = UserRef & { lastActiveAt?: Date | null };

/**
 * Wen ein Akteur unter den Benutzern sieht (ADR 0016). Agenten sieht jeder (Handle und Name). `all`: globale Admins
 * (Admin-Token, Admin-Session) sehen alle aktiven Menschen und bei Agenten `lastActiveAt`. `members`: alle anderen sehen
 * Menschen nur als Mitglieder der Projekte `projectIds` (die Reichweite des Akteurs; `null`: irgendeines Projekts, `[]`:
 * keines) plus sich selbst (`selfId`), ohne `lastActiveAt`. Deaktivierte sieht niemand.
 */
export type UserView =
  | { kind: "all" }
  | { kind: "members"; projectIds: readonly string[] | null; selfId: string | null };

export type UserListFilter = {
  view: UserView;
  /**
   * Nur Menschen, die Mitglied dieses Projekts sind (ID), plus alle Agenten; auch der Akteur selbst nur als Mitglied. Ob
   * der Akteur das Projekt sehen darf, prüft der Aufrufer.
   */
  projectId?: string;
  /** Handle oder Name beginnt damit, ohne Groß/klein, auch außerhalb von ASCII; ein führendes `@` zählt nicht. */
  prefix?: string;
  /** Standard 20. */
  limit?: number;
};

/**
 * Menschen, die Mitglied eines der Projekte sind (`null`: irgendeines). Mit Liste über den Primärschlüssel
 * `(project_id, user_id)` von `project_members`, ohne Liste über `project_members_user`; nie ein Scan der Tabelle.
 */
function memberOf(projectIds: readonly string[] | null): SQL {
  if (projectIds === null) {
    return sql`EXISTS (SELECT 1 FROM project_members m WHERE m.user_id = ${users.id})`;
  }
  if (projectIds.length === 0) return sql`0`;
  return sql`${users.id} IN (SELECT m.user_id FROM project_members m WHERE m.project_id IN (${sql.join(
    projectIds.map((id) => sql`${id}`),
    sql`, `,
  )}))`;
}

/** Die Bedingung für sichtbare Benutzer: aktiv, und ein Agent oder ein Mensch, den die Sicht zeigt. */
function visibleUsers(view: UserView, projectId?: string): SQL | undefined {
  const humans =
    projectId !== undefined
      ? memberOf([projectId])
      : view.kind === "all"
        ? undefined
        : or(
            memberOf(view.projectIds),
            view.selfId === null ? undefined : eq(users.id, view.selfId),
          );
  return and(isNull(users.disabledAt), humans && or(eq(users.kind, "agent"), humans));
}

/**
 * Ob der Benutzer in `listUsers` mit dieser Sicht erscheinen kann (ohne Präfix und Grenze): aktiv, und ein Agent oder ein
 * Mensch, den die Sicht zeigt. Dieselbe Regel für die Mitglieder-API (#186): Wen ein Projekt-Admin nicht sieht, kann er
 * nicht eintragen.
 */
export function isUserVisible(db: Conn, view: UserView, userId: string): boolean {
  return !!db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), visibleUsers(view)))
    .get();
}

/** Für den Präfix: Unicode-Kompatibilitätsform, kleingeschrieben (wie `suggestTags`). */
const fold = (text: string) => text.normalize("NFKC").toLowerCase();

/**
 * Sichtbare aktive Benutzer (`UserView`) für die @-Vervollständigung: Handle oder Name beginnt mit `prefix` (ohne
 * Groß/klein), nach Handle. Deaktivierte fehlen.
 */
export function listUsers(db: Conn, filter: UserListFilter): ListedUser[] {
  const prefix = fold(filter.prefix?.trim().replace(/^@/, "") ?? "");
  const limit = filter.limit ?? 20;
  // ponytail: Mit Präfix filtert JS, weil SQLite Groß/klein nur für ASCII faltet („ömer“ fände „Ömer“ nicht). Geladen
  // werden dafür alle sichtbaren aktiven Benutzer, bei einer Instanz für ein Team wenige Hundert Zeilen; ab vielen
  // Tausend eine gefaltete Spalte mit Index anlegen.
  const query = db
    .select(userRefColumns)
    .from(users)
    .where(visibleUsers(filter.view, filter.projectId))
    .orderBy(asc(users.handle));
  const page = prefix
    ? query
        .all()
        .filter((u) => fold(u.handle).startsWith(prefix) || fold(u.name).startsWith(prefix))
        .slice(0, limit)
    : query.limit(limit).all();
  if (filter.view.kind !== "all") return page;
  const agentIds = page.filter((u) => u.kind === "agent").map((u) => u.id);
  // Auch widerrufene und abgelaufene Tokens: Wann der Agent zuletzt etwas getan hat, bleibt wahr.
  const lastUsed = new Map(
    agentIds.length === 0
      ? []
      : db
          .select({ userId: apiTokens.userId, at: max(apiTokens.lastUsedAt) })
          .from(apiTokens)
          .where(inArray(apiTokens.userId, agentIds))
          .groupBy(apiTokens.userId)
          .all()
          .map((r) => [r.userId, r.at]),
  );
  return page.map((user) =>
    user.kind === "agent" ? { ...user, lastActiveAt: lastUsed.get(user.id) ?? null } : user,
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

/**
 * ID des Benutzers mit genau diesem Handle, auch deaktiviert oder Agent; sonst `undefined`. Für `login.locked`: Nur die
 * Sperre eines bestehenden Handles kommt ins Audit-Log.
 */
export function userIdByHandle(db: Conn, handle: string): string | undefined {
  return db.select({ id: users.id }).from(users).where(eq(users.handle, handle)).get()?.id;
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

/** Ersteinrichtung: legt den ersten Menschen als Admin an; danach `conflict`. Mit Kontext `setup.completed`. */
export async function createFirstAdmin(
  db: Conn,
  input: { handle: string; name: string; password: string },
  audit?: AuditContext,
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
    recordAudit(tx, audit, () => ({
      action: "setup.completed",
      projectId: null,
      target: userTarget(tx, user.id),
      details: {},
    }));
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

/**
 * Setzt ein neues Passwort und beendet alle Sessions des Benutzers außer `keepSessionToken`. Mit Kontext
 * `password.changed` (nur `POST /auth/password`; die Annahme eines Resets schreibt `reset.redeemed`, ADR 0018).
 */
export async function setPassword(
  db: Conn,
  userId: string,
  password: string,
  keepSessionToken?: string,
  audit?: AuditContext,
) {
  checkNewPassword(password);
  const passwordHash = await hash(password);
  db.transaction((tx) => {
    tx.update(users).set({ passwordHash }).where(eq(users.id, userId)).run();
    const keep = keepSessionToken ? ne(sessions.tokenSha256, sha256(keepSessionToken)) : undefined;
    const endedSessions = tx
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), keep))
      .run().changes;
    recordAudit(tx, audit, () => ({
      action: "password.changed",
      projectId: null,
      target: userTarget(tx, userId),
      details: { endedSessions },
    }));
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
  /** Jüngste Nutzung eines seiner Tokens, auch widerrufener oder abgelaufener; `null`, solange keines benutzt wurde. */
  lastActiveAt: Date | null;
};

const agentColumns = {
  id: users.id,
  handle: users.handle,
  name: users.name,
  disabledAt: users.disabledAt,
  createdAt: users.createdAt,
  // `users.id` ausgeschrieben wie in `selectAccounts`; `max` überspringt NULL (unbenutzte Tokens), `mapWith` macht ein Datum daraus.
  lastActiveAt:
    sql<Date | null>`(SELECT max(t.last_used_at) FROM api_tokens t WHERE t.user_id = users.id)`.mapWith(
      apiTokens.lastUsedAt,
    ),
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
export function createAgent(
  db: Conn,
  input: { handle: string; name: string },
  audit?: AuditContext,
): Agent {
  checkHandle(input.handle);
  checkName(input.name);
  return db.transaction((tx) => {
    assertHandleFree(tx, input.handle);
    const id = newId();
    tx.insert(users)
      .values({ id, handle: input.handle, name: input.name, kind: "agent", isAdmin: false })
      .run();
    recordAudit(tx, audit, () => ({
      action: "agent.created",
      projectId: null,
      target: userTarget(tx, id),
      details: { name: input.name },
    }));
    return getAgent(tx, id);
  });
}

/**
 * Nur der Name ist änderbar. Der Handle bleibt, weil @Erwähnungen in Kommentaren und die Ersteller-Suche ihn
 * verwenden. Derselbe Name ändert nichts und schreibt kein `agent.renamed`.
 */
export function renameAgent(db: Conn, id: string, name: string, audit?: AuditContext): Agent {
  checkName(name);
  return db.transaction((tx) => {
    const agent = getAgent(tx, id);
    if (agent.name === name) return agent;
    tx.update(users).set({ name }).where(eq(users.id, id)).run();
    recordAudit(tx, audit, () => ({
      action: "agent.renamed",
      projectId: null,
      target: userTarget(tx, id),
      details: { from: agent.name, to: name },
    }));
    return getAgent(tx, id);
  });
}

// ---------------------------------------------------------------- Konten (Menschen, ADR 0017)

/** Ein Mensch in der Kontoverwaltung; `disabledAt` ist gesetzt, solange er deaktiviert ist. */
export type Account = Pick<User, "id" | "handle" | "name" | "isAdmin"> & {
  disabledAt: Date | null;
  createdAt: Date;
  /** Jüngste Nutzung einer Session (`last_seen_at`) oder eines Tokens (`last_used_at`); `null` ohne beides. */
  lastActiveAt: Date | null;
  /** Der offene Reset-Link (höchstens einer, #201), nie sein Token; `null` ohne. */
  resetLink: { expiresAt: Date } | null;
};

function selectAccounts(db: Conn, now: Date) {
  return db
    .select({
      id: users.id,
      handle: users.handle,
      name: users.name,
      isAdmin: users.isAdmin,
      disabledAt: users.disabledAt,
      createdAt: users.createdAt,
      // `users.id` ausgeschrieben wie in `listUsers`; `max` als Aggregat überspringt NULL (unbenutzte Tokens).
      lastActiveAt: sql<number | null>`(SELECT max(v) FROM (
        SELECT s.last_seen_at AS v FROM sessions s WHERE s.user_id = users.id
        UNION ALL SELECT t.last_used_at FROM api_tokens t WHERE t.user_id = users.id))`,
      // Offen heißt: nicht benutzt, nicht widerrufen, nicht abgelaufen; `min`, falls doch zwei offen wären.
      resetExpiresAt: sql<number | null>`(SELECT min(l.expires_at) FROM account_links l
        WHERE l.kind = 'reset' AND l.user_id = users.id AND l.used_at IS NULL AND l.revoked_at IS NULL
        AND l.expires_at > ${now.getTime()})`,
    })
    .from(users)
    .$dynamic();
}

const toAccount = ({
  lastActiveAt,
  resetExpiresAt,
  ...row
}: Omit<Account, "lastActiveAt" | "resetLink"> & {
  lastActiveAt: number | null;
  resetExpiresAt: number | null;
}): Account => ({
  ...row,
  lastActiveAt: lastActiveAt === null ? null : new Date(lastActiveAt),
  resetLink: resetExpiresAt === null ? null : { expiresAt: new Date(resetExpiresAt) },
});

/** Mensch per ID; Unbekannte und Agenten ergeben `not_found` (ein Agent ist nie Ziel einer Konten-Route). */
export function getHuman(db: Conn, id: string, now = new Date()): Account {
  const row = selectAccounts(db, now)
    .where(and(eq(users.id, id), eq(users.kind, "human")))
    .get();
  if (!row) throw new DomainError("not_found", "Konto nicht gefunden");
  return toAccount(row);
}

/** Alle Menschen, auch deaktivierte, nach Handle. */
export function listAccounts(db: Conn, now = new Date()): Account[] {
  return selectAccounts(db, now)
    .where(eq(users.kind, "human"))
    .orderBy(asc(users.handle))
    .all()
    .map(toAccount);
}

/**
 * Widerruft die offenen Reset-Links eines Kontos (ADR 0017); benutzte, widerrufene und abgelaufene bleiben, wie sie sind.
 * Für eine laufende Transaktion (neuer Link, Deaktivieren). Liefert die Zahl der widerrufenen Links.
 */
export function revokeResetLinks(tx: Conn, userId: string, now = new Date()): number {
  return tx
    .update(accountLinks)
    .set({ revokedAt: now })
    .where(
      and(
        eq(accountLinks.kind, "reset"),
        eq(accountLinks.userId, userId),
        isNull(accountLinks.usedAt),
        isNull(accountLinks.revokedAt),
        gt(accountLinks.expiresAt, now),
      ),
    )
    .run().changes;
}

/** Ziel einer Verwaltungsfunktion: gibt es den Benutzer mit dieser Art? Sonst `not_found`. */
function getTarget(db: Conn, id: string, kind: UserKind) {
  const user = db
    .select({
      id: users.id,
      name: users.name,
      isAdmin: users.isAdmin,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(and(eq(users.id, id), eq(users.kind, kind)))
    .get();
  if (!user) {
    throw new DomainError(
      "not_found",
      kind === "agent" ? "Agent nicht gefunden" : "Konto nicht gefunden",
    );
  }
  return user;
}

/** Selbständerungssperre (ADR 0017): Niemand deaktiviert oder stuft sich selbst herab. */
function assertNotSelf(id: string, actingUserId: string | null, message: string) {
  if (actingUserId === id) throw new DomainError("conflict", message, "self_change");
}

/**
 * Zählung des letzten Admins (ADR 0017), in der Transaktion **nach** der Änderung: Bleibt kein aktiver Mensch mit
 * Admin-Recht und Passwort, wirft sie, und die Transaktion rollt zurück. Transaktionen laufen auf der einen Verbindung
 * hintereinander, zwei gleichzeitige Änderungen sehen also nie beide den alten Stand.
 */
function assertAdminLeft(tx: Conn) {
  const left = tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.kind, "human"),
        eq(users.isAdmin, true),
        isNull(users.disabledAt),
        isNotNull(users.passwordHash),
      ),
    )
    .limit(1)
    .get();
  if (!left) {
    throw new DomainError("conflict", "Danach gäbe es keinen aktiven Admin mehr", "last_admin");
  }
}

/**
 * Deaktiviert einen Menschen oder Agenten oder aktiviert ihn wieder (ADR 0008, ADR 0017); `kind` ist die Art, die die
 * Route erwartet, jede andere ergibt `not_found`. Deaktivieren löscht alle Sessions (sonst gälten sie nach dem
 * Aktivieren wieder) und widerruft offene Reset-Links und die aktiven Gast-Links eines Menschen (ADR 0019, mit
 * `actingUserId` als `revoked_by`; Aktivieren belebt beides nicht); Tokens ruhen nur und gelten nach
 * dem Aktivieren wieder, sofern nicht widerrufen oder abgelaufen. Doppeltes Deaktivieren oder Aktivieren ändert nichts. Für Menschen gilt beim Deaktivieren zuerst die
 * Selbständerungssperre (`actingUserId`, `null` beim Admin-Token), dann die Zählung des letzten Admins.
 *
 * Alles in einer Transaktion. Mit Kontext `user.disabled` bzw. `user.enabled` mit `kind`, nur bei einem Zustandswechsel;
 * Agenten schreiben dieselben Aktionen. Je widerrufenem Gast-Link steht davor eine Zeile `share_link.revoked`.
 */
export function setUserDisabled(
  db: Conn,
  id: string,
  kind: UserKind,
  disabled: boolean,
  actingUserId: string | null = null,
  audit?: AuditContext,
) {
  db.transaction((tx) => {
    const target = getTarget(tx, id, kind);
    if (kind === "human" && disabled) {
      assertNotSelf(id, actingUserId, "Das eigene Konto lässt sich nicht deaktivieren");
    }
    if (disabled === (target.disabledAt !== null)) return;
    tx.update(users)
      .set({ disabledAt: disabled ? new Date() : null })
      .where(eq(users.id, id))
      .run();
    if (!disabled) {
      recordAudit(tx, audit, () => ({
        action: "user.enabled",
        projectId: null,
        target: userTarget(tx, id),
        details: { kind },
      }));
      return;
    }
    const now = new Date();
    const endedSessions = tx.delete(sessions).where(eq(sessions.userId, id)).run().changes;
    const revokedLinks = revokeResetLinks(tx, id, now);
    // Gast-Links widerrufen endgültig (ADR 0019): Aktivieren brächte sonst alte öffentliche Zugänge zurück.
    const revokedShareLinks =
      kind === "human" ? revokeShareLinksOf(tx, id, actingUserId, now, audit) : 0;
    if (kind === "human" && target.isAdmin) assertAdminLeft(tx);
    recordAudit(tx, audit, () => ({
      action: "user.disabled",
      projectId: null,
      target: userTarget(tx, id),
      details: { kind, endedSessions, revokedLinks, revokedShareLinks },
    }));
  });
}

/**
 * Admin-Recht eines Menschen setzen oder entziehen; Agenten ergeben `not_found`, es gibt also nie einen Agenten als
 * Admin. Herabstufen prüft zuerst die Selbständerungssperre (`actingUserId`, `null` beim Admin-Token), dann die
 * Zählung des letzten Admins. Nimmt eine Verbindung oder Transaktion (`PATCH /accounts/{id}`, `updateAccount`).
 */
export function setUserAdmin(
  db: Conn,
  id: string,
  isAdmin: boolean,
  actingUserId: string | null = null,
  audit?: AuditContext,
) {
  db.transaction((tx) => {
    const target = getTarget(tx, id, "human");
    if (!isAdmin)
      assertNotSelf(id, actingUserId, "Das eigene Admin-Recht lässt sich nicht entziehen");
    if (target.isAdmin === isAdmin) return;
    tx.update(users).set({ isAdmin }).where(eq(users.id, id)).run();
    if (!isAdmin) assertAdminLeft(tx);
    recordAudit(tx, audit, () => ({
      action: isAdmin ? "user.admin_granted" : "user.admin_revoked",
      projectId: null,
      target: userTarget(tx, id),
      details: {},
    }));
  });
}

/**
 * Name eines Menschen ändern (Admin für jeden, jeder Mensch für sich); der Handle bleibt fest. Derselbe Name ändert
 * nichts und schreibt kein `user.renamed`.
 */
export function renameUser(db: Conn, id: string, name: string, audit?: AuditContext) {
  checkName(name);
  db.transaction((tx) => {
    const target = getTarget(tx, id, "human");
    if (target.name === name) return;
    tx.update(users).set({ name }).where(eq(users.id, id)).run();
    recordAudit(tx, audit, () => ({
      action: "user.renamed",
      projectId: null,
      target: userTarget(tx, id),
      details: { from: target.name, to: name },
    }));
  });
}

/**
 * `PATCH /accounts/{id}`: Name und Admin-Recht in **einer** Transaktion. Scheitert eine Prüfung (`self_change`,
 * `last_admin`), bleibt auch der Name unverändert. Liefert das Konto danach. Mit Kontext je geändertem Feld eine Zeile
 * (`user.renamed`, `user.admin_granted` bzw. `user.admin_revoked`).
 */
export function updateAccount(
  db: Conn,
  id: string,
  input: { name?: string; isAdmin?: boolean },
  actingUserId: string | null = null,
  audit?: AuditContext,
): Account {
  return db.transaction((tx) => {
    getTarget(tx, id, "human");
    if (input.name !== undefined) renameUser(tx, id, input.name, audit);
    if (input.isAdmin !== undefined) setUserAdmin(tx, id, input.isAdmin, actingUserId, audit);
    return getHuman(tx, id);
  });
}
