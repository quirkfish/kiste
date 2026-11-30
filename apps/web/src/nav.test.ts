import { expect, test } from "vitest";
import type { StateCounts } from "./lib/inventory";
import { navScope, sidebarProjects } from "./lib/nav";
import { project } from "./test-utils";

const ZERO: StateCounts = { waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 };
const counts = (slug: string, fields: Partial<StateCounts>) => ({
  projectId: `id-${slug}`,
  counts: { ...ZERO, ...fields },
});

test("navScope: in der Bibliothek zählt das Projekt der Adresse, sonst ist es die Bibliothek selbst", () => {
  // Suche, Filter und der Ersteller machen die Ansicht nicht zu einer anderen: Es bleibt die Bibliothek.
  expect(navScope("/bibliothek", {})).toEqual({});
  expect(navScope("/bibliothek", { q: "hull", type: "image" })).toEqual({});
  expect(navScope("/bibliothek", { creator: "comfy-bot" })).toEqual({});

  expect(navScope("/bibliothek", { project: "moon-base" })).toEqual({ project: "moon-base" });
  expect(navScope("/bibliothek", { project: "a", creator: "b" })).toEqual({ project: "a" });
});

test("navScope: auch auf den Seiten eines Projekts bleibt dessen Eintrag markiert, wie bisher", () => {
  expect(navScope("/p/moon-base", {})).toEqual({ project: "moon-base" });
  expect(navScope("/p/moon-base/a/hull", { v: 2 })).toEqual({ project: "moon-base" });
  expect(navScope("/p/moon-base/sets/anchor-run", {})).toEqual({ project: "moon-base" });
  // Die Adresse der Projektseite geht dem Parameter vor.
  expect(navScope("/p/moon-base", { project: "space-boys" })).toEqual({ project: "moon-base" });
});

test("navScope: sonst ist kein Projekt markiert, auch nicht auf dem Start", () => {
  expect(navScope("/tokens", {})).toBeUndefined();
  expect(navScope("/", {})).toBeUndefined();
});

test("navScope liest den Slug wie die Seite: `?project=2024` kommt als Zahl", () => {
  expect(navScope("/bibliothek", { project: 2024 })).toEqual({ project: "2024" });
  expect(navScope("/bibliothek", { project: "  " })).toEqual({});
});

test("sidebarProjects: die aktiven mit Assets nach Name, die leeren als Zahl, Archiviertes gar nicht", () => {
  const projects = [
    project("zwerge", { name: "Zwergen-Idler" }),
    project("drohne", { name: "Drohnenmine" }),
    project("alt", { name: "Alt", archivedAt: "2026-01-02T00:00:00.000Z" }),
    project("leer", { name: "Leer" }),
    project("ohne", { name: "Ohne Zahlen" }),
    project("wartet", { name: "Wartet" }),
  ];
  const all = [
    counts("zwerge", { new: 280 }),
    counts("drohne", { never: 3 }),
    counts("alt", { new: 9 }),
    counts("leer", {}),
    // Nur ein wartendes Set ohne Ziel: nicht leer (wie auf dem Start).
    counts("wartet", { waiting: 1 }),
  ];
  const { listed, empty } = sidebarProjects(projects, all);
  expect(listed.map((p) => p.name)).toEqual(["Drohnenmine", "Wartet", "Zwergen-Idler"]);
  // „Leer“ und „Ohne Zahlen“ (fehlt in den Zahlen, wie auf dem Start).
  expect(empty).toBe(2);
});

test("sidebarProjects: das aktuelle Projekt steht da, auch wenn es leer ist, und zählt nicht unter den leeren", () => {
  const projects = [project("voll"), project("leer"), project("auch-leer")];
  const all = [counts("voll", { new: 1 }), counts("leer", {})];
  expect(sidebarProjects(projects, all, "leer")).toMatchObject({
    listed: [{ slug: "leer" }, { slug: "voll" }],
    empty: 1,
  });
});

test("sidebarProjects: ohne Zahlen (lädt oder gescheitert) stehen alle aktiven da und keine Zeile der leeren", () => {
  const { listed, empty } = sidebarProjects([project("b"), project("a")], undefined);
  expect(listed.map((p) => p.slug)).toEqual(["a", "b"]);
  expect(empty).toBe(0);
});
