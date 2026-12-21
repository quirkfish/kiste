import { SEARCH_SORTS } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { dayPart, groupByTime, hitTime, isTimeSort, timeKindOf } from "./lib/time-groups";
import { hit } from "./test-utils";

const timeZone = "Europe/Berlin";
// Monday, 21 December 2026, 16:00 in Berlin (UTC+1).
const now = Date.parse("2026-12-21T15:00:00.000Z");
/** Hits created at these local times (Berlin, winter), named by them. */
const at = (...times: string[]) =>
  times.map((time) =>
    hit("p", time, { createdAt: new Date(`${time.replace(" ", "T")}:00+01:00`).toISOString() }),
  );
const outline = (groups: ReturnType<typeof groupByTime>) =>
  groups.map((g) => [
    "part" in g.label ? `${g.label.day} ${g.label.part}` : g.key,
    g.hits.length,
    g.count,
  ]);

test("the parts of the day: night 0–4, morning 5–11, afternoon 12–17, evening 18–23", () => {
  const parts = Array.from({ length: 24 }, (_, hour) => dayPart(hour));
  expect(parts.map((part) => part[0]).join("")).toBe("nnnnnmmmmmmmaaaaaaeeeeee");
});

test("the time follows the sort order; for name, relevance and approved the creation", () => {
  expect(SEARCH_SORTS.map((sort) => [sort, timeKindOf(sort), isTimeSort(sort)])).toEqual([
    ["relevance", "created", false],
    ["created", "created", true],
    ["version", "version", true],
    ["updated", "updated", true],
    ["name", "created", false],
    ["approved", "created", false],
  ]);
  const times = { createdAt: "c", updatedAt: "u", currentVersionCreatedAt: "v" };
  expect(hitTime(times, "created")).toEqual({ kind: "created", iso: "c" });
  expect(hitTime(times, "updated")).toEqual({ kind: "updated", iso: "u" });
  expect(hitTime(times, "version")).toEqual({ kind: "version", iso: "v" });
  // Without a version it is the creation, and says so.
  expect(hitTime({ ...times, currentVersionCreatedAt: null }, "version")).toEqual({
    kind: "created",
    iso: "c",
  });
});

describe("groupByTime", () => {
  test("today and yesterday by part of the day, before that by calendar day, in the list's order", () => {
    const hits = at(
      "2026-12-21 15:59",
      "2026-12-21 12:00",
      "2026-12-21 11:59",
      "2026-12-21 05:00",
      "2026-12-21 04:59",
      "2026-12-21 00:00",
      "2026-12-20 23:59",
      "2026-12-20 18:00",
      "2026-12-20 17:59",
      "2026-12-19 20:00",
      "2026-12-19 08:00",
      "2025-12-19 08:00",
    );
    const groups = groupByTime(hits, "created", { now, more: false, timeZone });
    expect(outline(groups).map(([label, size]) => [label, size])).toEqual([
      ["today afternoon", 2],
      ["today morning", 2],
      ["today night", 2],
      ["yesterday evening", 2],
      ["yesterday afternoon", 1],
      [expect.any(String), 2],
      [expect.any(String), 1],
    ]);
    expect(groups.flatMap((g) => g.hits)).toEqual(hits);
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
    expect(groupByTime([], "created", { now, more: false })).toEqual([]);
  });

  test("page boundary: the last group has no count until the next page shows that it ended", () => {
    const hits = at(
      "2026-12-21 15:00",
      "2026-12-21 14:00",
      "2026-12-20 09:00",
      "2026-12-20 08:00",
      "2026-12-10 08:00",
    );
    const page = (n: number) =>
      groupByTime(hits.slice(0, n), "created", { now, more: n < hits.length, timeZone });
    // The page ends in the middle of a group, and exactly at its end: both look the same from here.
    expect(outline(page(3))).toEqual([
      ["today afternoon", 2, 2],
      ["yesterday morning", 1, undefined],
    ]);
    expect(outline(page(4))).toEqual([
      ["today afternoon", 2, 2],
      ["yesterday morning", 2, undefined],
    ]);
    expect(outline(page(5)).map(([, , count]) => count)).toEqual([2, 2, 1]);
    // The keys stay, so the tiles are not mounted anew when more load.
    expect(page(5).map((g) => g.key)).toEqual(expect.arrayContaining(page(3).map((g) => g.key)));
  });

  test("a hit out of order (changed between two pages) opens its group again under its own key", () => {
    const hits = at("2026-12-21 15:00", "2026-12-20 09:00", "2026-12-21 14:00");
    const groups = groupByTime(hits, "created", { now, more: false, timeZone });
    expect(groups.flatMap((g) => g.hits)).toEqual(hits);
    expect(new Set(groups.map((g) => g.key)).size).toBe(3);
  });

  test("the day after a daylight saving change: 25 hours, one day", () => {
    const hits = ["2026-10-25T22:30:00.000Z", "2026-10-24T22:30:00.000Z"].map((createdAt, i) =>
      hit("p", `h${i}`, { createdAt }),
    );
    const groups = groupByTime(hits, "created", {
      now: Date.parse("2026-10-26T12:00:00.000Z"),
      more: false,
      timeZone,
    });
    expect(outline(groups)).toEqual([
      ["yesterday evening", 1, 1],
      ["yesterday night", 1, 1],
    ]);
  });
});
