// Einladungen (F-71, ADR 0017): nur der Hash in der Datenbank, Einmaligkeit unter Parallelität, Ablauf, Widerruf,
// Rollback und die Reihenfolge billig vor teuer.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash } from "@node-rs/argon2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { addHuman } from "../../test/humans.ts";
import { newId } from "../index.ts";
import { hashSecret } from "../secrets.ts";
import {
  createInvitation,
  createProject,
  type Db,
  listInvitations,
  listMembers,
  lookupAccountLink,
  openDb,
  type RedeemInput,
  redeemAccountLink,
  revokeInvitation,
  setProjectArchived,
} from "./index.ts";

// Zähler um `hash`: Die Originalfunktion läuft weiter, gezählt wird jeder Aufruf.
vi.mock("@node-rs/argon2", async (original) => {
  const actual = await original<typeof import("@node-rs/argon2")>();
  return { ...actual, hash: vi.fn(actual.hash) };
});
const hashCalls = () => vi.mocked(hash).mock.calls.length;

const PASSWORD = "ein-langes-passwort-123";
const DAY = 24 * 60 * 60 * 1000;

let db: Db;
let admin: ReturnType<typeof addHuman>;

beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-links-")), "data"));
  admin = addHuman(db, "rainer", { isAdmin: true });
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

test("in der Datenbank liegt nur der SHA-256; das Token ist inv_ plus 43 Zeichen base64url", () => {
  const { token, invitation } = invite({ createdBy: admin.id, note: "für Anna" });
  expect(token).toMatch(/^inv_[A-Za-z0-9_-]{43}$/);
  const stored = row(invitation.id);
  expect(stored.token_sha256).toBe(hashSecret(token));
  expect(Object.values(stored).some((v) => typeof v === "string" && v.includes(token))).toBe(false);
  expect(JSON.stringify(invitation)).not.toContain(token);
  expect(JSON.stringify(invitation)).not.toContain(hashSecret(token));
});

describe("Einmaligkeit", () => {
  test("zwei gleichzeitige Annahmen desselben Links: genau eine gelingt, ohne weitere Sperre", async () => {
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
    const winner = (won[0] as PromiseFulfilledResult<{ id: string }>).value;
    expect(row(invitation.id).used_by).toBe(winner.id);
  });

  test("ein benutzter Link löst kein zweites Mal ein", async () => {
    const { token } = invite();
    await redeem(token);
    expect(await failure(redeem(token, { handle: "bert" }))).toBe("link_invalid");
    expect(await failure(() => lookupAccountLink(db, token))).toBe("link_invalid");
  });
});

describe("Ablauf", () => {
  test("bei now = expires_at abgelaufen, eine Millisekunde früher gültig", async () => {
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

  test("läuft er zwischen Nachschlagen und Claim ab, bleibt used_at leer (der Claim prüft den Ablauf)", async () => {
    const { token, invitation } = invite();
    lookupAccountLink(db, token);
    const pending = redeem(token);
    // Während Argon2 läuft: Ablauf in die Vergangenheit.
    db.$client
      .prepare("UPDATE account_links SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 1000, invitation.id);
    expect(await failure(pending)).toBe("link_invalid");
    expect(row(invitation.id).used_at).toBeNull();
    expect(userCount()).toBe(1);
  });
});

describe("Widerruf", () => {
  test("zwischen Nachschlagen und Claim widerrufen: die Annahme scheitert", async () => {
    const { token, invitation } = invite();
    lookupAccountLink(db, token);
    const pending = redeem(token);
    revokeInvitation(db, invitation.id);
    expect(await failure(pending)).toBe("link_invalid");
    expect(row(invitation.id).used_at).toBeNull();
    expect(await failure(() => lookupAccountLink(db, token))).toBe("link_invalid");
  });

  test("idempotent; ein benutzter Link bleibt benutzt; unbekannte ID und Reset-Zeile sind not_found", async () => {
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

/** Eine Reset-Zeile direkt in der Datenbank (der Zweig kommt mit #201); liefert die ID, `token` das Token. */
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
  test("zwei Links, derselbe Handle parallel: einer gelingt, der andere endet mit handle_taken und bleibt gültig", async () => {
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

  test("scheitert die Mitgliedschaft nach dem Claim, rollt alles zurück und der Link bleibt gültig", async () => {
    const project = createProject(db, { name: "Space Boys" });
    const { token, invitation } = invite({
      createdBy: null,
      memberships: [{ project: project.id, role: "editor" }],
    });
    db.$client.exec(`CREATE TRIGGER fail_member BEFORE INSERT ON project_members
      BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
    await expect(redeem(token)).rejects.toThrow("kaputt");
    expect(userCount()).toBe(1);
    expect(row(invitation.id).used_at).toBeNull();
    db.$client.exec("DROP TRIGGER fail_member");
    expect(lookupAccountLink(db, token).kind).toBe("invite");
    expect(await failure(redeem(token))).toBe("ok");
  });
});

test("billig vor teuer: ungültige Eingaben rufen Argon2 nie auf, die gültige Annahme genau einmal", async () => {
  const valid = invite();
  const used = invite();
  await redeem(used.token, { handle: "used" });
  const expired = invite({ createdBy: null, expiresInDays: 1 }, new Date(Date.now() - 2 * DAY));
  const revoked = invite();
  revokeInvitation(db, revoked.invitation.id);
  vi.mocked(hash).mockClear();

  const cases: [string, Promise<unknown>][] = [
    ["link_invalid", redeem("inv_unbekannt")],
    ["link_invalid", redeem(used.token)],
    ["link_invalid", redeem(expired.token)],
    ["link_invalid", redeem(revoked.token)],
    ["handle_taken", redeem(valid.token, { handle: "rainer" })],
    ["handle_reserved", redeem(valid.token, { handle: "admin" })],
    ["password_too_short", redeem(valid.token, { password: "elf-zeichen" })],
    ["invalid", redeem(valid.token, { handle: undefined })],
    ["invalid", redeem(valid.token, { name: undefined })],
    ["invalid", redeem(valid.token, { name: "  " })],
  ];
  for (const [reason, pending] of cases) expect(await failure(pending)).toBe(reason);
  expect(hashCalls()).toBe(0);

  await redeem(valid.token);
  expect(hashCalls()).toBe(1);
});

describe("Ausstellen", () => {
  test("vor dem Setup: setup_required, nichts angelegt; Annahme ohne Menschen: link_invalid", async () => {
    const fresh = openDb(join(mkdtempSync(join(tmpdir(), "kiste-links-")), "data"));
    expect(await failure(() => createInvitation(fresh, { createdBy: null }))).toBe(
      "setup_required",
    );
    const count = () =>
      (fresh.$client.prepare("SELECT count(*) AS n FROM account_links").get() as { n: number }).n;
    expect(count()).toBe(0);
    const token = "inv_direkt";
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

  test("Mitgliedschaften per ID und Slug, archiviert zählt; sie entstehen mit dem Konto", async () => {
    const a = createProject(db, { name: "Space Boys" });
    const b = createProject(db, { name: "Archiv" });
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
    const user = await redeem(token);
    expect(listMembers(db, a.id).map((m) => [m.user.id, m.role])).toEqual([[user.id, "editor"]]);
    expect(listMembers(db, b.id).map((m) => [m.user.id, m.role])).toEqual([[user.id, "viewer"]]);
  });

  test("doppeltes oder unbekanntes Projekt, falsche Rolle, Laufzeit oder zu lange Notiz: invalid", async () => {
    const a = createProject(db, { name: "Space Boys" });
    for (const input of [
      {
        memberships: [
          { project: a.id, role: "editor" as const },
          { project: a.slug, role: "viewer" as const },
        ],
      },
      { memberships: [{ project: "unbekannt", role: "editor" as const }] },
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

  test("Ausstellen löscht Zeilen, die vor mehr als 30 Tagen abgelaufen sind, und lässt jüngere und offene stehen", () => {
    const now = new Date("2026-10-21T10:00:00Z");
    const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY);
    // Laufzeit 1 Tag: abgelaufen vor 31 bzw. 29 Tagen.
    const old = invite({ createdBy: null, expiresInDays: 1 }, at(32)).invitation;
    const recent = invite({ createdBy: null, expiresInDays: 1 }, at(30)).invitation;
    const open = invite({ createdBy: null }, at(1)).invitation;
    invite({ createdBy: null }, now);
    const ids = listInvitations(db, now).map((i) => i.id);
    expect(ids).not.toContain(old.id);
    expect(ids).toContain(recent.id);
    expect(ids).toContain(open.id);
  });

  test("die Liste: neueste zuerst, Status in allen vier Zuständen, Aussteller und Benutzer", async () => {
    const used = invite({ createdBy: admin.id });
    const user = await redeem(used.token);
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
    expect(first?.createdBy).toMatchObject({ id: admin.id, handle: "rainer" });
    expect(first?.usedBy).toMatchObject({ id: user.id, handle: "anna", kind: "human" });
    expect(list[0]?.createdBy).toBeNull();
  });
});

describe("Nachschlagen und Annahme", () => {
  test("lookup nennt Art, Ablauf, Namensvorschlag und Aussteller und verbraucht nichts", () => {
    const { token, invitation } = invite({
      createdBy: admin.id,
      note: "geheim",
      suggestedName: "Anna Beispiel",
    });
    for (let i = 0; i < 3; i++) {
      expect(lookupAccountLink(db, token)).toEqual({
        kind: "invite",
        expiresAt: invitation.expiresAt,
        suggestedName: "Anna Beispiel",
        invitedBy: { handle: "rainer", name: "rainer" },
      });
    }
    expect(row(invitation.id).used_at).toBeNull();
    expect(lookupAccountLink(db, invite().token).invitedBy).toBeNull();
  });

  test("der neue Benutzer ist Mensch, nie Admin, mit Passwort-Hash", async () => {
    const user = await redeem(invite().token, { handle: "anna", name: " Anna " });
    expect(user).toMatchObject({ handle: "anna", name: "Anna", kind: "human", isAdmin: false });
    const stored = db.$client
      .prepare("SELECT password_hash FROM users WHERE id = ?")
      .get(user.id) as { password_hash: string };
    expect(stored.password_hash).toMatch(/^\$argon2id\$/);
  });

  test("eine Reset-Zeile ist bis #201 ungültig", async () => {
    insertReset("rst_token");
    expect(await failure(() => lookupAccountLink(db, "rst_token"))).toBe("link_invalid");
    expect(await failure(redeem("rst_token"))).toBe("link_invalid");
  });
});

test("die CHECK-Bedingung: reset ohne user_id und invite mit user_id scheitern an der Datenbank", () => {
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
