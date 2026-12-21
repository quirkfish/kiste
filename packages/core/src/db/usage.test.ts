import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { USAGE_DEFAULT_CONSUMER, validConsumer } from "../index.ts";
import {
  assetUsage,
  createAsset,
  createProject,
  createVersion,
  type Db,
  getAsset,
  getProject,
  listConsumers,
  openDb,
  registerBlob,
  removeConsumer,
  searchAssets,
  syncUsage,
  trashAsset,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-usage-")), "data"));
});

const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];

/** Anchor with two versions, Cabin with one, plus Buoy (never reported). */
function seed() {
  const p = createProject(db, { name: "Moonbase" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const anchor = createAsset(db, { project: p.id, name: "Anchor" });
  const cabin = createAsset(db, { project: p.id, name: "Cabin" });
  const buoy = createAsset(db, { project: p.id, name: "Buoy" });
  createVersion(db, { assetId: anchor.id, files });
  createVersion(db, { assetId: anchor.id, files });
  createVersion(db, { assetId: cabin.id, files });
  createVersion(db, { assetId: buoy.id, files });
  return { project: p, anchor, cabin, buoy };
}

const state = (id: string) => getAsset(db, id).usage;
const auditCount = () =>
  db.$client
    .prepare("SELECT count(*) AS n FROM audit_events WHERE action = 'usage.synced'")
    .get() as {
    n: number;
  };
const audit = {
  auth: "admin" as const,
  actorId: null,
  tokenId: null,
  via: "direct" as const,
  requestId: null,
};

test('a sync makes assets "in game", a later one without them "no longer"; never reported ones stay `never`', () => {
  const { project, anchor, cabin, buoy } = seed();
  const first = syncUsage(db, project.slug, [
    { asset: "anchor", version: 1, path: "assets/anchor.png" },
    { asset: "cabin", version: 1, path: "assets/cabin.png", modified: true },
  ]);
  expect(first).toMatchObject({ added: 2, removed: 0, changed: 0, unchanged: 0 });
  expect(state(anchor.id)).toEqual({ state: "in_game", versions: [1], modified: false });
  expect(state(cabin.id)).toEqual({ state: "in_game", versions: [1], modified: true });
  expect(state(buoy.id)).toEqual({ state: "never", versions: [], modified: false });
  expect(getProject(db, project.slug).usageSyncedAt).toEqual(first.syncedAt);

  const second = syncUsage(db, project.slug, [
    { asset: "anchor", version: 2, path: "assets/anchor.png" },
  ]);
  expect(second).toMatchObject({ added: 1, removed: 1, changed: 0, unchanged: 0 });
  expect(state(anchor.id)).toEqual({ state: "in_game", versions: [2], modified: false });
  expect(state(cabin.id)).toEqual({ state: "left_game", versions: [], modified: false });

  // The history: v2 open, v1 closed.
  const { items } = assetUsage(db, anchor.id);
  expect(items.map((r) => [r.version, r.until === null])).toEqual([
    [2, true],
    [1, false],
  ]);
});

test("the same list twice changes nothing and writes no second audit row; `modified` alone counts as changed", () => {
  const { project, cabin } = seed();
  const list = [{ asset: "cabin", version: 1, path: "cabin.png" }];
  syncUsage(db, project.slug, list, { audit });
  expect(syncUsage(db, project.slug, list, { audit })).toMatchObject({
    added: 0,
    removed: 0,
    changed: 0,
    unchanged: 1,
  });
  expect(auditCount().n).toBe(1);
  expect(
    syncUsage(db, project.slug, [{ ...list[0], modified: true } as never], { audit }),
  ).toMatchObject({ changed: 1, unchanged: 0 });
  expect(auditCount().n).toBe(2);
  expect(state(cabin.id).modified).toBe(true);
  expect(assetUsage(db, cabin.id).items).toHaveLength(1);
});

test("if an asset comes back, a new row begins", () => {
  const { project, cabin } = seed();
  const list = [{ asset: "cabin", version: 1, path: "cabin.png" }];
  syncUsage(db, project.slug, list);
  syncUsage(db, project.slug, []);
  syncUsage(db, project.slug, list);
  expect(state(cabin.id).state).toBe("in_game");
  expect(assetUsage(db, cabin.id).items).toHaveLength(2);
});

test("unknown version, duplicate and invalid path: `invalid` with the entries, nothing written", () => {
  const { project, anchor } = seed();
  const bad = [
    { asset: "anchor", version: 9, path: "a.png" },
    { asset: "does-not-exist", version: 1, path: "b.png" },
    { asset: "anchor", version: 1, path: "../c.png" },
    { asset: "anchor", version: 1, path: "/abs.png" },
    { asset: "anchor", version: 1, path: "d.png" },
    { asset: "anchor", version: 2, path: "d.png" },
  ];
  expect(() => syncUsage(db, project.slug, bad)).toThrowError(
    expect.objectContaining({
      code: "invalid",
      reason: "invalid_usage",
      details: {
        entries: [
          expect.objectContaining({ path: "a.png", reason: "unknown_version" }),
          expect.objectContaining({ path: "b.png", reason: "unknown_version" }),
          expect.objectContaining({ path: "../c.png", reason: "invalid_path" }),
          expect.objectContaining({ path: "/abs.png", reason: "invalid_path" }),
          expect.objectContaining({ path: "d.png", reason: "duplicate_path" }),
        ],
      },
    }),
  );
  expect(state(anchor.id).state).toBe("never");
  expect(getProject(db, project.slug).usageSyncedAt).toBeNull();
});

test("a project outside the allowed ones answers like an unknown one", () => {
  const { project } = seed();
  expect(() => syncUsage(db, project.slug, [], { allowed: ["another"] })).toThrowError(
    expect.objectContaining({ code: "not_found" }),
  );
});

test('the search filters by "in game", "no longer" and "never"', () => {
  const { project } = seed();
  syncUsage(db, project.slug, [
    { asset: "anchor", version: 1, path: "anchor.png" },
    { asset: "cabin", version: 1, path: "cabin.png" },
  ]);
  syncUsage(db, project.slug, [{ asset: "anchor", version: 2, path: "anchor.png" }]);
  const slugs = (inGame: "in_game" | "left_game" | "never") =>
    searchAssets(db, { inGame, sort: "name" }).items.map((a) => a.slug);
  expect(slugs("in_game")).toEqual(["anchor"]);
  expect(slugs("left_game")).toEqual(["cabin"]);
  expect(slugs("never")).toEqual(["buoy"]);
});

// ---------------------------------------------------------------- Consumers (ADR 0026)

const consumerOf = (name: string) => ({ consumer: name });
const auditRows = (action: string) =>
  (
    db.$client
      .prepare("SELECT details FROM audit_events WHERE action = ? ORDER BY rowid")
      .all(action) as { details: string }[]
  ).map((r) => JSON.parse(r.details));

test("a consumer's name: lowercase, `[a-z0-9-]`, 1 to 64 characters; default `default`", () => {
  expect(USAGE_DEFAULT_CONSUMER).toBe("default");
  for (const ok of ["default", "sketchbook", "moonbase-2", "a", "x".repeat(64)]) {
    expect(validConsumer(ok), ok).toBe(true);
  }
  for (const bad of ["", "Sketchbook", "moon_base", "a b", "x".repeat(65), "ä", "a/b"]) {
    expect(validConsumer(bad), bad).toBe(false);
  }
});

test("two consumers report one after another: the first one's rows stay open", () => {
  const { project, anchor, cabin } = seed();
  syncUsage(
    db,
    project.slug,
    [{ asset: "anchor", version: 1, path: "anchor.png" }],
    consumerOf("a"),
  );
  const second = syncUsage(
    db,
    project.slug,
    [{ asset: "cabin", version: 1, path: "cabin.png" }],
    consumerOf("b"),
  );
  expect(second).toMatchObject({ added: 1, removed: 0, consumer: "b" });
  expect(state(anchor.id).state).toBe("in_game");
  expect(state(cabin.id).state).toBe("in_game");
  // The same list from `b` again changes nothing.
  expect(
    syncUsage(db, project.slug, [{ asset: "cabin", version: 1, path: "cabin.png" }], {
      consumer: "b",
    }),
  ).toMatchObject({ added: 0, removed: 0, changed: 0, unchanged: 1 });
});

test("an asset in two lists stays in game until none reports it anymore", () => {
  const { project, cabin } = seed();
  const list = [{ asset: "cabin", version: 1, path: "cabin.png" }];
  syncUsage(db, project.slug, list, consumerOf("a"));
  syncUsage(db, project.slug, list, consumerOf("b"));
  syncUsage(db, project.slug, [], consumerOf("a"));
  expect(state(cabin.id).state).toBe("in_game");
  // The trash protection and the search filter follow the same state.
  expect(() => trashAsset(db, cabin.id, null)).toThrowError(
    expect.objectContaining({ code: "conflict", reason: "in_game" }),
  );
  expect(searchAssets(db, { inGame: "in_game" }).items.map((a) => a.slug)).toEqual(["cabin"]);
  syncUsage(db, project.slug, [], consumerOf("b"));
  expect(state(cabin.id).state).toBe("left_game");
  expect(searchAssets(db, { inGame: "left_game" }).items.map((a) => a.slug)).toEqual(["cabin"]);
});

test("the same path may point to different versions for two consumers", () => {
  const { project, anchor } = seed();
  syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "a.png" }], consumerOf("a"));
  syncUsage(db, project.slug, [{ asset: "anchor", version: 2, path: "a.png" }], consumerOf("b"));
  expect(state(anchor.id)).toEqual({ state: "in_game", versions: [1, 2], modified: false });
  const { items } = assetUsage(db, anchor.id);
  expect(items.map((r) => [r.consumer, r.version, r.path, r.until])).toEqual(
    expect.arrayContaining([
      ["a", 1, "a.png", null],
      ["b", 2, "a.png", null],
    ]),
  );
});

test("a sync without a consumer replaces exactly the `default` list", () => {
  const { project, anchor, cabin } = seed();
  syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "a.png" }]);
  syncUsage(db, project.slug, [{ asset: "cabin", version: 1, path: "k.png" }], consumerOf("b"));
  const result = syncUsage(db, project.slug, []);
  expect(result).toMatchObject({ removed: 1, consumer: "default" });
  expect(state(anchor.id).state).toBe("left_game");
  expect(state(cabin.id).state).toBe("in_game");
  expect(assetUsage(db, anchor.id).items[0]?.consumer).toBe("default");
});

test("an invalid name: `invalid`, nothing is written", () => {
  const { project, anchor } = seed();
  expect(() =>
    syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "a.png" }], {
      consumer: "Sketchbook",
    }),
  ).toThrowError(expect.objectContaining({ code: "invalid" }));
  expect(state(anchor.id).state).toBe("never");
  expect(getProject(db, project.slug).usageSyncedAt).toBeNull();
});

test("`usage.synced` names the consumer", () => {
  const { project } = seed();
  syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "a.png" }], { audit });
  syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "a.png" }], {
    audit,
    consumer: "sketchbook",
  });
  const unchanged = { removed: 0, changed: 0, emptied: false, leftGame: [], leftGameCount: 0 };
  expect(auditRows("usage.synced")).toEqual([
    { consumer: "default", added: 1, ...unchanged },
    { consumer: "sketchbook", added: 1, ...unchanged },
  ]);
});

test("`usage.synced` names what an emptied or shortened list lifted: assets no consumer uses anymore (issue #36)", () => {
  const { project } = seed();
  const both = [
    { asset: "anchor", version: 1, path: "a.png" },
    { asset: "cabin", version: 1, path: "k.png" },
  ];
  syncUsage(db, project.slug, both, { audit });
  syncUsage(db, project.slug, [{ asset: "cabin", version: 1, path: "k.png" }], {
    audit,
    consumer: "sketchbook",
  });
  // Another version at the same path is no removal: the asset stays in the game.
  syncUsage(db, project.slug, [{ ...both[0], version: 2 }, both[1]] as typeof both, { audit });
  // Emptying the default list: anchor leaves the game, cabin stays in it through sketchbook.
  syncUsage(db, project.slug, [], { audit });
  expect(auditRows("usage.synced").slice(2)).toEqual([
    {
      consumer: "default",
      added: 1,
      removed: 0,
      changed: 0,
      emptied: false,
      leftGame: [],
      leftGameCount: 0,
    },
    {
      consumer: "default",
      added: 0,
      removed: 2,
      changed: 0,
      emptied: true,
      leftGame: ["anchor"],
      leftGameCount: 1,
    },
  ]);
});

test("a project's consumers: only with open rows, each with the number of files and the oldest", () => {
  const { project } = seed();
  const first = syncUsage(
    db,
    project.slug,
    [
      { asset: "anchor", version: 1, path: "a.png" },
      { asset: "cabin", version: 1, path: "k.png" },
    ],
    consumerOf("zebra"),
  );
  syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "a.png" }], consumerOf("alt"));
  syncUsage(db, project.slug, [], consumerOf("alt"));
  syncUsage(db, project.slug, [{ asset: "buoy", version: 1, path: "b.png" }]);
  expect(listConsumers(db, project.slug)).toEqual([
    { consumer: "default", files: 1, since: expect.any(Date) },
    { consumer: "zebra", files: 2, since: first.syncedAt },
  ]);
  expect(() => listConsumers(db, project.slug, ["another"])).toThrowError(
    expect.objectContaining({ code: "not_found" }),
  );
});

test("unregistering closes only the one consumer's rows; an unknown one: `not_found`", () => {
  const { project, anchor, cabin } = seed();
  syncUsage(db, project.slug, [{ asset: "anchor", version: 1, path: "a.png" }], consumerOf("a"));
  syncUsage(db, project.slug, [{ asset: "cabin", version: 1, path: "k.png" }], consumerOf("b"));
  const synced = getProject(db, project.slug).usageSyncedAt;
  expect(removeConsumer(db, project.slug, "a", { audit })).toEqual({ closed: 1 });
  expect(state(anchor.id).state).toBe("left_game");
  expect(state(cabin.id).state).toBe("in_game");
  // Unregistering is not a sync.
  expect(getProject(db, project.slug).usageSyncedAt).toEqual(synced);
  expect(auditRows("usage.consumer_removed")).toEqual([
    { consumer: "a", closed: 1, leftGame: ["anchor"], leftGameCount: 1 },
  ]);
  // Without an open row the consumer is unknown, a second time too.
  for (const name of ["a", "does-not-exist", "Invalid"]) {
    expect(() => removeConsumer(db, project.slug, name), name).toThrowError(
      expect.objectContaining({ code: "not_found" }),
    );
  }
  expect(listConsumers(db, project.slug).map((c) => c.consumer)).toEqual(["b"]);
});
