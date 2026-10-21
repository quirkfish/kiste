// Einmalige Links für Konten (F-71, ADR 0017): Einladungen ausstellen, auflisten, widerrufen; Passwort-Reset-Links
// ausstellen (#201); beide nachschlagen und annehmen. Das Token gibt es im Klartext genau einmal, in der Rückgabe des
// Ausstellens; gespeichert ist sein SHA-256.
import { timingSafeEqual } from "node:crypto";
// Argon2id wie bei Setup und Passwortwechsel (`users.ts`).
import { hash } from "@node-rs/argon2";
import { and, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import {
  type AccountLinkKind,
  AUDIT_MEMBERSHIPS_MAX,
  type AuditContext,
  type AuditTarget,
  DomainError,
  INVITATION_DAYS,
  INVITATION_DEFAULT_DAYS,
  INVITATION_MEMBERSHIPS_MAX,
  INVITATION_NOTE_MAX_LENGTH,
  INVITATION_PREFIX,
  NAME_MAX_LENGTH,
  newId,
  PROJECT_ROLES,
  type ProjectRole,
  RESET_DEFAULT_HOURS,
  RESET_HOURS_MAX,
  RESET_HOURS_MIN,
  RESET_PREFIX,
} from "../index.ts";
import { hashSecret, newSecret } from "../secrets.ts";
import { recordAudit, userTarget } from "./audit.ts";
import { getProject } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { setMember } from "./members.ts";
import { accountLinks, apiTokens, projects, sessions, users } from "./schema.ts";
import {
  assertHandleFree,
  checkHandle,
  checkNewPassword,
  getHuman,
  revokeResetLinks,
  setupRequired,
  type User,
  type UserRef,
  userRefLookup,
} from "./users.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Ausstellen räumt Zeilen weg, die seit mehr als so vielen Tagen abgelaufen sind (Muster der Sessions, kein Job). */
const CLEANUP_AFTER_MS = 30 * DAY_MS;

/** Abgeleitet, nie gespeichert; geprüft in dieser Reihenfolge. */
export type AccountLinkStatus = "used" | "revoked" | "expired" | "pending";

type LinkRow = typeof accountLinks.$inferSelect;

export function accountLinkStatus(
  link: Pick<LinkRow, "usedAt" | "revokedAt" | "expiresAt">,
  now = new Date(),
): AccountLinkStatus {
  if (link.usedAt) return "used";
  if (link.revokedAt) return "revoked";
  if (link.expiresAt <= now) return "expired";
  return "pending";
}

/** Eine Einladung für die Admin-Liste: nie Token oder Hash. */
export type Invitation = {
  id: string;
  status: AccountLinkStatus;
  note: string;
  suggestedName: string | null;
  memberships: { project: { id: string; slug: string; name: string }; role: ProjectRole }[];
  /** `null` beim Admin-Token. */
  createdBy: UserRef | null;
  /** Wer die Einladung angenommen hat. */
  usedBy: UserRef | null;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export type InvitationInput = {
  /** Aussteller; `null` beim Admin-Token. */
  createdBy: string | null;
  note?: string;
  suggestedName?: string | null;
  /** Eine aus `INVITATION_DAYS`, Standard `INVITATION_DEFAULT_DAYS`. */
  expiresInDays?: number;
  /** Projekt als ID oder Slug; jedes Projekt höchstens einmal, archivierte zählen. */
  memberships?: { project: string; role: ProjectRole }[];
};

/** Die eine Meldung für jeden ungültigen Link: unbekannt, benutzt, abgelaufen oder widerrufen (kein Orakel). */
const linkInvalid = () =>
  new DomainError(
    "not_found",
    "Der Link ist ungültig, abgelaufen oder schon benutzt; bitte einen neuen anfordern",
    "link_invalid",
  );

/** Eine Einladung als Ziel im Audit-Log; sie hat nichts Lesbares außer ihrer ID (das Token nie). */
const invitationTarget = (id: string): AuditTarget => ({ type: "invitation", id, ref: id });

/** Löscht Links, die seit mehr als 30 Tagen abgelaufen sind; läuft beim Ausstellen jeder Art mit. */
function cleanUpLinks(tx: Conn, now: Date) {
  tx.delete(accountLinks)
    .where(lt(accountLinks.expiresAt, new Date(now.getTime() - CLEANUP_AFTER_MS)))
    .run();
}

/** Projekt-ID zu ID oder Slug; ein unbekanntes Projekt ist eine ungültige Eingabe (wie bei Tokens). */
function resolveProject(db: Conn, idOrSlug: string): string {
  try {
    return getProject(db, idOrSlug).id;
  } catch (err) {
    if (err instanceof DomainError && err.code === "not_found") {
      throw new DomainError("invalid", `Unbekanntes Projekt „${idOrSlug}“`);
    }
    throw err;
  }
}

function toInvitations(db: Conn, rows: LinkRow[], now: Date): Invitation[] {
  const user = userRefLookup(
    db,
    rows.flatMap((r) => [r.createdBy, r.usedBy]),
  );
  const projectIds = [...new Set(rows.flatMap((r) => r.memberships.map((m) => m.projectId)))];
  const projectById = new Map(
    (projectIds.length === 0
      ? []
      : db
          .select({ id: projects.id, slug: projects.slug, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, projectIds))
          .all()
    ).map((p) => [p.id, p]),
  );
  return rows.map((row) => ({
    id: row.id,
    status: accountLinkStatus(row, now),
    note: row.note,
    suggestedName: row.suggestedName,
    // Ein Projekt, das es nicht mehr gibt, fehlt (heute unmöglich: Projekte werden nur archiviert).
    memberships: row.memberships.flatMap(({ projectId, role }) => {
      const project = projectById.get(projectId);
      return project ? [{ project, role }] : [];
    }),
    createdBy: user(row.createdBy),
    usedBy: user(row.usedBy),
    expiresAt: row.expiresAt,
    usedAt: row.usedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  }));
}

/**
 * Stellt eine Einladung aus und liefert das Token (`inv_` plus 43 Zeichen) im Klartext, das einzige Mal. Solange es
 * keinen Menschen gibt, `conflict` `setup_required`: Die Annahme legte sonst den ersten Menschen ohne Admin-Recht an.
 * Unbekannte oder doppelte Projekte und unzulässige Werte sind `invalid`. Räumt dabei lange abgelaufene Links weg. Mit
 * Kontext `invitation.created` (nie Token, Notiz oder Name).
 */
export function createInvitation(
  db: Conn,
  input: InvitationInput,
  now = new Date(),
  audit?: AuditContext,
): { token: string; invitation: Invitation } {
  const note = input.note ?? "";
  if (note.length > INVITATION_NOTE_MAX_LENGTH) {
    throw new DomainError(
      "invalid",
      `Die Notiz darf höchstens ${INVITATION_NOTE_MAX_LENGTH} Zeichen haben`,
    );
  }
  const suggestedName = input.suggestedName?.trim() || null;
  if (suggestedName && suggestedName.length > NAME_MAX_LENGTH) {
    throw new DomainError("invalid", `Der Name darf höchstens ${NAME_MAX_LENGTH} Zeichen haben`);
  }
  const days = input.expiresInDays ?? INVITATION_DEFAULT_DAYS;
  if (!(INVITATION_DAYS as readonly number[]).includes(days)) {
    throw new DomainError("invalid", `Laufzeit: ${INVITATION_DAYS.join(", ")} Tage`);
  }
  const requested = input.memberships ?? [];
  if (requested.length > INVITATION_MEMBERSHIPS_MAX) {
    throw new DomainError(
      "invalid",
      `Höchstens ${INVITATION_MEMBERSHIPS_MAX} Mitgliedschaften je Einladung`,
    );
  }
  for (const { role } of requested) {
    if (!PROJECT_ROLES.includes(role))
      throw new DomainError("invalid", `Ungültige Rolle „${role}“`);
  }

  return db.transaction((tx) => {
    if (setupRequired(tx)) {
      throw new DomainError(
        "conflict",
        "Erst die Ersteinrichtung abschließen, dann einladen",
        "setup_required",
      );
    }
    const memberships = requested.map(({ project, role }) => ({
      projectId: resolveProject(tx, project),
      role,
    }));
    const seen = new Set<string>();
    for (const { projectId } of memberships) {
      if (seen.has(projectId)) {
        throw new DomainError("invalid", "Jedes Projekt höchstens einmal");
      }
      seen.add(projectId);
    }
    cleanUpLinks(tx, now);

    const token = newSecret(INVITATION_PREFIX);
    const row = tx
      .insert(accountLinks)
      .values({
        id: newId(),
        kind: "invite",
        tokenSha256: hashSecret(token),
        createdBy: input.createdBy,
        note,
        suggestedName,
        memberships,
        expiresAt: new Date(now.getTime() + days * DAY_MS),
        createdAt: now,
      })
      .returning()
      .get();
    recordAudit(tx, audit, () => ({
      action: "invitation.created",
      projectId: null,
      target: invitationTarget(row.id),
      details: {
        expiresAt: row.expiresAt.toISOString(),
        memberships: memberships.slice(0, AUDIT_MEMBERSHIPS_MAX),
        membershipsCount: memberships.length,
      },
    }));
    return { token, invitation: toInvitations(tx, [row], now)[0] as Invitation };
  });
}

/** Alle Einladungen (nicht die Reset-Links), neueste zuerst, mit abgeleitetem Status. */
export function listInvitations(db: Conn, now = new Date()): Invitation[] {
  const rows = db
    .select()
    .from(accountLinks)
    .where(eq(accountLinks.kind, "invite"))
    .orderBy(desc(accountLinks.id))
    .all();
  return toInvitations(db, rows, now);
}

/**
 * Widerruft eine offene Einladung; idempotent wie `revokeApiToken`. Eine benutzte, widerrufene oder abgelaufene bleibt,
 * wie sie ist (nur eine offene ändert sich, und nur dann schreibt der Kontext `invitation.revoked`). Eine unbekannte ID
 * oder ein Reset-Link ergibt `not_found`.
 */
export function revokeInvitation(
  db: Conn,
  id: string,
  now = new Date(),
  audit?: AuditContext,
): Invitation {
  return db.transaction((tx) => {
    const where = and(eq(accountLinks.id, id), eq(accountLinks.kind, "invite"));
    const row = tx.select().from(accountLinks).where(where).get();
    if (!row) throw new DomainError("not_found", "Einladung nicht gefunden");
    if (accountLinkStatus(row, now) !== "pending") {
      return toInvitations(tx, [row], now)[0] as Invitation;
    }
    const updated = tx.update(accountLinks).set({ revokedAt: now }).where(where).returning().get();
    recordAudit(tx, audit, () => ({
      action: "invitation.revoked",
      projectId: null,
      target: invitationTarget(id),
      details: {},
    }));
    return toInvitations(tx, [updated], now)[0] as Invitation;
  });
}

export type PasswordResetInput = {
  /** Das Konto; nur ein Mensch. */
  userId: string;
  /** Aussteller; `null` beim Admin-Token. */
  createdBy: string | null;
  /** Alle nicht widerrufenen persönlichen Tokens des Kontos sofort widerrufen; Standard aus. */
  revokeTokens?: boolean;
  /** Ganze Stunden von `RESET_HOURS_MIN` bis `RESET_HOURS_MAX`, Standard `RESET_DEFAULT_HOURS`. */
  expiresInHours?: number;
};

export type PasswordResetCreated = {
  id: string;
  /** Das Token (`rst_` plus 43 Zeichen) im Klartext, nur hier. */
  token: string;
  expiresAt: Date;
  /** Zahl der dabei widerrufenen Tokens; schon widerrufene zählen nicht. */
  revokedTokens: number;
  /** Zahl der dabei widerrufenen offenen Reset-Links (höchstens einer). */
  supersededLinks: number;
};

/**
 * Stellt einen Passwort-Reset-Link für einen Menschen aus (ADR 0017), alles in einer Transaktion: Agent und Unbekannte
 * `not_found`, ein deaktiviertes Konto `conflict` `account_disabled`. Ein offener Reset-Link des Kontos wird widerrufen,
 * es ist also höchstens einer offen. Mit `revokeTokens` gelten die persönlichen Tokens schon ab jetzt nicht mehr (und
 * damit auch ihre vorsignierten URLs); Sessions enden erst beim Einlösen (bewusste Lücke, ADR 0017). Mit Kontext
 * `reset.issued` (nie Token oder Link).
 */
export function createPasswordReset(
  db: Conn,
  input: PasswordResetInput,
  now = new Date(),
  audit?: AuditContext,
): PasswordResetCreated {
  const hours = input.expiresInHours ?? RESET_DEFAULT_HOURS;
  if (!Number.isInteger(hours) || hours < RESET_HOURS_MIN || hours > RESET_HOURS_MAX) {
    throw new DomainError(
      "invalid",
      `Laufzeit: ${RESET_HOURS_MIN} bis ${RESET_HOURS_MAX} ganze Stunden`,
    );
  }
  return db.transaction((tx) => {
    const account = getHuman(tx, input.userId, now);
    if (account.disabledAt) {
      throw new DomainError(
        "conflict",
        "Das Konto ist deaktiviert; erst aktivieren, dann einen Reset-Link ausstellen",
        "account_disabled",
      );
    }
    const supersededLinks = revokeResetLinks(tx, account.id, now);
    const revokedTokens = input.revokeTokens
      ? tx
          .update(apiTokens)
          .set({ revokedAt: now })
          .where(and(eq(apiTokens.userId, account.id), isNull(apiTokens.revokedAt)))
          .run().changes
      : 0;
    cleanUpLinks(tx, now);

    const token = newSecret(RESET_PREFIX);
    const row = tx
      .insert(accountLinks)
      .values({
        id: newId(),
        kind: "reset",
        tokenSha256: hashSecret(token),
        userId: account.id,
        createdBy: input.createdBy,
        expiresAt: new Date(now.getTime() + hours * HOUR_MS),
        createdAt: now,
      })
      .returning()
      .get();
    recordAudit(tx, audit, () => ({
      action: "reset.issued",
      projectId: null,
      target: userTarget(tx, account.id),
      details: {
        linkId: row.id,
        expiresAt: row.expiresAt.toISOString(),
        revokeTokens: !!input.revokeTokens,
        revokedTokens,
        supersededLinks,
      },
    }));
    return { id: row.id, token, expiresAt: row.expiresAt, revokedTokens, supersededLinks };
  });
}

/**
 * Der Link zu einem Token, wenn er gerade eingelöst werden kann, sonst `link_invalid`. Gesucht wird über den
 * Unique-Index, der Treffer in konstanter Zeit bestätigt. Eine Einladung gilt nur, wenn es schon einen Menschen gibt;
 * ein Reset-Link nur, solange sein Konto ein aktiver Mensch ist. Liefert beim Reset das Konto mit.
 */
function pendingLink(
  db: Conn,
  token: string,
  now: Date,
): { link: LinkRow; account: { id: string; handle: string; name: string } | null } {
  const hashed = hashSecret(token);
  const row = db.select().from(accountLinks).where(eq(accountLinks.tokenSha256, hashed)).get();
  if (!row || !timingSafeEqual(Buffer.from(row.tokenSha256, "hex"), Buffer.from(hashed, "hex"))) {
    throw linkInvalid();
  }
  if (accountLinkStatus(row, now) !== "pending") throw linkInvalid();
  if (row.kind === "invite") {
    if (setupRequired(db)) throw linkInvalid();
    return { link: row, account: null };
  }
  const account = activeHuman(db, row.userId);
  if (!account) throw linkInvalid();
  return { link: row, account };
}

/** Handle und Name eines aktiven Menschen oder `undefined` (unbekannt, Agent, deaktiviert). */
function activeHuman(db: Conn, userId: string | null) {
  if (!userId) return undefined;
  return db
    .select({ id: users.id, handle: users.handle, name: users.name })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.kind, "human"), isNull(users.disabledAt)))
    .get();
}

export type AccountLinkLookup =
  | {
      kind: "invite";
      expiresAt: Date;
      suggestedName: string | null;
      /** Handle und Name des Ausstellers; `null` beim Admin-Token. */
      invitedBy: { handle: string; name: string } | null;
    }
  | {
      kind: "reset";
      expiresAt: Date;
      /** Das Konto, dessen Passwort der Link neu setzt. */
      account: { handle: string; name: string };
    };

/**
 * Was die Seite des Links braucht, ohne etwas zu verbrauchen: Art und Ablauf; bei einer Einladung Namensvorschlag und
 * Aussteller, beim Reset Handle und Name des Kontos. Nie Notiz, Projekte oder Rolle: Ein geleakter Link soll nichts über
 * die Projekte verraten. Sonst `link_invalid`.
 */
export function lookupAccountLink(db: Conn, token: string, now = new Date()): AccountLinkLookup {
  const { link, account } = pendingLink(db, token, now);
  if (account) {
    return {
      kind: "reset",
      expiresAt: link.expiresAt,
      account: { handle: account.handle, name: account.name },
    };
  }
  const issuer = link.createdBy
    ? db
        .select({ handle: users.handle, name: users.name })
        .from(users)
        .where(eq(users.id, link.createdBy))
        .get()
    : undefined;
  return {
    kind: "invite",
    expiresAt: link.expiresAt,
    suggestedName: link.suggestedName,
    invitedBy: issuer ?? null,
  };
}

export type RedeemInput = { token: string; password: string; handle?: string; name?: string };

export type RedeemResult = {
  kind: AccountLinkKind;
  /** Das neue Konto (Einladung) oder das Konto des Reset-Links. */
  user: User;
  /** Nur beim Reset: Zahl der beendeten Sessions des Kontos. */
  endedSessions: number;
};

/**
 * Löst einen Link ein; Session und Cookie macht die Route. Reihenfolge billig vor teuer: Link, Pflichtfelder, Handle und
 * Passwortlänge, erst dann Argon2, und zuletzt eine synchrone Transaktion mit dem Claim (alle Bedingungen im `WHERE`,
 * so verliert der Zweite zweier gleichzeitiger Annahmen). Wirft etwas, rollt alles zurück und der Link bleibt gültig:
 * Eine Handle-Kollision verbrennt die Einladung nicht.
 *
 * - Einladung: legt den Menschen an (`kind human`, nie Admin) samt Mitgliedschaften; `handle` und `name` Pflicht.
 * - Reset: setzt das Passwort des Kontos neu und beendet alle seine Sessions; `handle` oder `name` im Body sind
 *   `invalid` (geprüft nach dem Token, also kein Orakel). Ist das Konto beim Claim deaktiviert, `link_invalid`.
 *
 * `auditFor` baut den Kontext aus dem handelnden Konto (das neue bzw. zurückgesetzte, ADR 0018), das erst in der
 * Transaktion feststeht. Die Einladung schreibt `user.created`, `invitation.redeemed` und je Mitgliedschaft
 * `member.added`, der Reset `reset.redeemed`; alles in der Transaktion, also bei einem Fehler keine Zeile.
 */
export async function redeemAccountLink(
  db: Conn,
  input: RedeemInput,
  now = new Date(),
  auditFor?: (userId: string) => AuditContext,
): Promise<RedeemResult> {
  const { link, account } = pendingLink(db, input.token, now);
  return account
    ? redeemReset(db, link, input, now, auditFor)
    : redeemInvitation(db, link, input, now, auditFor);
}

/** Der Claim: setzt `used_at` nur, wenn der Link in diesem Moment noch offen ist; sonst `link_invalid`. */
function claim(tx: Conn, linkId: string, now: Date): LinkRow {
  const claimed = tx
    .update(accountLinks)
    .set({ usedAt: now })
    .where(
      and(
        eq(accountLinks.id, linkId),
        isNull(accountLinks.usedAt),
        isNull(accountLinks.revokedAt),
        gt(accountLinks.expiresAt, now),
      ),
    )
    .returning()
    .get();
  if (!claimed) throw linkInvalid();
  return claimed;
}

async function redeemInvitation(
  db: Conn,
  link: LinkRow,
  input: RedeemInput,
  now: Date,
  auditFor?: (userId: string) => AuditContext,
): Promise<RedeemResult> {
  const handle = input.handle;
  const name = input.name?.trim();
  if (!handle || !name) {
    throw new DomainError("invalid", "Für eine Einladung braucht es Handle und Name");
  }
  checkHandle(handle);
  assertHandleFree(db, handle);
  checkNewPassword(input.password);
  const passwordHash = await hash(input.password);

  return db.transaction((tx) => {
    // Zweite Sicherung neben dem 409 beim Ausstellen: Der erste Mensch entsteht nur über den Setup.
    if (setupRequired(tx)) throw linkInvalid();
    const claimed = claim(tx, link.id, now);
    assertHandleFree(tx, handle);
    const user = tx
      .insert(users)
      .values({
        id: newId(),
        handle,
        name,
        kind: "human",
        passwordHash,
        isAdmin: false,
        createdAt: now,
      })
      .returning()
      .get();
    // Ein Projekt, das es nicht mehr gibt, wird übersprungen (heute unmöglich: Projekte werden nur archiviert).
    const memberships = claimed.memberships.filter(
      ({ projectId }) =>
        !!tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get(),
    );
    const audit = auditFor?.(user.id);
    recordAudit(tx, audit, () => ({
      action: "user.created",
      projectId: null,
      target: userTarget(tx, user.id),
      details: { invitationId: link.id },
    }));
    recordAudit(tx, audit, () => ({
      action: "invitation.redeemed",
      projectId: null,
      target: invitationTarget(link.id),
      details: { userId: user.id, memberships: memberships.length },
    }));
    for (const { projectId, role } of memberships) {
      setMember(tx, { projectId, userId: user.id, role, invitationId: link.id }, audit);
    }
    tx.update(accountLinks).set({ usedBy: user.id }).where(eq(accountLinks.id, link.id)).run();
    return {
      kind: "invite",
      user: {
        id: user.id,
        handle: user.handle,
        name: user.name,
        kind: user.kind,
        isAdmin: user.isAdmin,
      },
      endedSessions: 0,
    };
  });
}

async function redeemReset(
  db: Conn,
  link: LinkRow,
  input: RedeemInput,
  now: Date,
  auditFor?: (userId: string) => AuditContext,
): Promise<RedeemResult> {
  if (input.handle !== undefined || input.name !== undefined) {
    throw new DomainError(
      "invalid",
      "Ein Reset-Link setzt nur das Passwort; Handle und Name bleiben",
    );
  }
  checkNewPassword(input.password);
  const passwordHash = await hash(input.password);

  return db.transaction((tx) => {
    claim(tx, link.id, now);
    // Prüfung bei der Annahme: Wurde das Konto inzwischen deaktiviert (auch ohne Widerruf), gilt der Link nicht.
    const account = activeHuman(tx, link.userId);
    if (!account) throw linkInvalid();
    const user = tx
      .update(users)
      .set({ passwordHash })
      .where(eq(users.id, account.id))
      .returning()
      .get();
    // Wie `setPassword` ohne `keepSessionToken`: alle Sessions des Kontos enden, die neue legt die Route an.
    const endedSessions = tx.delete(sessions).where(eq(sessions.userId, account.id)).run().changes;
    tx.update(accountLinks).set({ usedBy: account.id }).where(eq(accountLinks.id, link.id)).run();
    // Nicht `setPassword` mit Kontext: eine Änderung, eine Zeile (ADR 0018).
    recordAudit(tx, auditFor?.(account.id), () => ({
      action: "reset.redeemed",
      projectId: null,
      target: userTarget(tx, account.id),
      details: { linkId: link.id, endedSessions },
    }));
    return {
      kind: "reset",
      user: {
        id: user.id,
        handle: user.handle,
        name: user.name,
        kind: user.kind,
        isAdmin: user.isAdmin,
      },
      endedSessions,
    };
  });
}
