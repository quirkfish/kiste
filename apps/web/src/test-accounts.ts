// Konto-Endpunkte des Fake-Servers (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers. Öffentlich (#196,
// #201): Konto-Links nachschlagen und einlösen ohne Anmeldung; unbekannt, benutzt, abgelaufen und widerrufen ergeben
// dieselbe 404 `link_invalid`; ein vergebener oder reservierter Handle lässt den Link gültig; der Reset setzt nur das
// Passwort. Verwaltung (#200, #203): `/accounts…` nur für Admins (sonst 403 `admin_required`), mit der
// Selbständerungssperre (409 `self_change`) und der Zählung des letzten Admins (409 `last_admin`); dazu `PATCH /auth/me`.
// Einladungen und Reset-Links in der Verwaltung (#204): `POST` und `GET /invitations`, `POST /invitations/{id}/revoke` und
// `POST /accounts/{id}/password-reset`, nur für Admins; Token und Link stehen nur in der Antwort des Ausstellens, und der
// ausgestellte Link lässt sich über `/account-links…` einlösen.
import type { Account, Invitation, Project, ProjectRole, User } from "@kiste/api";
import {
  HANDLE_MAX_LENGTH,
  HANDLE_PATTERN,
  INVITATION_DAYS,
  INVITATION_DEFAULT_DAYS,
  INVITATION_NOTE_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PROJECT_ROLES,
  RESERVED_HANDLES,
  RESET_DEFAULT_HOURS,
  RESET_HOURS_MAX,
  RESET_HOURS_MIN,
} from "@kiste/core";

const EXPIRES = "2099-01-01T00:00:00.000Z";
const NOW = "2026-01-01T00:00:00.000Z";

/**
 * Ein Konto des Fakes; `hasPassword: false` ist ein Admin ohne Passwort (etwa vor dem ersten Reset): Er zählt wie beim
 * Server nicht als letzter Admin. `tokenCount` ist die Zahl seiner aktiven persönlichen Tokens (für `revokeTokens`).
 */
export type FakeAccount = Account & { hasPassword?: boolean; tokenCount?: number };

/** Ein Mensch als Konto: aktiv, ohne Admin-Recht, nie aktiv; `id` folgt aus dem Handle (`u-<handle>`, wie `human()`). */
export function account(handle: string, fields: Partial<FakeAccount> = {}): FakeAccount {
  return {
    id: `u-${handle}`,
    handle,
    name: handle.charAt(0).toUpperCase() + handle.slice(1),
    isAdmin: false,
    disabledAt: null,
    createdAt: NOW,
    lastActiveAt: null,
    resetLink: null,
    ...fields,
  };
}

/** Eine offene Einladung ohne Mitgliedschaften, ausgestellt von der angemeldeten Person (`ME`). */
export function invitation(id: string, fields: Partial<Invitation> = {}): Invitation {
  return {
    id,
    status: "pending",
    note: "",
    suggestedName: null,
    memberships: [],
    createdBy: { id: "u1", handle: "rainer", name: "Rainer", kind: "human" },
    usedBy: null,
    expiresAt: EXPIRES,
    usedAt: null,
    revokedAt: null,
    createdAt: NOW,
    ...fields,
  };
}

/** Ein Konto-Link des Fakes; `state` macht ihn ungültig (für den Server sind alle vier Fälle gleich). */
export type FakeLink = { state?: "used" | "expired" | "revoked" } & (
  | {
      kind: "invite";
      suggestedName?: string;
      invitedBy?: { handle: string; name: string } | null;
      /** Die Einladung in `invitations`, die das Einlösen als benutzt markiert. */
      invitationId?: string;
    }
  | { kind: "reset"; account: User }
);

export type AccountsData = {
  /** Links je Klartext-Token. */
  links: Record<string, FakeLink>;
  /** Vergebene Handles (die angemeldete Person, Benutzer, Agenten). */
  takenHandles: string[];
  /** Das Einlösen meldet an: Der Fake ist danach als `user` angemeldet. */
  signIn: (user: User) => void;
  /** Die Konten für `/accounts…` (Menschen); der Fake ändert sie an Ort und Stelle. */
  accounts: FakeAccount[];
  /** Die angemeldete Person, wie der Server sie je Anfrage kennt. */
  me: User;
  /** Ändert die angemeldete Person ab der nächsten Anfrage (eigener Name, eigenes Admin-Recht). */
  updateMe: (fields: Partial<User>) => void;
  /** Einladungen für `/invitations…`, neueste zuerst; der Fake ändert sie an Ort und Stelle. */
  invitations: Invitation[];
  /** Projekte, die eine Einladung nennen darf (per ID oder Slug). */
  projects: Project[];
  /** `KISTE_PUBLIC_URL` des Fakes: Anfang jedes ausgestellten Links. */
  publicUrl: string;
};

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

const INVALID = () => error(404, "link_invalid");

/** Fortlaufende Nummer der ausgestellten Links, je Fake (`inv_Fake0001`, `rst_Fake0002`, …). */
const issued = new WeakMap<AccountsData, number>();
function nextSecret(data: AccountsData, prefix: string) {
  const n = (issued.get(data) ?? 0) + 1;
  issued.set(data, n);
  return `${prefix}Fake${String(n).padStart(4, "0")}`;
}

/** Ein ausgestellter Link wie beim Server: `<KISTE_PUBLIC_URL>/einladung#t=<token>`. */
const linkUrl = (data: AccountsData, token: string) =>
  `${data.publicUrl.replace(/\/$/, "")}/einladung#t=${token}`;

/** `POST /account-links/lookup` und `POST /account-links/redeem`; `undefined` für alle anderen Routen. */
export function accountsApi(
  data: AccountsData,
  route: string,
  body: Record<string, unknown> | undefined,
) {
  if (route !== "POST /account-links/lookup" && route !== "POST /account-links/redeem") {
    return undefined;
  }
  const link = data.links[String(body?.token ?? "")];
  if (!link || link.state) return INVALID();

  if (route === "POST /account-links/lookup") {
    if (link.kind === "reset") {
      const { handle, name } = link.account;
      return Response.json({ kind: "reset", expiresAt: EXPIRES, account: { handle, name } });
    }
    return Response.json({
      kind: "invite",
      expiresAt: EXPIRES,
      ...(link.suggestedName === undefined ? {} : { suggestedName: link.suggestedName }),
      invitedBy: link.invitedBy ?? null,
    });
  }

  // Wie der Server: erst das Passwort (Schema), dann Token, dann Handle.
  const password = String(body?.password ?? "");
  if (password.length < PASSWORD_MIN_LENGTH) return error(422, "password_too_short");
  if (password.length > PASSWORD_MAX_LENGTH) return error(422, "password_too_long");

  if (link.kind === "reset") {
    if (body?.handle !== undefined || body?.name !== undefined) return error(422, "invalid");
    link.state = "used";
    data.signIn(link.account);
    return Response.json(link.account, { status: 200 });
  }

  const handle = String(body?.handle ?? "")
    .trim()
    .toLowerCase();
  const name = String(body?.name ?? "").trim();
  if (!name || !HANDLE_PATTERN.test(handle) || handle.length > HANDLE_MAX_LENGTH) {
    return error(422, "invalid");
  }
  if (RESERVED_HANDLES.includes(handle)) return error(422, "handle_reserved");
  if (data.takenHandles.includes(handle)) return error(409, "handle_taken");
  link.state = "used";
  data.takenHandles.push(handle);
  const user: User = { id: `user-${handle}`, handle, name, kind: "human", isAdmin: false };
  const used = data.invitations.find((i) => i.id === link.invitationId);
  if (used) {
    used.status = "used";
    used.usedAt = NOW;
    used.usedBy = { id: user.id, handle, name, kind: "human" };
  }
  data.signIn(user);
  return Response.json(user, { status: 201 });
}

/** Wie `assertAdminLeft` des Servers: Bleibt ein aktiver Admin mit Passwort? */
const adminLeft = (accounts: FakeAccount[]) =>
  accounts.some((a) => a.isAdmin && a.disabledAt === null && a.hasPassword !== false);

const dto = ({ hasPassword: _, tokenCount: __, ...rest }: FakeAccount) => rest;

/**
 * `GET /accounts`, `PATCH /accounts/{id}`, `POST /accounts/{id}/disable|enable` und `PATCH /auth/me`; `undefined` für alle
 * anderen Routen. Scheitert eine Prüfung, bleibt das Konto unverändert (der Server ändert alles in einer Transaktion).
 */
export function accountAdminApi(
  data: AccountsData,
  route: string,
  body: Record<string, unknown> | undefined,
) {
  if (route === "PATCH /auth/me") {
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    // Wie der Server: ein Verstoß gegen das Schema (`Name`, `.strict()`) ergibt 400.
    if (!name || name.length > NAME_MAX_LENGTH || Object.keys(body ?? {}).length !== 1) {
      return error(400, "validation_failed");
    }
    data.updateMe({ name });
    const own = data.accounts.find((a) => a.id === data.me.id);
    if (own) own.name = name;
    return Response.json({ ...data.me, name });
  }
  const [method, path = ""] = route.split(" ");
  const match = path.match(/^\/accounts(?:\/([^/]+)(?:\/(disable|enable))?)?$/);
  if (!match) return undefined;
  if (!data.me.isAdmin) return error(403, "admin_required");
  const [, id, action] = match;
  if (!id) {
    if (method !== "GET") return undefined;
    const items = [...data.accounts].sort((a, b) => (a.handle < b.handle ? -1 : 1)).map(dto);
    return Response.json({ items });
  }
  const target = data.accounts.find((a) => a.id === id);
  if (!target) return error(404, "not_found");
  const before = { ...target };
  const self = id === data.me.id;

  if (method === "POST" && action) {
    if (action === "disable" && self) return error(409, "self_change");
    target.disabledAt = action === "disable" ? (target.disabledAt ?? NOW) : null;
  } else if (method === "PATCH" && !action) {
    const { name, isAdmin, ...rest } = body ?? {};
    if (Object.keys(rest).length > 0 || (name === undefined && isAdmin === undefined)) {
      return error(400, "validation_failed");
    }
    if (isAdmin === false && self) return error(409, "self_change");
    if (typeof name === "string") target.name = name.trim();
    if (typeof isAdmin === "boolean") target.isAdmin = isAdmin;
  } else {
    return undefined;
  }
  if (!adminLeft(data.accounts)) {
    Object.assign(target, before);
    return error(409, "last_admin");
  }
  if (self) data.updateMe({ name: target.name, isAdmin: target.isAdmin });
  return Response.json(dto(target));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `POST` und `GET /invitations`, `POST /invitations/{id}/revoke` und `POST /accounts/{id}/password-reset`; `undefined` für
 * alle anderen Routen. Wie der Server: nur für Admins (403 `admin_required`), Schemas `.strict()` (400
 * `validation_failed`, also auch für `isAdmin`), unbekanntes oder doppeltes Projekt 422 `invalid`, deaktiviertes Konto 409
 * `account_disabled`. Token und Link stehen nur in der Antwort des Ausstellens; der Link landet in `links` (einlösbar).
 */
export function invitationAdminApi(
  data: AccountsData,
  route: string,
  body: Record<string, unknown> | undefined,
) {
  const reset = route.match(/^POST \/accounts\/([^/]+)\/password-reset$/);
  const revoke = route.match(/^POST \/invitations\/([^/]+)\/revoke$/);
  if (route !== "GET /invitations" && route !== "POST /invitations" && !reset && !revoke) {
    return undefined;
  }
  if (!data.me.isAdmin) return error(403, "admin_required");

  if (route === "GET /invitations") return Response.json({ items: data.invitations });

  if (revoke) {
    const found = data.invitations.find((i) => i.id === revoke[1]);
    if (!found) return error(404, "not_found");
    // Idempotent; eine angenommene bleibt angenommen, eine abgelaufene abgelaufen.
    if (found.status === "pending") {
      found.status = "revoked";
      found.revokedAt = NOW;
      for (const link of Object.values(data.links)) {
        if (link.kind === "invite" && link.invitationId === found.id) link.state = "revoked";
      }
    }
    return Response.json(found);
  }

  if (reset) {
    const { revokeTokens = false, expiresInHours = RESET_DEFAULT_HOURS, ...rest } = body ?? {};
    if (
      Object.keys(rest).length > 0 ||
      typeof revokeTokens !== "boolean" ||
      typeof expiresInHours !== "number" ||
      !Number.isInteger(expiresInHours) ||
      expiresInHours < RESET_HOURS_MIN ||
      expiresInHours > RESET_HOURS_MAX
    ) {
      return error(400, "validation_failed");
    }
    const target = data.accounts.find((a) => a.id === reset[1]);
    if (!target) return error(404, "not_found");
    if (target.disabledAt !== null) return error(409, "account_disabled");
    // Höchstens ein offener Reset-Link je Konto: Der neue ersetzt den alten.
    for (const link of Object.values(data.links)) {
      if (link.kind === "reset" && link.account.id === target.id && !link.state) {
        link.state = "revoked";
      }
    }
    const revokedTokens = revokeTokens ? (target.tokenCount ?? 0) : 0;
    if (revokeTokens) target.tokenCount = 0;
    const expiresAt = new Date(Date.parse(NOW) + expiresInHours * 3_600_000).toISOString();
    target.resetLink = { expiresAt };
    const token = nextSecret(data, "rst_");
    const { id, handle, name, isAdmin } = target;
    data.links[token] = { kind: "reset", account: { id, handle, name, isAdmin, kind: "human" } };
    return Response.json(
      { id: `rl-${issued.get(data)}`, url: linkUrl(data, token), token, expiresAt, revokedTokens },
      { status: 201 },
    );
  }

  // POST /invitations
  const {
    note = "",
    suggestedName,
    expiresInDays = INVITATION_DEFAULT_DAYS,
    memberships = [],
    ...rest
  } = body ?? {};
  const valid =
    Object.keys(rest).length === 0 &&
    typeof note === "string" &&
    note.length <= INVITATION_NOTE_MAX_LENGTH &&
    (suggestedName === undefined ||
      (typeof suggestedName === "string" && !!suggestedName.trim())) &&
    (INVITATION_DAYS as readonly unknown[]).includes(expiresInDays) &&
    Array.isArray(memberships) &&
    memberships.every(
      (m) =>
        isRecord(m) &&
        Object.keys(m).length === 2 &&
        typeof m.project === "string" &&
        (PROJECT_ROLES as readonly unknown[]).includes(m.role),
    );
  if (!valid) return error(400, "validation_failed");
  const resolved = (memberships as { project: string; role: ProjectRole }[]).map((m) => ({
    project: data.projects.find((p) => p.id === m.project || p.slug === m.project),
    role: m.role,
  }));
  const ids = resolved.map((m) => m.project?.id);
  if (ids.some((id) => id === undefined) || new Set(ids).size !== ids.length) {
    return error(422, "invalid");
  }
  const token = nextSecret(data, "inv_");
  const created = invitation(`inv-${data.invitations.length + 1}`, {
    note: note.trim(),
    suggestedName: typeof suggestedName === "string" ? suggestedName.trim() : null,
    memberships: resolved.flatMap(({ project, role }) =>
      project
        ? [{ project: { id: project.id, slug: project.slug, name: project.name }, role }]
        : [],
    ),
    createdBy: { id: data.me.id, handle: data.me.handle, name: data.me.name, kind: "human" },
    expiresAt: new Date(Date.parse(NOW) + Number(expiresInDays) * 86_400_000).toISOString(),
  });
  data.invitations.unshift(created);
  data.links[token] = {
    kind: "invite",
    invitationId: created.id,
    ...(created.suggestedName === null ? {} : { suggestedName: created.suggestedName }),
    invitedBy: { handle: data.me.handle, name: data.me.name },
  };
  return Response.json({ ...created, token, url: linkUrl(data, token) }, { status: 201 });
}
