import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { SetPick } from "./components/sets/set-pick";
import {
  type Call,
  candidate,
  castEntry,
  chooseFilter,
  chosenFilter,
  type FakeState,
  fakeServer,
  hit,
  hitNames,
  hitRow,
  libraryFilters,
  project,
  renderApp,
  THUMB,
  version,
} from "./test-utils";

const SPACE = project("moonbase", { name: "Moonbase" });
const MOON = project("asteroid-belt", { name: "Asteroid Belt" });
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;

/** A set with 5 candidates, #4 is kept; #2 is the pick (ADR 0020). */
const ANCHOR = hit("moonbase", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 5,
  thumbnailSha256: THUMB,
  creator: COMFY,
  counts: { total: 5, kept: 1 },
  pick: 2,
});
const ANCHOR_CANDIDATES = [
  candidate("set1", 1, { creator: COMFY, thumbnailSha256: "1".repeat(64) }),
  candidate("set1", 2, { thumbnailSha256: "2".repeat(64) }),
  candidate("set1", 3),
  candidate("set1", 4, {
    promoted: {
      versionId: "x",
      assetId: "a-x",
      ref: "moonbase/x",
      version: 1,
      by: null,
      at: "2026-10-19T12:00:00.000Z",
    },
  }),
  candidate("set1", 5, { thumbnailSha256: null }),
];
const HULL = hit("moonbase", "Hull");
const BACKDROP = hit("asteroid-belt", "Backdrop Run", {
  id: "set2",
  kind: "candidate_set",
  currentVersion: 41,
});

afterEach(cleanup);

const main = async () => within(await screen.findByRole("main"));
const searches = (calls: Call[]) => calls.filter((c) => c.route === "GET /search");

const server = (extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: [ANCHOR, HULL, BACKDROP],
    versions: { set1: ANCHOR_CANDIDATES, set2: [candidate("set2", 1)] },
    choices: { set1: { favorite: 2, pick: 2 } },
    // The project page is the cast (ADR 0025): Hull has a row there, the set does not.
    cast: { moonbase: { items: [castEntry("moonbase", "Hull")] } },
    ...extra,
  });

// The file's first test loads the route chunks cold; on a slow runner that takes several seconds.
test('project view: the "Assets" tab is a link and active; there is no tab for sets any more (ADR 0025)', async () => {
  server();
  renderApp("/p/moonbase");
  const page = await main();

  await page.findByRole("heading", { name: "Moonbase", level: 1 });
  const tabs = screen.getByRole("navigation", { name: "Project views" });
  const assets = within(tabs).getByRole("link", { name: "Assets" });
  expect(assets.getAttribute("href")).toBe("/p/moonbase");
  expect(assets.getAttribute("aria-current")).toBe("page");
  expect(within(tabs).queryByRole("link", { name: "Candidate sets" })).toBeNull();
  // The cast shows the assets; sets with a target have no row of their own (the server decides that).
  await page.findByRole("link", { name: "Hull" });
}, 30_000);

test("tabs: the active one carries aria-current also with asset view search parameters in the address", async () => {
  server();
  for (const search of ["?q=hull", "?type=image&sort=name", "?openComments=true&archived=true"]) {
    const router = renderApp(`/p/moonbase${search}`);
    await main();
    const tabs = await screen.findByRole("navigation", { name: "Project views" });
    const assets = within(tabs).getByRole("link", { name: "Assets" });
    await waitFor(() => expect(assets.getAttribute("aria-current"), search).toBe("page"));
    // The active tab is also shown as active (underline), not just marked.
    expect(assets.className).toContain("border-primary");
    expect(router.state.location.pathname).toBe("/p/moonbase");
    cleanup();
  }
}, 15_000); // renders three pages in a row

test("the old address /p/<project>/sets redirects to the project page without loading the list", async () => {
  const calls = server();
  const router = renderApp("/p/moonbase/sets");
  const page = await main();

  await page.findByRole("link", { name: "Hull" });
  expect(router.state.location.pathname).toBe("/p/moonbase");
  expect(calls.filter((c) => c.route === "GET /projects/moonbase/candidate-sets")).toEqual([]);
});

test('after a `picked` decision row and preview say "Picked", in German "Gewählt"', async () => {
  const decision = {
    kind: "picked" as const,
    pick: { number: 3, ref: "moonbase/anchor", version: 2, url: "x" },
    favorite: 2,
    reasons: [],
    note: "",
    by: null,
    at: "2026-11-04T09:00:00.000Z",
  };
  server({
    assets: [{ ...ANCHOR, pick: 3, decision: "picked" }, HULL, BACKDROP],
    choices: { set1: { favorite: 2, pick: 3, decision } },
  });
  renderApp("/bibliothek?view=list");
  await main();
  await waitFor(() => expect(hitNames()).toContain("Anchor Run"));
  expect(hitRow("Anchor Run").getByText("Picked: #3")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Preview of Anchor Run" }));
  const preview = within(await screen.findByRole("complementary", { name: "Preview" }));
  expect(preview.getByText("Picked: #3")).toBeTruthy();
  await i18n.changeLanguage("de");
  try {
    expect(await preview.findByText("Gewählt: #3")).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

test('SetPick: without a decision the favorite, afterwards "Picked" or "Rejected"; a different favorite is shown alongside when given', () => {
  const text = (props: Parameters<typeof SetPick>[0]) => {
    const { container, unmount } = render(<SetPick {...props} />);
    const shown = container.textContent;
    unmount();
    return shown;
  };
  expect(text({ pick: 3, decision: null })).toBe("Agent's favorite: #3");
  // Without a decision the pick is the favorite: it is not shown twice.
  expect(text({ pick: 3, decision: null, favorite: 3 })).toBe("Agent's favorite: #3");
  expect(text({ pick: 3, decision: "picked" })).toBe("Picked: #3");
  expect(text({ pick: 3, decision: "picked", favorite: 3 })).toBe("Picked: #3");
  expect(text({ pick: 3, decision: "picked", favorite: 1 })).toBe(
    "Picked: #3 · Agent's favorite: #1",
  );
  expect(text({ pick: 3, decision: "none", favorite: 1 })).toBe(
    "Rejected: #3 · Agent's favorite: #1",
  );
  expect(text({ pick: null, decision: null, favorite: null })).toBe("");
});

test('after "none fits" the saved pick is rejected: card, row and preview say "Rejected", not "Picked"', async () => {
  const decision = {
    kind: "none" as const,
    pick: { number: 2, ref: "moonbase/anchor", version: 1, url: "x" },
    favorite: 2,
    reasons: [],
    note: "",
    by: null,
    at: "2026-11-04T09:00:00.000Z",
  };
  server({
    assets: [{ ...ANCHOR, decision: "none" }, HULL, BACKDROP],
    choices: { set1: { favorite: 2, pick: 2, decision } },
  });
  renderApp("/bibliothek?view=list");
  await main();
  await waitFor(() => expect(hitNames()).toContain("Anchor Run"));
  expect(hitRow("Anchor Run").getByText("Rejected: #2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Preview of Anchor Run" }));
  const preview = within(await screen.findByRole("complementary", { name: "Preview" }));
  expect(preview.getByText("Rejected: #2")).toBeTruthy();
});

test("library: assets and sets share one list, the set's row leads to the contact sheet", async () => {
  const calls = server();
  const router = renderApp("/bibliothek");
  await main();

  // Default: both kinds in one request (`kind=any`); the kind is not a tab choice.
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Run", "Hull", "Backdrop Run"]));
  expect(searches(calls)).toHaveLength(1);
  expect(searches(calls).at(-1)?.query.get("kind")).toBe("any");
  expect(router.state.location.search).toEqual({});

  // Own row: "Candidate set" mark with the number of candidates, project, link to the contact sheet, no status, no type.
  const row = hitRow("Anchor Run");
  expect(row.getByText("Candidate set")).toBeTruthy();
  expect(row.getByText("5 candidates")).toBeTruthy();
  expect(row.getByRole("link", { name: "Moonbase" }).getAttribute("href")).toBe("/p/moonbase");
  expect(row.queryByText("Draft")).toBeNull();
  expect(row.queryByText("Image")).toBeNull();
  expect(row.getByRole("link", { name: "Anchor Run" }).getAttribute("href")).toBe(
    "/p/moonbase/sets/anchor-run",
  );
  expect(
    hitRow("Backdrop Run").getByRole("link", { name: "Backdrop Run" }).getAttribute("href"),
  ).toBe("/p/asteroid-belt/sets/backdrop-run");
  // The asset row next to it has status and version but no set mark.
  expect(hitRow("Hull").getByText("Draft")).toBeTruthy();
  expect(hitRow("Hull").queryByText("Candidate set")).toBeNull();
  // The pick (without a decision, the favorite) and the set's creator come with the hit: no request per set row.
  expect(row.getByText("Agent's favorite: #2")).toBeTruthy();
  expect(row.getByText("ComfyUI Bot")).toBeTruthy();
  expect(calls.filter((c) => c.route.startsWith("GET /candidate-sets/"))).toEqual([]);

  fireEvent.click(row.getByRole("link", { name: "Anchor Run" }));
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  expect(router.state.location.pathname).toBe("/p/moonbase/sets/anchor-run");
});

test('library: the "Kind" facet narrows to assets or sets and is kept in the address', async () => {
  const calls = server();
  const router = renderApp("/bibliothek");
  await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  const kind = (await libraryFilters()).getByRole("radiogroup", { name: "Kind" });
  expect(
    within(kind)
      .getAllByRole("radio")
      .map((o) => o.textContent),
  ).toEqual(["Assets and sets", "Assets", "Sets"]);

  await chooseFilter("Kind", "Sets");
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Run", "Backdrop Run"]));
  expect(searches(calls).at(-1)?.query.get("kind")).toBe("candidate_set");
  expect(router.state.location.search).toEqual({ kind: "candidate_set" });

  await chooseFilter("Kind", "Assets");
  await waitFor(() => expect(hitNames()).toEqual(["Hull"]));
  expect(searches(calls).at(-1)?.query.get("kind")).toBe("asset");

  // "Assets and sets" is the default and is not in the address.
  await chooseFilter("Kind", "Assets and sets");
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  expect(router.state.location.search).toEqual({});
});

test("library with a search term: sets and assets share one list, approved first, sets ranked like drafts", async () => {
  const anchorAsset = hit("moonbase", "Anchor Hull", { status: "approved" });
  const draft = hit("moonbase", "Anchor Draft", { status: "draft" });
  const calls = server({ assets: [ANCHOR, draft, HULL, BACKDROP, anchorAsset] });
  renderApp("/bibliothek?q=anchor&sort=approved");
  await main();

  // One request (not one per kind); with "approved first" the approved asset comes before draft and set.
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Hull", "Anchor Run", "Anchor Draft"]));
  expect(searches(calls)).toHaveLength(1);
  expect(Object.fromEntries(searches(calls)[0]?.query ?? [])).toEqual({
    q: "anchor",
    match: "any",
    sort: "approved",
    kind: "any",
    limit: "48",
  });
});

test('status: with "Kind → Sets" the filter is gone and the status drops out of the address and the request', async () => {
  const anchorAsset = hit("moonbase", "Anchor Hull", { status: "approved" });
  const calls = server({ assets: [ANCHOR, HULL, BACKDROP, anchorAsset] });
  const router = renderApp("/bibliothek?q=anchor&status=approved");
  await main();

  // With a status the server excludes sets (they have none).
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Hull"]));
  await libraryFilters();
  expect(chosenFilter("Status")).toBe("Approved");
  expect(searches(calls).at(-1)?.query.get("status")).toBe("approved");

  // "Kind → Sets": the field disappears, the status leaves the address too, and the request does not carry it.
  await chooseFilter("Kind", "Sets");
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Run"]));
  expect(screen.queryByRole("radiogroup", { name: "Status" })).toBeNull();
  expect(router.state.location.search.status).toBeUndefined();
  expect(searches(calls).at(-1)?.query.get("kind")).toBe("candidate_set");
  expect(searches(calls).at(-1)?.query.has("status")).toBe(false);
  expect(screen.getByRole("radiogroup", { name: "Type" })).toBeTruthy();

  // Back to all: the field is back, without a value.
  await chooseFilter("Kind", "Assets and sets");
  await waitFor(() => expect(hitNames()).toContain("Anchor Hull"));
  expect(chosenFilter("Status")).toBe("All statuses");
});

test("a set's detail page redirects to the contact sheet; ?v= becomes the candidate", async () => {
  server();
  const router = renderApp("/p/moonbase/a/anchor-run?v=3");

  await screen.findByRole("heading", { name: "Candidate 3 of 5" });
  expect(router.state.location.pathname).toBe("/p/moonbase/sets/anchor-run");
  expect(router.state.location.search).toMatchObject({ c: 3 });
  // Replaced, not pushed: the back button does not lead into the redirect again.
  expect(router.history.length).toBe(1);
});

test("a set's detail page without ?v= shows the grid; a regular asset under /sets/ goes to the detail page", async () => {
  const hullVersions = [version(HULL.id, 1)];
  server({ versions: { set1: ANCHOR_CANDIDATES, [HULL.id]: hullVersions } });
  const router = renderApp("/p/moonbase/a/anchor-run");
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.pathname).toBe("/p/moonbase/sets/anchor-run");
  expect(router.state.location.search.c).toBeUndefined();
  cleanup();

  const other = renderApp("/p/moonbase/sets/hull");
  await screen.findByRole("heading", { name: "Hull", level: 1 });
  expect(other.state.location.pathname).toBe("/p/moonbase/a/hull");
});
