import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

/**
 * Fetches open feedback one millisecond after the changes before it: a request only reports what changed before its
 * time; what happens in the same millisecond comes with the next one.
 */
async function poll<T>(
  client: { request: (method: string, path: string) => Promise<T> },
  path: string,
) {
  await sleep(2);
  return client.request("GET", path);
}

/**
 * Project Moonbase, the agent `comfy-bot` with a token (all scopes), the humans Anna and Ben (sessions) and an image as
 * a blob.
 */
async function setup(options: { publicUrl?: string } = {}) {
  const t = testApp(options);
  await t.api("POST", "/projects", { name: "Moonbase" });
  const agent = t.agent("comfy-bot");
  const bot = t.token(agent.id);
  const anna = t.user("anna", { projects: { moonbase: "editor" } });
  const ben = t.user("ben", { projects: { moonbase: "editor" } });
  const sha256 = await t.upload("png", "image/png");
  const files = [{ path: "anchor.png", sha256, role: "main" }];
  // Referenced in Moonbase, so every client there may attach it (#34).
  await t.api("POST", "/assets", { project: "moonbase", name: "Seed", version: { files } });
  /** Asset with one version, created by `client`. */
  async function asset(client: typeof bot | typeof anna, name: string, project = "moonbase") {
    const { status, body } = await client.request("POST", "/assets", {
      project,
      name,
      version: { files },
    });
    expect(status).toBe(201);
    return body as { id: string; slug: string };
  }
  return { ...t, agent, bot, anna, ben, files, asset };
}

describe("GET /feedback/open", () => {
  test("agent uploads → human comments and rejects → agent sees both → new version and resolves → empty", async () => {
    const { bot, anna, files, asset } = await setup();
    const anchor = await asset(bot, "Anchor");
    expect((await poll(bot, "/feedback/open")).body.items).toEqual([]);

    const comment = await anna.request("POST", `/assets/${anchor.id}/comments`, {
      body: "The rust is too **orange**",
    });
    expect(comment.status).toBe(201);
    const rejected = await anna.request("POST", `/assets/${anchor.id}/versions/1/status`, {
      status: "rejected",
      reason: "Zu dark",
    });
    expect(rejected.status).toBe(200);

    const { status, body } = await poll(bot, "/feedback/open");
    expect(status).toBe(200);
    expect(body.nextCursor).toBeUndefined();
    expect(new Date(body.nextSince).getTime()).toBeLessThanOrEqual(Date.now());
    expect(body.items).toHaveLength(1);
    const [group] = body.items;
    expect(group).toMatchObject({
      kind: "asset",
      assetId: anchor.id,
      ref: "moonbase/anchor",
      name: "Anchor",
      currentVersion: 1,
      status: "rejected",
      url: "http://localhost:3000/p/moonbase/a/anchor",
      decision: null,
      rejection: {
        version: 1,
        reason: "Zu dark",
        rejectedBy: { handle: "anna", kind: "human" },
        url: "http://localhost:3000/p/moonbase/a/anchor?v=1",
      },
      threads: [
        {
          id: comment.body.id,
          version: 1,
          reasons: ["own_version"],
          // The link jumps to the thread in the web UI ("Comments" tab, ADR 0029).
          url: `http://localhost:3000/p/moonbase/a/anchor?v=1&thread=${comment.body.id}`,
          comments: [
            {
              id: comment.body.id,
              author: { handle: "anna" },
              body: "The rust is too **orange**",
              editedAt: null,
            },
          ],
        },
      ],
    });

    const next = await bot.request("POST", `/assets/${anchor.id}/versions`, { files });
    expect(next.status).toBe(201);
    const resolved = await bot.request("POST", `/comments/${comment.body.id}/resolve`, {
      version: 2,
    });
    expect(resolved.status).toBe(200);
    expect((await poll(bot, "/feedback/open")).body.items).toEqual([]);
  });

  test("anchored comments: the agent gets anchor and pixels (F-53, ADR 0013)", async () => {
    const { bot, anna, upload, drain } = await setup();
    // A ComfyUI PNG with a size read from the file (64 × 48 px).
    const png = await upload(
      new Uint8Array(
        readFileSync(
          new URL("../../../../packages/core/test/fixtures/comfyui.png", import.meta.url),
        ),
      ),
      "image/png",
    );
    const { body: image } = await bot.request("POST", "/assets", {
      project: "moonbase",
      name: "Image",
      version: { files: [{ path: "konzept.png", sha256: png, role: "main" }] },
    });
    await drain();
    const point = { kind: "point", x: 0.5, y: 0.25 };
    const placed = await anna.request("POST", `/assets/${image.id}/comments`, {
      body: "Rust too orange",
      anchor: point,
    });
    expect(placed.status).toBe(201);
    await anna.request("POST", `/assets/${image.id}/comments`, { body: "Too dark overall" });
    await anna.request("POST", `/assets/${image.id}/comments`, {
      body: "Reply",
      parentId: placed.body.id,
    });

    const { status, body } = await poll(bot, "/feedback/open");
    expect(status).toBe(200);
    expect(
      body.items[0].threads.map(
        (t: { comments: { body: string }[]; anchor: unknown; anchorPx: unknown }) => [
          t.comments.map((c) => c.body),
          t.anchor,
          t.anchorPx,
        ],
      ),
    ).toEqual([
      [["Rust too orange", "Reply"], point, { x: 32, y: 12 }],
      [["Too dark overall"], null, null],
    ]);
  });

  test("@mention of an agent on someone else's asset, also in a reply", async () => {
    const { bot, anna, ben, asset } = await setup();
    const cabin = await asset(anna, "Cabin");
    const buoy = await asset(ben, "Buoy");
    await anna.request("POST", `/assets/${cabin.id}/comments`, { body: "@comfy-bot render again" });
    const root = await ben.request("POST", `/assets/${buoy.id}/comments`, { body: "Too big" });
    await anna.request("POST", `/assets/${buoy.id}/comments`, {
      parentId: root.body.id,
      body: "@comfy-bot can do that",
    });

    const { body } = await poll(bot, "/feedback/open");
    expect(
      body.items.map(
        (g: { ref: string; threads: { reasons: string[]; comments: { body: string }[] }[] }) => [
          g.ref,
          g.threads.map((t) => [t.reasons, t.comments.map((c) => c.body)]),
        ],
      ),
    ).toEqual([
      ["moonbase/cabin", [[["mentioned"], ["@comfy-bot render again"]]]],
      ["moonbase/buoy", [[["mentioned"], ["Too big", "@comfy-bot can do that"]]]],
    ]);
    // It works the same for humans, with the session.
    await bot.request("POST", `/assets/${buoy.id}/comments`, { body: "@anna does that fit?" });
    const forAnna = await poll(anna, "/feedback/open");
    expect(forAnna.status).toBe(200);
    expect(forAnna.body.items.map((g: { ref: string }) => g.ref)).toEqual(["moonbase/buoy"]);
  });

  test('sets: keeping is no feedback; "None fits" comes once with `since`, without markings', async () => {
    const { bot, anna, files } = await setup();
    const set = await bot.request("POST", "/projects/moonbase/candidate-sets", {
      name: "Anchor-Run",
    });
    const added = await bot.request("POST", `/candidate-sets/${set.body.id}/candidates`, {
      candidates: [1, 2, 3].map((seed) => ({
        files,
        provenance: { seed, prompt: "rusty anchor" },
      })),
    });
    expect(added.status).toBe(201);
    const [one] = added.body.items as { id: string }[];
    const before = new Date().toISOString();

    // A human keeps a candidate: for the agent that is nothing new.
    const kept = await anna.request("POST", `/candidate-sets/${set.body.id}/promote`, {
      ids: [one?.id],
      target: { kind: "new-asset", name: "Anchor final" },
    });
    expect(kept.status).toBe(201);
    expect(
      (await poll(bot, `/feedback/open?since=${encodeURIComponent(before)}`)).body.items,
    ).toEqual([]);

    const decided = await anna.request("PUT", `/candidate-sets/${set.body.id}/decision`, {
      kind: "none",
      reasons: ["style"],
      note: "Zu glatt",
    });
    expect(decided.status).toBe(200);
    const first = await poll(bot, `/feedback/open?since=${encodeURIComponent(before)}`);
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(1);
    expect(first.body.items[0]).toMatchObject({
      kind: "candidate_set",
      ref: "moonbase/anchor-run",
      currentVersion: null,
      status: null,
      url: "http://localhost:3000/p/moonbase/sets/anchor-run",
      threads: [],
      rejection: null,
      decision: {
        kind: "none",
        pick: null,
        reasons: ["style"],
        note: "Zu glatt",
        by: { handle: "anna" },
      },
    });
    expect(Object.keys(first.body.items[0]).sort()).toEqual(
      [
        "assetId",
        "currentVersion",
        "decision",
        "kind",
        "name",
        "oldestAt",
        "raw",
        "ref",
        "rejection",
        "status",
        "threads",
        "url",
      ].sort(),
    );

    const next = await poll(
      bot,
      `/feedback/open?since=${encodeURIComponent(first.body.nextSince)}`,
    );
    expect(next.body.items).toEqual([]);
  });

  test("archived assets and projects do not appear", async () => {
    const { api, join, bot, anna, asset } = await setup();
    await api("POST", "/projects", { name: "Other" });
    join(anna, "other", "project_admin");
    const anchor = await asset(bot, "Anchor");
    const buoy = await asset(bot, "Buoy", "other");
    for (const a of [anchor, buoy]) {
      await anna.request("POST", `/assets/${a.id}/comments`, { body: "Bitte heller" });
    }
    const refs = async () =>
      (await poll(bot, "/feedback/open")).body.items.map((g: { ref: string }) => g.ref);
    expect(await refs()).toEqual(["moonbase/anchor", "other/buoy"]);

    expect((await anna.request("POST", `/assets/${anchor.id}/archive`)).status).toBe(200);
    expect(await refs()).toEqual(["other/buoy"]);
    expect((await anna.request("POST", "/projects/other/archive")).status).toBe(200);
    expect(await refs()).toEqual([]);
  });

  test("needs the scope `read`; a restricted token only sees its projects, another one is unknown", async () => {
    const { api, join, agent, anna, asset, token, bot } = await setup();
    await api("POST", "/projects", { name: "Other" });
    join(anna, "other", "editor");
    const anchor = await asset(bot, "Anchor");
    const buoy = await asset(bot, "Buoy", "other");
    for (const a of [anchor, buoy]) {
      await anna.request("POST", `/assets/${a.id}/comments`, { body: "Bitte heller" });
    }

    const writeOnly = await poll(
      token(agent.id, { scopes: ["write", "comment"] }),
      "/feedback/open",
    );
    expect(writeOnly.status).toBe(403);
    expect(writeOnly.body.error.code).toBe("insufficient_scope");
    const readOnly = await poll(token(agent.id, { scopes: ["read"] }), "/feedback/open");
    expect(readOnly.status).toBe(200);
    expect(readOnly.body.items).toHaveLength(2);

    const restricted = token(agent.id, { scopes: ["read"], projects: ["other"] });
    const own = await poll(restricted, "/feedback/open");
    expect(own.body.items.map((g: { ref: string }) => g.ref)).toEqual(["other/buoy"]);
    expect((await poll(restricted, "/feedback/open?project=other")).status).toBe(200);
    const foreign = await poll(restricted, "/feedback/open?project=moonbase");
    const unknown = await poll(restricted, "/feedback/open?project=does-not-exist");
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(unknown.body);
    expect(foreign.body.error.message).toBe("Project not found");
    // Without restriction `project` filters.
    const filtered = await poll(bot, "/feedback/open?project=moonbase");
    expect(filtered.body.items.map((g: { ref: string }) => g.ref)).toEqual(["moonbase/anchor"]);
  });

  test("links absolute from KISTE_PUBLIC_URL; pages via cursor; inputs are checked", async () => {
    const { bot, anna, asset, token } = await setup({ publicUrl: "https://kiste.example.org/" });
    // The tests' session sends the origin of localhost; with another KISTE_PUBLIC_URL Anna comments via token.
    const annaToken = token(anna.id);
    for (const name of ["Anchor", "Buoy", "Cabin"]) {
      const a = await asset(bot, name);
      const comment = await annaToken.request("POST", `/assets/${a.id}/comments`, { body: name });
      expect(comment.status).toBe(201);
    }
    const first = await poll(bot, "/feedback/open?limit=2");
    expect(first.body.items.map((g: { url: string }) => g.url)).toEqual([
      "https://kiste.example.org/p/moonbase/a/anchor",
      "https://kiste.example.org/p/moonbase/a/buoy",
    ]);
    expect(first.body.items[0].threads[0].url).toBe(
      `https://kiste.example.org/p/moonbase/a/anchor?v=1&thread=${first.body.items[0].threads[0].id}`,
    );
    const second = await poll(
      bot,
      `/feedback/open?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`,
    );
    expect(second.body.items.map((g: { ref: string }) => g.ref)).toEqual(["moonbase/cabin"]);
    expect(second.body.nextCursor).toBeUndefined();
    expect(second.body.nextSince).toBe(first.body.nextSince);
    // With a cursor, `since` and `project` of the first page count; other values do not change the second page.
    const cursor = encodeURIComponent(first.body.nextCursor);
    for (const extra of [
      "since=2099-01-01T00:00:00Z",
      "project=does-not-exist",
      "since=2000-01-01T00:00:00Z&project=moonbase",
    ]) {
      const same = await poll(bot, `/feedback/open?limit=2&cursor=${cursor}&${extra}`);
      expect(same.status, extra).toBe(200);
      expect(same.body, extra).toEqual(second.body);
    }

    for (const query of ["limit=0", "limit=101", "since=gestern", "since=2026-10-19"]) {
      const { status, body } = await poll(bot, `/feedback/open?${query}`);
      expect(status, query).toBe(400);
      expect(body.error.code, query).toBe("validation_failed");
    }
    const bad = await poll(bot, "/feedback/open?cursor=broken");
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toBe("Invalid cursor");
  });

  test("the admin token has no user and thus no feedback; without sign-in 401", async () => {
    const { api, app } = await setup();
    const { status, body } = await api("GET", "/feedback/open");
    expect(status).toBe(403);
    expect(body.error.code).toBe("forbidden");
    expect((await app.request("/api/v1/feedback/open")).status).toBe(401);
  });
});
