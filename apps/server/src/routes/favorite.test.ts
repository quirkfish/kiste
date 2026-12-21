// The agent's favorite, target and a human's decision (ADR 0020) via the API.
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

const apps: ReturnType<typeof testApp>[] = [];
afterEach(() => {
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

/**
 * Project Moonbase with the asset "Anchor" (one version), the agent `comfy-bot` with a token, Anna (editor, session and
 * token) and a set of the agent with `n` candidates, with target `moonbase/anchor` or without.
 */
async function setup(options: { n?: number; target?: boolean; name?: string } = {}) {
  const t = testApp();
  apps.push(t);
  await t.api("POST", "/projects", { name: "Moonbase" });
  const bot = t.user("comfy-bot", { kind: "agent" });
  const anna = t.user("anna", { projects: { moonbase: "editor" } });
  const botToken = t.token(bot.id);
  const annaToken = t.token(anna.id);
  const shas = [await t.upload("one", "image/png"), await t.upload("two", "image/png")];
  const sha = shas[0] as string;
  const anchor = (
    await t.api("POST", "/assets", {
      project: "moonbase",
      name: "Anchor",
      version: { files: [{ path: "anchor.png", sha256: sha, role: "main" }] },
    })
  ).body;

  /** A set of the agent with `count` candidates (seed = number) and the values in `body`. */
  async function run(body: Record<string, unknown>, count = options.n ?? 3) {
    const created = await botToken.request("POST", "/projects/moonbase/candidate-sets", body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    if (count > 0) {
      const added = await botToken.request(
        "POST",
        `/candidate-sets/${created.body.id}/candidates`,
        {
          candidates: Array.from({ length: count }, (_, i) => ({
            files: [{ path: `anchor_${i + 1}.png`, sha256: shas[i % 2], role: "main" }],
            provenance: { seed: i + 1 },
          })),
        },
      );
      expect(added.status, JSON.stringify(added.body)).toBe(201);
    }
    return created.body;
  }
  const set = await run({
    name: options.name ?? "Anchor, Run 1",
    ...(options.target === false ? {} : { target: "moonbase/anchor" }),
  });

  /** A request with `Idempotency-Key`; returns status, body and response. */
  const withKey = async (
    client: { raw: (path: string, init?: RequestInit) => Promise<Response> | Response },
    method: string,
    path: string,
    body: unknown,
    key: string,
  ) => {
    const res = await client.raw(path, {
      method,
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body),
    });
    // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
    return { status: res.status, body: (await res.json()) as any, res };
  };
  const versions = async (assetId: string) =>
    (await t.api("GET", `/assets/${assetId}/versions`)).body.items as {
      number: number;
      status: string;
      provenance: Record<string, unknown>;
      createdBy: string | null;
    }[];
  const openThreads = async (assetId: string) =>
    (
      (await t.api("GET", `/assets/${assetId}/comments?state=open`)).body.items as {
        parentId: string | null;
        version: number;
        body: string;
      }[]
    )
      .filter((c) => c.parentId === null)
      .map((c) => [c.version, c.body]);
  const feedback = async () => (await botToken.request("GET", "/feedback/open")).body;
  const favorite = (setId: string, number: number) =>
    botToken.request("PUT", `/candidate-sets/${setId}/favorite`, { number });
  const decide = (setId: string, body: unknown) =>
    anna.request("PUT", `/candidate-sets/${setId}/decision`, body);

  return {
    t,
    bot,
    anna,
    botToken,
    annaToken,
    anchor,
    set,
    run,
    withKey,
    versions,
    openThreads,
    feedback,
    favorite,
    decide,
  };
}

describe("PUT /candidate-sets/{id}/favorite", () => {
  test("favorite #2 with a target: new current version from #2 with provenance.candidate, the response names it", async () => {
    const s = await setup();
    const res = await s.favorite(s.set.id, 2);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      id: s.set.id,
      favorite: 2,
      pick: 2,
      decision: null,
      target: {
        id: s.anchor.id,
        ref: "moonbase/anchor",
        name: "Anchor",
        version: 2,
        currentVersion: 2,
        url: `${TEST_PUBLIC_URL}/p/moonbase/a/anchor?v=2`,
      },
    });
    const anchor = (await s.t.api("GET", `/assets/${s.anchor.id}`)).body;
    expect(anchor).toMatchObject({ currentVersion: 2, status: "draft" });
    expect((await s.versions(s.anchor.id))[1]).toMatchObject({
      number: 2,
      status: "draft",
      provenance: { seed: 2, candidate: { set: s.set.id, number: 2 } },
      createdBy: s.bot.id,
    });
    // The candidate names its version in the target.
    const detail = (await s.botToken.request("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(detail.candidates.map((c: { targetVersion: unknown }) => c.targetVersion)).toEqual([
      null,
      { version: 2, url: `${TEST_PUBLIC_URL}/p/moonbase/a/anchor?v=2` },
      null,
    ]);
  });

  test('without a target: a new asset with the set\'s name without "Run N" becomes the target', async () => {
    const s = await setup({ target: false });
    expect(s.set.target).toBeNull();
    const res = await s.favorite(s.set.id, 1);
    expect(res.body.target).toMatchObject({ ref: "moonbase/anchor-2", name: "Anchor", version: 1 });
    const target = (await s.t.api("GET", "/assets/by-ref?ref=moonbase/anchor-2")).body;
    expect(target).toMatchObject({ kind: "asset", currentVersion: 1 });
  });

  test("a new favorite #3 becomes current; #2 again makes its version current, without a duplicate", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const third = await s.favorite(s.set.id, 3);
    expect(third.body).toMatchObject({ favorite: 3, target: { version: 3 } });
    const again = await s.favorite(s.set.id, 2);
    expect(again.body).toMatchObject({ favorite: 2, pick: 2, target: { version: 2 } });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body.currentVersion).toBe(2);
    expect((await s.versions(s.anchor.id)).map((v) => v.number)).toEqual([1, 2, 3]);
  });

  test("the pick cannot be kept (409), a displaced favorite can; `counts.kept` only counts it", async () => {
    const s = await setup();
    const ids = (
      await s.botToken.request("GET", `/candidate-sets/${s.set.id}`)
    ).body.candidates.map((c: { id: string }) => c.id);
    const keep = (n: number, name: string) =>
      s.botToken.request("POST", `/candidate-sets/${s.set.id}/promote`, {
        ids: [ids[n - 1]],
        target: { kind: "new-asset", name },
      });
    await s.favorite(s.set.id, 2);
    const pick = await keep(2, "Copy");
    expect(pick.status, JSON.stringify(pick.body)).toBe(409);
    expect(pick.body.error.code).toBe("conflict");

    await s.favorite(s.set.id, 3);
    expect((await keep(2, "Second")).status).toBe(201);
    const detail = (await s.botToken.request("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(detail).toMatchObject({ pick: 3, counts: { total: 3, kept: 1 } });
    const slugs = (await s.t.api("GET", "/assets?project=moonbase")).body.items.map(
      (a: { slug: string }) => a.slug,
    );
    expect(slugs.sort()).toEqual(["anchor", "second"]);
  });

  test("with Idempotency-Key: the repetition returns the first response and creates nothing", async () => {
    const s = await setup({ target: false });
    const path = `/candidate-sets/${s.set.id}/favorite`;
    const first = await s.withKey(s.botToken, "PUT", path, { number: 1 }, "fav-1");
    const second = await s.withKey(s.botToken, "PUT", path, { number: 1 }, "fav-1");
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    const assets = (await s.t.api("GET", "/assets?project=moonbase")).body.items;
    expect(assets.map((a: { slug: string }) => a.slug).sort()).toEqual(["anchor", "anchor-2"]);
  });

  test("human and admin token: 403 agent_only; after a decision 409 set_decided", async () => {
    const s = await setup();
    for (const res of [
      await s.annaToken.request("PUT", `/candidate-sets/${s.set.id}/favorite`, { number: 1 }),
      await s.anna.request("PUT", `/candidate-sets/${s.set.id}/favorite`, { number: 1 }),
      await s.t.api("PUT", `/candidate-sets/${s.set.id}/favorite`, { number: 1 }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("agent_only");
    }
    expect(
      (await s.decide(s.set.id, { kind: "picked", number: 1, makeCurrent: true })).status,
    ).toBe(200);
    const late = await s.favorite(s.set.id, 2);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe("set_decided");
  });

  test("an unknown candidate is 422, a wrong input 400", async () => {
    const s = await setup();
    const unknown = await s.favorite(s.set.id, 7);
    expect(unknown.status).toBe(422);
    const wrong = await s.botToken.request("PUT", `/candidate-sets/${s.set.id}/favorite`, {
      number: 0,
    });
    expect(wrong.status).toBe(400);
  });
});

describe("PUT /candidate-sets/{id}/decision", () => {
  test("a version that does not match: 409 version_changed, neither decision nor status", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const res = await s.decide(s.set.id, { kind: "picked", number: 2, version: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe("version_changed");
    expect((await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body.decision).toBeNull();
    expect((await s.versions(s.anchor.id)).map((v) => v.status)).toEqual(["draft", "draft"]);
    const ok = await s.decide(s.set.id, { kind: "picked", number: 2, version: 2 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await s.versions(s.anchor.id)).map((v) => v.status)).toEqual(["draft", "approved"]);
  });

  test("none with a version that does not match: 409 version_changed, neither decision nor status", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const res = await s.decide(s.set.id, { kind: "none", note: "no", version: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe("version_changed");
    expect((await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body.decision).toBeNull();
    expect((await s.versions(s.anchor.id)).map((v) => v.status)).toEqual(["draft", "draft"]);
    const ok = await s.decide(s.set.id, { kind: "none", note: "no", version: 2 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await s.versions(s.anchor.id)).map((v) => v.status)).toEqual(["draft", "rejected"]);
  });

  test("with Idempotency-Key: the repetition writes no second history entry and no second audit row", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const path = `/candidate-sets/${s.set.id}/decision`;
    const body = { kind: "picked", number: 2 };
    const first = await s.withKey(s.annaToken, "PUT", path, body, "dec-1");
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await s.withKey(s.annaToken, "PUT", path, body, "dec-1");
    expect(again.status).toBe(200);
    expect(again.res.headers.get("Idempotent-Replayed")).toBe("true");
    expect(again.body).toEqual(first.body);
    const history = await s.t.api("GET", `/assets/${s.anchor.id}/versions/2/status-history`);
    expect(history.body.items).toHaveLength(1);
    expect((await s.t.api("GET", "/audit?action=set.decided")).body.items).toHaveLength(1);
    expect(
      (await s.t.api("GET", "/audit?action=version.status_changed")).body.items.filter(
        (e: { details: { to: string } }) => e.details.to === "approved",
      ),
    ).toHaveLength(1);
  });

  test("taking #3 instead of favorite #2: #3 current, the thread on candidate 3, the agent sees it in the set's group", async () => {
    const s = await setup({ n: 4 });
    await s.favorite(s.set.id, 2);
    const res = await s.decide(s.set.id, { kind: "picked", number: 3, makeCurrent: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      favorite: 2,
      pick: 3,
      target: { version: 3, currentVersion: 3 },
      decision: {
        kind: "picked",
        pick: {
          number: 3,
          ref: "moonbase/anchor",
          version: 3,
          url: `${TEST_PUBLIC_URL}/p/moonbase/a/anchor?v=3`,
        },
        favorite: 2,
        by: { handle: "anna" },
      },
    });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body.currentVersion).toBe(3);
    expect(await s.openThreads(s.set.id)).toEqual([[3, "Picked: #3 instead of your favorite #2."]]);
    expect(await s.openThreads(s.anchor.id)).toEqual([]);
    const groups = (await s.feedback()).items;
    const group = groups.find((g: { assetId: string }) => g.assetId === s.set.id);
    expect(
      group?.threads.map(
        (t: { version: number; reasons: string[]; comments: { body: string }[] }) => [
          t.version,
          t.reasons,
          t.comments[0]?.body,
        ],
      ),
    ).toEqual([[3, ["own_version"], "Picked: #3 instead of your favorite #2."]]);
    expect(group?.decision).toMatchObject({
      kind: "picked",
      pick: { number: 3, version: 3 },
      favorite: 2,
    });
    expect(groups.find((g: { assetId: string }) => g.assetId === s.anchor.id)).toBeUndefined();

    // #4 resolves the thread and opens a new one; #2 (the favorite) resolves it without a new one.
    await s.decide(s.set.id, { kind: "picked", number: 4, makeCurrent: true });
    expect(await s.openThreads(s.set.id)).toEqual([[4, "Picked: #4 instead of your favorite #2."]]);
    await s.decide(s.set.id, { kind: "picked", number: 2, makeCurrent: true });
    expect(await s.openThreads(s.set.id)).toEqual([]);
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body.currentVersion).toBe(2);
  });

  test("Looks good after a newer upload of the agent: the current version stays; Take brings the pick back without a copy", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const sha = await s.t.upload("newer", "image/png");
    const upload = await s.botToken.request("POST", `/assets/${s.anchor.id}/versions`, {
      files: [{ path: "anchor.png", sha256: sha, role: "main" }],
    });
    expect(upload.status, JSON.stringify(upload.body)).toBe(201);
    const before = (await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(before.target).toMatchObject({ version: 2, currentVersion: 3 });

    // "Looks good" without makeCurrent: the decision applies, the current version stays v3.
    const pass = await s.decide(s.set.id, { kind: "picked", number: 2 });
    expect(pass.status, JSON.stringify(pass.body)).toBe(200);
    expect(pass.body).toMatchObject({
      pick: 2,
      decision: { kind: "picked", pick: { number: 2, version: 2 }, favorite: 2 },
      target: {
        version: 2,
        currentVersion: 3,
        url: `${TEST_PUBLIC_URL}/p/moonbase/a/anchor?v=2`,
      },
    });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body.currentVersion).toBe(3);
    expect(await s.openThreads(s.set.id)).toEqual([]);

    // "Take" on the displaced pick: v2 becomes current again, without a fourth version.
    const take = await s.decide(s.set.id, { kind: "picked", number: 2, makeCurrent: true });
    expect(take.status, JSON.stringify(take.body)).toBe(200);
    expect(take.body.target).toMatchObject({ version: 2, currentVersion: 2 });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body.currentVersion).toBe(2);
    expect((await s.versions(s.anchor.id)).map((v) => v.number)).toEqual([1, 2, 3]);
  });

  test("Looks good on a candidate without a version in the target: 409 not_in_target; makeCurrent not a boolean: 400", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const res = await s.decide(s.set.id, { kind: "picked", number: 3 });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe("not_in_target");
    const explicit = await s.decide(s.set.id, { kind: "picked", number: 3, makeCurrent: false });
    expect(explicit.status).toBe(409);
    const wrong = await s.decide(s.set.id, { kind: "picked", number: 3, makeCurrent: "ja" });
    expect(wrong.status).toBe(400);
    const set = (await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(set).toMatchObject({ pick: 2, decision: null });
    expect((await s.versions(s.anchor.id)).map((v) => v.number)).toEqual([1, 2]);
  });

  test("Looks good on an archived or moved target: 409 target_archived or target_moved, without a decision", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    await s.favorite(s.set.id, 3);
    expect((await s.t.api("POST", `/assets/${s.anchor.id}/archive`)).status).toBe(200);
    const archived = await s.decide(s.set.id, { kind: "picked", number: 2 });
    expect(archived.status, JSON.stringify(archived.body)).toBe(409);
    expect(archived.body.error.code).toBe("target_archived");

    expect((await s.t.api("POST", `/assets/${s.anchor.id}/unarchive`)).status).toBe(200);
    await s.t.api("POST", "/projects", { name: "Other" });
    const moved = await s.t.api("POST", `/assets/${s.anchor.id}/move`, { project: "other" });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const res = await s.decide(s.set.id, { kind: "picked", number: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe("target_moved");

    const set = (await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(set).toMatchObject({ favorite: 3, pick: 3, decision: null });
    expect(await s.openThreads(s.set.id)).toEqual([]);
  });

  test("none resolves the open thread; Looks good on the same pick afterwards opens a new one", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    await s.decide(s.set.id, { kind: "picked", number: 3, makeCurrent: true });
    expect(await s.openThreads(s.set.id)).toEqual([[3, "Picked: #3 instead of your favorite #2."]]);
    expect((await s.decide(s.set.id, { kind: "none" })).status).toBe(200);
    expect(await s.openThreads(s.set.id)).toEqual([]);
    expect((await s.decide(s.set.id, { kind: "picked", number: 3 })).status).toBe(200);
    expect(await s.openThreads(s.set.id)).toEqual([[3, "Picked: #3 instead of your favorite #2."]]);
  });

  test("none with a pick: rejected with the note, the agent sees both; picked with the same number: approved", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 2);
    const res = await s.decide(s.set.id, {
      kind: "none",
      reasons: ["style"],
      note: "Too much rust",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.decision).toMatchObject({
      kind: "none",
      pick: { number: 2, version: 2 },
      reasons: ["style"],
      note: "Too much rust",
    });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body).toMatchObject({
      currentVersion: 2,
      status: "rejected",
    });
    const groups = (await s.feedback()).items;
    expect(groups.find((g: { assetId: string }) => g.assetId === s.set.id)?.decision).toMatchObject(
      { kind: "none", note: "Too much rust" },
    );
    expect(
      groups.find((g: { assetId: string }) => g.assetId === s.anchor.id)?.rejection,
    ).toMatchObject({ version: 2, reason: "Too much rust" });

    await s.decide(s.set.id, { kind: "picked", number: 2 });
    expect((await s.t.api("GET", `/assets/${s.anchor.id}`)).body).toMatchObject({
      currentVersion: 2,
      status: "approved",
    });
  });

  test("agent token: 403 agent_decision_forbidden; none without the comment scope: 403 insufficient_scope", async () => {
    const s = await setup();
    const agent = await s.botToken.request("PUT", `/candidate-sets/${s.set.id}/decision`, {
      kind: "picked",
      number: 1,
    });
    expect(agent.status).toBe(403);
    expect(agent.body.error.code).toBe("agent_decision_forbidden");
    // Also with none without the comment scope: a broader token would not help the agent.
    const agentWriter = s.t.token(s.bot.id, { scopes: ["read", "write"] });
    const agentNone = await agentWriter.request("PUT", `/candidate-sets/${s.set.id}/decision`, {
      kind: "none",
    });
    expect(agentNone.status).toBe(403);
    expect(agentNone.body.error.code).toBe("agent_decision_forbidden");
    expect(agentNone.res.headers.get("WWW-Authenticate")).toBeNull();

    // A decision is a verdict (issue #35): a human's token without `verdict` gets 403, for both kinds.
    const writer = s.t.token(s.anna.id, { scopes: ["read", "write", "comment"] });
    for (const kind of ["picked", "none"] as const) {
      const res = await writer.request(
        "PUT",
        `/candidate-sets/${s.set.id}/decision`,
        kind === "none" ? { kind } : { kind, number: 1, makeCurrent: true },
      );
      expect(res.status, kind).toBe(403);
      expect(res.body.error.code).toBe("insufficient_scope");
      expect(res.body.error.message).toContain('"verdict"');
      expect(res.res.headers.get("WWW-Authenticate")).toContain(
        kind === "none" ? 'scope="write comment verdict"' : 'scope="write verdict"',
      );
    }
    const judge = s.t.token(s.anna.id, { scopes: ["read", "write", "verdict"] });
    const none = await judge.request("PUT", `/candidate-sets/${s.set.id}/decision`, {
      kind: "none",
    });
    expect(none.status).toBe(403);
    expect(none.body.error.code).toBe("insufficient_scope");
    expect(none.res.headers.get("WWW-Authenticate")).toContain('scope="write comment verdict"');
    expect((await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body.decision).toBeNull();
    // `picked` needs `write` and `verdict`.
    const picked = await judge.request("PUT", `/candidate-sets/${s.set.id}/decision`, {
      kind: "picked",
      number: 1,
      makeCurrent: true,
    });
    expect(picked.status).toBe(200);
  });

  test("a viewer may not decide; the admin token may", async () => {
    const s = await setup();
    const vera = s.t.user("vera", { projects: { moonbase: "viewer" } });
    const res = await vera.request("PUT", `/candidate-sets/${s.set.id}/decision`, {
      kind: "picked",
      number: 1,
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("insufficient_role");
    const admin = await s.t.api("PUT", `/candidate-sets/${s.set.id}/decision`, { kind: "none" });
    expect(admin.status).toBe(200);
    expect(admin.body.decision).toMatchObject({ kind: "none", by: null });
  });
});

describe("decided sets", () => {
  test("adding candidates: 409 set_decided on all three ways", async () => {
    const s = await setup();
    const sha = await s.t.upload("new", "image/png");
    const files = [{ path: "new.png", sha256: sha, role: "main" }];
    // The upload intent before the decision: it is redeemed afterwards.
    const intent = await s.botToken.request("POST", "/upload-intents", {
      target: { kind: "candidate", setId: s.set.id },
      path: "new.png",
      mime: "image/png",
    });
    expect(intent.status, JSON.stringify(intent.body)).toBe(201);
    expect((await s.decide(s.set.id, { kind: "none" })).status).toBe(200);

    const direct = await s.botToken.request("POST", `/candidate-sets/${s.set.id}/candidates`, {
      candidates: [{ files }],
    });
    const version = await s.botToken.request("POST", `/assets/${s.set.id}/versions`, { files });
    const { pathname, search } = new URL(intent.body.url);
    const upload = await s.t.app.request(pathname + search, { method: "PUT", body: "new-2" });
    for (const res of [direct, version, { status: upload.status, body: await upload.json() }]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("set_decided");
    }
    const detail = (await s.t.api("GET", `/candidate-sets/${s.set.id}`)).body;
    expect(detail.candidates).toHaveLength(3);
  });
});

describe("POST /projects/{project}/candidate-sets with target", () => {
  test("a follow-up set with derivedFrom inherits the target; two different targets: 422", async () => {
    const s = await setup();
    const next = await s.run(
      { name: "Anchor, Run 2", provenance: { derivedFrom: [{ ref: s.set.ref, number: 1 }] } },
      0,
    );
    expect(next.target).toMatchObject({
      ref: "moonbase/anchor",
      version: null,
      currentVersion: 1,
    });

    await s.t.api("POST", "/assets", { project: "moonbase", name: "Compass" });
    const other = await s.run({ name: "Compass, Run 1", target: "moonbase/compass" }, 1);
    const both = await s.botToken.request("POST", "/projects/moonbase/candidate-sets", {
      name: "Both",
      provenance: {
        derivedFrom: [
          { ref: s.set.ref, number: 1 },
          { ref: other.ref, number: 1 },
        ],
      },
    });
    expect(both.status).toBe(422);
    expect(both.body.error.message).toContain("target");
  });

  test("a target in a project the token does not see is like an unknown one", async () => {
    const s = await setup();
    await s.t.api("POST", "/projects", { name: "Secret" });
    const hidden = (await s.t.api("POST", "/assets", { project: "secret", name: "Vault" })).body;
    const limited = s.t.token(s.bot.id, { projects: ["moonbase"] });
    const answers = [];
    for (const target of [hidden.id, "secret/vault", "moonbase/does-not-exist"]) {
      const res = await limited.request("POST", "/projects/moonbase/candidate-sets", {
        name: "Run",
        target,
      });
      answers.push([res.status, res.body.error.message]);
    }
    expect(answers).toEqual([
      [422, "target: target asset not found"],
      [422, "target: target asset not found"],
      [422, "target: target asset not found"],
    ]);
    // Whoever sees the project learns the true reason.
    const all = await s.t.api("POST", "/projects/moonbase/candidate-sets", {
      name: "Run",
      target: "secret/vault",
    });
    expect(all.status).toBe(422);
    expect(all.body.error.message).toContain("in the set's project");
  });

  test("a predecessor's target that was moved to another project does not count and stays unnamed", async () => {
    const s = await setup();
    await s.t.api("POST", "/projects", { name: "Secret" });
    await s.t.api("POST", "/assets", { project: "moonbase", name: "Compass" });
    const other = await s.run({ name: "Compass, Run 1", target: "moonbase/compass" }, 1);
    const moved = await s.t.api("POST", `/assets/${s.anchor.id}/move`, { project: "secret" });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const limited = s.t.token(s.bot.id, { projects: ["moonbase"] });
    const res = await limited.request("POST", "/projects/moonbase/candidate-sets", {
      name: "Both",
      provenance: {
        derivedFrom: [
          { ref: s.set.ref, number: 1 },
          { ref: other.ref, number: 1 },
        ],
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.target).toMatchObject({ ref: "moonbase/compass" });
    expect(JSON.stringify(res.body)).not.toContain("secret");
  });

  test("the admin token sees target and decision in list and detail", async () => {
    const s = await setup();
    await s.favorite(s.set.id, 1);
    const list = (await s.t.api("GET", "/projects/moonbase/candidate-sets")).body.items;
    expect(list[0]).toMatchObject({ favorite: 1, pick: 1, target: { ref: "moonbase/anchor" } });
    const res = await fetchWithAdmin(s.t, `/candidate-sets/${s.set.id}`);
    expect(res).toMatchObject({ favorite: 1, target: { version: 2 } });
  });
});

async function fetchWithAdmin(t: ReturnType<typeof testApp>, path: string) {
  const res = await t.app.request(`/api/v1${path}`, {
    headers: { Authorization: `Bearer ${TEST_TOKEN}` },
  });
  return res.json();
}
