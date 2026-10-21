// Konto-Endpunkte des Fake-Servers (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers. Öffentlich (#196,
// #201): Konto-Links nachschlagen und einlösen ohne Anmeldung; unbekannt, benutzt, abgelaufen und widerrufen ergeben
// dieselbe 404 `link_invalid`; ein vergebener oder reservierter Handle lässt den Link gültig; der Reset setzt nur das
// Passwort. Verwaltung (#200, #203): `/accounts…` nur für Admins (sonst 403 `admin_required`), mit der
// Selbständerungssperre (409 `self_change`) und der Zählung des letzten Admins (409 `last_admin`); dazu `PATCH /auth/me`.
// #204 erweitert die Datei um Einladungen und Reset-Links in der Verwaltung.
import type { Account, User } from "@kiste/api";
import {
  HANDLE_MAX_LENGTH,
  HANDLE_PATTERN,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  RESERVED_HANDLES,
} from "@kiste/core";

const EXPIRES = "2099-01-01T00:00:00.000Z";
const NOW = "2026-01-01T00:00:00.000Z";

/**
 * Ein Konto des Fakes; `hasPassword: false` ist ein Admin ohne Passwort (etwa vor dem ersten Reset): Er zählt wie beim
 * Server nicht als letzter Admin.
 */
export type FakeAccount = Account & { hasPassword?: boolean };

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

/** Ein Konto-Link des Fakes; `state` macht ihn ungültig (für den Server sind alle vier Fälle gleich). */
export type FakeLink = { state?: "used" | "expired" | "revoked" } & (
  | { kind: "invite"; suggestedName?: string; invitedBy?: { handle: string; name: string } | null }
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
};

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

const INVALID = () => error(404, "link_invalid");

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
  data.signIn(user);
  return Response.json(user, { status: 201 });
}

/** Wie `assertAdminLeft` des Servers: Bleibt ein aktiver Admin mit Passwort? */
const adminLeft = (accounts: FakeAccount[]) =>
  accounts.some((a) => a.isAdmin && a.disabledAt === null && a.hasPassword !== false);

const dto = ({ hasPassword: _, ...rest }: FakeAccount) => rest;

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
