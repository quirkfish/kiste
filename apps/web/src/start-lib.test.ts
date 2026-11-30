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

/** Mittags nach Ortszeit, damit „heute“ in jeder Zeitzone stimmt. */
const NOW = new Date(2026, 9, 20, 12, 0);
const local = (day: number, hour: number, minute = 0) =>
  new Date(2026, 9, day, hour, minute).toISOString();

const ZERO: StateCounts = { waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 };
const counts = (fields: Partial<StateCounts>): StateCounts => ({ ...ZERO, ...fields });

test("legacyStartTarget: ?entry= führt aufs Asset, die übrigen Schlüssel des Eingangs auf den Start, sonst bleibt alles", () => {
  expect(legacyStartTarget({ entry: "space-boys/anker" })).toEqual({
    to: "/p/$project/a/$asset",
    params: { project: "space-boys", asset: "anker" },
  });
  // Mit Liste und Filtern zählt der Eintrag.
  expect(
    legacyStartTarget({ side: "agents", project: "space-boys", entry: "space-boys/anker" }),
  ).toMatchObject({ params: { asset: "anker" } });
  for (const search of [
    { side: "agents" },
    { project: 2024 },
    { type: "image" },
    { entry: "kaputt" },
    { entry: "a/b/c" },
  ]) {
    expect(legacyStartTarget(search)).toEqual({ to: "/" });
  }
  expect(legacyStartTarget({})).toBeUndefined();
  expect(legacyStartTarget({ q: "anker" })).toBeUndefined();
});

test("wallOrder: nur Projekte mit Assets, die meisten neuen zuerst, dann die größten, dann nach Name", () => {
  const item = (slug: string, fresh: number, fields: Partial<StateCounts>) => ({
    project: project(slug, { name: slug }),
    counts: counts(fields),
    synced: false,
    fresh,
  });
  const wall = wallOrder([
    item("leer", 0, {}),
    item("klein", 0, { in_game: 3 }),
    item("gross", 0, { never: 30 }),
    item("neu", 5, { new: 5 }),
    item("auch-klein", 0, { needed: 3 }),
    // Nur ein wartendes Set ohne Ziel: eine Kachel, kein Chip unter „Leer“.
    item("wartet", 0, { waiting: 1 }),
  ]);
  expect(wall.map((one) => one.project.slug)).toEqual([
    "neu",
    "gross",
    "auch-klein",
    "klein",
    "wartet",
  ]);
});

test("groupByProject: in der Reihenfolge der Liste, je Projekt seine Einträge", () => {
  const entries = [
    inboxEntry("space-boys", "Anker"),
    inboxEntry("moon", "Krater"),
    inboxEntry("space-boys", "Tor"),
  ];
  expect(groupByProject(entries).map((g) => [g.projectSlug, g.entries.map((e) => e.name)])).toEqual(
    [
      ["space-boys", ["Anker", "Tor"]],
      ["moon", ["Krater"]],
    ],
  );
});

test("inventorySegments: Rangfolge der Zustände, nur mit Zahl; ohne Abgleich zählt das Spiel als Bestand", () => {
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

test("inventoryCells: bis 400 eine Zelle je Asset, darüber 400 nach Anteil, jeder Zustand behält eine", () => {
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
  // 10 000 Assets: 400 Zellen, der kleine Zustand bleibt sichtbar.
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
  // Gleiche Anteile: gleich viele Zellen, die Summe stimmt.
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

test("dayGroup: ab Mitternacht ist es heute, davor gestern, davor früher; die Zukunft zählt als heute", () => {
  expect(dayGroup(local(20, 0, 0), NOW)).toBe("today");
  expect(dayGroup(local(19, 23, 59), NOW)).toBe("yesterday");
  expect(dayGroup(local(19, 0, 0), NOW)).toBe("yesterday");
  expect(dayGroup(local(18, 23, 59), NOW)).toBe("earlier");
  // Eine Uhr, die vorgeht, soll den Eintrag nicht verstecken.
  expect(dayGroup(local(21, 3), NOW)).toBe("today");
});

test("entryTime: heute relativ, gestern die Uhrzeit, früher der Tag", () => {
  expect(entryTime(local(20, 11, 48), "en", NOW)).toBe("12 minutes ago");
  expect(entryTime(local(19, 17, 12), "en", NOW)).toMatch(/^5:12/);
  expect(entryTime(local(14, 9), "en", NOW)).toBe("Oct 14");
  expect(entryTime(local(14, 9), "de", NOW)).toBe("14. Okt.");
});

test("ein Eintrag wegen eines Kommentars öffnet die Asset-Seite im Reiter „Kommentare“, sonst in „Details“", () => {
  expect(entrySearch({ reasons: ["mentioned"] })).toEqual({ tab: "comments" });
  expect(entrySearch({ reasons: ["rejected", "open_thread"] })).toEqual({ tab: "comments" });
  expect(entrySearch({ reasons: ["fix_reported"] })).toEqual({ tab: "comments" });
  expect(entrySearch({ reasons: ["rejected"] })).toEqual({});
  expect(entrySearch({ reasons: [] })).toEqual({});
});
