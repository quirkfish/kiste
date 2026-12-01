// Follow-up sets via the API (ADR 0014, 0020): the provenance chain, "None fits" until the follow-up set in feedback
// and inbox, and that the routes of the old outcome and the markings are gone.
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

/**
 * Project Moonbase, the agent `comfy-bot` and the humans Anna and Ben; Anna and the agent with a token (for headers
 * and response), Anna also with a session. A set "Anchor-Run" with `n` candidates of the agent.
 */
async function setup(n = 3) {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  const bot = t.user("comfy-bot", { kind: "agent" });
  const anna = t.user("anna", { projects: { moonbase: "editor" } });
  const ben = t.user("ben", { projects: { moonbase: "editor" } });
  const botToken = t.token(bot.id);
  const annaToken = t.token(anna.id);
  const sha = await t.upload("hello", "text/plain");
  const files = [{ path: "anchor.txt", sha256: sha, role: "main" }];

  /** Request with own headers; returns status, body and the response. */
  const call = async (
    client: ReturnType<typeof t.token>,
    method: string,
    path: string,
    body?: unknown,
    key?: string,
  ) => {
    const res = await client.raw(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(key === undefined ? {} : { "Idempotency-Key": key }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as any, res };
  };

  /** New set of the agent with `count` candidates and optional provenance. */
  async function run(name: string, count = n, provenance?: Record<string, unknown>) {
    const created = await botToken.request("POST", "/projects/moonbase/candidate-sets", {
      name,
      provenance,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    let candidates: { id: string; number: number }[] = [];
    if (count > 0) {
      const added = await botToken.request(
        "POST",
        `/candidate-sets/${created.body.id}/candidates`,
        {
          candidates: Array.from({ length: count }, () => ({ files })),
        },
      );
      expect(added.status).toBe(201);
      candidates = added.body.items;
    }
    return { set: created.body, candidates };
  }
  const first = await run("Anchor-Run");

  /** "None fits" as Anna, with reasons and a note. */
  const none = async (setId: string, body: { reasons?: string[]; note?: string } = {}) => {
    const res = await annaToken.request("PUT", `/candidate-sets/${setId}/decision`, {
      kind: "none",
      ...body,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };

  return { ...t, bot, anna, ben, botToken, annaToken, call, run, first, none };
}

describe("removed routes and filters", () => {
  test("marking and the outcome of a run: the routes no longer exist, not even for the admin token", async () => {
    const { api, annaToken, call, first } = await setup(3);
    const id = first.set.id;
    const candidate = first.candidates[0]?.id;
    for (const [method, path, body] of [
      ["PATCH", `/candidate-sets/${id}/candidates`, { ids: [candidate], mark: "favorite" }],
      ["PUT", `/candidate-sets/${id}/outcome`, { outcome: "refine" }],
      ["PUT", `/candidate-sets/${id}/outcome`, { outcome: "none" }],
      ["DELETE", `/candidate-sets/${id}/outcome`, undefined],
    ] as const) {
      const viaToken = await call(annaToken, method, path, body, `k-${method}`);
      expect([viaToken.status, viaToken.body?.error?.code], `${method} ${path}`).toEqual([
        404,
        "not_found",
      ]);
      const viaAdmin = await api(method, path, body);
      expect(viaAdmin.status, `${method} ${path} (Admin)`).toBe(404);
    }
    // Nothing has changed: the set is open, without a decision.
    const detail = (await annaToken.request("GET", `/candidate-sets/${id}`)).body;
    expect(detail.decision).toBeNull();
    expect(detail).not.toHaveProperty("outcome");
    // The OpenAPI description no longer knows them either.
    const paths = (await api("GET", "/openapi.json")).body.paths;
    expect(Object.keys(paths["/candidate-sets/{id}/candidates"] ?? {})).toEqual(["post"]);
    expect(paths["/candidate-sets/{id}/outcome"]).toBeUndefined();
  });

  test("`?mark=` no longer filters: all candidates, without markings, and `counts` only with total and kept", async () => {
    const { annaToken, first } = await setup(3);
    const res = await annaToken.request("GET", `/candidate-sets/${first.set.id}?mark=favorite`);
    expect(res.status).toBe(200);
    expect(res.body.candidates.map((c: { number: number }) => c.number)).toEqual([1, 2, 3]);
    for (const c of res.body.candidates) {
      for (const key of ["mark", "markedBy", "markedAt"]) expect(c).not.toHaveProperty(key);
    }
    expect(res.body.counts).toEqual({ total: 3, kept: 0 });
  });

  test("keeping only takes `new-asset`: `new-version` fails validation and creates nothing", async () => {
    const { api, annaToken, call, first } = await setup(3);
    const anchor = (await api("POST", "/assets", { project: "moonbase", name: "Anchor" })).body;
    const ids = [first.candidates[0]?.id];
    const rejected = await call(
      annaToken,
      "POST",
      `/candidate-sets/${first.set.id}/promote`,
      { ids, target: { kind: "new-version", assetId: anchor.id } },
      "k-new-version",
    );
    expect([rejected.status, rejected.body.error.code]).toEqual([400, "validation_failed"]);
    expect((await api("GET", `/assets/${anchor.id}`)).body.currentVersion).toBeNull();
    expect((await annaToken.request("GET", `/candidate-sets/${first.set.id}`)).body.counts).toEqual(
      { total: 3, kept: 0 },
    );

    const kept = await call(
      annaToken,
      "POST",
      `/candidate-sets/${first.set.id}/promote`,
      { ids, target: { kind: "new-asset", name: "Anchor 1" } },
      "k-new-asset",
    );
    expect(kept.status).toBe(201);
    expect(kept.body.asset).toMatchObject({ ref: "moonbase/anchor-1", currentVersion: 1 });
    expect((await annaToken.request("GET", `/candidate-sets/${first.set.id}`)).body.counts).toEqual(
      { total: 3, kept: 1 },
    );
  });
});

describe("feedback to the agent", () => {
  test("None fits: reasons and note are in /feedback/open; a follow-up set with derivedFrom ends the item", async () => {
    const { botToken, first, run, none } = await setup(3);
    await none(first.set.id, {
      reasons: ["proportions", "detail"],
      note: "The proportions are off",
    });
    await sleep(2);

    const open = (await botToken.request("GET", "/feedback/open")).body;
    expect(open.items).toHaveLength(1);
    expect(open.items[0]).toMatchObject({
      kind: "candidate_set",
      ref: "moonbase/anchor-run",
      url: "http://localhost:3000/p/moonbase/sets/anchor-run",
      decision: {
        kind: "none",
        pick: null,
        favorite: null,
        reasons: ["proportions", "detail"],
        note: "The proportions are off",
        by: { handle: "anna" },
      },
    });
    // Markings and the outcome of a run no longer exist.
    expect(open.items[0]).not.toHaveProperty("marks");
    expect(open.items[0]).not.toHaveProperty("outcome");

    // A follow-up set without a reference ends nothing, one with a reference does.
    await run("Some run", 1);
    expect((await botToken.request("GET", "/feedback/open")).body.items).toHaveLength(1);
    await run("Anchor-Run 2", 1, {
      derivedFrom: [{ ref: "moonbase/anchor-run", number: 1 }],
    });
    expect((await botToken.request("GET", "/feedback/open")).body.items).toEqual([]);
  });

  test("chain over two stages: every decision stays open until its follow-up set exists", async () => {
    const { botToken, first, run, none } = await setup(3);
    const open = async () =>
      (await botToken.request("GET", "/feedback/open")).body.items
        .filter((g: { decision: unknown }) => g.decision)
        .map((g: { ref: string }) => g.ref);

    await none(first.set.id, { note: "Run 1" });
    await sleep(2);
    expect(await open()).toEqual(["moonbase/anchor-run"]);

    const second = await run("Run 2", 2, {
      derivedFrom: [{ ref: "moonbase/anchor-run", number: 3 }],
    });
    expect(await open()).toEqual([]);
    await none(second.set.id, { note: "Run 2" });
    await sleep(2);
    expect(await open()).toEqual(["moonbase/run-2"]);

    await run("Run 3", 1, { derivedFrom: [{ ref: "moonbase/run-2", number: 1 }] });
    expect(await open()).toEqual([]);
  });
});

describe("provenance chain when creating a set", () => {
  test("the response returns the chain with name and web link; detail and list too", async () => {
    const { annaToken, run, first } = await setup(3);
    const second = await run("Anchor-Run 2", 2, {
      tool: "comfyui",
      derivedFrom: [
        { ref: "moonbase/anchor-run", number: 3 },
        { ref: "moonbase/anchor-run", number: 1 },
      ],
    });
    const chain = [
      {
        assetId: first.set.id,
        ref: "moonbase/anchor-run",
        name: "Anchor-Run",
        number: 3,
        url: "http://localhost:3000/p/moonbase/sets/anchor-run?c=3",
      },
      {
        assetId: first.set.id,
        ref: "moonbase/anchor-run",
        name: "Anchor-Run",
        number: 1,
        url: "http://localhost:3000/p/moonbase/sets/anchor-run?c=1",
      },
    ];
    expect(second.set.derivedFrom).toEqual(chain);
    // The provenance stays as it arrived, plus the ID of the set in every reference.
    expect(second.set.provenance).toEqual({
      tool: "comfyui",
      derivedFrom: chain.map((c) => ({ ref: c.ref, number: c.number, set: c.assetId })),
    });
    const detail = (await annaToken.request("GET", `/candidate-sets/${second.set.id}`)).body;
    expect(detail.derivedFrom).toEqual(chain);
    // Every candidate of the follow-up set carries it in its provenance.
    expect(detail.candidates[0].provenance.derivedFrom).toEqual(second.set.provenance.derivedFrom);
    const list = (await annaToken.request("GET", "/projects/moonbase/candidate-sets")).body;
    expect(list.items.map((s: { name: string }) => s.name)).toEqual(["Anchor-Run 2", "Anchor-Run"]);
    expect(list.items[0].derivedFrom).toEqual(chain);
    expect(list.items[1].derivedFrom).toEqual([]);
  });

  test("chain over two stages; a renamed set stays in it, with its current name", async () => {
    const { api, annaToken, run, first } = await setup(3);
    const second = await run("Run 2", 2, {
      derivedFrom: [{ ref: "moonbase/anchor-run", number: 2 }],
    });
    const third = await run("Run 3", 1, {
      derivedFrom: [{ ref: "moonbase/run-2", number: 1 }],
    });
    expect(third.set.derivedFrom).toMatchObject([
      { ref: "moonbase/run-2", name: "Run 2", number: 1 },
    ]);
    await api("PATCH", `/assets/${first.set.id}`, { name: "First run", slug: "first-run" });
    const detail = (await annaToken.request("GET", `/candidate-sets/${second.set.id}`)).body;
    expect(detail.derivedFrom).toMatchObject([
      {
        ref: "moonbase/first-run",
        name: "First run",
        number: 2,
        url: "http://localhost:3000/p/moonbase/sets/first-run?c=2",
      },
    ]);
  });

  test("a predecessor moved to another project stays hidden even for a restricted token", async () => {
    const { api, anna, token, run, first } = await setup(3);
    const second = await run("Run 2", 2, {
      derivedFrom: [{ ref: "moonbase/anchor-run", number: 1 }],
    });
    const home = (await api("GET", "/projects/moonbase")).body;
    await api("POST", "/projects", { name: "Secret" });
    // Anna without membership in Secret: the project is foreign to her.
    // The token may only see the project of the follow-up set.
    const restricted = token(anna.id, { projects: [home.id] });
    const read = async () =>
      (await restricted.request("GET", `/candidate-sets/${second.set.id}`)).body;
    expect((await read()).derivedFrom).toHaveLength(1);

    const moved = await api("POST", `/assets/${first.set.id}/move`, { project: "secret" });
    expect(moved.status).toBe(200);
    const after = await read();
    expect(after.derivedFrom).toEqual([]);
    const list = (await restricted.request("GET", "/projects/moonbase/candidate-sets")).body;
    expect(list.items.flatMap((s: { derivedFrom: unknown[] }) => s.derivedFrom)).toEqual([]);
    // Neither ref nor name nor link of the moved set appear anywhere in the responses.
    expect(JSON.stringify([after, list])).not.toContain("secret");
  });

  test("invalid references give 422 and create nothing; the message names the valid numbers", async () => {
    const { api, annaToken, first } = await setup(3);
    await api("POST", "/projects", { name: "Secret" });
    // Anna without membership in Secret: the project is foreign to her.
    await api("POST", "/projects/secret/candidate-sets", { name: "Vault" });
    const create = (derivedFrom: unknown) =>
      annaToken.request("POST", "/projects/moonbase/candidate-sets", {
        name: "Folge",
        provenance: { derivedFrom },
      });

    const tooHigh = await create([{ ref: "moonbase/anchor-run", number: 99 }]);
    expect([tooHigh.status, tooHigh.body.error.code]).toEqual([422, "invalid"]);
    expect(tooHigh.body.error.message).toContain("there are 1 to 3");
    const unknown = await create([{ ref: "moonbase/does-not-exist", number: 1 }]);
    const foreign = await create([{ ref: "secret/vault", number: 1 }]);
    expect([unknown.status, foreign.status]).toEqual([422, 422]);
    // A set of another project looks like an unknown one: the same message except for the ref.
    expect(foreign.body.error.message.replace("secret/vault", "x")).toBe(
      unknown.body.error.message.replace("moonbase/does-not-exist", "x"),
    );
    for (const bad of [
      "x",
      [{ ref: "moonbase/anchor-run" }],
      [{ ref: "moonbase/anchor-run", number: 0 }],
    ]) {
      expect((await create(bad)).status, JSON.stringify(bad)).toBe(422);
    }
    expect(
      (await annaToken.request("GET", "/projects/moonbase/candidate-sets")).body.items.map(
        (s: { id: string }) => s.id,
      ),
    ).toEqual([first.set.id]);
  });
});

describe("inbox", () => {
  test('Waiting for agents shows the caller\'s "None fits" until the follow-up set; Waiting for you no longer', async () => {
    const { annaToken, first, run, none } = await setup(3);
    const inbox = async (side: string) =>
      (await annaToken.request("GET", `/inbox?side=${side}`)).body.items.map(
        (e: { ref: string; reasons: string[] }) => [e.ref, ...e.reasons],
      );
    expect(await inbox("me")).toEqual([["moonbase/anchor-run", "candidates"]]);

    await none(first.set.id, { note: "more like #2" });
    expect(await inbox("me")).toEqual([]);
    expect(await inbox("agents")).toEqual([["moonbase/anchor-run", "outcome"]]);
    expect((await annaToken.request("GET", "/inbox/counts")).body).toEqual({
      me: 0,
      agents: 1,
    });

    await sleep(2);
    await run("Anchor-Run 2", 2, { derivedFrom: [{ ref: "moonbase/anchor-run", number: 2 }] });
    expect(await inbox("agents")).toEqual([]);
    // The follow-up set now waits for Anna's verdict.
    expect(await inbox("me")).toEqual([["moonbase/anchor-run-2", "candidates"]]);
  });
});
