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
  version,
} from "./test-utils";

// Der Durchgang (ADR 0025, Abschnitt 4, #352): die neuen Assets eines Projekts nacheinander, Urteile per Tastatur.

/** Was `play()` abgespielt hat (die Adresse der Datei); jsdom spielt nichts. */
let played: string[] = [];
beforeEach(() => {
  played = [];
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
  usage: { state: "in_game", version: 2, path: "sfx/boom.wav", morePaths: 0, until: null },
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
const progress = () =>
  within(screen.getByRole("navigation", { name: "Progress" }))
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label"));

test("Einstieg: „Neues durchgehen (n)“ neben „… als gesehen markieren“, mit dem Typfilter der Liste", async () => {
  server();
  renderApp("/p/space-boys?type=audio");
  const start = await screen.findByRole("link", { name: "Go through new (3)" });
  expect(start.getAttribute("href")).toBe("/p/space-boys/durchgang?type=audio");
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
      .map((b) => b.dataset.variant),
  ).toEqual(["old", "1", "2", "3"]);
  // Ohne Geste auf der Seite spielt nichts von selbst; der Knopf bleibt.
  expect(played).toEqual([]);
  expect(screen.getByRole("button", { name: "Play: Current · v3" })).toBeTruthy();
});

test("Ohne Lauf der aktuellen Version: keine Kandidaten, „Aktuell“ und ein Link auf die Läufe; Bisher gesperrt ohne Vergleich", async () => {
  server();
  renderApp("/p/space-boys/durchgang?at=zisch");
  await asset("Zisch");
  expect(
    variants()
      .getAllByRole("button")
      .map((b) => b.dataset.variant),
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
  // Andere Typen zeigen bis #353 Vorschau und Dateiinfo.
  expect(await screen.findByText("hull.png")).toBeTruthy();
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
  expect(screen.getByRole("img", { name: "0 of 60 judged" })).toBeTruthy();
  const bar = document.querySelector("[data-slot=pass-progress-bar]") as HTMLElement;
  expect(bar.querySelectorAll("button")).toHaveLength(0);
  press("Enter");
  await asset("Ton 2");
  expect(screen.getByRole("img", { name: "1 of 60 judged" })).toBeTruthy();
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
