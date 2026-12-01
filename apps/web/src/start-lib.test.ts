import { expect, test } from "vitest";
import { dayGroup, entryTime } from "@/lib/inbox";
import {
  INVENTORY_CELLS,
  inventoryCells,
  inventorySegments,
  inventoryTotal,
  type StateCounts,
} from "@/lib/inventory";
import { entrySearch, groupByProject, legacyStartTarget, wallOrder } from "@/lib/start";
import { inboxEntry } from "./test-inbox";
import { project } from "./test-utils";

/** Noon local time, so that "today" holds in every time zone. */
const NOW = new Date(2026, 9, 20, 12, 0);
const local = (day: number, hour: number, minute = 0) =>
  new Date(2026, 9, day, hour, minute).toISOString();

const ZERO: StateCounts = { waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 };
const counts = (fields: Partial<StateCounts>): StateCounts => ({ ...ZERO, ...fields });

test("legacyStartTarget: ?entry= leads to the asset, the inbox's other keys to the start page, otherwise nothing changes", () => {
  expect(legacyStartTarget({ entry: "moonbase/anchor" })).toEqual({
    to: "/p/$project/a/$asset",
    params: { project: "moonbase", asset: "anchor" },
  });
  // With list and filters, the entry counts.
  expect(
    legacyStartTarget({ side: "agents", project: "moonbase", entry: "moonbase/anchor" }),
  ).toMatchObject({ params: { asset: "anchor" } });
  for (const search of [
    { side: "agents" },
    { project: 2024 },
    { type: "image" },
    { entry: "broken" },
    { entry: "a/b/c" },
  ]) {
    expect(legacyStartTarget(search)).toEqual({ to: "/" });
  }
  expect(legacyStartTarget({})).toBeUndefined();
  expect(legacyStartTarget({ q: "anchor" })).toBeUndefined();
});

test("wallOrder: only projects with assets, most new ones first, then the largest, then by name", () => {
  const item = (slug: string, fresh: number, fields: Partial<StateCounts>) => ({
    project: project(slug, { name: slug }),
    counts: counts(fields),
    synced: false,
    fresh,
  });
  const wall = wallOrder([
    item("empty", 0, {}),
    item("small", 0, { in_game: 3 }),
    item("large", 0, { never: 30 }),
    item("fresh", 5, { new: 5 }),
    item("also-small", 0, { needed: 3 }),
    // Only one waiting set without a target: a tile, not a chip under "Empty".
    item("waiting", 0, { waiting: 1 }),
  ]);
  expect(wall.map((one) => one.project.slug)).toEqual([
    "fresh",
    "large",
    "also-small",
    "small",
    "waiting",
  ]);
});

test("groupByProject: in list order, each project with its entries", () => {
  const entries = [
    inboxEntry("moonbase", "Anchor"),
    inboxEntry("mars", "Crater"),
    inboxEntry("moonbase", "Gate"),
  ];
  expect(groupByProject(entries).map((g) => [g.projectSlug, g.entries.map((e) => e.name)])).toEqual(
    [
      ["moonbase", ["Anchor", "Gate"]],
      ["mars", ["Crater"]],
    ],
  );
});

test("inventorySegments: states in rank order, only with a count; without a sync the game counts as stock", () => {
  const all = counts({ waiting: 1, new: 2, in_game: 3, needed: 4, left_game: 5, never: 6 });
  expect(inventorySegments(all, true).map((s) => [s.state, s.tone, s.count])).toEqual([
    ["waiting", "attn", 1],
    ["new", "new", 2],
    ["in_game", "game", 3],
    ["needed", "need", 4],
    ["left_game", "left", 5],
    ["never", "never", 6],
  ]);
  expect(inventorySegments(all, false).map((s) => [s.state, s.count])).toEqual([
    ["waiting", 1],
    ["new", 2],
    ["stock", 18],
  ]);
  expect(inventorySegments(counts({ new: 4 }), false)).toEqual([
    { state: "new", tone: "new", count: 4 },
  ]);
  expect(inventorySegments(ZERO, true)).toEqual([]);
  expect(inventoryTotal(all)).toBe(21);
});

test("inventoryCells: up to 400 one cell per asset, above that 400 by share, every state keeps one", () => {
  const segments = (pairs: [string, number][]) =>
    pairs.map(([state, count]) => ({ state: state as "new", tone: "new" as const, count }));
  expect(
    inventoryCells(
      segments([
        ["new", 280],
        ["stock", 12],
      ]),
    ),
  ).toEqual([280, 12]);
  expect(inventoryCells(segments([["new", 400]]))).toEqual([400]);
  // 10,000 assets: 400 cells, the small state stays visible.
  const big = inventoryCells(
    segments([
      ["waiting", 1],
      ["new", 2500],
      ["stock", 7499],
    ]),
  );
  expect(big.reduce((a, b) => a + b, 0)).toBe(INVENTORY_CELLS);
  expect(big[0]).toBe(1);
  expect(big[1]).toBeGreaterThanOrEqual(99);
  expect(big[1]).toBeLessThanOrEqual(101);
  // Equal shares: equally many cells, the sum is right.
  const even = inventoryCells(
    segments([
      ["a", 1000],
      ["b", 1000],
      ["c", 1000],
    ]),
  );
  expect(even.reduce((a, b) => a + b, 0)).toBe(400);
  expect(Math.max(...even) - Math.min(...even)).toBeLessThanOrEqual(1);
});

test("dayGroup: from midnight it is today, before that yesterday, before that earlier; the future counts as today", () => {
  expect(dayGroup(local(20, 0, 0), NOW)).toBe("today");
  expect(dayGroup(local(19, 23, 59), NOW)).toBe("yesterday");
  expect(dayGroup(local(19, 0, 0), NOW)).toBe("yesterday");
  expect(dayGroup(local(18, 23, 59), NOW)).toBe("earlier");
  // A clock running fast should not hide the entry.
  expect(dayGroup(local(21, 3), NOW)).toBe("today");
});

test("entryTime: today relative, yesterday the time of day, earlier the date", () => {
  expect(entryTime(local(20, 11, 48), "en", NOW)).toBe("12 minutes ago");
  expect(entryTime(local(19, 17, 12), "en", NOW)).toMatch(/^5:12/);
  expect(entryTime(local(14, 9), "en", NOW)).toBe("Oct 14");
  expect(entryTime(local(14, 9), "de", NOW)).toBe("14. Okt.");
});

test("an entry about a comment opens the asset page on the Comments tab, otherwise on Details", () => {
  expect(entrySearch({ reasons: ["mentioned"] })).toEqual({ tab: "comments" });
  expect(entrySearch({ reasons: ["rejected", "open_thread"] })).toEqual({ tab: "comments" });
  expect(entrySearch({ reasons: ["fix_reported"] })).toEqual({ tab: "comments" });
  expect(entrySearch({ reasons: ["rejected"] })).toEqual({});
  expect(entrySearch({ reasons: [] })).toEqual({});
});
