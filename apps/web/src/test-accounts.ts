// The fake server's account endpoints (see `test-utils.tsx`), modelled on the real server. Public: looking up and
// redeeming account links without signing in; unknown, used, expired and revoked all give the same 404 `link_invalid`;
// a taken or reserved handle keeps the link valid; the reset sets only the password. Administration: `/accounts…` for
// admins only (otherwise 403 `admin_required`), with the self-change lock (409 `self_change`) and the last-admin count
// (409 `last_admin`); plus `PATCH /auth/me`. Invitations and reset links in the administration: `POST` and
// `GET /invitations`, `POST /invitations/{id}/revoke` and `POST /accounts/{id}/password-reset`, admins only; token and
// link appear only in the response that issues them, and the issued link can be redeemed via `/account-links…`.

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
import type { Account, Invitation, Project, ProjectRole, User } from "@quirkfish/kiste-api";

const EXPIRES = "2099-01-01T00:00:00.000Z";
const NOW = "2026-01-01T00:00:00.000Z";

/**
 * An account of the fake; `hasPassword: false` is an admin without a password (e.g. before the first reset): as on the
 * server, it does not count as the last admin. `tokenCount` is the number of its active personal tokens (for `revokeTokens`).
 */
export type FakeAccount = Account & { hasPassword?: boolean; tokenCount?: number };

/** A human as an account: active, not an admin, never active; `id` follows from the handle (`u-<handle>`, like `human()`). */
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

/** An open invitation without memberships, issued by the signed-in person (`ME`). */
export function invitation(id: string, fields: Partial<Invitation> = {}): Invitation {
  return {
    id,
    status: "pending",
    note: "",
    suggestedName: null,
    memberships: [],
    createdBy: { id: "u1", handle: "robin", name: "Robin", kind: "human" },
    usedBy: null,
    expiresAt: EXPIRES,
    usedAt: null,
    revokedAt: null,
    createdAt: NOW,
    ...fields,
  };
}

/** An account link of the fake; `state` makes it invalid (the server treats all four cases the same). */
export type FakeLink = { state?: "used" | "expired" | "revoked" } & (
  | {
      kind: "invite";
      suggestedName?: string;
      invitedBy?: { handle: string; name: string } | null;
      /** The invitation in `invitations` that redeeming marks as used. */
      invitationId?: string;
    }
  | { kind: "reset"; account: User }
);

export type AccountsData = {
  /** Links per plaintext token. */
  links: Record<string, FakeLink>;
  /** Taken handles (the signed-in person, users, agents). */
  takenHandles: string[];
  /** Redeeming signs in: afterwards the fake is signed in as `user`. */
  signIn: (user: User) => void;
  /** The accounts for `/accounts…` (humans); the fake changes them in place. */
  accounts: FakeAccount[];
  /** The signed-in person, as the server knows them per request. */
  me: User;
  /** Changes the signed-in person from the next request on (own name, own admin right). */
  updateMe: (fields: Partial<User>) => void;
  /** Invitations for `/invitations…`, newest first; the fake changes them in place. */
  invitations: Invitation[];
  /** Projects an invitation may name (by ID or slug). */
  projects: Project[];
  /** The fake's `KISTE_PUBLIC_URL`: the start of every issued link. */
  publicUrl: string;
};

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

const INVALID = () => error(404, "link_invalid");

/** Running number of issued links, per fake (`inv_Fake0001`, `rst_Fake0002`, …). */
const issued = new WeakMap<AccountsData, number>();
function nextSecret(data: AccountsData, prefix: string) {
  const n = (issued.get(data) ?? 0) + 1;
  issued.set(data, n);
  return `${prefix}Fake${String(n).padStart(4, "0")}`;
}

/** An issued link as on the server: `<address of this Kiste>/invitation#t=<token>`. */
const linkUrl = (data: AccountsData, token: string) =>
  `${data.publicUrl.replace(/\/$/, "")}/invitation#t=${token}`;

/** `POST /account-links/lookup` and `POST /account-links/redeem`; `undefined` for all other routes. */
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

  // Like the server: first the password (schema), then token, then handle.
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

/** Like the server's `assertAdminLeft`: does an active admin with a password remain? */
const adminLeft = (accounts: FakeAccount[]) =>
  accounts.some((a) => a.isAdmin && a.disabledAt === null && a.hasPassword !== false);

const dto = ({ hasPassword: _, tokenCount: __, ...rest }: FakeAccount) => rest;

/**
 * `GET /accounts`, `PATCH /accounts/{id}`, `POST /accounts/{id}/disable|enable` and `PATCH /auth/me`; `undefined` for all
 * other routes. If a check fails, the account stays unchanged (the server changes everything in one transaction).
 */
export function accountAdminApi(
  data: AccountsData,
  route: string,
  body: Record<string, unknown> | undefined,
) {
  if (route === "PATCH /auth/me") {
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    // Like the server: a schema violation (`Name`, `.strict()`) gives 400.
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
 * `POST` and `GET /invitations`, `POST /invitations/{id}/revoke` and `POST /accounts/{id}/password-reset`; `undefined` for
 * all other routes. Like the server: admins only (403 `admin_required`), schemas `.strict()` (400 `validation_failed`,
 * so also for `isAdmin`), unknown or duplicate project 422 `invalid`, disabled account 409 `account_disabled`. Token and
 * link appear only in the response that issues them; the link lands in `links` (redeemable).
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
    // Idempotent; an accepted one stays accepted, an expired one expired.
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
    // At most one open reset link per account: the new one replaces the old.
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
