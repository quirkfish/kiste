import { expect, test } from "vitest";
import { parseHighlight, plainText } from "./components/highlight";
import {
  activeFilters,
  agentCommand,
  changeAssetSearch,
  isPlausibleDay,
  matchOf,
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
      "deletionSuggested",
      "from",
      "inGame",
      "kind",
      "match",
      "openComments",
      "project",
      "q",
      "sort",
      "status",
      "tag",
      "to",
      "trash",
      "type",
      "view",
      "withRejected",
    ].sort(),
  );
});

test("Relevanz gibt es nur mit Suchbegriff", () => {
  expect(parseAssetSearch({ sort: "relevance" }).sort).toBeUndefined();
  expect(parseAssetSearch({ sort: "relevance", q: "hull" }).sort).toBe("relevance");
  expect(sortOf({})).toBe("created");
  // Mit Suchbegriff gewinnt die Relevanz: Der Statusrang schlug sie vorher hart, der genannte Treffer stand nicht oben.
  expect(sortOf({ q: "hull" })).toBe("relevance");
  expect(sortOf({ q: "hull", sort: "approved" })).toBe("approved");
  expect(sortOf({ q: "hull", sort: "relevance" })).toBe("relevance");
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
  // Die Bibliothek zeigt Assets und Sets in einer Liste; die Projektseite fragt wie bisher nur Assets.
  expect(defined(searchParams({}))).toEqual({ kind: "any", sort: "created" });
  expect(defined(searchParams({}, "space-boys"))).toEqual({
    project: "space-boys",
    sort: "created",
  });
  // Mit Suchbegriff: Suche nach Bedarf (ein Wort genügt, mehr Treffer zuerst) und Relevanz.
  expect(defined(searchParams({ q: "hull" }, "space-boys"))).toEqual({
    q: "hull",
    match: "any",
    project: "space-boys",
    sort: "relevance",
  });
  expect(defined(searchParams({ archived: true, tag: "stil", sort: "name" }))).toEqual({
    kind: "any",
    archive: "all",
    tag: "stil",
    sort: "name",
  });
  expect(defined(searchParams({ openComments: true, sort: "updated" }))).toEqual({
    kind: "any",
    openComments: "true",
    sort: "updated",
  });
});

test("Suche nach Bedarf: ODER ist mit Suchbegriff der Standard, „alle Wörter“ steht in der Adresse", () => {
  expect(matchOf({})).toBe("all"); // ohne Suchbegriff gibt es nichts zu verknüpfen
  expect(matchOf({ q: "ruhig weltraum" })).toBe("any");
  expect(matchOf({ q: "ruhig weltraum", match: "all" })).toBe("all");
  expect(searchParams({ q: "a b", match: "all" }).match).toBe("all");
  expect(searchParams({ q: "a b" }).match).toBe("any");
  expect(searchParams({ type: "audio" }).match).toBeUndefined(); // ohne Suchbegriff wirkt `match` nicht

  // Der Standard steht nicht in der Adresse; nur die Abweichung und nur mit Suchbegriff.
  expect(parseAssetSearch({ q: "a b", match: "any" }).match).toBeUndefined();
  expect(parseAssetSearch({ q: "a b", match: "all" }).match).toBe("all");
  expect(parseAssetSearch({ match: "all" }).match).toBeUndefined();
  expect(parseAssetSearch({ q: "a b", match: "bogus" }).match).toBeUndefined();
  // Fällt der Suchbegriff weg, fällt auch `match` weg.
  const all = parseAssetSearch({ q: "a b", match: "all" });
  expect(defined(changeAssetSearch(all, { q: "" }))).toEqual({});
});

test("Art der Treffer: ohne Angabe Assets und Sets, `kind=any` aus alten Links ist dasselbe", () => {
  expect(parseAssetSearch({ kind: "any" }).kind).toBeUndefined();
  expect(parseAssetSearch({ kind: "asset" }).kind).toBe("asset");
  expect(parseAssetSearch({ kind: "candidate_set" }).kind).toBe("candidate_set");
  expect(parseAssetSearch({ kind: "bogus" }).kind).toBeUndefined();
  expect(searchParams({ kind: "asset" }).kind).toBe("asset");
  expect(searchParams({ kind: "candidate_set" }).kind).toBe("candidate_set");
  // Die Projektseite fragt ohne Angabe nur Assets (ihre Reiter trennen die Arten): Sie schickt keine Art mit.
  expect(searchParams({}, "space-boys").kind).toBeUndefined();
});

test("Darstellung und verworfene Assets: nur die Abweichung vom Standard steht in der Adresse", () => {
  expect(parseAssetSearch({ view: "list" }).view).toBe("list");
  expect(parseAssetSearch({ view: "grid" }).view).toBeUndefined();
  expect(parseAssetSearch({ withRejected: true }).withRejected).toBe(true);
  expect(parseAssetSearch({ withRejected: "true" }).withRejected).toBeUndefined();
  // Die Darstellung ist kein Filter; „Verworfene einblenden“ ist einer (er zählt, das Zurücksetzen räumt ihn weg).
  const current = parseAssetSearch({ view: "list", withRejected: true, type: "audio" });
  expect(activeFilters(current)).toBe(2);
  expect(defined(changeAssetSearch(current, NO_FILTERS))).toEqual({ view: "list" });
  // Weder Darstellung noch verworfene Assets gehen an den Server: Das Ausblenden macht die Oberfläche.
  expect(Object.keys(searchParams(current))).not.toContain("view");
  expect(Object.keys(searchParams(current))).not.toContain("withRejected");
});

test("Abfrage an den Server: das Projekt der Adresse gilt in der Bibliothek, das der Projektseite geht vor", () => {
  expect(defined(searchParams({ project: "moon-base" }))).toEqual({
    kind: "any",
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

/**
 * Was die CLI (`kiste search`, M4.5-05) aus einem Befehl an die API schickt: das Suchwort als `q`, `--any` als
 * `match=any`, jede andere Option unter ihrem Namen. Bis die Optionen gemergt sind, rechnet der Test sie hier nach.
 */
function paramsOfCommand(command: string) {
  const words = [...command.matchAll(/"([^"]*)"|'((?:[^']|'\\'')*)'|(\S+)/g)].map(
    (m) => m[1] ?? m[2]?.replaceAll("'\\''", "'") ?? m[3] ?? "",
  );
  expect(words.slice(0, 2)).toEqual(["kiste", "search"]);
  const params: Record<string, string> = {};
  for (let i = 2; i < words.length; i++) {
    const word = words[i] ?? "";
    if (word === "--any") params.match = "any";
    else if (word.startsWith("--")) params[word.slice(2)] = words[++i] ?? "";
    else params.q = word;
  }
  return params;
}

/** Die Abfrage der Oberfläche ohne das, was die CLI von selbst richtig vorgibt (alle Wörter, Sortierung des Servers, Assets). */
function askedWithoutDefaults(search: Parameters<typeof agentCommand>[0], project?: string) {
  const { sort, kind, match, ...rest } = searchParams(search, project);
  return defined({
    ...rest,
    match: match === "all" ? undefined : match,
    sort: sort === (search.q ? "relevance" : "created") ? undefined : sort,
    kind: kind === "asset" ? undefined : kind,
  });
}

test("Agent-Sicht: der Befehl fragt dasselbe wie die Oberfläche (Vergleich über die API-Parameter)", () => {
  const states: [Parameters<typeof agentCommand>[0], string?][] = [
    [{ q: "ruhig weltraum", type: "audio", status: "approved" }],
    [{}],
    [{ type: "model", tag: "stil/lowpoly" }],
    [{ q: "hull", sort: "relevance" }, "space-boys"],
    [{ q: "hull", match: "all", sort: "name" }],
    [{ q: "hull", kind: "candidate_set" }],
    [{ q: "hull", kind: "asset", project: "moon-base" }],
    [{ sort: "approved" }],
    [{ sort: "updated", type: "image" }, "space-boys"],
    [{ q: "ä ö ü: [x] 'y' \"z\"", status: "rejected" }],
  ];
  for (const [search, project] of states) {
    const { command } = agentCommand(search, project);
    expect(defined(paramsOfCommand(command)), command).toEqual(
      askedWithoutDefaults(search, project),
    );
  }
});

test("Agent-Sicht: so sieht der Befehl aus", () => {
  expect(agentCommand({ q: "ruhig weltraum", type: "audio", status: "approved" }).command).toBe(
    'kiste search "ruhig weltraum" --type audio --status approved --any --kind any',
  );
  expect(agentCommand({}).command).toBe("kiste search --kind any");
  expect(agentCommand({ q: "hull" }, "space-boys").command).toBe(
    'kiste search "hull" --project space-boys --any',
  );
  expect(agentCommand({ q: "hull", match: "all", sort: "relevance", tag: "stil" }).command).toBe(
    'kiste search "hull" --tag stil --kind any',
  );
  expect(agentCommand({ kind: "candidate_set", sort: "updated" }).command).toBe(
    "kiste search --sort updated --kind candidate_set",
  );
  // Das Projekt der Seitenleiste (`?project=`) steht wie das der Projektseite im Befehl.
  expect(agentCommand({ project: "moon-base" }).command).toBe(
    "kiste search --project moon-base --kind any",
  );
});

test("Agent-Sicht: Zeichen der Shell im Suchwort können nichts ausführen", () => {
  // Aus einem fremden Link (`?q=$(…)`): Der Befehl wird kopiert und in eine Shell eingefügt.
  const q = "a \"b\" $(rm -rf ~) `c` \\d 'e' !f";
  expect(agentCommand({ q }).command).toBe(
    `kiste search 'a "b" $(rm -rf ~) \`c\` \\d '\\''e'\\'' !f' --any --kind any`,
  );
  // Einfache Wörter mit Umlauten bleiben in Anführungszeichen, wie man sie tippen würde.
  expect(agentCommand({ q: "Übergang hart_1" }).command).toContain('"Übergang hart_1"');
  // Auch ein Tag aus der Adresse wird nicht als Teil des Befehls gelesen.
  expect(agentCommand({ tag: "$(x)" }).command).toBe("kiste search --tag '$(x)' --kind any");
});

test("Agent-Sicht: Filter, die die CLI nicht kennt, stehen nicht im Befehl, sondern als Hinweis", () => {
  const { command, unsupported } = agentCommand({
    q: "hull",
    creator: "comfy-bot",
    from: "2026-01-01",
    to: "2026-02-01",
    openComments: true,
    archived: true,
    type: "image",
  });
  expect(command).toBe('kiste search "hull" --type image --any --kind any');
  expect(unsupported).toEqual(["creator", "from", "to", "openComments", "archived"]);
  expect(agentCommand({ q: "hull" }).unsupported).toEqual([]);
});

test("„Im Spiel“: aus der Adresse, in die Abfrage und den CLI-Befehl; bei Sets fällt der Filter weg", () => {
  const search = parseAssetSearch({ inGame: "left_game" });
  expect(search.inGame).toBe("left_game");
  expect(parseAssetSearch({ inGame: "kaputt" }).inGame).toBeUndefined();
  expect(searchParams(search).inGame).toBe("left_game");
  expect(agentCommand(search).command).toBe("kiste search --in-game left_game --kind any");
  expect(parseAssetSearch({ inGame: "in_game", kind: "candidate_set" }).inGame).toBeUndefined();
});
