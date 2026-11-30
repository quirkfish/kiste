// Die eine Ansicht eines Kandidaten-Sets (ADR 0020, #294, ADR 0021) auf der Seite des Sets: Raster mit Marken, Nehmen,
// + Behalten, Passt und Keiner passt, jede Aktion 5 s zurückgehalten, dazu Einzelansicht, Tastatur und Fokus. Was der
// Start mit wartenden Sets tut, prüft `start.test.tsx`.
import type { Candidate } from "@kiste/api";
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

const SPACE = project("space-boys", { name: "Space Boys" });
const SET = hit("space-boys", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 12,
});
const PATH = "/p/space-boys/sets/anchor-run";
const KEPT = {
  versionId: "x",
  assetId: "a-x",
  ref: "space-boys/anchor-x",
  version: 1,
  by: null,
  at: "2026-10-19T12:00:00.000Z",
};
/** Das Ziel des Sets, in dem Favorit und Wahl als Versionen liegen. */
const TARGET = hit("space-boys", "Anchor", { id: "a-anchor", currentVersion: 1 });

/** 12 Kandidaten mit Seed `1000 + n`, Prompt `anchor variante n` und Hauptdatei `anchor_n.png`; `fields` je Nummer. */
const candidates = (fields: Record<number, Partial<Candidate>> = {}) =>
  Array.from({ length: 12 }, (_, i) =>
    candidate("set1", i + 1, {
      provenance: { seed: 1000 + i + 1, prompt: `anchor variante ${i + 1}` },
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

/** Der Agent hat #2 als Favorit gesetzt: Er ist die Wahl und Version 1 des Ziels „Anchor“. */
const FAVORITE: { versions: FakeState["versions"]; choices: Record<string, Partial<FakeChoices>> } =
  {
    versions: {
      set1: candidates({
        2: {
          targetVersion: { version: 1, url: "https://kiste.example/p/space-boys/a/anchor?v=1" },
        },
      }),
      [TARGET.id]: [version(TARGET.id, 1)],
    },
    choices: { set1: { favorite: 2, pick: 2, targetId: TARGET.id } },
  };

/**
 * Wie `FAVORITE`, aber der Agent hat danach eine neuere Version (v2) ins Ziel geladen: Sie ist die aktuelle, die Wahl #2
 * (v1) ist verdrängt (ADR 0021).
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

/** Öffnet die Seite des Sets und wartet, bis das Raster da ist. */
async function open(path = PATH, extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(path);
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  await screen.findByRole("list", { name: "Candidates" });
  return { calls, router };
}
/** Öffnet die Adresse und wartet nur auf den Kopf des Sets (für Ansichten ohne Raster). */
async function openHeader(path: string, extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(path);
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  return { calls, router };
}
/** Öffnet die Einzelansicht von Kandidat `n` und wartet, bis ihre Überschrift da ist. */
async function openSingle(n: number, extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(`${PATH}?c=${n}`);
  await screen.findByRole("heading", { name: `Candidate ${n} of 12`, level: 2 });
  return { calls, router };
}

const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
/** Eine Taste auf der Seite (kein Eingabefeld hat den Fokus). */
const key = (name: string, target: Element = document.body) => press(target, { key: name });
const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
const tileLink = (n: number) => within(tile(n)).getAllByRole("link")[0] as HTMLElement;
/** Die Nummer der hervorgehobenen Kachel. */
const highlighted = () =>
  document.querySelector('li[aria-current="true"]')?.getAttribute("data-number");
const numbers = () =>
  [...document.querySelectorAll("li[data-number]")].map((li) =>
    Number(li.getAttribute("data-number")),
  );
/** Der Filmstreifen der großen Ansicht. */
const film = () => within(screen.getByRole("group", { name: "Filmstrip of the candidates" }));
/** Die Leiste unten mit Passt und Keiner passt. */
const bar = () => within(screen.getByRole("region", { name: "Decision" }));
/** Die Ansage für Screenreader (die Live-Region der Seite; die Panels haben eigene Statusanzeigen). */
const announced = () => document.querySelector("[data-slot=announcement]")?.textContent;
/** Die Hinweise der zurückgehaltenen Aktionen am oberen Rand. */
const notices = () =>
  [...document.querySelectorAll<HTMLElement>("[data-slot=held-notice]")].map((n) => ({
    state: n.dataset.state,
    text: n.textContent,
  }));
const notice = () => within(document.querySelector("[data-slot=held-notice]") as HTMLElement);
/** Die Anfragen der Aktionen an das Set. */
const actions = (calls: Call[]) =>
  calls
    .filter((c) => /^(PUT|POST) \/candidate-sets\/set1\/(decision|promote)$/.test(c.route))
    .map((c) => ({ route: c.route, body: c.body, key: c.headers.get("idempotency-key") }));
/** Wartet einen Moment, bis Anfragen durch sind. */
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
/** Lässt die 5 s verstreichen (die Aktion geht raus); die Uhr ist falsch, damit der Test nicht wartet. */
async function elapse(ms = HOLD_MS) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}
/** Falsche Uhr nur für Zeitgeber; die Zeit läuft trotzdem weiter, sonst warteten `findBy…` ewig. */
const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });

const heading = (n: number) =>
  screen.findByRole("heading", { name: `Candidate ${n} of 12`, level: 2 });

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden.
test("Raster: alle Kandidaten nach Nummer mit Dateiname, lazy Thumbnails und den Marken Favorit und Behalten; vor einer Entscheidung kein „Gewählt“", async () => {
  await open(PATH, {
    versions: {
      ...FAVORITE.versions,
      set1: candidates({
        2: {
          targetVersion: { version: 1, url: "https://kiste.example/p/space-boys/a/anchor?v=1" },
        },
        4: { promoted: KEPT },
        5: { thumbnailSha256: null },
      }),
    },
    choices: FAVORITE.choices,
  });

  expect(numbers()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  // Der Name der Kachel nennt Nummer und Marken; sie führt zur Einzelansicht.
  expect(tileLink(1).getAttribute("aria-label")).toBe("Candidate 1");
  // Vor einer Entscheidung eines Menschen ist die Wahl der Favorit des Agenten: kein „Picked“, kein Rahmen (ADR 0021).
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite");
  expect(within(tile(2)).queryByText("Picked")).toBeNull();
  expect(tile(2).className).not.toContain("border-signal");
  expect(tileLink(4).getAttribute("aria-label")).toBe("Candidate 4, Kept");
  expect(tileLink(2).getAttribute("href")).toBe(`${PATH}?c=2`);
  expect(within(tile(1)).getByText("anchor_1.png")).toBeTruthy();
  // Der Favorit führt zu seiner Version im Ziel, „Behalten“ zum eigenen Asset.
  expect(
    within(tile(2))
      .getByRole("link", { name: "Agent's favorite: version 1 of space-boys/anchor" })
      .getAttribute("href"),
  ).toBe("/p/space-boys/a/anchor?v=1");
  expect(within(tile(2)).getByText("Agent's favorite")).toBeTruthy();
  expect(
    within(tile(4)).getByRole("link", { name: "Kept as space-boys/anchor-x" }).getAttribute("href"),
  ).toBe("/p/space-boys/a/anchor-x");
  // Nehmen nicht an der Wahl (ihre Version ist die aktuelle des Ziels), Behalten auch nicht an einem schon behaltenen.
  expect(within(tile(1)).getByRole("button", { name: "Take candidate 1" })).toBeTruthy();
  expect(within(tile(1)).getByRole("button", { name: "Keep candidate 1" })).toBeTruthy();
  expect(within(tile(2)).queryByRole("button")).toBeNull();
  expect(within(tile(4)).getByRole("button", { name: "Take candidate 4" })).toBeTruthy();
  expect(within(tile(4)).queryByRole("button", { name: "Keep candidate 4" })).toBeNull();
  // Die Leiste unten nennt die Wahl; Passt und Keiner passt.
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
  // Thumbnails laden erst, wenn sie ins Bild kommen; ohne Thumbnail steht ein Platzhalter da.
  const images = [...document.querySelectorAll<HTMLImageElement>("li[data-number] img")];
  expect(images).toHaveLength(11);
  for (const img of images) {
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("src")).toBe(`/api/v1/blobs/${THUMB}`);
  }
  expect(tile(5).querySelector("img")).toBeNull();
  expect(highlighted()).toBe("1");
  // Keine Markierungen, keine Auswahl, kein Finale, keine Schritte, kein Status.
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /favorite/i })).toBeNull();
  expect(screen.queryByRole("list", { name: "Steps of this run" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  // Auf dem Handy zwei Spalten, ab `sm` so viele, wie passen; der Standard ist die mittlere Größe.
  const grid = screen.getByRole("list", { name: "Candidates" });
  expect(grid.className).toContain("grid-cols-2");
  expect(grid.className).toContain("minmax(11rem,1fr)");
}, 30_000);

test("bis 6 Kacheln teilen sie sich die Breite und die Wahl der Größe entfällt; ohne Wahl gibt es kein Passt", async () => {
  await open(`${PATH}?size=s`, { versions: { set1: candidates().slice(0, 6) } });
  const grid = screen.getByRole("list", { name: "Candidates" });
  expect(grid.className).toContain("auto-fit");
  expect(screen.queryByRole("radiogroup", { name: "Tile size" })).toBeNull();
  expect(bar().getByText("No pick yet: take a candidate, or say that none fits.")).toBeTruthy();
  expect(bar().queryByRole("button", { name: /^Looks good/ })).toBeNull();
  expect(bar().getByRole("button", { name: /^None fits/ })).toBeTruthy();
});

/**
 * Ein zweites Set, das auf dich wartet: Auf der Seite eines Sets führt eine Entscheidung trotzdem nicht dorthin, man
 * bleibt (ADR 0021).
 */
const WING = hit("space-boys", "Wing Run", {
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
      inboxEntry("space-boys", "Anchor Run", { assetId: "set1", kind: "candidate_set" }),
      inboxEntry("space-boys", "Wing Run", { assetId: "set2", kind: "candidate_set" }),
    ],
  },
} satisfies Partial<FakeState>;

test("Nehmen: 5 s Rückhalt mit „Rückgängig“, dann `picked` mit Idempotency-Key; man bleibt auf der Seite, das Band zeigt die Entscheidung", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, NEXT);
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }));
  // Man bleibt auf der Seite des Sets, obwohl ein anderes wartet (ADR 0021); der Hinweis steht oben.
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
  // Angekommen: ein kurzer Hinweis mit dem Link zum Ziel, das jetzt die Version des Kandidaten trägt.
  const link = await notice().findByRole("link", { name: "Open asset" });
  expect(link.getAttribute("href")).toBe("/p/space-boys/a/anchor?v=2");
  expect(notices()[0]?.state).toBe("done");
  // Das Set lädt neu: Das Band zeigt die Entscheidung, #5 heißt jetzt „Picked“, der Favorit nur noch Favorit.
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

test("Rückgängig innerhalb der 5 s: Der Server erfährt nichts, man bleibt im Set", async () => {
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

test("Doppelklick auf Passt und noch ein `p`: eine Aktion, ein Hinweis; man bleibt im Set", async () => {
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

test("der zweite Klick eines Doppelklicks entscheidet nichts: Rückte der nächste Eintrag nach, träfe er ihn", async () => {
  await open(PATH, FAVORITE);
  fireEvent.click(bar().getByRole("button", { name: /^Looks good/ }), { detail: 2 });
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }), {
    detail: 2,
  });
  expect(heldActions.getSnapshot()).toEqual([]);
  // Mit der Tastatur ausgelöst (`detail` 0) zählt der Klick.
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }), {
    detail: 0,
  });
  expect(heldActions.getSnapshot().map((a) => [a.kind, a.number])).toEqual([["take", 5]]);
});

test("Passt: Man bleibt auf der Seite, auch wenn ein anderes Set wartet; danach heißt die Wahl „Picked“", async () => {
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
  // Erst nach der Entscheidung trägt die Wahl „Picked“ und den Rahmen; der Link auf ihre Version sitzt jetzt dort.
  await waitFor(() =>
    expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite, Picked"),
  );
  expect(tile(2).className).toContain("border-signal");
  expect(
    within(tile(2))
      .getByRole("link", { name: "Picked: version 1 of space-boys/anchor" })
      .getAttribute("href"),
  ).toBe("/p/space-boys/a/anchor?v=1");
  expect(within(tile(2)).queryByRole("link", { name: /^Agent's favorite:/ })).toBeNull();
});

test("Passt schickt die Nummer der angezeigten Wahl, auch wenn der Agent inzwischen einen anderen Favoriten setzt", async () => {
  fakeTimers();
  const choices = { set1: { ...FAVORITE.choices.set1 } };
  const { calls } = await open(PATH, { ...FAVORITE, choices });
  expect(bar().getByText("Pick: #2")).toBeTruthy();
  fireEvent.click(bar().getByRole("button", { name: /^Looks good/ }));
  // In den 5 s setzt der Agent #7 als Favoriten (und damit als Wahl).
  Object.assign(choices.set1, { favorite: 7, pick: 7 });
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "picked", number: 2, makeCurrent: false },
    ]),
  );
});

test("Passt an einer verdrängten Wahl bestätigt sie nur (`makeCurrent: false`): Die neuere Version bleibt die aktuelle", async () => {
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
  // Man bleibt im Set: entschieden, und die Wahl trägt weiter Nehmen, denn v2 ist noch die aktuelle Version des Ziels.
  await screen.findByRole("region", { name: "Decided" });
  expect(router.state.location.pathname).toBe(PATH);
  expect(within(tile(2)).getByRole("button", { name: "Take candidate 2" })).toBeTruthy();
});

test("Nehmen an einer verdrängten Wahl (`n`, `makeCurrent: true`) macht ihre Version wieder zur aktuellen; danach fehlt es dort", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, PUSHED_ASIDE);
  // Die Wahl trägt Nehmen, aber nicht Behalten; vor einer Entscheidung heißt sie nur Favorit des Agenten.
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite");
  expect(within(tile(2)).getByRole("button", { name: "Take candidate 2" })).toBeTruthy();
  expect(within(tile(2)).queryByRole("button", { name: "Keep candidate 2" })).toBeNull();
  key("ArrowRight"); // 2: die Wahl
  key("n");
  expect(notices().map((n) => n.text)).toEqual(["Taken: #2 · Anchor RunUndo"]);
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "picked", number: 2, makeCurrent: true },
    ]),
  );
  await waitFor(() => expect(notices()[0]?.state).toBe("done"));
  // Man bleibt im Set: v1 ist wieder die aktuelle Version, an der Wahl gibt es kein Nehmen mehr.
  await screen.findByRole("region", { name: "Decided" });
  expect(router.state.location.pathname).toBe(PATH);
  await waitFor(() => expect(within(tile(2)).queryByRole("button")).toBeNull());
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite, Picked");
  expect(within(tile(3)).getByRole("button", { name: "Take candidate 3" })).toBeTruthy();
});

/**
 * Rohmaterial-Set (ADR 0021): wie `FAVORITE`, aber der Agent hat aus #2 Version 1 des Ziels gebaut (`set_built`) und ihn
 * dann zum Favoriten gemacht; alle anderen Kandidaten sind nicht gebaut.
 */
const RAW = {
  ...FAVORITE,
  choices: { set1: { ...FAVORITE.choices.set1, raw: true } },
} satisfies Partial<FakeState>;
const RAW_HINT =
  "The agent builds the asset from the picked candidate. Kiste never copies a candidate into the asset.";
const UNBUILT = "The asset stays as it is until the agent has built a new version from it.";

test("Rohmaterial-Set: der Kopf sagt es; Nehmen eines nicht gebauten Kandidaten meldet statt „Open asset“, dass das Asset bleibt, und an ihm gibt es danach kein Nehmen", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, RAW);
  const header = within(
    screen.getByRole("heading", { name: "Anchor Run", level: 1 }).closest("header") as HTMLElement,
  );
  expect(await header.findByText("Raw material")).toBeTruthy();
  expect(header.getByText(RAW_HINT)).toBeTruthy();
  // Nehmen steht an jedem Kandidaten außer der gebauten, aktuellen Wahl, wie in jedem Set.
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

  // Man bleibt im Set: Das Band sagt dasselbe, solange #5 nicht gebaut ist. An der Wahl gibt es kein Nehmen, am gebauten
  // Favoriten schon (seine Version würde wieder die aktuelle).
  const band = within(await screen.findByRole("region", { name: "Decided" }));
  expect(router.state.location.pathname).toBe(PATH);
  expect(band.getByText("Decided: #5 picked")).toBeTruthy();
  expect(band.getByText(UNBUILT)).toBeTruthy();
  await waitFor(() => expect(tileLink(5).getAttribute("aria-label")).toBe("Candidate 5, Picked"));
  expect(within(tile(5)).queryByRole("button", { name: "Take candidate 5" })).toBeNull();
  expect(within(tile(2)).getByRole("button", { name: "Take candidate 2" })).toBeTruthy();
  // Auch `n` nimmt die nicht gebaute Wahl nicht.
  for (let i = 1; i < 5; i++) key("ArrowRight");
  expect(highlighted()).toBe("5");
  key("n");
  await settled();
  expect(heldActions.getSnapshot().filter((a) => a.state === "held")).toEqual([]);
});

test("Rohmaterial-Set: Passt auf eine nicht gebaute, verworfene Wahl bestätigt sie nur; der Hinweis sagt, dass das Asset bleibt", async () => {
  fakeTimers();
  const { calls, router } = await open(PATH, {
    ...RAW,
    choices: {
      set1: {
        ...RAW.choices.set1,
        pick: 5,
        decision: {
          kind: "none",
          pick: { number: 5, ref: "space-boys/anchor", version: null, url: null },
          favorite: 2,
          reasons: [],
          note: "",
          by: null,
          at: "2026-11-04T09:00:00.000Z",
        },
      },
    },
  });
  // „Keiner passt“ wartet auf keinen Bau: Das Band sagt nichts dazu.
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

test("Rohmaterial-Set auf Deutsch: Marke, Hinweis und das Band", async () => {
  await open(PATH, {
    ...RAW,
    choices: {
      set1: {
        ...RAW.choices.set1,
        pick: 5,
        decision: {
          kind: "picked",
          pick: { number: 5, ref: "space-boys/anchor", version: null, url: null },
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

test("auch eine Aktion, die nach den 5 s von selbst rausgeht, hat `keepalive`: Sie überlebt ein Neuladen gleich danach", async () => {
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

test("Verlassen der Seite (Neuladen) innerhalb der 5 s schickt die Aktion sofort, mit `keepalive`", async () => {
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
  // Die 5 s danach schicken nichts noch einmal.
  await elapse(HOLD_MS);
  expect(actions(calls)).toHaveLength(1);
});

test("schon wenn die Seite verdeckt wird (Handy: App gewechselt, gesperrt), geht die Aktion sofort raus", async () => {
  fakeTimers();
  const { calls } = await open(PATH, FAVORITE);
  fireEvent.click(bar().getByRole("button", { name: /^Looks good/ }));
  await waitFor(() => expect(notices()[0]?.state).toBe("held"));
  // Wieder sichtbar ändert nichts.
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

test("Abmelden schickt wartende Aktionen vorher; scheitert eine dabei, bleibt man angemeldet und sieht es", async () => {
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
  // Ein zweites Abmelden vergisst sie.
  fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Sign in" });
  expect(actions(calls)).toHaveLength(1);
  expect(notices()).toEqual([]);
});

test("Von mehreren wartenden Aktionen steht ein Hinweis da (die jüngste, „+n more“), Rückgängig nimmt sie zurück; ein Fehler bleibt sichtbar", async () => {
  fakeTimers();
  await open(PATH, {
    ...FAVORITE,
    conflicts: { "PUT /candidate-sets/set1/decision": "set_decided" },
  });
  fireEvent.click(within(tile(5)).getByRole("button", { name: "Take candidate 5" }));
  await elapse();
  await waitFor(() => expect(notices()[0]?.state).toBe("failed"));
  // Vier schnelle Entscheidungen an anderen Sets, etwa beim Abarbeiten der Fragen vom Start aus.
  act(() => {
    for (const n of [1, 2, 3, 4]) {
      heldActions.hold({
        kind: "pass",
        target: {
          kind: "set",
          id: `other${n}`,
          projectSlug: "space-boys",
          slug: `run-${n}`,
          name: `Run ${n}`,
        },
        number: 1,
        body: { kind: "picked", number: 1, makeCurrent: false },
        from: PATH,
      });
    }
  });
  // Kein Stapel über der Seite: der Fehler (mit „Erneut versuchen“ bzw. dem Weg zum Set) und die jüngste wartende.
  expect(notices().map((n) => n.state)).toEqual(["failed", "held"]);
  const lead = () =>
    within(document.querySelector("[data-slot=held-notice][data-state=held]") as HTMLElement);
  expect(lead().getByText(/Run 4/)).toBeTruthy();
  expect(lead().getByText(/\+3 more/)).toBeTruthy();
  fireEvent.click(lead().getByRole("button", { name: "Undo" }));
  // Rückgängig nahm die jüngste zurück; jetzt steht die davor da.
  expect(heldActions.getSnapshot().some((a) => a.target.name === "Run 4")).toBe(false);
  expect(lead().getByText(/Run 3/)).toBeTruthy();
  expect(lead().getByText(/\+2 more/)).toBeTruthy();
});

test("+ Behalten an #3: Name aus dem Dateinamen, man bleibt im Set; die Kachel zeigt erst „Keeping …“, dann „Kept“", async () => {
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
    within(tile(3)).getByRole("link", { name: "Kept as space-boys/anchor_3" }).getAttribute("href"),
  ).toBe("/p/space-boys/a/anchor_3");
  expect((await notice().findByRole("link", { name: "Open asset" })).getAttribute("href")).toBe(
    "/p/space-boys/a/anchor_3",
  );
  // Der verdrängte Favorit lässt sich auch behalten; die Wahl nicht.
  expect(within(tile(2)).queryByRole("button", { name: "Keep candidate 2" })).toBeNull();
  expect(router.state.location.pathname).toBe(PATH);
});

test("Keiner passt …: fünf Gründe und die Notiz, keine Rückfrage; `none` mit Gründen in der Reihenfolge der Liste; man bleibt auf der Seite", async () => {
  fakeTimers();
  // Ein anderes Set wartet: Man bleibt trotzdem hier (ADR 0021).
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
  // Kein Kästchen „alle verwerfen“, keine Vorschau des Agenten.
  expect(dialog.queryByRole("checkbox")).toBeNull();
  expect(dialog.queryByText(/reads/)).toBeNull();
  const note = dialog.getByRole("textbox", { name: "Note for Agent (optional)" });
  await waitFor(() => expect(document.activeElement).toBe(note));
  fireEvent.click(dialog.getByRole("button", { name: "Style" }));
  fireEvent.click(dialog.getByRole("button", { name: "Proportions" }));
  fireEvent.change(note, { target: { value: "  Alle zu dunkel  " } });
  press(note, { key: "Enter", metaKey: true });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(notices()[0]?.text).toContain("None fits · Anchor Run");
  expect(screen.queryByRole("region", { name: "Decided" })).toBeNull();
  await elapse();
  await waitFor(() =>
    expect(actions(calls).map((a) => a.body)).toEqual([
      { kind: "none", reasons: ["proportions", "style"], note: "Alle zu dunkel" },
    ]),
  );
  // Angekommen: Man ist noch auf der Seite des Sets, das Band zeigt die Entscheidung.
  expect(router.state.location.pathname).toBe(PATH);
  const band = within(await screen.findByRole("region", { name: "Decided" }));
  expect(band.getByText("Decided: none fits")).toBeTruthy();
  expect(router.state.location.pathname).toBe(PATH);
});

test("ein später Fehler (409 `set_decided`) bleibt stehen, mit „Zum Set“ und „Erneut versuchen“ mit demselben Schlüssel", async () => {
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
  // Er bleibt, bis man ihn schließt oder es noch einmal versucht.
  await elapse(60_000);
  expect(notices()[0]?.state).toBe("failed");

  state.conflicts = {};
  fireEvent.click(notice().getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(notices()[0]?.state).toBe("done"));
  const [first, second] = calls.filter((c) => c.route === "PUT /candidate-sets/set1/decision");
  expect(second?.headers.get("idempotency-key")).toBe(first?.headers.get("idempotency-key"));
  expect(second?.body).toEqual({ kind: "picked", number: 5, makeCurrent: true });
  fireEvent.click(notice().getByRole("button", { name: "Close" }));
  expect(notices()).toEqual([]);
});

test("ein entschiedenes Set zeigt das schlanke Band ohne Zurücknehmen; alle Aktionen bleiben", async () => {
  await open(PATH, {
    ...FAVORITE,
    choices: {
      set1: {
        ...FAVORITE.choices.set1,
        pick: 7,
        decision: {
          kind: "none",
          pick: { number: 7, ref: "space-boys/anchor", version: 2, url: "x" },
          favorite: 2,
          reasons: ["style", "detail"],
          note: "Zu viel Rost.",
          by: { id: "u1", handle: "rainer", name: "Rainer", kind: "human" },
          at: "2026-11-04T09:00:00.000Z",
        },
      },
    },
  });
  const band = within(screen.getByRole("region", { name: "Decided" }));
  expect(band.getByText("Decided: none fits")).toBeTruthy();
  expect(band.getByText(/Rainer · .* · Reasons: Style, Level of detail/)).toBeTruthy();
  expect(band.getByText("Zu viel Rost.")).toBeTruthy();
  expect(band.queryByRole("button")).toBeNull();
  // Die verworfene Wahl trägt „Rejected“; Nehmen, Behalten, Passt und Keiner passt bleiben.
  expect(tileLink(7).getAttribute("aria-label")).toBe("Candidate 7, Rejected");
  expect(tileLink(2).getAttribute("aria-label")).toBe("Candidate 2, Agent's favorite");
  expect(within(tile(2)).getByRole("button", { name: "Take candidate 2" })).toBeTruthy();
  expect(bar().getByRole("button", { name: /^Looks good/ })).toBeTruthy();
  expect(bar().getByRole("button", { name: /^None fits/ })).toBeTruthy();
});

test("ohne Urheber (Admin-Token, alte Übernahme ohne Urheber) nennt das Band niemanden, auch nicht „Admin“", async () => {
  await open(PATH, {
    ...FAVORITE,
    choices: {
      set1: {
        ...FAVORITE.choices.set1,
        decision: {
          kind: "picked",
          pick: { number: 2, ref: "space-boys/anchor", version: 1, url: "x" },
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

test("Tastatur: n nimmt, b behält den hervorgehobenen Kandidaten, an der Wahl tun beide nichts; p heißt Passt", async () => {
  fakeTimers();
  const { router } = await open(PATH, FAVORITE);
  expect(highlighted()).toBe("1");
  key("b");
  await waitFor(() =>
    expect(tileLink(1).getAttribute("aria-label")).toBe("Candidate 1, Keeping …"),
  );
  key("ArrowRight"); // 2: die Wahl
  key("n");
  key("b");
  await settled();
  expect(notices().map((n) => n.text)).toEqual(["Kept: #1 · Anchor RunUndo"]);
  key("ArrowRight"); // 3
  key("n");
  // Beide warten: Der Hinweis zeigt die jüngste und zählt die andere.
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

test("Einzelansicht: Bild, Seed, Prompt, Dateiname, Kommentare, Marken, Nehmen (n) und Behalten (b); kein Status", async () => {
  const { calls } = await openSingle(2, FAVORITE);
  // Das Bild über den Viewer der Detailseite (ImageDisplay): die Bühne nimmt nicht von selbst den Fokus.
  const stage = await screen.findByRole("application", { name: "Image view: Anchor Run" });
  expect(document.activeElement).not.toBe(stage);
  expect(screen.getByText("1002")).toBeTruthy(); // Seed
  expect(screen.getByText("anchor variante 2")).toBeTruthy(); // Prompt
  expect(screen.getByText("anchor_2.png")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Metadata" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Comments" })).toBeTruthy();
  await waitFor(() =>
    expect(calls.some((c) => c.route === "GET /assets/set1/versions/2/renditions")).toBe(true),
  );
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  // Die Wahl: Marken, aber weder Nehmen noch Behalten; vor einer Entscheidung führt der Favorit zu ihrer Version.
  expect(screen.getByText("Agent's favorite")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Agent's favorite: version 1 of space-boys/anchor" }),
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
  // Behalten bleibt in der Einzelansicht; der Knopf ist weg, solange es wartet.
  expect(screen.getByRole("heading", { name: "Candidate 3 of 12", level: 2 })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Keep candidate 3" })).toBeNull();
});

test("Auswahl gibt es nicht mehr; der Cursor gehört zu einem Set: Beim Wechsel zu einem anderen beginnt er neu", async () => {
  const other = hit("space-boys", "Wing Run", {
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
      router.navigate({ to: "/p/$project/sets/$set", params: { project: "space-boys", set } }),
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

test("Fokus in einer Kachel macht sie zum Cursor, auch auf ihren Knöpfen; Enter auf dem Link gehört dem Link", async () => {
  await open();
  const link = tileLink(5);
  fireEvent.focus(link);
  expect(highlighted()).toBe("5");
  // Enter auf einem Link löst ihn aus (nativ): das Kürzel greift nicht ein.
  expect(press(link, { key: "Enter" })).toBe(true);
  const take = within(tile(6)).getByRole("button", { name: "Take candidate 6" });
  fireEvent.focus(take);
  expect(highlighted()).toBe("6");
  // Pfeile gelten weiter, und der Fokus im Raster folgt der Hervorhebung.
  act(() => link.focus());
  expect(highlighted()).toBe("5");
  press(link, { key: "ArrowRight" });
  expect(highlighted()).toBe("6");
  expect(document.activeElement).toBe(tileLink(6));
});

test("in Eingabefeldern und Dialogen lösen die Tasten nichts aus", async () => {
  await openSingle(5, FAVORITE);
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  // `c` öffnet den Editor (die Kürzel der Kommentare gelten hier mit); Tippen darin nimmt und behält nichts.
  key("c");
  const editor = await comments.findByRole("combobox", { name: "New comment" });
  for (const name of ["n", "b", "p", "x", " ", "ArrowRight", "ArrowLeft", "Enter"]) {
    expect(press(editor, { key: name }), name).toBe(true);
  }
  press(editor, { key: "Escape" });
  await settled();
  expect(heldActions.getSnapshot()).toEqual([]);
  expect(screen.getByRole("heading", { name: "Candidate 5 of 12", level: 2 })).toBeTruthy();

  // Hinter einem offenen Dialog (die Hilfe) ruhen sie ebenfalls.
  press(document.body, { key: "?", shiftKey: true });
  const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  for (const name of ["n", "b", "p", "ArrowRight", "Escape"]) {
    press(within(dialog).getByRole("button", { name: "Close" }), { key: name });
  }
  expect(heldActions.getSnapshot()).toEqual([]);
  expect(screen.queryByRole("heading", { name: "Candidate 6 of 12" })).toBeNull();
});

test("auf der Bildbühne gehören Pfeile und Zeichen dem Viewer, die Bühne bekommt nicht von selbst den Fokus", async () => {
  const { router } = await openSingle(5);
  const stage = await screen.findByRole("application", { name: "Image view: Anchor Run" });
  expect(document.activeElement).not.toBe(stage);
  // Fokussiert, behandelt sie Pfeile selbst: kein Blättern, kein Nehmen.
  stage.focus();
  press(stage, { key: "ArrowRight" });
  press(stage, { key: "n" });
  press(stage, { key: "Escape" });
  await settled();
  expect(router.state.location.search).toMatchObject({ c: 5 });
  expect(heldActions.getSnapshot()).toEqual([]);
  // Daneben, auf der Seite, geht es.
  key("ArrowRight");
  await screen.findByRole("heading", { name: "Candidate 6 of 12", level: 2 });
});

test("? nennt die Kürzel der Ansicht: im Raster mit Enter, n, b, p und x, in der Einzelansicht mit Esc", async () => {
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

test("Kopf wie auf der Asset-Seite: zurück mit dem Namen des Projekts, das Menü „…“ mit Verschieben, Archivieren und Papierkorb", async () => {
  await open();
  expect(screen.getByRole("link", { name: "Space Boys" }).getAttribute("href")).toBe(
    "/p/space-boys",
  );
  const menu = await assetMenu();
  expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Move",
    "Archive",
    "Move to trash",
  ]);
  // Keine Tasten dieser Aktionen mehr im Kopf.
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  for (const name of ["Move", "Archive", "Move to trash"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
});

test("Kopf: archivieren kennzeichnet das Set; Behalten an einem archivierten scheitert verständlich", async () => {
  fakeTimers();
  await open();
  const header = () =>
    within(screen.getByRole("heading", { level: 1 }).closest("header") as HTMLElement);
  expect(header().queryByText("Archived")).toBeNull();
  // Archivieren steht wie auf der Asset-Seite im Menü „…“.
  await chooseAssetAction("Archive");
  expect(await header().findByText("Archived")).toBeTruthy();
  // Das Set bleibt lesbar; Behalten lehnt der Server ab, der Hinweis sagt, was zu tun ist.
  fireEvent.click(within(tile(1)).getByRole("button", { name: "Keep candidate 1" }));
  await elapse();
  expect(await notice().findByText("This set is archived. Restore it first.")).toBeTruthy();
  await chooseAssetAction("Restore");
  await waitFor(() => expect(header().queryByText("Archived")).toBeNull());
});

test("die alte Adresse des Finales führt auf die Seite des Sets", async () => {
  const { router } = await openHeader(`${PATH}/finale?c=1,2`);
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.pathname).toBe(PATH);
  expect(router.state.location.search).toEqual({});
});

test("alle Texte gibt es auf Deutsch", async () => {
  fakeTimers();
  await open(PATH, FAVORITE);
  await i18n.changeLanguage("de");
  try {
    await screen.findByRole("list", { name: "Kandidaten" });
    expect(tileLink(2).getAttribute("aria-label")).toBe("Kandidat 2, Favorit des Agenten");
    expect(
      within(tile(2)).getByRole("link", {
        name: "Favorit des Agenten: Version 1 von space-boys/anchor",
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

test("Kachelgröße wählbar: klein, mittel, groß; ersetzt den Eintrag im Verlauf", async () => {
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
  // Der Standard steht nicht in der Adresse, und die Größe ist kein Schritt für die Zurück-Taste.
  expect(router.state.location.search.size).toBeUndefined();
  expect(router.history.length).toBe(1);
});

test("Tastatur im Raster: Pfeile bewegen die Hervorhebung, Enter öffnet, Esc führt zurück zur selben Kachel", async () => {
  const { router } = await open();
  expect(highlighted()).toBe("1");

  expect(key("ArrowRight")).toBe(false); // behandelt: kein Scrollen der Seite
  key("ArrowRight");
  key("ArrowRight");
  expect(highlighted()).toBe("4");
  expect(announced()).toBe("Candidate 4");
  key("ArrowLeft");
  expect(highlighted()).toBe("3");
  // Am Rand bleibt sie stehen.
  for (let i = 0; i < 5; i++) key("ArrowLeft");
  expect(highlighted()).toBe("1");
  for (let i = 0; i < 15; i++) key("ArrowRight");
  expect(highlighted()).toBe("12");
  for (let i = 0; i < 6; i++) key("ArrowLeft");
  expect(highlighted()).toBe("6");

  // Enter öffnet die Einzelansicht des hervorgehobenen Kandidaten (ein Schritt für die Zurück-Taste) …
  expect(key("Enter")).toBe(false);
  await screen.findByRole("heading", { name: "Candidate 6 of 12", level: 2 });
  expect(router.state.location.search).toMatchObject({ c: 6 });
  expect(router.history.length).toBe(2);
  expect(screen.queryByRole("list", { name: "Candidates" })).toBeNull();
  // … Esc führt zurück ins Raster, auf die Kachel, die zuletzt zu sehen war.
  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.search.c).toBeUndefined();
  expect(highlighted()).toBe("6");
});

test("Fokus: Enter in die Einzelansicht setzt ihn auf die Überschrift und sagt den Wechsel an", async () => {
  await open();
  key("ArrowRight");
  key("ArrowRight"); // 3
  expect(announced()).toBe("Candidate 3");

  key("Enter");
  const title = await heading(3);
  // Die Kachel mit dem Fokus ist verschwunden: Er liegt auf der Überschrift, die Tab-Reihenfolge bleibt unberührt.
  await waitFor(() => expect(document.activeElement).toBe(title));
  expect(title.getAttribute("tabindex")).toBe("-1");
  expect(announced()).toBe("Candidate 3 of 12");
  // Von dort geht es mit den Tasten weiter: Pfeile blättern, Esc führt zurück.
  key("ArrowRight");
  await heading(4);
  key("Escape");
  await screen.findByRole("list", { name: "Candidates" });
});

test("Fokus: auch ein Klick auf die Kachel setzt ihn auf die Überschrift; Blättern lässt ihn, wo er ist", async () => {
  await open();
  fireEvent.click(tileLink(5));
  const title = await heading(5);
  await waitFor(() => expect(document.activeElement).toBe(title));

  // Das Bild im Filmstreifen behält den Fokus, wenn es ihn hat; die Überschrift holt ihn nicht zurück.
  const next = film().getByRole("button", { name: "Candidate 6" });
  act(() => next.focus());
  fireEvent.click(next);
  await heading(6);
  expect(document.activeElement).toBe(film().getByRole("button", { name: "Candidate 6" }));
});

test("Fokus: Wer die Adresse öffnet, bekommt keinen gesetzt, weder im Raster noch in der Einzelansicht", async () => {
  await open();
  expect(document.activeElement).toBe(document.body);
  cleanup();
  await openSingle(5);
  expect(document.activeElement).toBe(document.body);
});

test("Fokus: Esc zurück ins Raster fokussiert die hervorgehobene Kachel, auch nach dem Blättern", async () => {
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
  // Von dort geht es weiter: Der Fokus folgt der Hervorhebung wie bei jedem Wechsel im Raster.
  key("ArrowLeft");
  expect(document.activeElement).toBe(tileLink(6));
});

test("Fokus: die Schaltfläche „Back to overview“ und die Zurück-Taste des Browsers fokussieren die Kachel ebenso", async () => {
  const { router } = await open();
  key("ArrowRight"); // 2
  key("Enter");
  await heading(2);
  fireEvent.click(screen.getByRole("button", { name: "Back to overview" }));
  await screen.findByRole("list", { name: "Candidates" });
  await waitFor(() => expect(document.activeElement).toBe(tileLink(2)));

  // Ein Kandidat per Klick geöffnet, dann die Zurück-Taste des Browsers.
  act(() => (document.activeElement as HTMLElement).blur());
  fireEvent.click(tileLink(4));
  await heading(4);
  act(() => router.history.back());
  await screen.findByRole("list", { name: "Candidates" });
  await waitFor(() => expect(document.activeElement).toBe(tileLink(4)));
});

test("Enter und Esc häufen keine Einträge im Verlauf an: Esc geht einen Schritt zurück", async () => {
  const { router } = await open();
  for (let round = 0; round < 3; round++) {
    key("Enter");
    await screen.findByRole("heading", { name: "Candidate 1 of 12", level: 2 });
    expect(router.history.length).toBe(2); // das Raster und die Einzelansicht
    key("Escape");
    await screen.findByRole("list", { name: "Candidates" });
    expect(router.state.location.search.c).toBeUndefined();
  }
  // Auch die Schaltfläche „Back to overview“ geht zurück.
  fireEvent.click(screen.getAllByRole("link", { name: "Candidate 1" })[0] as HTMLElement);
  await screen.findByRole("heading", { name: "Candidate 1 of 12", level: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Back to overview" }));
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.history.length).toBe(2);
  expect(router.state.location.search.c).toBeUndefined();
});

test("Tastatur in der Einzelansicht: Pfeile blättern und ersetzen den Verlaufseintrag; Esc geht zurück", async () => {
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
  // Blättern ist kein neuer Schritt: Der Verlauf hat nur den einen Eintrag.
  expect(router.history.length).toBe(1);
  // Der Filmstreifen zeigt, wo man ist; die Ziffern wählen wie er, ohne neuen Schritt im Verlauf.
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

test("am ersten und letzten Kandidaten tun die Pfeile nichts", async () => {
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

test("Einzelansicht eines Kandidaten, den es nicht gibt: Hinweis und Weg zurück", async () => {
  const { router } = await openHeader(`${PATH}?c=99`);
  expect(await screen.findByText("Candidate 99 does not exist")).toBeTruthy();
  // Ohne Kandidaten keine rechte Spalte: Der Kopf trägt die Beschreibung wie im Kontaktabzug (#427).
  const header = screen.getByRole("heading", { name: "Anchor Run", level: 1 }).closest("header");
  expect(
    within(header as HTMLElement).getByRole("button", { name: "Edit description" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Back to overview" }));
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.search.c).toBeUndefined();
});

test("große Ansicht am Rechner (#427): die Beschreibung steht in „About this set“ und ist dort bearbeitbar, für Betrachter nicht", async () => {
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
  // Der Kopf darüber ist einzeilig: ohne Beschreibung.
  const header = screen.getByRole("heading", { name: "Anchor Run", level: 1 }).closest("header");
  expect(
    within(header as HTMLElement).queryByRole("button", { name: "Edit description" }),
  ).toBeNull();
  cleanup();

  await openSingle(3, {
    me: { isAdmin: false },
    projects: [project("space-boys", { name: "Space Boys", role: "viewer" })],
  });
  await roleLoaded("Space Boys");
  const read = within(screen.getByRole("region", { name: "About this set" }));
  expect(read.getByText("No description")).toBeTruthy();
  expect(read.queryByRole("button", { name: "Edit description" })).toBeNull();
});

test("Kommentare an Kandidaten: ein neuer Kommentar gehört zur Nummer des Kandidaten", async () => {
  const { calls } = await openSingle(7);
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status")).toBeNull());
  expect(comments.getByText("No comments on version 7 yet.")).toBeTruthy();

  fireEvent.click(comments.getByRole("button", { name: /Write a comment/ }));
  fireEvent.change(comments.getByRole("combobox", { name: "New comment" }), {
    target: { value: "Die Ankerkette ist zu dünn" },
  });
  fireEvent.click(comments.getByRole("button", { name: "Comment" }));
  await comments.findByText("Die Ankerkette ist zu dünn");
  const created = calls.find((c) => c.route === "POST /assets/set1/comments");
  expect(created?.body).toMatchObject({ body: "Die Ankerkette ist zu dünn", version: 7 });
});

test("Kommentare an Kandidaten: Erledigen ohne Auswahl „Fixed in“, auch wenn spätere Kandidaten da sind", async () => {
  const { calls } = await openSingle(5, {
    comments: [comment("set1", "cs1", { version: 5, body: "Die Ankerkette ist zu dünn" })],
  });
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await comments.findByText("Die Ankerkette ist zu dünn");

  // Kandidaten 6–12 kommen nach dem fünften, sind aber keine Fassungen, die ihn beheben: ein Tipp erledigt.
  fireEvent.click(comments.getByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(comments.queryByText("Die Ankerkette ist zu dünn")).toBeNull());
  expect(comments.queryByLabelText("Fixed in")).toBeNull();
  expect(calls.filter((c) => c.route === "POST /comments/cs1/resolve").map((c) => c.body)).toEqual([
    {},
  ]);
});

test("Kopf: Name und Beschreibung an Ort und Stelle ändern, der Slug bleibt", async () => {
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
  // Die Adresse bleibt, das Raster auch.
  expect(screen.getByRole("list", { name: "Candidates" })).toBeTruthy();
});

test("Kopf: verschieben in ein anderes Projekt öffnet das Set unter der neuen Adresse", async () => {
  const { calls, router } = await open(PATH, {
    projects: [SPACE, project("moon-base", { name: "Moon Base" })],
  });
  await chooseAssetAction("Move");
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("heading", { name: "Move candidate set" })).toBeTruthy();
  fireEvent.change(dialog.getByLabelText("Target project"), { target: { value: "moon-base" } });
  fireEvent.click(dialog.getByRole("button", { name: "Move" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/moon-base/sets/anchor-run"));
  expect(calls.filter((c) => c.route === "POST /assets/set1/move").map((c) => c.body)).toEqual([
    { project: "moon-base" },
  ]);
  expect(await screen.findByRole("list", { name: "Candidates" })).toBeTruthy();
});

test("200 Kandidaten: alle Kacheln und Bilder lazy, die Tastatur bleibt schnell", async () => {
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
  // Jede Taste rendert 200 Kacheln neu; auf dem NAS-Runner ist das rund das Zehnfache von lokal (gut 5 s statt 0,5 s). Die
  // Grenze fängt nur ein Ausufern ab und muss dort großzügig sein; der Test selbst hat ein Zeitlimit von 30 s.
  expect(performance.now() - start).toBeLessThan(20_000);
}, 30_000);

test("Filmstreifen: wählt den Kandidaten (ersetzt den Verlaufseintrag), der gezeigte ist gedrückt, der Favorit trägt die Marke", async () => {
  const { router } = await openSingle(5, FAVORITE);
  const pressed = () => film().getByRole("button", { pressed: true }).getAttribute("aria-label");
  expect(pressed()).toBe("Candidate 5");
  // Der Favorit nennt sich im Namen und trägt die gelbe Marke; die anderen nicht.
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

test("Bisher: die aktuelle Version des Ziels steht vorn im Filmstreifen; sie und `v` schalten den Vergleich, ein Kandidat beendet ihn", async () => {
  // Rahmen und Bild haben eine Größe (jsdom misst nicht); sonst zeichnet der Schieberegler nichts.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  await openSingle(3, FAVORITE);
  const before = await film().findByRole("button", {
    name: "Before · v1, the current version of Anchor",
  });
  expect(before.getAttribute("aria-keyshortcuts")).toBe("v");
  // Sichtbar steht die Taste darauf: `V` (nicht `B`, das ist „+ Behalten“) und die Version des Ziels.
  expect(before.textContent).toBe("Vv1");
  expect(before.getAttribute("aria-pressed")).toBe("false");
  const note = () => document.querySelector("[data-slot=set-before]")?.textContent;
  const third = () => film().getByRole("button", { name: "Candidate 3" });
  expect(note()).toBeUndefined();

  fireEvent.click(before);
  expect(before.getAttribute("aria-pressed")).toBe("true");
  expect(note()).toBe("Before · v1: the current version of Anchor, compared with candidate #3");
  expect(third().getAttribute("aria-pressed")).toBe("false");
  // Die Urteilstasten gelten weiter dem Kandidaten.
  expect(screen.getByRole("button", { name: "Take candidate 3" })).toBeTruthy();
  // Im Schieberegler sagt der Alt-Text der rechten Seite, wessen Kandidat sie ist (der Chip am Regler bleibt „#3“).
  expect(await screen.findByRole("img", { name: "Candidate 3 of Anchor Run" })).toBeTruthy();

  key("v");
  expect(note()).toBeUndefined();
  expect(third().getAttribute("aria-pressed")).toBe("true");
  key("v");
  expect(note()).toBeDefined();
  // Ein anderer Kandidat zeigt wieder den Kandidaten.
  fireEvent.click(film().getByRole("button", { name: "Candidate 4" }));
  await heading(4);
  expect(note()).toBeUndefined();
});

test("Bisher fehlt, wenn das Set kein Ziel hat; `v` tut dann nichts", async () => {
  await openSingle(3);
  await settled();
  expect(film().queryByRole("button", { name: /^Before/ })).toBeNull();
  key("v");
  expect(document.querySelector("[data-slot=set-before]")).toBeNull();
});

test("große Ansicht: Filmstreifen, Wahl, Passt, Nehmen und Keiner passt stehen unter der Bühne in der Leiste", async () => {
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

test("Bisher bei einem Text-Set: der Text des Ziels ohne die Zeilenmarker des Kandidaten und ohne Zeilen kommentieren", async () => {
  const text = (path: string) => [
    { path, sha256: "a".repeat(64), role: "main" as const, size: 40, mime: "text/plain" },
  ];
  const textSet = { ...SET, type: "text" as const };
  const textTarget = { ...TARGET, type: "text" as const };
  const lines = comment(SET.id, "t1", {
    version: 3,
    body: "Zu lang",
    anchor: { kind: "lines", from: 1, to: 2, quote: "zeile eins" },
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
  // Der Inhalt kommt von der Adresse der Datei (nach dem Fake-Server, der `fetch` selbst ersetzt).
  const fake = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const address = input instanceof Request ? input.url : String(input);
      return /\/versions\/\d+\/files\//.test(address)
        ? new Response("zeile eins\nzeile zwei\nzeile drei")
        : fake(input, init);
    }),
  );
  try {
    renderApp(`${PATH}?c=3`);
    await heading(3);
    // Am Kandidaten: Zeilen kommentieren und der Marker des Kommentars.
    await screen.findByRole("region", { name: "Content of notes_3.txt" }, { timeout: 15_000 });
    expect(await screen.findByRole("button", { name: "Comment on lines" })).toBeTruthy();
    const marker = /^Lines 1–2: /;
    await waitFor(() =>
      expect(screen.queryAllByRole("button", { name: marker })).not.toHaveLength(0),
    );

    // Bisher: der Text des Ziels, ohne beides (ein Anker dort gehörte zum Kandidaten, die Zeilen aber zum Ziel).
    key("v");
    await screen.findByRole("region", { name: "Content of notes.txt" }, { timeout: 15_000 });
    expect(screen.queryByRole("region", { name: "Content of notes_3.txt" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Comment on lines" })).toBeNull();
    expect(screen.queryAllByRole("button", { name: marker })).toHaveLength(0);
  } finally {
    vi.unstubAllGlobals();
  }
}, 30_000);

test("große Ansicht: `v` schaltet Bisher, `b` behält den gezeigten Kandidaten; keine Taste tut das andere", async () => {
  await openSingle(3, FAVORITE);
  const note = () => document.querySelector("[data-slot=set-before]");
  await film().findByRole("button", { name: /^Before/ });
  key("v");
  expect(note()).not.toBeNull();
  expect(notices()).toEqual([]);
  key("b");
  await waitFor(() => expect(notices()[0]?.text).toContain("Kept: #3"));
  // Behalten schaltet Bisher nicht ab; erst `v` wieder.
  expect(note()).not.toBeNull();
  key("v");
  expect(note()).toBeNull();
  expect(notices()).toHaveLength(1);
});

test("Bisher bei einem Ton-Set: kein Schieberegler, der Player zeigt die Datei des Ziels", async () => {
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
