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

// Der Durchgang (ADR 0025, Abschnitt 4, #352): die neuen Assets eines Projekts nacheinander, Urteile per Tastatur.

/** Was `play()` abgespielt hat (die Adresse der Datei); jsdom spielt nichts. */
let played: string[] = [];
beforeEach(() => {
  played = [];
  // Die Sperre der Urteilstasten (300 ms nach dem Erscheinen) und das Zeichnen vor dem Weiterschalten (0,4 s) prüfen eigene
  // Tests; sonst urteilen und wechseln die Tests sofort.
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

const SPACE = project("space-boys", { name: "Space Boys" });
const RUN = {
  id: "set-boom",
  ref: "space-boys/boom-lauf",
  name: "Boom, Lauf",
  candidates: 3,
  favorite: 1,
  pick: 1,
  decision: null,
  raw: false,
  note: "",
};
const BOOM = castEntry("space-boys", "Boom", {
  state: "new",
  type: "audio",
  currentVersion: 3,
  compareVersion: 2,
  currentRun: RUN,
  runs: 1,
  note: "Explosion kürzer, weniger Hall.",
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
const ZISCH = castEntry("space-boys", "Zisch", { state: "new", type: "audio", runs: 2 });
const KNALL = castEntry("space-boys", "Knall", {
  state: "new",
  type: "audio",
  currentVersion: 2,
  compareVersion: 1,
});
const HELD = castEntry("space-boys", "Held", { state: "new", type: "image" });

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
        path: `kandidat${n}.wav`,
        sha256: "b".repeat(64),
        role: "main",
        size: 10,
        mime: "audio/wav",
      },
    ],
  });

// Der Server liefert Bild vor Ton; die Liste (und damit der Durchgang) ordnet nach Typ: „Audio“ vor „Image“.
function server(items: CastEntry[] = [HELD, BOOM, ZISCH, KNALL], fields: Partial<FakeState> = {}) {
  return fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { "space-boys": { items, syncedAt: "2026-11-28T08:00:00.000Z" } },
    assets: [
      hit("space-boys", "Boom", { type: "audio", currentVersion: 3 }),
      hit("space-boys", "Zisch", { type: "audio" }),
      hit("space-boys", "Knall", { type: "audio", currentVersion: 2 }),
      hit("space-boys", "Held"),
      hit("space-boys", "Boom, Lauf", { id: RUN.id, kind: "candidate_set" }),
    ],
    versions: {
      [BOOM.assetId]: [1, 2, 3].map((n) => wav(BOOM.assetId, n, "boom")),
      [ZISCH.assetId]: [wav(ZISCH.assetId, 1, "zisch")],
      [KNALL.assetId]: [1, 2].map((n) => wav(KNALL.assetId, n, "knall")),
      [HELD.assetId]: [version(HELD.assetId, 1)],
      [RUN.id]: [1, 2, 3].map(wavCandidate),
    },
    choices: { [RUN.id]: { favorite: 1, pick: 1 } },
    ...fields,
  });
}

const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
const elapse = (ms = HOLD_MS) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Eine Taste dort, wo der Fokus liegt (wie im Browser). */
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
/** Ein Klick mit der Maus (`detail` 1; `fireEvent.click` allein klickt wie die Tastatur mit 0). */
const mouseClick = (element: HTMLElement) => fireEvent.click(element, { detail: 1 });
const asset = (name: string) => screen.findByRole("heading", { level: 1, name });
const variants = () => within(screen.getByRole("group", { name: "Variants" }));
const verdictCalls = (calls: Call[]) =>
  calls
    .filter((c) => /^(PUT \/candidate-sets|POST \/assets\/[^/]+\/versions)/.test(c.route))
    .map((c) => ({ route: c.route, body: c.body }));
/** Der Zähler unter dem Fortschritt. */
const tally = () => document.querySelector("[data-slot=pass-tally]")?.textContent;
/** Die Fettstift-Zeichen auf der Bühne: Art und ob gezogen. */
const stageMarks = () =>
  [...document.querySelectorAll("[data-slot=pass-marks] [data-slot=verdict-mark]")].map((mark) => ({
    kind: mark.getAttribute("data-kind"),
    draw: mark.hasAttribute("data-draw"),
  }));
const progress = () =>
  within(screen.getByRole("navigation", { name: "Progress" }))
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label"));

test("Einstieg: „Durchgang starten · n“ im Kopf, mit dem Typfilter der Liste; daneben „… als gesehen markieren“", async () => {
  server();
  renderApp("/p/space-boys?type=audio");
  // Im Kopf und im Dock unter der Liste derselbe Name; beide nehmen den Typfilter mit.
  const starts = await screen.findAllByRole("link", { name: "Start pass, 3 new" });
  expect(starts.map((start) => start.getAttribute("href"))).toEqual([
    "/p/space-boys/durchgang?type=audio",
    "/p/space-boys/durchgang?type=audio",
  ]);
  expect(screen.getByRole("button", { name: "Mark 4 in the project as seen" })).toBeTruthy();
});

test("Je Asset: Fortschritt, Name, Pfad im Spiel, Notiz, Bisher und die Kandidaten des Laufs mit dem Favoriten", async () => {
  server();
  renderApp("/p/space-boys/durchgang");
  await asset("Boom");
  expect(screen.getByText("1 of 4")).toBeTruthy();
  expect(progress()).toEqual(["Boom: open", "Zisch: open", "Knall: open", "Held: open"]);
  expect(screen.getByText("sfx/boom.wav")).toBeTruthy();
  expect(screen.getByText("Explosion kürzer, weniger Hall.")).toBeTruthy();
  expect(variants().getByRole("button", { name: "Before · v2" })).toBeTruthy();
  await variants().findByRole("button", { name: "Candidate 1, favorite of Agent" });
  expect(variants().getByRole("button", { name: "Candidate 2" })).toBeTruthy();
  expect(
    variants()
      .getAllByRole("button")
      .map((b) => b.dataset.item),
  ).toEqual(["old", "1", "2", "3"]);
  // Ohne Geste auf der Seite spielt nichts von selbst; der Knopf bleibt.
  expect(played).toEqual([]);
  expect(screen.getByRole("button", { name: "Play: Current · v3" })).toBeTruthy();
});

test("Der Verbraucher steht vor dem Pfad im Spiel, wenn er nicht `default` heißt (ADR 0026)", async () => {
  server([{ ...BOOM, usage: { ...BOOM.usage, consumer: "kritzel-spiel" } }]);
  renderApp("/p/space-boys/durchgang");
  await asset("Boom");
  expect(screen.getByText("kritzel-spiel · sfx/boom.wav")).toBeTruthy();
});

test("`default` neben einem zweiten Verbraucher steht mit Namen da (ADR 0026, #379)", async () => {
  server([{ ...BOOM, usage: { ...BOOM.usage, morePaths: 1, consumers: 2 } }]);
  renderApp("/p/space-boys/durchgang");
  await asset("Boom");
  expect(screen.getByText("default · sfx/boom.wav")).toBeTruthy();
});

test("Ohne Lauf der aktuellen Version: keine Kandidaten, „Aktuell“ und ein Link auf die Läufe; Bisher gesperrt ohne Vergleich", async () => {
  server();
  renderApp("/p/space-boys/durchgang?at=zisch");
  await asset("Zisch");
  expect(
    variants()
      .getAllByRole("button")
      .map((b) => b.dataset.item),
  ).toEqual(["old", "current"]);
  expect(variants().getByRole("button", { name: "Before" }).hasAttribute("disabled")).toBe(true);
  expect(variants().getByRole("button", { name: "Current · v1" })).toBeTruthy();
  expect(variants().getByRole("link", { name: "2 runs" }).getAttribute("href")).toBe(
    "/p/space-boys/a/zisch",
  );
});

test("Tastatur: 2 und Enter nimmt Kandidat 2, das nächste folgt und spielt; X verwirft; nach dem letzten Urteil die Zusammenfassung; nach 5 s gehen alle Urteile raus", async () => {
  fakeTimers();
  const calls = server();
  const router = renderApp("/p/space-boys/durchgang");
  await asset("Boom");
  await variants().findByRole("button", { name: "Candidate 2" });

  press("2");
  expect(variants().getByRole("button", { name: "Candidate 2" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(screen.getByRole("button", { name: "Take #2" })).toBeTruthy();
  await waitFor(() =>
    expect(played).toEqual([`/api/v1/assets/${RUN.id}/versions/2/files/kandidat2.wav`]),
  );
  press("Enter");
  await asset("Zisch");
  expect(screen.getByText("2 of 4")).toBeTruthy();
  await waitFor(() => expect(router.state.location.search).toEqual({ at: "zisch" }));
  // Der Ton des nächsten spielt sofort (es gab eine Geste).
  await waitFor(() =>
    expect(played.at(-1)).toBe(`/api/v1/assets/${ZISCH.assetId}/versions/1/files/zisch1.wav`),
  );

  press("Enter");
  await asset("Knall");
  press("x");
  const reject = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  fireEvent.change(reject.getByRole("textbox"), { target: { value: "zu laut" } });
  fireEvent.click(reject.getByRole("button", { name: "Reject" }));
  await asset("Held");
  // Ein Bild zeigt der Bild-Viewer (#353).
  await waitFor(() =>
    expect(
      [...document.querySelectorAll<HTMLImageElement>("[data-slot=pass-stage] img")].map(
        (img) => new URL(img.src).pathname,
      ),
    ).toContain(`/api/v1/assets/${HELD.assetId}/versions/1/files/hull.png`),
  );
  press("Enter");

  const end = await screen.findByRole("heading", { level: 1, name: "4 assets judged" });
  expect(end).toBeTruthy();
  expect(screen.getByText("2 confirmed, 1 repicked, 1 none fits, 0 commented.")).toBeTruthy();
  const toAgent = document.querySelector("[data-slot=pass-to-agent]") as HTMLElement;
  expect([...toAgent.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
    "Boom: Picked: #2 instead of #1",
    "Knall: None fits",
  ]);
  expect(progress()).toEqual([
    "Boom: Picked: #2",
    "Zisch: Looks good",
    "Knall: None fits",
    "Held: Looks good",
  ]);
  expect(verdictCalls(calls)).toEqual([]);

  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      {
        route: `PUT /candidate-sets/${RUN.id}/decision`,
        body: { kind: "picked", number: 2, makeCurrent: true },
      },
      { route: `POST /assets/${ZISCH.assetId}/versions/1/status`, body: { status: "approved" } },
      {
        route: `POST /assets/${KNALL.assetId}/versions/2/status`,
        body: { status: "rejected", reason: "zu laut" },
      },
      { route: `POST /assets/${HELD.assetId}/versions/1/status`, body: { status: "approved" } },
    ]),
  );
  // Der Abzug bleibt: Die Zusammenfassung steht, obwohl der Server nichts Neues mehr hätte.
  expect(screen.getByRole("heading", { level: 1, name: "4 assets judged" })).toBeTruthy();
});

test("B spielt die Vergleichsversion, Leertaste hält an und spielt weiter, Pfeile blättern", async () => {
  server();
  renderApp("/p/space-boys/durchgang");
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
  await asset("Zisch");
  press("ArrowLeft");
  await asset("Boom");
  // Zurück steht wieder die aktuelle Version.
  expect(screen.getByRole("button", { name: /^(Play|Pause): Current · v3$/ })).toBeTruthy();
});

test("Die Tastenhilfe (`?` und der Knopf in der Kopfzeile) nennt alle Kürzel des Durchgangs; die Ziffern der Kandidaten in einer Zeile", async () => {
  server();
  renderApp("/p/space-boys/durchgang");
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
  // Keine dauernd sichtbare Zeile der Tasten mehr unter der Bühne.
  expect(document.querySelector("[data-slot=pass-keys]")).toBeNull();
  const button = screen.getByRole("button", { name: "Show keyboard shortcuts" });
  expect(button.getAttribute("aria-keyshortcuts")).toBe("?");
  fireEvent.click(button);
  expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
});

test("Der Filmstreifen: Favorit mit Marke, Kürzel je Bild, ein Tab-Halt je Bild; die Pfeile blättern weiter im Durchgang", async () => {
  server();
  renderApp("/p/space-boys/durchgang");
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
    // Anfangs zeigt die Bühne die aktuelle Version, die Kopie der Wahl #1: Sie trägt den Rahmen.
    ["1", "true", 0],
    ["2", "false", 0],
    ["3", "false", 0],
  ]);
  // Per Klick gewählt: weißer Rahmen (`aria-pressed`); ein Pfeil auf dem Bild blättert zum nächsten Asset.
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
  await asset("Zisch");
});

test("Mit einem Lauf ist anfangs das Stück gewählt, dessen Kopie die aktuelle Version ist: bei 41 Kandidaten der Favorit #3, beim Ton mit zwei Kandidaten #2", async () => {
  const pressed = () =>
    variants()
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
  const bigRun = { ...BILD_RUN, candidates: 41, favorite: 3, pick: 3 };
  const big = castEntry("space-boys", "Bild", {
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
      [BILD.assetId]: [1, 2].map((n) => png(BILD.assetId, n)),
      [BILD_RUN.id]: Array.from({ length: 41 }, (_, i) => candidate(BILD_RUN.id, i + 1)),
    },
    choices: { [RUN.id]: { favorite: 2, pick: 2 }, [BILD_RUN.id]: { favorite: 3, pick: 3 } },
  });
  renderApp("/p/space-boys/durchgang");
  await asset("Boom");
  await variants().findByRole("button", { name: /^Candidate 2/ });
  expect(pressed()).toEqual(["Candidate 2, favorite of Agent"]);
  press("ArrowRight");
  await asset("Bild");
  await variants().findByRole("button", { name: "Candidate 41" });
  expect(pressed()).toEqual(["Candidate 3, favorite of Agent"]);
  // Eine andere Wahl nimmt den Rahmen mit; Enter hieße dann „#5 nehmen“.
  press("5");
  expect(pressed()).toEqual(["Candidate 5"]);
});

test("Wahl ≠ Favorit: Die aktuelle Version ist die Kopie der Wahl #5, nicht des Favoriten #3; #5 trägt den Rahmen", async () => {
  const run = { ...BILD_RUN, candidates: 6, favorite: 3, pick: 5 };
  const entry = castEntry("space-boys", "Bild", {
    state: "new",
    type: "image",
    currentVersion: 2,
    compareVersion: 1,
    currentRun: run,
    runs: 1,
  });
  typesServer([entry], {
    versions: {
      [BILD.assetId]: [1, 2].map((n) => png(BILD.assetId, n)),
      [BILD_RUN.id]: Array.from({ length: 6 }, (_, i) => candidate(BILD_RUN.id, i + 1)),
    },
    choices: { [BILD_RUN.id]: { favorite: 3, pick: 5 } },
  });
  renderApp("/p/space-boys/durchgang");
  await asset("Bild");
  await variants().findByRole("button", { name: "Candidate 6" });
  const pressed = variants()
    .getAllByRole("button")
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.getAttribute("aria-label"));
  expect(pressed).toEqual(["Candidate 5"]);
  // Der Favorit trägt weiter nur seine Marke.
  expect(
    variants()
      .getByRole("button", { name: "Candidate 3, favorite of Agent" })
      .getAttribute("aria-pressed"),
  ).toBe("false");
});

test("Fettstift-Zeichen: Das Urteil wird 0,4 s auf seinem Asset gezogen, dann schaltet der Durchgang weiter, und über dem nächsten steht keins; zurückgeblättert steht es fertig; der Zähler zählt mit", async () => {
  PASS_TIMING.markDrawMs = 400;
  fakeTimers();
  server();
  renderApp("/p/space-boys/durchgang");
  await asset("Boom");
  expect(stageMarks()).toEqual([]);
  expect(tally()).toBe("4 open");
  press("Enter");
  // Der Ring wird auf dem beurteilten Asset gezogen; solange ruhen die Urteilstasten.
  expect(stageMarks()).toEqual([{ kind: "ring", draw: true }]);
  expect(tally()).toBe("1 confirmed · 3 open");
  press("x");
  expect(screen.queryByRole("dialog")).toBeNull();
  await elapse(400);
  // Das nächste Asset ist da, ohne Zeichen des vorigen.
  await asset("Zisch");
  expect(stageMarks()).toEqual([]);

  press("x");
  const reject = within(await screen.findByRole("dialog", { name: /^Reject/ }));
  fireEvent.click(reject.getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(stageMarks()).toEqual([{ kind: "cross", draw: true }]));
  expect(screen.getByRole("heading", { level: 1, name: "Zisch" })).toBeTruthy();
  expect(tally()).toBe("1 confirmed · 1 none fits · 2 open");
  // Blättern während des Zeichnens schaltet sofort und nimmt das Zeichen mit.
  press("ArrowRight");
  await asset("Knall");
  expect(stageMarks()).toEqual([]);
  await elapse(400);
  expect(screen.getByRole("heading", { level: 1, name: "Knall" })).toBeTruthy();

  // Zurückgeblättert steht das Zeichen des Assets fertig da, ohne Zeichnen.
  press("ArrowLeft");
  await asset("Zisch");
  expect(stageMarks()).toEqual([{ kind: "cross", draw: false }]);
  press("ArrowLeft");
  await asset("Boom");
  expect(stageMarks()).toEqual([{ kind: "ring", draw: false }]);
  expect(screen.getByText("Your verdict: Looks good")).toBeTruthy();
});

test("Fettstift-Zeichen: Ein zweiter Klick auf „Looks good“ während des Zeichnens bleibt ohne Wirkung; es bleibt bei einem Urteil", async () => {
  PASS_TIMING.markDrawMs = 400;
  fakeTimers();
  const calls = server();
  renderApp("/p/space-boys/durchgang");
  await asset("Boom");
  const looksGood = () =>
    within(screen.getByRole("group", { name: "Verdict on Boom" })).getByRole("button", {
      name: /^Looks good/,
    });
  mouseClick(looksGood());
  expect(stageMarks()).toEqual([{ kind: "ring", draw: true }]);
  mouseClick(looksGood());
  await elapse(400);
  await asset("Zisch");
  expect(document.querySelectorAll("[data-slot=held-notice]")).toHaveLength(1);
  await elapse(HOLD_MS * 2);
  expect(verdictCalls(calls)).toHaveLength(1);
});

test("Fettstift-Zeichen: „Rückgängig“ während des Zeichnens lässt den Durchgang auf dem Asset und nimmt das Zeichen weg", async () => {
  PASS_TIMING.markDrawMs = 400;
  fakeTimers();
  server();
  renderApp("/p/space-boys/durchgang");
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

test("Fettstift-Zeichen: Beim letzten Asset kommt die Zusammenfassung nach dem Zeichnen, ohne Zeichen", async () => {
  PASS_TIMING.markDrawMs = 400;
  fakeTimers();
  server([ZISCH]);
  renderApp("/p/space-boys/durchgang");
  await asset("Zisch");
  press("Enter");
  expect(stageMarks()).toEqual([{ kind: "ring", draw: true }]);
  expect(screen.queryByRole("heading", { level: 1, name: "1 asset judged" })).toBeNull();
  await elapse(400);
  expect(await screen.findByRole("heading", { level: 1, name: "1 asset judged" })).toBeTruthy();
  expect(stageMarks()).toEqual([]);
});

test("?at= stellt die Stelle nach dem Neuladen wieder her; ein Slug, der nicht mehr neu ist, beginnt vorn", async () => {
  server();
  renderApp("/p/space-boys/durchgang?at=knall");
  await asset("Knall");
  expect(screen.getByText("3 of 4")).toBeTruthy();
  cleanup();
  renderApp("/p/space-boys/durchgang?at=weg");
  await asset("Boom");
});

test("Rückgängig führt zum beurteilten Asset zurück; es ist wieder offen", async () => {
  fakeTimers();
  const calls = server();
  const router = renderApp("/p/space-boys/durchgang");
  await asset("Boom");
  press("Enter");
  await asset("Zisch");
  const notice = document.querySelector("[data-slot=held-notice]") as HTMLElement;
  expect(notice.textContent).toContain("Looks good: #1 · Boom, Lauf");
  fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
  await asset("Boom");
  await waitFor(() => expect(router.state.location.search).toEqual({ at: "boom" }));
  expect(progress()[0]).toBe("Boom: open");
  // Das Zeichen ist mit dem Urteil weg.
  expect(stageMarks()).toEqual([]);
  await elapse(HOLD_MS * 2);
  expect(verdictCalls(calls)).toEqual([]);
});

test("Esc führt zur Projektseite; ohne Neues sagt der Durchgang das", async () => {
  server([castEntry("space-boys", "Alt", { state: "never" })]);
  const router = renderApp("/p/space-boys/durchgang");
  expect(await screen.findByText("Nothing new in this project")).toBeTruthy();
  press("Escape");
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/space-boys"));
});

test("C kommentiert die aktuelle Version; danach folgt die Zusammenfassung mit dem Kommentar", async () => {
  const calls = server([KNALL]);
  renderApp("/p/space-boys/durchgang");
  await asset("Knall");
  press("c");
  const dialog = within(await screen.findByRole("dialog", { name: "Comment on Knall v2" }));
  fireEvent.change(dialog.getByRole("combobox", { name: "New comment" }), {
    target: { value: "Etwas leiser" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Comment" }));
  expect(await screen.findByRole("heading", { level: 1, name: "1 asset judged" })).toBeTruthy();
  expect(calls.find((c) => c.route === `POST /assets/${KNALL.assetId}/comments`)?.body).toEqual({
    body: "Etwas leiser",
    version: 2,
  });
  expect(screen.getByText("0 confirmed, 0 repicked, 0 none fits, 1 commented.")).toBeTruthy();
  expect(document.querySelector("[data-slot=pass-to-agent]")?.textContent).toBe(
    "Knall: Comment on the current version",
  );
});

test("Viele Assets: ein einziger Balken mit den Farben der Urteile statt eines Knopfes je Asset; „n von m“ bleibt", async () => {
  const many = Array.from({ length: 60 }, (_, i) =>
    castEntry("space-boys", `Ton ${i + 1}`, { state: "new", type: "audio" }),
  );
  server(many);
  renderApp("/p/space-boys/durchgang");
  await asset("Ton 1");
  expect(screen.getByText("1 of 60")).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "Progress" })).toBeNull();
  expect(tally()).toBe("60 open");
  const bar = document.querySelector("[data-slot=pass-progress-bar]") as HTMLElement;
  expect(bar.querySelectorAll("button")).toHaveLength(0);
  // Für Screenreader ausgeblendet: Der Zähler nennt die Zahlen. Das aktuelle Stück trägt die Projektfarbe.
  expect(bar.getAttribute("aria-hidden")).toBe("true");
  expect([...bar.children].findIndex((cell) => cell.hasAttribute("data-current"))).toBe(0);
  press("Enter");
  await asset("Ton 2");
  expect(tally()).toBe("1 confirmed · 59 open");
  expect([...bar.children].map((cell) => cell.getAttribute("data-mark")).slice(0, 3)).toEqual([
    "confirmed",
    "open",
    "open",
  ]);
  expect([...bar.children].findIndex((cell) => cell.hasAttribute("data-current"))).toBe(1);
});

test("Nach einem Klick auf die Wellenform oder eine Variante gehören Enter und Leertaste wieder der Seite; nach dem Wechsel hat der Name den Fokus und der Wechsel wird angesagt", async () => {
  server();
  renderApp("/p/space-boys/durchgang");
  const boom = await asset("Boom");
  mouseClick(screen.getByRole("button", { name: "Play: Current · v3" }));
  expect(document.activeElement).toBe(boom);
  await waitFor(() => expect(played).toHaveLength(1));

  mouseClick(await variants().findByRole("button", { name: "Candidate 2" }));
  expect(document.activeElement).toBe(boom);
  // Leertaste ist „abspielen“ (die Seite), nicht noch einmal die Variante.
  press(" ");
  await waitFor(() => expect(played).toHaveLength(3));
  expect(variants().getByRole("button", { name: "Candidate 2" }).getAttribute("aria-pressed")).toBe(
    "true",
  );

  // Enter ist das Urteil (hier „#2 nehmen“), nicht die zuletzt geklickte Schaltfläche.
  press("Enter");
  const zisch = await asset("Zisch");
  expect(document.querySelector("[data-slot=held-notice]")?.textContent).toContain("Taken: #2");
  await waitFor(() => expect(document.activeElement).toBe(zisch));
  expect(screen.getByText("2 of 4: Zisch")).toBeTruthy();

  // Mit der Tastatur ausgelöst (Tab und Enter) bleibt der Fokus auf der Schaltfläche.
  const before = variants().getByRole("button", { name: "Current · v1" });
  before.focus();
  fireEvent.click(before, { detail: 0 });
  expect(document.activeElement).toBe(before);
});

test("Verweigert der Browser das Abspielen, bleibt der Knopf ohne Meldung; lässt sich die Datei nicht laden, sagt es ein Hinweis", async () => {
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(() =>
    Promise.reject(new DOMException("no gesture", "NotAllowedError")),
  );
  server();
  renderApp("/p/space-boys/durchgang");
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

// --- #353: Bild, 3D, Video und Text, und das Handy ---

const BILD_RUN = {
  ...RUN,
  id: "set-bild",
  ref: "space-boys/bild-lauf",
  name: "Bild, Lauf",
  candidates: 2,
};
const BILD = castEntry("space-boys", "Bild", {
  state: "new",
  type: "image",
  currentVersion: 2,
  compareVersion: 1,
  currentRun: BILD_RUN,
  runs: 1,
});
const CLIP = castEntry("space-boys", "Clip", { state: "new", type: "video" });
const png = (assetId: string, n: number) =>
  version(assetId, n, {
    metadata: { auto: { image: { width: 512, height: 512, format: "png" } } },
    files: [
      { path: `bild${n}.png`, sha256: "c".repeat(64), role: "main", size: 10, mime: "image/png" },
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
      hit("space-boys", "Boom", { type: "audio", currentVersion: 3 }),
      hit("space-boys", "Zisch", { type: "audio" }),
      hit("space-boys", "Knall", { type: "audio", currentVersion: 2 }),
      hit("space-boys", "Bild", { currentVersion: 2 }),
      hit("space-boys", "Clip", { type: "video" }),
      hit("space-boys", "Boom, Lauf", { id: RUN.id, kind: "candidate_set" }),
      hit("space-boys", "Bild, Lauf", { id: BILD_RUN.id, kind: "candidate_set" }),
    ],
    versions: {
      [BOOM.assetId]: [1, 2, 3].map((n) => wav(BOOM.assetId, n, "boom")),
      [ZISCH.assetId]: [wav(ZISCH.assetId, 1, "zisch")],
      [KNALL.assetId]: [1, 2].map((n) => wav(KNALL.assetId, n, "knall")),
      [BILD.assetId]: [1, 2].map((n) => png(BILD.assetId, n)),
      [CLIP.assetId]: [webm(CLIP.assetId)],
      [RUN.id]: [1, 2, 3].map(wavCandidate),
      [BILD_RUN.id]: [1, 2].map((n) =>
        candidate(BILD_RUN.id, n, {
          metadata: { auto: { image: { width: 512, height: 512, format: "png" } } },
        }),
      ),
    },
    choices: { [RUN.id]: { favorite: 1, pick: 1 }, [BILD_RUN.id]: { favorite: 1, pick: 1 } },
    ...fields,
  });
}

/** Rahmen und Bild haben eine Größe (jsdom misst nicht); sonst gibt es keinen Schieberegler. */
function mockFrame(width = 800, height = 600) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height);
}

/** Die Bilder in der großen Ansicht, als Pfad ihrer Adresse. */
const stageImages = () =>
  [...document.querySelectorAll<HTMLImageElement>("[data-slot=pass-stage] img")].map(
    (img) => new URL(img.src).pathname,
  );
/** Öffnet die Übersicht der Tasten (`?`), liest ihre Zeilen und schließt sie wieder (`Esc`). */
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

test("Bild: der Viewer in der großen Ansicht; B schaltet den Schieberegler mit Bisher ein und aus; ein Kandidat zeigt sein Bild", async () => {
  mockFrame();
  Element.prototype.setPointerCapture = vi.fn();
  typesServer([BILD]);
  renderApp("/p/space-boys/durchgang");
  await asset("Bild");
  await waitFor(() =>
    expect(stageImages()).toContain(`/api/v1/assets/${BILD.assetId}/versions/2/files/bild2.png`),
  );
  // Keine Leertaste beim Bild: Hier spielt nichts.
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
  expect(stageImages()).toContain(`/api/v1/assets/${BILD.assetId}/versions/2/files/bild2.png`);

  await variants().findByRole("button", { name: "Candidate 2" });
  press("2");
  await waitFor(() =>
    expect(stageImages()).toContain(`/api/v1/assets/${BILD_RUN.id}/versions/2/files/2.png`),
  );
  expect(screen.getByRole("button", { name: "Take #2" })).toBeTruthy();
  // Mit einem Kandidaten gewählt schaltet B den Regler ein und danach zurück zum Kandidaten.
  press("b");
  await screen.findByRole("slider");
  press("b");
  await waitFor(() =>
    expect(stageImages()).toContain(`/api/v1/assets/${BILD_RUN.id}/versions/2/files/2.png`),
  );
  // In der Übersicht der Tasten steht, was die Tasten beim Bild tun: `b` ist der Schieberegler, die Ziffern zeigen.
  const rows = await helpRows();
  expect(rows).toContainEqual(["b", "Slider with the version before, on or off"]);
  expect(rows).toContainEqual(["1–2", "Show a candidate"]);
  expect(rows.map(([key]) => key)).not.toContain("Space");
});

test("Video: Leertaste spielt und hält an; nach einem Urteil spielt das Video nicht von selbst", async () => {
  typesServer([KNALL, CLIP]);
  renderApp("/p/space-boys/durchgang");
  await asset("Knall");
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

  // Kann der Browser die Datei nicht abspielen, zeigt der Viewer die Dateiinfo: Dann gibt es keine Leertaste.
  fireEvent.error(video);
  await waitFor(() => expect(document.querySelector("[data-slot=pass-stage] video")).toBeNull());
  expect(await helpKeys()).not.toContain("Space");
});

test("Am Handy: unten Passt, Andere, Keiner passt; Andere öffnet die Kandidaten in einem Blatt, darunter Kommentieren; „#2 nehmen“ urteilt", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  try {
    typesServer([BOOM, ZISCH]);
    const router = renderApp("/p/space-boys/durchgang");
    await asset("Boom");
    // Der Fortschritt ist ein Streifen ohne Sprung: Striche von 8 px trifft kein Finger.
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
    // Solange das Blatt offen ist, ruhen die Tasten der Seite; Esc schließt es, der Fokus geht zurück auf „Andere“.
    press("x");
    press("ArrowRight");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Boom" })).toBeTruthy();
    press("Escape");
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Other candidates" })).toBeNull(),
    );
    expect(router.state.location.pathname).toBe("/p/space-boys/durchgang");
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
    await asset("Zisch");
    expect(document.querySelector("[data-slot=held-notice]")?.textContent).toContain("Taken: #2");

    // Ohne Lauf keine anderen Kandidaten, aber Kommentieren.
    fireEvent.click(
      within(screen.getByRole("group", { name: "Verdict on Zisch" })).getByRole("button", {
        name: "Others",
      }),
    );
    const none = within(await screen.findByRole("group", { name: "Other candidates" }));
    expect(none.getByText("Without a run there are no other candidates.")).toBeTruthy();
    fireEvent.click(none.getByRole("button", { name: "Comment" }));
    expect(await screen.findByRole("dialog", { name: "Comment on Zisch v1" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Other candidates" })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("Die Hinweise der Urteile verdecken den Namen nicht, auch nicht zwei (ein gescheiterter und der jüngste): Die Seite hält so viel Platz frei, wie sie hoch sind", async () => {
  server([ZISCH, KNALL]);
  renderApp("/p/space-boys/durchgang");
  await asset("Zisch");
  const page = document.querySelector("[data-slot=pass-page]") as HTMLElement;
  const notices = document.querySelector("[data-slot=held-notices]") as HTMLElement;
  // Ohne Hinweis hält die Seite oben nichts frei.
  expect(page.style.paddingTop).toBe("");
  expect(page.className).not.toContain("pt-12");
  // Zwei Hinweise reichen bis 150 px, die Seite beginnt bei 60 px: 150 + 8 − 60 = 98 px Platz.
  vi.spyOn(notices, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 8, 400, 142));
  vi.spyOn(page, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 60, 400, 600));
  press("Enter");
  await asset("Knall");
  await waitFor(() => expect(page.style.paddingTop).toBe("98px"));
});

test("Scheitert ein Urteil, während die Zusammenfassung steht, öffnet der Durchgang das gescheiterte Asset", async () => {
  fakeTimers();
  server([HELD, ZISCH, KNALL], {
    conflicts: { [`POST /assets/${ZISCH.assetId}/versions/1/status`]: "invalid_status" },
  });
  renderApp("/p/space-boys/durchgang");
  await asset("Zisch");
  press("Enter");
  await asset("Knall");
  press("Enter");
  await asset("Held");
  press("Enter");
  await screen.findByRole("heading", { level: 1, name: "3 assets judged" });
  await elapse();
  expect(await asset("Zisch")).toBeTruthy();
  expect(progress()).toEqual(["Zisch: open", "Knall: Looks good", "Held: Looks good"]);
});

// Nachtrag zu ADR 0025 (Gesamtprüfung, #369): das Ende ohne vollständiges Urteil, die Sperre der Urteilstasten, ohne Abgleich.

test("Das Ende ist jederzeit erreichbar: → hinter dem letzten Asset und „End pass“; ← führt zurück zum letzten; das Ende nennt, was nicht beurteilt ist, und markiert genau den Rest des Abzugs; nichts wird dabei gesendet", async () => {
  fakeTimers();
  const calls = server();
  const router = renderApp("/p/space-boys/durchgang");
  await asset("Boom");
  press("ArrowRight");
  await asset("Zisch");
  press("Enter"); // Zisch: Passt
  await asset("Knall");
  press("ArrowRight");
  await asset("Held");
  press("ArrowRight");
  const end = await screen.findByRole("heading", { level: 1, name: "1 asset judged" });
  await waitFor(() => expect(document.activeElement).toBe(end));
  expect(screen.getByText("3 not judged.")).toBeTruthy();
  // Die Zahl kommt aus dem Abzug (ohne Urteil), nicht aus den Zahlen des Servers (dort noch 4).
  expect(
    screen.getByRole("button", { name: "Mark the rest as seen (3 in the project)" }),
  ).toBeTruthy();
  expect(screen.queryByText(/new since/)).toBeNull();
  // Kein Balken des Fortschritts ist der aktuelle.
  expect(document.querySelector("[aria-current=step]")).toBeNull();

  press("ArrowLeft");
  await asset("Held");
  expect(screen.getByText("4 of 4")).toBeTruthy();
  // „End pass“ führt von jedem Asset zum Ende.
  press("ArrowLeft");
  await asset("Knall");
  fireEvent.click(screen.getByRole("button", { name: "End pass" }));
  await screen.findByRole("heading", { level: 1, name: "1 asset judged" });
  expect(router.state.location.pathname).toBe("/p/space-boys/durchgang");
  expect(verdictCalls(calls)).toEqual([]);
  expect(calls.filter((c) => c.route === "PUT /projects/space-boys/seen")).toEqual([]);

  // Nur das eine Urteil geht nach 5 s raus; danach markiert der Knopf den Rest bis `asOf` des Abzugs.
  await elapse();
  await waitFor(() => expect(verdictCalls(calls)).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Mark the rest as seen (3 in the project)" }));
  await elapse();
  await waitFor(() =>
    expect(calls.find((c) => c.route === "PUT /projects/space-boys/seen")?.body).toEqual({
      until: "2026-01-01T00:00:00.000Z",
    }),
  );
});

test("Ist seit dem Abzug Neues dazugekommen, sagt das Ende es in einem Satz", async () => {
  const later = castEntry("space-boys", "Spät", {
    state: "new",
    type: "audio",
    changedAt: "2026-01-02T00:00:00.000Z",
  });
  const cast = { items: [ZISCH, KNALL], syncedAt: "2026-11-28T08:00:00.000Z" };
  server([ZISCH, KNALL], { cast: { "space-boys": cast } });
  renderApp("/p/space-boys/durchgang");
  await asset("Zisch");
  // Ein Asset kommt nach dem Abzug dazu.
  cast.items = [later, ZISCH, KNALL];
  fireEvent.click(screen.getByRole("button", { name: "End pass" }));
  await screen.findByRole("heading", { level: 1, name: "0 assets judged" });
  expect(await screen.findByText("1 new since you started: it stays new.")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Mark the rest as seen (2 in the project)" }),
  ).toBeTruthy();
});

test("Urteilstasten gelten erst 300 ms nach dem Erscheinen eines Assets: Ein zweites schnelles Enter beurteilt das nächste nicht", async () => {
  PASS_TIMING.verdictKeyDelayMs = 300;
  server([ZISCH, KNALL]);
  renderApp("/p/space-boys/durchgang");
  await asset("Zisch");
  const keysOn = () =>
    waitFor(() =>
      expect(document.querySelector("[data-slot=pass-asset]")?.getAttribute("data-keys")).toBe(
        "on",
      ),
    );
  await keysOn();
  press("Enter");
  await asset("Knall");
  press("Enter");
  press("x");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(progress()).toEqual(["Zisch: Looks good", "Knall: open"]);
  await keysOn();
  press("Enter");
  await screen.findByRole("heading", { level: 1, name: "2 assets judged" });
});

test("Ohne Abgleich steht im Durchgang kein „nicht im Spiel“", async () => {
  server([ZISCH], { cast: { "space-boys": { items: [ZISCH], syncedAt: null } } });
  renderApp("/p/space-boys/durchgang");
  await asset("Zisch");
  expect(screen.queryByText("Not in game")).toBeNull();
  cleanup();
  server([ZISCH]);
  renderApp("/p/space-boys/durchgang");
  await asset("Zisch");
  expect(screen.getByText("Not in game")).toBeTruthy();
});
