import { expect, test } from "vitest";
import { parseHighlight, plainText } from "./components/highlight";
import {
  activeFilters,
  changeAssetSearch,
  isPlausibleDay,
  NO_FILTERS,
  parseAssetSearch,
  SEARCH_Q_MAX,
  searchIssue,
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

test("Projekt aus der Adresse (Seitenleiste): ein Slug, auch eine Zahl wie `?project=2024`", () => {
  expect(parseAssetSearch({ project: "moon-base" }).project).toBe("moon-base");
  expect(parseAssetSearch({ project: 2024 }).project).toBe("2024");
  expect(parseAssetSearch({ project: "  " }).project).toBeUndefined();
  expect(parseAssetSearch({ project: true }).project).toBeUndefined();
});

test("das Projekt der Adresse ist kein Filter: Zurücksetzen lässt es stehen, es zählt nicht mit", () => {
  const current = parseAssetSearch({ project: "moon-base", type: "image" });
  expect(activeFilters(current)).toBe(1);
  expect(defined(changeAssetSearch(current, NO_FILTERS))).toEqual({ project: "moon-base" });
  expect(defined(changeAssetSearch(current, { project: "" }))).toEqual({ type: "image" });
});

test("Daten, die es im Kalender nicht gibt, fallen weg: der Server lehnt sie mit 422 ab", () => {
  const from = (value: string) => parseAssetSearch({ from: value }).from;
  expect(from("2026-02-28")).toBe("2026-02-28");
  expect(from("2024-02-29")).toBe("2024-02-29"); // Schaltjahr
  expect(from("0002-01-01")).toBe("0002-01-01"); // Jahre unter 100 bleiben, wie sie sind
  expect(from("2026-02-29")).toBeUndefined();
  expect(from("2026-02-31")).toBeUndefined();
  expect(from("2026-04-31")).toBeUndefined();
  expect(from("2026-13-01")).toBeUndefined();
  expect(from("2026-00-10")).toBeUndefined();
  expect(from("2026-01-00")).toBeUndefined();
  expect(parseAssetSearch({ to: "2026-02-30" }).to).toBeUndefined();
});

test("ein Datum aus dem Datumsfeld gilt sofort nur leer oder mit Jahr ab 1000", () => {
  for (const value of ["", "1000-01-01", "2026-02-28", "9999-12-31"]) {
    expect(isPlausibleDay(value), value).toBe(true);
  }
  // Zwischenstände beim Tippen des Jahres, und was der Server nicht kennt (Jahr mit fünf Stellen).
  for (const value of ["0002-01-01", "0020-01-01", "0202-01-01", "0999-12-31", "20260-01-01"]) {
    expect(isPlausibleDay(value), value).toBe(false);
  }
});

test("Suchbegriff über 500 Zeichen und ungültiger Tag sind ein Hinweis, kein Fehler des Servers", () => {
  expect(searchIssue({})).toBeUndefined();
  expect(searchIssue({ q: "x".repeat(SEARCH_Q_MAX) })).toBeUndefined();
  expect(searchIssue({ q: "x".repeat(SEARCH_Q_MAX + 1) })).toBe("qTooLong");
  // Gültige Tags, auch mit Ebenen, Umlauten und Leerzeichen (die `normalizeTag` zu „-“ macht).
  for (const tag of ["stil", "stil/lowpoly", "Farbe/Grün", "low poly"]) {
    expect(searchIssue({ tag })).toBeUndefined();
  }
  for (const tag of ["a?", "a b?", "x".repeat(101), "//"]) {
    expect(searchIssue({ tag })).toBe("tagInvalid");
  }
  // Der Suchbegriff wird zuerst gemeldet.
  expect(searchIssue({ q: "x".repeat(501), tag: "a?" })).toBe("qTooLong");
  // Beides bleibt im Zustand stehen (die Felder zeigen es), nur die Abfrage unterbleibt.
  const search = parseAssetSearch({ q: "x".repeat(501), tag: "a?" });
  expect(search.q).toHaveLength(501);
  expect(search.tag).toBe("a?");
});

test("jeder Schlüssel steht im Ergebnis, damit der Router Ungültiges überschreibt", () => {
  expect(Object.keys(parseAssetSearch({})).sort()).toEqual(
    [
      "archived",
      "creator",
      "from",
      "kind",
      "openComments",
      "project",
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

test("Abfrage an den Server: das Projekt der Adresse gilt in der Bibliothek, das der Projektseite geht vor", () => {
  expect(defined(searchParams({ project: "moon-base" }))).toEqual({
    project: "moon-base",
    sort: "created",
  });
  expect(searchParams({ project: "moon-base" }, "space-boys").project).toBe("space-boys");
});

test("bei Sets gibt es keinen Status: Er fällt aus Adresse, Änderungen und Abfrage", () => {
  // Aus der Adresse und beim Wechsel der Art; beim Zurück zu den Assets ist er weg.
  expect(parseAssetSearch({ kind: "candidate_set", status: "approved" }).status).toBeUndefined();
  const assets = parseAssetSearch({ status: "approved", type: "image" });
  const sets = changeAssetSearch(assets, { kind: "candidate_set" });
  expect(defined(sets)).toEqual({ kind: "candidate_set", type: "image" });
  expect(activeFilters(sets)).toBe(2);
  expect(changeAssetSearch(sets, { status: "review" }).status).toBeUndefined();
  expect(defined(changeAssetSearch(sets, { kind: "" }))).toEqual({ type: "image" });
  // Auch ein nicht bereinigter Zustand schickt ihn bei Sets nicht an den Server (die Zeile mit Sets unter den Assets).
  expect(searchParams({ kind: "candidate_set", status: "approved" }).status).toBeUndefined();
  expect(searchParams({ status: "approved" }).status).toBe("approved");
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
