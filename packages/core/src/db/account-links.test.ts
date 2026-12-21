// Invitations (F-71, ADR 0017): only the hash in the database, single use under concurrency, expiry, revocation,
// rollback and the order cheap before expensive.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash } from "@node-rs/argon2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { addHuman } from "../../test/humans.ts";
import { newId } from "../index.ts";
import { hashSecret } from "../secrets.ts";
import {
  createApiToken,
  createInvitation,
  createPasswordReset,
  createProject,
  createSession,
  type Db,
  getHuman,
  getSession,
  listAccounts,
  listInvitations,
  listMembers,
  lookupAccountLink,
  openDb,
  type PasswordResetInput,
  type RedeemInput,
  redeemAccountLink,
  revokeApiToken,
  revokeInvitation,
  setProjectArchived,
  setUserAdmin,
  setUserDisabled,
  verifyApiToken,
  verifyPassword,
} from "./index.ts";

// Counter around `hash`: the original function keeps running, every call is counted.
vi.mock("@node-rs/argon2", async (original) => {
  const actual = await original<typeof import("@node-rs/argon2")>();
  return { ...actual, hash: vi.fn(actual.hash) };
});
const hashCalls = () => vi.mocked(hash).mock.calls.length;

const PASSWORD = "a-long-password-123";
const DAY = 24 * 60 * 60 * 1000;

let db: Db;
let admin: ReturnType<typeof addHuman>;

beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-links-")), "data"));
  admin = addHuman(db, "alex", { isAdmin: true });
  vi.mocked(hash).mockClear();
});

const invite = (input: Parameters<typeof createInvitation>[1] = { createdBy: null }, now?: Date) =>
  createInvitation(db, input, now);
const redeem = (token: string, input: Partial<RedeemInput> = {}, now?: Date) =>
  redeemAccountLink(db, { token, password: PASSWORD, handle: "anna", name: "Anna", ...input }, now);
const row = (id: string) =>
  db.$client.prepare("SELECT * FROM account_links WHERE id = ?").get(id) as Record<string, unknown>;
const userCount = () =>
  (db.$client.prepare("SELECT count(*) AS n FROM users").get() as { n: number }).n;
const failure = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (err) {
    return (err as { reason?: string; code?: string }).reason ?? (err as { code: string }).code;
  }
  return "ok";
};

test("only the SHA-256 is in the database; the token is inv_ plus 43 characters base64url", () => {
  const { token, invitation } = invite({ createdBy: admin.id, note: "for Anna" });
  expect(token).toMatch(/^inv_[A-Za-z0-9_-]{43}$/);
  const stored = row(invitation.id);
  expect(stored.token_sha256).toBe(hashSecret(token));
  expect(Object.values(stored).some((v) => typeof v === "string" && v.includes(token))).toBe(false);
  expect(JSON.stringify(invitation)).not.toContain(token);
  expect(JSON.stringify(invitation)).not.toContain(hashSecret(token));
});

describe("Single use", () => {
  test("two simultaneous acceptances of the same link: exactly one succeeds, without a further lock", async () => {
    const { token, invitation } = invite();
    const before = userCount();
    const results = await Promise.allSettled([
      redeem(token, { handle: "anna" }),
      redeem(token, { handle: "bert" }),
    ]);
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r) => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0] as PromiseRejectedResult).reason.reason).toBe("link_invalid");
    expect(userCount()).toBe(before + 1);
    const winner = (won[0] as PromiseFulfilledResult<{ user: { id: string } }>).value.user;
    expect(row(invitation.id).used_by).toBe(winner.id);
  });

  test("a used link does not redeem a second time", async () => {
    const { token } = invite();
    await redeem(token);
    expect(await failure(redeem(token, { handle: "bert" }))).toBe("link_invalid");
    expect(await failure(() => lookupAccountLink(db, token))).toBe("link_invalid");
  });
});

describe("Expiry", () => {
  test("expired at now = expires_at, valid one millisecond earlier", async () => {
    const now = new Date("2026-10-21T10:00:00Z");
    const { token, invitation } = invite({ createdBy: null, expiresInDays: 1 }, now);
    const expiresAt = invitation.expiresAt.getTime();
    expect(expiresAt).toBe(now.getTime() + DAY);
    expect(await failure(() => lookupAccountLink(db, token, new Date(expiresAt)))).toBe(
      "link_invalid",
    );
    expect(await failure(redeem(token, {}, new Date(expiresAt)))).toBe("link_invalid");
    expect(lookupAccountLink(db, token, new Date(expiresAt - 1)).kind).toBe("invite");
    expect(await failure(redeem(token, {}, new Date(expiresAt - 1)))).toBe("ok");
  });

  test("if it expires between lookup and claim, used_at stays empty (the claim checks the expiry)", async () => {
    const { token, invitation } = invite();
    lookupAccountLink(db, token);
    const pending = redeem(token);
    // While Argon2 runs: expiry into the past.
    db.$client
      .prepare("UPDATE account_links SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 1000, invitation.id);
    expect(await failure(pending)).toBe("link_invalid");
    expect(row(invitation.id).used_at).toBeNull();
    expect(userCount()).toBe(1);
  });
});

describe("Revocation", () => {
  test("revoked between lookup and claim: the acceptance fails", async () => {
    const { token, invitation } = invite();
    lookupAccountLink(db, token);
    const pending = redeem(token);
    revokeInvitation(db, invitation.id);
    expect(await failure(pending)).toBe("link_invalid");
    expect(row(invitation.id).used_at).toBeNull();
    expect(await failure(() => lookupAccountLink(db, token))).toBe("link_invalid");
  });

  test("idempotent; a used link stays used; unknown ID and reset row are not_found", async () => {
    const { invitation } = invite();
    const first = revokeInvitation(db, invitation.id, new Date("2026-10-21T10:00:00Z"));
    const second = revokeInvitation(db, invitation.id, new Date("2026-10-22T10:00:00Z"));
    expect(first.status).toBe("revoked");
    expect(second.revokedAt).toEqual(first.revokedAt);

    const used = invite();
    await redeem(used.token);
    expect(revokeInvitation(db, used.invitation.id).status).toBe("used");
    expect(row(used.invitation.id).revoked_at).toBeNull();

    expect(await failure(() => revokeInvitation(db, "nope"))).toBe("not_found");
    const resetId = insertReset();
    expect(await failure(() => revokeInvitation(db, resetId))).toBe("not_found");
  });
});

/** A reset row directly in the database; returns the ID, `token` the token. */
function insertReset(token = "rst_x") {
  const id = newId();
  db.$client
    .prepare(
      "INSERT INTO account_links (id, kind, token_sha256, user_id, expires_at, created_at) VALUES (?, 'reset', ?, ?, ?, ?)",
    )
    .run(id, hashSecret(token), admin.id, Date.now() + DAY, Date.now());
  return id;
}

describe("Rollback", () => {
  test("two links, the same handle in parallel: one succeeds, the other ends with handle_taken and stays valid", async () => {
    const a = invite();
    const b = invite();
    const results = await Promise.allSettled([
      redeem(a.token, { handle: "anna" }),
      redeem(b.token, { handle: "anna" }),
    ]);
    const lost = results.findIndex((r) => r.status === "rejected");
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results[lost] as PromiseRejectedResult).reason.reason).toBe("handle_taken");
    const loser = lost === 0 ? a : b;
    expect(row(loser.invitation.id).used_at).toBeNull();
    expect(await failure(redeem(loser.token, { handle: "bert" }))).toBe("ok");
  });

  test("if the membership fails after the claim, everything rolls back and the link stays valid", async () => {
    const project = createProject(db, { name: "Moonbase" });
    const { token, invitation } = invite({
      createdBy: null,
      memberships: [{ project: project.id, role: "editor" }],
    });
    db.$client.exec(`CREATE TRIGGER fail_member BEFORE INSERT ON project_members
      BEGIN SELECT RAISE(ABORT, 'broken'); END`);
    await expect(redeem(token)).rejects.toThrow("broken");
    expect(userCount()).toBe(1);
    expect(row(invitation.id).used_at).toBeNull();
    db.$client.exec("DROP TRIGGER fail_member");
    expect(lookupAccountLink(db, token).kind).toBe("invite");
    expect(await failure(redeem(token))).toBe("ok");
  });
});

test("cheap before expensive: invalid input never calls Argon2, the valid acceptance exactly once", async () => {
  const valid = invite();
  const used = invite();
  await redeem(used.token, { handle: "used" });
  const expired = invite({ createdBy: null, expiresInDays: 1 }, new Date(Date.now() - 2 * DAY));
  const revoked = invite();
  revokeInvitation(db, revoked.invitation.id);
  vi.mocked(hash).mockClear();

  const cases: [string, Promise<unknown>][] = [
    ["link_invalid", redeem("inv_unknown")],
    ["link_invalid", redeem(used.token)],
    ["link_invalid", redeem(expired.token)],
    ["link_invalid", redeem(revoked.token)],
    ["handle_taken", redeem(valid.token, { handle: "alex" })],
    ["handle_reserved", redeem(valid.token, { handle: "admin" })],
    ["password_too_short", redeem(valid.token, { password: "eleven-char" })],
    ["invalid", redeem(valid.token, { handle: undefined })],
    ["invalid", redeem(valid.token, { name: undefined })],
    ["invalid", redeem(valid.token, { name: "  " })],
  ];
  for (const [reason, pending] of cases) expect(await failure(pending)).toBe(reason);
  expect(hashCalls()).toBe(0);

  await redeem(valid.token);
  expect(hashCalls()).toBe(1);
});

describe("Issuing", () => {
  test("before setup: setup_required, nothing created; acceptance without humans: link_invalid", async () => {
    const fresh = openDb(join(mkdtempSync(join(tmpdir(), "kiste-links-")), "data"));
    expect(await failure(() => createInvitation(fresh, { createdBy: null }))).toBe(
      "setup_required",
    );
    const count = () =>
      (fresh.$client.prepare("SELECT count(*) AS n FROM account_links").get() as { n: number }).n;
    expect(count()).toBe(0);
    const token = "inv_direct";
    fresh.$client
      .prepare(
        "INSERT INTO account_links (id, kind, token_sha256, expires_at, created_at) VALUES (?, 'invite', ?, ?, ?)",
      )
      .run(newId(), hashSecret(token), Date.now() + DAY, Date.now());
    expect(
      await failure(
        redeemAccountLink(fresh, { token, password: PASSWORD, handle: "anna", name: "Anna" }),
      ),
    ).toBe("link_invalid");
    expect(
      (fresh.$client.prepare("SELECT count(*) AS n FROM users").get() as { n: number }).n,
    ).toBe(0);
  });

  test("memberships by ID and slug, archived counts; they are created with the account", async () => {
    const a = createProject(db, { name: "Moonbase" });
    const b = createProject(db, { name: "Archive" });
    setProjectArchived(db, b.id, true);
    const { token, invitation } = invite({
      createdBy: admin.id,
      memberships: [
        { project: a.id, role: "editor" },
        { project: b.slug, role: "viewer" },
      ],
    });
    expect(invitation.memberships).toEqual([
      { project: { id: a.id, slug: a.slug, name: a.name }, role: "editor" },
      { project: { id: b.id, slug: b.slug, name: b.name }, role: "viewer" },
    ]);
    const { user } = await redeem(token);
    expect(listMembers(db, a.id).map((m) => [m.user.id, m.role])).toEqual([[user.id, "editor"]]);
    expect(listMembers(db, b.id).map((m) => [m.user.id, m.role])).toEqual([[user.id, "viewer"]]);
  });

  test("duplicate or unknown project, wrong role, lifetime or note too long: invalid", async () => {
    const a = createProject(db, { name: "Moonbase" });
    for (const input of [
      {
        memberships: [
          { project: a.id, role: "editor" as const },
          { project: a.slug, role: "viewer" as const },
        ],
      },
      { memberships: [{ project: "unknown", role: "editor" as const }] },
      { memberships: [{ project: a.id, role: "owner" as "editor" }] },
      {
        memberships: Array.from({ length: 101 }, () => ({
          project: a.id,
          role: "editor" as const,
        })),
      },
      { expiresInDays: 2 },
      { note: "x".repeat(201) },
    ]) {
      expect(await failure(() => invite({ createdBy: null, ...input }))).toBe("invalid");
    }
    expect(listInvitations(db)).toEqual([]);
  });

  test("issuing deletes rows that expired more than 30 days ago and leaves younger and open ones", () => {
    const now = new Date("2026-10-21T10:00:00Z");
    const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY);
    // Lifetime 1 day: expired 31 and 29 days ago.
    const old = invite({ createdBy: null, expiresInDays: 1 }, at(32)).invitation;
    const recent = invite({ createdBy: null, expiresInDays: 1 }, at(30)).invitation;
    const open = invite({ createdBy: null }, at(1)).invitation;
    invite({ createdBy: null }, now);
    const ids = listInvitations(db, now).map((i) => i.id);
    expect(ids).not.toContain(old.id);
    expect(ids).toContain(recent.id);
    expect(ids).toContain(open.id);
  });

  test("the list: newest first, status in all four states, issuer and user", async () => {
    const used = invite({ createdBy: admin.id });
    const { user } = await redeem(used.token);
    const revoked = invite();
    revokeInvitation(db, revoked.invitation.id);
    const expired = invite({ createdBy: null, expiresInDays: 1 }, new Date(Date.now() - 2 * DAY));
    const pending = invite();
    const list = listInvitations(db);
    expect(list.map((i) => [i.id, i.status])).toEqual([
      [pending.invitation.id, "pending"],
      [expired.invitation.id, "expired"],
      [revoked.invitation.id, "revoked"],
      [used.invitation.id, "used"],
    ]);
    const first = list[3];
    expect(first?.createdBy).toMatchObject({ id: admin.id, handle: "alex" });
    expect(first?.usedBy).toMatchObject({ id: user.id, handle: "anna", kind: "human" });
    expect(list[0]?.createdBy).toBeNull();
  });
});

describe("Lookup and acceptance", () => {
  test("lookup names kind, expiry, name suggestion and issuer and consumes nothing", () => {
    const { token, invitation } = invite({
      createdBy: admin.id,
      note: "secret",
      suggestedName: "Anna Example",
    });
    for (let i = 0; i < 3; i++) {
      expect(lookupAccountLink(db, token)).toEqual({
        kind: "invite",
        expiresAt: invitation.expiresAt,
        suggestedName: "Anna Example",
        invitedBy: { handle: "alex", name: "alex" },
      });
    }
    expect(row(invitation.id).used_at).toBeNull();
    expect(lookupAccountLink(db, invite().token)).toMatchObject({ invitedBy: null });
  });

  test("the new user is a human, never admin, with a password hash", async () => {
    const { kind, user } = await redeem(invite().token, { handle: "anna", name: " Anna " });
    expect(kind).toBe("invite");
    expect(user).toMatchObject({ handle: "anna", name: "Anna", kind: "human", isAdmin: false });
    const stored = db.$client
      .prepare("SELECT password_hash FROM users WHERE id = ?")
      .get(user.id) as { password_hash: string };
    expect(stored.password_hash).toMatch(/^\$argon2id\$/);
  });
});

describe("Password reset", () => {
  const issue = (input: Partial<PasswordResetInput> = {}, now?: Date) =>
    createPasswordReset(db, { userId: anna.id, createdBy: admin.id, ...input }, now);
  const reset = (token: string, input: Partial<RedeemInput> = {}, now?: Date) =>
    redeemAccountLink(db, { token, password: PASSWORD, ...input }, now);
  let anna: ReturnType<typeof addHuman>;
  beforeEach(async () => {
    anna = addHuman(db, "anna", { name: "Anna" });
    db.$client
      .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .run(await hash("eight-ch"), anna.id);
    vi.mocked(hash).mockClear();
  });

  test("token rst_ plus 43 characters, only the SHA-256 stored, lifetime default 24 hours", () => {
    const now = new Date("2026-10-21T10:00:00Z");
    const created = issue({}, now);
    expect(created.token).toMatch(/^rst_[A-Za-z0-9_-]{43}$/);
    expect(created.expiresAt).toEqual(new Date(now.getTime() + DAY));
    const stored = row(created.id);
    expect(stored).toMatchObject({
      kind: "reset",
      user_id: anna.id,
      created_by: admin.id,
      token_sha256: hashSecret(created.token),
    });
    expect(Object.values(stored).some((v) => v === created.token)).toBe(false);
    expect(issue({ expiresInHours: 1 }, now).expiresAt).toEqual(new Date(now.getTime() + DAY / 24));
    expect(issue({ expiresInHours: 168 }, now).expiresAt).toEqual(
      new Date(now.getTime() + 7 * DAY),
    );
  });

  test("agent, unknown ones, disabled account and wrong lifetime", async () => {
    const bot = addHuman(db, "bot", { kind: "agent" });
    const zora = addHuman(db, "zora", { disabled: true });
    expect(await failure(() => issue({ userId: bot.id }))).toBe("not_found");
    expect(await failure(() => issue({ userId: "nope" }))).toBe("not_found");
    expect(await failure(() => issue({ userId: zora.id }))).toBe("account_disabled");
    for (const expiresInHours of [0, 169, 1.5]) {
      expect(await failure(() => issue({ expiresInHours }))).toBe("invalid");
    }
    expect(db.$client.prepare("SELECT count(*) AS n FROM account_links").get()).toEqual({ n: 0 });
  });

  test("a second link revokes the first; at most one open, listAccounts shows it", async () => {
    const first = issue();
    expect(first.supersededLinks).toBe(0);
    const second = issue();
    expect(second.supersededLinks).toBe(1);
    expect(await failure(() => lookupAccountLink(db, first.token))).toBe("link_invalid");
    expect(lookupAccountLink(db, second.token).kind).toBe("reset");
    const open = db.$client
      .prepare(
        "SELECT count(*) AS n FROM account_links WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL",
      )
      .get(anna.id);
    expect(open).toEqual({ n: 1 });
    const accounts = listAccounts(db);
    expect(accounts.find((a) => a.id === anna.id)?.resetLink).toEqual({
      expiresAt: second.expiresAt,
    });
    expect(accounts.find((a) => a.id === admin.id)?.resetLink).toBeNull();
    // Expired or used: no open link anymore.
    expect(getHuman(db, anna.id, second.expiresAt).resetLink).toBeNull();
    await reset(second.token);
    expect(getHuman(db, anna.id).resetLink).toBeNull();
  });

  test("revokeTokens revokes all non-revoked tokens on issuing and counts only those", () => {
    const a = createApiToken(db, { userId: anna.id, name: "a", scopes: ["read"] });
    const b = createApiToken(db, { userId: anna.id, name: "b", scopes: ["read"] });
    const old = createApiToken(db, { userId: anna.id, name: "alt", scopes: ["read"] });
    revokeApiToken(db, anna.id, old.apiToken.id);
    const foreign = createApiToken(db, { userId: admin.id, name: "alex", scopes: ["read"] });

    expect(issue().revokedTokens).toBe(0);
    expect(verifyApiToken(db, a.token)).toBeDefined();
    expect(issue({ revokeTokens: true }).revokedTokens).toBe(2);
    expect(verifyApiToken(db, a.token)).toBeUndefined();
    expect(verifyApiToken(db, b.token)).toBeUndefined();
    expect(verifyApiToken(db, foreign.token)?.user.id).toBe(admin.id);
  });

  test("lookup reports kind, expiry and account, never the issuer", () => {
    const created = issue();
    expect(lookupAccountLink(db, created.token)).toEqual({
      kind: "reset",
      expiresAt: created.expiresAt,
      account: { handle: "anna", name: "Anna" },
    });
    expect(row(created.id).used_at).toBeNull();
  });

  test("redeem sets the password, ends all sessions of the account and none of others", async () => {
    const created = issue();
    const own = [createSession(db, anna.id), createSession(db, anna.id)];
    const foreign = createSession(db, admin.id);
    const result = await reset(created.token);
    expect(result).toMatchObject({
      kind: "reset",
      user: { id: anna.id, handle: "anna", kind: "human" },
      endedSessions: 2,
    });
    for (const s of own) expect(getSession(db, s)).toBeUndefined();
    expect(getSession(db, foreign)).toBeDefined();
    expect(await verifyPassword(db, "anna", "eight-ch")).toBeUndefined();
    expect(await verifyPassword(db, "anna", PASSWORD)).toMatchObject({ id: anna.id });
    expect(row(created.id)).toMatchObject({ used_by: anna.id });
    expect(await failure(reset(created.token))).toBe("link_invalid");
  });

  test("cheap before expensive: handle or name in the body invalid, invalid token link_invalid, both without Argon2", async () => {
    const created = issue();
    const cases: [string, Promise<unknown>][] = [
      ["link_invalid", reset("rst_unknown", { handle: "anna" })],
      ["invalid", reset(created.token, { handle: "anna" })],
      ["invalid", reset(created.token, { name: "Anna" })],
      ["password_too_short", reset(created.token, { password: "eleven-char" })],
    ];
    for (const [reason, pending] of cases) expect(await failure(pending)).toBe(reason);
    expect(hashCalls()).toBe(0);
    expect(row(created.id).used_at).toBeNull();
    await reset(created.token);
    expect(hashCalls()).toBe(1);
  });

  test("disabling revokes the open link, enabling does not revive it", async () => {
    const created = issue();
    setUserDisabled(db, anna.id, "human", true);
    expect(row(created.id).revoked_at).not.toBeNull();
    setUserDisabled(db, anna.id, "human", false);
    expect(await failure(() => lookupAccountLink(db, created.token))).toBe("link_invalid");
    expect(await failure(reset(created.token))).toBe("link_invalid");
  });

  test("disabled directly in the database: lookup and redeem link_invalid, also between lookup and claim", async () => {
    const created = issue();
    lookupAccountLink(db, created.token);
    const pending = reset(created.token);
    db.$client.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").run(Date.now(), anna.id);
    expect(await failure(pending)).toBe("link_invalid");
    expect(row(created.id).used_at).toBeNull();
    expect(await failure(() => lookupAccountLink(db, created.token))).toBe("link_invalid");
    expect(await verifyPassword(db, "anna", PASSWORD)).toBeUndefined();
  });

  test("two simultaneous redemptions: exactly one succeeds", async () => {
    const created = issue();
    const results = await Promise.allSettled([
      reset(created.token),
      reset(created.token, { password: "another-password" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason.reason).toBe("link_invalid");
  });

  test("expiry boundary: expired at now = expires_at, valid one millisecond earlier", async () => {
    const now = new Date("2026-10-21T10:00:00Z");
    const created = issue({ expiresInHours: 1 }, now);
    const at = created.expiresAt.getTime();
    expect(await failure(() => lookupAccountLink(db, created.token, new Date(at)))).toBe(
      "link_invalid",
    );
    expect(await failure(reset(created.token, {}, new Date(at)))).toBe("link_invalid");
    expect(await failure(reset(created.token, {}, new Date(at - 1)))).toBe("ok");
  });

  test("if something fails after the claim, everything rolls back and the link stays valid", async () => {
    const created = issue();
    const session = createSession(db, anna.id);
    db.$client.exec(`CREATE TRIGGER fail_reset BEFORE DELETE ON sessions
      BEGIN SELECT RAISE(ABORT, 'broken'); END`);
    await expect(reset(created.token)).rejects.toThrow("broken");
    db.$client.exec("DROP TRIGGER fail_reset");
    expect(row(created.id).used_at).toBeNull();
    expect(getSession(db, session)).toBeDefined();
    expect(await verifyPassword(db, "anna", "eight-ch")).toMatchObject({ id: anna.id });
    expect(await failure(reset(created.token))).toBe("ok");
  });

  test("issuing clears long-expired links, invitations too", () => {
    const now = new Date("2026-10-21T10:00:00Z");
    const old = invite({ createdBy: null, expiresInDays: 1 }, new Date(now.getTime() - 32 * DAY));
    const oldReset = issue({ expiresInHours: 1 }, new Date(now.getTime() - 32 * DAY));
    issue({}, now);
    expect(
      db.$client
        .prepare("SELECT id FROM account_links WHERE id IN (?, ?)")
        .all(old.invitation.id, oldReset.id),
    ).toEqual([]);
  });
});

test("the CHECK constraint: reset without user_id and invite with user_id fail in the database", () => {
  const insert = (kind: string, userId: string | null) =>
    db.$client
      .prepare(
        "INSERT INTO account_links (id, kind, token_sha256, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(newId(), kind, newId(), userId, Date.now() + DAY, Date.now());
  expect(() => insert("reset", null)).toThrow(/CHECK constraint failed/);
  expect(() => insert("invite", admin.id)).toThrow(/CHECK constraint failed/);
  expect(() => insert("reset", admin.id)).not.toThrow();
  expect(() => insert("invite", null)).not.toThrow();
});

describe("an invitation acts with its issuer's admin rights (review of #66/#71)", () => {
  test("demoting the issuer revokes their open invitations for good; the admin token's stay valid", async () => {
    const otto = addHuman(db, "otto", { isAdmin: true });
    // Admins with a password count as active (`assertAdminLeft`).
    db.$client.prepare("UPDATE users SET password_hash = 'x'").run();
    const ottos = invite({ createdBy: otto.id });
    const tokens = invite({ createdBy: null });
    setUserAdmin(db, otto.id, false, admin.id);
    expect(row(ottos.invitation.id).revoked_at).not.toBeNull();
    setUserAdmin(db, otto.id, true, admin.id);
    expect(await failure(() => lookupAccountLink(db, ottos.token))).toBe("link_invalid");
    expect(await failure(redeem(ottos.token))).toBe("link_invalid");
    expect(await failure(redeem(tokens.token))).toBe("ok");
  });

  test("an invitation whose issuer is no longer an active admin is refused even if it was not revoked", async () => {
    const otto = addHuman(db, "otto", { isAdmin: true });
    const { token } = invite({ createdBy: otto.id });
    db.$client.prepare("UPDATE users SET is_admin = 0 WHERE id = ?").run(otto.id);
    expect(await failure(() => lookupAccountLink(db, token))).toBe("link_invalid");
    expect(await failure(redeem(token))).toBe("link_invalid");
    expect(userCount()).toBe(2);
    db.$client.prepare("UPDATE users SET is_admin = 1 WHERE id = ?").run(otto.id);
    expect(await failure(redeem(token))).toBe("ok");
  });
});
