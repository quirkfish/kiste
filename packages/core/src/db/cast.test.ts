// A project's cast (ADR 0025, sections 1 and 2): states, precedence, "new since the last pass", "in game", runs, sorting
// and paging.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addHuman, addMember } from "../../test/humans.ts";
import {
  addCandidates,
  type Cast,
  type CastFilter,
  cast,
  castCounts,
  createAgent,
  createAsset,
  createCandidateSet,
  createComment,
  createProject,
  createVersion,
  type Db,
  decideSet,
  moveAsset,
  openDb,
  registerBlob,
  removeConsumer,
  setAssetArchived,
  setBuilt,
  setFavorite,
  setNeeded,
  setProjectSeen,
  setVersionStatus,
  suggestDeletion,
  syncUsage,
  trashAsset,
  trashCast,
  updateAsset,
} from "./index.ts";

let db: Db;
/** The clock only runs when a test sets it: `at(ms)`. */
const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);
const at = (ms: number) => vi.setSystemTime(new Date(T0 + ms));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-cast-")), "data"));
});
afterEach(() => {
  vi.useRealTimers();
});

const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];

/** Project Moonbase with the agent `comfy-bot` and the humans Alex (viewer of the cast) and Anna. */
function seed() {
  const project = createProject(db, { name: "Moonbase" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const alex = addHuman(db, "alex");
  const anna = addHuman(db, "anna");
  addMember(db, project.id, alex, "editor");
  addMember(db, project.id, anna, "editor");
  return { project, bot, alex, anna };
}

/** Asset with `versions` versions of the agent (or of `createdBy`). */
function asset(project: string, name: string, createdBy?: string, versions = 1) {
  const created = createAsset(db, { project, name });
  for (let i = 0; i < versions; i++) createVersion(db, { assetId: created.id, files, createdBy });
  return created;
}

const view = (userId: string, project: string, filter: Partial<CastFilter> = {}) =>
  cast(db, { userId, project, ...filter });
/** Short form: slug and state per entry. */
const states = (result: Cast) => result.items.map((e) => [e.slug, e.state]);

describe("States", () => {
  test("without a pass everything not judged is new; judged are `approved`, `rejected` and open root threads of a human on the current version", () => {
    const { project, bot, alex, anna } = seed();
    const fresh = asset(project.id, "Fresh", bot.id);
    at(1000);
    const cleared = asset(project.id, "Cleared", bot.id);
    setVersionStatus(db, { userId: alex.id }, cleared.id, 1, { status: "approved" });
    const gone = asset(project.id, "Gone", bot.id);
    setVersionStatus(db, { userId: alex.id }, gone.id, 1, { status: "rejected" });
    // A human (not the viewer) has an open root thread on the current version: it is the agent's turn.
    const commented = asset(project.id, "Commented", bot.id);
    createComment(db, anna.actor, { assetId: commented.id, body: "lighter" });
    // A thread of the agent, a resolved one and one on an older version judge nothing.
    const agentThread = asset(project.id, "Agent-Thread", bot.id);
    createComment(
      db,
      { userId: bot.id, mayModerate: false },
      {
        assetId: agentThread.id,
        body: "Question",
      },
    );
    const old = asset(project.id, "Old", bot.id);
    createComment(db, anna.actor, { assetId: old.id, body: "lighter" });
    createVersion(db, { assetId: old.id, files, createdBy: bot.id });
    // "In review" makes no difference.
    const inReview = asset(project.id, "In Review", bot.id);
    setVersionStatus(db, { userId: bot.id }, inReview.id, 1, { status: "review" });
    void fresh;

    const result = view(alex.id, project.id);
    expect(Object.fromEntries(states(result))).toEqual({
      fresh: "new",
      cleared: "never",
      gone: "never",
      commented: "never",
      "agent-thread": "new",
      old: "new",
      "in-review": "new",
    });
    expect(result.counts).toEqual({
      waiting: 0,
      new: 4,
      in_game: 0,
      needed: 0,
      left_game: 0,
      never: 3,
    });
    expect(result.seenAt).toBeNull();
    expect(result.syncedAt).toBeNull();
    // 1 ms before the query: a version from the same millisecond does not count as seen after "Seen everything".
    expect(result.asOf).toEqual(new Date(T0 + 999));
  });

  test("precedence: an asset with a mention and a new version is `waiting`, not `new`", () => {
    const { project, bot, alex, anna } = seed();
    const anchor = asset(project.id, "Anchor", bot.id);
    createComment(db, anna.actor, { assetId: anchor.id, body: "@alex take a look" });
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
    at(1000);
    asset(project.id, "Cabin", bot.id);

    const result = view(alex.id, project.id);
    expect(result.items.map((e) => [e.slug, e.state, e.reasons])).toEqual([
      ["anchor", "waiting", ["mentioned"]],
      ["cabin", "new", []],
    ]);
    expect(result.counts).toMatchObject({ waiting: 1, new: 1 });
    // The inbox entry is the asset itself; what does not wait has none.
    expect(result.items.map((e) => e.waitingRef)).toEqual([`${project.slug}/anchor`, null]);
    // Nothing waits for Anna: for her Anchor is just new.
    expect(states(view(anna.id, project.id))).toEqual([
      ["cabin", "new"],
      ["anchor", "new"],
    ]);
  });

  test("a waiting set with a target makes the target `waiting`; a set without a target with `candidates` is an entry of its own, other sets never", () => {
    const { project, bot, alex } = seed();
    const anchor = asset(project.id, "Anchor", bot.id);
    const run = createCandidateSet(db, {
      project: project.id,
      name: "Anchor-Run",
      target: anchor.id,
    });
    addCandidates(db, run.id, [{ files }, { files }], bot.id);
    at(1000);
    const cleared = createCandidateSet(db, { project: project.id, name: "Free Run" });
    addCandidates(db, cleared.id, [{ files }], bot.id);
    at(2000);
    // With a favorite a set waits for nobody and has no entry; the pick lands in a new target.
    const fav = createCandidateSet(db, { project: project.id, name: "Favorite-Run" });
    addCandidates(db, fav.id, [{ files }], bot.id);
    setFavorite(db, { userId: bot.id }, fav.id, 1);

    const result = view(alex.id, project.id);
    expect(result.items.map((e) => [e.kind, e.slug, e.state, e.reasons])).toEqual([
      ["candidate_set", "free-run", "waiting", ["candidates"]],
      ["asset", "anchor", "waiting", ["candidates"]],
      ["asset", "favorite-run-2", "new", []],
    ]);
    // The inbox entry is the set (for the target the run that makes it wait), not the asset.
    expect(result.items.map((e) => e.waitingRef)).toEqual([
      `${project.slug}/free-run`,
      `${project.slug}/anchor-run`,
      null,
    ]);
    const set = result.items[0];
    expect(set).toMatchObject({ currentVersion: null, status: null, runs: 0, currentRun: null });
    expect(set?.usage).toEqual({
      state: "never",
      version: null,
      path: null,
      morePaths: 0,
      until: null,
      consumer: null,
      consumers: 0,
    });
    // Without the right to act `candidates` does not wait: Anchor is then new, the sets are missing.
    expect(states(view(alex.id, project.id, { actionableProjectIds: [] }))).toEqual([
      ["favorite-run-2", "new"],
      ["anchor", "new"],
    ]);
  });

  test("an asset without a version is not `new`: there is nothing to judge (ADR 0025, addendum)", () => {
    const { project, bot, alex } = seed();
    createAsset(db, { project: project.id, name: "Empty" });
    asset(project.id, "Full", bot.id);
    expect(Object.fromEntries(states(view(alex.id, project.id)))).toEqual({
      empty: "never",
      full: "new",
    });
    expect(castCounts(db, { userId: alex.id })[0]?.counts.new).toBe(1);
  });

  test("a human's unbuilt pick after the current version does not make the target `new`; built or superseded it does (ADR 0025, addendum)", () => {
    const { project, bot, alex } = seed();
    const target = asset(project.id, "Target", bot.id);
    const set = createCandidateSet(db, {
      project: project.id,
      name: "Target, takes",
      raw: true,
      target: target.id,
    });
    addCandidates(
      db,
      set.id,
      [1, 2].map((i) => {
        const sha256 = String(i).repeat(64);
        registerBlob(db, { sha256, size: 1, mime: "image/png" });
        return { files: [{ path: `take_${i}.png`, sha256, role: "main" as const }] };
      }),
      bot.id,
    );
    // v1 is #1 built and the favorite; so the set does not wait for a pick.
    setBuilt(db, { userId: bot.id }, set.id, { number: 1, version: 1 });
    setFavorite(db, { userId: bot.id }, set.id, 1);
    expect(states(view(alex.id, project.id))).toEqual([["target", "new"]]);

    const takeTwo = () =>
      decideSet(db, { userId: alex.id }, set.id, {
        kind: "picked",
        number: 2,
        makeCurrent: true,
      });
    at(1000);
    takeTwo();
    // It is the agent's turn: it builds #2.
    expect(states(view(alex.id, project.id))).toEqual([["target", "never"]]);
    expect(castCounts(db, { userId: alex.id })[0]?.counts.new).toBe(0);

    // If it uploads a version, the pick is older than the current version: new again.
    at(2000);
    createVersion(db, { assetId: target.id, files, createdBy: bot.id });
    expect(states(view(alex.id, project.id))).toEqual([["target", "new"]]);

    // A new pick afterwards counts again; if the agent then assigns a version to #2, the pick is built and the version
    // is to be judged.
    at(3000);
    takeTwo();
    expect(states(view(alex.id, project.id))).toEqual([["target", "never"]]);
    setBuilt(db, { userId: bot.id }, set.id, { number: 2, version: 2 });
    expect(states(view(alex.id, project.id))).toEqual([["target", "new"]]);
  });

  test("archived assets and assets in the trash are missing", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "Anchor", bot.id);
    const archiviert = asset(project.id, "Archived", bot.id);
    setAssetArchived(db, archiviert.id, true);
    const deleted = asset(project.id, "Deleted", bot.id);
    trashAsset(db, deleted.id, alex.id);
    expect(states(view(alex.id, project.id))).toEqual([["anchor", "new"]]);
  });
});

describe("In game", () => {
  test("project without a sync: `syncedAt` null, everything `never`; with a sync and an empty list `syncedAt` is set", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "Anchor", bot.id);
    asset(project.id, "Cabin", bot.id);
    at(1000);
    setProjectSeen(db, alex.id, project.id, new Date(T0 + 1000));
    const before = view(alex.id, project.id);
    expect(before.syncedAt).toBeNull();
    expect(before.items.map((e) => [e.state, e.usage.state])).toEqual([
      ["never", "never"],
      ["never", "never"],
    ]);
    at(2000);
    syncUsage(db, project.slug, []);
    expect(view(alex.id, project.id).syncedAt).toEqual(new Date(T0 + 2000));
  });

  test("state, path, more paths and `until`: open first a row that is behind, then the alphabetically first path; no longer in game the most recently closed row", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "Anchor", bot.id, 2);
    asset(project.id, "Cabin", bot.id);
    asset(project.id, "Buoy", bot.id);
    asset(project.id, "Mast", bot.id, 2);
    const anchor = [
      { asset: "anchor", version: 2, path: "sfx/z.ogg" },
      { asset: "anchor", version: 2, path: "sfx/b.ogg" },
      { asset: "anchor", version: 1, path: "sfx/m.ogg" },
    ];
    at(1000);
    syncUsage(db, project.slug, [
      ...anchor,
      { asset: "cabin", version: 1, path: "img/cabin.png" },
      { asset: "mast", version: 1, path: "a/early.png" },
    ]);
    // Mast switches to version 2 under two paths; both drop out later at the same time.
    at(1500);
    syncUsage(db, project.slug, [
      ...anchor,
      { asset: "cabin", version: 1, path: "img/cabin.png" },
      { asset: "mast", version: 2, path: "z/late.png" },
      { asset: "mast", version: 2, path: "m/late.png" },
    ]);
    at(2000);
    syncUsage(db, project.slug, anchor);
    at(3000);
    setProjectSeen(db, alex.id, project.id, new Date(T0 + 3000));

    const result = view(alex.id, project.id);
    const bySlug = Object.fromEntries(result.items.map((e) => [e.slug, e]));
    expect(bySlug.anchor?.state).toBe("in_game");
    // The row shown is the one that is behind (v1), not the alphabetically first path of the current version.
    expect(bySlug.anchor?.usage).toEqual({
      state: "in_game",
      version: 1,
      path: "sfx/m.ogg",
      morePaths: 2,
      until: null,
      consumer: "default",
      consumers: 1,
    });
    expect(bySlug.cabin?.state).toBe("left_game");
    expect(bySlug.cabin?.usage).toEqual({
      state: "left_game",
      version: 1,
      path: "img/cabin.png",
      morePaths: 0,
      until: new Date(T0 + 2000),
      consumer: "default",
      consumers: 0,
    });
    // Not the earlier closed row of version 1; at the same time the alphabetically first path.
    expect(bySlug.mast?.usage).toEqual({
      state: "left_game",
      version: 2,
      path: "m/late.png",
      morePaths: 0,
      until: new Date(T0 + 2000),
      consumer: "default",
      consumers: 0,
    });
    expect(bySlug.buoy?.usage).toEqual({
      state: "never",
      version: null,
      path: null,
      morePaths: 0,
      until: null,
      consumer: null,
      consumers: 0,
    });
    expect(bySlug.buoy?.state).toBe("never");
    expect(result.counts).toEqual({
      waiting: 0,
      new: 0,
      in_game: 1,
      needed: 0,
      left_game: 2,
      never: 1,
    });
  });

  test("if `syncUsage` renames a path of the same version, the asset does not become new; another version in game does", () => {
    const { project, bot, alex } = seed();
    const anchor = asset(project.id, "Anchor", bot.id, 2);
    at(1000);
    syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "sfx/anchor.ogg" }]);
    // First use of the version in game is a change (after the current version was created).
    expect(view(alex.id, project.id).items[0]?.changedAt).toEqual(new Date(T0 + 1000));
    at(2000);
    setProjectSeen(db, alex.id, project.id, new Date(T0 + 2000));
    at(3000);
    syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "sfx/new/anchor.ogg" }]);
    const renamed = view(alex.id, project.id).items[0];
    expect(renamed?.state).toBe("in_game");
    expect(renamed?.changedAt).toEqual(new Date(T0 + 1000));
    expect(renamed?.usage.path).toBe("sfx/new/anchor.ogg");

    at(4000);
    syncUsage(db, project.slug, [{ asset: "anchor", version: 2, path: "sfx/new/anchor.ogg" }]);
    const switched = view(alex.id, project.id).items[0];
    expect(switched?.state).toBe("new");
    expect(switched?.changedAt).toEqual(new Date(T0 + 4000));
    void anchor;
  });

  test("several consumers (ADR 0026): the first open row by consumer and path is shown, `morePaths` across all", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "Anchor", bot.id, 2);
    asset(project.id, "Cabin", bot.id);
    at(1000);
    syncUsage(db, project.slug, [{ asset: "anchor", version: 2, path: "a/anchor.ogg" }], {
      consumer: "zebra",
    });
    syncUsage(
      db,
      project.slug,
      [
        { asset: "anchor", version: 1, path: "z/anchor.ogg" },
        { asset: "anchor", version: 1, path: "m/anchor.ogg" },
        { asset: "cabin", version: 1, path: "k.png" },
      ],
      { consumer: "sketchbook" },
    );
    syncUsage(
      db,
      project.slug,
      [
        { asset: "anchor", version: 2, path: "a/anchor.ogg" },
        { asset: "cabin", version: 1, path: "a.png" },
      ],
      { consumer: "zebra" },
    );
    at(2000);
    // Cabin drops out at `sketchbook`, later at `zebra`: the most recently closed row is shown.
    syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "z/anchor.ogg" }], {
      consumer: "sketchbook",
    });
    at(3000);
    syncUsage(db, project.slug, [{ asset: "anchor", version: 2, path: "a/anchor.ogg" }], {
      consumer: "zebra",
    });
    at(4000);
    setProjectSeen(db, alex.id, project.id, new Date(T0 + 4000));

    const bySlug = Object.fromEntries(view(alex.id, project.id).items.map((e) => [e.slug, e]));
    expect(bySlug.anchor?.usage).toEqual({
      state: "in_game",
      version: 1,
      path: "z/anchor.ogg",
      morePaths: 1,
      until: null,
      consumer: "sketchbook",
      consumers: 2,
    });
    expect(bySlug.cabin?.usage).toEqual({
      state: "left_game",
      version: 1,
      path: "a.png",
      morePaths: 0,
      until: new Date(T0 + 3000),
      consumer: "zebra",
      consumers: 0,
    });
    // Two versions in game at two consumers: "Previously" is the one other than the current.
    expect(bySlug.anchor?.compareVersion).toBe(1);
  });

  test("a consumer that is behind is the row shown, whatever the consumers are called", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "Anchor", bot.id, 3);
    asset(project.id, "Buoy", bot.id, 3);
    at(1000);
    // Anchor: `alpha` on the current v3, `beta` on v2; Buoy with swapped names.
    syncUsage(
      db,
      project.slug,
      [
        { asset: "anchor", version: 3, path: "a.ogg" },
        { asset: "buoy", version: 2, path: "b.ogg" },
      ],
      { consumer: "alpha" },
    );
    syncUsage(
      db,
      project.slug,
      [
        { asset: "anchor", version: 2, path: "a.ogg" },
        { asset: "buoy", version: 3, path: "b.ogg" },
      ],
      { consumer: "beta" },
    );
    const bySlug = Object.fromEntries(view(alex.id, project.id).items.map((e) => [e.slug, e]));
    expect(bySlug.anchor?.usage).toMatchObject({ version: 2, consumer: "beta", morePaths: 1 });
    expect(bySlug.buoy?.usage).toMatchObject({ version: 2, consumer: "alpha", morePaths: 1 });
    expect(bySlug.anchor?.compareVersion).toBe(2);
  });

  test("`consumers`: the consumers with an open row, `default` counted; no longer in game and never 0", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "Anchor", bot.id);
    asset(project.id, "Cabin", bot.id);
    asset(project.id, "Buoy", bot.id);
    asset(project.id, "Mast", bot.id);
    at(1000);
    syncUsage(db, project.slug, [
      { asset: "anchor", version: 1, path: "sfx/boom.wav" },
      { asset: "cabin", version: 1, path: "k.png" },
      { asset: "mast", version: 1, path: "m1.png" },
      { asset: "mast", version: 1, path: "m2.png" },
    ]);
    syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "audio/boom.wav" }], {
      consumer: "moon-game",
    });
    at(2000);
    syncUsage(db, project.slug, [
      { asset: "anchor", version: 1, path: "sfx/boom.wav" },
      { asset: "mast", version: 1, path: "m1.png" },
      { asset: "mast", version: 1, path: "m2.png" },
    ]);
    const bySlug = Object.fromEntries(view(alex.id, project.id).items.map((e) => [e.slug, e]));
    // `default` sorts before `moon-game`: the row of `default` is shown, both are counted.
    expect(bySlug.anchor?.usage).toMatchObject({
      consumer: "default",
      path: "sfx/boom.wav",
      morePaths: 1,
      consumers: 2,
    });
    // Two paths of one consumer are one consumer.
    expect(bySlug.mast?.usage).toMatchObject({ morePaths: 1, consumers: 1 });
    expect(bySlug.cabin?.usage).toMatchObject({ state: "left_game", consumers: 0 });
    expect(bySlug.buoy?.usage).toMatchObject({ state: "never", consumers: 0 });
  });

  test("renaming or unregistering, followed by a sync, makes nothing new", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "Anchor", bot.id);
    asset(project.id, "Cabin", bot.id);
    at(1000);
    const list = [
      { asset: "anchor", version: 1, path: "a.ogg" },
      { asset: "cabin", version: 1, path: "k.png" },
    ];
    syncUsage(db, project.slug, list);
    at(2000);
    setProjectSeen(db, alex.id, project.id, new Date(T0 + 2000));
    // Renaming as `kiste init --name` does: first report under the new name, then unregister the old one.
    at(3000);
    syncUsage(db, project.slug, list, { consumer: "sketchbook" });
    removeConsumer(db, project.slug, "default");
    expect(states(view(alex.id, project.id))).toEqual([
      ["cabin", "in_game"],
      ["anchor", "in_game"],
    ]);
    // Unregistering from the settings, then the repo reports again.
    at(4000);
    removeConsumer(db, project.slug, "sketchbook");
    at(5000);
    syncUsage(db, project.slug, list, { consumer: "sketchbook" });
    const after = view(alex.id, project.id);
    expect(states(after)).toEqual([
      ["cabin", "in_game"],
      ["anchor", "in_game"],
    ]);
    expect(after.items.map((e) => e.changedAt)).toEqual([new Date(T0 + 1000), new Date(T0 + 1000)]);
  });

  test("`changedAt` with several versions in game: the latest first use, but never before the current version was created", () => {
    const { project, bot, alex } = seed();
    const anchor = asset(project.id, "Anchor", bot.id, 2);
    at(1000);
    syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "a.ogg" }]);
    at(2000);
    syncUsage(db, project.slug, [
      { asset: "anchor", version: 1, path: "a.ogg" },
      { asset: "anchor", version: 2, path: "b.ogg" },
    ]);
    expect(view(alex.id, project.id).items[0]?.changedAt).toEqual(new Date(T0 + 2000));
    at(3000);
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
    expect(view(alex.id, project.id).items[0]?.changedAt).toEqual(new Date(T0 + 3000));
  });
});

describe("Previously (`compareVersion`)", () => {
  test("the version in game, otherwise the most recently closed other one, otherwise the next lower existing one, otherwise null", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "One", bot.id, 1);
    asset(project.id, "Three", bot.id, 3);
    asset(project.id, "Played", bot.id, 3);
    asset(project.id, "Earlier", bot.id, 3);
    at(1000);
    syncUsage(db, project.slug, [
      { asset: "played", version: 2, path: "played.png" },
      { asset: "earlier", version: 1, path: "earlier.png" },
    ]);
    at(2000);
    syncUsage(db, project.slug, [
      { asset: "played", version: 2, path: "played.png" },
      { asset: "earlier", version: 3, path: "earlier.png" },
    ]);
    // A gap in the numbers: "Three" without version 2 compares with 1.
    db.$client
      .prepare(
        "UPDATE versions SET number = 0 WHERE number = 2 AND asset_id = (SELECT id FROM assets WHERE slug = 'three')",
      )
      .run();
    const compare = Object.fromEntries(
      view(alex.id, project.id).items.map((e) => [e.slug, [e.currentVersion, e.compareVersion]]),
    );
    expect(compare).toEqual({
      one: [1, null],
      three: [3, 1],
      played: [3, 2],
      earlier: [3, 1],
    });
  });
});

describe("Runs and note", () => {
  test("current version without a run: `currentRun` null, `runs` counts anyway, `note` is the version's note", () => {
    const { project, bot, alex } = seed();
    const anchor = asset(project.id, "Anchor", bot.id);
    const run = createCandidateSet(db, {
      project: project.id,
      name: "Anchor-Run",
      description: "Louder explosion",
      target: anchor.id,
    });
    addCandidates(db, run.id, [{ files }, { files }], bot.id);
    setFavorite(db, { userId: bot.id }, run.id, 2);
    // An empty run and an archived one do not count.
    createCandidateSet(db, { project: project.id, name: "Empty", target: anchor.id });
    const old = createCandidateSet(db, { project: project.id, name: "Old", target: anchor.id });
    addCandidates(db, old.id, [{ files }], bot.id);
    setAssetArchived(db, old.id, true);

    const withRun = view(alex.id, project.id).items[0];
    expect(withRun?.runs).toBe(1);
    expect(withRun?.currentRun).toEqual({
      id: run.id,
      ref: "moonbase/anchor-run",
      name: "Anchor-Run",
      candidates: 2,
      favorite: 2,
      pick: 2,
      decision: null,
      raw: false,
      note: "Louder explosion",
    });
    expect(withRun?.note).toBe("Louder explosion");

    // The agent then uploads a version itself: no run of the current version anymore.
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id, note: "built myself" });
    const without = view(alex.id, project.id).items[0];
    expect(without?.runs).toBe(1);
    expect(without?.currentRun).toBeNull();
    expect(without?.note).toBe("built myself");
  });

  test("a run without a description does not hide the version's note", () => {
    const { project, bot, alex } = seed();
    const anchor = asset(project.id, "Anchor", bot.id);
    const run = createCandidateSet(db, {
      project: project.id,
      name: "Anchor-Run",
      target: anchor.id,
    });
    addCandidates(
      db,
      run.id,
      [
        { files, note: "lighter" },
        { files, note: "darker" },
      ],
      bot.id,
    );
    setFavorite(db, { userId: bot.id }, run.id, 2);
    const entry = view(alex.id, project.id).items[0];
    expect(entry?.currentRun?.note).toBe("");
    expect(entry?.note).toBe("darker");
  });

  test("content of an entry: ref, type, status, creator and deletion suggestion", () => {
    const { project, bot, alex } = seed();
    const anchor = asset(project.id, "Anchor", bot.id);
    suggestDeletion(db, anchor.id, { reason: "duplicate", by: bot.id });
    const entry = view(alex.id, project.id).items[0];
    expect(entry).toMatchObject({
      kind: "asset",
      assetId: anchor.id,
      ref: "moonbase/anchor",
      slug: "anchor",
      name: "Anchor",
      type: "image",
      currentVersion: 1,
      status: "draft",
      thumbnailSha256: null,
      creator: { id: bot.id, handle: "comfy-bot" },
      reasons: [],
      deletionSuggested: true,
    });
  });
});

describe("Pass (`setProjectSeen`)", () => {
  test("never goes backwards and never into the future; afterwards nothing that changed up to `until` is new", () => {
    const { project, bot, alex, anna } = seed();
    asset(project.id, "Anchor", bot.id);
    at(1000);
    asset(project.id, "Cabin", bot.id);
    at(2000);
    const asOf = view(alex.id, project.id).asOf;
    asset(project.id, "Same", bot.id); // in the same millisecond as the query, after it
    at(3000);
    asset(project.id, "Buoy", bot.id); // after the list was loaded

    expect(setProjectSeen(db, alex.id, project.slug, asOf)).toEqual(new Date(T0 + 1999));
    const after = view(alex.id, project.id);
    expect(after.seenAt).toEqual(new Date(T0 + 1999));
    expect(states(after)).toEqual([
      ["buoy", "new"],
      ["same", "new"],
      ["cabin", "never"],
      ["anchor", "never"],
    ]);
    // Backwards changes nothing.
    expect(setProjectSeen(db, alex.id, project.id, new Date(T0 + 500))).toEqual(
      new Date(T0 + 1999),
    );
    // Into the future is capped at now.
    at(4000);
    expect(setProjectSeen(db, alex.id, project.id, new Date(T0 + 60_000))).toEqual(
      new Date(T0 + 4000),
    );
    expect(view(alex.id, project.id).counts.new).toBe(0);
    // The mark is per human: for Anna everything is new.
    expect(view(anna.id, project.id).counts.new).toBe(4);
    // An unknown project does not exist.
    expect(() => setProjectSeen(db, alex.id, "does-not-exist", new Date())).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });
});

describe("Sorting and paging", () => {
  test("without `state` by rank, in `new` assets in game first, otherwise latest change first; pages over all entries", () => {
    const { project, bot, alex, anna } = seed();
    asset(project.id, "Old-In-Game", bot.id); // 0
    at(1000);
    asset(project.id, "Unused", bot.id);
    at(2000);
    asset(project.id, "Seen", bot.id);
    at(3000);
    setProjectSeen(db, alex.id, project.id, new Date(T0 + 3000));
    at(4000);
    asset(project.id, "New-A", bot.id);
    at(5000);
    asset(project.id, "New-B", bot.id);
    at(6000);
    const newInGame = asset(project.id, "New-In-Game", bot.id);
    at(7000);
    syncUsage(db, project.slug, [
      { asset: "old-in-game", version: 1, path: "a.png" },
      { asset: "new-in-game", version: 1, path: "b.png" },
    ]);
    // `changedAt` of Old-in-game is now 7000 (first use), so new; New-in-game too.
    at(8000);
    const pending = asset(project.id, "Pending", bot.id);
    createComment(db, anna.actor, { assetId: pending.id, body: "@alex look" });
    void newInGame;

    const all = view(alex.id, project.id);
    expect(states(all)).toEqual([
      ["pending", "waiting"],
      ["new-in-game", "new"],
      ["old-in-game", "new"],
      ["new-b", "new"],
      ["new-a", "new"],
      ["seen", "never"],
      ["unused", "never"],
    ]);
    // The same order page by page.
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = view(alex.id, project.id, { limit: 3, cursor });
      seen.push(...page.items.map((e) => e.slug));
      expect(page.counts).toEqual(all.counts);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(all.items.map((e) => e.slug));

    // With `state` only that one; the counters stay those of all states.
    const onlyNew = view(alex.id, project.id, { state: "new", limit: 2 });
    expect(onlyNew.items.map((e) => e.slug)).toEqual(["new-in-game", "old-in-game"]);
    expect(onlyNew.counts).toEqual(all.counts);
    const next = view(alex.id, project.id, {
      state: "new",
      cursor: onlyNew.nextCursor ?? undefined,
    });
    expect(next.items.map((e) => e.slug)).toEqual(["new-b", "new-a"]);
    expect(next.nextCursor).toBeNull();
  });

  test("same `changedAt` across a page boundary: no entry missing, none twice", () => {
    const { project, bot, alex } = seed();
    // The clock stands still: all five have the same time, the ID decides.
    for (const name of ["A", "B", "C", "D", "E"]) asset(project.id, name, bot.id);
    const all = view(alex.id, project.id);
    expect(new Set(all.items.map((e) => e.changedAt.getTime())).size).toBe(1);
    for (const state of [undefined, "new" as const]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = view(alex.id, project.id, { state, limit: 2, cursor });
        seen.push(...page.items.map((e) => e.assetId));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(seen).toEqual(all.items.map((e) => e.assetId));
      expect(new Set(seen).size).toBe(5);
    }
  });

  test("`type` filters list and counters; an invalid cursor is `invalid`", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "Image", bot.id);
    const sound = asset(project.id, "Sound", bot.id);
    updateAsset(db, sound.id, { type: "audio" });
    const audio = view(alex.id, project.id, { type: "audio" });
    expect(states(audio)).toEqual([["sound", "new"]]);
    expect(audio.counts.new).toBe(1);
    expect(() => view(alex.id, project.id, { cursor: "broken" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
  });
});

describe("Visibility and counters per project", () => {
  const NONE = { waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 };

  test("a project outside the reach is `not_found`; `castCounts` names only visible active projects, by name", () => {
    const { project, bot, alex, anna } = seed();
    asset(project.id, "Anchor", bot.id);
    const anchor = asset(project.id, "Cabin", bot.id);
    createComment(db, anna.actor, { assetId: anchor.id, body: "@alex look" });
    const other = createProject(db, { name: "Atlas" });
    asset(other.id, "Pen", bot.id);
    const archived = createProject(db, { name: "Old" });
    asset(archived.id, "Gone", bot.id);
    db.$client.prepare("UPDATE projects SET archived_at = 1 WHERE id = ?").run(archived.id);

    expect(() => view(alex.id, other.id, { projectIds: [project.id] })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    // Cabin waits and therefore does not count as new; without a sync there is no game.
    expect(castCounts(db, { userId: alex.id })).toEqual([
      { projectId: other.id, projectSlug: "atlas", counts: { ...NONE, new: 1 }, syncedAt: null },
      {
        projectId: project.id,
        projectSlug: "moonbase",
        counts: { ...NONE, waiting: 1, new: 1 },
        syncedAt: null,
      },
    ]);
    expect(castCounts(db, { userId: alex.id, projectIds: [project.id] })).toEqual([
      {
        projectId: project.id,
        projectSlug: "moonbase",
        counts: { ...NONE, waiting: 1, new: 1 },
        syncedAt: null,
      },
    ]);
    expect(castCounts(db, { userId: alex.id, projectIds: [] })).toEqual([]);
    at(1000);
    setProjectSeen(db, alex.id, other.id, new Date(T0 + 1000));
    expect(castCounts(db, { userId: alex.id }).map((c) => c.counts.new)).toEqual([0, 1]);
  });

  /**
   * The start page's wall (ADR 0029) with everything that changes the numbers: Moonbase has every state for Alex (plus an
   * archived asset, one in the trash and judged ones), Atlas has no sync, Empty no assets and an empty sync, Old is
   * archived.
   */
  function seedWall() {
    const { project, bot, alex, anna } = seed();
    const atlas = createProject(db, { name: "Atlas" });
    const empty = createProject(db, { name: "Empty" });
    const old = createProject(db, { name: "Old" });
    for (const other of [atlas, empty]) {
      addMember(db, other.id, alex, "editor");
      addMember(db, other.id, anna, "editor");
    }

    asset(project.id, "Anchor", bot.id); // in game
    asset(project.id, "Buoy", bot.id); // no longer in game
    const cargo = asset(project.id, "Cargo", bot.id);
    setVersionStatus(db, { userId: alex.id }, cargo.id, 1, { status: "approved" });
    const deck = asset(project.id, "Deck", bot.id);
    setVersionStatus(db, { userId: alex.id }, deck.id, 1, { status: "rejected" });
    const hoard = asset(project.id, "Hoard", bot.id);
    createComment(db, anna.actor, { assetId: hoard.id, body: "lighter" }); // judged by a thread
    setNeeded(db, asset(project.id, "Magpie", bot.id).id, { purpose: "itch", by: null });
    const cabin = asset(project.id, "Cabin", bot.id);
    createComment(db, anna.actor, { assetId: cabin.id, body: "@alex look" }); // waits for Alex
    const run = createCandidateSet(db, { project: project.id, name: "Free Run" });
    addCandidates(db, run.id, [{ files }], bot.id); // a set without a target waits for a pick
    setAssetArchived(db, asset(project.id, "Archived", bot.id).id, true);
    trashAsset(db, asset(project.id, "Deleted", bot.id).id, alex.id);

    asset(atlas.id, "Pen", bot.id);
    const brush = asset(atlas.id, "Brush", bot.id);
    setVersionStatus(db, { userId: alex.id }, brush.id, 1, { status: "approved" });
    const paint = asset(atlas.id, "Paint", bot.id);
    setVersionStatus(db, { userId: alex.id }, paint.id, 1, { status: "approved" });
    setNeeded(db, paint.id, { purpose: "website", by: null });

    asset(old.id, "Gone", bot.id);
    db.$client.prepare("UPDATE projects SET archived_at = 1 WHERE id = ?").run(old.id);

    at(1000);
    syncUsage(db, project.slug, [
      { asset: "anchor", version: 1, path: "anchor.png" },
      { asset: "buoy", version: 1, path: "buoy.png" },
    ]);
    at(2000);
    syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "anchor.png" }]);
    syncUsage(db, empty.slug, []);
    at(3000);
    // The pass is personal: Alex in Moonbase, Anna in Atlas.
    setProjectSeen(db, alex.id, project.id, new Date(T0 + 3000));
    setProjectSeen(db, anna.id, atlas.id, new Date(T0 + 3000));
    at(4000);
    asset(project.id, "Fresh 1", bot.id);
    asset(project.id, "Fresh 2", bot.id);
    return { project, atlas, empty, old, bot, alex, anna };
  }

  test("`castCounts` counts per project the same as `cast(…).counts`: every state, without trash and archive, for every user", () => {
    const { project, atlas, alex, anna } = seedWall();

    const forAlex = castCounts(db, { userId: alex.id });
    // By name; the archived project Old is missing.
    expect(forAlex.map((c) => [c.projectSlug, c.counts])).toEqual([
      ["atlas", { waiting: 0, new: 1, in_game: 0, needed: 1, left_game: 0, never: 1 }],
      ["empty", NONE],
      ["moonbase", { waiting: 2, new: 2, in_game: 1, needed: 1, left_game: 1, never: 3 }],
    ]);
    for (const user of [alex, anna]) {
      const entries = castCounts(db, { userId: user.id });
      expect(entries).toHaveLength(3);
      for (const entry of entries) {
        const single = view(user.id, entry.projectId);
        expect(entry.counts, `${user.handle} in ${entry.projectSlug}`).toEqual(single.counts);
        expect(entry.syncedAt, `${user.handle} in ${entry.projectSlug}`).toEqual(single.syncedAt);
      }
    }
    // The numbers are the viewer's: Anna made the pass in Atlas, Alex in Moonbase.
    const newOf = (entries: ReturnType<typeof castCounts>, projectId: string) =>
      entries.find((c) => c.projectId === projectId)?.counts.new;
    const forAnna = castCounts(db, { userId: anna.id });
    expect(newOf(forAlex, atlas.id)).toBe(1);
    expect(newOf(forAnna, atlas.id)).toBe(0);
    expect(newOf(forAlex, project.id)).toBe(2);
    expect(newOf(forAnna, project.id)).toBeGreaterThan(2);
    // Every cast entry counts in exactly one state.
    for (const entry of forAlex) {
      const all = view(alex.id, entry.projectId, { limit: 200 });
      expect(Object.values(entry.counts).reduce((a, b) => a + b, 0)).toBe(all.items.length);
    }
  });

  test("with a reach and without the right to act `castCounts` computes like `cast`: the set without a target does not wait then", () => {
    const { project, atlas, alex } = seedWall();
    const scope = { projectIds: [project.id, atlas.id], actionableProjectIds: [] };

    const entries = castCounts(db, { userId: alex.id, ...scope });
    expect(entries.map((c) => c.projectSlug)).toEqual(["atlas", "moonbase"]);
    for (const entry of entries) {
      expect(entry.counts, entry.projectSlug).toEqual(view(alex.id, entry.projectId, scope).counts);
    }
    // The mention still waits, only `candidates` is missing.
    expect(entries.find((c) => c.projectId === project.id)?.counts.waiting).toBe(1);
  });

  test("a set in a project other than its target makes neither the target nor the set's project wait, in one computation for all as per project", () => {
    const { project, bot, alex } = seed();
    const other = createProject(db, { name: "Annex" });
    const target = asset(project.id, "Target", bot.id);
    const run = createCandidateSet(db, {
      project: project.id,
      name: "Target-Run",
      target: target.id,
    });
    addCandidates(db, run.id, [{ files }, { files }], bot.id);
    const anchor = asset(project.id, "Anchor", bot.id);
    const second = createCandidateSet(db, {
      project: project.id,
      name: "Anchor-Run",
      target: anchor.id,
    });
    addCandidates(db, second.id, [{ files }], bot.id);
    // Both targets wait for their runs.
    expect(castCounts(db, { userId: alex.id }).map((c) => c.counts.waiting)).toEqual([0, 2]);

    // The set moves away from its target, or the target away from its set: nothing waits in the target's project
    // anymore, and in the other project the set does not know its target.
    moveAsset(db, run.id, other.id);
    moveAsset(db, anchor.id, other.id);
    const entries = castCounts(db, { userId: alex.id });
    expect(entries.map((c) => [c.projectSlug, c.counts])).toEqual([
      ["annex", { ...NONE, new: 1 }],
      ["moonbase", { ...NONE, new: 1 }],
    ]);
    for (const entry of entries) {
      expect(entry.counts, entry.projectSlug).toEqual(view(alex.id, entry.projectId).counts);
    }
  });

  test("`syncedAt` is the project's last sync: `null` without, an empty one counts too; it belongs to the project, not the viewer", () => {
    const { project, atlas, alex, anna } = seedWall();
    const syncedAt = (userId: string) =>
      Object.fromEntries(castCounts(db, { userId }).map((c) => [c.projectSlug, c.syncedAt]));
    const expected = {
      atlas: null,
      empty: new Date(T0 + 2000),
      moonbase: new Date(T0 + 2000),
    };
    expect(syncedAt(alex.id)).toEqual(expected);
    expect(syncedAt(anna.id)).toEqual(expected);

    // A new sync changes only the project that reports it.
    at(5000);
    syncUsage(db, atlas.slug, []);
    expect(syncedAt(alex.id)).toEqual({ ...expected, atlas: new Date(T0 + 5000) });
    expect(view(alex.id, atlas.id).syncedAt).toEqual(new Date(T0 + 5000));
    expect(view(alex.id, project.id).syncedAt).toEqual(new Date(T0 + 2000));
  });
});

describe("Cleaning up per state (ADR 0027)", () => {
  test("trashes exactly what the state shows: never anything new, never in game; with the runs; without a sync `not_synced`", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "Hero", bot.id);
    asset(project.id, "Old", bot.id);
    asset(project.id, "Sketch", bot.id);
    const run = createCandidateSet(db, { project: project.id, name: "Sketch, Run" });
    expect(() =>
      trashCast(db, { userId: alex.id, project: project.slug, state: "never", by: alex.id }),
    ).toThrowError(expect.objectContaining({ code: "conflict", reason: "not_synced" }));

    syncUsage(db, project.slug, [
      { asset: "hero", version: 1, path: "hero.png" },
      { asset: "old", version: 1, path: "old.png" },
    ]);
    syncUsage(db, project.slug, [{ asset: "hero", version: 1, path: "hero.png" }]);
    at(1000);
    setProjectSeen(db, alex.id, project.id, new Date(T0 + 1000));
    at(2000);
    asset(project.id, "Boom", bot.id);

    expect(
      trashCast(db, {
        userId: alex.id,
        project: project.slug,
        state: "left_game",
        by: alex.id,
      }),
    ).toEqual({
      trashed: 1,
    });
    expect(
      trashCast(db, { userId: alex.id, project: project.slug, state: "never", by: alex.id }),
    ).toEqual({
      trashed: 1,
    });
    expect(states(view(alex.id, project.slug)).sort()).toEqual([
      ["boom", "new"],
      ["hero", "in_game"],
    ]);
    // A run without a target is not a "never in the game" entry and stays.
    expect(
      db.query.assets.findFirst({ where: (a, { eq }) => eq(a.id, run.id) }).sync()?.deletedAt,
    ).toBeNull();
  });

  test("`type` restricts as on the page", () => {
    const { project, bot, alex } = seed();
    asset(project.id, "Image", bot.id);
    createAsset(db, { project: project.id, name: "Notes", type: "text" });
    syncUsage(db, project.slug, []);
    setProjectSeen(db, alex.id, project.id, new Date(T0 + 1));
    const done = trashCast(db, {
      userId: alex.id,
      project: project.slug,
      state: "never",
      type: "text",
      by: alex.id,
    });
    expect(done).toEqual({ trashed: 1 });
    expect(states(view(alex.id, project.slug))).toEqual([["image", "never"]]);
  });
});

describe("Needed (ADR 0028)", () => {
  test("marked and not in game is `needed`, even without a sync; in game and new take precedence; cleaning up does not touch it", () => {
    const { project, bot, alex } = seed();
    const held = asset(project.id, "Hero", bot.id);
    const banner = asset(project.id, "Banner", bot.id);
    asset(project.id, "Old", bot.id);
    setNeeded(db, held.id, { purpose: "website", by: null });
    setNeeded(db, banner.id, { purpose: "itch", by: null });
    // Without a pass everything is new, the marked one too.
    expect(states(view(alex.id, project.slug)).map(([, state]) => state)).toEqual([
      "new",
      "new",
      "new",
    ]);
    setProjectSeen(db, alex.id, project.id, new Date(T0 + 1));
    expect(states(view(alex.id, project.slug)).sort()).toEqual([
      ["banner", "needed"],
      ["hero", "needed"],
      ["old", "never"],
    ]);
    syncUsage(db, project.slug, [{ asset: "hero", version: 1, path: "hero.png" }]);
    const result = view(alex.id, project.slug);
    expect(states(result)).toEqual([
      ["hero", "in_game"],
      ["banner", "needed"],
      ["old", "never"],
    ]);
    expect(result.items.find((e) => e.slug === "banner")?.neededFor).toBe("itch");
    expect(
      trashCast(db, { userId: alex.id, project: project.slug, state: "never", by: alex.id }),
    ).toEqual({
      trashed: 1,
    });
    expect(states(view(alex.id, project.slug)).map(([slug]) => slug)).toEqual(["hero", "banner"]);
  });
});
