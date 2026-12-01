import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CastEntry } from "@/lib/cast";
import { HOLD_MS } from "@/lib/held-actions";
import { PASS_TIMING } from "@/lib/pass";
import { candidate } from "./test-candidates";
import {
  type Call,
  castEntry,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  version,
} from "./test-utils";

// The pass (ADR 0025, section 4): a project's new assets one after another, verdicts by keyboard.

/** What `play()` played (the file's URL); jsdom plays nothing. */
let played: string[] = [];
beforeEach(() => {
  played = [];
  // The verdict key lock (300 ms after appearing) and the drawing before moving on (0.4 s) have their own tests;
  // otherwise the tests judge and move on at once.
  PASS_TIMING.verdictKeyDelayMs = 0;
  PASS_TIMING.markDrawMs = 0;
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    played.push(new URL(this.src).pathname);
    return Promise.resolve();
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SPACE = project("moonbase", { name: "Moonbase" });
const RUN = {
  id: "set-boom",
  ref: "moonbase/boom-run",
  name: "Boom, run",
  candidates: 3,
  favorite: 1,
  pick: 1,
  decision: null,
  raw: false,
  note: "",
};
const BOOM = castEntry("moonbase", "Boom", {
  state: "new",
  type: "audio",
  currentVersion: 3,
  compareVersion: 2,
  currentRun: RUN,
  runs: 1,
  note: "Shorter explosion, less reverb.",
  usage: {
    state: "in_game",
    version: 2,
    path: "sfx/boom.wav",
    morePaths: 0,
    until: null,
    consumer: "default",
    consumers: 1,
  },
});
const HISS = castEntry("moonbase", "Hiss", { state: "new", type: "audio", runs: 2 });
const BANG = castEntry("moonbase", "Bang", {
  state: "new",
  type: "audio",
  currentVersion: 2,
  compareVersion: 1,
});
const HERO = castEntry("moonbase", "Hero", { state: "new", type: "image" });

const wav = (assetId: string, n: number, name: string) =>
  version(assetId, n, {
    files: [
      {
        path: `${name}${n}.wav`,
        sha256: "a".repeat(64),
        role: "main",
        size: 10,
        mime: "audio/wav",
      },
    ],
  });
const wavCandidate = (n: number) =>
  candidate(RUN.id, n, {
    files: [
      {
        path: `candidate${n}.wav`,
        sha256: "b".repeat(64),
        role: "main",
        size: 10,
        mime: "audio/wav",
      },
    ],
  });

// The server returns the image before the sounds; the list (and so the pass) sorts by type: 'Audio' before 'Image'.
function server(items: CastEntry[] = [HERO, BOOM, HISS, BANG], fields: Partial<FakeState> = {}) {
  return fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { moonbase: { items, syncedAt: "2026-11-28T08:00:00.000Z" } },
    assets: [
      hit("moonbase", "Boom", { type: "audio", currentVersion: 3 }),
      hit("moonbase", "Hiss", { type: "audio" }),
      hit("moonbase", "Bang", { type: "audio", currentVersion: 2 }),
      hit("moonbase", "Hero"),
      hit("moonbase", "Boom, run", { id: RUN.id, kind: "candidate_set" }),
    ],
    versions: {
      [BOOM.assetId]: [1, 2, 3].map((n) => wav(BOOM.assetId, n, "boom")),
      [HISS.assetId]: [wav(HISS.assetId, 1, "hiss")],
      [BANG.assetId]: [1, 2].map((n) => wav(BANG.assetId, n, "bang")),
      [HERO.assetId]: [version(HERO.assetId, 1)],
      [RUN.id]: [1, 2, 3].map(wavCandidate),
    },
    choices: { [RUN.id]: { favorite: 1, pick: 1 } },
    ...fields,
  });
}

const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
const elapse = (ms = HOLD_MS) => act(() => vi.advanceTimersByTimeAsync(ms));
/** A key press where the focus is (as in the browser). */
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
/** A mouse click (`detail` 1; `fireEvent.click` alone clicks like the keyboard, with 0). */
const mouseClick = (element: HTMLElement) => fireEvent.click(element, { detail: 1 });
const asset = (name: string) => screen.findByRole("heading", { level: 1, name });
const variants = () => within(screen.getByRole("group", { name: "Variants" }));
const verdictCalls = (calls: Call[]) =>
  calls
    .filter((c) => /^(PUT \/candidate-sets|POST \/assets\/[^/]+\/versions)/.test(c.route))
    .map((c) => ({ route: c.route, body: c.body }));
/** The counter below the progress. */
const tally = () => document.querySelector("[data-slot=pass-tally]")?.textContent;
/** The marker strokes on the stage: kind and whether drawn. */
const stageMarks = () =>
  [...document.querySelectorAll("[data-slot=pass-marks] [data-slot=verdict-mark]")].map((mark) => ({
    kind: mark.getAttribute("data-kind"),
    draw: mark.hasAttribute("data-draw"),
  }));
const progress = () =>
  within(screen.getByRole("navigation", { name: "Progress" }))
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label"));

test("entry: 'Start pass · n' in the header, with the list's type filter; next to it '… mark as seen'", async () => {
  server();
  renderApp("/p/moonbase?type=audio");
  // The same name in the header and in the dock below the list; both carry the type filter.
  const starts = await screen.findAllByRole("link", { name: "Start pass, 3 new" });
  expect(starts.map((start) => start.getAttribute("href"))).toEqual([
    "/p/moonbase/durchgang?type=audio",
    "/p/moonbase/durchgang?type=audio",
  ]);
  expect(screen.getByRole("button", { name: "Mark 4 in the project as seen" })).toBeTruthy();
});

test("per asset: progress, name, in-game path, note, previous and the run's candidates with the favorite", async () => {
  server();
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  expect(screen.getByText("1 of 4")).toBeTruthy();
  expect(progress()).toEqual(["Boom: open", "Hiss: open", "Bang: open", "Hero: open"]);
  expect(screen.getByText("sfx/boom.wav")).toBeTruthy();
  expect(screen.getByText("Shorter explosion, less reverb.")).toBeTruthy();
  expect(variants().getByRole("button", { name: "Before · v2" })).toBeTruthy();
  await variants().findByRole("button", { name: "Candidate 1, favorite of Agent" });
  expect(variants().getByRole("button", { name: "Candidate 2" })).toBeTruthy();
  expect(
    variants()
      .getAllByRole("button")
      .map((b) => b.dataset.item),
  ).toEqual(["old", "1", "2", "3"]);
  // Without a gesture on the page nothing plays by itself; the button stays.
  expect(played).toEqual([]);
  expect(screen.getByRole("button", { name: "Play: Current · v3" })).toBeTruthy();
});

test("the consumer precedes the in-game path unless it is called `default` (ADR 0026)", async () => {
  server([{ ...BOOM, usage: { ...BOOM.usage, consumer: "sketchpad-spiel" } }]);
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  expect(screen.getByText("sketchpad-spiel · sfx/boom.wav")).toBeTruthy();
});

test("`default` next to a second consumer is shown by name (ADR 0026)", async () => {
  server([{ ...BOOM, usage: { ...BOOM.usage, morePaths: 1, consumers: 2 } }]);
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  expect(screen.getByText("default · sfx/boom.wav")).toBeTruthy();
});

test("without a run for the current version: no candidates, 'Current' and a link to the runs; previous disabled without a comparison", async () => {
  server();
  renderApp("/p/moonbase/durchgang?at=hiss");
  await asset("Hiss");
  expect(
    variants()
      .getAllByRole("button")
      .map((b) => b.dataset.item),
  ).toEqual(["old", "current"]);
  expect(variants().getByRole("button", { name: "Before" }).hasAttribute("disabled")).toBe(true);
  expect(variants().getByRole("button", { name: "Current · v1" })).toBeTruthy();
  expect(variants().getByRole("link", { name: "2 runs" }).getAttribute("href")).toBe(
    "/p/moonbase/a/hiss",
  );
});

test("keyboard: 2 and Enter take candidate 2, the next follows and plays; X rejects; after the last verdict the summary; after 5 s all verdicts go out", async () => {
  fakeTimers();
  const calls = server();
  const router = renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  await variants().findByRole("button", { name: "Candidate 2" });

  press("2");
  expect(variants().getByRole("button", { name: "Candidate 2" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(screen.getByRole("button", { name: "Take #2" })).toBeTruthy();
  await waitFor(() =>
    expect(played).toEqual([`/api/v1/assets/${RUN.id}/versions/2/files/candidate2.wav`]),
  );
  press("Enter");
  await asset("Hiss");
  expect(screen.getByText("2 of 4")).toBeTruthy();
  await waitFor(() => expect(router.state.location.search).toEqual({ at: "hiss" }));
  // The next one's sound plays at once (there was a gesture).
  await waitFor(() =>
    expect(played.at(-1)).toBe(`/api/v1/assets/${HISS.assetId}/versions/1/files/hiss1.wav`),
  );

  press("Enter");
  await asset("Bang");
  press("x");
  const reject = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  fireEvent.change(reject.getByRole("textbox"), { target: { value: "zu laut" } });
  fireEvent.click(reject.getByRole("button", { name: "Reject" }));
  await asset("Hero");
  // An image is shown by the image viewer.
  await waitFor(() =>
    expect(
      [...document.querySelectorAll<HTMLImageElement>("[data-slot=pass-stage] img")].map(
        (img) => new URL(img.src).pathname,
      ),
    ).toContain(`/api/v1/assets/${HERO.assetId}/versions/1/files/hull.png`),
  );
  press("Enter");

  const end = await screen.findByRole("heading", { level: 1, name: "4 assets judged" });
  expect(end).toBeTruthy();
  expect(screen.getByText("2 confirmed, 1 repicked, 1 none fits, 0 commented.")).toBeTruthy();
  const toAgent = document.querySelector("[data-slot=pass-to-agent]") as HTMLElement;
  expect([...toAgent.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
    "Boom: Picked: #2 instead of #1",
    "Bang: None fits",
  ]);
  expect(progress()).toEqual([
    "Boom: Picked: #2",
    "Hiss: Looks good",
    "Bang: None fits",
    "Hero: Looks good",
  ]);
  expect(verdictCalls(calls)).toEqual([]);

  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      {
        route: `PUT /candidate-sets/${RUN.id}/decision`,
        body: { kind: "picked", number: 2, makeCurrent: true },
      },
      { route: `POST /assets/${HISS.assetId}/versions/1/status`, body: { status: "approved" } },
      {
        route: `POST /assets/${BANG.assetId}/versions/2/status`,
        body: { status: "rejected", reason: "zu laut" },
      },
      { route: `POST /assets/${HERO.assetId}/versions/1/status`, body: { status: "approved" } },
    ]),
  );
  // The snapshot stays: the summary stands although the server would have nothing new any more.
  expect(screen.getByRole("heading", { level: 1, name: "4 assets judged" })).toBeTruthy();
});

test("B plays the comparison version, Space pauses and resumes, arrows page through", async () => {
  server();
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  press("b");
  await waitFor(() =>
    expect(played).toEqual([`/api/v1/assets/${BOOM.assetId}/versions/2/files/boom2.wav`]),
  );
  expect(variants().getByRole("button", { name: "Before · v2" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  press(" ");
  await waitFor(() => expect(played).toHaveLength(2));
  press("ArrowRight");
  await asset("Hiss");
  press("ArrowLeft");
  await asset("Boom");
  // Going back shows the current version again.
  expect(screen.getByRole("button", { name: /^(Play|Pause): Current · v3$/ })).toBeTruthy();
});

test("the keyboard help (`?` and the header button) lists all pass shortcuts; the candidate digits in one line", async () => {
  server();
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  await variants().findByRole("button", { name: "Candidate 3" });
  expect(await helpRows()).toEqual([
    ["Esc", "Back to the project page"],
    ["Space", "Play or pause"],
    ["b", "Play the version before"],
    ["1–3", "Select and play a candidate"],
    ["Enter", "Looks good, or take the selected candidate"],
    ["x", "None fits"],
    ["c", "Comment"],
    ["←", "Previous asset"],
    ["→", "Next asset"],
    ["?", "Show this overview"],
  ]);
  // No permanently visible row of keys below the stage any more.
  expect(document.querySelector("[data-slot=pass-keys]")).toBeNull();
  const button = screen.getByRole("button", { name: "Show keyboard shortcuts" });
  expect(button.getAttribute("aria-keyshortcuts")).toBe("?");
  fireEvent.click(button);
  expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
});

test("the film strip: favorite with a badge, a shortcut per frame, one tab stop per frame; the arrows keep paging through the pass", async () => {
  server();
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  const favorite = await variants().findByRole("button", {
    name: "Candidate 1, favorite of Agent",
  });
  expect(favorite.querySelector("[data-slot=filmstrip-favorite]")).toBeTruthy();
  expect(
    variants()
      .getByRole("button", { name: "Candidate 2" })
      .querySelector("[data-slot=filmstrip-favorite]"),
  ).toBeNull();
  expect(
    variants()
      .getAllByRole("button")
      .map((b) => [
        b.getAttribute("aria-keyshortcuts"),
        b.getAttribute("aria-pressed"),
        b.tabIndex,
      ]),
  ).toEqual([
    ["b", "false", 0],
    // Initially the stage shows the current version, the copy of pick #1: it carries the frame.
    ["1", "true", 0],
    ["2", "false", 0],
    ["3", "false", 0],
  ]);
  // Selected by click: white frame (`aria-pressed`); an arrow on the image pages to the next asset.
  const second = variants().getByRole("button", { name: "Candidate 2" });
  second.focus();
  fireEvent.click(second, { detail: 0 });
  expect(second.getAttribute("aria-pressed")).toBe("true");
  press("3");
  expect(variants().getByRole("button", { name: "Candidate 3" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(second.getAttribute("aria-pressed")).toBe("false");
  press("ArrowRight");
  await asset("Hiss");
});

test("with a run, the candidate whose copy is the current version is selected first: with 41 candidates the favorite #3, for the sound with two candidates #2", async () => {
  const pressed = () =>
    variants()
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
  const bigRun = { ...POSTER_RUN, candidates: 41, favorite: 3, pick: 3 };
  const big = castEntry("moonbase", "Poster", {
    state: "new",
    type: "image",
    currentVersion: 2,
    compareVersion: 1,
    currentRun: bigRun,
    runs: 1,
  });
  const duoRun = { ...RUN, candidates: 2, favorite: 2, pick: 2 };
  const duo = { ...BOOM, currentRun: duoRun };
  typesServer([duo, big], {
    versions: {
      [BOOM.assetId]: [1, 2, 3].map((n) => wav(BOOM.assetId, n, "boom")),
      [RUN.id]: [1, 2].map(wavCandidate),
      [POSTER.assetId]: [1, 2].map((n) => png(POSTER.assetId, n)),
      [POSTER_RUN.id]: Array.from({ length: 41 }, (_, i) => candidate(POSTER_RUN.id, i + 1)),
    },
    choices: { [RUN.id]: { favorite: 2, pick: 2 }, [POSTER_RUN.id]: { favorite: 3, pick: 3 } },
  });
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  await variants().findByRole("button", { name: /^Candidate 2/ });
  expect(pressed()).toEqual(["Candidate 2, favorite of Agent"]);
  press("ArrowRight");
  await asset("Poster");
  await variants().findByRole("button", { name: "Candidate 41" });
  expect(pressed()).toEqual(["Candidate 3, favorite of Agent"]);
  // Another selection takes the frame along; Enter would then mean 'Take #5'.
  press("5");
  expect(pressed()).toEqual(["Candidate 5"]);
});

test("pick ≠ favorite: the current version is the copy of pick #5, not of favorite #3; #5 carries the frame", async () => {
  const run = { ...POSTER_RUN, candidates: 6, favorite: 3, pick: 5 };
  const entry = castEntry("moonbase", "Poster", {
    state: "new",
    type: "image",
    currentVersion: 2,
    compareVersion: 1,
    currentRun: run,
    runs: 1,
  });
  typesServer([entry], {
    versions: {
      [POSTER.assetId]: [1, 2].map((n) => png(POSTER.assetId, n)),
      [POSTER_RUN.id]: Array.from({ length: 6 }, (_, i) => candidate(POSTER_RUN.id, i + 1)),
    },
    choices: { [POSTER_RUN.id]: { favorite: 3, pick: 5 } },
  });
  renderApp("/p/moonbase/durchgang");
  await asset("Poster");
  await variants().findByRole("button", { name: "Candidate 6" });
  const pressed = variants()
    .getAllByRole("button")
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.getAttribute("aria-label"));
  expect(pressed).toEqual(["Candidate 5"]);
  // The favorite still carries only its badge.
  expect(
    variants()
      .getByRole("button", { name: "Candidate 3, favorite of Agent" })
      .getAttribute("aria-pressed"),
  ).toBe("false");
});

test("marker stroke: the verdict is drawn on its asset for 0.4 s, then the pass moves on and the next one has none; paging back shows it finished; the counter keeps count", async () => {
  PASS_TIMING.markDrawMs = 400;
  fakeTimers();
  server();
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  expect(stageMarks()).toEqual([]);
  expect(tally()).toBe("4 open");
  press("Enter");
  // The ring is drawn on the judged asset; meanwhile the verdict keys are inactive.
  expect(stageMarks()).toEqual([{ kind: "ring", draw: true }]);
  expect(tally()).toBe("1 confirmed · 3 open");
  press("x");
  expect(screen.queryByRole("dialog")).toBeNull();
  await elapse(400);
  // The next asset is there, without the previous one's mark.
  await asset("Hiss");
  expect(stageMarks()).toEqual([]);

  press("x");
  const reject = within(await screen.findByRole("dialog", { name: /^Reject/ }));
  fireEvent.click(reject.getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(stageMarks()).toEqual([{ kind: "cross", draw: true }]));
  expect(screen.getByRole("heading", { level: 1, name: "Hiss" })).toBeTruthy();
  expect(tally()).toBe("1 confirmed · 1 none fits · 2 open");
  // Paging while drawing moves on at once and takes the mark along.
  press("ArrowRight");
  await asset("Bang");
  expect(stageMarks()).toEqual([]);
  await elapse(400);
  expect(screen.getByRole("heading", { level: 1, name: "Bang" })).toBeTruthy();

  // Paged back, the asset's mark is shown finished, without drawing.
  press("ArrowLeft");
  await asset("Hiss");
  expect(stageMarks()).toEqual([{ kind: "cross", draw: false }]);
  press("ArrowLeft");
  await asset("Boom");
  expect(stageMarks()).toEqual([{ kind: "ring", draw: false }]);
  expect(screen.getByText("Your verdict: Looks good")).toBeTruthy();
});

test("marker stroke: a second click on 'Looks good' while drawing has no effect; it stays one verdict", async () => {
  PASS_TIMING.markDrawMs = 400;
  fakeTimers();
  const calls = server();
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  const looksGood = () =>
    within(screen.getByRole("group", { name: "Verdict on Boom" })).getByRole("button", {
      name: /^Looks good/,
    });
  mouseClick(looksGood());
  expect(stageMarks()).toEqual([{ kind: "ring", draw: true }]);
  mouseClick(looksGood());
  await elapse(400);
  await asset("Hiss");
  expect(document.querySelectorAll("[data-slot=held-notice]")).toHaveLength(1);
  await elapse(HOLD_MS * 2);
  expect(verdictCalls(calls)).toHaveLength(1);
});

test("marker stroke: 'Undo' while drawing keeps the pass on the asset and removes the mark", async () => {
  PASS_TIMING.markDrawMs = 400;
  fakeTimers();
  server();
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  press("Enter");
  expect(stageMarks()).toEqual([{ kind: "ring", draw: true }]);
  const notice = document.querySelector("[data-slot=held-notice]") as HTMLElement;
  fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(stageMarks()).toEqual([]));
  await elapse(400);
  expect(screen.getByRole("heading", { level: 1, name: "Boom" })).toBeTruthy();
  expect(stageMarks()).toEqual([]);
  expect(tally()).toBe("4 open");
});

test("marker stroke: on the last asset the summary comes after the drawing, without a mark", async () => {
  PASS_TIMING.markDrawMs = 400;
  fakeTimers();
  server([HISS]);
  renderApp("/p/moonbase/durchgang");
  await asset("Hiss");
  press("Enter");
  expect(stageMarks()).toEqual([{ kind: "ring", draw: true }]);
  expect(screen.queryByRole("heading", { level: 1, name: "1 asset judged" })).toBeNull();
  await elapse(400);
  expect(await screen.findByRole("heading", { level: 1, name: "1 asset judged" })).toBeTruthy();
  expect(stageMarks()).toEqual([]);
});

test("?at= restores the position after a reload; a slug that is no longer new starts at the beginning", async () => {
  server();
  renderApp("/p/moonbase/durchgang?at=bang");
  await asset("Bang");
  expect(screen.getByText("3 of 4")).toBeTruthy();
  cleanup();
  renderApp("/p/moonbase/durchgang?at=weg");
  await asset("Boom");
});

test("Undo returns to the judged asset; it is open again", async () => {
  fakeTimers();
  const calls = server();
  const router = renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  press("Enter");
  await asset("Hiss");
  const notice = document.querySelector("[data-slot=held-notice]") as HTMLElement;
  expect(notice.textContent).toContain("Looks good: #1 · Boom, run");
  fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
  await asset("Boom");
  await waitFor(() => expect(router.state.location.search).toEqual({ at: "boom" }));
  expect(progress()[0]).toBe("Boom: open");
  // The mark is gone with the verdict.
  expect(stageMarks()).toEqual([]);
  await elapse(HOLD_MS * 2);
  expect(verdictCalls(calls)).toEqual([]);
});

test("Esc leads to the project page; with nothing new the pass says so", async () => {
  server([castEntry("moonbase", "Alt", { state: "never" })]);
  const router = renderApp("/p/moonbase/durchgang");
  expect(await screen.findByText("Nothing new in this project")).toBeTruthy();
  press("Escape");
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/moonbase"));
});

test("C comments on the current version; then the summary follows with the comment", async () => {
  const calls = server([BANG]);
  renderApp("/p/moonbase/durchgang");
  await asset("Bang");
  press("c");
  const dialog = within(await screen.findByRole("dialog", { name: "Comment on Bang v2" }));
  fireEvent.change(dialog.getByRole("combobox", { name: "New comment" }), {
    target: { value: "Etwas leiser" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Comment" }));
  expect(await screen.findByRole("heading", { level: 1, name: "1 asset judged" })).toBeTruthy();
  expect(calls.find((c) => c.route === `POST /assets/${BANG.assetId}/comments`)?.body).toEqual({
    body: "Etwas leiser",
    version: 2,
  });
  expect(screen.getByText("0 confirmed, 0 repicked, 0 none fits, 1 commented.")).toBeTruthy();
  expect(document.querySelector("[data-slot=pass-to-agent]")?.textContent).toBe(
    "Bang: Comment on the current version",
  );
});

test("many assets: a single bar with the verdict colours instead of a button per asset; 'n of m' stays", async () => {
  const many = Array.from({ length: 60 }, (_, i) =>
    castEntry("moonbase", `Beep ${i + 1}`, { state: "new", type: "audio" }),
  );
  server(many);
  renderApp("/p/moonbase/durchgang");
  await asset("Beep 1");
  expect(screen.getByText("1 of 60")).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "Progress" })).toBeNull();
  expect(tally()).toBe("60 open");
  const bar = document.querySelector("[data-slot=pass-progress-bar]") as HTMLElement;
  expect(bar.querySelectorAll("button")).toHaveLength(0);
  // Hidden from screen readers: the counter states the numbers. The current segment carries the project colour.
  expect(bar.getAttribute("aria-hidden")).toBe("true");
  expect([...bar.children].findIndex((cell) => cell.hasAttribute("data-current"))).toBe(0);
  press("Enter");
  await asset("Beep 2");
  expect(tally()).toBe("1 confirmed · 59 open");
  expect([...bar.children].map((cell) => cell.getAttribute("data-mark")).slice(0, 3)).toEqual([
    "confirmed",
    "open",
    "open",
  ]);
  expect([...bar.children].findIndex((cell) => cell.hasAttribute("data-current"))).toBe(1);
});

test("after a click on the waveform or a variant, Enter and Space belong to the page again; after moving on the name has focus and the change is announced", async () => {
  server();
  renderApp("/p/moonbase/durchgang");
  const boom = await asset("Boom");
  mouseClick(screen.getByRole("button", { name: "Play: Current · v3" }));
  expect(document.activeElement).toBe(boom);
  await waitFor(() => expect(played).toHaveLength(1));

  mouseClick(await variants().findByRole("button", { name: "Candidate 2" }));
  expect(document.activeElement).toBe(boom);
  // Space is 'play' (the page), not the variant again.
  press(" ");
  await waitFor(() => expect(played).toHaveLength(3));
  expect(variants().getByRole("button", { name: "Candidate 2" }).getAttribute("aria-pressed")).toBe(
    "true",
  );

  // Enter is the verdict (here 'Take #2'), not the last clicked button.
  press("Enter");
  const hiss = await asset("Hiss");
  expect(document.querySelector("[data-slot=held-notice]")?.textContent).toContain("Taken: #2");
  await waitFor(() => expect(document.activeElement).toBe(hiss));
  expect(screen.getByText("2 of 4: Hiss")).toBeTruthy();

  // Triggered by keyboard (Tab and Enter), focus stays on the button.
  const before = variants().getByRole("button", { name: "Current · v1" });
  before.focus();
  fireEvent.click(before, { detail: 0 });
  expect(document.activeElement).toBe(before);
});

test("if the browser refuses to play, the button stays without a message; if the file cannot be loaded, a notice says so", async () => {
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() =>
    Promise.reject(new DOMException("no gesture", "NotAllowedError")),
  );
  server();
  renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  press("b");
  const button = await screen.findByRole("button", { name: "Play: Before · v2" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole("alert")).toBeNull();
  const audio = document.querySelector("[data-slot=pass-audio]") as HTMLAudioElement;
  fireEvent.error(audio);
  expect((await screen.findByRole("alert")).textContent).toBe("The sound cannot be loaded.");
  expect(button).toBeTruthy();
});

// --- Image, 3D, video and text, and the phone ---

const POSTER_RUN = {
  ...RUN,
  id: "set-poster",
  ref: "moonbase/poster-run",
  name: "Poster, run",
  candidates: 2,
};
const POSTER = castEntry("moonbase", "Poster", {
  state: "new",
  type: "image",
  currentVersion: 2,
  compareVersion: 1,
  currentRun: POSTER_RUN,
  runs: 1,
});
const CLIP = castEntry("moonbase", "Clip", { state: "new", type: "video" });
const png = (assetId: string, n: number) =>
  version(assetId, n, {
    metadata: { auto: { image: { width: 512, height: 512, format: "png" } } },
    files: [
      { path: `poster${n}.png`, sha256: "c".repeat(64), role: "main", size: 10, mime: "image/png" },
    ],
  });
const webm = (assetId: string) =>
  version(assetId, 1, {
    files: [
      { path: "clip.webm", sha256: "d".repeat(64), role: "main", size: 10, mime: "video/webm" },
    ],
  });

function typesServer(items: CastEntry[], fields: Partial<FakeState> = {}) {
  return server(items, {
    assets: [
      hit("moonbase", "Boom", { type: "audio", currentVersion: 3 }),
      hit("moonbase", "Hiss", { type: "audio" }),
      hit("moonbase", "Bang", { type: "audio", currentVersion: 2 }),
      hit("moonbase", "Poster", { currentVersion: 2 }),
      hit("moonbase", "Clip", { type: "video" }),
      hit("moonbase", "Boom, run", { id: RUN.id, kind: "candidate_set" }),
      hit("moonbase", "Poster, run", { id: POSTER_RUN.id, kind: "candidate_set" }),
    ],
    versions: {
      [BOOM.assetId]: [1, 2, 3].map((n) => wav(BOOM.assetId, n, "boom")),
      [HISS.assetId]: [wav(HISS.assetId, 1, "hiss")],
      [BANG.assetId]: [1, 2].map((n) => wav(BANG.assetId, n, "bang")),
      [POSTER.assetId]: [1, 2].map((n) => png(POSTER.assetId, n)),
      [CLIP.assetId]: [webm(CLIP.assetId)],
      [RUN.id]: [1, 2, 3].map(wavCandidate),
      [POSTER_RUN.id]: [1, 2].map((n) =>
        candidate(POSTER_RUN.id, n, {
          metadata: { auto: { image: { width: 512, height: 512, format: "png" } } },
        }),
      ),
    },
    choices: { [RUN.id]: { favorite: 1, pick: 1 }, [POSTER_RUN.id]: { favorite: 1, pick: 1 } },
    ...fields,
  });
}

/** Frame and image have a size (jsdom does not measure); otherwise there is no slider. */
function mockFrame(width = 800, height = 600) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height);
}

/** The images in the large view, as the path of their URL. */
const stageImages = () =>
  [...document.querySelectorAll<HTMLImageElement>("[data-slot=pass-stage] img")].map(
    (img) => new URL(img.src).pathname,
  );
/** Opens the keyboard overview (`?`), reads its rows and closes it again (`Esc`). */
async function helpRows() {
  press("?");
  const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  const rows = [...dialog.querySelectorAll("dl > div")].map((row) => [
    row.querySelector("dt")?.textContent,
    row.querySelector("dd")?.textContent,
  ]);
  press("Escape");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  return rows;
}
const helpKeys = async () => (await helpRows()).map(([key]) => key);

test("image: the viewer in the large view; B toggles the slider with the previous version; a candidate shows its image", async () => {
  mockFrame();
  Element.prototype.setPointerCapture = vi.fn();
  typesServer([POSTER]);
  renderApp("/p/moonbase/durchgang");
  await asset("Poster");
  await waitFor(() =>
    expect(stageImages()).toContain(
      `/api/v1/assets/${POSTER.assetId}/versions/2/files/poster2.png`,
    ),
  );
  // No Space for images: nothing plays here.
  expect(await helpKeys()).not.toContain("Space");

  press("b");
  await screen.findByRole("slider", {
    name: "Comparison slider: version 1 on the left, version 2 on the right",
  });
  expect(variants().getByRole("button", { name: "Before · v1" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  press("b");
  await waitFor(() => expect(screen.queryByRole("slider")).toBeNull());
  expect(variants().getByRole("button", { name: "Before · v1" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
  expect(stageImages()).toContain(`/api/v1/assets/${POSTER.assetId}/versions/2/files/poster2.png`);

  await variants().findByRole("button", { name: "Candidate 2" });
  press("2");
  await waitFor(() =>
    expect(stageImages()).toContain(`/api/v1/assets/${POSTER_RUN.id}/versions/2/files/2.png`),
  );
  expect(screen.getByRole("button", { name: "Take #2" })).toBeTruthy();
  // With a candidate selected, B turns the slider on and then back to the candidate.
  press("b");
  await screen.findByRole("slider");
  press("b");
  await waitFor(() =>
    expect(stageImages()).toContain(`/api/v1/assets/${POSTER_RUN.id}/versions/2/files/2.png`),
  );
  // The keyboard overview says what the keys do for images: `b` is the slider, the digits show.
  const rows = await helpRows();
  expect(rows).toContainEqual(["b", "Slider with the version before, on or off"]);
  expect(rows).toContainEqual(["1–2", "Show a candidate"]);
  expect(rows.map(([key]) => key)).not.toContain("Space");
});

test("video: Space plays and pauses; after a verdict the video does not play by itself", async () => {
  typesServer([BANG, CLIP]);
  renderApp("/p/moonbase/durchgang");
  await asset("Bang");
  press("Enter");
  await asset("Clip");
  const video = (await waitFor(() => {
    const element = document.querySelector("[data-slot=pass-stage] video");
    expect(element).toBeTruthy();
    return element;
  })) as HTMLVideoElement;
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(played.filter((path) => path.endsWith("clip.webm"))).toEqual([]);
  expect(await helpKeys()).toContain("Space");

  press(" ");
  expect(played.at(-1)).toBe(`/api/v1/assets/${CLIP.assetId}/versions/1/files/clip.webm`);
  Object.defineProperty(video, "paused", { configurable: true, value: false });
  press(" ");
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();

  // If the browser cannot play the file, the viewer shows the file info: then there is no Space.
  fireEvent.error(video);
  await waitFor(() => expect(document.querySelector("[data-slot=pass-stage] video")).toBeNull());
  expect(await helpKeys()).not.toContain("Space");
});

test("on the phone: Looks good, Others, None fits at the bottom; Others opens the candidates in a sheet, with Comment below; 'Take #2' judges", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  try {
    typesServer([BOOM, HISS]);
    const router = renderApp("/p/moonbase/durchgang");
    await asset("Boom");
    // The progress is a strip without jumping: no finger hits 8 px strokes.
    expect(tally()).toBe("2 open");
    expect(
      document.querySelector("[data-slot=pass-progress-bar]")?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(screen.queryByRole("navigation", { name: "Progress" })).toBeNull();
    const verdict = within(screen.getByRole("group", { name: "Verdict on Boom" }));
    fireEvent.click(verdict.getByRole("button", { name: "Others" }));
    const sheet = within(await screen.findByRole("group", { name: "Other candidates" }));
    await sheet.findByRole("button", { name: /^Take #2/ });
    expect(sheet.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Take #2",
      "Take #3",
      "Comment",
      "Cancel",
    ]);
    const others = verdict.getByRole("button", { name: "Others" });
    expect(others.getAttribute("aria-expanded")).toBe("true");
    expect(others.getAttribute("aria-controls")).toBe(
      screen.getByRole("group", { name: "Other candidates" }).id,
    );
    // While the sheet is open, the page keys are inactive; Esc closes it, focus returns to 'Others'.
    press("x");
    press("ArrowRight");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Boom" })).toBeTruthy();
    press("Escape");
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Other candidates" })).toBeNull(),
    );
    expect(router.state.location.pathname).toBe("/p/moonbase/durchgang");
    await waitFor(() => expect(document.activeElement).toBe(others));
    expect(others.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(others);
    fireEvent.click(
      within(await screen.findByRole("group", { name: "Other candidates" })).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(screen.queryByRole("group", { name: "Other candidates" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(others));

    fireEvent.click(verdict.getByRole("button", { name: "Others" }));
    fireEvent.click(
      within(await screen.findByRole("group", { name: "Other candidates" })).getByRole("button", {
        name: "Take #2",
      }),
    );
    await asset("Hiss");
    expect(document.querySelector("[data-slot=held-notice]")?.textContent).toContain("Taken: #2");

    // Without a run no other candidates, but Comment.
    fireEvent.click(
      within(screen.getByRole("group", { name: "Verdict on Hiss" })).getByRole("button", {
        name: "Others",
      }),
    );
    const none = within(await screen.findByRole("group", { name: "Other candidates" }));
    expect(none.getByText("Without a run there are no other candidates.")).toBeTruthy();
    fireEvent.click(none.getByRole("button", { name: "Comment" }));
    expect(await screen.findByRole("dialog", { name: "Comment on Hiss v1" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Other candidates" })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the verdict notices do not cover the name, not even two (a failed one and the latest): the page keeps as much space free as they are tall", async () => {
  server([HISS, BANG]);
  renderApp("/p/moonbase/durchgang");
  await asset("Hiss");
  const page = document.querySelector("[data-slot=pass-page]") as HTMLElement;
  const notices = document.querySelector("[data-slot=held-notices]") as HTMLElement;
  // Without a notice the page keeps nothing free at the top.
  expect(page.style.paddingTop).toBe("");
  expect(page.className).not.toContain("pt-12");
  // Two notices reach down to 150 px, the page starts at 60 px: 150 + 8 − 60 = 98 px of space.
  vi.spyOn(notices, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 8, 400, 142));
  vi.spyOn(page, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 60, 400, 600));
  press("Enter");
  await asset("Bang");
  await waitFor(() => expect(page.style.paddingTop).toBe("98px"));
});

test("if a verdict fails while the summary is shown, the pass opens the failed asset", async () => {
  fakeTimers();
  server([HERO, HISS, BANG], {
    conflicts: { [`POST /assets/${HISS.assetId}/versions/1/status`]: "invalid_status" },
  });
  renderApp("/p/moonbase/durchgang");
  await asset("Hiss");
  press("Enter");
  await asset("Bang");
  press("Enter");
  await asset("Hero");
  press("Enter");
  await screen.findByRole("heading", { level: 1, name: "3 assets judged" });
  await elapse();
  expect(await asset("Hiss")).toBeTruthy();
  expect(progress()).toEqual(["Hiss: open", "Bang: Looks good", "Hero: Looks good"]);
});

// Addendum to ADR 0025: the end without a complete verdict, the verdict key lock, without reconciliation.

test("the end is reachable at any time: → after the last asset and 'End pass'; ← leads back to the last; the end names what is not judged and marks exactly the rest of the snapshot; nothing is sent meanwhile", async () => {
  fakeTimers();
  const calls = server();
  const router = renderApp("/p/moonbase/durchgang");
  await asset("Boom");
  press("ArrowRight");
  await asset("Hiss");
  press("Enter"); // Hiss: Looks good
  await asset("Bang");
  press("ArrowRight");
  await asset("Hero");
  press("ArrowRight");
  const end = await screen.findByRole("heading", { level: 1, name: "1 asset judged" });
  await waitFor(() => expect(document.activeElement).toBe(end));
  expect(screen.getByText("3 not judged.")).toBeTruthy();
  // The number comes from the snapshot (without a verdict), not from the server's numbers (still 4 there).
  expect(
    screen.getByRole("button", { name: "Mark the rest as seen (3 in the project)" }),
  ).toBeTruthy();
  expect(screen.queryByText(/new since/)).toBeNull();
  // No progress bar segment is the current one.
  expect(document.querySelector("[aria-current=step]")).toBeNull();

  press("ArrowLeft");
  await asset("Hero");
  expect(screen.getByText("4 of 4")).toBeTruthy();
  // 'End pass' leads from any asset to the end.
  press("ArrowLeft");
  await asset("Bang");
  fireEvent.click(screen.getByRole("button", { name: "End pass" }));
  await screen.findByRole("heading", { level: 1, name: "1 asset judged" });
  expect(router.state.location.pathname).toBe("/p/moonbase/durchgang");
  expect(verdictCalls(calls)).toEqual([]);
  expect(calls.filter((c) => c.route === "PUT /projects/moonbase/seen")).toEqual([]);

  // Only the one verdict goes out after 5 s; then the button marks the rest up to the snapshot's `asOf`.
  await elapse();
  await waitFor(() => expect(verdictCalls(calls)).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Mark the rest as seen (3 in the project)" }));
  await elapse();
  await waitFor(() =>
    expect(calls.find((c) => c.route === "PUT /projects/moonbase/seen")?.body).toEqual({
      until: "2026-01-01T00:00:00.000Z",
    }),
  );
});

test("if something new arrived since the snapshot, the end says so in one sentence", async () => {
  const later = castEntry("moonbase", "Late", {
    state: "new",
    type: "audio",
    changedAt: "2026-01-02T00:00:00.000Z",
  });
  const cast = { items: [HISS, BANG], syncedAt: "2026-11-28T08:00:00.000Z" };
  server([HISS, BANG], { cast: { moonbase: cast } });
  renderApp("/p/moonbase/durchgang");
  await asset("Hiss");
  // An asset arrives after the snapshot.
  cast.items = [later, HISS, BANG];
  fireEvent.click(screen.getByRole("button", { name: "End pass" }));
  await screen.findByRole("heading", { level: 1, name: "0 assets judged" });
  expect(await screen.findByText("1 new since you started: it stays new.")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Mark the rest as seen (2 in the project)" }),
  ).toBeTruthy();
});

test("verdict keys apply only 300 ms after an asset appears: a second quick Enter does not judge the next one", async () => {
  PASS_TIMING.verdictKeyDelayMs = 300;
  server([HISS, BANG]);
  renderApp("/p/moonbase/durchgang");
  await asset("Hiss");
  const keysOn = () =>
    waitFor(() =>
      expect(document.querySelector("[data-slot=pass-asset]")?.getAttribute("data-keys")).toBe(
        "on",
      ),
    );
  await keysOn();
  press("Enter");
  await asset("Bang");
  press("Enter");
  press("x");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(progress()).toEqual(["Hiss: Looks good", "Bang: open"]);
  await keysOn();
  press("Enter");
  await screen.findByRole("heading", { level: 1, name: "2 assets judged" });
});

test("without reconciliation the pass shows no 'not in game'", async () => {
  server([HISS], { cast: { moonbase: { items: [HISS], syncedAt: null } } });
  renderApp("/p/moonbase/durchgang");
  await asset("Hiss");
  expect(screen.queryByText("Not in game")).toBeNull();
  cleanup();
  server([HISS]);
  renderApp("/p/moonbase/durchgang");
  await asset("Hiss");
  expect(screen.getByText("Not in game")).toBeTruthy();
});
