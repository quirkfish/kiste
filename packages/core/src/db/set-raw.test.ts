// Raw sets (ADR 0021): flag on creation, built versions (`setBuilt`), favorite and decisions.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asc } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import type { AuditContext } from "../index.ts";
import { decide } from "../versions.ts";
import {
  addCandidates,
  createAgent,
  createAsset,
  createCandidateSet,
  createProject,
  createVersion,
  type Db,
  decideSet,
  getAsset,
  getCandidateSet,
  getComment,
  listAssets,
  listCandidates,
  listComments,
  listStatusChanges,
  listVersions,
  moveAsset,
  openDb,
  openFeedback,
  pickThreadBody,
  registerBlob,
  resolveComment,
  schema,
  setAssetArchived,
  setBuilt,
  setFavorite,
  setVersionStatus,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-set-raw-")), "data"));
});

const sha = (i: number) => i.toString(16).padStart(64, "0");

/** Candidate inputs `from` to `from + n - 1`: uncut takes, each with its own blob. */
function inputs(n: number, from = 1) {
  return Array.from({ length: n }, (_, k) => {
    const i = from + k;
    registerBlob(db, { sha256: sha(i), size: 100, mime: "audio/wav" });
    return {
      files: [{ path: `thirst_${i}.wav`, sha256: sha(i), role: "main" as const }],
      provenance: { take: i },
    };
  });
}

/**
 * Project Harbor, the agent `sound-bot`, the humans Alex and Anna, the asset "Thirst" with the cut game sound as v1 and
 * a raw set "Thirst, Takes" with `n` candidates of the agent, with target "Thirst" or without.
 */
function seed(options: { n?: number; target?: boolean } = {}) {
  const project = createProject(db, { name: "Harbor" });
  const bot = createAgent(db, { handle: "sound-bot", name: "Sound" });
  const alex = addHuman(db, "alex");
  const anna = addHuman(db, "anna");
  const thirst = createAsset(db, { project: project.id, name: "Thirst" });
  build(thirst.id, bot, 0);
  const set = createCandidateSet(db, {
    project: project.id,
    name: "Thirst, Takes",
    raw: true,
    ...(options.target === false ? {} : { target: "harbor/thirst" }),
  });
  addCandidates(db, set.id, inputs(options.n ?? 4), bot.id);
  const agent = { userId: bot.id };
  return { project, bot, agent, alex, anna, thirst, set };
}

/** A version built by the agent in asset `assetId` (the cut sound); it becomes current. */
function build(assetId: string, bot: { id: string }, i: number) {
  registerBlob(db, { sha256: sha(700 + i), size: 1, mime: "audio/ogg" });
  return createVersion(db, {
    assetId,
    files: [{ path: `thirst_${i}.ogg`, sha256: sha(700 + i), role: "main" }],
    provenance: i === 0 ? {} : { sources: [`harbor/thirst-takes#${i}`] },
    createdBy: bot.id,
  });
}

const human = (h: { id: string }) => ({ userId: h.id });
/** "Take" (ADR 0021). */
const take = (number: number) => ({ kind: "picked" as const, number, makeCurrent: true });
/** "Looks good" (ADR 0021). */
const pass = (number: number) => ({ kind: "picked" as const, number });

/** The version in the target per candidate, by number (`null`: not built). */
const builtVersions = (setId: string) =>
  listCandidates(db, setId).items.map((c) => c.targetVersion?.version ?? null);

/** The open root threads of a set: candidate number, text and author. */
const openThreads = (setId: string) =>
  listComments(db, setId, { state: "open" })
    .items.filter((c) => c.parentId === null)
    .map((c) => ({ version: c.version, body: c.body, author: c.author?.handle ?? null }));

describe("Flag on creation", () => {
  test("raw: true makes a raw set; without it a set is none", () => {
    const { project, set } = seed();
    expect(set.raw).toBe(true);
    expect(getCandidateSet(db, set.id).raw).toBe(true);
    const plain = createCandidateSet(db, { project: project.id, name: "Normal" });
    expect(plain.raw).toBe(false);
    expect(createCandidateSet(db, { project: project.id, name: "Aus", raw: false }).raw).toBe(
      false,
    );
  });

  test("a follow-up set with derivedFrom inherits raw; a given value counts", () => {
    const { project, set } = seed();
    const derivedFrom = [{ ref: `harbor/${set.slug}`, number: 2 }];
    const next = createCandidateSet(db, {
      project: project.id,
      name: "Thirst, Takes 2",
      provenance: { derivedFrom },
    });
    expect(next).toMatchObject({ raw: true, target: { ref: "harbor/thirst" } });
    const notRaw = createCandidateSet(db, {
      project: project.id,
      name: "Thirst, final",
      provenance: { derivedFrom },
      raw: false,
    });
    expect(notRaw.raw).toBe(false);

    // Predecessors that are not raw material pass on `false`.
    const plain = createCandidateSet(db, { project: project.id, name: "Normal" });
    addCandidates(db, plain.id, inputs(1, 50));
    const fromPlain = createCandidateSet(db, {
      project: project.id,
      name: "Normal 2",
      provenance: { derivedFrom: [{ ref: `harbor/${plain.slug}`, number: 1 }] },
    });
    expect(fromPlain.raw).toBe(false);
  });

  test("predecessors that disagree: invalid with a hint about raw, and nothing is created; with raw it works", () => {
    const { project, set } = seed();
    const plain = createCandidateSet(db, {
      project: project.id,
      name: "Normal",
      target: "harbor/thirst",
    });
    addCandidates(db, plain.id, inputs(1, 50));
    const derivedFrom = [
      { ref: `harbor/${set.slug}`, number: 1 },
      { ref: `harbor/${plain.slug}`, number: 1 },
    ];
    expect(() =>
      createCandidateSet(db, { project: project.id, name: "Beides", provenance: { derivedFrom } }),
    ).toThrow(
      expect.objectContaining({
        code: "invalid",
        message: expect.stringContaining("raw"),
        details: { field: "raw" },
      }),
    );
    expect(listAssets(db, { project: project.id }).items.map((a) => a.name)).not.toContain(
      "Beides",
    );
    const chosen = createCandidateSet(db, {
      project: project.id,
      name: "Beides",
      provenance: { derivedFrom },
      raw: true,
    });
    expect(chosen.raw).toBe(true);
  });
});

describe("Reporting a built version (setBuilt)", () => {
  test("without version: the target's current one becomes the candidate's version; favorite, pick and current version stay", () => {
    const { agent, bot, thirst, set } = seed();
    build(thirst.id, bot, 2);
    const result = setBuilt(db, agent, set.id, { number: 2 });
    expect(result).toMatchObject({ number: 2, version: 2, isPick: false });
    expect(result.set).toMatchObject({ raw: true, favorite: null, pick: null, decision: null });
    expect(result.set.target).toMatchObject({ version: null, currentVersion: 2 });
    expect(builtVersions(set.id)).toEqual([null, 2, null, null]);
    expect(getAsset(db, thirst.id).currentVersion).toBe(2);
    expect(listVersions(db, thirst.id)).toHaveLength(2);
  });

  test("with version and asset (ref or ID) of the target; the same report again changes nothing", () => {
    const { agent, bot, thirst, set } = seed();
    build(thirst.id, bot, 1);
    build(thirst.id, bot, 3);
    expect(
      setBuilt(db, agent, set.id, { number: 1, asset: "harbor/thirst", version: 2 }),
    ).toMatchObject({ version: 2 });
    expect(setBuilt(db, agent, set.id, { number: 3, asset: thirst.id, version: 3 })).toMatchObject({
      version: 3,
    });
    expect(setBuilt(db, agent, set.id, { number: 3, version: 3 }).version).toBe(3);
    expect(builtVersions(set.id)).toEqual([2, null, 3, null]);
    expect(getAsset(db, thirst.id).currentVersion).toBe(3);
  });

  test("a version of another candidate of the same set moves to the new one", () => {
    const { agent, bot, thirst, set } = seed();
    build(thirst.id, bot, 1);
    setBuilt(db, agent, set.id, { number: 1 });
    setBuilt(db, agent, set.id, { number: 3 });
    expect(builtVersions(set.id)).toEqual([null, null, 2, null]);
  });

  test("without a target: asset becomes the set's target; without asset invalid", () => {
    const { agent, thirst, set } = seed({ target: false });
    expect(set.target).toBeNull();
    expect(() => setBuilt(db, agent, set.id, { number: 1 })).toThrow(
      expect.objectContaining({ code: "invalid", message: expect.stringContaining("asset") }),
    );
    const result = setBuilt(db, agent, set.id, { number: 1, asset: "harbor/thirst" });
    expect(result.set.target).toMatchObject({
      assetId: thirst.id,
      version: null,
      currentVersion: 1,
    });
    expect(builtVersions(set.id)).toEqual([1, null, null, null]);
  });

  test("without a target, asset is checked like target on creation, and nothing changes", () => {
    const { agent, project, set } = seed({ target: false });
    const other = createProject(db, { name: "Other" });
    const foreign = createAsset(db, { project: other.id, name: "Foreign" });
    const archived = createAsset(db, { project: project.id, name: "Old" });
    setAssetArchived(db, archived.id, true);
    const empty = createAsset(db, { project: project.id, name: "Empty" });
    for (const [asset, message] of [
      ["harbor/does-not-exist", "target asset not found"],
      [`harbor/${set.slug}`, "not a candidate set"],
      [foreign.id, "in the set's project"],
      ["harbor/old", "archived"],
      [empty.id, "no version yet"],
    ]) {
      expect(() => setBuilt(db, agent, set.id, { number: 1, asset })).toThrow(
        expect.objectContaining({
          code: "invalid",
          message: expect.stringContaining(message as string),
        }),
      );
    }
    expect(getCandidateSet(db, set.id).target).toBeNull();
    expect(builtVersions(set.id)).toEqual([null, null, null, null]);
  });

  test("an asset other than the target: target_mismatch; an unknown version or an unknown candidate: invalid", () => {
    const { agent, project, set } = seed();
    createAsset(db, { project: project.id, name: "Hunger" });
    for (const asset of ["harbor/hunger", "harbor/does-not-exist"]) {
      expect(() => setBuilt(db, agent, set.id, { number: 1, asset })).toThrow(
        expect.objectContaining({ code: "invalid", reason: "target_mismatch" }),
      );
    }
    expect(() => setBuilt(db, agent, set.id, { number: 1, version: 7 })).toThrow(
      expect.objectContaining({ code: "invalid", message: expect.stringContaining("7") }),
    );
    expect(() => setBuilt(db, agent, set.id, { number: 9 })).toThrow(
      expect.objectContaining({ code: "invalid", message: expect.stringContaining("9") }),
    );
    expect(builtVersions(set.id)).toEqual([null, null, null, null]);
  });

  test("a version that belongs to a candidate of another set: version_taken", () => {
    const { agent, thirst, project, set } = seed();
    // A normal set with a favorite creates its copy as v2.
    const plain = createCandidateSet(db, {
      project: project.id,
      name: "Normal",
      target: thirst.id,
    });
    addCandidates(db, plain.id, inputs(1, 60), agent.userId);
    setFavorite(db, agent, plain.id, 1);
    expect(() => setBuilt(db, agent, set.id, { number: 1, version: 2 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "version_taken" }),
    );
    expect(builtVersions(set.id)).toEqual([null, null, null, null]);
    expect(builtVersions(plain.id)).toEqual([2]);
  });

  test("agents only: a human and the admin token get agent_only", () => {
    const { alex, set } = seed();
    for (const actor of [human(alex), { userId: null }]) {
      expect(() => setBuilt(db, actor, set.id, { number: 1 })).toThrow(
        expect.objectContaining({ code: "forbidden", reason: "agent_only" }),
      );
    }
  });

  test("a normal set: set_not_raw; an archived set: set_archived; an archived or moved target: target_archived or target_moved", () => {
    const { agent, thirst, project, set } = seed();
    const plain = createCandidateSet(db, {
      project: project.id,
      name: "Normal",
      target: thirst.id,
    });
    addCandidates(db, plain.id, inputs(1, 60), agent.userId);
    expect(() => setBuilt(db, agent, plain.id, { number: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "set_not_raw" }),
    );
    setAssetArchived(db, thirst.id, true);
    expect(() => setBuilt(db, agent, set.id, { number: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_archived" }),
    );
    setAssetArchived(db, thirst.id, false);
    moveAsset(db, thirst.id, createProject(db, { name: "Other" }).id);
    expect(() => setBuilt(db, agent, set.id, { number: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_moved" }),
    );
    setAssetArchived(db, set.id, true);
    expect(() => setBuilt(db, agent, set.id, { number: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "set_archived" }),
    );
    expect(builtVersions(set.id)).toEqual([null, null, null, null]);
  });

  test("after a decision: allowed; pick, decision, thread and current version stay, isPick names the pick", () => {
    const { agent, bot, thirst, alex, set } = seed();
    build(thirst.id, bot, 1);
    setBuilt(db, agent, set.id, { number: 1 });
    setFavorite(db, agent, set.id, 1);
    decideSet(db, human(alex), set.id, take(3));
    const thread = openThreads(set.id);
    expect(thread).toHaveLength(1);

    // First a new take of #2 (not the pick), then the one of #3.
    build(thirst.id, bot, 2);
    expect(setBuilt(db, agent, set.id, { number: 2 }).isPick).toBe(false);
    build(thirst.id, bot, 3);
    const result = setBuilt(db, agent, set.id, { number: 3 });
    expect(result).toMatchObject({ number: 3, version: 4, isPick: true });
    expect(result.set).toMatchObject({
      favorite: 1,
      pick: 3,
      decision: { kind: "picked", pick: { number: 3, version: 4 } },
      target: { version: 4, currentVersion: 4 },
    });
    expect(builtVersions(set.id)).toEqual([2, 3, 4, null]);
    expect(openThreads(set.id)).toEqual(thread);
  });
});

describe("Favorite", () => {
  test("an unbuilt candidate: not_built, and nothing changes", () => {
    const { agent, thirst, set } = seed();
    expect(() => setFavorite(db, agent, set.id, 2)).toThrow(
      expect.objectContaining({ code: "invalid", reason: "not_built" }),
    );
    expect(getCandidateSet(db, set.id)).toMatchObject({ favorite: null, pick: null });
    expect(listVersions(db, thirst.id)).toHaveLength(1);
  });

  test("a built one: its version becomes the current one, without creating another", () => {
    const { agent, bot, thirst, set } = seed();
    build(thirst.id, bot, 2);
    setBuilt(db, agent, set.id, { number: 2 });
    build(thirst.id, bot, 9);
    expect(getAsset(db, thirst.id).currentVersion).toBe(3);

    const result = setFavorite(db, agent, set.id, 2);
    expect(result.createdVersionIds).toEqual([]);
    expect(result.set).toMatchObject({
      favorite: 2,
      pick: 2,
      target: { version: 2, currentVersion: 2 },
    });
    expect(getAsset(db, thirst.id).currentVersion).toBe(2);
    expect(listVersions(db, thirst.id).map((v) => v.number)).toEqual([1, 2, 3]);
  });
});

/** Set with a built favorite #1 (v2 in the target). */
function seedWithFavorite(options: { n?: number; target?: boolean } = {}) {
  const seeded = seed(options);
  const { agent, bot, thirst, set } = seeded;
  build(thirst.id, bot, 1);
  setBuilt(db, agent, set.id, { number: 1 });
  setFavorite(db, agent, set.id, 1);
  return seeded;
}

describe("Decisions", () => {
  test("Take on an unbuilt #3: only the pick, no version, the current one stays; a thread asks for building", () => {
    const { bot, thirst, alex, set } = seedWithFavorite();
    const before = db.select().from(schema.jobs).all().length;
    const result = decide(db, human(alex), set.id, take(3));

    expect(result.createdVersionIds).toEqual([]);
    expect(db.select().from(schema.jobs).all()).toHaveLength(before);
    expect(result.set).toMatchObject({
      favorite: 1,
      pick: 3,
      target: { ref: "harbor/thirst", version: null, currentVersion: 2 },
    });
    expect(result.set.decision).toMatchObject({
      kind: "picked",
      pick: { number: 3, ref: "harbor/thirst", version: null },
      favorite: 1,
    });
    expect(listVersions(db, thirst.id).map((v) => v.number)).toEqual([1, 2]);
    expect(getAsset(db, thirst.id).currentVersion).toBe(2);
    expect(builtVersions(set.id)).toEqual([2, null, null, null]);
    expect(openThreads(set.id)).toEqual([
      {
        version: 3,
        body: "Picked: #3 instead of your favorite #1. Build a new version from it.",
        author: "alex",
      },
    ]);
    // The agent sees the request in its open feedback, on the set.
    const group = openFeedback(db, { userId: bot.id }).items.find((g) => g.assetId === set.id);
    expect(group?.raw).toBe(true);
    expect(group?.threads.map((t) => [t.version, t.comments[0]?.body])).toEqual([
      [3, pickThreadBody(3, 1, true)],
    ]);
    expect(group?.decision?.pick).toEqual({
      number: 3,
      ref: "harbor/thirst",
      projectSlug: "harbor",
      slug: "thirst",
      version: null,
    });
  });

  test("without favorite and without target: Take creates no target; the thread names no favorite, the pick no target", () => {
    const { project, alex, set } = seed({ target: false });
    const assetsBefore = listAssets(db, { project: project.id }).items.length;
    const { set: after } = decideSet(db, { userId: null }, set.id, take(2));
    expect(after).toMatchObject({ favorite: null, pick: 2, target: null });
    expect(after.decision?.pick).toEqual({
      number: 2,
      ref: null,
      projectSlug: null,
      slug: null,
      version: null,
    });
    expect(listAssets(db, { project: project.id }).items).toHaveLength(assetsBefore);
    expect(openThreads(set.id)).toEqual([
      { version: 2, body: "Picked: #2. Build a new version from it.", author: null },
    ]);
    // Looks good on another unbuilt one: no not_in_target, the thread moves to the new pick.
    decideSet(db, human(alex), set.id, pass(4));
    expect(getCandidateSet(db, set.id)).toMatchObject({ pick: 4, target: null });
    expect(openThreads(set.id)).toEqual([
      { version: 4, body: pickThreadBody(4, null, true), author: "alex" },
    ]);
  });

  test("Looks good on the unbuilt pick: only the decision, the open thread stays", () => {
    const { anna, alex, set } = seedWithFavorite();
    decideSet(db, human(alex), set.id, take(3));
    const [first] = listComments(db, set.id).items;
    const { set: after } = decideSet(db, human(anna), set.id, pass(3));
    expect(after.decision).toMatchObject({ kind: "picked", pick: { number: 3, version: null } });
    expect(listComments(db, set.id).items.map((c) => [c.id, c.state])).toEqual([
      [first?.id, "open"],
    ]);
  });

  test("Take on a built candidate makes its version current; back to the favorite resolves the thread", () => {
    const { agent, bot, thirst, alex, set } = seedWithFavorite();
    build(thirst.id, bot, 2);
    setBuilt(db, agent, set.id, { number: 2 });
    // The agent has kept working on the sound in the meantime.
    build(thirst.id, bot, 9);
    decideSet(db, human(alex), set.id, take(1));
    expect(getAsset(db, thirst.id).currentVersion).toBe(2);
    expect(openThreads(set.id)).toEqual([]);

    const result = decideSet(db, human(alex), set.id, take(2));
    expect(result.createdVersionIds).toEqual([]);
    expect(result.set.decision?.pick).toMatchObject({ number: 2, version: 3 });
    expect(getAsset(db, thirst.id).currentVersion).toBe(3);
    expect(listVersions(db, thirst.id)).toHaveLength(4);
    // Built, but not the favorite: the thread as in any set.
    expect(openThreads(set.id)).toEqual([
      { version: 2, body: pickThreadBody(2, 1), author: "alex" },
    ]);
  });

  test("a favorite whose version went to another candidate counts as not built", () => {
    const { agent, alex, set } = seedWithFavorite();
    setBuilt(db, agent, set.id, { number: 2 });
    decideSet(db, human(alex), set.id, pass(1));
    expect(openThreads(set.id)).toEqual([
      { version: 1, body: "Picked: #1. Build a new version from it.", author: "alex" },
    ]);
  });

  test("after building, the agent resolves the thread; a new pick creates a new one", () => {
    const { agent, bot, thirst, alex, set } = seedWithFavorite();
    decideSet(db, human(alex), set.id, take(3));
    const [thread] = listComments(db, set.id).items;
    build(thirst.id, bot, 3);
    setBuilt(db, agent, set.id, { number: 3 });
    expect(getComment(db, thread?.id as string).state).toBe("open");
    resolveComment(db, { userId: bot.id, mayModerate: false }, thread?.id as string);
    expect(openThreads(set.id)).toEqual([]);

    decideSet(db, human(alex), set.id, take(4));
    expect(openThreads(set.id)).toEqual([
      { version: 4, body: pickThreadBody(4, 1, true), author: "alex" },
    ]);
  });

  test("None fits with an unbuilt pick rejects the favorite's version in the target", () => {
    const { thirst, alex, set } = seedWithFavorite();
    decideSet(db, human(alex), set.id, take(3));
    const { set: after } = decideSet(db, human(alex), set.id, { kind: "none", note: "too harsh" });
    expect(after.decision).toMatchObject({ kind: "none", pick: { number: 3, version: null } });
    expect(listVersions(db, thirst.id).map((v) => [v.number, v.status])).toEqual([
      [1, "draft"],
      [2, "rejected"],
    ]);
    expect(openThreads(set.id)).toEqual([]);
    // Take on an unbuilt one approves nothing and resets nothing.
    decideSet(db, human(alex), set.id, take(4));
    expect(getAsset(db, thirst.id).status).toBe("rejected");
  });

  test("None fits without a built favorite: only the decision", () => {
    const { thirst, alex, set } = seed();
    decideSet(db, human(alex), set.id, take(2));
    decideSet(db, human(alex), set.id, { kind: "none" });
    expect(listVersions(db, thirst.id).map((v) => v.status)).toEqual(["draft"]);
  });
});

describe("Decision picked and approval in raw sets (ADR 0025)", () => {
  /** A built candidate #1 (version 2 in the target). */
  function builtSeed() {
    const s = seed();
    build(s.thirst.id, s.bot, 1);
    setBuilt(db, s.agent, s.set.id, { number: 1 });
    return s;
  }

  test("Looks good without version: nothing is approved; a rejected version becomes draft again", () => {
    const { thirst, alex, set } = builtSeed();
    decideSet(db, human(alex), set.id, pass(1));
    expect(listVersions(db, thirst.id).map((v) => v.status)).toEqual(["draft", "draft"]);
    setVersionStatus(db, human(alex), thirst.id, 2, { status: "rejected", reason: "no" });
    decideSet(db, human(alex), set.id, pass(1));
    expect(listVersions(db, thirst.id).map((v) => v.status)).toEqual(["draft", "draft"]);
  });

  test("with a matching version: approved, the history names the human", () => {
    const { thirst, alex, set } = builtSeed();
    decideSet(db, human(alex), set.id, { ...pass(1), version: 2 });
    expect(listVersions(db, thirst.id).map((v) => v.status)).toEqual(["draft", "approved"]);
    expect(listStatusChanges(db, thirst.id, { version: 2 })).toMatchObject([
      { from: "draft", to: "approved", actor: { handle: "alex" } },
    ]);
  });

  test("the agent moves the candidate after loading: version_changed, neither decision nor status change", () => {
    const { agent, bot, thirst, alex, set } = builtSeed();
    build(thirst.id, bot, 2);
    setBuilt(db, agent, set.id, { number: 1, version: 3 });
    expect(() => decideSet(db, human(alex), set.id, { ...pass(1), version: 2 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "version_changed" }),
    );
    expect(getCandidateSet(db, set.id).decision).toBeNull();
    expect(listVersions(db, thirst.id).map((v) => v.status)).toEqual(["draft", "draft", "draft"]);
    expect(listStatusChanges(db, thirst.id)).toEqual([]);
    // With the current version it works.
    decideSet(db, human(alex), set.id, { ...pass(1), version: 3 });
    expect(listVersions(db, thirst.id).map((v) => v.status)).toEqual([
      "draft",
      "draft",
      "approved",
    ]);
  });

  test("version with an unbuilt pick: version_changed", () => {
    const { alex, set } = seed();
    expect(() => decideSet(db, human(alex), set.id, { ...take(2), version: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "version_changed" }),
    );
    expect(getCandidateSet(db, set.id).decision).toBeNull();
  });
});

describe("Audit log", () => {
  const audit: AuditContext = {
    auth: "token",
    actorId: null,
    tokenId: null,
    via: "direct",
    requestId: "req-307",
  };
  const rows = () =>
    db
      .select({ action: schema.auditEvents.action, details: schema.auditEvents.details })
      .from(schema.auditEvents)
      .orderBy(asc(schema.auditEvents.id))
      .all();

  test("set.built with number, target and version; set.decided of an unbuilt pick without versionNumber", () => {
    const { agent, bot, thirst, alex, set } = seed();
    const noTarget = createCandidateSet(db, { project: set.projectId, name: "Without", raw: true });
    addCandidates(db, noTarget.id, inputs(2, 80), bot.id);
    build(thirst.id, bot, 1);
    const start = rows().length;

    setBuilt(db, { ...agent, audit }, set.id, { number: 1 });
    decideSet(db, { ...human(alex), audit }, set.id, take(3));
    decideSet(db, { ...human(alex), audit }, noTarget.id, pass(2));
    const target = { assetId: thirst.id, ref: "harbor/thirst" };
    expect(rows().slice(start)).toEqual([
      { action: "set.built", details: { number: 1, target, versionNumber: 2 } },
      {
        action: "set.decided",
        details: {
          kind: "picked",
          number: 3,
          reasons: [],
          makeCurrent: true,
          target: { ...target, isNew: false },
        },
      },
      {
        action: "set.decided",
        details: { kind: "picked", number: 2, reasons: [], makeCurrent: false },
      },
    ]);
  });
});
