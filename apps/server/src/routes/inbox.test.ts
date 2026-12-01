import type { InboxSide } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

type Entry = {
  kind: string;
  assetId: string;
  ref: string;
  reasons: string[];
  counts: unknown;
};

/**
 * Project Moonbase, the agent `comfy-bot` with a token (all scopes), the humans Robin and Anna (sessions) and an
 * image as a blob.
 */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  const agent = t.agent("comfy-bot");
  const bot = t.token(agent.id);
  const robin = t.user("robin", { projects: { moonbase: "editor" } });
  const anna = t.user("anna", { projects: { moonbase: "editor" } });
  const sha256 = await t.upload("png", "image/png");
  const files = [{ path: "anchor.png", sha256, role: "main" }];
  /** Asset with one version, created by `client`. */
  async function asset(client: typeof bot | typeof robin, name: string, project = "moonbase") {
    const { status, body } = await client.request("POST", "/assets", {
      project,
      name,
      version: { files },
    });
    expect(status).toBe(201);
    return body as { id: string; slug: string };
  }
  /** Both lists and the user's counters; the counters must be as long as the lists. */
  async function inbox(client: typeof robin | typeof bot, query = "") {
    const side = async (name: InboxSide) => {
      const res = await client.request("GET", `/inbox?side=${name}&limit=200${query}`);
      expect(res.status, name).toBe(200);
      return res.body.items as Entry[];
    };
    const [me, agents] = [await side("me"), await side("agents")];
    const counts = await client.request("GET", `/inbox/counts${query.replace(/^&/, "?")}`);
    expect(counts.status).toBe(200);
    if (!query) expect(counts.body).toEqual({ me: me.length, agents: agents.length });
    return {
      me,
      agents,
      counts: counts.body as { me: number; agents: number },
    };
  }
  const summary = (entries: Entry[]) => entries.map((e) => [e.ref, ...e.reasons]);
  /** A thread of Robin's on the current version that the agent resolves in `version`: `fix_reported` for Robin. */
  async function reportFix(assetId: string, version = 1) {
    const comment = await robin.request("POST", `/assets/${assetId}/comments`, {
      body: "Rust heller",
    });
    expect(comment.status).toBe(201);
    const resolved = await bot.request("POST", `/comments/${comment.body.id}/resolve`, { version });
    expect(resolved.status).toBe(200);
  }
  return { ...t, agent, bot, robin, anna, files, asset, inbox, summary, reportFix };
}

describe("GET /inbox", () => {
  test("agent delivers review → human comments → agent resolves in v2 → human comments on v2 → agent resolves in v3 → human approves", async () => {
    const { bot, robin, files, asset, inbox, summary } = await setup();
    const anchor = await asset(bot, "Anchor");
    expect((await inbox(robin)).counts).toEqual({ me: 0, agents: 0 });

    // A version in review alone waits for no one (ADR 0021); it is found in the project under "Status: In review".
    const review = await bot.request("POST", `/assets/${anchor.id}/versions/1/status`, {
      status: "review",
    });
    expect(review.status).toBe(200);
    const inReview = await inbox(robin);
    expect([inReview.me, inReview.agents]).toEqual([[], []]);
    expect(inReview.counts).toEqual({ me: 0, agents: 0 });
    const listed = await robin.request(
      "GET",
      "/search?project=moonbase&status=review&sort=updated",
    );
    expect(listed.body.items.map((a: { id: string }) => a.id)).toEqual([anchor.id]);

    // Robin comments instead of approving: the ball is with the agent.
    const comment = await robin.request("POST", `/assets/${anchor.id}/comments`, {
      body: "The rust is too **orange**",
    });
    expect(comment.status).toBe(201);
    const afterComment = await inbox(robin);
    expect(afterComment.me).toEqual([]);
    expect(summary(afterComment.agents)).toEqual([["moonbase/anchor", "open_thread"]]);
    expect(afterComment.counts).toEqual({ me: 0, agents: 1 });

    // The agent delivers v2 in review and resolves the thread there: as a reported fix for Robin, gone for the agent.
    const v2 = await bot.request("POST", `/assets/${anchor.id}/versions`, { files });
    expect(v2.status).toBe(201);
    const review2 = await bot.request("POST", `/assets/${anchor.id}/versions/2/status`, {
      status: "review",
    });
    expect(review2.status).toBe(200);
    const resolved = await bot.request("POST", `/comments/${comment.body.id}/resolve`, {
      version: 2,
    });
    expect(resolved.status).toBe(200);
    const first = await robin.request("GET", "/inbox?side=me");
    expect(first.status).toBe(200);
    expect(first.body.nextCursor).toBeUndefined();
    expect(first.body.items).toHaveLength(1);
    const [entry] = first.body.items;
    expect(entry).toMatchObject({
      kind: "asset",
      assetId: anchor.id,
      ref: "moonbase/anchor",
      projectSlug: "moonbase",
      slug: "anchor",
      name: "Anchor",
      type: "image",
      currentVersion: 2,
      status: "review",
      reasons: ["fix_reported"],
      thumbnailSha256: null,
      counts: null,
      creator: { handle: "comfy-bot", kind: "agent" },
    });
    for (const time of [entry.since, entry.changedAt]) {
      expect(new Date(time).toISOString()).toBe(time);
    }
    // Without `side`, `me` applies.
    expect((await robin.request("GET", "/inbox")).body).toEqual(first.body);
    const afterFix = await inbox(robin);
    expect(afterFix.agents).toEqual([]);
    expect(afterFix.counts).toEqual({ me: 1, agents: 0 });

    // Robin comments on v2 (bar: comment): the entry leaves "Waiting for you" and is with the agent.
    const again = await robin.request("POST", `/assets/${anchor.id}/comments`, {
      body: "Now too bright",
    });
    expect(again.status).toBe(201);
    const afterAgain = await inbox(robin);
    expect(afterAgain.me).toEqual([]);
    expect(summary(afterAgain.agents)).toEqual([["moonbase/anchor", "open_thread"]]);
    expect(afterAgain.counts).toEqual({ me: 0, agents: 1 });

    // The agent delivers v3 and resolves there; Robin approves, and nothing is waiting anymore.
    expect((await bot.request("POST", `/assets/${anchor.id}/versions`, { files })).status).toBe(
      201,
    );
    const resolved3 = await bot.request("POST", `/comments/${again.body.id}/resolve`, {
      version: 3,
    });
    expect(resolved3.status).toBe(200);
    expect(summary((await inbox(robin)).me)).toEqual([["moonbase/anchor", "fix_reported"]]);
    const approved = await robin.request("POST", `/assets/${anchor.id}/versions/3/status`, {
      status: "approved",
    });
    expect(approved.status).toBe(200);
    expect((await inbox(robin)).counts).toEqual({ me: 0, agents: 0 });
  });

  test("a set without a favorite is in the inbox until a human decides; a newer run with the same target supersedes it, a favorite takes it out", async () => {
    const { bot, robin, files, asset, inbox } = await setup();
    const anchor = await asset(bot, "Anchor");
    /** A run for Anchor with `n` candidates of the agent. */
    async function run(name: string, n: number) {
      const created = await bot.request("POST", "/projects/moonbase/candidate-sets", {
        name,
        target: anchor.id,
      });
      expect(created.status).toBe(201);
      const added = await bot.request("POST", `/candidate-sets/${created.body.id}/candidates`, {
        candidates: Array.from({ length: n }, (_, seed) => ({ files, provenance: { seed } })),
      });
      expect(added.status).toBe(201);
      return {
        id: created.body.id as string,
        ids: (added.body.items as { id: string }[]).map((c) => c.id),
      };
    }
    const set = await run("Anchor-Run", 41);
    expect(set.ids).toHaveLength(41);

    /** The set's entry, compared with the counters of `GET /candidate-sets/{id}`. */
    async function entry(id: string = set.id) {
      const { me, agents } = await inbox(robin);
      expect(agents).toEqual([]);
      const found = me.find((e) => e.assetId === id);
      const detail = await robin.request("GET", `/candidate-sets/${id}`);
      if (found) expect(found.counts).toEqual(detail.body.counts);
      return found;
    }

    expect(await entry()).toMatchObject({
      kind: "candidate_set",
      ref: "moonbase/anchor-run",
      currentVersion: null,
      status: null,
      reasons: ["candidates"],
      creator: { handle: "comfy-bot" },
      counts: { total: 41, kept: 0 },
    });
    // "Keep" is not a decision.
    const kept = await robin.request("POST", `/candidate-sets/${set.id}/promote`, {
      ids: set.ids.slice(40),
      target: { kind: "new-asset", name: "Anchor extra" },
    });
    expect(kept.status).toBe(201);
    expect(await entry()).toMatchObject({
      reasons: ["candidates"],
      counts: { total: 41, kept: 1 },
    });

    // A newer run with the same target: only it waits, the old one is superseded and still readable.
    const next = await run("Anchor-Run 2", 2);
    expect(await entry()).toBeUndefined();
    expect(await entry(next.id)).toMatchObject({ reasons: ["candidates"] });
    expect((await robin.request("GET", `/candidate-sets/${set.id}`)).status).toBe(200);

    // If the agent sets a favorite in the newer run, none waits anymore (ADR 0021): the favorite applies until a human
    // decides otherwise, and the older run stays superseded.
    const favorite = await bot.request("PUT", `/candidate-sets/${next.id}/favorite`, { number: 2 });
    expect(favorite.status).toBe(200);
    expect(await entry(next.id)).toBeUndefined();
    expect(await entry()).toBeUndefined();
    const mitFavorit = await inbox(robin);
    expect([mitFavorit.me, mitFavorit.agents]).toEqual([[], []]);
    expect(mitFavorit.counts).toEqual({ me: 0, agents: 0 });

    // A third run without a favorite asks again; a human's decision ends the waiting.
    const third = await run("Anchor-Run 3", 1);
    expect(await entry(third.id)).toMatchObject({ reasons: ["candidates"] });
    const decided = await robin.request("PUT", `/candidate-sets/${third.id}/decision`, {
      kind: "picked",
      number: 1,
      makeCurrent: true,
    });
    expect(decided.status).toBe(200);
    expect(await entry(third.id)).toBeUndefined();
    expect((await inbox(robin)).counts).toEqual({ me: 0, agents: 0 });
  });

  test("both views belong to the user: Anna's thread is with her, not with Robin", async () => {
    const { bot, robin, anna, asset, inbox, summary } = await setup();
    const anchor = await asset(bot, "Anchor");
    await anna.request("POST", `/assets/${anchor.id}/comments`, { body: "Zu dark" });
    await robin.request("POST", `/assets/${anchor.id}/comments`, {
      body: "@anna what do you think?",
    });
    expect(summary((await inbox(anna)).agents)).toEqual([["moonbase/anchor", "open_thread"]]);
    // Robin's comment mentions Anna: with her, and his own thread is in his "agents" view.
    expect(summary((await inbox(anna)).me)).toEqual([["moonbase/anchor", "mentioned"]]);
    expect(summary((await inbox(robin)).agents)).toEqual([["moonbase/anchor", "open_thread"]]);
    expect((await inbox(robin)).me).toEqual([]);
  });

  test("needs the scope `read`; a restricted token only sees its projects, another one is unknown", async () => {
    const { api, join, robin, asset, token, bot, inbox, reportFix } = await setup();
    await api("POST", "/projects", { name: "Other" });
    join(robin, "other", "editor");
    const anchor = await asset(bot, "Anchor");
    const buoy = await asset(bot, "Buoy", "other");
    for (const a of [anchor, buoy]) await reportFix(a.id);
    // A token with a user: Robin's token sees his inbox.
    const robinToken = token(robin.id, { scopes: ["read"] });
    expect((await inbox(robinToken)).me).toHaveLength(2);

    for (const path of ["/inbox", "/inbox/counts"]) {
      const writeOnly = await token(robin.id, { scopes: ["write", "comment"] }).request(
        "GET",
        path,
      );
      expect(writeOnly.status, path).toBe(403);
      expect(writeOnly.body.error.code).toBe("insufficient_scope");
    }

    const restricted = token(robin.id, { scopes: ["read"], projects: ["other"] });
    const own = await restricted.request("GET", "/inbox?side=me");
    expect(own.body.items.map((e: Entry) => e.ref)).toEqual(["other/buoy"]);
    expect((await restricted.request("GET", "/inbox/counts")).body).toEqual({
      me: 1,
      agents: 0,
    });
    expect((await restricted.request("GET", "/inbox?project=other")).status).toBe(200);
    const foreign = await restricted.request("GET", "/inbox?project=moonbase");
    const unknown = await restricted.request("GET", "/inbox?project=does-not-exist");
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(unknown.body);
    expect(foreign.body.error.message).toBe("Project not found");
    // Without restriction `project` filters.
    const filtered = await robin.request("GET", "/inbox?project=moonbase");
    expect(filtered.body.items.map((e: Entry) => e.ref)).toEqual(["moonbase/anchor"]);
  });

  test("archived assets and projects do not appear", async () => {
    const { api, join, robin, bot, asset, inbox, reportFix } = await setup();
    await api("POST", "/projects", { name: "Other" });
    join(robin, "other", "project_admin");
    const anchor = await asset(bot, "Anchor");
    const buoy = await asset(bot, "Buoy", "other");
    for (const a of [anchor, buoy]) await reportFix(a.id);
    const refs = async () => (await inbox(robin)).me.map((e) => e.ref).sort();
    expect(await refs()).toEqual(["moonbase/anchor", "other/buoy"]);
    expect((await robin.request("POST", `/assets/${anchor.id}/archive`)).status).toBe(200);
    expect(await refs()).toEqual(["other/buoy"]);
    expect((await robin.request("POST", "/projects/other/archive")).status).toBe(200);
    expect(await refs()).toEqual([]);
  });

  test("pages via cursor; inputs are checked", async () => {
    const { bot, robin, asset, reportFix } = await setup();
    for (const name of ["Anchor", "Buoy", "Cabin"]) await reportFix((await asset(bot, name)).id);
    const first = await robin.request("GET", "/inbox?side=me&limit=2");
    expect(first.body.items).toHaveLength(2);
    expect(typeof first.body.nextCursor).toBe("string");
    const second = await robin.request(
      "GET",
      `/inbox?side=me&limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`,
    );
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeUndefined();
    const seen = [...first.body.items, ...second.body.items].map((e: Entry) => e.assetId);
    expect(new Set(seen).size).toBe(3);

    for (const query of ["side=all", "limit=0", "limit=201", "limit=x"]) {
      const { status, body } = await robin.request("GET", `/inbox?${query}`);
      expect(status, query).toBe(400);
      expect(body.error.code, query).toBe("validation_failed");
    }
    const bad = await robin.request("GET", "/inbox?cursor=broken");
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toBe("Invalid cursor");
  });

  test("the admin token has no user and thus no inbox; without sign-in 401", async () => {
    const { api, app } = await setup();
    for (const path of ["/inbox", "/inbox?side=agents", "/inbox/counts"]) {
      const { status, body } = await api("GET", path);
      expect(status, path).toBe(403);
      expect(body.error.code).toBe("forbidden");
      expect(body.error.message).toContain("admin token");
      expect((await app.request(`/api/v1${path}`)).status, path).toBe(401);
    }
  });
});

describe("GET /inbox by role (ADR 0016)", () => {
  /**
   * In project Moonbase: the agent's Anchor in review (brings it into nobody's inbox, ADR 0021), a set with one candidate
   * without a favorite (`candidates`) and a mention of viewer, commenter and editor by Anna on Anchor
   * (`mentioned`).
   */
  async function roles() {
    const s = await setup();
    const anchor = await s.asset(s.bot, "Anchor");
    await s.bot.request("POST", `/assets/${anchor.id}/versions/1/status`, { status: "review" });
    const created = await s.bot.request("POST", "/projects/moonbase/candidate-sets", {
      name: "Run",
    });
    await s.bot.request("POST", `/candidate-sets/${created.body.id}/candidates`, {
      candidates: [{ files: s.files }],
    });
    const vera = s.user("vera", { projects: { moonbase: "viewer" } });
    const kurt = s.user("kurt", { projects: { moonbase: "commenter" } });
    const eddi = s.user("eddi", { projects: { moonbase: "editor" } });
    const mention = await s.anna.request("POST", `/assets/${anchor.id}/comments`, {
      body: "@vera @kurt @eddi please take a look",
    });
    expect(mention.body.mentions).toEqual(["eddi", "kurt", "vera"]);
    const reasons = (entries: Entry[]) => [...new Set(entries.flatMap((e) => e.reasons))].sort();
    return { ...s, anchor, vera, kurt, eddi, reasons };
  }

  test("viewer and commenter without `candidates`, an editor with; `mentioned` for all; the version in review for nobody", async () => {
    const { vera, kurt, eddi, inbox, reasons, summary } = await roles();
    for (const client of [vera, kurt]) {
      const { me, agents, counts } = await inbox(client);
      expect(reasons(me)).toEqual(["mentioned"]);
      expect(agents).toEqual([]);
      expect(counts).toEqual({ me: 1, agents: 0 });
    }
    const { me, counts } = await inbox(eddi);
    expect(reasons(me)).toEqual(["candidates", "mentioned"]);
    // Anchor is only there because of the mention, not because it is in review.
    expect(summary(me)).toContainEqual(["moonbase/anchor", "mentioned"]);
    expect(counts).toEqual({ me: 2, agents: 0 });
  });

  test("with `?project=` the same rule applies", async () => {
    const { vera, kurt, eddi, inbox, reasons } = await roles();
    for (const [client, expected] of [
      [vera, ["mentioned"]],
      [kurt, ["mentioned"]],
      [eddi, ["candidates", "mentioned"]],
    ] as const) {
      const { me } = await inbox(client, "&project=moonbase");
      expect(reasons(me)).toEqual(expected);
    }
  });

  test("the role counts, not the scope: an editor's `read` token sees `candidates`", async () => {
    const { eddi, vera, inbox, reasons, token } = await roles();
    const { me, counts } = await inbox(token(eddi.id, { scopes: ["read"] }));
    expect(reasons(me)).toEqual(["candidates", "mentioned"]);
    expect(counts.me).toBe(2);
    // A token with all scopes does not make a viewer an editor.
    expect(reasons((await inbox(token(vera.id))).me)).toEqual(["mentioned"]);
  });

  test("a human without membership gets 0 in both views and in the counters", async () => {
    const { user, inbox, anna, anchor } = await roles();
    const nobody = user("nobody");
    // A mention does not make them a participant either.
    await anna.request("POST", `/assets/${anchor.id}/comments`, { body: "@nobody hello" });
    const { me, agents, counts } = await inbox(nobody);
    expect([me, agents, counts]).toEqual([[], [], { me: 0, agents: 0 }]);
  });
});
