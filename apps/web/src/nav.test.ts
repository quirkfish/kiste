import { expect, test } from "vitest";
import type { StateCounts } from "./lib/inventory";
import { navScope, sidebarProjects } from "./lib/nav";
import { project } from "./test-utils";

const ZERO: StateCounts = { waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 };
const counts = (slug: string, fields: Partial<StateCounts>) => ({
  projectId: `id-${slug}`,
  counts: { ...ZERO, ...fields },
});

test("navScope: in the library the project in the address counts, otherwise it is the library itself", () => {
  // Search, filters and the creator do not make it a different view: it stays the library.
  expect(navScope("/bibliothek", {})).toEqual({});
  expect(navScope("/bibliothek", { q: "hull", type: "image" })).toEqual({});
  expect(navScope("/bibliothek", { creator: "comfy-bot" })).toEqual({});

  expect(navScope("/bibliothek", { project: "moon-base" })).toEqual({ project: "moon-base" });
  expect(navScope("/bibliothek", { project: "a", creator: "b" })).toEqual({ project: "a" });
});

test("navScope: on a project's pages its entry stays marked as well", () => {
  expect(navScope("/p/moon-base", {})).toEqual({ project: "moon-base" });
  expect(navScope("/p/moon-base/a/hull", { v: 2 })).toEqual({ project: "moon-base" });
  expect(navScope("/p/moon-base/sets/anchor-run", {})).toEqual({ project: "moon-base" });
  // The address of the project page takes precedence over the parameter.
  expect(navScope("/p/moon-base", { project: "star-port" })).toEqual({ project: "moon-base" });
});

test("navScope: otherwise no project is marked, not even on the start page", () => {
  expect(navScope("/tokens", {})).toBeUndefined();
  expect(navScope("/", {})).toBeUndefined();
});

test("navScope reads the slug like the page: `?project=2024` arrives as a number", () => {
  expect(navScope("/bibliothek", { project: 2024 })).toEqual({ project: "2024" });
  expect(navScope("/bibliothek", { project: "  " })).toEqual({});
});

test("sidebarProjects: the active ones with assets by name, the empty ones as a count, archived ones not at all", () => {
  const projects = [
    project("idler", { name: "Idle Miners" }),
    project("drone", { name: "Drone Mine" }),
    project("old", { name: "Old", archivedAt: "2026-01-02T00:00:00.000Z" }),
    project("empty", { name: "Empty" }),
    project("no-counts", { name: "No Counts" }),
    project("waiting", { name: "Waiting" }),
  ];
  const all = [
    counts("idler", { new: 280 }),
    counts("drone", { never: 3 }),
    counts("old", { new: 9 }),
    counts("empty", {}),
    // Only a waiting set without a target: not empty (as on the start page).
    counts("waiting", { waiting: 1 }),
  ];
  const { listed, empty } = sidebarProjects(projects, all);
  expect(listed.map((p) => p.name)).toEqual(["Drone Mine", "Idle Miners", "Waiting"]);
  // "Empty" and "No Counts" (missing from the counts, as on the start page).
  expect(empty).toBe(2);
});

test("sidebarProjects: the current project is listed even when empty, and does not count among the empty ones", () => {
  const projects = [project("full"), project("empty"), project("also-empty")];
  const all = [counts("full", { new: 1 }), counts("empty", {})];
  expect(sidebarProjects(projects, all, "empty")).toMatchObject({
    listed: [{ slug: "empty" }, { slug: "full" }],
    empty: 1,
  });
});

test("sidebarProjects: without counts (loading or failed) all active ones are listed and no line for the empty ones", () => {
  const { listed, empty } = sidebarProjects([project("b"), project("a")], undefined);
  expect(listed.map((p) => p.slug)).toEqual(["a", "b"]);
  expect(empty).toBe(0);
});
