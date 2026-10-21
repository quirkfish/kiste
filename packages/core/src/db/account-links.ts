// Einmalige Links für Konten (F-71, ADR 0017): Einladungen ausstellen, auflisten, widerrufen, nachschlagen und annehmen.
// Der Reset-Zweig (`kind = reset`) kommt mit #201; bis dahin gilt eine solche Zeile beim Nachschlagen und Annehmen als
// ungültig. Das Token gibt es im Klartext genau einmal, in der Rückgabe des Ausstellens; gespeichert ist sein SHA-256.
import { timingSafeEqual } from "node:crypto";
// Argon2id wie bei Setup und Passwortwechsel (`users.ts`).
import { hash } from "@node-rs/argon2";
import { and, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import {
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
} from "../index.ts";
import { hashSecret, newSecret } from "../secrets.ts";
import { getProject } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { setMember } from "./members.ts";
import { accountLinks, projects, users } from "./schema.ts";
import {
  assertHandleFree,
  checkHandle,
  checkNewPassword,
  setupRequired,
  type User,
  type UserRef,
  userRefLookup,
} from "./users.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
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
 * Unbekannte oder doppelte Projekte und unzulässige Werte sind `invalid`. Räumt dabei lange abgelaufene Links weg.
 */
export function createInvitation(
  db: Conn,
  input: InvitationInput,
  now = new Date(),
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
    tx.delete(accountLinks)
      .where(lt(accountLinks.expiresAt, new Date(now.getTime() - CLEANUP_AFTER_MS)))
      .run();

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
 * Widerruft eine Einladung; idempotent wie `revokeApiToken`. Ein benutzter Link bleibt benutzt. Eine unbekannte ID
 * oder ein Reset-Link ergibt `not_found`.
 */
export function revokeInvitation(db: Conn, id: string, now = new Date()): Invitation {
  return db.transaction((tx) => {
    const where = and(eq(accountLinks.id, id), eq(accountLinks.kind, "invite"));
    const row = tx.select().from(accountLinks).where(where).get();
    if (!row) throw new DomainError("not_found", "Einladung nicht gefunden");
    if (row.usedAt || row.revokedAt) return toInvitations(tx, [row], now)[0] as Invitation;
    const updated = tx.update(accountLinks).set({ revokedAt: now }).where(where).returning().get();
    return toInvitations(tx, [updated], now)[0] as Invitation;
  });
}

/**
 * Der Link zu einem Token, wenn er gerade eingelöst werden kann, sonst `link_invalid`. Gesucht wird über den
 * Unique-Index, der Treffer in konstanter Zeit bestätigt. Eine Einladung gilt nur, wenn es schon einen Menschen gibt.
 */
function pendingLink(db: Conn, token: string, now: Date): LinkRow {
  const hashed = hashSecret(token);
  const row = db.select().from(accountLinks).where(eq(accountLinks.tokenSha256, hashed)).get();
  if (!row || !timingSafeEqual(Buffer.from(row.tokenSha256, "hex"), Buffer.from(hashed, "hex"))) {
    throw linkInvalid();
  }
  // Der Reset-Zweig kommt mit #201.
  if (row.kind !== "invite" || accountLinkStatus(row, now) !== "pending" || setupRequired(db)) {
    throw linkInvalid();
  }
  return row;
}

export type AccountLinkLookup = {
  kind: "invite";
  expiresAt: Date;
  suggestedName: string | null;
  /** Handle und Name des Ausstellers; `null` beim Admin-Token. */
  invitedBy: { handle: string; name: string } | null;
};

/**
 * Was die Seite des Links braucht, ohne etwas zu verbrauchen: Art, Ablauf, Namensvorschlag, Aussteller. Nie Notiz,
 * Projekte oder Rolle: Ein geleakter Link soll nichts über die Projekte verraten. Sonst `link_invalid`.
 */
export function lookupAccountLink(db: Conn, token: string, now = new Date()): AccountLinkLookup {
  const link = pendingLink(db, token, now);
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

/**
 * Nimmt eine Einladung an und legt den Menschen an (`kind human`, nie Admin) samt Mitgliedschaften; Session und Cookie
 * macht die Route. Reihenfolge billig vor teuer: Link, Pflichtfelder, Handle und Passwortlänge, erst dann Argon2, und
 * zuletzt eine synchrone Transaktion mit dem Claim (alle Bedingungen im `WHERE`, so verliert der Zweite zweier
 * gleichzeitiger Annahmen). Wirft etwas, rollt alles zurück und der Link bleibt gültig: Eine Handle-Kollision verbrennt
 * die Einladung nicht.
 */
export async function redeemAccountLink(
  db: Conn,
  input: RedeemInput,
  now = new Date(),
): Promise<User> {
  const link = pendingLink(db, input.token, now);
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
    const claimed = tx
      .update(accountLinks)
      .set({ usedAt: now })
      .where(
        and(
          eq(accountLinks.id, link.id),
          isNull(accountLinks.usedAt),
          isNull(accountLinks.revokedAt),
          gt(accountLinks.expiresAt, now),
        ),
      )
      .returning()
      .get();
    if (!claimed) throw linkInvalid();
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
    for (const { projectId, role } of claimed.memberships) {
      // Ein Projekt, das es nicht mehr gibt, wird übersprungen (heute unmöglich: Projekte werden nur archiviert).
      if (!tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get()) {
        continue;
      }
      setMember(tx, { projectId, userId: user.id, role });
    }
    tx.update(accountLinks).set({ usedBy: user.id }).where(eq(accountLinks.id, link.id)).run();
    return {
      id: user.id,
      handle: user.handle,
      name: user.name,
      kind: user.kind,
      isAdmin: user.isAdmin,
    };
  });
}
