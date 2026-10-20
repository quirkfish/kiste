import { InboxIcon } from "lucide-react";
import { expect, test } from "vitest";
import { type NavItem, navScope, visibleNav } from "./lib/nav";

const item = (id: string, enabled: boolean): NavItem => ({
  id,
  to: "/",
  icon: InboxIcon,
  enabled,
});

test("ein Eintrag mit enabled: false erscheint nicht, eine Gruppe ohne sichtbaren Eintrag auch nicht", () => {
  const groups = [
    { id: "workshop", items: [item("inbox", false), item("waiting", false)] },
    { id: "library", items: [item("assets", true), item("search", false), item("recent", true)] },
  ];
  expect(visibleNav(groups).map((g) => [g.id, g.items.map((i) => i.id)])).toEqual([
    ["library", ["assets", "recent"]],
  ]);
});

test("bis M4.5-03 zeigt die Seitenleiste nur die Bibliothek: Was noch nicht gebaut ist, erscheint nicht", () => {
  expect(visibleNav().map((g) => [g.id, g.items.map((i) => i.id)])).toEqual([
    ["library", ["assets", "search"]],
  ]);
});

test("navScope: in der Bibliothek zählt das Projekt der Adresse, dann der Ersteller, sonst „Alle Assets“", () => {
  // Suche und Filter machen die Ansicht nicht zu einer anderen: Es bleibt „Alle Assets“.
  expect(navScope("/bibliothek", {})).toEqual({});
  expect(navScope("/bibliothek", { q: "hull", type: "image" })).toEqual({});

  expect(navScope("/bibliothek", { project: "moon-base" })).toEqual({ project: "moon-base" });
  expect(navScope("/bibliothek", { creator: "comfy-bot" })).toEqual({ creator: "comfy-bot" });
  expect(navScope("/bibliothek", { project: "a", creator: "b" })).toEqual({ project: "a" });
});

test("navScope: auch auf den Seiten eines Projekts bleibt dessen Eintrag markiert, wie bisher", () => {
  expect(navScope("/p/moon-base", {})).toEqual({ project: "moon-base" });
  expect(navScope("/p/moon-base/a/hull", { v: 2 })).toEqual({ project: "moon-base" });
  expect(navScope("/p/moon-base/sets/anchor-run", {})).toEqual({ project: "moon-base" });
  // Die Adresse der Projektseite geht dem Parameter vor.
  expect(navScope("/p/moon-base", { project: "space-boys" })).toEqual({ project: "moon-base" });
});

test("navScope: sonst ist nichts markiert, die Seite „Verwalten“ markiert sich selbst", () => {
  expect(navScope("/projekte", {})).toBeUndefined();
  expect(navScope("/tokens", {})).toBeUndefined();
  expect(navScope("/", {})).toBeUndefined();
});

test("navScope liest den Slug wie die Seite: `?project=2024` kommt als Zahl", () => {
  expect(navScope("/bibliothek", { project: 2024 })).toEqual({ project: "2024" });
  expect(navScope("/bibliothek", { project: "  " })).toEqual({});
});
