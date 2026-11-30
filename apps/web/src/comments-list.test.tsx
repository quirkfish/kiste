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

const SPACE = project("space-boys", { name: "Space Boys" });
const HULL = hit("space-boys", "Hull", {
  openComments: 3,
  updatedAt: "2026-01-02T00:00:00.000Z",
  highlights: { comments: "Der <mark>Rumpf</mark> ist zu dunkel" },
});
const ANCHOR = hit("space-boys", "Anchor", {
  openComments: 1,
  updatedAt: "2026-01-04T00:00:00.000Z",
});
const CABIN = hit("space-boys", "Cabin", { updatedAt: "2026-01-03T00:00:00.000Z" });

afterEach(cleanup);

const main = async () => within(await screen.findByRole("main"));
const cards = hitNames;
const card = hitRow;
const lastSearch = (calls: Call[]) => calls.filter((c) => c.route === "GET /search").at(-1)?.query;

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner (viel langsamer, alle Dateien parallel)
// braucht er dafür mehrere Sekunden. Darum ein großzügiges Timeout; die 5 s des Standards bleiben für alle anderen.
test("Karte zeigt die Zahl offener Kommentare, ohne offene keine Marke", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  renderApp("/bibliothek?project=space-boys");
  await main();

  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor", "Cabin"]));
  expect(card("Hull").getByText("3 open comments")).toBeTruthy();
  expect(card("Anchor").getByText("1 open comment")).toBeTruthy();
  expect(card("Cabin").queryByText(/open comment/)).toBeNull();
}, 30_000);

test("die Fundstelle im Kommentar steht auf der Karte, der Treffer hervorgehoben", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, CABIN] });
  renderApp("/bibliothek?project=space-boys");
  await main();

  await waitFor(() => expect(cards()).toEqual(["Hull", "Cabin"]));
  const hull = card("Hull");
  expect(hull.getByText("Comment:")).toBeTruthy();
  expect(hull.getByText("Rumpf").tagName).toBe("MARK");
  expect(hull.getByText("Rumpf").closest("p")?.textContent).toBe(
    "Comment: Der Rumpf ist zu dunkel",
  );
  expect(card("Cabin").queryByText("Comment:")).toBeNull();
});

test("Filter „Mit offenen Kommentaren“ steht in der Adresse, geht an den Server und zählt als Filter", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  const router = renderApp("/bibliothek?project=space-boys");
  const page = await main();
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor", "Cabin"]));
  expect(lastSearch(calls)?.has("openComments")).toBe(false);

  fireEvent.click((await libraryFilters()).getByRole("checkbox", { name: "With open comments" }));
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor"]));
  expect(router.state.location.search).toEqual({ project: "space-boys", openComments: true });
  expect(lastSearch(calls)?.get("openComments")).toBe("true");
  expect(page.getByRole("button", { name: "Filters (1)" })).toBeTruthy();

  // „Filter zurücksetzen“ räumt ihn mit auf.
  fireEvent.click(page.getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor", "Cabin"]));
  expect(router.state.location.search).toEqual({ project: "space-boys" });
  expect(
    (screen.getByRole("checkbox", { name: "With open comments" }) as HTMLInputElement).checked,
  ).toBe(false);

  // Aus der Adresse: Häkchen gesetzt und Anfrage mit dem Filter; ungültige Werte fallen weg.
  cleanup();
  const again = fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  renderApp("/bibliothek?project=space-boys&openComments=true");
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
  renderApp("/bibliothek?project=space-boys&openComments=ja");
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor", "Cabin"]));
  expect(lastSearch(bad)?.has("openComments")).toBe(false);
});

test("Sortierung „Letzte Aktivität“ ordnet nach der jüngsten Änderung, Kommentare eingeschlossen", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  const router = renderApp("/bibliothek?project=space-boys");
  await main();
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor", "Cabin"]));

  expect((await sortMenu()).map((o) => o.textContent)).toContain("Latest activity");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Latest activity" }));
  await waitFor(() => expect(cards()).toEqual(["Anchor", "Cabin", "Hull"]));
  expect(router.state.location.search).toEqual({ project: "space-boys", sort: "updated" });
  expect(lastSearch(calls)?.get("sort")).toBe("updated");
});

test("erledigt man den letzten offenen Kommentar, verschwindet die Marke in der Liste", async () => {
  const mine = hit("space-boys", "Hull", { openComments: 1, currentVersion: 1 });
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [mine],
    versions: { [mine.id]: [version(mine.id, 1)] },
    comments: [comment(mine.id, "c1", { body: "Bitte prüfen" })],
  });
  const router = renderApp("/bibliothek?project=space-boys");
  const page = await main();
  await waitFor(() => expect(cards()).toEqual(["Hull"]));
  expect(card("Hull").getByText("1 open comment")).toBeTruthy();

  fireEvent.click(card("Hull").getByRole("link", { name: "Hull" }));
  const comments = within(await page.findByRole("region", { name: "Comments" }));
  fireEvent.click(await comments.findByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(comments.queryByText("Bitte prüfen")).toBeNull());

  // Zurück in die Liste: Sie war im Cache und ist durch den Kommentar veraltet.
  router.history.back();
  await waitFor(() => expect(cards()).toEqual(["Hull"]));
  await waitFor(() => expect(card("Hull").queryByText(/open comment/)).toBeNull());
});
