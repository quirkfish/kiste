import type { AssetRun } from "@kiste/api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CastEntry } from "@/lib/cast";
import { HOLD_MS } from "@/lib/held-actions";
import { candidate } from "./test-candidates";
import {
  type Call,
  castEntry,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  scrollToEnd,
  version,
} from "./test-utils";

// jsdom plays nothing: the "Play" buttons pause their `<audio>` on unmount, which stays silent here.
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// The project page is the cast (ADR 0025, section 1): every asset once, by state.
const SPACE = project("starfield", { name: "Starfield" });
const SYNCED = "2026-11-28T08:00:00.000Z";

const inGame = (path: string, version = 1, morePaths = 0) => ({
  state: "in_game" as const,
  version,
  path,
  morePaths,
  until: null,
  consumer: "default",
  consumers: 1,
});

// Anchor waits because of a run: the entry in "Questions for you" is the set, not the asset.
const ANCHOR = castEntry("starfield", "Anchor", {
  state: "waiting",
  reasons: ["candidates"],
  waitingRef: "starfield/anchor-run-1",
});
const STYLES = castEntry("starfield", "Styles", {
  kind: "candidate_set",
  state: "waiting",
  reasons: ["candidates"],
  waitingRef: "starfield/styles",
  currentVersion: null,
  status: null,
});
const BOOM = castEntry("starfield", "Boom", {
  state: "new",
  type: "audio",
  currentVersion: 3,
  compareVersion: 2,
  usage: inGame("sfx/boom.wav", 2),
  runs: 3,
});
const HERO = castEntry("starfield", "Hero", {
  state: "in_game",
  status: "approved",
  usage: inGame("sprites/hero.png", 1, 1),
});
const HISS = castEntry("starfield", "Hiss", {
  state: "in_game",
  type: "audio",
  usage: inGame("sfx/hiss.wav"),
});
const OLD = castEntry("starfield", "Old", {
  state: "left_game",
  usage: {
    state: "left_game",
    version: 1,
    path: "sprites/old.png",
    morePaths: 0,
    until: "2026-11-19T10:00:00.000Z",
    consumer: "default",
    consumers: 0,
  },
  deletionSuggested: true,
});
const SKETCH = castEntry("starfield", "Sketch", { status: "rejected" });
const OUTLINE = castEntry("starfield", "Outline", { type: "text", status: "review" });
const ALL = [ANCHOR, STYLES, BOOM, HERO, HISS, OLD, SKETCH, OUTLINE];

function server(items: CastEntry[] = ALL, fields: Partial<FakeState> = {}) {
  return fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { starfield: { items, syncedAt: SYNCED } },
    ...fields,
  });
}

const main = async () => within(await screen.findByRole("main"));
const states = () => within(screen.getByRole("navigation", { name: "States" }));
/** The names of the list rows in order. */
const rowNames = () =>
  [...document.querySelectorAll("main [data-cast-row]")].map((row) =>
    row.getAttribute("data-cast-row"),
  );
const row = (name: string) => {
  const el = document.querySelector(`main [data-cast-row="${name}"]`);
  if (!el) throw new Error(`No row "${name}"`);
  return within(el as HTMLElement);
};
/** Opens a row's "…" menu (by keyboard, which Radix understands in jsdom) and returns it. */
const rowMenu = async (name: string) => {
  fireEvent.keyDown(row(name).getByRole("button", { name: `More for ${name}` }), { key: "Enter" });
  return screen.findByRole("menu");
};
/** The entries of the open menu, with their role. */
const menuItems = (menu: HTMLElement) =>
  [...menu.querySelectorAll("[role^=menuitem]")].map(
    (item) => `${item.getAttribute("role")}: ${item.textContent}`,
  );
/** The accessible names (here: `aria-label`) of elements. */
const names = (elements: HTMLElement[]) => elements.map((el) => el.getAttribute("aria-label"));
const castCalls = (calls: Call[]) =>
  calls.filter((c) => c.route === "GET /projects/starfield/cast");

test('a switch per state with count, plus "All"; the first non-empty one is preselected, only "Waiting for you" is highlighted', async () => {
  server();
  renderApp("/p/starfield");
  await (await main()).findByRole("link", { name: "Anchor" });

  // A switch's name separates state and count.
  expect(names(states().getAllByRole("link"))).toEqual([
    "Waiting for you, 2",
    "New, 1",
    "In game, 2",
    "Left the game, 1",
    "Never in game, 2",
    "All, 8",
  ]);
  expect(
    states()
      .getByRole("link", { name: /Waiting for you/ })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(
    states()
      .getByRole("link", { name: /Waiting for you/ })
      .hasAttribute("data-hot"),
  ).toBe(true);
  expect(states().getByRole("link", { name: /New/ }).hasAttribute("data-hot")).toBe(false);
  expect(rowNames()).toEqual(["Anchor", "Styles"]);
  // Below it the project's inventory strip from the same counts: one cell per asset, hidden from screen readers.
  const strip = document.querySelector("main [data-slot=inventory-strip]");
  expect(strip?.getAttribute("data-cells")).toBe("8");
  expect(strip?.getAttribute("aria-hidden")).toBe("true");
});

test("a state filters and is in the address", async () => {
  const calls = server();
  const router = renderApp("/p/starfield");
  await (await main()).findByRole("link", { name: "Anchor" });

  fireEvent.click(states().getByRole("link", { name: /In game/ }));
  await waitFor(() => expect(rowNames()).toEqual(["Hiss", "Hero"]));
  expect(router.state.location.search).toEqual({ state: "in_game" });
  expect(castCalls(calls).at(-1)?.query.get("state")).toBe("in_game");
  // Groups by in-game folder, alphabetical.
  const groups = [...document.querySelectorAll("main [data-cast-group]")].map((g) =>
    g.getAttribute("data-cast-group"),
  );
  expect(groups).toEqual(["sfx", "sprites"]);
});

test('row: name links to the asset page, in-game path with +n, "confirmed" and "rejected", no Draft or In review mark', async () => {
  server();
  renderApp("/p/starfield?state=all");
  await (await main()).findByRole("link", { name: "Hero" });

  expect(row("Hero").getByRole("link", { name: "Hero" }).getAttribute("href")).toBe(
    "/p/starfield/a/hero",
  );
  expect(row("Hero").getByText("sprites/hero.png")).toBeTruthy();
  expect(row("Hero").getByText("+1")).toBeTruthy();
  expect(row("Hero").getByText("Confirmed")).toBeTruthy();
  expect(row("Sketch").getByText("Not in game")).toBeTruthy();
  expect(row("Sketch").getByText("Rejected")).toBeTruthy();
  expect(row("Outline").queryByText("In review")).toBeNull();
  expect(row("Outline").queryByText("Draft")).toBeNull();
  // The status sentence.
  expect(row("Boom").getByText(/replaces v2/).textContent).toMatch(/replaces v2 · .+ · 3 runs/);
  expect(row("Old").getByText(/in game until/).textContent).toMatch(
    /in game until 11\/19 · deletion suggested/,
  );
});

test("row: the consumer precedes the path when it is not called `default` (ADR 0026); the group stays the folder", async () => {
  const foreign = castEntry("starfield", "Foreign", {
    state: "in_game",
    usage: { ...inGame("sfx/foreign.wav"), consumer: "web-game" },
  });
  server([HISS, foreign]);
  renderApp("/p/starfield?state=in_game");
  await (await main()).findByRole("link", { name: "Foreign" });

  expect(row("Foreign").getByText("web-game · sfx/foreign.wav")).toBeTruthy();
  expect(row("Hiss").getByText("sfx/hiss.wav")).toBeTruthy();
  expect(row("Hiss").queryByText(/default/)).toBeNull();
  const groups = [...document.querySelectorAll("main [data-cast-group]")].map((g) =>
    g.getAttribute("data-cast-group"),
  );
  expect(groups).toEqual(["sfx"]);
});

test("row: `default` next to a second consumer is shown by name (ADR 0026)", async () => {
  const shared = castEntry("starfield", "Shared", {
    state: "in_game",
    usage: { ...inGame("sfx/boom.wav", 1, 1), consumers: 2 },
  });
  server([HISS, shared]);
  renderApp("/p/starfield?state=in_game");
  await (await main()).findByRole("link", { name: "Shared" });

  expect(row("Shared").getByText("default · sfx/boom.wav")).toBeTruthy();
  expect(row("Hiss").queryByText(/default/)).toBeNull();
});

test('"All": groups are the states in ranking order, with folders or types inside', async () => {
  server();
  renderApp("/p/starfield?state=all");
  await (await main()).findByRole("link", { name: "Hero" });

  const headings = (await main()).getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(headings).toEqual(["Waiting for you", "New", "In game", "Left the game", "Never in game"]);
  expect(rowNames()).toEqual([
    "Anchor",
    "Styles",
    "Boom",
    "Hiss",
    "Hero",
    "Old",
    // By type: image before text.
    "Sketch",
    "Outline",
  ]);
});

test("waiting for you: the reason and the way to the question; a waiting set without a target leads to its page", async () => {
  server();
  renderApp("/p/starfield");
  await (await main()).findByRole("link", { name: "Anchor" });

  expect(row("Anchor").getByText("Candidates without a favorite")).toBeTruthy();
  // The run's asset address: the asset page redirects a set to its own page.
  expect(row("Anchor").getByRole("link", { name: "Open the question" }).getAttribute("href")).toBe(
    "/p/starfield/a/anchor-run-1",
  );
  expect(row("Styles").getByRole("link", { name: "Styles" }).getAttribute("href")).toBe(
    "/p/starfield/sets/styles",
  );
  // The way to the question is the row's action: it is not in the part that only appears on hover.
  expect(
    row("Anchor")
      .getByRole("link", { name: "Open the question" })
      .closest("[data-slot=row-actions]"),
  ).toBeNull();
});

test('waiting for you in the grid: the first reason on the card, the way to the question (a set) in the "…" menu', async () => {
  localStorage.clear();
  server([ANCHOR]);
  renderApp("/p/starfield?state=waiting&type=image");
  await (await main()).findByRole("link", { name: "Anchor" });
  const layout = within(screen.getByRole("radiogroup", { name: "View" }));
  expect(layout.getByRole("radio", { name: "Grid" }).getAttribute("aria-checked")).toBe("true");

  expect(row("Anchor").getByText("Candidates without a favorite")).toBeTruthy();
  expect(row("Anchor").queryByRole("link", { name: "Open the question" })).toBeNull();
  const menu = await rowMenu("Anchor");
  const question = within(menu).getByRole("menuitem", { name: "Open the question" });
  // The run's asset address: the asset page redirects a set to its own page.
  expect(question.getAttribute("href")).toBe("/p/starfield/a/anchor-run-1");
  expect(menuItems(menu)[0]).toBe("menuitem: Open the question");
});

test('without a sync: "Inventory" instead of the game states, and a hint with kiste init and kiste sync', async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { starfield: { items: [SKETCH, OUTLINE], syncedAt: null } },
  });
  renderApp("/p/starfield");
  const page = await main();
  await page.findByRole("link", { name: "Sketch" });

  expect(names(states().getAllByRole("link"))).toEqual([
    "Waiting for you, 0",
    "New, 0",
    "Inventory, 2",
    "All, 2",
  ]);
  expect(
    states()
      .getByRole("link", { name: /Inventory/ })
      .getAttribute("aria-current"),
  ).toBe("page");
  const hint = await page.findByRole("note");
  expect(hint.textContent).toContain("kiste init");
  expect(hint.textContent).toContain("kiste sync");
  expect(page.queryByText(/Synced with the game/)).toBeNull();
  // Without a sync Kiste does not know what is in game: no "not in game" on the row (ADR 0025, addendum).
  expect(page.queryByText("Not in game")).toBeNull();
});

test('without a sync: "Set up" expands kiste init and kiste sync; "Hide" stays hidden after reload, per user and project', async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { starfield: { items: [SKETCH], syncedAt: null } },
  });
  try {
    renderApp("/p/starfield");
    const page = await main();
    const hint = await page.findByRole("note", { name: "Not synced with the game yet" });
    const setup = within(hint).getByRole("button", { name: "Set up" });
    // What "Set up" expands is the paragraph with the commands (`aria-controls`).
    const details = document.getElementById(setup.getAttribute("aria-controls") ?? "");
    expect(setup.getAttribute("aria-expanded")).toBe("false");
    expect(details?.hidden).toBe(true);
    fireEvent.click(setup);
    expect(setup.getAttribute("aria-expanded")).toBe("true");
    expect(details?.hidden).toBe(false);
    expect(details?.textContent).toContain("kiste init");
    expect(details?.textContent).toContain("kiste sync");

    fireEvent.click(within(hint).getByRole("button", { name: "Hide" }));
    expect(page.queryByRole("note")).toBeNull();
    cleanup();

    renderApp("/p/starfield");
    const again = await main();
    await again.findByRole("link", { name: "Sketch" });
    expect(again.queryByRole("note")).toBeNull();
    // Without storage (private window) the hint is back, and the page renders.
    cleanup();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    renderApp("/p/starfield");
    expect(await (await main()).findByRole("note")).toBeTruthy();
  } finally {
    localStorage.clear();
  }
});

test('switching projects: "Hide" applies only to the project where it was clicked, and the search term does not stay', async () => {
  const MOON = project("moon-base", { name: "Moon Base" });
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    cast: {
      starfield: { items: [SKETCH], syncedAt: null },
      "moon-base": { items: [castEntry("moon-base", "Brief")], syncedAt: null },
    },
  });
  try {
    // Both projects are cached: the switch loads nothing and would keep a mounted component mounted.
    const router = renderApp("/p/moon-base");
    await (await main()).findByRole("link", { name: "Brief" });
    await act(() => router.navigate({ to: "/p/$project", params: { project: "starfield" } }));
    const page = await main();
    await page.findByRole("link", { name: "Sketch" });
    fireEvent.click(within(await page.findByRole("note")).getByRole("button", { name: "Hide" }));
    expect(page.queryByRole("note")).toBeNull();
    fireEvent.change(page.getByRole("searchbox", { name: "Search the library in Starfield" }), {
      target: { value: "sketch" },
    });

    await act(() => router.navigate({ to: "/p/$project", params: { project: "moon-base" } }));
    await (await main()).findByRole("link", { name: "Brief" });
    expect(await (await main()).findByRole("note")).toBeTruthy();
    const field = screen.getByRole("searchbox", {
      name: "Search the library in Moon Base",
    }) as HTMLInputElement;
    expect(field.value).toBe("");
  } finally {
    localStorage.clear();
  }
});

test("a type without assets: its own empty text and no empty strip", async () => {
  server();
  renderApp("/p/starfield?type=video");
  const page = await main();
  expect(await page.findByText("No assets of type “Video” in this project")).toBeTruthy();
  expect(document.querySelector("main [data-slot=inventory-strip]")).toBeNull();
  expect(page.queryByText("Nothing in this state right now.")).toBeNull();
});

test('the type is a toggle: it filters counts and list and is in the address; "All" clears it', async () => {
  const calls = server();
  const router = renderApp("/p/starfield");
  await (await main()).findByRole("link", { name: "Anchor" });
  const types = within(screen.getByRole("radiogroup", { name: "Type" }));
  expect(types.getByRole("radio", { name: "All" }).getAttribute("aria-checked")).toBe("true");

  fireEvent.click(types.getByRole("radio", { name: "Audio" }));
  await waitFor(() => expect(rowNames()).toEqual(["Boom"]));
  expect(router.state.location.search).toEqual({ type: "audio" });
  expect(castCalls(calls).at(-1)?.query.get("type")).toBe("audio");
  expect(types.getByRole("radio", { name: "Audio" }).getAttribute("aria-checked")).toBe("true");

  fireEvent.click(types.getByRole("radio", { name: "All" }));
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  await waitFor(() => expect(rowNames()).toEqual(["Anchor", "Styles"]));
});

test("header: sync; the search field jumps with ↵ into the library with project filter and term; the sidebar links the project", async () => {
  server();
  const router = renderApp("/p/starfield");
  const page = await main();
  await page.findByRole("link", { name: "Anchor" });

  expect(page.getByText(/Synced with the game: /)).toBeTruthy();
  const field = page.getByRole("searchbox", { name: "Search the library in Starfield" });
  fireEvent.change(field, { target: { value: " boom " } });
  fireEvent.submit(field);
  await waitFor(() => expect(router.state.location.pathname).toBe("/bibliothek"));
  expect(router.state.location.search).toEqual({ project: "starfield", q: "boom" });
  const sidebar = within(screen.getByRole("navigation", { name: "Projects" }));
  expect(sidebar.getByRole("link", { name: /^Starfield/ }).getAttribute("href")).toBe(
    "/p/starfield",
  );
});

test("expanding (?open=): versions with the one in game, the run's candidates, note, runs", async () => {
  const run: AssetRun = {
    id: "set-boom-3",
    ref: "starfield/boom-run-3",
    projectSlug: "starfield",
    slug: "boom-run-3",
    name: "Boom, run 3",
    createdAt: SYNCED,
    candidates: 2,
    favorite: 1,
    pick: 1,
    decision: null,
    raw: false,
    current: true,
    url: "http://localhost:3000/p/starfield/sets/boom-run-3",
  };
  const boom = {
    ...BOOM,
    note: `Shorter explosion. ${"Long reasoning. ".repeat(20)}`,
    currentRun: {
      id: run.id,
      ref: run.ref,
      name: run.name,
      candidates: 2,
      favorite: 1,
      pick: 1,
      decision: null,
      raw: false,
      note: "",
    },
  };
  const audio = (assetId: string, n: number) =>
    version(assetId, n, {
      files: [
        { path: `boom${n}.wav`, sha256: "a".repeat(64), role: "main", size: 10, mime: "audio/wav" },
      ],
    });
  const setHit = hit("starfield", "Boom, run 3", { id: run.id, kind: "candidate_set" });
  server([boom], {
    assets: [setHit, hit("starfield", "Boom", { type: "audio", currentVersion: 3 })],
    versions: {
      [BOOM.assetId]: [1, 2, 3].map((n) => audio(BOOM.assetId, n)),
      [run.id]: [candidate(run.id, 1), candidate(run.id, 2)],
    },
    runs: { [BOOM.assetId]: [run] },
  });
  const router = renderApp("/p/starfield");
  await (await main()).findByRole("link", { name: "Boom" });

  fireEvent.click(within(await rowMenu("Boom")).getByRole("menuitemcheckbox", { name: "History" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ open: "boom" }));
  const details = within(await screen.findByRole("region", { name: "History of Boom" }));
  // Versions, audio playable, the mark on the version in game (v2).
  expect(await details.findByRole("button", { name: "Play Boom v3" })).toBeTruthy();
  const v2 = details.getByRole("button", { name: "Play Boom v2" }).closest("li");
  expect(v2?.textContent).toContain("In game");
  // The run's candidates, the favorite marked.
  expect(await details.findByRole("link", { name: /#1/ })).toBeTruthy();
  expect(details.getByRole("link", { name: /#1/ }).textContent).toContain("Favorite");
  // The note shortened, expandable.
  fireEvent.click(details.getByRole("button", { name: "Show more" }));
  expect(details.getByRole("button", { name: "Show less" })).toBeTruthy();
  // Runs with links to their pages.
  expect(details.getByRole("link", { name: "Boom, run 3" }).getAttribute("href")).toBe(
    "/p/starfield/sets/boom-run-3",
  );
});

test("paging: further pages are added on scroll and merge into the groups", async () => {
  const many = Array.from({ length: 60 }, (_, i) =>
    castEntry("starfield", `Thing ${String(i).padStart(2, "0")}`, {
      state: "in_game",
      usage: inGame(i % 2 ? "b/x.png" : "a/x.png"),
    }),
  );
  server(many);
  renderApp("/p/starfield");
  await (await main()).findByRole("link", { name: "Thing 00" });
  expect(rowNames()).toHaveLength(50);

  scrollToEnd();
  await waitFor(() => expect(rowNames()).toHaveLength(60));
  const groups = [...document.querySelectorAll("main [data-cast-group]")].map((g) =>
    g.getAttribute("data-cast-group"),
  );
  expect(groups).toEqual(["a", "b"]);
});

test("empty state and error with retry", async () => {
  const state = {
    loggedIn: true,
    projects: [SPACE],
    failing: ["GET /projects/starfield/cast"],
  };
  fakeServer(state);
  renderApp("/p/starfield");
  const page = await main();
  const alert = await page.findByRole("alert", {}, { timeout: 5000 });

  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await page.findByText("No assets in this project yet")).toBeTruthy();
}, 15_000);

test("without a sync a game state in the address counts as none: the first non-empty one is active", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { starfield: { items: [SKETCH, OUTLINE], syncedAt: null } },
  });
  renderApp("/p/starfield?state=in_game");
  await (await main()).findByRole("link", { name: "Sketch" });
  expect(states().getByRole("link", { name: "Inventory, 2" }).getAttribute("aria-current")).toBe(
    "page",
  );
});

test("expanding an image: the run's candidates as previews with number and favorite; versions with error and retry", async () => {
  const state = {
    failing: [`GET /assets/${HERO.assetId}/versions`],
  };
  const hero = {
    ...HERO,
    currentRun: {
      id: "set-hero",
      ref: "starfield/hero-run",
      name: "Hero, run",
      candidates: 2,
      favorite: 2,
      pick: 2,
      decision: null,
      raw: false,
      note: "",
    },
  };
  server([hero], {
    ...state,
    assets: [
      hit("starfield", "Hero"),
      hit("starfield", "Hero, run", { id: "set-hero", kind: "candidate_set" }),
    ],
    versions: {
      [HERO.assetId]: [version(HERO.assetId, 1)],
      "set-hero": [candidate("set-hero", 1), candidate("set-hero", 2)],
    },
  });
  renderApp("/p/starfield?state=in_game&open=hero");
  const details = within(await screen.findByRole("region", { name: "History of Hero" }));

  const candidates = within(
    await details.findByRole("region", { name: "Candidates from Hero, run" }),
  );
  const links = await candidates.findAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual(["#1", "#2Favorite"]);
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/p/starfield/sets/hero-run?c=1",
    "/p/starfield/sets/hero-run?c=2",
  ]);
  expect(links.every((link) => link.querySelector("img"))).toBe(true);

  // The versions fail: message with "Try again", then the list.
  const versions = within(details.getByRole("region", { name: "Versions" }));
  const alert = await versions.findByRole("alert", {}, { timeout: 5000 });
  state.failing.length = 0;
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await versions.findByRole("link", { name: "v1" })).toBeTruthy();
}, 15_000);

// "Seen all" (ADR 0025, section 2): one click for "New", held for 5 s, counts in the sidebar and on the
// start page.
const ASOF = "2026-01-01T00:00:00.000Z";
const seenCalls = (calls: Call[]) =>
  calls.filter((c) => c.route === "PUT /projects/starfield/seen");
const heldNotices = () =>
  [...document.querySelectorAll<HTMLElement>("[data-slot=held-notice]")].map((n) => ({
    state: n.dataset.state,
    text: n.textContent,
  }));
const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
const elapse = (ms = HOLD_MS) => act(() => vi.advanceTimersByTimeAsync(ms));
const sidebarProject = () =>
  within(screen.getByRole("navigation", { name: "Projects" })).getByRole("link", {
    name: /^Starfield/,
  });

afterEach(() => {
  vi.useRealTimers();
});

test("seen all: the button names the count of the whole project, even with a type filter; after 5 s the mark goes out with asOf, New is empty, the sidebar has no count", async () => {
  fakeTimers();
  const calls = server([
    ANCHOR,
    BOOM,
    castEntry("starfield", "Hiss2", { state: "new", type: "audio" }),
    HERO,
  ]);
  renderApp("/p/starfield?type=image");
  const button = await screen.findByRole("button", { name: "Mark 2 in the project as seen" });
  // The "Image" type filter applies to the switches (Boom is audio), not to the button.
  expect(states().getByRole("link", { name: /^New, 0/ })).toBeTruthy();
  expect(sidebarProject().textContent).toMatch(/2 new$/);

  fireEvent.click(button);
  expect(heldNotices()).toEqual([{ state: "held", text: "Marked as seen · StarfieldUndo" }]);
  expect(screen.queryByRole("button", { name: /as seen$/ })).toBeNull();
  expect(sidebarProject().textContent).not.toMatch(/new$/);
  expect(seenCalls(calls)).toEqual([]);

  await elapse();
  await waitFor(() => expect(seenCalls(calls).map((c) => c.body)).toEqual([{ until: ASOF }]));
  // The cast and the counts are reloaded afterwards; that ends the notice.
  await waitFor(() => expect(heldNotices()).toEqual([]));
  expect(screen.queryByRole("button", { name: /as seen$/ })).toBeNull();
  expect(sidebarProject().textContent).not.toMatch(/new$/);
  expect(calls.filter((c) => c.route === "GET /cast/counts").length).toBeGreaterThan(1);
});

test("seen all: undo within 5 s leaves everything as it was; the server hears nothing", async () => {
  fakeTimers();
  const calls = server([ANCHOR, BOOM, HERO]);
  renderApp("/p/starfield?state=new");
  fireEvent.click(await screen.findByRole("button", { name: "Mark 1 in the project as seen" }));
  await waitFor(() => expect(rowNames()).toEqual([]));
  expect(states().getByRole("link", { name: /^New, 0/ })).toBeTruthy();

  await elapse(HOLD_MS - 1000);
  const notice = document.querySelector("[data-slot=held-notice]") as HTMLElement;
  fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(rowNames()).toEqual(["Boom"]));
  expect(states().getByRole("link", { name: /^New, 1/ })).toBeTruthy();
  expect(sidebarProject().textContent).toMatch(/1 new$/);
  expect(screen.getByRole("button", { name: "Mark 1 in the project as seen" })).toBeTruthy();
  await elapse(HOLD_MS * 2);
  expect(seenCalls(calls)).toEqual([]);
});

test('seen all: what was new shows in its game state meanwhile; the view stays on "New" and undo restores it', async () => {
  fakeTimers();
  server([BOOM, HERO, SKETCH]);
  const router = renderApp("/p/starfield");
  fireEvent.click(await screen.findByRole("button", { name: "Mark 1 in the project as seen" }));
  // "New" stays selected (the address keeps it) and is empty; the count moves to the game state.
  await waitFor(() => expect(router.state.location.search).toMatchObject({ state: "new" }));
  await waitFor(() =>
    expect(names(states().getAllByRole("link"))).toEqual([
      "Waiting for you, 0",
      "New, 0",
      "In game, 2",
      "Left the game, 0",
      "Never in game, 1",
      "All, 3",
    ]),
  );
  expect(rowNames()).toEqual([]);
  expect(screen.getByText("Nothing in this state right now.")).toBeTruthy();

  // "All" shows it under "In game".
  fireEvent.click(states().getByRole("link", { name: /^All/ }));
  await waitFor(() => expect(rowNames()).toEqual(["Boom", "Hero", "Sketch"]));
  expect(document.querySelectorAll("main section > h2")).toHaveLength(2);

  fireEvent.click(states().getByRole("link", { name: /^New/ }));
  const notice = document.querySelector("[data-slot=held-notice]") as HTMLElement;
  fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(rowNames()).toEqual(["Boom"]));
  expect(router.state.location.search).toMatchObject({ state: "new" });
  expect(states().getByRole("link", { name: /^New, 1/ })).toBeTruthy();
});

test('sidebar: the project name and "n new" are separated by a comma', async () => {
  server([BOOM]);
  renderApp("/p/starfield");
  await screen.findByRole("button", { name: "Mark 1 in the project as seen" });
  expect(
    within(screen.getByRole("navigation", { name: "Projects" })).getByRole("link", {
      name: "Starfield, 1 new",
    }),
  ).toBeTruthy();
});

test('sidebar: "n new" per project is `counts.new` from `GET /cast/counts`; the other states and the sync do not change it', async () => {
  const sketchbook = project("sketchbook", { name: "Sketchbook" });
  const entry = (name: string, fields: Partial<CastEntry> = {}) =>
    castEntry("sketchbook", name, fields);
  const calls = server(ALL, {
    projects: [SPACE, sketchbook],
    cast: {
      starfield: { items: ALL, syncedAt: SYNCED },
      sketchbook: {
        items: [
          entry("Waiting", { state: "waiting", reasons: ["mentioned"] }),
          entry("New 1", { state: "new" }),
          entry("New 2", { state: "new" }),
          entry("New 3", { state: "new" }),
          entry("Never 1"),
        ],
        syncedAt: null,
      },
    },
  });
  renderApp("/p/starfield");
  const nav = within(await screen.findByRole("navigation", { name: "Projects" }));
  // Starfield has eight entries in five states, one of them new (Boom).
  expect(await nav.findByRole("link", { name: "Sketchbook, 3 new" })).toBeTruthy();
  expect(nav.getByRole("link", { name: "Starfield, 1 new" })).toBeTruthy();
  // The counts come from the query for all projects, not from each project's cast.
  expect(calls.filter((c) => c.route === "GET /projects/sketchbook/cast")).toEqual([]);
});

test("seen all: no button without anything new", async () => {
  server([ANCHOR, HERO]);
  renderApp("/p/starfield");
  await (await main()).findByRole("link", { name: "Anchor" });
  expect(screen.queryByRole("button", { name: /as seen$/ })).toBeNull();
  expect(sidebarProject().textContent).not.toMatch(/new$/);
});

test('the start page names the projects with new items, each with "Start pass" into the pass', async () => {
  server([ANCHOR, BOOM]);
  renderApp("/");
  const link = await screen.findByRole("link", { name: /^Start pass/ });
  expect(link.getAttribute("href")).toBe("/p/starfield/durchgang");
  expect(link.textContent).toBe("Start pass1");
});

// Verdicts on the row (ADR 0025, section 3): looks good, take, none fits, comment; held for 5 s.
const RUN = {
  id: "set-runner",
  ref: "starfield/runner-run",
  name: "Runner, run",
  candidates: 2,
  favorite: 1,
  pick: 1,
  decision: null,
  raw: false,
  note: "",
};
const FRESH = castEntry("starfield", "Fresh", { state: "new", currentVersion: 2 });
const WITH_RUN = castEntry("starfield", "Runner", {
  state: "new",
  currentVersion: 3,
  currentRun: RUN,
});
const verdictServer = (items: CastEntry[], fields: Partial<FakeState> = {}) =>
  server(items, {
    assets: [
      hit("starfield", "Fresh", { currentVersion: 2 }),
      hit("starfield", "Runner", { currentVersion: 3 }),
      hit("starfield", "Runner, run", { id: "set-runner", kind: "candidate_set" }),
    ],
    versions: {
      [FRESH.assetId]: [version(FRESH.assetId, 1), version(FRESH.assetId, 2)],
      [WITH_RUN.assetId]: [1, 2, 3].map((n) => version(WITH_RUN.assetId, n)),
      "set-runner": [candidate("set-runner", 1), candidate("set-runner", 2)],
    },
    choices: { "set-runner": { favorite: 1, pick: 1 } },
    ...fields,
  });
const verdictCalls = (calls: Call[]) =>
  calls
    .filter((c) => /^(PUT \/candidate-sets|POST \/assets\/[^/]+\/versions)/.test(c.route))
    .map((c) => ({ route: c.route, body: c.body }));
const verdicts = (name: string) =>
  within(row(name).getByRole("group", { name: `Verdict on ${name}` }));

test('looks good without a run: the row leaves "New" at once, after 5 s exactly the shown version is approved', async () => {
  fakeTimers();
  const calls = verdictServer([FRESH, HERO]);
  renderApp("/p/starfield?state=new");
  await (await main()).findByRole("link", { name: "Fresh" });

  fireEvent.click(verdicts("Fresh").getByRole("button", { name: "Looks good" }));
  expect(heldNotices()).toEqual([{ state: "held", text: "Looks good: v2 · FreshUndo" }]);
  await waitFor(() => expect(rowNames()).toEqual([]));
  expect(states().getByRole("link", { name: /^New, 0/ })).toBeTruthy();
  expect(states().getByRole("link", { name: /^Never in game, 1/ })).toBeTruthy();
  expect(verdictCalls(calls)).toEqual([]);

  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      { route: `POST /assets/${FRESH.assetId}/versions/2/status`, body: { status: "approved" } },
    ]),
  );
});

test("without ?state= the first verdict pins the shown state in the address; the view does not jump when something starts waiting afterwards", async () => {
  fakeTimers();
  verdictServer([FRESH, HERO]);
  const router = renderApp("/p/starfield");
  await (await main()).findByRole("link", { name: "Fresh" });
  expect(router.state.location.search).toEqual({});
  fireEvent.click(verdicts("Fresh").getByRole("button", { name: "Looks good" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ state: "new" }));
});

test("looks good with an undecided run: decision for the shown pick with the shown version; undo within 5 s leaves the server untouched", async () => {
  fakeTimers();
  const calls = verdictServer([WITH_RUN]);
  renderApp("/p/starfield?state=new");
  await (await main()).findByRole("link", { name: "Runner" });

  fireEvent.click(verdicts("Runner").getByRole("button", { name: "Looks good" }));
  expect(heldNotices()).toEqual([{ state: "held", text: "Looks good: #1 · Runner, runUndo" }]);
  await waitFor(() => expect(rowNames()).toEqual([]));
  await elapse(HOLD_MS - 1000);
  const notice = document.querySelector("[data-slot=held-notice]") as HTMLElement;
  fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(rowNames()).toEqual(["Runner"]));
  await elapse(HOLD_MS * 2);
  expect(verdictCalls(calls)).toEqual([]);

  fireEvent.click(verdicts("Runner").getByRole("button", { name: "Looks good" }));
  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      {
        route: "PUT /candidate-sets/set-runner/decision",
        body: { kind: "picked", number: 1, makeCurrent: false, version: 3 },
      },
    ]),
  );
});

test('looks good with 409 version_changed: the notice says the agent delivered a different version, without "Try again"; the cast reloads', async () => {
  fakeTimers();
  const calls = verdictServer([WITH_RUN], {
    conflicts: { "PUT /candidate-sets/set-runner/decision": "version_changed" },
  });
  renderApp("/p/starfield?state=new");
  await (await main()).findByRole("link", { name: "Runner" });
  fireEvent.click(verdicts("Runner").getByRole("button", { name: "Looks good" }));
  const before = castCalls(calls).length;
  await elapse();
  const notice = await waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-slot=held-notice][data-state=failed]");
    if (!el) throw new Error("no failed notice");
    return within(el);
  });
  expect(notice.getByText(/The agent has delivered a different version/)).toBeTruthy();
  expect(notice.queryByRole("button", { name: "Try again" })).toBeNull();
  // The row is back, the list reloaded.
  await waitFor(() => expect(rowNames()).toEqual(["Runner"]));
  await waitFor(() => expect(castCalls(calls).length).toBeGreaterThan(before));
});

test('none fits without a run rejects the version with a reason, with a run it opens the "None fits" dialog', async () => {
  fakeTimers();
  const calls = verdictServer([FRESH, WITH_RUN]);
  renderApp("/p/starfield?state=new");
  await (await main()).findByRole("link", { name: "Fresh" });

  fireEvent.click(verdicts("Fresh").getByRole("button", { name: "None fits …" }));
  const reject = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  fireEvent.change(reject.getByRole("textbox"), { target: { value: "too dark" } });
  fireEvent.click(reject.getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(verdicts("Runner").getByRole("button", { name: "None fits …" }));
  const none = within(await screen.findByRole("dialog", { name: "None fits" }));
  fireEvent.click(none.getByRole("button", { name: "Style" }));
  fireEvent.click(none.getByRole("button", { name: /^None fits/ }));
  await waitFor(() => expect(rowNames()).toEqual([]));

  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      {
        route: `POST /assets/${FRESH.assetId}/versions/2/status`,
        body: { status: "rejected", reason: "too dark" },
      },
      {
        route: "PUT /candidate-sets/set-runner/decision",
        body: { kind: "none", reasons: ["style"], note: "", version: 3 },
      },
    ]),
  );
});

test("take on a candidate in the expanded row; in other states the verdicts are in the expanded row", async () => {
  fakeTimers();
  const playing = { ...WITH_RUN, state: "in_game" as const, usage: inGame("a/runner.png", 3) };
  const calls = verdictServer([playing]);
  renderApp("/p/starfield?state=in_game&open=runner");
  const details = within(await screen.findByRole("region", { name: "History of Runner" }));
  // The row itself has no verdicts, the expanded part does.
  expect(details.getByRole("group", { name: "Verdict on Runner" })).toBeTruthy();
  expect(row("Runner").getAllByRole("group")).toHaveLength(1);
  // The pick (#1) is current and cannot be taken, #2 can.
  expect(await details.findByRole("button", { name: "Take candidate 2" })).toBeTruthy();
  expect(details.queryByRole("button", { name: "Take candidate 1" })).toBeNull();

  fireEvent.click(details.getByRole("button", { name: "Take candidate 2" }));
  expect(heldNotices()).toEqual([{ state: "held", text: "Taken: #2 · Runner, runUndo" }]);
  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      {
        route: "PUT /candidate-sets/set-runner/decision",
        body: { kind: "picked", number: 2, makeCurrent: true },
      },
    ]),
  );
});

test("where the row stays, it shows the held verdict; a second verdict on the same asset replaces it, even on another target", async () => {
  fakeTimers();
  // The run is already decided: "Looks good" approves the version, "Take" decides the run anew.
  const decided = {
    ...WITH_RUN,
    state: "in_game" as const,
    usage: inGame("a/runner.png", 3),
    currentRun: { ...RUN, decision: "picked" as const },
  };
  const calls = verdictServer([decided]);
  renderApp("/p/starfield?state=in_game&open=runner");
  const details = within(await screen.findByRole("region", { name: "History of Runner" }));
  const group = within(details.getByRole("group", { name: "Verdict on Runner" }));

  fireEvent.click(group.getByRole("button", { name: "Looks good" }));
  expect(group.getByText("Your verdict: Looks good: v3")).toBeTruthy();
  expect(rowNames()).toEqual(["Runner"]);

  fireEvent.click(await details.findByRole("button", { name: "Take candidate 2" }));
  expect(group.getByText("Your verdict: Taken: #2")).toBeTruthy();
  expect(heldNotices()).toEqual([{ state: "held", text: "Taken: #2 · Runner, runUndo" }]);

  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      {
        route: "PUT /candidate-sets/set-runner/decision",
        body: { kind: "picked", number: 2, makeCurrent: true },
      },
    ]),
  );
  await waitFor(() => expect(document.querySelector("[data-slot=held-verdict]")).toBeNull());
});

test('roles: a viewer sees no verdicts, a commenter only "Comment"', async () => {
  verdictServer([FRESH], { projects: [{ ...SPACE, role: "viewer" }], me: { isAdmin: false } });
  renderApp("/p/starfield?state=new");
  await (await main()).findByRole("link", { name: "Fresh" });
  expect(row("Fresh").queryByRole("group")).toBeNull();
  expect(menuItems(await rowMenu("Fresh"))).toEqual(["menuitemcheckbox: History"]);
  cleanup();

  // The commenter has no buttons on the row; "Comment" is in the menu.
  verdictServer([FRESH], { projects: [{ ...SPACE, role: "commenter" }], me: { isAdmin: false } });
  renderApp("/p/starfield?state=new");
  await (await main()).findByRole("link", { name: "Fresh" });
  expect(row("Fresh").queryByRole("group")).toBeNull();
  const menu = await rowMenu("Fresh");
  await waitFor(() =>
    expect(menuItems(menu)).toEqual(["menuitem: Comment", "menuitemcheckbox: History"]),
  );
});

test("comment opens the editor for the current version; after sending, the cast reloads", async () => {
  const calls = verdictServer([FRESH]);
  renderApp("/p/starfield?state=new");
  await (await main()).findByRole("link", { name: "Fresh" });
  fireEvent.click(within(await rowMenu("Fresh")).getByRole("menuitem", { name: "Comment" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Comment on Fresh v2" }));
  fireEvent.change(dialog.getByRole("combobox", { name: "New comment" }), {
    target: { value: "A bit brighter, please" },
  });
  const before = castCalls(calls).length;
  fireEvent.click(dialog.getByRole("button", { name: "Comment" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls.find((c) => c.route === `POST /assets/${FRESH.assetId}/comments`)?.body).toEqual({
    body: "A bit brighter, please",
    version: 2,
  });
  await waitFor(() => expect(castCalls(calls).length).toBeGreaterThan(before));
});

test("a reported fix has the verdicts on the row, candidates without a favorite only the way to the question", async () => {
  server([
    { ...FRESH, state: "waiting", reasons: ["fix_reported"], waitingRef: "starfield/fresh" },
    ANCHOR,
  ]);
  renderApp("/p/starfield");
  await (await main()).findByRole("link", { name: "Fresh" });
  expect(verdicts("Fresh").getByRole("button", { name: "Looks good" })).toBeTruthy();
  expect(row("Anchor").queryByRole("group")).toBeNull();
  expect(row("Anchor").getByRole("link", { name: "Open the question" })).toBeTruthy();
});

test('one action per row: in "New" looks good and none fits on the row, comment, needed for … and history in the menu; no verdicts on the row in other states', async () => {
  const never = {
    ...FRESH,
    slug: "old-fresh",
    name: "Idle",
    assetId: "idle",
    state: "never" as const,
  };
  verdictServer([FRESH, never]);
  renderApp("/p/starfield?state=all");
  await (await main()).findByRole("link", { name: "Idle" });

  expect(
    verdicts("Fresh")
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Looks good", "None fits …"]);
  const menu = await rowMenu("Fresh");
  await waitFor(() =>
    expect(menuItems(menu)).toEqual([
      "menuitem: Comment",
      "menuitem: Needed for …",
      "menuitemcheckbox: History",
    ]),
  );
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  // "Never in game": no verdicts on the row, the menu without comment.
  expect(row("Idle").queryByRole("group")).toBeNull();
  expect(row("Idle").queryByRole("button", { name: "Looks good" })).toBeNull();
  expect(menuItems(await rowMenu("Idle"))).toEqual([
    "menuitem: Needed for …",
    "menuitemcheckbox: History",
  ]);
  // "Needed for …" opens its dialog from the menu.
  fireEvent.click(screen.getByRole("menuitem", { name: "Needed for …" }));
  expect(await screen.findByRole("dialog", { name: "What is “Idle” needed for?" })).toBeTruthy();
});

test("history in the menu expands and collapses the row (?open=)", async () => {
  server([HERO]);
  const router = renderApp("/p/starfield?state=in_game");
  await (await main()).findByRole("link", { name: "Hero" });
  const history = within(await rowMenu("Hero")).getByRole("menuitemcheckbox", {
    name: "History",
  });
  expect(history.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(history);
  await waitFor(() => expect(router.state.location.search).toMatchObject({ open: "hero" }));
  expect(await screen.findByRole("region", { name: "History of Hero" })).toBeTruthy();

  const again = within(await rowMenu("Hero")).getByRole("menuitemcheckbox", { name: "History" });
  expect(again.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(again);
  await waitFor(() => expect(screen.queryByRole("region", { name: "History of Hero" })).toBeNull());
});

test("grid: default for image, 3D and video, otherwise list; the choice applies per type and survives a reload; grid and list show the same entries", async () => {
  localStorage.clear();
  const images = ["One", "Two", "Three"].map((name) =>
    castEntry("starfield", name, { state: "new", currentVersion: 1 }),
  );
  const audio = castEntry("starfield", "Sound", { type: "audio", state: "new", currentVersion: 1 });
  server([...images, audio]);
  renderApp("/p/starfield?state=new&type=image");
  await (await main()).findByRole("link", { name: "One" });
  const layout = () => within(screen.getByRole("radiogroup", { name: "View" }));
  expect(layout().getByRole("radio", { name: "Grid" }).getAttribute("aria-checked")).toBe("true");
  const grid = rowNames();
  expect(grid).toEqual(["One", "Two", "Three"]);
  // The card opens the asset page with one click: the name is the link.
  expect(row("Two").getByRole("link", { name: "Two" }).getAttribute("href")).toBe(
    "/p/starfield/a/two",
  );
  // In the grid too: the verdicts on the card.
  expect(verdicts("One").getByRole("button", { name: "Looks good" })).toBeTruthy();
  expect(verdicts("One").getByRole("button", { name: "None fits …" })).toBeTruthy();

  fireEvent.click(layout().getByRole("radio", { name: "List" }));
  expect(layout().getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
  expect(rowNames()).toEqual(grid);
  expect(localStorage.getItem("kiste.castLayout.image")).toBe("list");
  cleanup();

  // After a reload the choice for images stays; without a type filter the list applies.
  renderApp("/p/starfield?state=new&type=image");
  await (await main()).findByRole("link", { name: "One" });
  expect(layout().getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
  cleanup();
  renderApp("/p/starfield?state=new");
  await (await main()).findByRole("link", { name: "Sound" });
  expect(layout().getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
  localStorage.clear();
});

test("grid without browser storage: the page renders with the default, the choice lasts until reload", async () => {
  // Only the view's storage refuses; language and theme read it too.
  const { getItem, setItem } = Storage.prototype;
  const refused = (key: string) => key.startsWith("kiste.castLayout.");
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
    if (refused(key)) throw new Error("SecurityError");
    return getItem.call(this, key);
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (refused(key)) throw new Error("SecurityError");
    setItem.call(this, key, value);
  });
  server([castEntry("starfield", "One", { type: "video", state: "new", currentVersion: 1 })]);
  renderApp("/p/starfield?state=new&type=video");
  await (await main()).findByRole("link", { name: "One" });
  const layout = within(screen.getByRole("radiogroup", { name: "View" }));
  expect(layout.getByRole("radio", { name: "Grid" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(layout.getByRole("radio", { name: "List" }));
  expect(layout.getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
});

test('"Start pass · n" sticks below the list in the "New" state (besides the one in the header), otherwise only the header one; both with the same name', async () => {
  const dock = () => document.querySelector("[data-slot=pass-dock]");
  server([FRESH, ANCHOR]);
  renderApp("/p/starfield?state=new");
  await (await main()).findByRole("link", { name: "Fresh" });
  // Same target, same name: a screen reader does not read two different links (and no "·").
  const links = screen.getAllByRole("link", { name: "Start pass, 1 new" });
  expect(links).toHaveLength(2);
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/p/starfield/durchgang",
    "/p/starfield/durchgang",
  ]);
  expect(
    within(dock() as HTMLElement).getByRole("link", { name: "Start pass, 1 new" }),
  ).toBeTruthy();
  cleanup();
  server([FRESH, ANCHOR]);
  renderApp("/p/starfield?state=waiting");
  await (await main()).findByRole("link", { name: "Anchor" });
  expect(screen.getAllByRole("link", { name: "Start pass, 1 new" })).toHaveLength(1);
  expect(dock()).toBeNull();
});
