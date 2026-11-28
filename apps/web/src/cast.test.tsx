import type { AssetRun } from "@kiste/api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CastEntry } from "@/lib/cast";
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

// jsdom spielt nichts ab: Die Knöpfe „Abspielen“ halten ihr `<audio>` beim Abbau an, das bleibt hier still.
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Die Projektseite ist die Besetzung (ADR 0025, Abschnitt 1, #349): jedes Asset einmal, nach Zustand.
const SPACE = project("space-boys", { name: "Space Boys" });
const SYNCED = "2026-11-28T08:00:00.000Z";

const inGame = (path: string, version = 1, morePaths = 0) => ({
  state: "in_game" as const,
  version,
  path,
  morePaths,
  until: null,
});

// Anker wartet wegen eines Laufs: Der Eintrag im Eingang ist das Set, nicht das Asset.
const ANKER = castEntry("space-boys", "Anker", {
  state: "waiting",
  reasons: ["candidates"],
  waitingRef: "space-boys/anker-lauf-1",
});
const STILE = castEntry("space-boys", "Stile", {
  kind: "candidate_set",
  state: "waiting",
  reasons: ["candidates"],
  waitingRef: "space-boys/stile",
  currentVersion: null,
  status: null,
});
const BOOM = castEntry("space-boys", "Boom", {
  state: "new",
  type: "audio",
  currentVersion: 3,
  compareVersion: 2,
  usage: inGame("sfx/boom.wav", 2),
  runs: 3,
});
const HELD = castEntry("space-boys", "Held", {
  state: "in_game",
  status: "approved",
  usage: inGame("sprites/held.png", 1, 1),
});
const ZISCH = castEntry("space-boys", "Zisch", {
  state: "in_game",
  type: "audio",
  usage: inGame("sfx/zisch.wav"),
});
const ALT = castEntry("space-boys", "Alt", {
  state: "left_game",
  usage: {
    state: "left_game",
    version: 1,
    path: "sprites/alt.png",
    morePaths: 0,
    until: "2026-11-19T10:00:00.000Z",
  },
  deletionSuggested: true,
});
const SKIZZE = castEntry("space-boys", "Skizze", { status: "rejected" });
const ENTWURF = castEntry("space-boys", "Entwurf", { type: "text", status: "review" });
const ALL = [ANKER, STILE, BOOM, HELD, ZISCH, ALT, SKIZZE, ENTWURF];

function server(items: CastEntry[] = ALL, fields: Partial<FakeState> = {}) {
  return fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { "space-boys": { items, syncedAt: SYNCED } },
    ...fields,
  });
}

const main = async () => within(await screen.findByRole("main"));
const states = () => within(screen.getByRole("navigation", { name: "States" }));
/** Die Namen der Zeilen der Liste in ihrer Reihenfolge. */
const rowNames = () =>
  [...document.querySelectorAll("main [data-cast-row]")].map((row) =>
    row.getAttribute("data-cast-row"),
  );
const row = (name: string) => {
  const el = document.querySelector(`main [data-cast-row="${name}"]`);
  if (!el) throw new Error(`Keine Zeile „${name}“`);
  return within(el as HTMLElement);
};
/** Die zugänglichen Namen (hier: `aria-label`) von Elementen. */
const names = (elements: HTMLElement[]) => elements.map((el) => el.getAttribute("aria-label"));
const castCalls = (calls: Call[]) =>
  calls.filter((c) => c.route === "GET /projects/space-boys/cast");

test("Schalter je Zustand mit Zahl und „Alle“; vorgewählt ist der erste nicht leere, nur „Wartet auf dich“ hervorgehoben", async () => {
  server();
  renderApp("/p/space-boys");
  await (await main()).findByRole("link", { name: "Anker" });

  // Der Name eines Schalters trennt Zustand und Zahl.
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
  expect(rowNames()).toEqual(["Anker", "Stile"]);
});

test("ein Zustand filtert und steht in der Adresse", async () => {
  const calls = server();
  const router = renderApp("/p/space-boys");
  await (await main()).findByRole("link", { name: "Anker" });

  fireEvent.click(states().getByRole("link", { name: /In game/ }));
  await waitFor(() => expect(rowNames()).toEqual(["Zisch", "Held"]));
  expect(router.state.location.search).toEqual({ state: "in_game" });
  expect(castCalls(calls).at(-1)?.query.get("state")).toBe("in_game");
  // Gruppen nach dem Ordner im Spiel, alphabetisch.
  const groups = [...document.querySelectorAll("main [data-cast-group]")].map((g) =>
    g.getAttribute("data-cast-group"),
  );
  expect(groups).toEqual(["sfx", "sprites"]);
});

test("Zeile: Name zur Seite des Assets, Pfad im Spiel mit +n, „bestätigt“ und „verworfen“, keine Marke Entwurf oder In Prüfung", async () => {
  server();
  renderApp("/p/space-boys?state=all");
  await (await main()).findByRole("link", { name: "Held" });

  expect(row("Held").getByRole("link", { name: "Held" }).getAttribute("href")).toBe(
    "/p/space-boys/a/held",
  );
  expect(row("Held").getByText("sprites/held.png")).toBeTruthy();
  expect(row("Held").getByText("+1")).toBeTruthy();
  expect(row("Held").getByText("Confirmed")).toBeTruthy();
  expect(row("Skizze").getByText("Not in game")).toBeTruthy();
  expect(row("Skizze").getByText("Rejected")).toBeTruthy();
  expect(row("Entwurf").queryByText("In review")).toBeNull();
  expect(row("Entwurf").queryByText("Draft")).toBeNull();
  // Der Satz zum Stand.
  expect(row("Boom").getByText(/replaces v2/).textContent).toMatch(/replaces v2 · .+ · 3 runs/);
  expect(row("Alt").getByText(/in game until/).textContent).toMatch(
    /in game until 11\/19 · deletion suggested/,
  );
});

test("„Alle“: Gruppen sind die Zustände in der Rangfolge, darin Ordner bzw. Typen", async () => {
  server();
  renderApp("/p/space-boys?state=all");
  await (await main()).findByRole("link", { name: "Held" });

  const headings = (await main()).getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(headings).toEqual(["Waiting for you", "New", "In game", "Left the game", "Never in game"]);
  expect(rowNames()).toEqual([
    "Anker",
    "Stile",
    "Boom",
    "Zisch",
    "Held",
    "Alt",
    // Nach Typ: Bild vor Text.
    "Skizze",
    "Entwurf",
  ]);
});

test("Wartet auf dich: der Grund und der Weg zum Eingang; ein wartendes Set ohne Ziel führt zu seiner Seite", async () => {
  server();
  renderApp("/p/space-boys");
  await (await main()).findByRole("link", { name: "Anker" });

  expect(row("Anker").getByText("Candidates without a favorite")).toBeTruthy();
  expect(row("Anker").getByRole("link", { name: "Open in inbox" }).getAttribute("href")).toBe(
    "/?entry=space-boys%2Fanker-lauf-1",
  );
  expect(row("Stile").getByRole("link", { name: "Stile" }).getAttribute("href")).toBe(
    "/p/space-boys/sets/stile",
  );
});

test("ohne Abgleich: „Bestand“ statt der Spiel-Zustände und ein Hinweis mit kiste init und kiste sync", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { "space-boys": { items: [SKIZZE, ENTWURF], syncedAt: null } },
  });
  renderApp("/p/space-boys");
  const page = await main();
  await page.findByRole("link", { name: "Skizze" });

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
  const hint = page.getByRole("note");
  expect(hint.textContent).toContain("kiste init");
  expect(hint.textContent).toContain("kiste sync");
  expect(page.queryByText(/Synced with the game/)).toBeNull();
});

test("Kopf: Abgleich, Link in die Bibliothek; die Seitenleiste verlinkt das Projekt auf seine Seite", async () => {
  server();
  renderApp("/p/space-boys");
  const page = await main();
  await page.findByRole("link", { name: "Anker" });

  expect(page.getByText(/Synced with the game: /)).toBeTruthy();
  expect(page.getByRole("link", { name: "Search in the library" }).getAttribute("href")).toBe(
    "/bibliothek?project=space-boys",
  );
  const sidebar = within(screen.getByRole("navigation", { name: "Projects" }));
  expect(sidebar.getByRole("link", { name: "Space Boys" }).getAttribute("href")).toBe(
    "/p/space-boys",
  );
});

test("Aufklappen (?open=): Versionen mit der im Spiel, Kandidaten des Laufs, Notiz, Läufe", async () => {
  const run: AssetRun = {
    id: "set-boom-3",
    ref: "space-boys/boom-lauf-3",
    projectSlug: "space-boys",
    slug: "boom-lauf-3",
    name: "Boom, Lauf 3",
    createdAt: SYNCED,
    candidates: 2,
    favorite: 1,
    pick: 1,
    decision: null,
    raw: false,
    current: true,
    url: "http://localhost:3000/p/space-boys/sets/boom-lauf-3",
  };
  const boom = {
    ...BOOM,
    note: `Explosion kürzer. ${"Lange Begründung. ".repeat(20)}`,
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
  const setHit = hit("space-boys", "Boom, Lauf 3", { id: run.id, kind: "candidate_set" });
  server([boom], {
    assets: [setHit, hit("space-boys", "Boom", { type: "audio", currentVersion: 3 })],
    versions: {
      [BOOM.assetId]: [1, 2, 3].map((n) => audio(BOOM.assetId, n)),
      [run.id]: [candidate(run.id, 1), candidate(run.id, 2)],
    },
    runs: { [BOOM.assetId]: [run] },
  });
  const router = renderApp("/p/space-boys");
  await (await main()).findByRole("link", { name: "Boom" });

  fireEvent.click(row("Boom").getByRole("button", { name: "History of Boom" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ open: "boom" }));
  const details = within(await screen.findByRole("region", { name: "History of Boom" }));
  // Versionen, Ton abspielbar, die Marke an der Version im Spiel (v2).
  expect(await details.findByRole("button", { name: "Play Boom v3" })).toBeTruthy();
  const v2 = details.getByRole("button", { name: "Play Boom v2" }).closest("li");
  expect(v2?.textContent).toContain("In game");
  // Kandidaten des Laufs, der Favorit gekennzeichnet.
  expect(await details.findByRole("link", { name: /#1/ })).toBeTruthy();
  expect(details.getByRole("link", { name: /#1/ }).textContent).toContain("Favorite");
  // Die Notiz gekürzt, aufklappbar.
  fireEvent.click(details.getByRole("button", { name: "Show more" }));
  expect(details.getByRole("button", { name: "Show less" })).toBeTruthy();
  // Läufe mit Link auf ihre Seiten.
  expect(details.getByRole("link", { name: "Boom, Lauf 3" }).getAttribute("href")).toBe(
    "/p/space-boys/sets/boom-lauf-3",
  );
});

test("Blättern: weitere Seiten kommen beim Scrollen dazu und fügen sich in die Gruppen", async () => {
  const many = Array.from({ length: 60 }, (_, i) =>
    castEntry("space-boys", `Ding ${String(i).padStart(2, "0")}`, {
      state: "in_game",
      usage: inGame(i % 2 ? "b/x.png" : "a/x.png"),
    }),
  );
  server(many);
  renderApp("/p/space-boys");
  await (await main()).findByRole("link", { name: "Ding 00" });
  expect(rowNames()).toHaveLength(50);

  scrollToEnd();
  await waitFor(() => expect(rowNames()).toHaveLength(60));
  const groups = [...document.querySelectorAll("main [data-cast-group]")].map((g) =>
    g.getAttribute("data-cast-group"),
  );
  expect(groups).toEqual(["a", "b"]);
});

test("Leerzustand und Fehler mit erneutem Versuch", async () => {
  const state = {
    loggedIn: true,
    projects: [SPACE],
    failing: ["GET /projects/space-boys/cast"],
  };
  fakeServer(state);
  renderApp("/p/space-boys");
  const page = await main();
  const alert = await page.findByRole("alert", {}, { timeout: 5000 });

  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await page.findByText("No assets in this project yet")).toBeTruthy();
}, 15_000);

test("ohne Abgleich gilt ein Spiel-Zustand in der Adresse wie keiner: der erste nicht leere ist aktiv", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { "space-boys": { items: [SKIZZE, ENTWURF], syncedAt: null } },
  });
  renderApp("/p/space-boys?state=in_game");
  await (await main()).findByRole("link", { name: "Skizze" });
  expect(states().getByRole("link", { name: "Inventory, 2" }).getAttribute("aria-current")).toBe(
    "page",
  );
});

test("Aufklappen eines Bildes: die Kandidaten des Laufs als Vorschau mit Nummer und Favorit; Versionen mit Fehler und erneutem Versuch", async () => {
  const state = {
    failing: [`GET /assets/${HELD.assetId}/versions`],
  };
  const held = {
    ...HELD,
    currentRun: {
      id: "set-held",
      ref: "space-boys/held-lauf",
      name: "Held, Lauf",
      candidates: 2,
      favorite: 2,
      pick: 2,
      decision: null,
      raw: false,
      note: "",
    },
  };
  server([held], {
    ...state,
    assets: [
      hit("space-boys", "Held"),
      hit("space-boys", "Held, Lauf", { id: "set-held", kind: "candidate_set" }),
    ],
    versions: {
      [HELD.assetId]: [version(HELD.assetId, 1)],
      "set-held": [candidate("set-held", 1), candidate("set-held", 2)],
    },
  });
  renderApp("/p/space-boys?state=in_game&open=held");
  const details = within(await screen.findByRole("region", { name: "History of Held" }));

  const candidates = within(
    await details.findByRole("region", { name: "Candidates from Held, Lauf" }),
  );
  const links = await candidates.findAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual(["#1", "#2Favorite"]);
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/p/space-boys/sets/held-lauf?c=1",
    "/p/space-boys/sets/held-lauf?c=2",
  ]);
  expect(links.every((link) => link.querySelector("img"))).toBe(true);

  // Die Versionen scheitern: Meldung mit „Try again“, danach die Liste.
  const versions = within(details.getByRole("region", { name: "Versions" }));
  const alert = await versions.findByRole("alert", {}, { timeout: 5000 });
  state.failing.length = 0;
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await versions.findByRole("link", { name: "v1" })).toBeTruthy();
}, 15_000);
