// The single view of a candidate set (ADR 0020, ADR 0021) on the set's page: grid with marks, Take, + Keep, Looks good
// and None fits, every action held for 5 s, plus the single view, keyboard and focus. What Start does with waiting sets
// is tested in `start.test.tsx`.
import type { Candidate } from "@quirkfish/kiste-api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test, vi } from "vitest";
import { heldActions } from "./components/sets/held";
import { HOLD_MS } from "./lib/held-actions";
import { roleLoaded } from "./test-roles";
import {
  assetMenu,
  type Call,
  candidate,
  chooseAssetAction,
  comment,
  type FakeChoices,
  type FakeState,
  fakeServer,
  hit,
  inboxEntry,
  project,
  renderApp,
  THUMB,
  version,
} from "./test-utils";

const SPACE = project("moonbase", { name: "Moonbase" });
const SET = hit("moonbase", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 12,
});
const PATH = "/p/moonbase/sets/anchor-run";
const KEPT = {
  versionId: "x",
  assetId: "a-x",
  ref: "moonbase/anchor-x",
  version: 1,
  by: null,
  at: "2026-10-19T12:00:00.000Z",
};
/** The set's target, which holds favorite and pick as versions. */
const TARGET = hit("moonbase", "Anchor", { id: "a-anchor", currentVersion: 1 });

/** 12 candidates with seed `1000 + n`, prompt `anchor variant n` and main file `anchor_n.png`; `fields` per number. */
const candidates = (fields: Record<number, Partial<Candidate>> = {}) =>
  Array.from({ length: 12 }, (_, i) =>
    candidate("set1", i + 1, {
      provenance: { seed: 1000 + i + 1, prompt: `anchor variant ${i + 1}` },
      files: [
        {
          path: `anchor_${i + 1}.png`,
          sha256: String(i + 1).padStart(64, "0"),
          role: "main",
          size: 2048,
          mime: "image/png",
        },
      ],
      ...fields[i + 1],
    }),
  );

/** The agent set #2 as favorite: it is the pick and version 1 of the target “Anchor”. */
const FAVORITE: { versions: FakeState["versions"]; choices: Record<string, Partial<FakeChoices>> } =
  {
    versions: {
      set1: candidates({
        2: {
          targetVersion: { version: 1, url: "https://kiste.example/p/moonbase/a/anchor?v=1" },
        },
      }),
      [TARGET.id]: [version(TARGET.id, 1)],
    },
    choices: { set1: { favorite: 2, pick: 2, targetId: TARGET.id } },
  };

/**
 * Like `FAVORITE`, but the agent then uploaded a newer version (v2) to the target: it is the current one, the pick #2
 * (v1) is pushed aside (ADR 0021).
 */
const PUSHED_ASIDE = {
  assets: [SET, { ...TARGET, currentVersion: 2 }],
  versions: { ...FAVORITE.versions, [TARGET.id]: [version(TARGET.id, 1), version(TARGET.id, 2)] },
  choices: FAVORITE.choices,
} satisfies Partial<FakeState>;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const server = (extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [SET, TARGET],
    versions: { set1: candidates() },
    ...extra,
  });

/** Opens the set's page and waits for the grid. */
async function open(path = PATH, extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(path);
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  await screen.findByRole("list", { name: "Candidates" });
  return { calls, router };
}
/** Opens the address and waits only for the set's header (for views without a grid). */
async function openHeader(path: string, extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(path);
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  return { calls, router };
}
/** Opens the single view of candidate `n` and waits for its heading. */
async function openSingle(n: number, extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(`${PATH}?c=${n}`);
  await screen.findByRole("heading", { name: `Candidate ${n} of 12`, level: 2 });
  return { calls, router };
}

const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
/** A key on the page (no input field has focus). */
const key = (name: string, target: Element = document.body) => press(target, { key: name });
const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
const tileLink = (n: number) => within(tile(n)).getAllByRole("link")[0] as HTMLElement;
/** The number of the highlighted tile. */
const highlighted = () =>
  document.querySelector('li[aria-current="true"]')?.getAttribute("data-number");
const numbers = () =>
  [...document.querySelectorAll("li[data-number]")].map((li) =>
    Number(li.getAttribute("data-number")),
  );
/** The filmstrip of the large view. */
const film = () => within(screen.getByRole("group", { name: "Filmstrip of the candidates" }));
/** The bottom bar with Looks good and None fits. */
const bar = () => within(screen.getByRole("region", { name: "Decision" }));
/** The screen reader announcement (the page's live region; the panels have their own status displays). */
const announced = () => document.querySelector("[data-slot=announcement]")?.textContent;
/** The notices of held actions at the top edge. */
const notices = () =>
  [...document.querySelectorAll<HTMLElement>("[data-slot=held-notice]")].map((n) => ({
    state: n.dataset.state,
    text: n.textContent,
  }));
const notice = () => within(document.querySelector("[data-slot=held-notice]") as HTMLElement);
/** The action requests to the set. */
const actions = (calls: Call[]) =>
  calls
    .filter((c) => /^(PUT|POST) \/candidate-sets\/set1\/(decision|promote)$/.test(c.route))
    .map((c) => ({ route: c.route, body: c.body, key: c.headers.get("idempotency-key") }));
/** Waits a moment until requests are through. */
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
/** Lets the 5 s pass (the action goes out); the clock is fake so the test does not wait. */
async function elapse(ms = HOLD_MS) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}
/** Fake clock for timers only; time still advances, otherwise `findBy…` would wait forever. */
const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });

const heading = (n: number) =>
  screen.findByRole("heading", { name: `Candidate ${n} of 12`, level: 2 });

// The file's first test loads the route chunks cold; on a slow runner that takes several seconds.
test("grid: all candidates by number with file name, lazy thumbnails and the favorite and kept marks; no “Picked” before a decision", async () => {
  await open(PATH, {
    versions: {
      ...FAVORITE.versions,
      set1: candidates({
        2: {
          targetVersion: { version: 1, url: "https://kiste.example/p/moonbase/a/anchor?v=1" },
        },
        4: { promoted: KEPT },
        5: { thumbnailSha256: null },
      }),
    },
    choices: FAVORITE.choices,
  });

  expect(numbers()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  // The tile's name gives number and marks; it leads to the single view.
  expect(tileLink(1).getAttribute("aria-label")).toBe("Candidate 1");
  // Before a human decides, the pick is the agent's favorite: no “Picked”, no border (ADR 0021).
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite");
  expect(within(tile(2)).queryByText("Picked")).toBeNull();
  expect(tile(2).className).not.toContain("border-signal");
  expect(tileLink(4).getAttribute("aria-label")).toBe("Candidate 4, Kept");
  expect(tileLink(2).getAttribute("href")).toBe(`${PATH}?c=2`);
  expect(within(tile(1)).getByText("anchor_1.png")).toBeTruthy();
  // The favorite leads to its version in the target, “Kept” to its own asset.
  expect(
    within(tile(2))
      .getByRole("link", { name: "Agent's favorite: version 1 of moonbase/anchor" })
      .getAttribute("href"),
  ).toBe("/p/moonbase/a/anchor?v=1");
  expect(within(tile(2)).getByText("Agent's favorite")).toBeTruthy();
  expect(
    within(tile(4)).getByRole("link", { name: "Kept as moonbase/anchor-x" }).getAttribute("href"),
  ).toBe("/p/moonbase/a/anchor-x");
  // No Take on the pick (its version is the target's current one), no Keep on one already kept.
  expect(within(tile(1)).getByRole("button", { name: "Take candidate 1" })).toBeTruthy();
  expect(within(tile(1)).getByRole("button", { name: "Keep candidate 1" })).toBeTruthy();
  expect(within(tile(2)).queryByRole("button")).toBeNull();
  expect(within(tile(4)).getByRole("button", { name: "Take candidate 4" })).toBeTruthy();
  expect(within(tile(4)).queryByRole("button", { name: "Keep candidate 4" })).toBeNull();
  // The bottom bar names the pick; Looks good and None fits.
  expect(bar().getByText("Pick: #2")).toBeTruthy();
  expect(bar().getByText(/Agent's favorite/)).toBeTruthy();
  expect(
    bar()
      .getByRole("button", { name: /^Looks good/ })
      .getAttribute("aria-keyshortcuts"),
  ).toBe("p");
  expect(
    bar()
      .getByRole("button", { name: /^None fits/ })
      .getAttribute("aria-keyshortcuts"),
  ).toBe("x");
  // Thumbnails load only when they come into view; without a thumbnail there is a placeholder.
  const images = [...document.querySelectorAll<HTMLImageElement>("li[data-number] img")];
  expect(images).toHaveLength(11);
  for (const img of images) {
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("src")).toBe(`/api/v1/blobs/${THUMB}`);
  }
  expect(tile(5).querySelector("img")).toBeNull();
  expect(highlighted()).toBe("1");
  // No marks, no selection, no finale, no steps, no status.
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /favorite/i })).toBeNull();
  expect(screen.queryByRole("list", { name: "Steps of this run" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  // Two columns on the phone, from `sm` as many as fit; the default is the medium size.
  const grid = screen.getByRole("list", { name: "Candidates" });
  expect(grid.className).toContain("grid-cols-2");
  expect(grid.className).toContain("minmax(11rem,1fr)");
}, 30_000);

test("up to 6 tiles share the width and the size choice is gone; without a pick there is no Looks good", async () => {
  await open(`${PATH}?size=s`, { versions: { set1: candidates().slice(0, 6) } });
  const grid = screen.getByRole("list", { name: "Candidates" });
  expect(grid.className).toContain("auto-fit");
  expect(screen.queryByRole("radiogroup", { name: "Tile size" })).toBeNull();
  expect(bar().getByText("No pick yet: take a candidate, or say that none fits.")).toBeTruthy();
  expect(bar().queryByRole("button", { name: /^Looks good/ })).toBeNull();
  expect(bar().getByRole("button", { name: /^None fits/ })).toBeTruthy();
});

/**
 * A second set waiting for you: on a set's page a decision still does not lead there, you stay (ADR 0021).
 */
const WING = hit("moonbase", "Wing Run", {
  id: "set2",
  kind: "candidate_set",
  currentVersion: 2,
});
const NEXT = {
  assets: [SET, TARGET, WING],
  versions: {
    ...FAVORITE.versions,
    set2: [candidate("set2", 1), candidate("set2", 2)],
  },
  choices: FAVORITE.choices,
  inbox: {
    me: [
      inboxEntry("moonbase", "Anchor Run", { assetId: "set1", kind: "candidate_set" }),
      inboxEntry("moonbase", "Wing Run", { assetId: "set2", kind: "candidate_set" }),
    ],
  },
} satisfies Partial<FakeState>;

test("Take: held for 5 s with “Undo”, then `picked` with an idempotency key; you stay on the page, the band shows the decision", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, NEXT);
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }));
  // You stay on the set's page although another one waits (ADR 0021); the notice is at the top.
  expect(notices()).toEqual([{ state: "held", text: "Taken: #5 · Anchor RunUndo" }]);
  await elapse(HOLD_MS - 500);
  expect(router.state.location.pathname).toBe(PATH);
  expect(actions(calls)).toEqual([]);
  expect(screen.queryByRole("region", { name: "Decided" })).toBeNull();
  const shown = calls.filter((c) => c.route === "GET /candidate-sets/set1").length;
  await elapse(500);
  await waitFor(() =>
    expect(actions(calls)).toEqual([
      {
        route: "PUT /candidate-sets/set1/decision",
        body: { kind: "picked", number: 5, makeCurrent: true },
        key: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
    ]),
  );
  // Arrived: a short notice with the link to the target, which now carries the candidate's version.
  const link = await notice().findByRole("link", { name: "Open asset" });
  expect(link.getAttribute("href")).toBe("/p/moonbase/a/anchor?v=2");
  expect(notices()[0]?.state).toBe("done");
  // The set reloads: the band shows the decision, #5 is now “Picked”, the favorite is only the favorite.
  await waitFor(() =>
    expect(calls.filter((c) => c.route === "GET /candidate-sets/set1").length).toBeGreaterThan(
      shown,
    ),
  );
  const band = within(await screen.findByRole("region", { name: "Decided" }));
  expect(band.getByText("Decided: #5 picked")).toBeTruthy();
  await waitFor(() => expect(tileLink(5).getAttribute("aria-label")).toBe("Candidate 5, Picked"));
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite");
  expect(tile(5).className).toContain("border-signal");
  expect(router.state.location.pathname).toBe(PATH);
  await elapse(6000);
  expect(notices()).toEqual([]);
});

test("Undo within the 5 s: the server learns nothing, you stay in the set", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, NEXT);
  fireEvent.click(within(tile(3)).getByRole("button", { name: "Take candidate 3" }));
  await elapse(HOLD_MS - 1000);
  expect(router.state.location.pathname).toBe(PATH);
  fireEvent.click(notice().getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(notices()).toEqual([]));
  expect(router.state.location.pathname).toBe(PATH);
  expect(screen.getByRole("heading", { name: "Anchor Run", level: 1 })).toBeTruthy();
  await elapse(HOLD_MS * 3);
  expect(actions(calls)).toEqual([]);
  expect(screen.queryByRole("region", { name: "Decided" })).toBeNull();
});

test("double click on Looks good plus a `p`: one action, one notice; you stay in the set", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, NEXT);
  const pass = bar().getByRole("button", { name: /^Looks good/ });
  fireEvent.click(pass, { detail: 1 });
  fireEvent.click(pass, { detail: 2 });
  key("p");
  expect(notices()).toEqual([{ state: "held", text: "Looks good: #2 · Anchor RunUndo" }]);
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "picked", number: 2, makeCurrent: false },
    ]),
  );
  expect(router.state.location.pathname).toBe(PATH);
});

test("the second click of a double click decides nothing: if the next entry moved up, it would hit that", async () => {
  await open(PATH, FAVORITE);
  fireEvent.click(bar().getByRole("button", { name: /^Looks good/ }), { detail: 2 });
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }), {
    detail: 2,
  });
  expect(heldActions.getSnapshot()).toEqual([]);
  // Triggered by keyboard (`detail` 0) the click counts.
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }), {
    detail: 0,
  });
  expect(heldActions.getSnapshot().map((a) => [a.kind, a.number])).toEqual([["take", 5]]);
});

test("Looks good: you stay on the page even if another set waits; afterwards the pick is called “Picked”", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, NEXT);
  fireEvent.click(bar().getByRole("button", { name: /^Looks good/ }));
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "picked", number: 2, makeCurrent: false },
    ]),
  );
  const band = within(await screen.findByRole("region", { name: "Decided" }));
  expect(band.getByText("Decided: #2 picked")).toBeTruthy();
  expect(router.state.location.pathname).toBe(PATH);
  // Only after the decision does the pick carry “Picked” and the border; the link to its version now sits there.
  await waitFor(() =>
    expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite, Picked"),
  );
  expect(tile(2).className).toContain("border-signal");
  expect(
    within(tile(2))
      .getByRole("link", { name: "Picked: version 1 of moonbase/anchor" })
      .getAttribute("href"),
  ).toBe("/p/moonbase/a/anchor?v=1");
  expect(within(tile(2)).queryByRole("link", { name: /^Agent's favorite:/ })).toBeNull();
});

test("Looks good sends the number of the displayed pick, even if the agent sets another favorite meanwhile", async () => {
  fakeTimers();
  const choices = { set1: { ...FAVORITE.choices.set1 } };
  const { calls } = await open(PATH, { ...FAVORITE, choices });
  expect(bar().getByText("Pick: #2")).toBeTruthy();
  fireEvent.click(bar().getByRole("button", { name: /^Looks good/ }));
  // Within the 5 s the agent sets #7 as favorite (and thus as pick).
  Object.assign(choices.set1, { favorite: 7, pick: 7 });
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "picked", number: 2, makeCurrent: false },
    ]),
  );
});

test("Looks good on a pushed-aside pick only confirms it (`makeCurrent: false`): the newer version stays current", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, PUSHED_ASIDE);
  expect(bar().getByText("Pick: #2")).toBeTruthy();
  fireEvent.click(bar().getByRole("button", { name: /^Looks good/ }));
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "picked", number: 2, makeCurrent: false },
    ]),
  );
  await waitFor(() => expect(notices()[0]?.state).toBe("done"));
  // You stay in the set: decided, and the pick still has Take, because v2 is still the target's current version.
  await screen.findByRole("region", { name: "Decided" });
  expect(router.state.location.pathname).toBe(PATH);
  expect(within(tile(2)).getByRole("button", { name: "Take candidate 2" })).toBeTruthy();
});

test("Take on a pushed-aside pick (`n`, `makeCurrent: true`) makes its version current again; afterwards Take is gone there", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, PUSHED_ASIDE);
  // The pick has Take but not Keep; before a decision it is only called the agent's favorite.
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite");
  expect(within(tile(2)).getByRole("button", { name: "Take candidate 2" })).toBeTruthy();
  expect(within(tile(2)).queryByRole("button", { name: "Keep candidate 2" })).toBeNull();
  key("ArrowRight"); // 2: the pick
  key("n");
  expect(notices().map((n) => n.text)).toEqual(["Taken: #2 · Anchor RunUndo"]);
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "picked", number: 2, makeCurrent: true },
    ]),
  );
  await waitFor(() => expect(notices()[0]?.state).toBe("done"));
  // You stay in the set: v1 is the current version again, the pick has no Take any more.
  await screen.findByRole("region", { name: "Decided" });
  expect(router.state.location.pathname).toBe(PATH);
  await waitFor(() => expect(within(tile(2)).queryByRole("button")).toBeNull());
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite, Picked");
  expect(within(tile(3)).getByRole("button", { name: "Take candidate 3" })).toBeTruthy();
});

/**
 * Raw set (ADR 0021): like `FAVORITE`, but the agent built version 1 of the target from #2 (`set_built`) and then made it
 * the favorite; all other candidates are not built.
 */
const RAW = {
  ...FAVORITE,
  choices: { set1: { ...FAVORITE.choices.set1, raw: true } },
} satisfies Partial<FakeState>;
const RAW_HINT =
  "The agent builds the asset from the picked candidate. Kiste never copies a candidate into the asset.";
const UNBUILT = "The asset stays as it is until the agent has built a new version from it.";

test("raw set: the header says so; taking an unbuilt candidate reports that the asset stays instead of “Open asset”, and it has no Take afterwards", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, RAW);
  const header = within(
    screen.getByRole("heading", { name: "Anchor Run", level: 1 }).closest("header") as HTMLElement,
  );
  expect(await header.findByText("Raw material")).toBeTruthy();
  expect(header.getByText(RAW_HINT)).toBeTruthy();
  // Take is on every candidate except the built, current pick, as in every set.
  expect(within(tile(2)).queryByRole("button", { name: "Take candidate 2" })).toBeNull();
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }));
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "picked", number: 5, makeCurrent: true },
    ]),
  );
  await waitFor(() => expect(notices()[0]?.state).toBe("done"));
  expect(notice().getByText(UNBUILT)).toBeTruthy();
  expect(notice().queryByRole("link", { name: "Open asset" })).toBeNull();

  // You stay in the set: the band says the same while #5 is not built. The pick has no Take, the built favorite does
  // (its version would become current again).
  const band = within(await screen.findByRole("region", { name: "Decided" }));
  expect(router.state.location.pathname).toBe(PATH);
  expect(band.getByText("Decided: #5 picked")).toBeTruthy();
  expect(band.getByText(UNBUILT)).toBeTruthy();
  await waitFor(() => expect(tileLink(5).getAttribute("aria-label")).toBe("Candidate 5, Picked"));
  expect(within(tile(5)).queryByRole("button", { name: "Take candidate 5" })).toBeNull();
  expect(within(tile(2)).getByRole("button", { name: "Take candidate 2" })).toBeTruthy();
  // `n` does not take the unbuilt pick either.
  for (let i = 1; i < 5; i++) key("ArrowRight");
  expect(highlighted()).toBe("5");
  key("n");
  await settled();
  expect(heldActions.getSnapshot().filter((a) => a.state === "held")).toEqual([]);
});

test("raw set: Looks good on an unbuilt, rejected pick only confirms it; the notice says the asset stays", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, {
    ...RAW,
    choices: {
      set1: {
        ...RAW.choices.set1,
        pick: 5,
        decision: {
          kind: "none",
          pick: { number: 5, ref: "moonbase/anchor", version: null, url: null },
          favorite: 2,
          reasons: [],
          note: "",
          by: null,
          at: "2026-11-04T09:00:00.000Z",
        },
      },
    },
  });
  // “None fits” waits for no build: the band says nothing about it.
  const band = within(screen.getByRole("region", { name: "Decided" }));
  expect(band.getByText("Decided: none fits")).toBeTruthy();
  expect(band.queryByText(UNBUILT)).toBeNull();
  fireEvent.click(bar().getByRole("button", { name: /^Looks good/ }));
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "picked", number: 5, makeCurrent: false },
    ]),
  );
  await waitFor(() => expect(notices()[0]?.state).toBe("done"));
  expect(notice().getByText(UNBUILT)).toBeTruthy();
  expect(router.state.location.pathname).toBe(PATH);
});

test("raw set in German: mark, notice and the band", async () => {
  await open(PATH, {
    ...RAW,
    choices: {
      set1: {
        ...RAW.choices.set1,
        pick: 5,
        decision: {
          kind: "picked",
          pick: { number: 5, ref: "moonbase/anchor", version: null, url: null },
          favorite: 2,
          reasons: [],
          note: "",
          by: null,
          at: "2026-11-04T09:00:00.000Z",
        },
      },
    },
  });
  await i18n.changeLanguage("de");
  try {
    expect(await screen.findByText("Rohmaterial")).toBeTruthy();
    expect(
      screen.getByText(
        "Aus dem gewählten Kandidaten baut der Agent das Asset. Kiste kopiert keinen Kandidaten ins Asset.",
      ),
    ).toBeTruthy();
    const band = within(screen.getByRole("region", { name: "Entschieden" }));
    expect(band.getByText("Entschieden: #5 gewählt")).toBeTruthy();
    expect(
      band.getByText(
        "Das Asset bleibt, wie es ist, bis der Agent daraus eine neue Version gebaut hat.",
      ),
    ).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("an action that goes out by itself after the 5 s also has `keepalive`: it survives a reload right after", async () => {
  fakeTimers();
  const { calls } = await open(PATH, FAVORITE);
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }));
  await elapse();
  await waitFor(() =>
    expect(
      calls
        .filter((c) => c.route === "PUT /candidate-sets/set1/decision")
        .map((c) => [c.body, c.keepalive]),
    ).toEqual([[{ kind: "picked", number: 5, makeCurrent: true }, true]]),
  );
});

test("leaving the page (reload) within the 5 s sends the action at once, with `keepalive`", async () => {
  fakeTimers();
  const { calls } = await open(PATH, FAVORITE);
  fireEvent.click(bar().getByRole("button", { name: /^Looks good/ }));
  await waitFor(() => expect(notices()[0]?.state).toBe("held"));
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
  await waitFor(() =>
    expect(
      calls
        .filter((c) => c.route === "PUT /candidate-sets/set1/decision")
        .map((c) => [c.body, c.keepalive]),
    ).toEqual([[{ kind: "picked", number: 2, makeCurrent: false }, true]]),
  );
  // The 5 s after that send nothing again.
  await elapse(HOLD_MS);
  expect(actions(calls)).toHaveLength(1);
});

test("as soon as the page is hidden (phone: app switched, locked), the action goes out at once", async () => {
  fakeTimers();
  const { calls } = await open(PATH, FAVORITE);
  fireEvent.click(bar().getByRole("button", { name: /^Looks good/ }));
  await waitFor(() => expect(notices()[0]?.state).toBe("held"));
  // Becoming visible again changes nothing.
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await settled();
  expect(actions(calls)).toEqual([]);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() =>
      expect(
        calls
          .filter((c) => c.route === "PUT /candidate-sets/set1/decision")
          .map((c) => [c.body, c.keepalive]),
      ).toEqual([[{ kind: "picked", number: 2, makeCurrent: false }, true]]),
    );
  } finally {
    visibility.mockRestore();
  }
  await elapse(HOLD_MS);
  expect(actions(calls)).toHaveLength(1);
});

test("sign-out sends waiting actions first; if one fails, you stay signed in and see it", async () => {
  fakeTimers();
  const { calls } = await open(PATH, {
    ...FAVORITE,
    conflicts: { "PUT /candidate-sets/set1/decision": "set_decided" },
  });
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }));
  await waitFor(() => expect(notices()[0]?.state).toBe("held"));
  const signOut = async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "User menu" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
  };
  await signOut();
  const dialog = within(await screen.findByRole("dialog", { name: "Sign-out failed" }));
  expect(
    dialog.getByText(/^Someone else decided this set in the meantime\. An action on a set/),
  ).toBeTruthy();
  expect(calls.map((c) => c.route)).not.toContain("POST /auth/logout");
  expect(notices()[0]).toMatchObject({ state: "failed" });
  // A second sign-out forgets them.
  fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Sign in" });
  expect(actions(calls)).toHaveLength(1);
  expect(notices()).toEqual([]);
});

test("of several waiting actions one notice is shown (the latest, “+n more”), Undo takes it back; an error stays visible", async () => {
  fakeTimers();
  await open(PATH, {
    ...FAVORITE,
    conflicts: { "PUT /candidate-sets/set1/decision": "set_decided" },
  });
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }));
  await elapse();
  await waitFor(() => expect(notices()[0]?.state).toBe("failed"));
  // Four quick decisions on other sets, e.g. while working through the questions from Start.
  act(() => {
    for (const n of [1, 2, 3, 4]) {
      heldActions.hold({
        kind: "pass",
        target: {
          kind: "set",
          id: `other${n}`,
          projectSlug: "moonbase",
          slug: `run-${n}`,
          name: `Run ${n}`,
        },
        number: 1,
        body: { kind: "picked", number: 1, makeCurrent: false },
        from: PATH,
      });
    }
  });
  // No stack over the page: the error (with “Try again” or the way to the set) and the latest waiting one.
  expect(notices().map((n) => n.state)).toEqual(["failed", "held"]);
  const lead = () =>
    within(document.querySelector("[data-slot=held-notice][data-state=held]") as HTMLElement);
  expect(lead().getByText(/Run 4/)).toBeTruthy();
  expect(lead().getByText(/\+3 more/)).toBeTruthy();
  fireEvent.click(lead().getByRole("button", { name: "Undo" }));
  // Undo took back the latest; now the one before it is shown.
  expect(heldActions.getSnapshot().some((a) => a.target.name === "Run 4")).toBe(false);
  expect(lead().getByText(/Run 3/)).toBeTruthy();
  expect(lead().getByText(/\+2 more/)).toBeTruthy();
});

test("+ Keep on #3: name from the file name, you stay in the set; the tile shows “Keeping …” first, then “Kept”", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, NEXT);
  fireEvent.click(within(tile(3)).getByRole("button", { name: "Keep candidate 3" }));
  expect(router.state.location.pathname).toBe(PATH);
  await waitFor(() =>
    expect(tileLink(3).getAttribute("aria-label")).toBe("Candidate 3, Keeping …"),
  );
  expect(within(tile(3)).queryByRole("button", { name: "Keep candidate 3" })).toBeNull();
  expect(notices()[0]?.text).toContain("Kept: #3 · Anchor Run");
  await elapse();
  await waitFor(() =>
    expect(actions(calls)).toEqual([
      {
        route: "POST /candidate-sets/set1/promote",
        body: { ids: ["set1-v3"], target: { kind: "new-asset", name: "anchor_3" } },
        key: expect.any(String),
      },
    ]),
  );
  await waitFor(() => expect(tileLink(3).getAttribute("aria-label")).toBe("Candidate 3, Kept"));
  expect(
    within(tile(3)).getByRole("link", { name: "Kept as moonbase/anchor_3" }).getAttribute("href"),
  ).toBe("/p/moonbase/a/anchor_3");
  expect((await notice().findByRole("link", { name: "Open asset" })).getAttribute("href")).toBe(
    "/p/moonbase/a/anchor_3",
  );
  // A pushed-aside favorite can be kept too; the pick cannot.
  expect(within(tile(2)).queryByRole("button", { name: "Keep candidate 2" })).toBeNull();
  expect(router.state.location.pathname).toBe(PATH);
});

test("None fits …: five reasons and the note, no confirmation; `none` with reasons in list order; you stay on the page", async () => {
  fakeTimers();
  // Another set waits: you still stay here (ADR 0021).
  const { calls, router } = await open(PATH, NEXT);
  key("x");
  const dialog = within(await screen.findByRole("dialog", { name: "None fits" }));
  expect(dialog.getByText("Tell Agent what is wrong. The pick #2 is rejected.")).toBeTruthy();
  expect(dialog.getAllByRole("button", { pressed: false }).map((b) => b.textContent)).toEqual([
    "Proportions",
    "Style",
    "Level of detail",
    "Prompt misunderstood",
    "Technical problems",
  ]);
  // No “reject all” checkbox, no agent preview.
  expect(dialog.queryByRole("checkbox")).toBeNull();
  expect(dialog.queryByText(/reads/)).toBeNull();
  const note = dialog.getByRole("textbox", { name: "Note for Agent (optional)" });
  await waitFor(() => expect(document.activeElement).toBe(note));
  fireEvent.click(dialog.getByRole("button", { name: "Style" }));
  fireEvent.click(dialog.getByRole("button", { name: "Proportions" }));
  fireEvent.change(note, { target: { value: "  All too dark  " } });
  press(note, { key: "Enter", metaKey: true });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(notices()[0]?.text).toContain("None fits · Anchor Run");
  expect(screen.queryByRole("region", { name: "Decided" })).toBeNull();
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "none", reasons: ["proportions", "style"], note: "All too dark" },
    ]),
  );
  // Arrived: you are still on the set's page, the band shows the decision.
  expect(router.state.location.pathname).toBe(PATH);
  const band = within(await screen.findByRole("region", { name: "Decided" }));
  expect(band.getByText("Decided: none fits")).toBeTruthy();
  expect(router.state.location.pathname).toBe(PATH);
});

test("a late error (409 `set_decided`) stays, with “To the set” and “Try again” with the same key", async () => {
  fakeTimers();
  const state: FakeState = {
    loggedIn: true,
    projects: [SPACE],
    assets: [SET, TARGET],
    versions: FAVORITE.versions,
    choices: FAVORITE.choices,
    conflicts: { "PUT /candidate-sets/set1/decision": "set_decided" },
  };
  const calls = fakeServer(state);
  renderApp(PATH);
  await screen.findByRole("list", { name: "Candidates" });
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }));
  await elapse();
  await waitFor(() => expect(notices()[0]?.state).toBe("failed"));
  expect(notices()[0]?.text).toContain("Not saved: Taken: #5 · Anchor Run");
  expect(notice().getByText("Someone else decided this set in the meantime.")).toBeTruthy();
  expect(notice().getByRole("link", { name: "To the set" }).getAttribute("href")).toBe(PATH);
  expect(notice().queryByRole("button", { name: "Undo" })).toBeNull();
  // It stays until you close it or try again.
  await elapse(60_000);
  expect(notices()[0]?.state).toBe("failed");

  state.conflicts = {};
  fireEvent.click(notice().getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(notices()[0]?.state).toBe("done"));
  const [first, second] = calls.filter((c) => c.route === "PUT /candidate-sets/set1/decision");
  expect(second?.headers.get("idempotency-key")).toBe(first?.headers.get("idempotency-key"));
  expect(second?.body).toEqual({ kind: "picked", number: 5, makeCurrent: true });
  // Closing the notice that has focus gives focus back to where it came from instead of dropping it on the page.
  const from = within(tile(3)).getAllByRole("link")[0] as HTMLElement;
  from.focus();
  const close = notice().getByRole("button", { name: "Close" });
  close.focus();
  fireEvent.click(close);
  expect(notices()).toEqual([]);
  expect(document.activeElement).toBe(from);
});

test("a decided set shows the slim band without revoking; all actions remain", async () => {
  await open(PATH, {
    ...FAVORITE,
    choices: {
      set1: {
        ...FAVORITE.choices.set1,
        pick: 7,
        decision: {
          kind: "none",
          pick: { number: 7, ref: "moonbase/anchor", version: 2, url: "x" },
          favorite: 2,
          reasons: ["style", "detail"],
          note: "Too much rust.",
          by: { id: "u1", handle: "alex", name: "Alex", kind: "human" },
          at: "2026-11-04T09:00:00.000Z",
        },
      },
    },
  });
  const band = within(screen.getByRole("region", { name: "Decided" }));
  expect(band.getByText("Decided: none fits")).toBeTruthy();
  expect(band.getByText(/Alex · .* · Reasons: Style, Level of detail/)).toBeTruthy();
  expect(band.getByText("Too much rust.")).toBeTruthy();
  expect(band.queryByRole("button")).toBeNull();
  // The rejected pick carries “Rejected”; Take, Keep, Looks good and None fits remain.
  expect(tileLink(7).getAttribute("aria-label")).toBe("Candidate 7, Rejected");
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite");
  expect(within(tile(2)).getByRole("button", { name: "Take candidate 2" })).toBeTruthy();
  expect(bar().getByRole("button", { name: /^Looks good/ })).toBeTruthy();
  expect(bar().getByRole("button", { name: /^None fits/ })).toBeTruthy();
});

test("without an author (admin token, old promotion without author) the band names nobody, not even “Admin”", async () => {
  await open(PATH, {
    ...FAVORITE,
    choices: {
      set1: {
        ...FAVORITE.choices.set1,
        decision: {
          kind: "picked",
          pick: { number: 2, ref: "moonbase/anchor", version: 1, url: "x" },
          favorite: null,
          reasons: [],
          note: "",
          by: null,
          at: "2026-10-19T09:00:00.000Z",
        },
      },
    },
  });
  const band = screen.getByRole("region", { name: "Decided" });
  expect(band.textContent).toMatch(/^Decided: #2 picked · [^·]+$/);
  expect(band.textContent).not.toContain("Admin");
});

test("keyboard: n takes, b keeps the highlighted candidate, both do nothing on the pick; p means Looks good", async () => {
  fakeTimers();
  const { router } = await open(PATH, FAVORITE);
  expect(highlighted()).toBe("1");
  key("b");
  await waitFor(() =>
    expect(tileLink(1).getAttribute("aria-label")).toBe("Candidate 1, Keeping …"),
  );
  key("ArrowRight"); // 2: the pick
  key("n");
  key("b");
  await settled();
  expect(notices().map((n) => n.text)).toEqual(["Kept: #1 · Anchor RunUndo"]);
  key("ArrowRight"); // 3
  key("n");
  // Both wait: the notice shows the latest and counts the other.
  expect(notices().map((n) => n.text)).toEqual(["Taken: #3 · Anchor Run · +1 moreUndo"]);
  await settled();
  expect(router.state.location.pathname).toBe(PATH);
  cleanup();

  const again = await open(PATH, FAVORITE);
  key("p");
  expect(notices().map((n) => n.text)).toEqual(["Looks good: #2 · Anchor RunUndo"]);
  await settled();
  expect(again.router.state.location.pathname).toBe(PATH);
});

test("single view: image, seed, prompt, file name, comments, marks, Take (n) and Keep (b); no status", async () => {
  const { calls } = await openSingle(2, FAVORITE);
  // The image via the detail page's viewer (ImageDisplay): the stage does not take focus by itself. It names the
  // candidate, not only the set: every candidate shows on the same stage.
  const stage = await screen.findByRole("application", {
    name: "Image view: Candidate 2 of Anchor Run",
  });
  expect(document.activeElement).not.toBe(stage);
  expect(screen.getByText("1002")).toBeTruthy(); // Seed
  expect(screen.getByText("anchor variant 2")).toBeTruthy(); // Prompt
  expect(screen.getByText("anchor_2.png")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Metadata" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Comments" })).toBeTruthy();
  await waitFor(() =>
    expect(calls.some((c) => c.route === "GET /assets/set1/versions/2/renditions")).toBe(true),
  );
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  // The pick: marks, but neither Take nor Keep; before a decision the favorite leads to its version.
  expect(screen.getByText("Agent's favorite")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Agent's favorite: version 1 of moonbase/anchor" }),
  ).toBeTruthy();
  expect(screen.queryByText("Picked")).toBeNull();
  expect(screen.queryByRole("button", { name: "Take candidate 2" })).toBeNull();
  key("ArrowRight");
  await heading(3);
  const take = screen.getByRole("button", { name: "Take candidate 3" });
  expect(take.getAttribute("aria-keyshortcuts")).toBe("n");
  expect(
    screen.getByRole("button", { name: "Keep candidate 3" }).getAttribute("aria-keyshortcuts"),
  ).toBe("b");
  key("b");
  await waitFor(() => expect(notices()[0]?.text).toContain("Kept: #3"));
  // Keep stays in the single view; the button is gone while it waits.
  expect(screen.getByRole("heading", { name: "Candidate 3 of 12", level: 2 })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Keep candidate 3" })).toBeNull();
});

test("there is no selection any more; the cursor belongs to one set: switching to another starts it anew", async () => {
  const other = hit("moonbase", "Wing Run", {
    id: "set2",
    kind: "candidate_set",
    currentVersion: 3,
  });
  const { router } = await open(PATH, {
    assets: [SET, other],
    versions: { set1: candidates(), set2: [1, 2, 3].map((n) => candidate("set2", n)) },
  });
  const go = (set: string) =>
    act(() =>
      router.navigate({ to: "/p/$project/sets/$set", params: { project: "moonbase", set } }),
    );
  await go("wing-run");
  await waitFor(() => expect(numbers()).toEqual([1, 2, 3]));
  await go("anchor-run");
  await waitFor(() => expect(numbers()).toHaveLength(12));
  key("ArrowRight");
  key("ArrowRight"); // 3
  expect(highlighted()).toBe("3");
  await go("wing-run");
  await screen.findByRole("heading", { name: "Wing Run", level: 1 });
  await waitFor(() => expect(numbers()).toEqual([1, 2, 3]));
  expect(highlighted()).toBe("1");
});

test("focus in a tile makes it the cursor, also on its buttons; Enter on the link belongs to the link", async () => {
  await open();
  const link = tileLink(5);
  fireEvent.focus(link);
  expect(highlighted()).toBe("5");
  // Enter on a link activates it (natively): the shortcut does not interfere.
  expect(press(link, { key: "Enter" })).toBe(true);
  const take = within(tile(6)).getByRole("button", { name: "Take candidate 6" });
  fireEvent.focus(take);
  expect(highlighted()).toBe("6");
  // Arrows still work, and focus in the grid follows the highlight.
  act(() => link.focus());
  expect(highlighted()).toBe("5");
  press(link, { key: "ArrowRight" });
  expect(highlighted()).toBe("6");
  expect(document.activeElement).toBe(tileLink(6));
});

test("keys trigger nothing in input fields and dialogs", async () => {
  await openSingle(5, FAVORITE);
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  // `c` opens the editor (the comment shortcuts apply here too); typing in it takes and keeps nothing.
  key("c");
  const editor = await comments.findByRole("textbox", { name: "New comment" });
  for (const name of ["n", "b", "p", "x", " ", "ArrowRight", "ArrowLeft", "Enter"]) {
    expect(press(editor, { key: name }), name).toBe(true);
  }
  press(editor, { key: "Escape" });
  await settled();
  expect(heldActions.getSnapshot()).toEqual([]);
  expect(screen.getByRole("heading", { name: "Candidate 5 of 12", level: 2 })).toBeTruthy();

  // Behind an open dialog (the help) they are inactive as well.
  press(document.body, { key: "?", shiftKey: true });
  const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  for (const name of ["n", "b", "p", "ArrowRight", "Escape"]) {
    press(within(dialog).getByRole("button", { name: "Close" }), { key: name });
  }
  expect(heldActions.getSnapshot()).toEqual([]);
  expect(screen.queryByRole("heading", { name: "Candidate 6 of 12" })).toBeNull();
});

test("on the image stage arrows and characters belong to the viewer, the stage does not get focus by itself", async () => {
  const { router } = await openSingle(5);
  const stage = await screen.findByRole("application", {
    name: "Image view: Candidate 5 of Anchor Run",
  });
  expect(document.activeElement).not.toBe(stage);
  // When focused, it handles arrows itself: no paging, no Take.
  stage.focus();
  press(stage, { key: "ArrowRight" });
  press(stage, { key: "n" });
  press(stage, { key: "Escape" });
  await settled();
  expect(router.state.location.search).toMatchObject({ c: 5 });
  expect(heldActions.getSnapshot()).toEqual([]);
  // Next to it, on the page, it works.
  key("ArrowRight");
  await screen.findByRole("heading", { name: "Candidate 6 of 12", level: 2 });
});

test("? lists the view's shortcuts: in the grid with Enter, n, b, p and x, in the single view with Esc", async () => {
  await open(PATH, FAVORITE);
  const keys = () =>
    within(screen.getByRole("dialog", { name: "Keyboard shortcuts" }))
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
  press(document.body, { key: "?", shiftKey: true });
  expect(keys()).toEqual([
    ["←", "Previous candidate"],
    ["→", "Next candidate"],
    ["Enter", "Open the candidate large"],
    ["n", "Take the candidate"],
    ["b", "Keep the candidate as its own asset"],
    ["p", "Looks good: confirm the pick"],
    ["x", "None fits …"],
    ["?", "Show this overview"],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  key("Enter");
  await screen.findByRole("heading", { name: "Candidate 1 of 12", level: 2 });
  press(document.body, { key: "?", shiftKey: true });
  const single = keys().map(([k]) => k);
  expect(single).toContain("Esc");
  expect(single).not.toContain("Enter");
});

test("header as on the asset page: back with the project name, the “…” menu with Move, Archive and Trash", async () => {
  await open();
  expect(screen.getByRole("link", { name: "Moonbase" }).getAttribute("href")).toBe("/p/moonbase");
  const menu = await assetMenu();
  expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Move",
    "Archive",
    "Move to trash",
  ]);
  // No buttons for these actions in the header any more.
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  for (const name of ["Move", "Archive", "Move to trash"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
});

test("header: archiving marks the set; Keep on an archived one fails understandably", async () => {
  fakeTimers();
  await open();
  const header = () =>
    within(screen.getByRole("heading", { level: 1 }).closest("header") as HTMLElement);
  expect(header().queryByText("Archived")).toBeNull();
  // Archive is in the “…” menu as on the asset page.
  await chooseAssetAction("Archive");
  expect(await header().findByText("Archived")).toBeTruthy();
  // The set stays readable; the server refuses Keep, the notice says what to do.
  fireEvent.click(within(tile(1)).getByRole("button", { name: "Keep candidate 1" }));
  await elapse();
  expect(await notice().findByText("This set is archived. Restore it first.")).toBeTruthy();
  await chooseAssetAction("Restore");
  await waitFor(() => expect(header().queryByText("Archived")).toBeNull());
});

test("the old finale address leads to the set's page", async () => {
  const { router } = await openHeader(`${PATH}/finale?c=1,2`);
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.pathname).toBe(PATH);
  expect(router.state.location.search).toEqual({});
});

test("all texts exist in German", async () => {
  fakeTimers();
  await open(PATH, FAVORITE);
  await i18n.changeLanguage("de");
  try {
    await screen.findByRole("list", { name: "Kandidaten" });
    expect(tileLink(2).getAttribute("aria-label")).toBe("Kandidat 2, Favorit des Agenten");
    expect(
      within(tile(2)).getByRole("link", {
        name: "Favorit des Agenten: Version 1 von moonbase/anchor",
      }),
    ).toBeTruthy();
    expect(within(tile(1)).getByRole("button", { name: "Kandidat 1 nehmen" }).textContent).toBe(
      "Nehmen",
    );
    expect(within(tile(1)).getByRole("button", { name: "Kandidat 1 behalten" }).textContent).toBe(
      "Behalten",
    );
    const decision = within(screen.getByRole("region", { name: "Entscheidung" }));
    expect(decision.getByText("Wahl: #2")).toBeTruthy();
    expect(decision.getByRole("button", { name: /^Passt/ })).toBeTruthy();
    expect(decision.getByRole("button", { name: /^Keiner passt …/ })).toBeTruthy();
    fireEvent.click(decision.getByRole("button", { name: /^Keiner passt …/ }));
    const dialog = within(await screen.findByRole("dialog", { name: "Keiner passt" }));
    expect(
      dialog.getByText("Sag Agent, was nicht stimmt. Die Wahl #2 wird verworfen."),
    ).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Stil" })).toBeTruthy();
    expect(dialog.getByRole("textbox", { name: "Notiz für Agent (optional)" })).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(within(tile(4)).getByRole("button", { name: "Kandidat 4 behalten" }));
    await waitFor(() => expect(notices()[0]?.text).toBe("Behalten: #4 · Anchor RunRückgängig"));
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("tile size selectable: small, medium, large; replaces the history entry", async () => {
  const { router } = await open();
  const sizes = within(screen.getByRole("radiogroup", { name: "Tile size" }));
  const grid = () => screen.getByRole("list", { name: "Candidates" });
  expect(sizes.getByRole("radio", { name: "Medium tiles" }).getAttribute("aria-checked")).toBe(
    "true",
  );

  fireEvent.click(sizes.getByRole("radio", { name: "Small tiles" }));
  await waitFor(() => expect(grid().className).toContain("minmax(8.5rem,1fr)"));
  expect(router.state.location.search).toMatchObject({ size: "s" });
  fireEvent.click(sizes.getByRole("radio", { name: "Large tiles" }));
  await waitFor(() => expect(grid().className).toContain("minmax(16rem,1fr)"));
  fireEvent.click(sizes.getByRole("radio", { name: "Medium tiles" }));
  await waitFor(() => expect(grid().className).toContain("minmax(11rem,1fr)"));
  // The default is not in the address, and the size is no step for the back button.
  expect(router.state.location.search.size).toBeUndefined();
  expect(router.history.length).toBe(1);
});

test("keyboard in the grid: arrows move the highlight, Enter opens, Esc returns to the same tile", async () => {
  const { router } = await open();
  expect(highlighted()).toBe("1");

  expect(key("ArrowRight")).toBe(false); // handled: no page scrolling
  key("ArrowRight");
  key("ArrowRight");
  expect(highlighted()).toBe("4");
  expect(announced()).toBe("Candidate 4");
  key("ArrowLeft");
  expect(highlighted()).toBe("3");
  // It stops at the edge.
  for (let i = 0; i < 5; i++) key("ArrowLeft");
  expect(highlighted()).toBe("1");
  for (let i = 0; i < 15; i++) key("ArrowRight");
  expect(highlighted()).toBe("12");
  for (let i = 0; i < 6; i++) key("ArrowLeft");
  expect(highlighted()).toBe("6");

  // Enter opens the single view of the highlighted candidate (a step for the back button) …
  expect(key("Enter")).toBe(false);
  await screen.findByRole("heading", { name: "Candidate 6 of 12", level: 2 });
  expect(router.state.location.search).toMatchObject({ c: 6 });
  expect(router.history.length).toBe(2);
  expect(screen.queryByRole("list", { name: "Candidates" })).toBeNull();
  // … Esc returns to the grid, to the tile last shown.
  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.search.c).toBeUndefined();
  expect(highlighted()).toBe("6");
});

test("focus: Enter into the single view puts it on the heading and announces the change", async () => {
  await open();
  key("ArrowRight");
  key("ArrowRight"); // 3
  expect(announced()).toBe("Candidate 3");

  key("Enter");
  const title = await heading(3);
  // The focused tile is gone: focus is on the heading, the tab order stays untouched.
  await waitFor(() => expect(document.activeElement).toBe(title));
  expect(title.getAttribute("tabindex")).toBe("-1");
  expect(announced()).toBe("Candidate 3 of 12");
  // From there the keys continue: arrows page, Esc goes back.
  key("ArrowRight");
  await heading(4);
  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
});

test("focus: a click on the tile also puts it on the heading; paging leaves it where it is", async () => {
  await open();
  fireEvent.click(tileLink(5));
  const title = await heading(5);
  await waitFor(() => expect(document.activeElement).toBe(title));

  // The filmstrip image keeps focus if it has it; the heading does not take it back.
  const next = film().getByRole("button", { name: "Candidate 6" });
  act(() => next.focus());
  fireEvent.click(next);
  await heading(6);
  expect(document.activeElement).toBe(film().getByRole("button", { name: "Candidate 6" }));
});

test("focus: opening the address sets none, neither in the grid nor in the single view", async () => {
  await open();
  expect(document.activeElement).toBe(document.body);
  cleanup();
  await openSingle(5);
  expect(document.activeElement).toBe(document.body);
});

test("focus: Esc back to the grid focuses the highlighted tile, also after paging", async () => {
  await open();
  for (let i = 0; i < 5; i++) key("ArrowRight"); // 6
  key("Enter");
  await heading(6);
  key("ArrowRight");
  await heading(7);

  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
  expect(highlighted()).toBe("7");
  await waitFor(() => expect(document.activeElement).toBe(tileLink(7)));
  // From there it continues: focus follows the highlight as with every change in the grid.
  key("ArrowLeft");
  expect(document.activeElement).toBe(tileLink(6));
});

test("focus: the “Back to overview” button and the browser's back button focus the tile as well", async () => {
  const { router } = await open();
  key("ArrowRight"); // 2
  key("Enter");
  await heading(2);
  fireEvent.click(screen.getByRole("button", { name: "Back to overview" }));
  await screen.findByRole("list", { name: "Candidates" });
  await waitFor(() => expect(document.activeElement).toBe(tileLink(2)));

  // A candidate opened by click, then the browser's back button.
  act(() => (document.activeElement as HTMLElement).blur());
  fireEvent.click(tileLink(4));
  await heading(4);
  act(() => router.history.back());
  await screen.findByRole("list", { name: "Candidates" });
  await waitFor(() => expect(document.activeElement).toBe(tileLink(4)));
});

test("Enter and Esc do not pile up history entries: Esc goes one step back", async () => {
  const { router } = await open();
  for (let round = 0; round < 3; round++) {
    key("Enter");
    await screen.findByRole("heading", { name: "Candidate 1 of 12", level: 2 });
    expect(router.history.length).toBe(2); // the grid and the single view
    key("Escape");
    await screen.findByRole("list", { name: "Candidates" });
    expect(router.state.location.search.c).toBeUndefined();
  }
  // The “Back to overview” button goes back too.
  fireEvent.click(screen.getAllByRole("link", { name: "Candidate 1" })[0] as HTMLElement);
  await screen.findByRole("heading", { name: "Candidate 1 of 12", level: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Back to overview" }));
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.history.length).toBe(2);
  expect(router.state.location.search.c).toBeUndefined();
});

test("keyboard in the single view: arrows page and replace the history entry; Esc goes back", async () => {
  const { router } = await openSingle(5);
  const title = (n: number) =>
    screen.findByRole("heading", { name: `Candidate ${n} of 12`, level: 2 });

  key("ArrowRight");
  await title(6);
  key("ArrowRight");
  await title(7);
  key("ArrowLeft");
  await title(6);
  expect(router.state.location.search).toMatchObject({ c: 6 });
  expect(announced()).toBe("Candidate 6 of 12");
  // Paging is no new step: the history has only the one entry.
  expect(router.history.length).toBe(1);
  // The filmstrip shows where you are; the digits select like it, without a new history step.
  expect(film().getByRole("button", { pressed: true }).getAttribute("aria-label")).toBe(
    "Candidate 6",
  );
  key("3");
  await title(3);
  expect(router.history.length).toBe(1);
  expect(film().getByRole("button", { pressed: true }).getAttribute("aria-label")).toBe(
    "Candidate 3",
  );
  key("ArrowRight");
  await title(4);
  key("ArrowRight");
  await title(5);
  key("ArrowRight");
  await title(6);

  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
  expect(highlighted()).toBe("6");
  expect(router.state.location.search.c).toBeUndefined();
});

test("arrows do nothing at the first and last candidate", async () => {
  const { router } = await openSingle(1);
  key("ArrowLeft");
  await settled();
  expect(router.state.location.search).toMatchObject({ c: 1 });
  cleanup();

  const last = await openSingle(12);
  key("ArrowRight");
  await settled();
  expect(last.router.state.location.search).toMatchObject({ c: 12 });
});

test("single view of a candidate that does not exist: notice and a way back", async () => {
  const { router } = await openHeader(`${PATH}?c=99`);
  expect(await screen.findByText("Candidate 99 does not exist")).toBeTruthy();
  // Without a candidate there is no right column: the header carries the description as in the contact sheet.
  const header = screen.getByRole("heading", { name: "Anchor Run", level: 1 }).closest("header");
  expect(
    within(header as HTMLElement).getByRole("button", { name: "Edit description" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Back to overview" }));
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.search.c).toBeUndefined();
});

test("large view on desktop: the description is in “About this set” and editable there, not for viewers", async () => {
  const { calls } = await openSingle(3);
  const facts = within(screen.getByRole("region", { name: "About this set" }));
  fireEvent.click(facts.getByRole("button", { name: "Edit description" }));
  const description = facts.getByRole("textbox", { name: "Description" });
  fireEvent.change(description, { target: { value: "Seeds 1001–1012" } });
  fireEvent.click(facts.getByRole("button", { name: "Save" }));
  expect(await facts.findByText("Seeds 1001–1012")).toBeTruthy();
  expect(calls.filter((c) => c.route === "PATCH /assets/set1").map((c) => c.body)).toEqual([
    { description: "Seeds 1001–1012" },
  ]);
  // The header above is a single line: without description.
  const header = screen.getByRole("heading", { name: "Anchor Run", level: 1 }).closest("header");
  expect(
    within(header as HTMLElement).queryByRole("button", { name: "Edit description" }),
  ).toBeNull();
  cleanup();

  await openSingle(3, {
    me: { isAdmin: false },
    projects: [project("moonbase", { name: "Moonbase", role: "viewer" })],
  });
  await roleLoaded("Moonbase");
  const read = within(screen.getByRole("region", { name: "About this set" }));
  expect(read.getByText("No description")).toBeTruthy();
  expect(read.queryByRole("button", { name: "Edit description" })).toBeNull();
});

test("comments on candidates: a new comment belongs to the candidate's number", async () => {
  const { calls } = await openSingle(7);
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status")).toBeNull());
  expect(comments.getByText("No comments on version 7 yet.")).toBeTruthy();

  fireEvent.click(comments.getByRole("button", { name: /Write a comment/ }));
  fireEvent.change(comments.getByRole("textbox", { name: "New comment" }), {
    target: { value: "The anchor chain is too thin" },
  });
  fireEvent.click(comments.getByRole("button", { name: "Comment" }));
  await comments.findByText("The anchor chain is too thin");
  const created = calls.find((c) => c.route === "POST /assets/set1/comments");
  expect(created?.body).toMatchObject({ body: "The anchor chain is too thin", version: 7 });
});

test("comments on candidates: resolve without the “Fixed in” choice, even if later candidates exist", async () => {
  const { calls } = await openSingle(5, {
    comments: [comment("set1", "cs1", { version: 5, body: "The anchor chain is too thin" })],
  });
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await comments.findByText("The anchor chain is too thin");

  // Candidates 6–12 come after the fifth but are not revisions that fix it: one tap resolves.
  fireEvent.click(comments.getByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(comments.queryByText("The anchor chain is too thin")).toBeNull());
  expect(comments.queryByLabelText("Fixed in")).toBeNull();
  expect(calls.filter((c) => c.route === "POST /comments/cs1/resolve").map((c) => c.body)).toEqual([
    {},
  ]);
});

test("header: edit name and description in place, the slug stays", async () => {
  const { calls } = await open();
  fireEvent.click(screen.getByRole("button", { name: "Edit name" }));
  const name = screen.getByRole("textbox", { name: "Name" });
  fireEvent.change(name, { target: { value: "Anchor Run 2" } });
  fireEvent.submit(name.closest("form") as HTMLFormElement);
  expect(await screen.findByRole("heading", { name: "Anchor Run 2", level: 1 })).toBeTruthy();
  expect(calls.filter((c) => c.route === "PATCH /assets/set1").map((c) => c.body)).toEqual([
    { name: "Anchor Run 2" },
  ]);

  fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
  const description = screen.getByRole("textbox", { name: "Description" });
  fireEvent.change(description, { target: { value: "Seeds 1001–1012" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Seeds 1001–1012")).toBeTruthy();
  // The address stays, so does the grid.
  expect(screen.getByRole("list", { name: "Candidates" })).toBeTruthy();
});

test("header: moving to another project opens the set at the new address", async () => {
  const { calls, router } = await open(PATH, {
    projects: [SPACE, project("starfield", { name: "Starfield" })],
  });
  await chooseAssetAction("Move");
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("heading", { name: "Move candidate set" })).toBeTruthy();
  fireEvent.change(dialog.getByLabelText("Target project"), { target: { value: "starfield" } });
  fireEvent.click(dialog.getByRole("button", { name: "Move" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/starfield/sets/anchor-run"));
  expect(calls.filter((c) => c.route === "POST /assets/set1/move").map((c) => c.body)).toEqual([
    { project: "starfield" },
  ]);
  expect(await screen.findByRole("list", { name: "Candidates" })).toBeTruthy();
});

test("200 candidates: all tiles and images lazy, the keyboard stays fast", async () => {
  const many = Array.from({ length: 200 }, (_, i) => candidate("set1", i + 1));
  await open(PATH, { versions: { set1: many } });

  expect(numbers()).toHaveLength(200);
  const images = [...document.querySelectorAll<HTMLImageElement>("li[data-number] img")];
  expect(images).toHaveLength(200);
  expect(
    images.every(
      (img) => img.getAttribute("loading") === "lazy" && img.getAttribute("decoding") === "async",
    ),
  ).toBe(true);
  const start = performance.now();
  for (let i = 0; i < 20; i++) key("ArrowRight");
  expect(highlighted()).toBe("21");
  // Every key re-renders 200 tiles; on a slow runner that takes about ten times as long as locally (over 5 s instead of
  // 0.5 s). The limit only catches a blow-up and must be generous; the test itself has a 30 s timeout.
  expect(performance.now() - start).toBeLessThan(20_000);
}, 30_000);

test("filmstrip: selects the candidate (replaces the history entry), the shown one is pressed, the favorite carries the mark", async () => {
  const { router } = await openSingle(5, FAVORITE);
  const pressed = () => film().getByRole("button", { pressed: true }).getAttribute("aria-label");
  expect(pressed()).toBe("Candidate 5");
  // The favorite says so in its name and carries the yellow mark; the others do not.
  const favorite = film().getByRole("button", { name: "Candidate 2, Agent's favorite" });
  expect(favorite.querySelector("[data-slot=filmstrip-favorite]")).not.toBeNull();
  const fifth = film().getByRole("button", { name: "Candidate 5" });
  expect(fifth.querySelector("[data-slot=filmstrip-favorite]")).toBeNull();
  const seventh = film().getByRole("button", { name: "Candidate 7" });
  expect(seventh.getAttribute("aria-keyshortcuts")).toBe("7");

  fireEvent.click(favorite);
  await heading(2);
  expect(router.state.location.search).toMatchObject({ c: 2 });
  expect(router.history.length).toBe(1);
  expect(pressed()).toBe("Candidate 2, Agent's favorite");
  expect(announced()).toBe("Candidate 2 of 12");
});

test("Before: the target's current version leads the filmstrip; it and `v` toggle the comparison, a candidate ends it", async () => {
  // Frame and image have a size (jsdom does not measure); otherwise the slider draws nothing.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  await openSingle(3, FAVORITE);
  const before = await film().findByRole("button", {
    name: "Before · v1, the current version of Anchor",
  });
  expect(before.getAttribute("aria-keyshortcuts")).toBe("v");
  // The key is shown on it: `V` (not `B`, that is “+ Keep”) and the target's version.
  expect(before.textContent).toBe("Vv1");
  expect(before.getAttribute("aria-pressed")).toBe("false");
  const note = () => document.querySelector("[data-slot=set-before]")?.textContent;
  const third = () => film().getByRole("button", { name: "Candidate 3" });
  expect(note()).toBeUndefined();

  fireEvent.click(before);
  expect(before.getAttribute("aria-pressed")).toBe("true");
  expect(note()).toBe("Before · v1: the current version of Anchor, compared with candidate #3");
  expect(third().getAttribute("aria-pressed")).toBe("false");
  // The verdict keys still apply to the candidate.
  expect(screen.getByRole("button", { name: "Take candidate 3" })).toBeTruthy();
  // In the slider the right side's alt text says whose candidate it is (the chip on the slider stays “#3”).
  expect(await screen.findByRole("img", { name: "Candidate 3 of Anchor Run" })).toBeTruthy();

  key("v");
  expect(note()).toBeUndefined();
  expect(third().getAttribute("aria-pressed")).toBe("true");
  key("v");
  expect(note()).toBeDefined();
  // Another candidate shows the candidate again.
  fireEvent.click(film().getByRole("button", { name: "Candidate 4" }));
  await heading(4);
  expect(note()).toBeUndefined();
});

test("Before is missing when the set has no target; `v` then does nothing", async () => {
  await openSingle(3);
  await settled();
  expect(film().queryByRole("button", { name: /^Before/ })).toBeNull();
  key("v");
  expect(document.querySelector("[data-slot=set-before]")).toBeNull();
});

test("large view: filmstrip, pick, Looks good, Take and None fits sit in the bar below the stage", async () => {
  await openSingle(3, FAVORITE);
  const decision = bar();
  expect(decision.getByRole("group", { name: "Filmstrip of the candidates" })).toBeTruthy();
  expect(decision.getByText("Pick: #2")).toBeTruthy();
  const pass = decision.getByRole("button", { name: /^Looks good/ });
  expect(pass.getAttribute("aria-keyshortcuts")).toBe("p");
  const none = decision.getByRole("button", { name: /^None fits/ });
  expect(none.getAttribute("aria-keyshortcuts")).toBe("x");
  fireEvent.click(pass, { detail: 1 });
  expect(notices().map((n) => n.text)).toEqual(["Looks good: #2 · Anchor RunUndo"]);
  fireEvent.click(decision.getByRole("button", { name: "Take candidate 3" }), { detail: 1 });
  expect(notices().map((n) => n.text)).toEqual(["Taken: #3 · Anchor RunUndo"]);
  fireEvent.click(none);
  expect(await screen.findByRole("dialog", { name: "None fits" })).toBeTruthy();
});

test("Before on a text set: the target's text without the candidate's line markers and without commenting on lines", async () => {
  const text = (path: string) => [
    { path, sha256: "a".repeat(64), role: "main" as const, size: 40, mime: "text/plain" },
  ];
  const textSet = { ...SET, type: "text" as const };
  const textTarget = { ...TARGET, type: "text" as const };
  const lines = comment(SET.id, "t1", {
    version: 3,
    body: "Too long",
    anchor: { kind: "lines", from: 1, to: 2, quote: "line one" },
  });
  server({
    assets: [textSet, textTarget],
    versions: {
      set1: candidates().map((c) => ({ ...c, files: text(`notes_${c.number}.txt`) })),
      [TARGET.id]: [version(TARGET.id, 1, { files: text("notes.txt") })],
    },
    choices: { set1: { favorite: 2, pick: 2, targetId: TARGET.id } },
    comments: [lines],
  });
  // The content comes from the file's address (stubbed after the fake server, which replaces `fetch` itself).
  const fake = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const address = input instanceof Request ? input.url : String(input);
      return /\/versions\/\d+\/files\//.test(address)
        ? new Response("line one\nline two\nline three")
        : fake(input, init);
    }),
  );
  try {
    renderApp(`${PATH}?c=3`);
    await heading(3);
    // On the candidate: comment on lines and the comment's marker.
    await screen.findByRole("region", { name: "Content of notes_3.txt" }, { timeout: 15_000 });
    expect(await screen.findByRole("button", { name: "Comment on lines" })).toBeTruthy();
    const marker = /^Lines 1–2: /;
    await waitFor(() =>
      expect(screen.queryAllByRole("button", { name: marker })).not.toHaveLength(0),
    );

    // Before: the target's text, without either (an anchor there would belong to the candidate, but the lines to the target).
    key("v");
    await screen.findByRole("region", { name: "Content of notes.txt" }, { timeout: 15_000 });
    expect(screen.queryByRole("region", { name: "Content of notes_3.txt" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Comment on lines" })).toBeNull();
    expect(screen.queryAllByRole("button", { name: marker })).toHaveLength(0);
  } finally {
    vi.unstubAllGlobals();
  }
}, 30_000);

test("large view: `v` toggles Before, `b` keeps the shown candidate; neither key does the other's job", async () => {
  await openSingle(3, FAVORITE);
  const note = () => document.querySelector("[data-slot=set-before]");
  await film().findByRole("button", { name: /^Before/ });
  key("v");
  expect(note()).not.toBeNull();
  expect(notices()).toEqual([]);
  key("b");
  await waitFor(() => expect(notices()[0]?.text).toContain("Kept: #3"));
  // Keep does not switch Before off; only `v` again.
  expect(note()).not.toBeNull();
  key("v");
  expect(note()).toBeNull();
  expect(notices()).toHaveLength(1);
});

test("Before on an audio set: no slider, the player shows the target's file", async () => {
  const wav = (path: string) => [
    { path, sha256: "b".repeat(64), role: "main" as const, size: 4096, mime: "audio/wav" },
  ];
  await openSingle(3, {
    assets: [
      { ...SET, type: "audio" },
      { ...TARGET, type: "audio" },
    ],
    versions: {
      set1: candidates().map((c) => ({ ...c, files: wav(`boom_${c.number}.wav`) })),
      [TARGET.id]: [version(TARGET.id, 1, { files: wav("boom.wav") })],
    },
    choices: { set1: { favorite: 2, pick: 2, targetId: TARGET.id } },
  });
  const view = () => document.querySelector("[data-slot=candidate-view]") as HTMLElement;
  await waitFor(() => expect(within(view()).getAllByText("boom_3.wav").length).toBeGreaterThan(0));
  fireEvent.click(await film().findByRole("button", { name: /^Before/ }));
  await waitFor(() => expect(within(view()).getAllByText("boom.wav").length).toBeGreaterThan(0));
  expect(screen.queryByRole("slider", { name: /^Comparison slider/ })).toBeNull();
  expect(document.querySelector("[data-slot=set-before]")?.textContent).toBe(
    "Before · v1: the current version of Anchor, compared with candidate #3",
  );
}, 30_000);
