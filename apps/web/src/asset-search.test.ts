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

/** Only the set values, so comparisons do not trip over `undefined` keys. */
const defined = (search: object) =>
  Object.fromEntries(Object.entries(search).filter(([, v]) => v !== undefined));

test("reading the address: valid values stay, invalid and unknown ones are dropped", () => {
  expect(
    defined(
      parseAssetSearch({
        q: "  hull ",
        type: "model",
        status: "review",
        tag: "style",
        creator: "alex",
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
    tag: "style",
    creator: "alex",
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
        from: "yesterday",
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

test("the router reads `?q=2024` as a number; it stays a search term", () => {
  expect(parseAssetSearch({ q: 2024 }).q).toBe("2024");
  expect(parseAssetSearch({ q: true }).q).toBeUndefined();
});

test("project from the address (sidebar): a slug, also a number like `?project=2024`", () => {
  expect(parseAssetSearch({ project: "moon-base" }).project).toBe("moon-base");
  expect(parseAssetSearch({ project: 2024 }).project).toBe("2024");
  expect(parseAssetSearch({ project: "  " }).project).toBeUndefined();
  expect(parseAssetSearch({ project: true }).project).toBeUndefined();
});

test("the address project is not a filter: reset leaves it, it does not count", () => {
  const current = parseAssetSearch({ project: "moon-base", type: "image" });
  expect(activeFilters(current)).toBe(1);
  expect(defined(changeAssetSearch(current, NO_FILTERS))).toEqual({ project: "moon-base" });
  expect(defined(changeAssetSearch(current, { project: "" }))).toEqual({ type: "image" });
});

test("dates that do not exist in the calendar are dropped: the server rejects them with 422", () => {
  const from = (value: string) => parseAssetSearch({ from: value }).from;
  expect(from("2026-02-28")).toBe("2026-02-28");
  expect(from("2024-02-29")).toBe("2024-02-29"); // leap year
  expect(from("0002-01-01")).toBe("0002-01-01"); // years below 100 stay as they are
  expect(from("2026-02-29")).toBeUndefined();
  expect(from("2026-02-31")).toBeUndefined();
  expect(from("2026-04-31")).toBeUndefined();
  expect(from("2026-13-01")).toBeUndefined();
  expect(from("2026-00-10")).toBeUndefined();
  expect(from("2026-01-00")).toBeUndefined();
  expect(parseAssetSearch({ to: "2026-02-30" }).to).toBeUndefined();
});

test("a date from the date field applies immediately only when empty or with a year from 1000", () => {
  for (const value of ["", "1000-01-01", "2026-02-28", "9999-12-31"]) {
    expect(isPlausibleDay(value), value).toBe(true);
  }
  // Intermediate states while typing the year, and what the server does not accept (five-digit year).
  for (const value of ["0002-01-01", "0020-01-01", "0202-01-01", "0999-12-31", "20260-01-01"]) {
    expect(isPlausibleDay(value), value).toBe(false);
  }
});

test("a search term over 500 characters and an invalid tag are a hint, not a server error", () => {
  expect(searchIssue({})).toBeUndefined();
  expect(searchIssue({ q: "x".repeat(SEARCH_Q_MAX) })).toBeUndefined();
  expect(searchIssue({ q: "x".repeat(SEARCH_Q_MAX + 1) })).toBe("qTooLong");
  // Valid tags, also with levels, non-ASCII letters and spaces (which `normalizeTag` turns into "-").
  for (const tag of ["style", "style/lowpoly", "color/Grün", "low poly"]) {
    expect(searchIssue({ tag })).toBeUndefined();
  }
  for (const tag of ["a?", "a b?", "x".repeat(101), "//"]) {
    expect(searchIssue({ tag })).toBe("tagInvalid");
  }
  // The search term is reported first.
  expect(searchIssue({ q: "x".repeat(501), tag: "a?" })).toBe("qTooLong");
  // Both stay in the state (the fields show them); only the query is skipped.
  const search = parseAssetSearch({ q: "x".repeat(501), tag: "a?" });
  expect(search.q).toHaveLength(501);
  expect(search.tag).toBe("a?");
});

test("every key is in the result so the router overwrites invalid values", () => {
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

test("relevance only exists with a search term", () => {
  expect(parseAssetSearch({ sort: "relevance" }).sort).toBeUndefined();
  expect(parseAssetSearch({ sort: "relevance", q: "hull" }).sort).toBe("relevance");
  expect(sortOf({})).toBe("created");
  // With a search term relevance wins: the status rank used to override it, and the named hit was not on top.
  expect(sortOf({ q: "hull" })).toBe("relevance");
  expect(sortOf({ q: "hull", sort: "approved" })).toBe("approved");
  expect(sortOf({ q: "hull", sort: "relevance" })).toBe("relevance");
  expect(sortOf({ q: "hull", sort: "name" })).toBe("name");
  expect(sortOf({ sort: "relevance" })).toBe("created");
});

test("changes: replace, remove and reset filters", () => {
  const current = parseAssetSearch({ q: "hull", type: "image", tag: "style", sort: "relevance" });
  expect(defined(changeAssetSearch(current, { type: "model" }))).toMatchObject({
    q: "hull",
    type: "model",
    tag: "style",
  });
  expect(defined(changeAssetSearch(current, { type: "" }))).not.toHaveProperty("type");
  // When the search term goes, sorting by relevance goes too.
  expect(defined(changeAssetSearch(current, { q: "" }))).toEqual({ type: "image", tag: "style" });
  expect(defined(changeAssetSearch(current, NO_FILTERS))).toEqual({ q: "hull", sort: "relevance" });
  expect(activeFilters(current)).toBe(2);
  expect(activeFilters(parseAssetSearch({ q: "x", sort: "name" }))).toBe(0);
  // "With open comments" is a filter like the others: it counts, and reset clears it.
  const commented = changeAssetSearch(current, { openComments: true });
  expect(commented.openComments).toBe(true);
  expect(activeFilters(commented)).toBe(3);
  expect(changeAssetSearch(commented, { openComments: undefined }).openComments).toBeUndefined();
  expect(defined(changeAssetSearch(commented, NO_FILTERS))).toEqual({
    q: "hull",
    sort: "relevance",
  });
});

test("server query: project, default sort, show archived", () => {
  // The library shows assets and sets in one list; the project page still asks for assets only.
  expect(defined(searchParams({}))).toEqual({ kind: "any", sort: "created" });
  expect(defined(searchParams({}, "starfield"))).toEqual({
    project: "starfield",
    sort: "created",
  });
  // With a search term: any-word search (one word is enough, more hits first) and relevance.
  expect(defined(searchParams({ q: "hull" }, "starfield"))).toEqual({
    q: "hull",
    match: "any",
    project: "starfield",
    sort: "relevance",
  });
  expect(defined(searchParams({ archived: true, tag: "style", sort: "name" }))).toEqual({
    kind: "any",
    archive: "all",
    tag: "style",
    sort: "name",
  });
  expect(defined(searchParams({ openComments: true, sort: "updated" }))).toEqual({
    kind: "any",
    openComments: "true",
    sort: "updated",
  });
});

test('any-word search: OR is the default with a search term, "all words" is in the address', () => {
  expect(matchOf({})).toBe("all"); // without a search term there is nothing to combine
  expect(matchOf({ q: "calm space" })).toBe("any");
  expect(matchOf({ q: "calm space", match: "all" })).toBe("all");
  expect(searchParams({ q: "a b", match: "all" }).match).toBe("all");
  expect(searchParams({ q: "a b" }).match).toBe("any");
  expect(searchParams({ type: "audio" }).match).toBeUndefined(); // without a search term `match` has no effect

  // The default is not in the address; only a deviation, and only with a search term.
  expect(parseAssetSearch({ q: "a b", match: "any" }).match).toBeUndefined();
  expect(parseAssetSearch({ q: "a b", match: "all" }).match).toBe("all");
  expect(parseAssetSearch({ match: "all" }).match).toBeUndefined();
  expect(parseAssetSearch({ q: "a b", match: "bogus" }).match).toBeUndefined();
  // When the search term goes, `match` goes too.
  const all = parseAssetSearch({ q: "a b", match: "all" });
  expect(defined(changeAssetSearch(all, { q: "" }))).toEqual({});
});

test("kind of hits: assets and sets when unspecified, `kind=any` from old links is the same", () => {
  expect(parseAssetSearch({ kind: "any" }).kind).toBeUndefined();
  expect(parseAssetSearch({ kind: "asset" }).kind).toBe("asset");
  expect(parseAssetSearch({ kind: "candidate_set" }).kind).toBe("candidate_set");
  expect(parseAssetSearch({ kind: "bogus" }).kind).toBeUndefined();
  expect(searchParams({ kind: "asset" }).kind).toBe("asset");
  expect(searchParams({ kind: "candidate_set" }).kind).toBe("candidate_set");
  // Without a kind the project page asks only for assets (its tabs separate the kinds): it sends no kind.
  expect(searchParams({}, "starfield").kind).toBeUndefined();
});

test("view and rejected assets: only a deviation from the default is in the address", () => {
  expect(parseAssetSearch({ view: "list" }).view).toBe("list");
  expect(parseAssetSearch({ view: "grid" }).view).toBeUndefined();
  expect(parseAssetSearch({ withRejected: true }).withRejected).toBe(true);
  expect(parseAssetSearch({ withRejected: "true" }).withRejected).toBeUndefined();
  // The view is not a filter; "show rejected" is one (it counts, reset clears it).
  const current = parseAssetSearch({ view: "list", withRejected: true, type: "audio" });
  expect(activeFilters(current)).toBe(2);
  expect(defined(changeAssetSearch(current, NO_FILTERS))).toEqual({ view: "list" });
  // Neither view nor rejected assets go to the server: the UI does the hiding.
  expect(Object.keys(searchParams(current))).not.toContain("view");
  expect(Object.keys(searchParams(current))).not.toContain("withRejected");
});

test("server query: the address project applies in the library, the project page's project takes precedence", () => {
  expect(defined(searchParams({ project: "moon-base" }))).toEqual({
    kind: "any",
    project: "moon-base",
    sort: "created",
  });
  expect(searchParams({ project: "moon-base" }, "starfield").project).toBe("starfield");
});

test("sets have no status: it is dropped from address, changes and query", () => {
  // From the address and when switching the kind; when going back to assets it is gone.
  expect(parseAssetSearch({ kind: "candidate_set", status: "approved" }).status).toBeUndefined();
  const assets = parseAssetSearch({ status: "approved", type: "image" });
  const sets = changeAssetSearch(assets, { kind: "candidate_set" });
  expect(defined(sets)).toEqual({ kind: "candidate_set", type: "image" });
  expect(activeFilters(sets)).toBe(2);
  expect(changeAssetSearch(sets, { status: "review" }).status).toBeUndefined();
  expect(defined(changeAssetSearch(sets, { kind: "" }))).toEqual({ type: "image" });
  // Even an uncleaned state does not send it to the server for sets (the row of sets below the assets).
  expect(searchParams({ kind: "candidate_set", status: "approved" }).status).toBeUndefined();
  expect(searchParams({ status: "approved" }).status).toBe("approved");
});

test("highlights: hits as pieces, HTML entities decoded, never as HTML", () => {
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
  expect(parseHighlight("no match")).toEqual([{ text: "no match", mark: false }]);
  expect(parseHighlight("")).toEqual([]);
  // `&amp;lt;` was the text "&lt;" in the original and must not become "<".
  expect(plainText("<mark>&amp;lt;</mark>")).toBe("&lt;");
  // A "<mark>" occurring in the text is escaped by the server and stays text.
  expect(parseHighlight("&lt;mark&gt;x&lt;/mark&gt;")).toEqual([
    { text: "<mark>x</mark>", mark: false },
  ]);
});

/**
 * What the CLI (`kiste search`) sends to the API for a command: the search term as `q`, `--any` as `match=any`,
 * every other option under its own name. The test recomputes this here instead of importing the CLI.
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

/** The UI query without what the CLI already defaults to correctly (all words, server sort, assets). */
function askedWithoutDefaults(search: Parameters<typeof agentCommand>[0], project?: string) {
  const { sort, kind, match, ...rest } = searchParams(search, project);
  return defined({
    ...rest,
    match: match === "all" ? undefined : match,
    sort: sort === (search.q ? "relevance" : "created") ? undefined : sort,
    kind: kind === "asset" ? undefined : kind,
  });
}

test("agent view: the command asks the same as the UI (compared via the API parameters)", () => {
  const states: [Parameters<typeof agentCommand>[0], string?][] = [
    [{ q: "calm space", type: "audio", status: "approved" }],
    [{}],
    [{ type: "model", tag: "style/lowpoly" }],
    [{ q: "hull", sort: "relevance" }, "starfield"],
    [{ q: "hull", match: "all", sort: "name" }],
    [{ q: "hull", kind: "candidate_set" }],
    [{ q: "hull", kind: "asset", project: "moon-base" }],
    [{ sort: "approved" }],
    [{ sort: "updated", type: "image" }, "starfield"],
    [{ q: "ä ö ü: [x] 'y' \"z\"", status: "rejected" }],
  ];
  for (const [search, project] of states) {
    const { command } = agentCommand(search, project);
    expect(defined(paramsOfCommand(command)), command).toEqual(
      askedWithoutDefaults(search, project),
    );
  }
});

test("agent view: what the command looks like", () => {
  expect(agentCommand({ q: "calm space", type: "audio", status: "approved" }).command).toBe(
    'kiste search "calm space" --type audio --status approved --any --kind any',
  );
  expect(agentCommand({}).command).toBe("kiste search --kind any");
  expect(agentCommand({ q: "hull" }, "starfield").command).toBe(
    'kiste search "hull" --project starfield --any',
  );
  expect(agentCommand({ q: "hull", match: "all", sort: "relevance", tag: "style" }).command).toBe(
    'kiste search "hull" --tag style --kind any',
  );
  expect(agentCommand({ kind: "candidate_set", sort: "updated" }).command).toBe(
    "kiste search --sort updated --kind candidate_set",
  );
  // The sidebar project (`?project=`) is in the command, like the project page's.
  expect(agentCommand({ project: "moon-base" }).command).toBe(
    "kiste search --project moon-base --kind any",
  );
});

test("agent view: shell characters in the search term cannot execute anything", () => {
  // From a foreign link (`?q=$(…)`): the command is copied and pasted into a shell.
  const q = "a \"b\" $(rm -rf ~) `c` \\d 'e' !f";
  expect(agentCommand({ q }).command).toBe(
    `kiste search 'a "b" $(rm -rf ~) \`c\` \\d '\\''e'\\'' !f' --any --kind any`,
  );
  // Simple words with non-ASCII letters (umlauts) stay in double quotes, as one would type them.
  expect(agentCommand({ q: "Übergang hart_1" }).command).toContain('"Übergang hart_1"');
  // A tag from the address is not read as part of the command either.
  expect(agentCommand({ tag: "$(x)" }).command).toBe("kiste search --tag '$(x)' --kind any");
});

test("agent view: filters the CLI does not know are not in the command but shown as a hint", () => {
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

test('"in game": from the address into the query and the CLI command; for sets the filter is dropped', () => {
  const search = parseAssetSearch({ inGame: "left_game" });
  expect(search.inGame).toBe("left_game");
  expect(parseAssetSearch({ inGame: "broken" }).inGame).toBeUndefined();
  expect(searchParams(search).inGame).toBe("left_game");
  expect(agentCommand(search).command).toBe("kiste search --in-game left_game --kind any");
  expect(parseAssetSearch({ inGame: "in_game", kind: "candidate_set" }).inGame).toBeUndefined();
});
