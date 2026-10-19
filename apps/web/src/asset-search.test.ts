import { expect, test } from "vitest";
import { parseHighlight, plainText } from "./components/highlight";
import {
  activeFilters,
  changeAssetSearch,
  NO_FILTERS,
  parseAssetSearch,
  searchParams,
  sortOf,
} from "./lib/asset-search";

/** Nur die gesetzten Werte, damit Vergleiche nicht an `undefined`-Schlüsseln hängen. */
const defined = (search: object) =>
  Object.fromEntries(Object.entries(search).filter(([, v]) => v !== undefined));

test("Adresse lesen: gültige Werte bleiben, Ungültiges und Unbekanntes fällt weg", () => {
  expect(
    defined(
      parseAssetSearch({
        q: "  hull ",
        type: "model",
        status: "review",
        tag: "stil",
        creator: "rainer",
        from: "2026-01-01",
        to: "2026-01-31",
        sort: "updated",
        openComments: true,
        archived: true,
      }),
    ),
  ).toEqual({
    q: "hull",
    type: "model",
    status: "review",
    tag: "stil",
    creator: "rainer",
    from: "2026-01-01",
    to: "2026-01-31",
    sort: "updated",
    openComments: true,
    archived: true,
  });

  expect(
    defined(
      parseAssetSearch({
        type: "bogus",
        status: 3,
        from: "gestern",
        to: "2026-1-1",
        sort: "activity",
        archived: "yes",
        openComments: "true",
        q: "   ",
        foo: "bar",
      }),
    ),
  ).toEqual({});
});

test("der Router liest `?q=2024` als Zahl; sie bleibt ein Suchbegriff", () => {
  expect(parseAssetSearch({ q: 2024 }).q).toBe("2024");
  expect(parseAssetSearch({ q: true }).q).toBeUndefined();
});

test("jeder Schlüssel steht im Ergebnis, damit der Router Ungültiges überschreibt", () => {
  expect(Object.keys(parseAssetSearch({})).sort()).toEqual(
    [
      "archived",
      "creator",
      "from",
      "kind",
      "openComments",
      "q",
      "sort",
      "status",
      "tag",
      "to",
      "type",
    ].sort(),
  );
});

test("Relevanz gibt es nur mit Suchbegriff", () => {
  expect(parseAssetSearch({ sort: "relevance" }).sort).toBeUndefined();
  expect(parseAssetSearch({ sort: "relevance", q: "hull" }).sort).toBe("relevance");
  expect(sortOf({})).toBe("created");
  expect(sortOf({ q: "hull" })).toBe("relevance");
  expect(sortOf({ q: "hull", sort: "name" })).toBe("name");
  expect(sortOf({ sort: "relevance" })).toBe("created");
});

test("Änderungen: ersetzen, entfernen und Filter zurücksetzen", () => {
  const current = parseAssetSearch({ q: "hull", type: "image", tag: "stil", sort: "relevance" });
  expect(defined(changeAssetSearch(current, { type: "model" }))).toMatchObject({
    q: "hull",
    type: "model",
    tag: "stil",
  });
  expect(defined(changeAssetSearch(current, { type: "" }))).not.toHaveProperty("type");
  // Fällt der Suchbegriff weg, fällt auch die Sortierung nach Relevanz weg.
  expect(defined(changeAssetSearch(current, { q: "" }))).toEqual({ type: "image", tag: "stil" });
  expect(defined(changeAssetSearch(current, NO_FILTERS))).toEqual({ q: "hull", sort: "relevance" });
  expect(activeFilters(current)).toBe(2);
  expect(activeFilters(parseAssetSearch({ q: "x", sort: "name" }))).toBe(0);
  // „Mit offenen Kommentaren“ ist ein Filter wie die anderen: zählt, und das Zurücksetzen räumt ihn weg.
  const commented = changeAssetSearch(current, { openComments: true });
  expect(commented.openComments).toBe(true);
  expect(activeFilters(commented)).toBe(3);
  expect(changeAssetSearch(commented, { openComments: undefined }).openComments).toBeUndefined();
  expect(defined(changeAssetSearch(commented, NO_FILTERS))).toEqual({
    q: "hull",
    sort: "relevance",
  });
});

test("Abfrage an den Server: Projekt, Standardsortierung, archivierte einblenden", () => {
  expect(defined(searchParams({}))).toEqual({ sort: "created" });
  expect(defined(searchParams({ q: "hull" }, "space-boys"))).toEqual({
    q: "hull",
    project: "space-boys",
    sort: "relevance",
  });
  expect(defined(searchParams({ archived: true, tag: "stil", sort: "name" }))).toEqual({
    archive: "all",
    tag: "stil",
    sort: "name",
  });
  expect(defined(searchParams({ openComments: true, sort: "updated" }))).toEqual({
    openComments: "true",
    sort: "updated",
  });
});

test("Fundstellen: Treffer als Stücke, HTML-Entities zurückgewandelt, nie als HTML", () => {
  expect(
    parseHighlight("orange <mark>hull</mark>, a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;"),
  ).toEqual([
    { text: "orange ", mark: false },
    { text: "hull", mark: true },
    { text: ", a <b> & \"c\" 'd'", mark: false },
  ]);
  expect(parseHighlight("<mark>a</mark><mark>b</mark>")).toEqual([
    { text: "a", mark: true },
    { text: "b", mark: true },
  ]);
  expect(parseHighlight("ohne Treffer")).toEqual([{ text: "ohne Treffer", mark: false }]);
  expect(parseHighlight("")).toEqual([]);
  // `&amp;lt;` war im Original der Text „&lt;“ und darf nicht zu „<“ werden.
  expect(plainText("<mark>&amp;lt;</mark>")).toBe("&lt;");
  // Ein im Text vorkommendes „<mark>“ ist vom Server escaped und bleibt Text.
  expect(parseHighlight("&lt;mark&gt;x&lt;/mark&gt;")).toEqual([
    { text: "<mark>x</mark>", mark: false },
  ]);
});
