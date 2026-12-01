// Cast and the "seen until" mark via the API (ADR 0025): permissions, paging, filters, counters.
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

type Item = { assetId: string; slug: string; state: string; type: string; url: string };

/** Project Moonbase with an agent, viewer Vera, editor Robin and Anna without membership. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  await t.api("POST", "/projects", { name: "Other" });
  const bot = t.token(t.agent("comfy-bot").id);
  const vera = t.user("vera", { projects: { moonbase: "viewer" } });
  const robin = t.user("robin", { projects: { moonbase: "editor" } });
  const anna = t.user("anna", { projects: { other: "viewer" } });
  const png = await t.upload("png", "image/png");
  const wav = await t.upload("RIFF....WAVEfmt ", "audio/wav");
  async function asset(name: string, sha256: string, path: string) {
    const res = await bot.request("POST", "/assets", {
      project: "moonbase",
      name,
      version: { files: [{ path, sha256, role: "main" }] },
    });
    expect(res.status).toBe(201);
    return res.body as { id: string; slug: string; type: string };
  }
  return { ...t, bot, vera, robin, anna, png, wav, asset };
}

describe("GET /projects/{project}/cast", () => {
  test("a viewer reads the cast with url, counters and asOf; paging, state and type", async () => {
    const { vera, asset, png, wav } = await setup();
    const a = await asset("Anchor", png, "anchor.png");
    const b = await asset("Bug", png, "bug.png");
    const c = await asset("Bang", wav, "bang.wav");

    const all = await vera.request("GET", "/projects/moonbase/cast");
    expect(all.status).toBe(200);
    expect((all.body.items as Item[]).map((i) => i.assetId).sort()).toEqual(
      [a.id, b.id, c.id].sort(),
    );
    expect((all.body.items as Item[]).every((i) => i.state === "new")).toBe(true);
    expect(all.body.items[0].url).toMatch(/^http:\/\/localhost:3000\/p\/moonbase\/a\//);
    // `waitingRef` only exists with `waiting`.
    expect(all.body.items[0].waitingRef).toBeNull();
    expect(all.body.counts).toEqual({
      waiting: 0,
      new: 3,
      in_game: 0,
      needed: 0,
      left_game: 0,
      never: 0,
    });
    expect(all.body.nextCursor).toBeNull();
    expect(all.body.seenAt).toBeNull();
    expect(typeof all.body.asOf).toBe("string");

    // Paging: two pages, every asset once.
    const first = await vera.request("GET", "/projects/moonbase/cast?limit=2");
    expect(first.body.items).toHaveLength(2);
    expect(typeof first.body.nextCursor).toBe("string");
    const second = await vera.request(
      "GET",
      `/projects/moonbase/cast?limit=2&cursor=${first.body.nextCursor}`,
    );
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    expect([...first.body.items, ...second.body.items].map((i: Item) => i.assetId).sort()).toEqual(
      [a.id, b.id, c.id].sort(),
    );

    // Filter: `state` leaves the counters untouched, `type` restricts them.
    const never = await vera.request("GET", "/projects/moonbase/cast?state=never");
    expect(never.body.items).toEqual([]);
    expect(never.body.counts.new).toBe(3);
    const audio = await vera.request("GET", "/projects/moonbase/cast?type=audio");
    expect(audio.body.items.map((i: Item) => i.assetId)).toEqual([c.id]);
    expect(audio.body.counts.new).toBe(1);

    expect((await vera.request("GET", "/projects/moonbase/cast?state=bogus")).status).toBe(400);
    expect((await vera.request("GET", "/projects/moonbase/cast?cursor=xx")).status).toBe(422);
  });

  test("without membership and for an unknown project 404", async () => {
    const { anna, vera } = await setup();
    const hidden = await anna.request("GET", "/projects/moonbase/cast");
    const unknown = await vera.request("GET", "/projects/does-not-exist/cast");
    expect([hidden.status, unknown.status]).toEqual([404, 404]);
    expect(hidden.body.error.code).toBe("not_found");
    expect(unknown.body.error.code).toBe("not_found");
  });

  test("a token with `read` reads, one without the scope does not, the admin token has no user", async () => {
    const { bot, token, agent, api } = await setup();
    expect((await bot.request("GET", "/projects/moonbase/cast")).status).toBe(200);
    const writeOnly = token(agent("writer").id, { scopes: ["write"] });
    const denied = await writeOnly.request("GET", "/projects/moonbase/cast");
    expect([denied.status, denied.body.error.code]).toEqual([403, "insufficient_scope"]);
    expect((await api("GET", "/projects/moonbase/cast")).status).toBe(403);
  });

  test("a token restricted to another project: 404", async () => {
    const { token, agent } = await setup();
    const limited = token(agent("only-other").id, { projects: ["other"] });
    const res = await limited.request("GET", "/projects/moonbase/cast");
    expect([res.status, res.body.error.code]).toEqual([404, "not_found"]);
  });
});

describe("PUT /projects/{project}/seen", () => {
  test("a viewer sets the mark; it lowers `new`, never goes backwards and is not in the audit log", async () => {
    const { vera, asset, png, api } = await setup();
    await asset("Anchor", png, "anchor.png");
    const before = await vera.request("GET", "/projects/moonbase/cast");
    expect(before.body.counts.new).toBe(1);
    const auditBefore = (await api("GET", "/audit?limit=200")).body.items.length;

    const set = await vera.request("PUT", "/projects/moonbase/seen", {
      until: before.body.asOf,
    });
    expect(set.status).toBe(200);
    expect(set.body.seenAt).toBe(before.body.asOf);

    const after = await vera.request("GET", "/projects/moonbase/cast");
    expect(after.body.counts.new).toBe(0);
    expect(after.body.items[0].state).toBe("never");
    expect(after.body.seenAt).toBe(before.body.asOf);

    // Backwards changes nothing, the future counts as now.
    const back = await vera.request("PUT", "/projects/moonbase/seen", {
      until: "2020-01-01T00:00:00.000Z",
    });
    expect(back.body.seenAt).toBe(before.body.asOf);
    const future = await vera.request("PUT", "/projects/moonbase/seen", {
      until: "2999-01-01T00:00:00.000Z",
    });
    expect(Date.parse(future.body.seenAt)).toBeLessThanOrEqual(Date.now());

    expect((await api("GET", "/audit?limit=200")).body.items).toHaveLength(auditBefore);
    const counts = await vera.request("GET", "/cast/counts");
    expect(counts.body.items).toEqual([
      expect.objectContaining({
        projectSlug: "moonbase",
        counts: expect.objectContaining({ new: 0 }),
      }),
    ]);
  });

  test("`until` must be an ISO time", async () => {
    const { vera } = await setup();
    for (const body of [{}, { until: "yesterday" }, { until: "2026-11-28T09:00:00Z", x: 1 }]) {
      expect((await vera.request("PUT", "/projects/moonbase/seen", body)).status).toBe(400);
    }
  });

  test("without membership 404 as for an unknown project, without a trace", async () => {
    const { anna, vera, db } = await setup();
    const until = new Date().toISOString();
    const hidden = await anna.request("PUT", "/projects/moonbase/seen", { until });
    const unknown = await vera.request("PUT", "/projects/does-not-exist/seen", { until });
    expect([hidden.status, unknown.status]).toEqual([404, 404]);
    expect(hidden.body.error.code).toBe("not_found");
    expect(db.$client.prepare("SELECT count(*) AS n FROM project_seen").get()).toEqual({ n: 0 });
  });

  test("every API token: 403 token_not_allowed, even with all scopes; the admin token has no user", async () => {
    const { bot, token, robin, api } = await setup();
    const until = new Date().toISOString();
    const res = await bot.request("PUT", "/projects/moonbase/seen", { until });
    expect([res.status, res.body.error.code]).toEqual([403, "token_not_allowed"]);
    const personal = token(robin.id);
    const mine = await personal.request("PUT", "/projects/moonbase/seen", { until });
    expect([mine.status, mine.body.error.code]).toEqual([403, "token_not_allowed"]);
    expect((await api("PUT", "/projects/moonbase/seen", { until })).status).toBe(403);
  });
});

describe("GET /cast/counts", () => {
  const NONE = { waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 };

  test("per user and project every state and the sync: the same numbers as the project's cast", async () => {
    const { vera, robin, asset, png, wav } = await setup();
    const anchor = await asset("Anchor", png, "anchor.png");
    const bug = await asset("Bug", png, "bug.png");
    const bang = await asset("Bang", wav, "bang.wav");

    // Without a sync: everything unjudged is new, `syncedAt` is missing.
    const first = await vera.request("GET", "/cast/counts");
    expect(first.status).toBe(200);
    expect(first.body.items).toEqual([
      {
        projectId: expect.any(String),
        projectSlug: "moonbase",
        counts: { ...NONE, new: 3 },
        syncedAt: null,
      },
    ]);

    // Anchor and Bug go into the game, Bug drops out again; Bang is approved.
    const sync = (...inGame: { slug: string }[]) =>
      robin.request("PUT", "/projects/moonbase/usage", {
        entries: inGame.map((a) => ({ asset: a.slug, version: 1, path: `${a.slug}.png` })),
      });
    expect((await sync(anchor, bug)).status).toBe(200);
    const synced = await sync(anchor);
    expect(synced.status).toBe(200);
    const approved = await robin.request("POST", `/assets/${bang.id}/versions/1/status`, {
      status: "approved",
    });
    expect(approved.status).toBe(200);
    // Vera does the pass; `asOf` is 1 ms before the query and must be after the sync.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const before = await vera.request("GET", "/projects/moonbase/cast");
    await vera.request("PUT", "/projects/moonbase/seen", { until: before.body.asOf });
    await asset("New", png, "new.png");

    const forVera = await vera.request("GET", "/cast/counts");
    expect(forVera.body.items).toEqual([
      {
        projectId: expect.any(String),
        projectSlug: "moonbase",
        counts: { waiting: 0, new: 1, in_game: 1, needed: 0, left_game: 1, never: 1 },
        syncedAt: synced.body.syncedAt,
      },
    ]);
    const cast = await vera.request("GET", "/projects/moonbase/cast");
    expect(forVera.body.items[0].counts).toEqual(cast.body.counts);
    expect(forVera.body.items[0].syncedAt).toBe(cast.body.syncedAt);
    expect(typeof forVera.body.items[0].syncedAt).toBe("string");

    // The numbers are the user's: Robin has not done a pass, everything unjudged is new to him (he approved Bang
    // himself).
    const forRobin = await robin.request("GET", "/cast/counts");
    const castForRobin = await robin.request("GET", "/projects/moonbase/cast");
    expect(forRobin.body.items[0].counts).toEqual(castForRobin.body.counts);
    expect(forRobin.body.items[0].counts).toEqual({ ...NONE, new: 3, never: 1 });
    expect(forRobin.body.items[0].syncedAt).toBe(forVera.body.items[0].syncedAt);
  });

  test("only visible projects, with a token as in the inbox; without a user or without `read` 403", async () => {
    const { vera, robin, anna, bot, token, agent, asset, png, api } = await setup();
    await asset("Anchor", png, "anchor.png");
    await asset("Bug", png, "bug.png");

    const cast = await vera.request("GET", "/projects/moonbase/cast");
    // The mark is personal: Vera sees 0 afterwards, Robin still 2.
    await vera.request("PUT", "/projects/moonbase/seen", { until: cast.body.asOf });
    expect((await vera.request("GET", "/cast/counts")).body.items[0].counts.new).toBe(0);
    expect((await robin.request("GET", "/cast/counts")).body.items[0].counts.new).toBe(2);

    expect((await anna.request("GET", "/cast/counts")).body.items).toEqual([
      expect.objectContaining({ projectSlug: "other", counts: NONE, syncedAt: null }),
    ]);

    // An agent token sees all projects, a restricted one only its own.
    expect((await bot.request("GET", "/cast/counts")).body.items).toHaveLength(2);
    const limited = token(agent("only-other").id, { projects: ["other"] });
    expect((await limited.request("GET", "/cast/counts")).body.items).toEqual([
      expect.objectContaining({ projectSlug: "other" }),
    ]);
    const writeOnly = token(agent("writer").id, { scopes: ["write"] });
    expect((await writeOnly.request("GET", "/cast/counts")).status).toBe(403);
    // The admin token has no user the numbers could belong to.
    expect((await api("GET", "/cast/counts")).status).toBe(403);
  });
});
