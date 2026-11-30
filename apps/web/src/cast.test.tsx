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
  consumer: "default",
  consumers: 1,
});

// Anker wartet wegen eines Laufs: Der Eintrag in „Fragen an dich“ ist das Set, nicht das Asset.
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
    consumer: "default",
    consumers: 0,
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
/** Öffnet das Menü „…“ einer Zeile (per Tastatur, wie Radix es in jsdom versteht) und gibt es zurück. */
const rowMenu = async (name: string) => {
  fireEvent.keyDown(row(name).getByRole("button", { name: `More for ${name}` }), { key: "Enter" });
  return screen.findByRole("menu");
};
/** Die Einträge des offenen Menüs, mit ihrer Rolle. */
const menuItems = (menu: HTMLElement) =>
  [...menu.querySelectorAll("[role^=menuitem]")].map(
    (item) => `${item.getAttribute("role")}: ${item.textContent}`,
  );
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
  // Darunter der Bestandsstreifen des Projekts aus denselben Zahlen: eine Zelle je Asset, für Screenreader ausgeblendet.
  const strip = document.querySelector("main [data-slot=inventory-strip]");
  expect(strip?.getAttribute("data-cells")).toBe("8");
  expect(strip?.getAttribute("aria-hidden")).toBe("true");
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

test("Zeile: der Verbraucher steht vor dem Pfad, wenn er nicht `default` heißt (ADR 0026); die Gruppe bleibt der Ordner", async () => {
  const fremd = castEntry("space-boys", "Fremd", {
    state: "in_game",
    usage: { ...inGame("sfx/fremd.wav"), consumer: "kritzel-spiel" },
  });
  server([ZISCH, fremd]);
  renderApp("/p/space-boys?state=in_game");
  await (await main()).findByRole("link", { name: "Fremd" });

  expect(row("Fremd").getByText("kritzel-spiel · sfx/fremd.wav")).toBeTruthy();
  expect(row("Zisch").getByText("sfx/zisch.wav")).toBeTruthy();
  expect(row("Zisch").queryByText(/default/)).toBeNull();
  const groups = [...document.querySelectorAll("main [data-cast-group]")].map((g) =>
    g.getAttribute("data-cast-group"),
  );
  expect(groups).toEqual(["sfx"]);
});

test("Zeile: `default` neben einem zweiten Verbraucher steht mit Namen da (ADR 0026, #379)", async () => {
  const geteilt = castEntry("space-boys", "Geteilt", {
    state: "in_game",
    usage: { ...inGame("sfx/boom.wav", 1, 1), consumers: 2 },
  });
  server([ZISCH, geteilt]);
  renderApp("/p/space-boys?state=in_game");
  await (await main()).findByRole("link", { name: "Geteilt" });

  expect(row("Geteilt").getByText("default · sfx/boom.wav")).toBeTruthy();
  expect(row("Zisch").queryByText(/default/)).toBeNull();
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

test("Wartet auf dich: der Grund und der Weg zur Frage; ein wartendes Set ohne Ziel führt zu seiner Seite", async () => {
  server();
  renderApp("/p/space-boys");
  await (await main()).findByRole("link", { name: "Anker" });

  expect(row("Anker").getByText("Candidates without a favorite")).toBeTruthy();
  // Die Asset-Adresse des Laufs: Die Asset-Seite leitet ein Set auf seine Seite weiter.
  expect(row("Anker").getByRole("link", { name: "Open the question" }).getAttribute("href")).toBe(
    "/p/space-boys/a/anker-lauf-1",
  );
  expect(row("Stile").getByRole("link", { name: "Stile" }).getAttribute("href")).toBe(
    "/p/space-boys/sets/stile",
  );
  // Der Weg zur Frage ist die Handlung der Zeile: Er steht nicht in dem Teil, der erst am Zeiger erscheint.
  expect(
    row("Anker")
      .getByRole("link", { name: "Open the question" })
      .closest("[data-slot=row-actions]"),
  ).toBeNull();
});

test("Wartet auf dich im Raster: der erste Grund auf der Karte, der Weg zur Frage (ein Set) im Menü „…“", async () => {
  localStorage.clear();
  server([ANKER]);
  renderApp("/p/space-boys?state=waiting&type=image");
  await (await main()).findByRole("link", { name: "Anker" });
  const layout = within(screen.getByRole("radiogroup", { name: "View" }));
  expect(layout.getByRole("radio", { name: "Grid" }).getAttribute("aria-checked")).toBe("true");

  expect(row("Anker").getByText("Candidates without a favorite")).toBeTruthy();
  expect(row("Anker").queryByRole("link", { name: "Open the question" })).toBeNull();
  const menu = await rowMenu("Anker");
  const question = within(menu).getByRole("menuitem", { name: "Open the question" });
  // Die Asset-Adresse des Laufs: Die Asset-Seite leitet ein Set auf seine Seite weiter.
  expect(question.getAttribute("href")).toBe("/p/space-boys/a/anker-lauf-1");
  expect(menuItems(menu)[0]).toBe("menuitem: Open the question");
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
  const hint = await page.findByRole("note");
  expect(hint.textContent).toContain("kiste init");
  expect(hint.textContent).toContain("kiste sync");
  expect(page.queryByText(/Synced with the game/)).toBeNull();
  // Ohne Abgleich weiß Kiste nicht, was im Spiel ist: kein „nicht im Spiel“ an der Zeile (ADR 0025, Nachtrag).
  expect(page.queryByText("Not in game")).toBeNull();
});

test("ohne Abgleich: „Set up“ klappt kiste init und kiste sync auf; „Hide“ bleibt nach dem Neuladen ausgeblendet, je Benutzer und Projekt", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { "space-boys": { items: [SKIZZE], syncedAt: null } },
  });
  try {
    renderApp("/p/space-boys");
    const page = await main();
    const hint = await page.findByRole("note", { name: "Not synced with the game yet" });
    const setup = within(hint).getByRole("button", { name: "Set up" });
    // Was „Set up“ aufklappt, ist der Absatz mit den Befehlen (`aria-controls`).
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

    renderApp("/p/space-boys");
    const again = await main();
    await again.findByRole("link", { name: "Skizze" });
    expect(again.queryByRole("note")).toBeNull();
    // Ohne Speicher (privates Fenster) steht der Hinweis wieder da, und die Seite rendert.
    cleanup();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    renderApp("/p/space-boys");
    expect(await (await main()).findByRole("note")).toBeTruthy();
  } finally {
    localStorage.clear();
  }
});

test("Projektwechsel: „Hide“ gilt nur im Projekt, in dem es geklickt wurde, und der Suchbegriff bleibt nicht stehen", async () => {
  const MOON = project("moon-base", { name: "Moon Base" });
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    cast: {
      "space-boys": { items: [SKIZZE], syncedAt: null },
      "moon-base": { items: [castEntry("moon-base", "Brief")], syncedAt: null },
    },
  });
  try {
    // Beide Projekte sind im Cache: Der Wechsel lädt nichts und ließe eine stehende Komponente stehen.
    const router = renderApp("/p/moon-base");
    await (await main()).findByRole("link", { name: "Brief" });
    await act(() => router.navigate({ to: "/p/$project", params: { project: "space-boys" } }));
    const page = await main();
    await page.findByRole("link", { name: "Skizze" });
    fireEvent.click(within(await page.findByRole("note")).getByRole("button", { name: "Hide" }));
    expect(page.queryByRole("note")).toBeNull();
    fireEvent.change(page.getByRole("searchbox", { name: "Search the library in Space Boys" }), {
      target: { value: "skizze" },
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

test("ein Typ ohne Assets: eigener Leertext und kein leerer Streifen", async () => {
  server();
  renderApp("/p/space-boys?type=video");
  const page = await main();
  expect(await page.findByText("No assets of type “Video” in this project")).toBeTruthy();
  expect(document.querySelector("main [data-slot=inventory-strip]")).toBeNull();
  expect(page.queryByText("Nothing in this state right now.")).toBeNull();
});

test("der Typ ist ein Umschalter: er filtert Zahlen und Liste und steht in der Adresse; „All“ hebt ihn auf", async () => {
  const calls = server();
  const router = renderApp("/p/space-boys");
  await (await main()).findByRole("link", { name: "Anker" });
  const types = within(screen.getByRole("radiogroup", { name: "Type" }));
  expect(types.getByRole("radio", { name: "All" }).getAttribute("aria-checked")).toBe("true");

  fireEvent.click(types.getByRole("radio", { name: "Audio" }));
  await waitFor(() => expect(rowNames()).toEqual(["Boom"]));
  expect(router.state.location.search).toEqual({ type: "audio" });
  expect(castCalls(calls).at(-1)?.query.get("type")).toBe("audio");
  expect(types.getByRole("radio", { name: "Audio" }).getAttribute("aria-checked")).toBe("true");

  fireEvent.click(types.getByRole("radio", { name: "All" }));
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  await waitFor(() => expect(rowNames()).toEqual(["Anker", "Stile"]));
});

test("Kopf: Abgleich; das Suchfeld springt mit ↵ in die Bibliothek mit Projektfilter und Begriff; die Seitenleiste verlinkt das Projekt", async () => {
  server();
  const router = renderApp("/p/space-boys");
  const page = await main();
  await page.findByRole("link", { name: "Anker" });

  expect(page.getByText(/Synced with the game: /)).toBeTruthy();
  const field = page.getByRole("searchbox", { name: "Search the library in Space Boys" });
  fireEvent.change(field, { target: { value: " boom " } });
  fireEvent.submit(field);
  await waitFor(() => expect(router.state.location.pathname).toBe("/bibliothek"));
  expect(router.state.location.search).toEqual({ project: "space-boys", q: "boom" });
  const sidebar = within(screen.getByRole("navigation", { name: "Projects" }));
  expect(sidebar.getByRole("link", { name: /^Space Boys/ }).getAttribute("href")).toBe(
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

  fireEvent.click(within(await rowMenu("Boom")).getByRole("menuitemcheckbox", { name: "History" }));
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

// „Alles gesehen“ (ADR 0025, Abschnitt 2, #350): ein Klick für „Neu“, 5 s zurückgehalten, Zahlen in Seitenleiste und
// auf dem Start.
const ASOF = "2026-01-01T00:00:00.000Z";
const seenCalls = (calls: Call[]) =>
  calls.filter((c) => c.route === "PUT /projects/space-boys/seen");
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
    name: /^Space Boys/,
  });

afterEach(() => {
  vi.useRealTimers();
});

test("Alles gesehen: die Schaltfläche nennt die Zahl des ganzen Projekts, auch mit Typfilter; nach 5 s geht die Marke mit asOf raus, Neu ist leer, die Seitenleiste ohne Zahl", async () => {
  fakeTimers();
  const calls = server([
    ANKER,
    BOOM,
    castEntry("space-boys", "Zisch2", { state: "new", type: "audio" }),
    HELD,
  ]);
  renderApp("/p/space-boys?type=image");
  const button = await screen.findByRole("button", { name: "Mark 2 in the project as seen" });
  // Der Typfilter „Bild“ gilt für die Schalter (Boom ist Ton), nicht für die Schaltfläche.
  expect(states().getByRole("link", { name: /^New, 0/ })).toBeTruthy();
  expect(sidebarProject().textContent).toMatch(/2 new$/);

  fireEvent.click(button);
  expect(heldNotices()).toEqual([{ state: "held", text: "Marked as seen · Space BoysUndo" }]);
  expect(screen.queryByRole("button", { name: /as seen$/ })).toBeNull();
  expect(sidebarProject().textContent).not.toMatch(/new$/);
  expect(seenCalls(calls)).toEqual([]);

  await elapse();
  await waitFor(() => expect(seenCalls(calls).map((c) => c.body)).toEqual([{ until: ASOF }]));
  // Die Besetzung und die Zahlen sind danach neu geladen; der Hinweis endet damit.
  await waitFor(() => expect(heldNotices()).toEqual([]));
  expect(screen.queryByRole("button", { name: /as seen$/ })).toBeNull();
  expect(sidebarProject().textContent).not.toMatch(/new$/);
  expect(calls.filter((c) => c.route === "GET /cast/counts").length).toBeGreaterThan(1);
});

test("Alles gesehen: Rückgängig binnen 5 s lässt alles, wie es war; der Server hört nichts", async () => {
  fakeTimers();
  const calls = server([ANKER, BOOM, HELD]);
  renderApp("/p/space-boys?state=new");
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

test("Alles gesehen: was neu war, steht solange in seinem Zustand im Spiel; die Ansicht bleibt bei „Neu“ und Rückgängig stellt sie her", async () => {
  fakeTimers();
  server([BOOM, HELD, SKIZZE]);
  const router = renderApp("/p/space-boys");
  fireEvent.click(await screen.findByRole("button", { name: "Mark 1 in the project as seen" }));
  // „Neu“ bleibt gewählt (die Adresse hält es fest) und ist leer; die Zahl wandert zum Zustand im Spiel.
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

  // „Alle“ zeigt es unter „Im Spiel“.
  fireEvent.click(states().getByRole("link", { name: /^All/ }));
  await waitFor(() => expect(rowNames()).toEqual(["Boom", "Held", "Skizze"]));
  expect(document.querySelectorAll("main section > h2")).toHaveLength(2);

  fireEvent.click(states().getByRole("link", { name: /^New/ }));
  const notice = document.querySelector("[data-slot=held-notice]") as HTMLElement;
  fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(rowNames()).toEqual(["Boom"]));
  expect(router.state.location.search).toMatchObject({ state: "new" });
  expect(states().getByRole("link", { name: /^New, 1/ })).toBeTruthy();
});

test("Seitenleiste: der Name des Projekts und „n new“ sind durch ein Komma getrennt", async () => {
  server([BOOM]);
  renderApp("/p/space-boys");
  await screen.findByRole("button", { name: "Mark 1 in the project as seen" });
  expect(
    within(screen.getByRole("navigation", { name: "Projects" })).getByRole("link", {
      name: "Space Boys, 1 new",
    }),
  ).toBeTruthy();
});

test("Seitenleiste: „n new“ je Projekt ist `counts.new` von `GET /cast/counts`; die übrigen Zustände und der Abgleich ändern es nicht", async () => {
  const kritzel = project("kritzel", { name: "Kritzel" });
  const stift = (name: string, fields: Partial<CastEntry> = {}) =>
    castEntry("kritzel", name, fields);
  const calls = server(ALL, {
    projects: [SPACE, kritzel],
    cast: {
      "space-boys": { items: ALL, syncedAt: SYNCED },
      kritzel: {
        items: [
          stift("Wartet", { state: "waiting", reasons: ["mentioned"] }),
          stift("Neu 1", { state: "new" }),
          stift("Neu 2", { state: "new" }),
          stift("Neu 3", { state: "new" }),
          stift("Nie 1"),
        ],
        syncedAt: null,
      },
    },
  });
  renderApp("/p/space-boys");
  const nav = within(await screen.findByRole("navigation", { name: "Projects" }));
  // Space Boys hat acht Einträge in fünf Zuständen, davon einen neuen (Boom).
  expect(await nav.findByRole("link", { name: "Kritzel, 3 new" })).toBeTruthy();
  expect(nav.getByRole("link", { name: "Space Boys, 1 new" })).toBeTruthy();
  // Die Zahlen kommen aus der Abfrage für alle Projekte, nicht aus der Besetzung jedes Projekts.
  expect(calls.filter((c) => c.route === "GET /projects/kritzel/cast")).toEqual([]);
});

test("Alles gesehen: ohne Neues gibt es keine Schaltfläche", async () => {
  server([ANKER, HELD]);
  renderApp("/p/space-boys");
  await (await main()).findByRole("link", { name: "Anker" });
  expect(screen.queryByRole("button", { name: /as seen$/ })).toBeNull();
  expect(sidebarProject().textContent).not.toMatch(/new$/);
});

test("der Start nennt die Projekte mit Neuem, je mit „Start pass“ in den Durchgang", async () => {
  server([ANKER, BOOM]);
  renderApp("/");
  const link = await screen.findByRole("link", { name: /^Start pass/ });
  expect(link.getAttribute("href")).toBe("/p/space-boys/durchgang");
  expect(link.textContent).toBe("Start pass1");
});

// Urteile an der Zeile (ADR 0025, Abschnitt 3, #351): Passt, Nehmen, Keiner passt, Kommentieren; 5 s zurückgehalten.
const LAUF = {
  id: "set-mitlauf",
  ref: "space-boys/mitlauf-lauf",
  name: "Mitlauf, Lauf",
  candidates: 2,
  favorite: 1,
  pick: 1,
  decision: null,
  raw: false,
  note: "",
};
const NEU = castEntry("space-boys", "Neu", { state: "new", currentVersion: 2 });
const MIT_LAUF = castEntry("space-boys", "Mitlauf", {
  state: "new",
  currentVersion: 3,
  currentRun: LAUF,
});
const verdictServer = (items: CastEntry[], fields: Partial<FakeState> = {}) =>
  server(items, {
    assets: [
      hit("space-boys", "Neu", { currentVersion: 2 }),
      hit("space-boys", "Mitlauf", { currentVersion: 3 }),
      hit("space-boys", "Mitlauf, Lauf", { id: "set-mitlauf", kind: "candidate_set" }),
    ],
    versions: {
      [NEU.assetId]: [version(NEU.assetId, 1), version(NEU.assetId, 2)],
      [MIT_LAUF.assetId]: [1, 2, 3].map((n) => version(MIT_LAUF.assetId, n)),
      "set-mitlauf": [candidate("set-mitlauf", 1), candidate("set-mitlauf", 2)],
    },
    choices: { "set-mitlauf": { favorite: 1, pick: 1 } },
    ...fields,
  });
const verdictCalls = (calls: Call[]) =>
  calls
    .filter((c) => /^(PUT \/candidate-sets|POST \/assets\/[^/]+\/versions)/.test(c.route))
    .map((c) => ({ route: c.route, body: c.body }));
const verdicts = (name: string) =>
  within(row(name).getByRole("group", { name: `Verdict on ${name}` }));

test("Passt ohne Lauf: die Zeile verlässt „Neu“ sofort, nach 5 s wird genau die angezeigte Version freigegeben", async () => {
  fakeTimers();
  const calls = verdictServer([NEU, HELD]);
  renderApp("/p/space-boys?state=new");
  await (await main()).findByRole("link", { name: "Neu" });

  fireEvent.click(verdicts("Neu").getByRole("button", { name: "Looks good" }));
  expect(heldNotices()).toEqual([{ state: "held", text: "Looks good: v2 · NeuUndo" }]);
  await waitFor(() => expect(rowNames()).toEqual([]));
  expect(states().getByRole("link", { name: /^New, 0/ })).toBeTruthy();
  expect(states().getByRole("link", { name: /^Never in game, 1/ })).toBeTruthy();
  expect(verdictCalls(calls)).toEqual([]);

  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      { route: `POST /assets/${NEU.assetId}/versions/2/status`, body: { status: "approved" } },
    ]),
  );
});

test("ohne ?state= hält das erste Urteil den gezeigten Zustand in der Adresse fest; die Ansicht springt nicht, wenn danach etwas zu warten beginnt", async () => {
  fakeTimers();
  verdictServer([NEU, HELD]);
  const router = renderApp("/p/space-boys");
  await (await main()).findByRole("link", { name: "Neu" });
  expect(router.state.location.search).toEqual({});
  fireEvent.click(verdicts("Neu").getByRole("button", { name: "Looks good" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ state: "new" }));
});

test("Passt mit unentschiedenem Lauf: Entscheidung für die angezeigte Wahl mit der angezeigten Version; Rückgängig binnen 5 s lässt den Server ungestört", async () => {
  fakeTimers();
  const calls = verdictServer([MIT_LAUF]);
  renderApp("/p/space-boys?state=new");
  await (await main()).findByRole("link", { name: "Mitlauf" });

  fireEvent.click(verdicts("Mitlauf").getByRole("button", { name: "Looks good" }));
  expect(heldNotices()).toEqual([{ state: "held", text: "Looks good: #1 · Mitlauf, LaufUndo" }]);
  await waitFor(() => expect(rowNames()).toEqual([]));
  await elapse(HOLD_MS - 1000);
  const notice = document.querySelector("[data-slot=held-notice]") as HTMLElement;
  fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(rowNames()).toEqual(["Mitlauf"]));
  await elapse(HOLD_MS * 2);
  expect(verdictCalls(calls)).toEqual([]);

  fireEvent.click(verdicts("Mitlauf").getByRole("button", { name: "Looks good" }));
  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      {
        route: "PUT /candidate-sets/set-mitlauf/decision",
        body: { kind: "picked", number: 1, makeCurrent: false, version: 3 },
      },
    ]),
  );
});

test("Passt mit 409 version_changed: der Hinweis sagt, dass der Agent eine andere Version geliefert hat, ohne „Erneut versuchen“; die Besetzung lädt neu", async () => {
  fakeTimers();
  const calls = verdictServer([MIT_LAUF], {
    conflicts: { "PUT /candidate-sets/set-mitlauf/decision": "version_changed" },
  });
  renderApp("/p/space-boys?state=new");
  await (await main()).findByRole("link", { name: "Mitlauf" });
  fireEvent.click(verdicts("Mitlauf").getByRole("button", { name: "Looks good" }));
  const before = castCalls(calls).length;
  await elapse();
  const notice = await waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-slot=held-notice][data-state=failed]");
    if (!el) throw new Error("kein gescheiterter Hinweis");
    return within(el);
  });
  expect(notice.getByText(/The agent has delivered a different version/)).toBeTruthy();
  expect(notice.queryByRole("button", { name: "Try again" })).toBeNull();
  // Die Zeile ist wieder da, die Liste neu geladen.
  await waitFor(() => expect(rowNames()).toEqual(["Mitlauf"]));
  await waitFor(() => expect(castCalls(calls).length).toBeGreaterThan(before));
});

test("Keiner passt ohne Lauf verwirft die Version mit Begründung, mit Lauf der Dialog „Keiner passt“", async () => {
  fakeTimers();
  const calls = verdictServer([NEU, MIT_LAUF]);
  renderApp("/p/space-boys?state=new");
  await (await main()).findByRole("link", { name: "Neu" });

  fireEvent.click(verdicts("Neu").getByRole("button", { name: "None fits …" }));
  const reject = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  fireEvent.change(reject.getByRole("textbox"), { target: { value: "zu dunkel" } });
  fireEvent.click(reject.getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(verdicts("Mitlauf").getByRole("button", { name: "None fits …" }));
  const none = within(await screen.findByRole("dialog", { name: "None fits" }));
  fireEvent.click(none.getByRole("button", { name: "Style" }));
  fireEvent.click(none.getByRole("button", { name: /^None fits/ }));
  await waitFor(() => expect(rowNames()).toEqual([]));

  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      {
        route: `POST /assets/${NEU.assetId}/versions/2/status`,
        body: { status: "rejected", reason: "zu dunkel" },
      },
      {
        route: "PUT /candidate-sets/set-mitlauf/decision",
        body: { kind: "none", reasons: ["style"], note: "", version: 3 },
      },
    ]),
  );
});

test("Nehmen an einem Kandidaten im Aufgeklappten; in anderen Zuständen stehen die Urteile im Aufgeklappten", async () => {
  fakeTimers();
  const playing = { ...MIT_LAUF, state: "in_game" as const, usage: inGame("a/mitlauf.png", 3) };
  const calls = verdictServer([playing]);
  renderApp("/p/space-boys?state=in_game&open=mitlauf");
  const details = within(await screen.findByRole("region", { name: "History of Mitlauf" }));
  // Die Zeile selbst hat keine Urteile, das Aufgeklappte schon.
  expect(details.getByRole("group", { name: "Verdict on Mitlauf" })).toBeTruthy();
  expect(row("Mitlauf").getAllByRole("group")).toHaveLength(1);
  // Die Wahl (#1) ist aktuell und lässt sich nicht nehmen, #2 schon.
  expect(await details.findByRole("button", { name: "Take candidate 2" })).toBeTruthy();
  expect(details.queryByRole("button", { name: "Take candidate 1" })).toBeNull();

  fireEvent.click(details.getByRole("button", { name: "Take candidate 2" }));
  expect(heldNotices()).toEqual([{ state: "held", text: "Taken: #2 · Mitlauf, LaufUndo" }]);
  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      {
        route: "PUT /candidate-sets/set-mitlauf/decision",
        body: { kind: "picked", number: 2, makeCurrent: true },
      },
    ]),
  );
});

test("Wo die Zeile stehen bleibt, zeigt sie das wartende Urteil; ein zweites Urteil über dasselbe Asset ersetzt es, auch an einem anderen Ziel", async () => {
  fakeTimers();
  // Der Lauf ist schon entschieden: „Passt“ gibt die Version frei, „Nehmen“ entscheidet den Lauf neu.
  const decided = {
    ...MIT_LAUF,
    state: "in_game" as const,
    usage: inGame("a/mitlauf.png", 3),
    currentRun: { ...LAUF, decision: "picked" as const },
  };
  const calls = verdictServer([decided]);
  renderApp("/p/space-boys?state=in_game&open=mitlauf");
  const details = within(await screen.findByRole("region", { name: "History of Mitlauf" }));
  const group = within(details.getByRole("group", { name: "Verdict on Mitlauf" }));

  fireEvent.click(group.getByRole("button", { name: "Looks good" }));
  expect(group.getByText("Your verdict: Looks good: v3")).toBeTruthy();
  expect(rowNames()).toEqual(["Mitlauf"]);

  fireEvent.click(await details.findByRole("button", { name: "Take candidate 2" }));
  expect(group.getByText("Your verdict: Taken: #2")).toBeTruthy();
  expect(heldNotices()).toEqual([{ state: "held", text: "Taken: #2 · Mitlauf, LaufUndo" }]);

  await elapse();
  await waitFor(() =>
    expect(verdictCalls(calls)).toEqual([
      {
        route: "PUT /candidate-sets/set-mitlauf/decision",
        body: { kind: "picked", number: 2, makeCurrent: true },
      },
    ]),
  );
  await waitFor(() => expect(document.querySelector("[data-slot=held-verdict]")).toBeNull());
});

test("Rollen: ein Betrachter sieht keine Urteile, ein Kommentator nur „Kommentieren“", async () => {
  verdictServer([NEU], { projects: [{ ...SPACE, role: "viewer" }], me: { isAdmin: false } });
  renderApp("/p/space-boys?state=new");
  await (await main()).findByRole("link", { name: "Neu" });
  expect(row("Neu").queryByRole("group")).toBeNull();
  expect(menuItems(await rowMenu("Neu"))).toEqual(["menuitemcheckbox: History"]);
  cleanup();

  // Der Kommentator hat keine Tasten an der Zeile, „Kommentieren“ steht im Menü.
  verdictServer([NEU], { projects: [{ ...SPACE, role: "commenter" }], me: { isAdmin: false } });
  renderApp("/p/space-boys?state=new");
  await (await main()).findByRole("link", { name: "Neu" });
  expect(row("Neu").queryByRole("group")).toBeNull();
  const menu = await rowMenu("Neu");
  await waitFor(() =>
    expect(menuItems(menu)).toEqual(["menuitem: Comment", "menuitemcheckbox: History"]),
  );
});

test("Kommentieren öffnet den Editor für die aktuelle Version; nach dem Absenden lädt die Besetzung neu", async () => {
  const calls = verdictServer([NEU]);
  renderApp("/p/space-boys?state=new");
  await (await main()).findByRole("link", { name: "Neu" });
  fireEvent.click(within(await rowMenu("Neu")).getByRole("menuitem", { name: "Comment" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Comment on Neu v2" }));
  fireEvent.change(dialog.getByRole("combobox", { name: "New comment" }), {
    target: { value: "Etwas heller, bitte" },
  });
  const before = castCalls(calls).length;
  fireEvent.click(dialog.getByRole("button", { name: "Comment" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls.find((c) => c.route === `POST /assets/${NEU.assetId}/comments`)?.body).toEqual({
    body: "Etwas heller, bitte",
    version: 2,
  });
  await waitFor(() => expect(castCalls(calls).length).toBeGreaterThan(before));
});

test("Eine gemeldete Korrektur hat die Urteile an der Zeile, Kandidaten ohne Favorit nur den Weg zur Frage", async () => {
  server([
    { ...NEU, state: "waiting", reasons: ["fix_reported"], waitingRef: "space-boys/neu" },
    ANKER,
  ]);
  renderApp("/p/space-boys");
  await (await main()).findByRole("link", { name: "Neu" });
  expect(verdicts("Neu").getByRole("button", { name: "Looks good" })).toBeTruthy();
  expect(row("Anker").queryByRole("group")).toBeNull();
  expect(row("Anker").getByRole("link", { name: "Open the question" })).toBeTruthy();
});

test("Eine Handlung je Zeile: in „Neu“ Passt und Keiner passt an der Zeile, im Menü Kommentieren, Gebraucht für … und Verlauf; in anderen Zuständen keine Urteile an der Zeile", async () => {
  const never = {
    ...NEU,
    slug: "alt-neu",
    name: "Liegt",
    assetId: "liegt",
    state: "never" as const,
  };
  verdictServer([NEU, never]);
  renderApp("/p/space-boys?state=all");
  await (await main()).findByRole("link", { name: "Liegt" });

  expect(
    verdicts("Neu")
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Looks good", "None fits …"]);
  const menu = await rowMenu("Neu");
  await waitFor(() =>
    expect(menuItems(menu)).toEqual([
      "menuitem: Comment",
      "menuitem: Needed for …",
      "menuitemcheckbox: History",
    ]),
  );
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  // „Nie im Spiel“: keine Urteile an der Zeile, das Menü ohne Kommentieren.
  expect(row("Liegt").queryByRole("group")).toBeNull();
  expect(row("Liegt").queryByRole("button", { name: "Looks good" })).toBeNull();
  expect(menuItems(await rowMenu("Liegt"))).toEqual([
    "menuitem: Needed for …",
    "menuitemcheckbox: History",
  ]);
  // „Gebraucht für …“ öffnet seinen Dialog aus dem Menü.
  fireEvent.click(screen.getByRole("menuitem", { name: "Needed for …" }));
  expect(await screen.findByRole("dialog", { name: "What is “Liegt” needed for?" })).toBeTruthy();
});

test("Verlauf im Menü klappt die Zeile auf und wieder zu (?open=)", async () => {
  server([HELD]);
  const router = renderApp("/p/space-boys?state=in_game");
  await (await main()).findByRole("link", { name: "Held" });
  const history = within(await rowMenu("Held")).getByRole("menuitemcheckbox", {
    name: "History",
  });
  expect(history.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(history);
  await waitFor(() => expect(router.state.location.search).toMatchObject({ open: "held" }));
  expect(await screen.findByRole("region", { name: "History of Held" })).toBeTruthy();

  const again = within(await rowMenu("Held")).getByRole("menuitemcheckbox", { name: "History" });
  expect(again.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(again);
  await waitFor(() => expect(screen.queryByRole("region", { name: "History of Held" })).toBeNull());
});

test("Raster: Standard für Bild, 3D und Video, sonst Liste; die Wahl gilt je Typ und bleibt nach dem Neuladen; Raster und Liste zeigen dieselben Einträge", async () => {
  localStorage.clear();
  const images = ["Eins", "Zwei", "Drei"].map((name) =>
    castEntry("space-boys", name, { state: "new", currentVersion: 1 }),
  );
  const audio = castEntry("space-boys", "Ton", { type: "audio", state: "new", currentVersion: 1 });
  server([...images, audio]);
  renderApp("/p/space-boys?state=new&type=image");
  await (await main()).findByRole("link", { name: "Eins" });
  const layout = () => within(screen.getByRole("radiogroup", { name: "View" }));
  expect(layout().getByRole("radio", { name: "Grid" }).getAttribute("aria-checked")).toBe("true");
  const grid = rowNames();
  expect(grid).toEqual(["Eins", "Zwei", "Drei"]);
  // Die Karte öffnet mit einem Klick die Seite des Assets: Der Name ist der Link.
  expect(row("Zwei").getByRole("link", { name: "Zwei" }).getAttribute("href")).toBe(
    "/p/space-boys/a/zwei",
  );
  // Auch im Raster: die Urteile an der Karte.
  expect(verdicts("Eins").getByRole("button", { name: "Looks good" })).toBeTruthy();
  expect(verdicts("Eins").getByRole("button", { name: "None fits …" })).toBeTruthy();

  fireEvent.click(layout().getByRole("radio", { name: "List" }));
  expect(layout().getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
  expect(rowNames()).toEqual(grid);
  expect(localStorage.getItem("kiste.castLayout.image")).toBe("list");
  cleanup();

  // Nach dem Neuladen bleibt die Wahl für Bilder; ohne Typfilter gilt die Liste.
  renderApp("/p/space-boys?state=new&type=image");
  await (await main()).findByRole("link", { name: "Eins" });
  expect(layout().getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
  cleanup();
  renderApp("/p/space-boys?state=new");
  await (await main()).findByRole("link", { name: "Ton" });
  expect(layout().getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
  localStorage.clear();
});

test("Raster ohne Speicher im Browser: die Seite rendert mit dem Standard, die Wahl gilt bis zum Neuladen", async () => {
  // Nur der Speicher der Ansicht verweigert sich; Sprache und Theme lesen ihn ebenfalls.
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
  server([castEntry("space-boys", "Eins", { type: "video", state: "new", currentVersion: 1 })]);
  renderApp("/p/space-boys?state=new&type=video");
  await (await main()).findByRole("link", { name: "Eins" });
  const layout = within(screen.getByRole("radiogroup", { name: "View" }));
  expect(layout.getByRole("radio", { name: "Grid" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(layout.getByRole("radio", { name: "List" }));
  expect(layout.getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
});

test("„Durchgang starten · n“ haftet im Zustand „Neu“ unter der Liste (neben dem im Kopf), sonst nur der im Kopf; beide mit demselben Namen", async () => {
  const dock = () => document.querySelector("[data-slot=pass-dock]");
  server([NEU, ANKER]);
  renderApp("/p/space-boys?state=new");
  await (await main()).findByRole("link", { name: "Neu" });
  // Dasselbe Ziel, derselbe Name: Ein Screenreader liest nicht zwei verschiedene Links (und kein „·“).
  const links = screen.getAllByRole("link", { name: "Start pass, 1 new" });
  expect(links).toHaveLength(2);
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/p/space-boys/durchgang",
    "/p/space-boys/durchgang",
  ]);
  expect(
    within(dock() as HTMLElement).getByRole("link", { name: "Start pass, 1 new" }),
  ).toBeTruthy();
  cleanup();
  server([NEU, ANKER]);
  renderApp("/p/space-boys?state=waiting");
  await (await main()).findByRole("link", { name: "Anker" });
  expect(screen.getAllByRole("link", { name: "Start pass, 1 new" })).toHaveLength(1);
  expect(dock()).toBeNull();
});
