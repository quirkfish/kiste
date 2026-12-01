import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import {
  type Call,
  chooseFilter,
  chosenFilter,
  fakeServer,
  hit,
  hitNames,
  hitRow,
  libraryFilters,
  project,
  renderApp,
  scrollToEnd,
  shownSort,
  sortBy,
  sortMenu,
  type,
} from "./test-utils";

const SPACE = project("star-port", { name: "Star Port" });
const MOON = project("moon-base", { name: "Moon Base" });
const SHA = "a".repeat(64);

const HULL = hit("star-port", "Hull", {
  tags: ["ship", "style/lowpoly"],
  status: "approved",
  thumbnailSha256: SHA,
});
const ANCHOR = hit("star-port", "Anchor", { type: "model", tags: ["style"], status: "review" });
const CABIN = hit("moon-base", "Cabin", { type: "text", tags: ["living"] });
const LEGACY = hit("star-port", "Legacy", { archivedAt: "2026-01-02T00:00:00.000Z" });
const ASSETS = [HULL, ANCHOR, CABIN, LEGACY];

afterEach(cleanup);

const main = async () => within(await screen.findByRole("main"));
/** Row names in list order (direct DOM query: role queries are too slow for 1,000 rows). */
const cards = (_page?: unknown) => hitNames();
/** The row with this name. */
const card = hitRow;
const thumbnails = () => [...document.querySelectorAll<HTMLImageElement>("main [data-hit-id] img")];
const searches = (calls: Call[]) => calls.filter((c) => c.route === "GET /search");
const lastSearch = (calls: Call[]) => searches(calls).at(-1)?.query;

// The first test of the file loads the route chunks cold; on a slow CI runner (all files in parallel) that takes several
// seconds. Hence a generous timeout; the default 5 s stays for all others.
test("library with project filter shows the project's assets as rows, archived ones not", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE, MOON], assets: ASSETS });
  renderApp("/bibliothek?project=star-port");
  const page = await main();

  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  const hull = card("Hull");
  expect(hull.getByText("Image")).toBeTruthy();
  expect(hull.getByText("Approved")).toBeTruthy();
  expect(hull.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "ship",
    "style/lowpoly",
  ]);
  // The card name leads to the asset detail page.
  expect(hull.getByRole("link", { name: "Hull" }).getAttribute("href")).toBe("/p/star-port/a/hull");
  const anchor = card("Anchor");
  expect(anchor.getByText("3D model")).toBeTruthy();
  expect(anchor.getByText("In review")).toBeTruthy();
  expect(Object.fromEntries(lastSearch(calls) ?? [])).toEqual({
    kind: "any",
    project: "star-port",
    sort: "created",
    limit: "48",
  });
}, 30_000);

test("thumbnail loads lazily from the blobs; without a thumbnail a placeholder is shown", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR] });
  renderApp("/bibliothek?project=star-port");
  const page = await main();

  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  expect(thumbnails()).toHaveLength(1); // only Hull has a thumbnail
  const img = thumbnails()[0] as HTMLImageElement;
  expect(img.getAttribute("src")).toBe(`/api/v1/blobs/${SHA}`);
  expect(img.getAttribute("loading")).toBe("lazy");

  // If the image does not load (anymore), the placeholder replaces a broken image.
  fireEvent.error(img);
  expect(thumbnails()).toHaveLength(0);
});

test("filters live in the address and go to the server; reset clears them", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek?project=star-port");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));

  await chooseFilter("Type", "3D model");
  await waitFor(() => expect(cards(page)).toEqual(["Anchor"]));
  expect(router.state.location.search).toEqual({ project: "star-port", type: "model" });
  expect(lastSearch(calls)?.get("type")).toBe("model");

  await chooseFilter("Status", "Approved");
  await waitFor(() => expect(page.getByText("No matching assets")).toBeTruthy());
  expect(router.state.location.search).toEqual({
    project: "star-port",
    type: "model",
    status: "approved",
  });

  fireEvent.click(page.getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  expect(router.state.location.search).toEqual({ project: "star-port" });

  fireEvent.click((await libraryFilters()).getByRole("checkbox", { name: "Show archived" }));
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor", "Legacy"]));
  expect(router.state.location.search).toEqual({ project: "star-port", archived: true });
  expect(lastSearch(calls)?.get("archive")).toBe("all");

  type("Created from", "2026-01-01");
  fireEvent.blur(screen.getByLabelText("Created from"));
  await waitFor(() => expect(lastSearch(calls)?.get("from")).toBe("2026-01-01"));
  type("Created to", "2026-02-01");
  fireEvent.blur(screen.getByLabelText("Created to"));
  await waitFor(() => expect(lastSearch(calls)?.get("to")).toBe("2026-02-01"));
  expect(lastSearch(calls)?.get("from")).toBe("2026-01-01");

  await sortBy("Name (A–Z)");
  await waitFor(() => expect(cards(page)).toEqual(["Anchor", "Hull", "Legacy"]));
  expect(router.state.location.search).toMatchObject({ sort: "name", archived: true });
});

test("a date choice applies after a short pause without leaving the field; a half-typed year (0002, 0020, 0202) never triggers a search", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek?project=star-port");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  const before = searches(calls).length;
  await libraryFilters();

  // While typing the year, "0002-01-01", "0020-01-01" and "0202-01-01" are already valid dates.
  for (const typed of ["0002-01-01", "0020-01-01", "0202-01-01"]) type("Created from", typed);
  // Longer than the text field debounce (300 ms): that does not apply the date either.
  await new Promise((resolve) => setTimeout(resolve, 450));
  expect(router.state.location.search).toEqual({ project: "star-port" });
  expect(searches(calls)).toHaveLength(before);
  expect((screen.getByLabelText("Created from") as HTMLInputElement).value).toBe("0202-01-01");

  // The year is complete (or the date comes from the browser's calendar): it applies after the pause, without leaving.
  type("Created from", "2026-01-01");
  expect(router.state.location.search).toEqual({ project: "star-port" }); // not at once: only after the pause
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "star-port", from: "2026-01-01" }),
  );
  await waitFor(() => expect(lastSearch(calls)?.get("from")).toBe("2026-01-01"));
  expect(document.activeElement).not.toBe(screen.getByLabelText("Created to")); // nothing left, nothing clicked

  // Also a second choice in the same field, and clearing the field.
  type("Created from", "2026-03-05");
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "star-port", from: "2026-03-05" }),
  );
  type("Created from", "");
  await waitFor(() => expect(router.state.location.search).toEqual({ project: "star-port" }));
});

test("a half-typed year only applies when leaving the field or with Enter", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek?project=star-port");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));

  await libraryFilters();
  type("Created from", "0020-01-01");
  await new Promise((resolve) => setTimeout(resolve, 450));
  expect(router.state.location.search).toEqual({ project: "star-port" });
  fireEvent.blur(screen.getByLabelText("Created from"));
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "star-port", from: "0020-01-01" }),
  );
  await waitFor(() => expect(lastSearch(calls)?.get("from")).toBe("0020-01-01"));

  // Enter in the form applies as well, without leaving the field.
  type("Created to", "0202-01-01");
  await new Promise((resolve) => setTimeout(resolve, 450));
  expect(router.state.location.search).toEqual({ project: "star-port", from: "0020-01-01" });
  fireEvent.submit(page.getByRole("search", { name: "Filter assets" }));
  await waitFor(() =>
    expect(router.state.location.search).toEqual({
      project: "star-port",
      from: "0020-01-01",
      to: "0202-01-01",
    }),
  );
});

test("search text too long and invalid tag: hint instead of error card, without a request", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  // The tag comes from an old link; the server would reject it with 422.
  const router = renderApp("/bibliothek?project=star-port&tag=a%20b%3F");
  const page = await main();

  await page.findByText("Invalid search");
  expect(page.getByText(/The tag is invalid/)).toBeTruthy();
  expect(page.queryByRole("alert")).toBeNull();
  expect(searches(calls)).toHaveLength(0);
  // The field keeps showing the value so that it can be corrected.
  expect(((await libraryFilters()).getByLabelText("Tag") as HTMLInputElement).value).toBe("a b?");

  type("Tag", "style");
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  expect(page.queryByText("Invalid search")).toBeNull();
  expect(lastSearch(calls)?.get("tag")).toBe("style");

  // Likewise a search text beyond the 500 characters the server accepts.
  const asked = searches(calls).length;
  type("Search text", "x".repeat(501));
  await page.findByText(/The search text is too long/);
  expect(page.queryByRole("alert")).toBeNull();
  expect(router.state.location.search.q).toHaveLength(501);
  expect(searches(calls)).toHaveLength(asked);

  type("Search text", "x".repeat(500));
  await waitFor(() => expect(searches(calls)).toHaveLength(asked + 1));
  expect(page.queryByText("Invalid search")).toBeNull();
});

test('tag filter "style" also shows assets with the tag "style/lowpoly"', async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  const router = renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor", "Cabin"]));

  await libraryFilters();
  type("Tag", "style");
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  expect(router.state.location.search).toEqual({ tag: "style" });
  expect(lastSearch(calls)?.get("tag")).toBe("style");
});

test("tag suggestions come from the server while typing", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  renderApp("/bibliothek?project=star-port");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  // Before the first input the view does not ask for suggestions.
  expect(calls.some((c) => c.route === "GET /tags")).toBe(false);

  const field = (await libraryFilters()).getByLabelText("Tag");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: "sty" } });
  await waitFor(() =>
    expect(
      [...document.querySelectorAll("datalist option")].map((o) => o.getAttribute("value")),
    ).toEqual(["style/lowpoly", "style"]),
  );
  expect(
    calls
      .filter((c) => c.route === "GET /tags")
      .at(-1)
      ?.query.get("prefix"),
  ).toBe("sty");
  expect(document.querySelector("datalist option")?.getAttribute("label")).toBe("1 asset");
});

test("state comes from the address; invalid values are dropped", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  renderApp(
    "/bibliothek?project=star-port&type=model&status=review&tag=style&creator=alex&from=2026-01-01&sort=name&archived=true",
  );
  const page = await main();

  await waitFor(() => expect(cards(page)).toEqual(["Anchor"]));
  const filters = await libraryFilters();
  expect(chosenFilter("Type")).toBe("3D model");
  expect(chosenFilter("Status")).toBe("In review");
  expect((filters.getByLabelText("Tag") as HTMLInputElement).value).toBe("style");
  expect((filters.getByLabelText("Creator") as HTMLInputElement).value).toBe("alex");
  expect((filters.getByLabelText("Created from") as HTMLInputElement).value).toBe("2026-01-01");
  expect(shownSort()).toBe("Sort by: Name (A–Z)");
  expect(
    (filters.getByRole("checkbox", { name: "Show archived" }) as HTMLInputElement).checked,
  ).toBe(true);
  expect(Object.fromEntries(lastSearch(calls) ?? [])).toMatchObject({
    type: "model",
    status: "review",
    tag: "style",
    creator: "alex",
    from: "2026-01-01",
    sort: "name",
    archive: "all",
  });
  cleanup();

  // Broken values (typed by hand or from old links) do not break the page.
  const bad = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  renderApp("/bibliothek?project=star-port&type=bogus&sort=relevance&from=yesterday&foo=bar");
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor"]));
  await libraryFilters();
  expect(chosenFilter("Type")).toBe("All types");
  expect(shownSort()).toBe("Sort by: Newest first");
  expect(Object.fromEntries(lastSearch(bad) ?? [])).toEqual({
    kind: "any",
    project: "star-port",
    sort: "created",
    limit: "48",
  });
});

test("the back button restores the previous filter state", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek?project=star-port");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));

  await chooseFilter("Type", "3D model");
  await waitFor(() => expect(cards(page)).toEqual(["Anchor"]));
  type("Tag", "style");
  await waitFor(() =>
    expect(router.state.location.search).toEqual({
      project: "star-port",
      type: "model",
      tag: "style",
    }),
  );

  router.history.back();
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "star-port", type: "model" }),
  );
  expect((screen.getByLabelText("Tag") as HTMLInputElement).value).toBe("");

  router.history.back();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  expect(chosenFilter("Type")).toBe("All types");
  expect(router.state.location.search).toEqual({ project: "star-port" });
});

test("Enter in the search field applies the text at once, without waiting for the pause", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek?project=star-port");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));

  const field = page.getByRole("searchbox", { name: "Search text" });
  fireEvent.change(field, { target: { value: "  hull " } });
  fireEvent.submit(field.closest("form") as HTMLFormElement);
  await waitFor(
    () => expect(router.state.location.search).toEqual({ project: "star-port", q: "hull" }),
    {
      timeout: 200,
    },
  );
  await waitFor(() => expect(cards(page)).toEqual(["Hull"]));
  // With search text, matching is "any": one word suffices, and relevance decides the order.
  expect(lastSearch(calls)?.get("sort")).toBe("relevance");
  expect(lastSearch(calls)?.get("match")).toBe("any");
  expect(shownSort()).toBe("Sort by: Relevance");
});

test("search in the library shows hits across all projects with highlighting and project name", async () => {
  const hullDoor = hit("moon-base", "Hull Door", {
    highlights: {
      name: "<mark>Hull</mark> Door",
      description: "…a &lt;b&gt;big&lt;/b&gt; &amp; heavy <mark>hull</mark> door…",
      prompt: "orange spaceship <mark>hull</mark>",
    },
  });
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: [
      {
        ...HULL,
        highlights: { name: "<mark>Hull</mark>", tags: "<mark>ship</mark> style/lowpoly" },
      },
      hullDoor,
      ANCHOR,
    ],
  });
  const router = renderApp("/bibliothek");

  await screen.findByRole("heading", { name: "Library", level: 1 });
  type("Search text", "hull");

  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Hull Door"]));
  expect(router.state.location.pathname).toBe("/bibliothek");
  expect(router.state.location.search).toEqual({ q: "hull" });
  expect(lastSearch(calls)?.has("project")).toBe(false);

  // Project name on the hit, linked to the project.
  const door = card("Hull Door");
  expect(door.getByRole("link", { name: "Moon Base" }).getAttribute("href")).toBe("/p/moon-base");
  // Matches as <mark>; everything else stays text, even if it looks like HTML.
  expect(door.getAllByText("hull", { selector: "mark" })).toHaveLength(2);
  expect(door.getByText(/a <b>big<\/b> & heavy/)).toBeTruthy();
  expect(door.getByText(/Prompt:/)).toBeTruthy();
  expect(door.queryByRole("strong")).toBeNull();
  expect(document.querySelector("main b")).toBeNull();
  // Tags are highlighted too.
  expect(card("Hull").getByText("ship", { selector: "mark" })).toBeTruthy();
});

test("relevance is only selectable with search text", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(cards(page)).toHaveLength(3));

  const relevance = async () =>
    (await sortMenu())
      .find((item) => item.textContent === "Relevance")
      ?.getAttribute("aria-disabled");
  const closeMenu = () => fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  expect(shownSort()).toBe("Sort by: Newest first");
  expect(await relevance()).toBe("true");
  closeMenu();

  // With search text, "Relevance" is the default and thus selectable; being the default, it is not in the address.
  // Another choice is.
  type("Search text", "hull");
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "hull" }));
  await waitFor(() => expect(shownSort()).toBe("Sort by: Relevance"));
  expect(await relevance()).toBeNull();
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Name (A–Z)" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "hull", sort: "name" }));

  // Without the search text, relevance is disabled again; "Name" works without it and stays.
  type("Search text", "");
  await waitFor(() => expect(router.state.location.search).toEqual({ sort: "name" }));
  expect(await relevance()).toBe("true");
  closeMenu();
  expect(lastSearch(calls)?.get("sort")).toBe("name");
});

// 21 pages with 1,000 cards in the document: about 1 s locally, over 5 s on a slow CI runner.
// Hence a generous timeout; the default 5 s stays for all others.
test("1,000 assets load page by page via cursor, only when scrolling to the end", async () => {
  const assets = Array.from({ length: 1000 }, (_, i) =>
    hit("star-port", `Asset ${String(i).padStart(4, "0")}`, { thumbnailSha256: SHA }),
  );
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets });
  renderApp("/bibliothek?project=star-port");
  const page = await main();

  await waitFor(() => expect(cards(page)).toHaveLength(48));
  // Not 1,000 cards at once, only the first page, and all images load only on scrolling.
  expect(thumbnails()).toHaveLength(48);
  for (const img of thumbnails()) {
    expect(img.getAttribute("loading")).toBe("lazy");
  }
  expect(searches(calls)).toHaveLength(1);

  scrollToEnd();
  await waitFor(() => expect(cards(page)).toHaveLength(96));
  expect(searches(calls)).toHaveLength(2);
  expect(lastSearch(calls)?.get("cursor")).toBe("48");

  // To the end: 21 pages, each of limited size; after that nothing more loads.
  for (let loaded = 96; loaded < 1000; loaded = Math.min(loaded + 48, 1000)) {
    scrollToEnd();
    await waitFor(() => expect(cards(page)).toHaveLength(Math.min(loaded + 48, 1000)));
  }
  scrollToEnd();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(searches(calls)).toHaveLength(21);
  expect(searches(calls).map((c) => c.query.get("limit"))).toEqual(Array(21).fill("48"));
  expect(new Set(cards(page)).size).toBe(1000); // no duplicates
}, 30_000);

test("error while loading: message, then try again", async () => {
  const state = {
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL],
    failing: ["GET /search"],
  };
  fakeServer(state);
  renderApp("/bibliothek?project=star-port");
  const page = await main();

  const alert = await page.findByRole("alert");
  expect(alert.textContent).toContain("Internal server error");
  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(cards(page)).toEqual(["Hull"]));
  expect(page.queryByRole("alert")).toBeNull();
});

test('server unreachable: "No connection to the server" instead of "Unknown error"', async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL], offline: ["GET /search"] });
  renderApp("/bibliothek?project=star-port");
  const page = await main();

  const alert = await page.findByRole("alert", undefined, { timeout: 4000 });
  expect(alert.textContent).toContain("No connection to the server.");
  expect(alert.textContent).not.toContain("Unknown error");
});

test("an error while loading more keeps the cards and continues on request", async () => {
  const assets = Array.from({ length: 60 }, (_, i) => hit("star-port", `Asset ${i}`));
  const state = { loggedIn: true, projects: [SPACE], assets, failing: [] as string[] };
  const calls = fakeServer(state);
  renderApp("/bibliothek?project=star-port");
  const page = await main();
  await waitFor(() => expect(cards(page)).toHaveLength(48));

  state.failing = ["GET /search"];
  scrollToEnd();
  const alert = await page.findByRole("alert");
  expect(cards(page)).toHaveLength(48);

  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(cards(page)).toHaveLength(60));
  expect(page.queryByRole("alert")).toBeNull();
  expect(lastSearch(calls)?.get("cursor")).toBe("48");
});

// `cast.test.tsx` checks the project page's empty state (the project page is the cast, ADR 0025).
test("empty states: project without assets, search without hits with reset", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE, MOON], assets: [HULL] });
  const router = renderApp("/bibliothek?project=moon-base");
  const page = await main();
  await page.findByText("No assets yet");
  expect(page.queryByRole("button", { name: "Clear search and filters" })).toBeNull();

  router.history.push("/bibliothek?q=gibtsnicht&type=image");
  await page.findByText("No matching assets");
  fireEvent.click(page.getByRole("button", { name: "Clear search and filters" }));
  await waitFor(() => expect(cards(page)).toEqual(["Hull"]));
  expect(router.state.location.search).toEqual({});
});

test('empty search across all projects: the hint does not speak of "this project"', async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [] });
  renderApp("/bibliothek");
  const page = await main();

  await page.findByText("No assets yet");
  expect(page.getByText("Assets from all projects appear here.")).toBeTruthy();
  expect(page.queryByText(/this project/)).toBeNull();
});

test("loading state as skeleton until the first page arrives", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL] });
  renderApp("/bibliothek?project=star-port");
  const page = await main();
  expect(await page.findAllByRole("status", { name: "Loading …" })).toBeTruthy();
  await waitFor(() => expect(cards(page)).toEqual(["Hull"]));
  expect(page.queryByRole("status", { name: "Loading …" })).toBeNull();
});
