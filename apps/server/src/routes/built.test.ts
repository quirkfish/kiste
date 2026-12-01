// Raw sets (ADR 0021) via the API: `raw` on creation, reporting built versions (`PUT …/built`), favorite and
// decisions, without Kiste copying a candidate into the target.
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, testApp } from "../testing.ts";

const apps: ReturnType<typeof testApp>[] = [];
afterEach(() => {
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
type Body = any;

/**
 * Project Moonbase with the asset "Roar" (one version, the cut sound), the agent `comfy-bot` with a token, Anna
 * (editor, session and token) and a raw set of the agent "Roar, recordings" with `n` candidates, with target
 * `moonbase/roar` or without.
 */
async function setup(options: { n?: number; target?: boolean } = {}) {
  const t = testApp();
  apps.push(t);
  await t.api("POST", "/projects", { name: "Moonbase" });
  const bot = t.user("comfy-bot", { kind: "agent" });
  const anna = t.user("anna", { projects: { moonbase: "editor" } });
  const botToken = t.token(bot.id);
  const annaToken = t.token(anna.id);
  const sha = await t.upload("cut", "audio/wav");
  const roar = (
    await t.api("POST", "/assets", {
      project: "moonbase",
      name: "Roar",
      version: { files: [{ path: "roar.wav", sha256: sha, role: "main" }] },
    })
  ).body;

  /** A set of the agent with `count` candidates (seed = number) and the values in `body`. */
  async function run(body: Record<string, unknown>, count = options.n ?? 3) {
    const created = await botToken.request("POST", "/projects/moonbase/candidate-sets", body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    if (count > 0) {
      const raw = await t.upload(`roh-${body.name}`, "audio/wav");
      const added = await botToken.request(
        "POST",
        `/candidate-sets/${created.body.id}/candidates`,
        {
          candidates: Array.from({ length: count }, (_, i) => ({
            files: [{ path: `aufnahme_${i + 1}.wav`, sha256: raw, role: "main" }],
            provenance: { seed: i + 1 },
          })),
        },
      );
      expect(added.status, JSON.stringify(added.body)).toBe(201);
    }
    return created.body;
  }
  const set = await run({
    name: "Roar, recordings",
    raw: true,
    ...(options.target === false ? {} : { target: "moonbase/roar" }),
  });

  /** The agent uploads a built version into the asset `assetId` (it becomes current); returns its number. */
  const upload = async (assetId: string, number: number) => {
    const built = await t.upload(`gebaut-${number}-${Math.random()}`, "audio/wav");
    const res = await botToken.request("POST", `/assets/${assetId}/versions`, {
      files: [{ path: "roar.wav", sha256: built, role: "main" }],
      provenance: { sources: [`${set.ref}#${number}`] },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.number as number;
  };
  const built = (setId: string, body: Record<string, unknown>) =>
    botToken.request("PUT", `/candidate-sets/${setId}/built`, body);
  const favorite = (setId: string, number: number) =>
    botToken.request("PUT", `/candidate-sets/${setId}/favorite`, { number });
  const decide = (setId: string, body: unknown) =>
    anna.request("PUT", `/candidate-sets/${setId}/decision`, body);
  const detail = async (setId: string) =>
    (await t.api("GET", `/candidate-sets/${setId}`)).body as Body;
  const targetVersions = async (setId: string) =>
    (await detail(setId)).candidates.map(
      (c: { targetVersion: { version: number } | null }) => c.targetVersion?.version ?? null,
    );
  const versions = async (assetId: string) =>
    (
      (await t.api("GET", `/assets/${assetId}/versions`)).body.items as {
        number: number;
        status: string;
      }[]
    ).map((v) => [v.number, v.status]);
  const current = async (assetId: string) =>
    (await t.api("GET", `/assets/${assetId}`)).body.currentVersion as number;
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
  /** A request with `Idempotency-Key`; returns status, body and response. */
  const withKey = async (method: string, path: string, body: unknown, key: string) => {
    const res = await botToken.raw(path, {
      method,
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Body, res };
  };

  return {
    t,
    bot,
    anna,
    botToken,
    annaToken,
    roar,
    set,
    run,
    upload,
    built,
    favorite,
    decide,
    detail,
    targetVersions,
    versions,
    current,
    openThreads,
    withKey,
  };
}

describe("POST /projects/{project}/candidate-sets with raw", () => {
  test("raw: true is on the set; false if not given; a follow-up set inherits it; disagreeing predecessors: 422", async () => {
    const s = await setup({ n: 1 });
    expect(s.set.raw).toBe(true);
    expect((await s.detail(s.set.id)).raw).toBe(true);
    const plain = await s.run({ name: "Roar, normal" }, 1);
    expect(plain.raw).toBe(false);

    const next = await s.run(
      { name: "Roar, recordings 2", provenance: { derivedFrom: [{ ref: s.set.ref, number: 1 }] } },
      0,
    );
    expect(next.raw).toBe(true);
    const notRaw = await s.run(
      {
        name: "Roar, recordings 3",
        raw: false,
        provenance: { derivedFrom: [{ ref: s.set.ref, number: 1 }] },
      },
      0,
    );
    expect(notRaw.raw).toBe(false);

    const both = {
      derivedFrom: [
        { ref: s.set.ref, number: 1 },
        { ref: plain.ref, number: 1 },
      ],
    };
    const mixed = await s.botToken.request("POST", "/projects/moonbase/candidate-sets", {
      name: "Both",
      provenance: both,
    });
    expect(mixed.status, JSON.stringify(mixed.body)).toBe(422);
    expect(mixed.body.error).toMatchObject({ code: "invalid", details: { field: "raw" } });
    expect(mixed.body.error.message).toContain("raw");
    const explicit = await s.run({ name: "Both", raw: true, provenance: both }, 0);
    expect(explicit.raw).toBe(true);
  });
});

describe("PUT /candidate-sets/{id}/built", () => {
  test("report as built, then favorite: the built version becomes current, without a copy", async () => {
    const s = await setup();
    const v2 = await s.upload(s.roar.id, 1);
    const res = await s.built(s.set.id, { number: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      number: 1,
      version: v2,
      isPick: false,
      set: {
        id: s.set.id,
        raw: true,
        favorite: null,
        pick: null,
        decision: null,
        target: { ref: "moonbase/roar", version: null, currentVersion: v2 },
      },
    });
    const candidate = (await s.detail(s.set.id)).candidates[0];
    expect(candidate.targetVersion).toEqual({
      version: v2,
      url: `${TEST_PUBLIC_URL}/p/moonbase/a/roar?v=${v2}`,
    });

    // A later version of the agent displaces the built one; the favorite makes it current again.
    const v3 = await s.upload(s.roar.id, 2);
    const fav = await s.favorite(s.set.id, 1);
    expect(fav.status, JSON.stringify(fav.body)).toBe(200);
    expect(fav.body).toMatchObject({
      favorite: 1,
      pick: 1,
      target: { version: v2, currentVersion: v2 },
    });
    expect(await s.versions(s.roar.id)).toEqual([
      [1, "draft"],
      [v2, "draft"],
      [v3, "draft"],
    ]);
  });

  test("favorite on an unbuilt candidate: 422 not_built, nothing changes", async () => {
    const s = await setup();
    const res = await s.favorite(s.set.id, 2);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.error.code).toBe("not_built");
    expect(await s.detail(s.set.id)).toMatchObject({ favorite: null, pick: null });
    expect(await s.versions(s.roar.id)).toEqual([[1, "draft"]]);
  });

  test("human and admin token: 403 agent_only; without the write scope: 403 insufficient_scope", async () => {
    const s = await setup();
    const path = `/candidate-sets/${s.set.id}/built`;
    for (const res of [
      await s.annaToken.request("PUT", path, { number: 1 }),
      await s.anna.request("PUT", path, { number: 1 }),
      await s.t.api("PUT", path, { number: 1 }),
    ]) {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(res.body.error.code).toBe("agent_only");
    }
    const reader = s.t.token(s.bot.id, { scopes: ["read"] });
    const res = await reader.request("PUT", path, { number: 1 });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("insufficient_scope");
    expect(await s.targetVersions(s.set.id)).toEqual([null, null, null]);
  });

  test("errors: set_not_raw, target_mismatch, version_taken, unknown candidate or version, set_archived", async () => {
    const s = await setup();
    // A regular set with the same target: its favorite #1 becomes version 2 of Roar.
    const plain = await s.run({ name: "Roar, normal", target: "moonbase/roar" }, 1);
    expect((await s.favorite(plain.id, 1)).status).toBe(200);
    const notRaw = await s.built(plain.id, { number: 1 });
    expect(notRaw.status, JSON.stringify(notRaw.body)).toBe(409);
    expect(notRaw.body.error.code).toBe("set_not_raw");

    const taken = await s.built(s.set.id, { number: 1, version: 2 });
    expect(taken.status, JSON.stringify(taken.body)).toBe(409);
    expect(taken.body.error.code).toBe("version_taken");

    await s.t.api("POST", "/assets", { project: "moonbase", name: "Compass" });
    const mismatch = await s.built(s.set.id, { number: 1, asset: "moonbase/compass" });
    expect(mismatch.status, JSON.stringify(mismatch.body)).toBe(422);
    expect(mismatch.body.error.code).toBe("target_mismatch");
    // The target itself, as ref or ID, is allowed.
    expect((await s.built(s.set.id, { number: 1, asset: s.roar.id, version: 1 })).status).toBe(200);

    for (const body of [{ number: 7 }, { number: 1, version: 9 }]) {
      const res = await s.built(s.set.id, body);
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(res.body.error.code).toBe("invalid");
    }
    const wrong = await s.built(s.set.id, { number: 1, extra: true });
    expect(wrong.status).toBe(400);

    expect((await s.t.api("POST", `/assets/${s.set.id}/archive`)).status).toBe(200);
    const archived = await s.built(s.set.id, { number: 2, version: 1 });
    expect(archived.status, JSON.stringify(archived.body)).toBe(409);
    expect(archived.body.error.code).toBe("set_archived");
    expect(await s.targetVersions(s.set.id)).toEqual([1, null, null]);
  });

  test("a version moves to the most recently reported candidate of the same set", async () => {
    const s = await setup();
    const v2 = await s.upload(s.roar.id, 1);
    expect((await s.built(s.set.id, { number: 1 })).status).toBe(200);
    const res = await s.built(s.set.id, { number: 2, version: v2 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await s.targetVersions(s.set.id)).toEqual([null, v2, null]);
  });

  test("without a target: asset is required and becomes the target; an invisible one is like an unknown one", async () => {
    const s = await setup({ target: false });
    expect(s.set.target).toBeNull();
    const missing = await s.built(s.set.id, { number: 1 });
    expect(missing.status, JSON.stringify(missing.body)).toBe(422);
    expect(missing.body.error.code).toBe("invalid");

    await s.t.api("POST", "/projects", { name: "Secret" });
    const hidden = (await s.t.api("POST", "/assets", { project: "secret", name: "Vault" })).body;
    const limited = s.t.token(s.bot.id, { projects: ["moonbase"] });
    const answers = [];
    for (const asset of [hidden.id, "secret/vault", "moonbase/does-not-exist"]) {
      const res = await limited.request("PUT", `/candidate-sets/${s.set.id}/built`, {
        number: 1,
        asset,
      });
      answers.push([res.status, res.body.error.code, res.body.error.message]);
    }
    expect(answers).toEqual([
      [422, "invalid", "asset: target asset not found"],
      [422, "invalid", "asset: target asset not found"],
      [422, "invalid", "asset: target asset not found"],
    ]);
    // Whoever sees the project learns the true reason.
    const all = await s.built(s.set.id, { number: 1, asset: "secret/vault" });
    expect(all.status).toBe(422);
    expect(all.body.error.message).toContain("in the set's project");

    const res = await s.built(s.set.id, { number: 1, asset: "moonbase/roar" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      version: 1,
      set: { target: { id: s.roar.id, ref: "moonbase/roar", currentVersion: 1 } },
    });
    // Now the set has a target: an invisible asset is like an unknown one.
    for (const asset of [hidden.id, "moonbase/does-not-exist"]) {
      const other = await limited.request("PUT", `/candidate-sets/${s.set.id}/built`, {
        number: 2,
        asset,
      });
      expect(other.status, JSON.stringify(other.body)).toBe(422);
      expect(other.body.error.code).toBe("target_mismatch");
    }
  });

  test("after a decision: favorite, pick, decision, current version and thread stay; isPick", async () => {
    const s = await setup();
    const v2 = await s.upload(s.roar.id, 1);
    await s.built(s.set.id, { number: 1 });
    await s.favorite(s.set.id, 1);
    expect(
      (await s.decide(s.set.id, { kind: "picked", number: 2, makeCurrent: true })).status,
    ).toBe(200);
    const thread = [[2, "Picked: #2 instead of your favorite #1. Build a new version from it."]];
    expect(await s.openThreads(s.set.id)).toEqual(thread);

    // The agent builds #2 and reports it; a #3 reported later is not the pick.
    const v3 = await s.upload(s.roar.id, 2);
    const res = await s.built(s.set.id, { number: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      number: 2,
      version: v3,
      isPick: true,
      set: {
        favorite: 1,
        pick: 2,
        decision: { kind: "picked", pick: { number: 2 } },
        target: { version: v3, currentVersion: v3 },
      },
    });
    const v4 = await s.upload(s.roar.id, 3);
    const other = await s.built(s.set.id, { number: 3 });
    expect(other.body).toMatchObject({ number: 3, version: v4, isPick: false });
    expect(await s.current(s.roar.id)).toBe(v4);
    expect(await s.targetVersions(s.set.id)).toEqual([v2, v3, v4]);
    expect(await s.openThreads(s.set.id)).toEqual(thread);
  });

  test("with Idempotency-Key: the repetition returns the first response and writes no second audit row", async () => {
    const s = await setup();
    const v2 = await s.upload(s.roar.id, 1);
    const path = `/candidate-sets/${s.set.id}/built`;
    const first = await s.withKey("PUT", path, { number: 1 }, "built-1");
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    // Meanwhile the version belongs to another candidate; the repetition still answers as the first time.
    expect((await s.built(s.set.id, { number: 2, version: v2 })).status).toBe(200);
    const again = await s.withKey("PUT", path, { number: 1 }, "built-1");
    expect(again.status).toBe(200);
    expect(again.res.headers.get("Idempotent-Replayed")).toBe("true");
    expect(again.body).toEqual(first.body);
    expect(await s.targetVersions(s.set.id)).toEqual([null, v2, null]);
    const audit = (await s.t.api("GET", "/audit?action=set.built")).body.items;
    expect(
      audit.map((e: { details: { number: number; versionNumber: number } }) => [
        e.details.number,
        e.details.versionNumber,
      ]),
    ).toEqual([
      [2, v2],
      [1, v2],
    ]);
  });
});

describe("PUT /candidate-sets/{id}/decision in raw sets", () => {
  test("taking an unbuilt #3: no version, the current one stays, the thread asks for building", async () => {
    const s = await setup();
    const v2 = await s.upload(s.roar.id, 1);
    await s.built(s.set.id, { number: 1 });
    await s.favorite(s.set.id, 1);
    const res = await s.decide(s.set.id, { kind: "picked", number: 3, makeCurrent: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      favorite: 1,
      pick: 3,
      target: { version: null, currentVersion: v2 },
      decision: {
        kind: "picked",
        pick: { number: 3, ref: "moonbase/roar", version: null, url: null },
        favorite: 1,
      },
    });
    expect(await s.versions(s.roar.id)).toEqual([
      [1, "draft"],
      [v2, "draft"],
    ]);
    expect(await s.current(s.roar.id)).toBe(v2);
    expect(await s.openThreads(s.set.id)).toEqual([
      [3, "Picked: #3 instead of your favorite #1. Build a new version from it."],
    ]);
    const group = (await s.botToken.request("GET", "/feedback/open")).body.items.find(
      (g: { assetId: string }) => g.assetId === s.set.id,
    );
    expect(group?.raw).toBe(true);
    expect(group?.decision).toMatchObject({
      kind: "picked",
      pick: { number: 3, ref: "moonbase/roar", version: null, url: null },
    });

    // A built candidate works as always: taking #1 makes its built version current again, without a copy.
    await s.upload(s.roar.id, 2);
    const back = await s.decide(s.set.id, { kind: "picked", number: 1, makeCurrent: true });
    expect(back.body).toMatchObject({ pick: 1, target: { version: v2, currentVersion: v2 } });
    expect(await s.current(s.roar.id)).toBe(v2);
    expect((await s.versions(s.roar.id)).length).toBe(3);
    expect(await s.openThreads(s.set.id)).toEqual([]);
  });

  test("without a favorite and target: Take creates no target; Looks good works without not_in_target", async () => {
    const s = await setup({ target: false });
    const assets = async () =>
      (await s.t.api("GET", "/assets?project=moonbase")).body.items.map(
        (a: { slug: string }) => a.slug,
      );
    const take = await s.decide(s.set.id, { kind: "picked", number: 2, makeCurrent: true });
    expect(take.status, JSON.stringify(take.body)).toBe(200);
    expect(take.body).toMatchObject({
      pick: 2,
      target: null,
      decision: { pick: { number: 2, ref: null, version: null, url: null }, favorite: null },
    });
    expect(await assets()).toEqual(["roar"]);
    expect(await s.openThreads(s.set.id)).toEqual([
      [2, "Picked: #2. Build a new version from it."],
    ]);

    const pass = await s.decide(s.set.id, { kind: "picked", number: 3 });
    expect(pass.status, JSON.stringify(pass.body)).toBe(200);
    expect(pass.body).toMatchObject({ pick: 3, decision: { pick: { number: 3, version: null } } });
    expect(await s.openThreads(s.set.id)).toEqual([
      [3, "Picked: #3. Build a new version from it."],
    ]);
    expect(await assets()).toEqual(["roar"]);
  });

  test("None fits with an unbuilt pick rejects the favorite's version", async () => {
    const s = await setup();
    const v2 = await s.upload(s.roar.id, 1);
    await s.built(s.set.id, { number: 1 });
    await s.favorite(s.set.id, 1);
    await s.decide(s.set.id, { kind: "picked", number: 2, makeCurrent: true });
    const res = await s.decide(s.set.id, { kind: "none", reasons: ["technical"], note: "Noisy" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.decision).toMatchObject({
      kind: "none",
      pick: { number: 2, version: null, url: null },
    });
    expect(await s.versions(s.roar.id)).toEqual([
      [1, "draft"],
      [v2, "rejected"],
    ]);
    expect(await s.openThreads(s.set.id)).toEqual([]);
  });
});
