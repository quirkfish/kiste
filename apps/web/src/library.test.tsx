import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readRecent } from "./lib/recent";
import {
  type Call,
  candidate,
  chooseFilter,
  type FakeState,
  fakeServer,
  hit,
  hitNames,
  hitRow,
  libraryFilters,
  project,
  renderApp,
  sortBy,
  type,
  version,
} from "./test-utils";

const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;
const ALEX = { id: "u1", handle: "alex", name: "Alex", kind: "human" } as const;

const SPACE = project("starfield", { name: "Starfield" });
const MOON = project("moon-base", { name: "Moon Base" });

/** Three audio assets: approved with two hits in description and tags, in review with one, rejected. */
const HANGAR = hit("starfield", "Hangar Ambience", {
  type: "audio",
  status: "approved",
  currentVersion: 2,
  description: "A calm ambient pad for the hangar, space atmosphere, loops seamlessly.",
  tags: ["audio/ambient", "calm", "space"],
  highlights: {
    description: "A <mark>calm</mark> ambient pad for the hangar, <mark>space</mark> atmosphere",
    tags: "audio/ambient <mark>calm</mark> <mark>space</mark>",
  },
  matchedTerms: { description: ["calm", "space"], tags: ["calm", "space"] },
  updatedAt: "2026-01-02T00:00:00.000Z",
  creator: COMFY,
  // The game still uses v1, the current one is v2 (ADR 0023).
  usage: { state: "in_game", versions: [1], modified: false },
});
const DRONE = hit("starfield", "Space Drone", {
  type: "audio",
  status: "review",
  description: "Dark drone layer for tension scenes.",
  tags: ["audio/drone", "space"],
  highlights: { name: "<mark>Space</mark> Drone", tags: "audio/drone <mark>space</mark>" },
  matchedTerms: { name: ["space"], tags: ["space"] },
  creator: ALEX,
});
const OLD = hit("moon-base", "Old Pad", {
  type: "audio",
  status: "rejected",
  description: "calm but too loud",
  tags: ["calm"],
});
const ANCHOR = hit("starfield", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  status: null,
  currentVersion: 5,
  description: "calm anchor variants",
  creator: COMFY,
  counts: { total: 5, kept: 0 },
  pick: 4,
});
const ALL = [DRONE, OLD, HANGAR, ANCHOR];

const WAV = {
  path: "hangar.wav",
  sha256: "a".repeat(64),
  role: "main",
  size: 5_000_000,
  mime: "audio/wav",
} as const;

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
});

/** The text of all announcements (`aria-live`) on the page. */
const announced = () =>
  [...document.querySelectorAll("[aria-live]")].map((el) => el.textContent).join("|");
/** Press the key like a person on the page without focus in a field. */
const key = (k: string) => fireEvent.keyDown(document.body, { key: k });
/** The row with the cursor. */
const cursorRow = () =>
  document.querySelector('[role="row"][aria-current]')?.getAttribute("data-hit-id");

const searches = (calls: Call[]) => calls.filter((c) => c.route === "GET /search");
const lastSearch = (calls: Call[]) => Object.fromEntries(searches(calls).at(-1)?.query ?? []);
const main = async () => within(await screen.findByRole("main"));

const server = (assets = ALL) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets,
    versions: {
      set1: [1, 2, 3, 4, 5].map((n) => candidate("set1", n)),
      [HANGAR.id]: [
        version(HANGAR.id, 1),
        version(HANGAR.id, 2, {
          files: [WAV],
          creator: COMFY,
          provenance: { tool: "comfyui" },
        }),
      ],
      [DRONE.id]: [version(DRONE.id, 1, { files: [{ ...WAV, path: "drone.wav" }] })],
    },
  });

// The first test of the file loads the route chunks cold, which can take several seconds on a slow CI runner (see
// assets.test.tsx). Hence a generous timeout; the default 5 s stays for all others.
test("hit list as a table: name with project, description with hits, tags, status with version", async () => {
  server();
  renderApp("/library?q=calm+space&view=list");
  const page = await main();

  const table = await page.findByRole("table", { name: "Hits" });
  // Approved first, then in review; rejected ones are hidden, the set counts like a draft.
  await waitFor(() => expect(hitNames()).toEqual(["Hangar Ambience", "Space Drone", "Anchor Run"]));
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Select", "Preview", "Name and description", "Creator", "Status", "Created"]);

  const hangar = hitRow("Hangar Ambience");
  const link = hangar.getByRole("link", { name: "Hangar Ambience" });
  expect(link.getAttribute("href")).toBe("/p/starfield/a/hangar-ambience");
  expect(hangar.getByRole("link", { name: "Starfield" }).getAttribute("href")).toBe("/p/starfield");
  // Hits as <mark>, in description and tags; the rest stays text.
  expect(hangar.getAllByText(/^(calm|space)$/, { selector: "mark" })).toHaveLength(4);
  expect(hangar.getByText("Matches in description and tags")).toBeTruthy();
  expect(hangar.getByText("Approved")).toBeTruthy();
  expect(hangar.getByText("v2")).toBeTruthy();
  expect(hangar.getByText("Game uses v1")).toBeTruthy();
  expect(hangar.getByText("Audio")).toBeTruthy();
  expect(hangar.getAllByRole("listitem", { name: "" }).map((li) => li.textContent)).toEqual([
    "audio/ambient",
    "calm",
    "space",
  ]);

  expect(hitRow("Space Drone").getByText("Matches in name and tags")).toBeTruthy();
  expect(hitRow("Space Drone").getByText("In review")).toBeTruthy();
}, 30_000);

test("a changed search keeps the rows (set rows too) until the new hits arrive, marked busy instead of a skeleton", async () => {
  const state: FakeState = {
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: ALL,
    versions: { set1: [1, 2, 3, 4, 5].map((n) => candidate("set1", n)) },
  };
  fakeServer(state);
  const router = renderApp("/library?view=list");
  await waitFor(() => expect(hitNames()).toContain("Anchor Run"));
  const busy = () => document.querySelector("[aria-busy=true]");
  expect(busy()).toBeNull();

  let release = () => {};
  state.blocked = {
    "GET /search": new Promise<void>((resolve) => {
      release = resolve;
    }),
  };
  await router.navigate({ to: "/library", search: { view: "list", q: "anchor" } });
  // While the new search loads, the old rows stay (no flicker to a skeleton and back) and the list is marked busy.
  await waitFor(() => expect(busy()).toBeTruthy());
  expect(hitNames()).toContain("Anchor Run");
  expect(hitNames()).toContain("Space Drone");

  release();
  await waitFor(() => expect(busy()).toBeNull());
});

test('candidate set in the list: "Candidate set" mark, number of candidates, no status, link to the contact sheet', async () => {
  server();
  renderApp("/library");
  await waitFor(() => expect(hitNames()).toContain("Anchor Run"));

  const set = hitRow("Anchor Run");
  expect(set.getByRole("link", { name: "Anchor Run" }).getAttribute("href")).toBe(
    "/p/starfield/sets/anchor-run",
  );
  expect(set.getByText("Candidate set")).toBeTruthy();
  expect(set.getByText("5 candidates")).toBeTruthy();
  for (const status of ["Draft", "In review", "Approved", "Rejected"]) {
    expect(set.queryByText(status)).toBeNull();
  }
});

test("creator and pick come from the hit: shape by user kind, no request per set", async () => {
  const unknown = hit("starfield", "Token Pad", { type: "audio" }); // without a creator (admin token)
  // A set a human has decided on.
  const decided = hit("starfield", "Wing Run", {
    id: "set2",
    kind: "candidate_set",
    status: null,
    currentVersion: 3,
    counts: { total: 3, kept: 0 },
    pick: 2,
    decision: "picked",
  });
  const calls = server([HANGAR, DRONE, ANCHOR, unknown, decided]);
  renderApp("/library?view=list");
  await waitFor(() => expect(hitNames()).toHaveLength(5));

  // Agent: rounded square with a robot icon and name; the kind is also there for screen readers.
  const agent = hitRow("Hangar Ambience").getByRole("img", { name: "Agent" });
  expect(hitRow("Hangar Ambience").getByText("ComfyUI Bot")).toBeTruthy();
  expect(agent.className).toContain("rounded-[5px]");
  expect(agent.className).not.toContain("rounded-full");
  expect(agent.querySelector("svg")).not.toBeNull();
  // Human: circle with the initial.
  const human = hitRow("Space Drone").getByRole("img", { name: "Person" });
  expect(hitRow("Space Drone").getByText("Alex")).toBeTruthy();
  expect(human.className).toContain("rounded-full");
  expect(human.textContent).toBe("A");
  // A set has the creator of its first candidate and the pick (ADR 0020); marks no longer count. Without a
  // decision the pick is the agent's favorite; it is only called "Picked" afterwards (ADR 0021).
  expect(hitRow("Anchor Run").getByRole("img", { name: "Agent" })).toBeTruthy();
  expect(hitRow("Anchor Run").getByText("Agent's favorite: #4")).toBeTruthy();
  expect(hitRow("Anchor Run").queryByText(/Picked/)).toBeNull();
  expect(hitRow("Anchor Run").queryByText(/favorited/)).toBeNull();
  expect(hitRow("Wing Run").getByText("Picked: #2")).toBeTruthy();
  expect(hitRow("Wing Run").queryByText(/favorite/)).toBeNull();
  // Without a creator there is no mark.
  expect(hitRow("Token Pad").queryByRole("img")).toBeNull();
  // None of this needs a request per row.
  expect(calls.filter((c) => c.route.includes("/candidate-sets/"))).toEqual([]);
  expect(calls.filter((c) => c.route.startsWith("GET /assets/"))).toEqual([]);
});

test("any-word search: one word is enough, approved first; the defaults are not in the address", async () => {
  const calls = server();
  const router = renderApp("/library");
  const page = await main();
  await waitFor(() => expect(hitNames()).toEqual(["Space Drone", "Hangar Ambience", "Anchor Run"]));

  type("Search text", "calm space ambience");
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "calm space ambience" }));
  // Hangar Ambience matches three words, Space Drone one: relevance decides, not status.
  await waitFor(() => expect(hitNames()).toEqual(["Hangar Ambience", "Space Drone", "Anchor Run"]));
  expect(lastSearch(calls)).toEqual({
    q: "calm space ambience",
    match: "any",
    sort: "relevance",
    kind: "any",
    limit: "48",
  });
  expect(page.getByRole("button", { name: "Sort by: Relevance" })).toBeTruthy();

  // Keywords instead of sentences: the hint is attached to the search field.
  const field = page.getByRole("searchbox", { name: "Search text" });
  const hint = document.getElementById(field.getAttribute("aria-describedby") ?? "");
  expect(hint?.textContent).toBe(
    "Keywords work better than sentences: filler words count as words too.",
  );

  // "All words" requires each: only the one asset with all three remains.
  fireEvent.click((await libraryFilters()).getByRole("checkbox", { name: "All words must match" }));
  await waitFor(() => expect(hitNames()).toEqual(["Hangar Ambience"]));
  expect(router.state.location.search).toEqual({ q: "calm space ambience", match: "all" });
  expect(lastSearch(calls).match).toBe("all");
  // With one word there is no choice; it stays, though, in case a second word follows.
  type("Search text", "calm");
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "calm", match: "all" }));
  expect(screen.queryByRole("checkbox", { name: "All words must match" })).toBeNull();
});

test('rejected hits are hidden, with a hint; the "Rejected" status and the toggle show them', async () => {
  const calls = server();
  const router = renderApp("/library");
  const page = await main();
  await waitFor(() => expect(hitNames()).not.toContain("Old Pad"));
  const hide = (await libraryFilters()).getByRole("checkbox", {
    name: "Hide rejected",
  }) as HTMLInputElement;
  expect(hide.checked).toBe(true);
  expect(page.getByText("1 rejected hit hidden")).toBeTruthy();
  // The number above the list; the group heading has its own.
  expect(page.getByText("3 hits", { selector: "[aria-live] span" })).toBeTruthy();
  expect(page.getByText("1 approved")).toBeTruthy();

  // The UI does the hiding: the server gets nothing of it.
  fireEvent.click(hide);
  await waitFor(() => expect(hitNames()).toContain("Old Pad"));
  expect(router.state.location.search).toEqual({ withRejected: true });
  expect(Object.keys(lastSearch(calls))).not.toContain("withRejected");
  expect(hitRow("Old Pad").getByText("Rejected")).toBeTruthy();
  expect(page.queryByText(/hidden/)).toBeNull();
  expect(screen.getByText("Hide rejected", { selector: "label span" })).toBeTruthy();
  // The deviation from the default shows as a chip.
  expect(page.getByRole("button", { name: "Remove filter Rejected shown" })).toBeTruthy();

  // Hide again, then the "Show" hint and the "Rejected" filter.
  fireEvent.click(hide);
  await waitFor(() => expect(hitNames()).not.toContain("Old Pad"));
  fireEvent.click(page.getByRole("button", { name: "Show rejected hits" }));
  await waitFor(() => expect(hitNames()).toContain("Old Pad"));
  expect(router.state.location.search).toEqual({ withRejected: true });
  await chooseFilter("Status", "Rejected");
  await waitFor(() => expect(hitNames()).toEqual(["Old Pad"]));
  fireEvent.click(hide); // hide again …
  await waitFor(() => expect(router.state.location.search).toEqual({ status: "rejected" }));
  expect(hitNames()).toEqual(["Old Pad"]); // … but whoever asks for "Rejected" gets them
});

test("facets: project, type and sort are in the address and go to the server", async () => {
  const calls = server();
  const router = renderApp("/library");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));

  const project = (await libraryFilters()).getByLabelText("Project") as HTMLSelectElement;
  expect([...project.options].map((o) => o.textContent)).toEqual([
    "All projects",
    "Moon Base",
    "Starfield",
  ]);
  fireEvent.change(project, { target: { value: "starfield" } });
  await waitFor(() => expect(router.state.location.search).toEqual({ project: "starfield" }));
  expect(lastSearch(calls).project).toBe("starfield");

  await chooseFilter("Type", "Audio");
  await waitFor(() => expect(hitNames()).toEqual(["Space Drone", "Hangar Ambience"]));
  // The button counts the filters; the project shows as a chip with its name but does not count.
  expect(screen.getByRole("button", { name: "Filters (1)" })).toBeTruthy();
  expect(page.getByRole("button", { name: "Remove filter Project: Starfield" })).toBeTruthy();
  expect(page.getByRole("button", { name: "Remove filter Type: Audio" })).toBeTruthy();
  expect(router.state.location.search).toEqual({ project: "starfield", type: "audio" });
  // The project is a facet, not a filter: it does not count, "Reset filters" leaves it.
  fireEvent.click(page.getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ project: "starfield" }));

  fireEvent.keyDown(page.getByRole("button", { name: "Sort by: Newest first" }), { key: "Enter" });
  const sorts = await screen.findAllByRole("menuitemradio");
  expect(sorts.map((o) => o.textContent)).toEqual([
    "Relevance",
    "Newest first",
    "Newest version first",
    "Latest activity",
    "Name (A–Z)",
    "Approved first",
  ]);
  // Relevance needs a search term.
  expect(sorts[0]?.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Approved first" }));
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "starfield", sort: "approved" }),
  );
  await waitFor(() => expect(hitNames()).toEqual(["Hangar Ambience", "Space Drone", "Anchor Run"]));
});

test('"Filters (1)" with "all words": "Reset filters" shows and clears it, the search term stays', async () => {
  server();
  const router = renderApp("/library?q=space+drone&match=all");
  const page = await main();
  expect(await screen.findByRole("button", { name: "Filters (1)" })).toBeTruthy();
  fireEvent.click(page.getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "space drone" }));
  expect(screen.getByRole("button", { name: "Filters" })).toBeTruthy();
  expect(page.queryByRole("button", { name: "Reset filters" })).toBeNull();
});

test("selection: bar with count and names, copy references, download only for one asset, announcement", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  server();
  renderApp("/library");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  expect(page.queryByRole("region", { name: "Selection" })).toBeNull();

  fireEvent.click(page.getByRole("checkbox", { name: "Select Hangar Ambience" }));
  const bar = within(await page.findByRole("region", { name: "Selection" }));
  expect(bar.getByText("1 selected")).toBeTruthy();
  expect(bar.getByText("Hangar Ambience")).toBeTruthy();
  expect(announced()).toContain("1 selected: Hangar Ambience");
  // One asset: download is a link to the main file of the current version.
  const download = await bar.findByRole("link", { name: "Download" });
  expect(download.getAttribute("href")).toBe(
    `/api/v1/assets/${HANGAR.id}/versions/2/files/hangar.wav`,
  );
  expect(download.hasAttribute("download")).toBe(true);

  fireEvent.click(page.getByRole("checkbox", { name: "Select Space Drone" }));
  expect(bar.getByText("2 selected")).toBeTruthy();
  expect(bar.getByText("Hangar Ambience, Space Drone")).toBeTruthy();
  expect(announced()).toContain("2 selected: Hangar Ambience, Space Drone");
  // With several there is no download, but the hint says why.
  expect(bar.queryByRole("link", { name: "Download" })).toBeNull();
  const disabled = bar.getByRole("button", { name: "Download" });
  expect(disabled.getAttribute("aria-disabled")).toBe("true");
  expect(disabled.getAttribute("title")).toBe("Download works for one asset at a time");

  // One line per entry, in selection order.
  fireEvent.click(bar.getByRole("button", { name: "Copy reference" }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("starfield/hangar-ambience\nstarfield/space-drone"),
  );

  // The selection survives a new search: the references stay valid even when the hit is no longer shown.
  type("Search text", "anchor");
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Run"]));
  expect(bar.getByText("2 selected")).toBeTruthy();
  expect(
    (page.getByRole("checkbox", { name: "Select Anchor Run" }) as HTMLInputElement).checked,
  ).toBe(false);

  fireEvent.click(bar.getByRole("button", { name: "Clear selection" }));
  expect(page.queryByRole("region", { name: "Selection" })).toBeNull();
  expect(announced()).toContain("Nothing selected");
});

test("keyboard: j and k move the cursor, x selects, space shows the preview, Enter opens, Esc closes", async () => {
  server();
  const router = renderApp("/library?view=list");
  const page = await main();
  await waitFor(() => expect(hitNames()).toEqual(["Space Drone", "Hangar Ambience", "Anchor Run"]));

  // Without a choice the first hit is the cursor: the space bar works right away.
  expect(cursorRow()).toBe(DRONE.id);
  key("j");
  expect(cursorRow()).toBe(HANGAR.id);
  expect(announced()).toContain("Hangar Ambience, 2 of 3");
  key("j");
  key("j"); // it stays at the end
  expect(cursorRow()).toBe(ANCHOR.id);
  key("k");
  expect(cursorRow()).toBe(HANGAR.id);

  key("x");
  expect(
    (page.getByRole("checkbox", { name: "Select Hangar Ambience" }) as HTMLInputElement).checked,
  ).toBe(true);
  expect(announced()).toContain("1 selected: Hangar Ambience");
  key("x");
  expect(page.queryByRole("region", { name: "Selection" })).toBeNull();

  // The preview follows the cursor and closes with Esc; the space bar opens and closes it.
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();
  key(" ");
  const preview = within(await page.findByRole("complementary", { name: "Preview" }));
  expect(preview.getByRole("heading", { name: "Hangar Ambience" })).toBeTruthy();
  key("j");
  expect(await preview.findByRole("heading", { name: "Anchor Run" })).toBeTruthy();
  // The same panel, not rebuilt: focus inside it would otherwise be lost.
  expect(page.getByRole("complementary", { name: "Preview" })).toBe(
    preview.getByRole("heading", { name: "Anchor Run" }).closest("aside"),
  );
  key("Escape");
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();
  key(" ");
  await page.findByRole("complementary", { name: "Preview" });
  key(" ");
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();

  // Enter opens the hit at the cursor: a set leads to the contact sheet.
  key("Enter");
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/starfield/sets/anchor-run"));
});

test("keyboard: in the search field ↓ leads to the hits, keys in the field belong to it", async () => {
  server();
  renderApp("/library?view=list");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));

  const field = page.getByRole("searchbox", { name: "Search text" });
  field.focus();
  // In the field `j`, `x` and space are text, not shortcuts.
  fireEvent.keyDown(field, { key: "j" });
  fireEvent.keyDown(field, { key: " " });
  expect(cursorRow()).toBe(DRONE.id);
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();

  fireEvent.keyDown(field, { key: "ArrowDown" });
  expect(document.activeElement?.getAttribute("data-hit-name")).toBe("Space Drone");
  // Focus in the list makes the row the cursor, and `j` moves it along.
  fireEvent.keyDown(document.activeElement as Element, { key: "j" });
  expect(cursorRow()).toBe(HANGAR.id);
  expect(document.activeElement?.getAttribute("data-hit-name")).toBe("Hangar Ambience");
});

test("image preview: details, reference, open and download; the button opens it with focus and Esc returns it", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const hull = hit("starfield", "Hull", {
    tags: ["schiff"],
    status: "approved",
    thumbnailSha256: "c".repeat(64),
    creator: COMFY,
  });
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [hull],
    versions: {
      [hull.id]: [
        version(hull.id, 1, {
          metadata: {
            auto: {
              image: { width: 1024, height: 768, format: "png" },
              generator: { tool: "comfyui", model: "sdxl", prompt: "lowpoly hull" },
            },
          },
        }),
      ],
    },
  });
  renderApp("/library?view=list");
  const page = await main();
  await waitFor(() => expect(hitNames()).toEqual(["Hull"]));

  const opener = page.getByRole("button", { name: "Preview of Hull" });
  fireEvent.click(opener);
  const panel = page.getByRole("complementary", { name: "Preview" });
  const preview = within(panel);
  // Focus goes to the heading (keyboard and screen reader follow the preview).
  expect(document.activeElement).toBe(preview.getByRole("heading", { name: "Hull" }));
  // Until the version is there, the thumbnail shows; then the image itself.
  const image = await preview.findByRole("img", { name: "Hull" });
  expect(image.getAttribute("src")).toBe(`/api/v1/assets/${hull.id}/versions/1/files/hull.png`);
  expect(await preview.findByText("1,024 × 768 px")).toBeTruthy();
  expect(preview.getByText("PNG")).toBeTruthy();
  expect(preview.getByText("ComfyUI · sdxl")).toBeTruthy();
  expect(preview.getByText("lowpoly hull")).toBeTruthy();
  // The creator comes from the hit: agents are squares, the kind is also there for screen readers.
  expect(preview.getByText("ComfyUI Bot")).toBeTruthy();
  expect(preview.getByRole("img", { name: "Agent" })).toBeTruthy();
  expect(preview.getByText("starfield/hull")).toBeTruthy();
  expect(preview.getByRole("link", { name: "Open" }).getAttribute("href")).toBe(
    "/p/starfield/a/hull",
  );
  expect(preview.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${hull.id}/versions/1/files/hull.png`,
  );
  fireEvent.click(preview.getByRole("button", { name: "Copy reference" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("starfield/hull"));

  // Esc closes; if focus was in the preview, it returns to the button.
  key("Escape");
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();
  expect(document.activeElement).toBe(opener);

  fireEvent.click(opener);
  fireEvent.click(
    within(page.getByRole("complementary", { name: "Preview" })).getByRole("button", {
      name: "Close preview",
    }),
  );
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("audio preview plays the file, a set preview shows count and pick from the hit", async () => {
  // jsdom knows no audio formats; the browser says "maybe".
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
  const calls = server();
  renderApp("/library?view=list");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));

  fireEvent.click(page.getByRole("button", { name: "Preview of Hangar Ambience" }));
  const audio = within(page.getByRole("complementary", { name: "Preview" }));
  // The detail page's player with name, type and size of the file; the waveform follows (F-35).
  const player = within(await audio.findByRole("region", { name: "Audio player" }));
  expect(player.getByText("hangar.wav")).toBeTruthy();
  expect(player.getByText("audio/wav · 4.8 MB")).toBeTruthy();
  expect(document.querySelector("[data-quick-look] audio")?.getAttribute("src")).toBe(
    `/api/v1/assets/${HANGAR.id}/versions/2/files/hangar.wav`,
  );
  expect(audio.getByText("Version 2")).toBeTruthy();
  canPlay.mockRestore();

  fireEvent.click(page.getByRole("button", { name: "Preview of Anchor Run" }));
  const set = within(page.getByRole("complementary", { name: "Preview" }));
  expect(set.getByText("Agent's favorite: #4")).toBeTruthy();
  expect(set.getByText("ComfyUI Bot")).toBeTruthy();
  expect(set.getByText("Candidate set")).toBeTruthy();
  expect(set.getByText("5 candidates")).toBeTruthy();
  expect(set.getByRole("link", { name: "Open contact sheet" }).getAttribute("href")).toBe(
    "/p/starfield/sets/anchor-run",
  );
  expect(set.queryByRole("link", { name: "Download" })).toBeNull();
  // The set's counts and creator are in the hit: the preview does not query the set.
  expect(calls.filter((c) => c.route.includes("/candidate-sets/"))).toEqual([]);
});

test("agent view: the command follows the search, is copyable and names what the CLI does not know", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  server();
  const router = renderApp("/library?q=calm+space&type=audio&status=approved&creator=comfy-bot");
  const page = await main();
  const agent = within(await page.findByRole("region", { name: "Agent view" }));

  const command = 'kiste search "calm space" --type audio --status approved --any --kind any';
  expect(agent.getByText(command)).toBeTruthy();
  expect(agent.getByText("The CLI does not know these filters: Creator.")).toBeTruthy();
  fireEvent.click(agent.getByRole("button", { name: "Copy command" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(command));

  // It follows the state: other words, "all words", another sort, kind sets.
  type("Search text", "calm");
  await waitFor(() => expect(router.state.location.search.q).toBe("calm"));
  await sortBy("Relevance");
  await waitFor(() => expect(router.state.location.search.sort).toBe("relevance"));
  await chooseFilter("Kind", "Sets");
  await waitFor(() =>
    expect(
      agent.getByText('kiste search "calm" --type audio --any --kind candidate_set'),
    ).toBeTruthy(),
  );
});

test("agent view: with a project in the address the project is in the command", async () => {
  server();
  renderApp("/library?project=starfield&q=hull");
  const page = await main();
  const agent = within(await page.findByRole("region", { name: "Agent view" }));
  expect(agent.getByText('kiste search "hull" --project starfield --any --kind any')).toBeTruthy();
});

test('brief "Nothing suitable?": text from search text, type and references, editable before copying, starts nothing', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const calls = server();
  renderApp("/library");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  // Without search text there is no brief.
  expect(page.queryByRole("region", { name: "Nothing suitable?" })).toBeNull();

  type("Search text", "calm space ambience");
  await chooseFilter("Type", "Audio");
  const region = within(await page.findByRole("region", { name: "Nothing suitable?" }));
  const brief = region.getByRole("textbox", { name: "Brief" }) as HTMLTextAreaElement;
  await waitFor(() =>
    expect(brief.value).toBe(
      [
        "Create a new asset: calm space ambience",
        "Type: Audio",
        'Deliver the results as a candidate set in Kiste: kiste set create <project> "<name>, run 1"',
      ].join("\n"),
    ),
  );
  expect(region.getByText(/Nothing is assigned or started/)).toBeTruthy();

  // Selected hits become references, their project the target.
  await waitFor(() => expect(hitNames()).toContain("Hangar Ambience"));
  fireEvent.click(page.getByRole("checkbox", { name: "Select Hangar Ambience" }));
  await waitFor(() =>
    expect(brief.value).toContain(
      "References (for orientation, do not copy): starfield/hangar-ambience",
    ),
  );
  expect(brief.value).toContain('kiste set create starfield "');

  // Whoever edits the text keeps it, even when the search changes; "Reset text" returns to the template.
  fireEvent.change(brief, { target: { value: "My brief" } });
  type("Search text", "calm space");
  await waitFor(() => expect(hitNames()).not.toHaveLength(0));
  expect(brief.value).toBe("My brief");
  fireEvent.click(region.getByRole("button", { name: "Copy brief" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("My brief"));
  fireEvent.click(region.getByRole("button", { name: "Reset text" }));
  expect(brief.value).toContain("Create a new asset: calm space");
  expect(region.queryByRole("button", { name: "Reset text" })).toBeNull();

  // Kiste starts and assigns nothing: there are only read requests.
  expect(calls.filter((c) => !c.route.startsWith("GET "))).toEqual([]);
});

test("recently viewed: without search text a row of recently opened assets, from the browser", async () => {
  localStorage.setItem(
    "kiste.user.u1.recent",
    JSON.stringify([
      { project: "starfield", slug: "hangar-ambience", name: "Hangar Ambience", type: "audio" },
      {
        project: "moon-base",
        slug: "old-pad",
        name: "Old Pad",
        type: "audio",
        thumbnailSha256: "b".repeat(64),
      },
    ]),
  );
  server();
  renderApp("/library");
  const page = await main();
  const section = await page.findByRole("region", { name: "Recently viewed" });
  const recent = within(section);
  const links = recent.getAllByRole("link");
  expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    ["Hangar Ambience", "/p/starfield/a/hangar-ambience"],
    ["Old Pad", "/p/moon-base/a/old-pad"],
  ]);
  expect([...section.querySelectorAll("img")].map((img) => img.getAttribute("src"))).toEqual([
    `/api/v1/blobs/${"b".repeat(64)}`,
  ]);

  // With a project only its assets, with search text none at all.
  fireEvent.change((await libraryFilters()).getByLabelText("Project"), {
    target: { value: "moon-base" },
  });
  await waitFor(() => expect(recent.queryByRole("link", { name: "Hangar Ambience" })).toBeNull());
  expect(recent.getByRole("link", { name: "Old Pad" })).toBeTruthy();
  type("Search text", "calm");
  await waitFor(() => expect(page.queryByRole("region", { name: "Recently viewed" })).toBeNull());
});

test("recently viewed: the asset page remembers the asset, a set page does not", async () => {
  server();
  renderApp("/p/starfield/a/hangar-ambience");
  await screen.findByRole("heading", { name: "Hangar Ambience", level: 1 });
  expect(readRecent("u1")).toEqual([
    {
      project: "starfield",
      slug: "hangar-ambience",
      name: "Hangar Ambience",
      type: "audio",
      thumbnailSha256: undefined,
    },
  ]);
  cleanup();

  renderApp("/p/starfield/a/anchor-run");
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  expect(readRecent("u1").map((r) => r.slug)).toEqual(["hangar-ambience"]);
});

test("grid as default, table as second view: cards with selection and cursor, kept in the address", async () => {
  server();
  const router = renderApp("/library?view=list");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  expect(page.queryByRole("list", { name: "Hits" })).toBeNull();

  fireEvent.click(page.getByRole("radio", { name: "Grid" }));
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  // No table any more, the same hits as cards; checkboxes and cursor work as in the table.
  expect(page.queryByRole("table")).toBeNull();
  expect(hitNames()).toEqual(["Space Drone", "Hangar Ambience", "Anchor Run"]);
  const hangar = hitRow("Hangar Ambience");
  expect(hangar.getByText("Approved")).toBeTruthy();
  expect(hitRow("Anchor Run").getByText("Candidate set")).toBeTruthy();
  expect(hitRow("Anchor Run").getByText("Agent's favorite: #4")).toBeTruthy();
  // The creator is on the cards too, shaped by kind: agent a square, human a circle.
  expect(hangar.getByText("ComfyUI Bot")).toBeTruthy();
  expect(hangar.getByRole("img", { name: "Agent" }).className).toContain("rounded-[7px]");
  expect(hitRow("Anchor Run").getByText("ComfyUI Bot")).toBeTruthy();
  expect(hitRow("Anchor Run").getByRole("img", { name: "Agent" })).toBeTruthy();
  expect(hitRow("Space Drone").getByRole("img", { name: "Person" }).className).toContain(
    "rounded-full",
  );
  fireEvent.click(hangar.getByRole("checkbox", { name: "Select Hangar Ambience" }));
  expect(await page.findByRole("region", { name: "Selection" })).toBeTruthy();
  key("j");
  expect(document.querySelector("li[aria-current]")?.getAttribute("data-hit-id")).toBe(HANGAR.id);

  fireEvent.click(page.getByRole("radio", { name: "List" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ view: "list" }));
  expect(await page.findByRole("table", { name: "Hits" })).toBeTruthy();
  expect(
    (page.getByRole("checkbox", { name: "Select Hangar Ambience" }) as HTMLInputElement).checked,
  ).toBe(true);
});

test("filters as chips: every active filter shows with its value and can be removed individually", async () => {
  server();
  const router = renderApp(
    "/library?q=calm+space&match=all&project=starfield&type=audio&status=approved&inGame=in_game&tag=calm&creator=comfy-bot&from=2026-01-01&to=2026-02-01&openComments=true&withRejected=true&archived=true&deletionSuggested=true&trash=true",
  );
  const page = await main();
  const chips = within(await page.findByRole("list", { name: "Active filters" }));
  expect(chips.getAllByRole("button").map((chip) => chip.getAttribute("aria-label"))).toEqual([
    "Remove filter Project: Starfield",
    "Remove filter Type: Audio",
    "Remove filter Status: Approved",
    "Remove filter In the game",
    "Remove filter Tag: calm",
    "Remove filter Creator: comfy-bot",
    "Remove filter Created: Jan 1, 2026 – Feb 1, 2026",
    "Remove filter All words",
    "Remove filter With open comments",
    "Remove filter Rejected shown",
    "Remove filter Archived shown",
    "Remove filter Deletion suggestions",
    "Remove filter Trash",
  ]);
  // The button counts the chips without the project (it is not a filter, see `FILTER_KEYS`).
  const button = page.getByRole("button", { name: "Filters (12)" });

  // A chip removes only its filter; focus goes to "Filter", not to the top of the page.
  fireEvent.click(chips.getByRole("button", { name: "Remove filter Tag: calm" }));
  await waitFor(() => expect(router.state.location.search.tag).toBeUndefined());
  expect(router.state.location.search.creator).toBe("comfy-bot");
  expect(document.activeElement).toBe(button);
  // The date range is one chip for both dates.
  fireEvent.click(chips.getByRole("button", { name: /^Remove filter Created/ }));
  await waitFor(() => expect(router.state.location.search.from).toBeUndefined());
  expect(router.state.location.search.to).toBeUndefined();
  fireEvent.click(chips.getByRole("button", { name: "Remove filter Project: Starfield" }));
  await waitFor(() => expect(router.state.location.search.project).toBeUndefined());

  // Without a deviation from the default no chips: rejected hidden, one word is enough.
  cleanup();
  renderApp("/library?q=calm");
  const plain = await main();
  await waitFor(() => expect(hitNames()).not.toHaveLength(0));
  expect(plain.queryByRole("list", { name: "Active filters" })).toBeNull();
  expect(plain.getByRole("button", { name: "Filters" })).toBeTruthy();
});

test('"Filter" popover by keyboard: focus goes in, Esc closes, focus returns to the button', async () => {
  server();
  renderApp("/library");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  // Before the hits only the search field and the buttons: the filters are in the popover.
  expect(screen.queryByRole("radiogroup", { name: "Type" })).toBeNull();
  expect(screen.queryByLabelText("Project")).toBeNull();

  const button = page.getByRole("button", { name: "Filters" });
  button.focus();
  fireEvent.click(button);
  const dialog = await screen.findByRole("dialog", { name: "Filters" });
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  // Every filter is in it.
  const panel = within(dialog);
  for (const group of ["Kind", "Type", "Status", "In the game"]) {
    expect(panel.getByRole("radiogroup", { name: group })).toBeTruthy();
  }
  for (const label of ["Project", "Creator", "Tag", "Created from", "Created to"]) {
    expect(panel.getByLabelText(label)).toBeTruthy();
  }
  for (const toggle of [
    "With open comments",
    "Hide rejected",
    "Show archived",
    "Deletion suggestions",
    "Trash",
  ]) {
    expect(panel.getByRole("checkbox", { name: toggle })).toBeTruthy();
  }
  fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Filters" })).toBeNull());
  expect(document.activeElement).toBe(button);
});

test("old addresses query the server as before: filters, search term and sort from the address", async () => {
  const cases: [string, Record<string, string>][] = [
    ["/library", { kind: "any", sort: "created" }],
    [
      "/library?q=calm+space&match=all&sort=approved",
      { q: "calm space", match: "all", kind: "any", sort: "approved" },
    ],
    [
      "/library?project=starfield&type=audio&status=review&inGame=never&tag=calm&creator=alex",
      {
        project: "starfield",
        kind: "any",
        type: "audio",
        status: "review",
        inGame: "never",
        tag: "calm",
        creator: "alex",
        sort: "created",
      },
    ],
    [
      "/library?kind=candidate_set&status=approved&from=2026-01-01&to=2026-02-01&openComments=true",
      {
        kind: "candidate_set",
        from: "2026-01-01",
        to: "2026-02-01",
        openComments: "true",
        sort: "created",
      },
    ],
    [
      "/library?archived=true&deletionSuggested=true&withRejected=true&view=list",
      { kind: "any", archive: "all", deletionSuggested: "true", sort: "created" },
    ],
    ["/library?trash=true&archived=true", { kind: "any", archive: "trash", sort: "created" }],
  ];
  for (const [url, query] of cases) {
    const calls = server();
    renderApp(url);
    await waitFor(() => expect(searches(calls)).not.toHaveLength(0));
    expect(lastSearch(calls), url).toEqual({ ...query, limit: "48" });
    cleanup();
  }
});

/** The local time `hour`:30, `days` calendar days ago. */
const daysAgo = (days: number, hour: number) => {
  const day = new Date();
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - days, hour, 30).toISOString();
};
const groupNames = () =>
  [...document.querySelectorAll("main [data-time-group] h2")].map((el) => el.textContent);

test("times and groups: tiles show the time of the sort order, headings only for time sorts, j and k cross them", async () => {
  const early = daysAgo(1, 9);
  const late = daysAgo(1, 19);
  const first = hit("starfield", "First", { createdAt: late, updatedAt: daysAgo(30, 12) });
  const second = hit("starfield", "Second", {
    createdAt: early,
    updatedAt: daysAgo(40, 12),
    currentVersionCreatedAt: daysAgo(20, 12),
  });
  const run = hit("starfield", "Run", {
    id: "set9",
    kind: "candidate_set",
    status: null,
    createdAt: early,
    updatedAt: daysAgo(50, 12),
    currentVersionCreatedAt: null,
    currentVersion: null,
  });
  server([first, second, run]);
  renderApp("/library");
  await waitFor(() => expect(hitNames()).toEqual(["First", "Second", "Run"]));

  expect(groupNames()).toEqual(["Yesterday evening", "Yesterday morning"]);
  const page = await main();
  expect(page.getByText("2 hits")).toBeTruthy();
  // The names are one level below the group; the list is named after it.
  expect(page.getByRole("heading", { name: "First", level: 3 })).toBeTruthy();
  expect(page.getByRole("list", { name: "Yesterday morning" }).children).toHaveLength(2);
  const timeOf = (name: string) => {
    const time = hitRow(name).getByText(/\d/, { selector: "time span" }).closest("time");
    return [time?.dateTime, time?.textContent?.replace(/\s/g, " ")];
  };
  expect(timeOf("First")).toEqual([late, "Created: yesterday 7:30 PM"]);
  expect(timeOf("Run")).toEqual([early, "Created: yesterday 9:30 AM"]);

  const current = () => document.querySelector("[aria-current][data-hit-id]");
  key("j");
  await waitFor(() => expect(current()).toBe(hitRow("Second").getByRole("heading").closest("li")));
  key("k");
  await waitFor(() => expect(current()).toBe(hitRow("First").getByRole("heading").closest("li")));

  await sortBy("Newest version first");
  await waitFor(() => expect(timeOf("Second")[0]).toBe(second.currentVersionCreatedAt));
  expect(timeOf("Second")[1]).toMatch(/^Current version: /);
  // A set without candidates has only its creation.
  expect(timeOf("Run")[1]).toMatch(/^Created: /);

  await sortBy("Name (A–Z)");
  await waitFor(() => expect(hitNames()).toEqual(["First", "Run", "Second"]));
  expect(groupNames()).toEqual([]);
  expect(page.getByRole("heading", { name: "First", level: 2 })).toBeTruthy();
  expect(timeOf("Second")[1]).toMatch(/^Created: /);
});

test("times and groups in the table: every group is a row group under its heading, the column names the time", async () => {
  server([
    hit("starfield", "First", { updatedAt: daysAgo(1, 19) }),
    hit("starfield", "Second", { updatedAt: daysAgo(1, 9) }),
  ]);
  renderApp("/library?view=list&sort=updated");
  await waitFor(() => expect(hitNames()).toEqual(["First", "Second"]));
  const page = await main();
  expect(page.getByRole("columnheader", { name: "Last activity" })).toBeTruthy();
  const group = within(page.getByRole("rowgroup", { name: "Yesterday morning" }));
  expect(group.getAllByRole("row")).toHaveLength(2);
  expect(group.getByRole("link", { name: "Second" })).toBeTruthy();
});

test("a changed sort order: the previous hits keep their times and groups until the new order arrives", async () => {
  const state: FakeState = {
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: [
      hit("starfield", "First", { createdAt: daysAgo(1, 19), updatedAt: daysAgo(1, 9) }),
      hit("starfield", "Second", { createdAt: daysAgo(1, 9), updatedAt: daysAgo(1, 19) }),
    ],
  };
  fakeServer(state);
  const router = renderApp("/library?view=list");
  await waitFor(() => expect(hitNames()).toEqual(["First", "Second"]));
  let release = () => {};
  state.blocked = {
    "GET /search": new Promise<void>((resolve) => {
      release = resolve;
    }),
  };
  await router.navigate({ to: "/library", search: { view: "list", sort: "updated" } });
  await waitFor(() => expect(document.querySelector("[aria-busy=true]")).toBeTruthy());
  expect(screen.getByRole("columnheader", { name: "Created" })).toBeTruthy();
  expect(groupNames()).toEqual(["Yesterday evening", "Yesterday morning"]);

  release();
  await waitFor(() => expect(hitNames()).toEqual(["Second", "First"]));
  expect(screen.getByRole("columnheader", { name: "Last activity" })).toBeTruthy();
  expect(groupNames()).toEqual(["Yesterday evening", "Yesterday morning"]);
});
