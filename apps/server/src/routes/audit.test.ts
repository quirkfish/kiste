// GET /audit (F-75, ADR 0018): who may read, the filters, paging and the form of the entries.
import type { AuditChangeAction, AuditContext, AuditEvent } from "@kiste/core";
import { AUDIT_CATALOG, type AuditTargetType, actionsWithPrefix } from "@kiste/core";
import { createProject, recordAccess, recordAudit, schema } from "@kiste/core/db";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

// The clock only runs forward and starts in the future: `newId()` keeps the timestamp monotonic (see audit.test.ts in
// core); this way every row carries the time the test set.
let clock = Math.ceil((Date.now() + 365 * DAY) / DAY) * DAY;
const advance = (ms: number) => {
  clock += ms;
  vi.setSystemTime(clock);
};
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
});
afterAll(() => {
  vi.useRealTimers();
});

type Item = {
  id: string;
  at: string;
  action: string;
  actor: {
    auth: string;
    id: string | null;
    handle: string | null;
    kind: string | null;
    disabled: boolean;
  };
  project: { id: string; slug: string | null } | null;
  target: { type: string; id: string; ref: string | null } | null;
  details: Record<string, unknown>;
  count: number;
  lastAt: string | null;
  requestId: string | null;
  via: string;
};

const ctx = (
  actorId: string | null,
  auth: AuditContext["auth"] = "session",
  tokenId: string | null = null,
): AuditContext => ({ auth, actorId, tokenId, via: "direct", requestId: "req-1" });

/** A change with empty `details`; the target type follows the catalog. */
function change(
  action: AuditChangeAction,
  projectId: string | null,
  targetId = "t1",
): AuditEvent<AuditChangeAction> {
  const type = AUDIT_CATALOG[action].target as AuditTargetType | null;
  return {
    action,
    projectId,
    target: type ? { type, id: targetId, ref: `ref-${targetId}` } : null,
    details: {},
  } as AuditEvent<AuditChangeAction>;
}

/**
 * Two projects, the admin session `boss`, Anna (editor), Bert (project admin) and an agent; plus a few rows, each one
 * minute after the previous one. Without an audit context the core functions create no rows themselves.
 */
function seed() {
  const t = testApp();
  const space = createProject(t.db, { name: "Moonbase" });
  const other = createProject(t.db, { name: "Other" });
  const chefin = t.user("boss", { isAdmin: true });
  const anna = t.user("anna", { projects: { moonbase: "editor" } });
  const bert = t.user("bert", { projects: { moonbase: "project_admin" } });
  const bot = t.agent("comfy-bot");
  const write = (audit: AuditContext, event: AuditEvent<AuditChangeAction>) => {
    advance(MINUTE);
    recordAudit(t.db, audit, () => event);
  };
  return { t, space, other, chefin, anna, bert, bot, write };
}

const page = async (t: ReturnType<typeof testApp>, query = "") => {
  const res = await t.api<{ items: Item[]; nextCursor?: string }>("GET", `/audit${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};

describe("access", () => {
  test("401 without sign-in, 403 for every API token and every session without admin rights, 200 for admins", async () => {
    const { t, chefin, anna, bert, bot } = seed();
    const res = await t.app.request("/api/v1/audit");
    expect(res.status).toBe(401);

    // A token with all scopes, also the admin session's personal token, also an agent's.
    for (const token of [t.token(chefin.id), t.token(anna.id), t.token(bot.id)]) {
      const r = await token.request("GET", "/audit");
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe("token_not_allowed");
    }
    // Editor and project admin: project admins do not read the audit log.
    for (const member of [anna, bert]) {
      const r = await member.request("GET", "/audit");
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe("admin_required");
    }
    expect((await chefin.request("GET", "/audit")).status).toBe(200);
    expect((await t.api("GET", "/audit")).status).toBe(200);
  });

  test("the permission check comes before validation and project: a non-admin learns nothing", async () => {
    const { t, anna, bert, chefin } = seed();
    for (const query of [
      "?project=does-not-exist",
      "?project=moonbase",
      "?limit=9999",
      "?action=x",
    ]) {
      for (const member of [anna, bert]) {
        const r = await member.request("GET", `/audit${query}`);
        expect(r.status, query).toBe(403);
        expect(r.body.error.code).toBe("admin_required");
      }
      const r = await t.token(chefin.id).request("GET", `/audit${query}`);
      expect(r.body.error.code).toBe("token_not_allowed");
    }
    expect((await chefin.request("GET", "/audit?project=does-not-exist")).status).toBe(404);
  });
});

describe("Filter", () => {
  test("project, actor, action, prefix, target and time window, individually and combined", async () => {
    const { t, space, other, anna, bot, write } = seed();
    write(ctx(anna.id), change("asset.archived", space.id, "a1"));
    write(ctx(anna.id), change("asset.unarchived", space.id, "a1"));
    const mid = new Date(clock + 1).toISOString();
    write(ctx(bot.id, "token"), change("version.created", space.id, "v1"));
    write(ctx(anna.id), change("asset.archived", other.id, "a2"));
    write(ctx(null, "admin"), change("member.removed", space.id, anna.id));
    write(ctx(null, "admin"), change("user.disabled", null, bot.id));
    const end = new Date(clock + 1).toISOString();
    advance(MINUTE);

    const actions = async (query: string) => (await page(t, query)).items.map((i) => i.action);
    expect(await actions("")).toEqual([
      "user.disabled",
      "member.removed",
      "asset.archived",
      "version.created",
      "asset.unarchived",
      "asset.archived",
    ]);
    expect(await actions("?project=moonbase")).toEqual([
      "member.removed",
      "version.created",
      "asset.unarchived",
      "asset.archived",
    ]);
    // ID and slug alike
    expect(await actions(`?project=${other.id}`)).toEqual(["asset.archived"]);
    expect(await actions(`?actor=${anna.id}`)).toEqual([
      "asset.archived",
      "asset.unarchived",
      "asset.archived",
    ]);
    expect(await actions("?actor=comfy-bot")).toEqual(["version.created"]);
    expect(await actions("?action=asset.archived")).toEqual(["asset.archived", "asset.archived"]);
    expect(await actions("?action=asset.")).toEqual([
      "asset.archived",
      "asset.unarchived",
      "asset.archived",
    ]);
    expect(actionsWithPrefix("member.").length).toBeGreaterThan(1);
    expect(await actions("?action=member.")).toEqual(["member.removed"]);
    expect(await actions("?target=asset:a1")).toEqual(["asset.unarchived", "asset.archived"]);
    expect(await actions(`?target=user:${bot.id}`)).toEqual(["user.disabled"]);
    expect(await actions(`?from=${mid}`)).toEqual([
      "user.disabled",
      "member.removed",
      "asset.archived",
      "version.created",
    ]);
    expect(await actions(`?to=${mid}`)).toEqual(["asset.unarchived", "asset.archived"]);
    expect(await actions(`?from=${mid}&to=${end}`)).toHaveLength(4);
    expect(await actions(`?project=moonbase&actor=anna&action=asset.&from=${mid}`)).toEqual([]);
    expect(await actions(`?project=moonbase&actor=anna&action=asset.&to=${mid}`)).toEqual([
      "asset.unarchived",
      "asset.archived",
    ]);
    expect(
      await actions(`?project=moonbase&actor=anna&action=asset.archived&target=asset:a1&to=${end}`),
    ).toEqual(["asset.archived"]);
  });

  test("actor by ID and handle, also disabled; an unknown one gives an empty list", async () => {
    const { t, space, bot, write } = seed();
    write(ctx(bot.id, "token"), change("version.created", space.id, "v1"));
    t.db.$client.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").run(clock, bot.id);
    for (const actor of [bot.id, "comfy-bot"]) {
      const body = await page(t, `?actor=${actor}`);
      expect(body.items.map((i) => i.action)).toEqual(["version.created"]);
      expect(body.items[0]?.actor).toMatchObject({ disabled: true, kind: "agent" });
    }
    expect(await page(t, "?actor=nobody")).toEqual({ items: [] });
  });

  test("400 for invalid filters, 404 for an unknown project", async () => {
    const { t } = seed();
    const invalid = [
      "?action=asset.doesnotexist",
      "?action=doesnotexist.",
      "?action=asset",
      "?action=",
      "?target=doesnotexist:x",
      "?target=asset",
      "?target=asset:",
      "?target=:x",
      "?from=gestern",
      "?from=2030-01-02T00:00:00Z&to=2030-01-01T00:00:00Z",
      "?from=2030-01-01T00:00:00Z&to=2030-01-01T00:00:00Z",
      "?limit=201",
      "?limit=0",
    ];
    for (const query of invalid) {
      const r = await t.api("GET", `/audit${encodeURI(query)}`);
      expect(r.status, query).toBe(400);
      expect(r.body.error.code).toBe("validation_failed");
    }
    const r = await t.api("GET", "/audit?project=does-not-exist");
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe("not_found");
    expect((await t.api("GET", "/audit?limit=200")).status).toBe(200);
  });
});

describe("paging", () => {
  test("pages without duplicates and gaps; nextCursor is missing at the end; new rows shift nothing", async () => {
    const { t, space, anna, write } = seed();
    for (let i = 0; i < 7; i++) write(ctx(anna.id), change("asset.archived", space.id, `a${i}`));
    const all = (await page(t, "?limit=200")).items.map((i) => i.id);
    expect(all).toHaveLength(7);

    const first = await page(t, "?limit=3");
    expect(first.items.map((i) => i.id)).toEqual(all.slice(0, 3));
    expect(first.nextCursor).toBe(all[2]);
    // New rows between the pages land in front, not on page 2.
    write(ctx(anna.id), change("asset.unarchived", space.id, "new"));
    const second = await page(t, `?limit=3&cursor=${first.nextCursor}`);
    expect(second.items.map((i) => i.id)).toEqual(all.slice(3, 6));
    const third = await page(t, `?limit=3&cursor=${second.nextCursor}`);
    expect(third.items.map((i) => i.id)).toEqual(all.slice(6));
    expect(third.nextCursor).toBeUndefined();
    expect("nextCursor" in third).toBe(false);
    // Exactly one full last page: no cursor there either.
    const exact = await page(t, `?limit=4&cursor=${all[2]}`);
    expect(exact.items.map((i) => i.id)).toEqual(all.slice(3));
    expect(exact.nextCursor).toBeUndefined();
  });
});

describe("entries", () => {
  test("snapshot for deleted users and projects; current slug and state where they exist", async () => {
    const { t, space, anna, write } = seed();
    write(ctx(anna.id), change("asset.archived", space.id, "a1"));
    const annaAt = new Date(clock).toISOString();
    // A user and a project that no longer exist afterwards.
    t.db
      .insert(schema.users)
      .values({ id: "gone", handle: "gone", name: "Gone", kind: "human" })
      .run();
    write(ctx("gone"), change("asset.archived", "project-gone", "a2"));
    t.db.$client.prepare("DELETE FROM users WHERE id = 'gone'").run();
    // Anna is disabled, the project renamed: the row shows today's slug and state.
    t.db.$client.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").run(clock, anna.id);
    t.db.$client.prepare("UPDATE projects SET slug = 'new' WHERE id = ?").run(space.id);

    const [gone, annas] = (await page(t)).items;
    expect(gone).toMatchObject({
      action: "asset.archived",
      actor: { auth: "session", id: "gone", handle: "gone", kind: null, disabled: false },
      project: { id: "project-gone", slug: null },
      target: { type: "asset", id: "a2", ref: "ref-a2" },
    });
    expect(annas).toEqual({
      id: expect.any(String),
      at: expect.any(String),
      action: "asset.archived",
      actor: { auth: "session", id: anna.id, handle: "anna", kind: "human", disabled: true },
      via: "direct",
      project: { id: space.id, slug: "new" },
      target: { type: "asset", id: "a1", ref: "ref-a1" },
      details: {},
      count: 1,
      lastAt: null,
      requestId: "req-1",
    });
    expect(annas?.at).toBe(annaAt);
  });

  test("without dedupe_key, expires_at and token ID; admin token rows without a user", async () => {
    const { t, space, anna, write } = seed();
    const token = t.token(anna.id);
    advance(MINUTE);
    for (let i = 0; i < 2; i++) {
      recordAccess(t.db, ctx(anna.id, "token", token.id), {
        action: "file.downloaded",
        projectId: space.id,
        target: { type: "version", id: "v1", ref: "moonbase/anchor@1" },
        details: { number: 1, path: "a.png" },
      });
    }
    write(ctx(null, "admin"), change("project.archived", space.id, space.id));
    const res = await t.app.request("/api/v1/audit", {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    const text = await res.text();
    expect(text).not.toContain(token.id);
    for (const key of ["dedupe", "expires", "tokenId", "token_id", "tokenPrefix"]) {
      expect(text).not.toContain(key);
    }
    const [admin, access] = (JSON.parse(text) as { items: Item[] }).items;
    expect(admin?.actor).toEqual({
      auth: "admin",
      id: null,
      handle: null,
      kind: null,
      disabled: false,
    });
    expect(access).toMatchObject({
      action: "file.downloaded",
      actor: { auth: "token", id: anna.id, handle: "anna", kind: "human" },
      count: 2,
      details: { number: 1, path: "a.png" },
    });
    expect(typeof access?.lastAt).toBe("string");
  });
});
