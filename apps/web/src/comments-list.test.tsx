import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import {
  type Call,
  comment,
  fakeServer,
  hit,
  hitNames,
  hitRow,
  libraryFilters,
  project,
  renderApp,
  sortMenu,
  version,
} from "./test-utils";

const SPACE = project("moonbase", { name: "Moonbase" });
const HULL = hit("moonbase", "Hull", {
  openComments: 3,
  updatedAt: "2026-01-02T00:00:00.000Z",
  highlights: { comments: "The <mark>paint</mark> is too dark" },
});
const ANCHOR = hit("moonbase", "Anchor", {
  openComments: 1,
  updatedAt: "2026-01-04T00:00:00.000Z",
});
const CABIN = hit("moonbase", "Cabin", { updatedAt: "2026-01-03T00:00:00.000Z" });

afterEach(cleanup);

const main = async () => within(await screen.findByRole("main"));
const cards = hitNames;
const card = hitRow;
const lastSearch = (calls: Call[]) => calls.filter((c) => c.route === "GET /search").at(-1)?.query;

// The first test of the file loads the route chunks cold; on a slow runner (all files in parallel) that takes several
// seconds. Hence a generous timeout; the default 5 s stay for all the others.
test("card shows the number of open comments, no badge without open ones", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  renderApp("/bibliothek?project=moonbase");
  await main();

  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor", "Cabin"]));
  expect(card("Hull").getByText("3 open comments")).toBeTruthy();
  expect(card("Anchor").getByText("1 open comment")).toBeTruthy();
  expect(card("Cabin").queryByText(/open comment/)).toBeNull();
}, 30_000);

test("the match in the comment is on the card, the hit highlighted", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, CABIN] });
  renderApp("/bibliothek?project=moonbase");
  await main();

  await waitFor(() => expect(cards()).toEqual(["Hull", "Cabin"]));
  const hull = card("Hull");
  expect(hull.getByText("Comment:")).toBeTruthy();
  expect(hull.getByText("paint").tagName).toBe("MARK");
  expect(hull.getByText("paint").closest("p")?.textContent).toBe("Comment: The paint is too dark");
  expect(card("Cabin").queryByText("Comment:")).toBeNull();
});

test("filter “With open comments” is in the address, goes to the server and counts as a filter", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  const router = renderApp("/bibliothek?project=moonbase");
  const page = await main();
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor", "Cabin"]));
  expect(lastSearch(calls)?.has("openComments")).toBe(false);

  fireEvent.click((await libraryFilters()).getByRole("checkbox", { name: "With open comments" }));
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor"]));
  expect(router.state.location.search).toEqual({ project: "moonbase", openComments: true });
  expect(lastSearch(calls)?.get("openComments")).toBe("true");
  expect(page.getByRole("button", { name: "Filters (1)" })).toBeTruthy();

  // "Reset filters" clears it as well.
  fireEvent.click(page.getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor", "Cabin"]));
  expect(router.state.location.search).toEqual({ project: "moonbase" });
  expect(
    (screen.getByRole("checkbox", { name: "With open comments" }) as HTMLInputElement).checked,
  ).toBe(false);

  // From the address: checkbox checked and request with the filter; invalid values are dropped.
  cleanup();
  const again = fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  renderApp("/bibliothek?project=moonbase&openComments=true");
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor"]));
  expect(
    (
      (await libraryFilters()).getByRole("checkbox", {
        name: "With open comments",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(lastSearch(again)?.get("openComments")).toBe("true");
  cleanup();
  const bad = fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  renderApp("/bibliothek?project=moonbase&openComments=yes");
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor", "Cabin"]));
  expect(lastSearch(bad)?.has("openComments")).toBe(false);
});

test("sort “Latest activity” orders by the most recent change, comments included", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  const router = renderApp("/bibliothek?project=moonbase");
  await main();
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor", "Cabin"]));

  expect((await sortMenu()).map((o) => o.textContent)).toContain("Latest activity");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Latest activity" }));
  await waitFor(() => expect(cards()).toEqual(["Anchor", "Cabin", "Hull"]));
  expect(router.state.location.search).toEqual({ project: "moonbase", sort: "updated" });
  expect(lastSearch(calls)?.get("sort")).toBe("updated");
});

test("resolving the last open comment removes the badge in the list", async () => {
  const mine = hit("moonbase", "Hull", { openComments: 1, currentVersion: 1 });
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [mine],
    versions: { [mine.id]: [version(mine.id, 1)] },
    comments: [comment(mine.id, "c1", { body: "Please check" })],
  });
  const router = renderApp("/bibliothek?project=moonbase");
  const page = await main();
  await waitFor(() => expect(cards()).toEqual(["Hull"]));
  expect(card("Hull").getByText("1 open comment")).toBeTruthy();

  fireEvent.click(card("Hull").getByRole("link", { name: "Hull" }));
  const comments = within(await page.findByRole("region", { name: "Comments" }));
  fireEvent.click(await comments.findByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(comments.queryByText("Please check")).toBeNull());

  // Back to the list: it was cached and is stale because of the comment.
  router.history.back();
  await waitFor(() => expect(cards()).toEqual(["Hull"]));
  await waitFor(() => expect(card("Hull").queryByText(/open comment/)).toBeNull());
});
