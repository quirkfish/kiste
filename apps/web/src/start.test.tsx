// Der Start (ADR 0029, Abschnitt 2, #393): Projektwand, „Leer“, „Archiviert“, „Fragen an dich“ und „Bei Claude“ und die
// Weiterleitungen der alten Adressen; dazu die Projektseite und die 404-Seite, die zum Start zurückführt.
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test, vi } from "vitest";
import { inboxCountsQuery, inboxQuery, projectQuery, projectsQuery } from "./api";
import { heldActions, holdAction } from "./components/sets/held";
import { ROLES, roleLoaded } from "./test-roles";
import {
  castEntry,
  type FakeCast,
  fakeServer,
  hit,
  inboxEntry,
  project,
  refetchOnce,
  renderApp,
  scrollToEnd,
  type,
} from "./test-utils";

const SPACE = project("space-boys", {
  name: "Space Boys",
  description: "Raumschiffe",
  color: "sky",
});
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });

type State = "waiting" | "new" | "in_game" | "needed" | "left_game" | "never";
/** Die Besetzung eines Projekts mit so vielen Einträgen je Zustand. */
const castOf = (
  slug: string,
  states: Partial<Record<State, number>>,
  syncedAt: string | null = null,
): FakeCast => ({
  items: Object.entries(states).flatMap(([state, n]) =>
    Array.from({ length: n }, (_, i) =>
      castEntry(slug, `${state} ${i}`, { state: state as State }),
    ),
  ),
  syncedAt,
});

afterEach(cleanup);

// Die Projektseite hat daneben die Reiter („Ansichten des Projekts“): Die Seitenleiste ist die Navigation „Projects“.
const sidebar = () => within(screen.getByRole("navigation", { name: "Projects" }));
const mainNav = () => within(screen.getByRole("navigation", { name: "Main" }));
/** Hauptbereich der Seite; erst da, wenn der Rahmen nach Anmeldung und Routen-Chunks gerendert ist. */
const page = async () => within(await screen.findByRole("main"));
const dialog = () => within(screen.getByRole("dialog"));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const wall = async () => (await page()).findByRole("list", { name: "Projects" });
const tile = async (name: string) =>
  (await within(await wall()).findByRole("link", { name })).closest("li") as HTMLElement;
const card = (name: string) => within(screen.getByRole("region", { name: new RegExp(`^${name}`) }));

test("Wand: je aktives Projekt mit Assets eine Kachel, die meisten neuen zuerst; leere als Chips, archivierte zugeklappt", async () => {
  fakeServer({
    loggedIn: true,
    projects: [
      SPACE,
      project("moon", {
        name: "Moon",
        color: "amber",
        description: "**Krater** und [Basen](https://example.com)",
      }),
      project("dust", { name: "Dust" }),
      // Nur ein wartendes Set ohne Ziel: eine Kachel, kein Chip unter „Leer“.
      project("waits", { name: "Waits" }),
      OLD,
    ],
    cast: {
      "space-boys": castOf("space-boys", { new: 2, never: 5 }),
      moon: castOf("moon", { new: 7, in_game: 3, needed: 1 }, "2026-01-01T00:00:00.000Z"),
      waits: castOf("waits", { waiting: 1 }),
    },
  });
  renderApp("/");

  await screen.findByRole("heading", { name: "Start", level: 1 });
  const list = await wall();
  await waitFor(() =>
    expect(
      within(list)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(["Moon", "Space Boys", "Waits"]),
  );
  expect(screen.getByText(/9 new in 2 projects/)).toBeTruthy();

  // Kachel: Kiste in Projektfarbe, Beschreibung als Klartext, Legende, „Start pass“ in den Durchgang.
  const spaceTile = await tile("Space Boys");
  const space = within(spaceTile);
  expect(spaceTile.getAttribute("data-crate")).toBe("sky");
  expect(space.getByText("Raumschiffe")).toBeTruthy();
  expect(space.getByRole("link", { name: "Space Boys" }).getAttribute("href")).toBe(
    "/p/space-boys",
  );
  expect(space.getByRole("link", { name: /^Start pass/ }).getAttribute("href")).toBe(
    "/p/space-boys/durchgang",
  );
  // Ohne Abgleich: Nie im Spiel zählt als Bestand, dazu „no game sync“.
  expect(space.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "2 New",
    "5 Inventory",
    "no game sync",
  ]);
  const moon = within(await tile("Moon"));
  // Markdown als Klartext (ADR 0029).
  expect(moon.getByText("Krater und Basen")).toBeTruthy();
  expect(moon.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "7 New",
    "3 In game",
    "1 Needed",
  ]);
  // Ohne Neues: „Open“ statt „Start pass“.
  const waits = within(await tile("Waits"));
  expect(waits.getByRole("link", { name: "Open Waits" }).getAttribute("href")).toBe("/p/waits");
  expect(waits.queryByRole("link", { name: /^Start pass/ })).toBeNull();

  // Leer: Chips mit Link aufs Projekt; „New project“ für den globalen Admin dahinter.
  const main = await page();
  const empty = within(main.getByRole("list", { name: "Empty" }));
  expect(empty.getByRole("link", { name: "Dust" }).getAttribute("href")).toBe("/p/dust");
  expect(empty.queryByRole("link", { name: "Waits" })).toBeNull();
  expect(main.getByRole("button", { name: "New project" })).toBeTruthy();

  // Archiviert: nicht in der Wand und nicht in der Seitenleiste, nur im zugeklappten Abschnitt.
  expect(within(list).queryByText("Old Stuff")).toBeNull();
  expect(sidebar().queryByRole("link", { name: "Old Stuff" })).toBeNull();
  const archived = main.getByText("Archived (1)").closest("details") as HTMLDetailsElement;
  expect(archived.open).toBe(false);
  expect(within(archived).getByText("Old Stuff")).toBeTruthy();
});

test("der Bestandsstreifen: eine Zelle je Asset, ab 400 Assets 400 nach Anteil, für Screenreader ausgeblendet", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, project("big", { name: "Big" })],
    cast: {
      "space-boys": castOf("space-boys", { new: 3, never: 4 }),
      big: castOf("big", { new: 1000, never: 600 }),
    },
  });
  renderApp("/");
  const strip = async (name: string) =>
    (await tile(name)).querySelector('[data-slot="inventory-strip"]') as HTMLElement;
  const space = await strip("Space Boys");
  expect(space.getAttribute("aria-hidden")).toBe("true");
  expect([...space.children].map((cell) => cell.getAttribute("data-tone"))).toEqual([
    "new",
    "new",
    "new",
    "stock",
    "stock",
    "stock",
    "stock",
  ]);
  const big = await strip("Big");
  expect(big.children).toHaveLength(400);
  expect(big.querySelectorAll('[data-tone="new"]')).toHaveLength(250);
});

test("Fragen an dich: nach Projekt gruppiert, Titel und Grund, Link auf Asset bzw. Set; Bei Claude mit Projekt und Grund", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, project("moon", { name: "Moon", color: "amber" })],
    inbox: {
      me: [
        inboxEntry("space-boys", "Anker", { reasons: ["fix_reported", "mentioned"] }),
        inboxEntry("moon", "Krater run", { kind: "candidate_set", counts: { total: 3, kept: 0 } }),
        inboxEntry("space-boys", "Tor"),
      ],
      agents: [
        inboxEntry("moon", "Krater run 1", {
          kind: "candidate_set",
          reasons: ["outcome"],
          counts: { total: 2, kept: 0 },
        }),
        inboxEntry("space-boys", "Rumpf", { reasons: ["rejected"] }),
      ],
    },
  });
  renderApp("/");

  await screen.findByRole("region", { name: /^Questions for you/ });
  const questions = card("Questions for you");
  const space = within(await questions.findByRole("region", { name: "Space Boys" }));
  expect(space.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    // Wer wegen eines Kommentars wartet, landet im Reiter „Kommentare“ der Asset-Seite (ADR 0029, #400).
    ["AnkerFixes your feedback · Mentions you", "/p/space-boys/a/anker?tab=comments"],
    ["TorFixes your feedback", "/p/space-boys/a/tor?tab=comments"],
  ]);
  const moon = within(questions.getByRole("region", { name: "Moon" }));
  expect(moon.getByRole("link").getAttribute("href")).toBe("/p/moon/sets/krater-run");
  expect(moon.getByRole("link").textContent).toBe("Krater run3 candidates");
  // Die Zahl steht am Titel und in der Seitenleiste am Start.
  expect(await questions.findByRole("heading", { name: "Questions for you 3" })).toBeTruthy();
  expect(mainNav().getByRole("link", { name: "Start 3" })).toBeTruthy();

  const claude = card("With Claude");
  const links = await claude.findAllByRole("link");
  expect(links.map((a) => a.getAttribute("href"))).toEqual([
    "/p/moon/sets/krater-run-1",
    "/p/space-boys/a/rumpf",
  ]);
  expect(links[0]?.textContent).toContain("Moon · None fits");
  expect(links[1]?.textContent).toContain("Space Boys · Rejected");
});

test("leer: „Nichts wartet auf dich“; der Start in der Seitenleiste hat keinen Zähler und ist markiert", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], inbox: { me: [], agents: [] } });
  renderApp("/");
  await screen.findByRole("region", { name: /^Questions for you/ });
  expect(await card("Questions for you").findByText("Nothing is waiting for you.")).toBeTruthy();
  expect(await card("With Claude").findByText("Nothing is waiting for an agent.")).toBeTruthy();
  expect(mainNav().getByRole("link", { name: "Start" }).getAttribute("aria-current")).toBe("page");
});

test("mehr als 50 Fragen: die Liste lädt am Ende der Karte die nächste Seite, bis alle da sind", async () => {
  const me = Array.from({ length: 120 }, (_, i) => inboxEntry("space-boys", `Asset ${i}`));
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], inbox: { me, agents: [] } });
  renderApp("/");
  await screen.findByRole("region", { name: /^Questions for you/ });
  const questions = card("Questions for you");
  await questions.findByRole("link", { name: /^Asset 49F/ });
  expect(questions.queryByRole("link", { name: /^Asset 50F/ })).toBeNull();
  scrollToEnd();
  await questions.findByRole("link", { name: /^Asset 99F/ });
  scrollToEnd();
  await questions.findByRole("link", { name: /^Asset 119F/ });
  expect(questions.getAllByRole("link")).toHaveLength(120);
  expect(questions.getByRole("heading", { name: "Questions for you 120" })).toBeTruthy();
  const pages = calls.filter((c) => c.route === "GET /inbox" && c.query.get("side") === "me");
  expect(pages.map((c) => c.query.get("cursor"))).toEqual([null, "50", "100"]);
});

test("Teilausfall: fällt GET /inbox aus, zeigt die Wand weiter ihre Projekte; fällt GET /cast/counts aus, die Randspalte ihre Fragen", async () => {
  const state = {
    loggedIn: true,
    projects: [SPACE],
    cast: { "space-boys": castOf("space-boys", { new: 1 }) },
    inbox: { me: [inboxEntry("space-boys", "Anker")], agents: [] },
    failing: ["GET /inbox"],
  };
  fakeServer(state);
  renderApp("/");
  expect(await tile("Space Boys")).toBeTruthy();
  const questions = card("Questions for you");
  const alert = await questions.findByRole("alert");
  expect(alert.textContent).toBe("Internal server errorTry again");
  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await questions.findByRole("link", { name: /^Anker/ })).toBeTruthy();
  cleanup();

  fakeServer({ ...state, failing: ["GET /cast/counts"] });
  renderApp("/");
  await screen.findByRole("region", { name: /^Questions for you/ });
  expect(await card("Questions for you").findByRole("link", { name: /^Anker/ })).toBeTruthy();
  const wallSection = within((await page()).getByRole("region", { name: "Projects" }));
  expect((await wallSection.findByRole("alert")).textContent).toBe(
    "Internal server errorTry again",
  );
  expect(wallSection.queryByRole("list", { name: "Projects" })).toBeNull();
}, 15_000); // das Wiederholen der Abfrage wartet eine Sekunde, ehe sie aufgibt

test("die Suche springt mit ↵ in die Bibliothek", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [] });
  const router = renderApp("/");
  const field = await screen.findByRole("searchbox", { name: "Search the library" });
  // Das Feld steht in einem Landmark „Suche“ (`<search>`; jsdom kennt dessen Rolle noch nicht).
  expect(field.closest("search")).not.toBeNull();
  fireEvent.change(field, { target: { value: "anker rost" } });
  fireEvent.submit(field);
  await waitFor(() => expect(router.state.location.pathname).toBe("/bibliothek"));
  expect(router.state.location.search).toMatchObject({ q: "anker rost" });
});

test.each([
  ["/projekte", "/"],
  ["/?side=agents", "/"],
  ["/?side=agents&project=space-boys&type=image", "/"],
  ["/?entry=space-boys%2Fanker", "/p/space-boys/a/anker"],
])("Weiterleitung: %s führt auf %s", async (from, to) => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [hit("space-boys", "Anker")] });
  const router = renderApp(from);
  await waitFor(() => expect(router.state.location.pathname).toBe(to));
  expect(router.state.location.search).toEqual({});
});

test("Weiterleitung: ?entry= eines Sets führt über die Asset-Adresse auf die Seite des Sets", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [hit("space-boys", "Hull run", { kind: "candidate_set" })],
  });
  const router = renderApp("/?entry=space-boys%2Fhull-run");
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/space-boys/sets/hull-run"));
});

test("archivierte Projekte lassen sich aufklappen und wiederherstellen", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE, OLD] });
  renderApp("/");
  const main = await page();

  fireEvent.click(await main.findByText("Archived (1)"));
  fireEvent.click(main.getByRole("button", { name: "Restore Old Stuff" }));

  // Beide ohne Assets: Die Seitenleiste zählt sie unter „n empty projects“ (ADR 0029).
  await sidebar().findByRole("link", { name: "2 empty projects" });
  expect(calls.map((c) => c.route)).toContain("POST /projects/id-old-stuff/unarchive");
  // Nichts Archiviertes mehr: Der Abschnitt verschwindet, das Projekt steht unter „Leer“ (es hat keine Assets).
  await waitFor(() => expect(main.queryByText(/^Archived/)).toBeNull());
  const empty = within(main.getByRole("list", { name: "Empty" }));
  expect(empty.getByRole("link", { name: "Old Stuff" })).toBeTruthy();
});

test("Projekt anlegen: Slug folgt dem Namen, bis er von Hand geändert wird", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [] });
  renderApp("/");

  fireEvent.click(await (await page()).findByRole("button", { name: "New project" }));
  await screen.findByRole("dialog", { name: "New project" });
  type("Name", "Bergeschlepper Rumpf");
  expect((screen.getByLabelText("Slug") as HTMLInputElement).value).toBe("bergeschlepper-rumpf");

  type("Slug", "rumpf");
  type("Name", "Bergeschlepper Rumpf 2");
  expect((screen.getByLabelText("Slug") as HTMLInputElement).value).toBe("rumpf");

  type("Description", "Das Wrack");
  fireEvent.click(dialog().getByRole("button", { name: "Save" }));

  await closed();
  expect(calls.find((c) => c.route === "POST /projects")?.body).toEqual({
    name: "Bergeschlepper Rumpf 2",
    slug: "rumpf",
    description: "Das Wrack",
  });
  // Noch ohne Assets: ein Chip unter „Leer“, in der Seitenleiste nur gezählt (ADR 0029).
  const empty = within(await (await page()).findByRole("list", { name: "Empty" }));
  const link = await empty.findByRole("link", { name: "Bergeschlepper Rumpf 2" });
  expect(link.getAttribute("href")).toBe("/p/rumpf");
  expect(sidebar().getByRole("link", { name: "1 empty project" }).getAttribute("href")).toBe("/");
});

test("vergebener Slug: Fehlermeldung, Dialog bleibt mit den Eingaben offen", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  renderApp("/");

  fireEvent.click(await (await page()).findByRole("button", { name: "New project" }));
  await screen.findByRole("dialog");
  type("Name", "Space Boys");
  fireEvent.click(dialog().getByRole("button", { name: "Save" }));

  expect((await dialog().findByRole("alert")).textContent).toContain("already taken");
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Space Boys");

  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
});

test("leere Zustände: keine Projekte und nur archivierte", async () => {
  fakeServer({ loggedIn: true, projects: [] });
  renderApp("/");
  const main = await page();
  await main.findByText("No projects yet");
  expect(main.getByText(/Create the first one with “New project”/)).toBeTruthy();
  expect(await sidebar().findByText("No active projects")).toBeTruthy();
  cleanup();

  fakeServer({ loggedIn: true, projects: [OLD] });
  renderApp("/");
  await (await page()).findByText("No active projects");
});

test("Ladezustand als Skeleton, dann die Wand", async () => {
  let release = () => {};
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { "space-boys": castOf("space-boys", { new: 1 }) },
    projectsBlocked: new Promise((resolve) => {
      release = resolve;
    }),
  });
  renderApp("/");

  const wallSection = within(await (await page()).findByRole("region", { name: "Projects" }));
  expect(wallSection.getByRole("status", { name: "Loading …" })).toBeTruthy();
  expect(await sidebar().findByRole("status", { name: "Loading …" })).toBeTruthy(); // Seitenleiste
  release();
  await screen.findByText("Raumschiffe");
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
});

test("Fehler im einheitlichen API-Format, danach erneut versuchen", async () => {
  const state = {
    loggedIn: true,
    projects: [SPACE],
    cast: { "space-boys": castOf("space-boys", { new: 1 }) },
    inbox: { me: [], agents: [] },
    failing: ["GET /projects"],
  };
  fakeServer(state);
  renderApp("/");

  const alerts = await screen.findAllByRole("alert");
  expect(alerts.map((a) => a.textContent)).toEqual([
    "Internal server errorTry again", // Wand
    "Internal server errorTry again", // Seitenleiste
  ]);

  state.failing = [];
  fireEvent.click(within(alerts[0] as HTMLElement).getByRole("button", { name: "Try again" }));
  await screen.findByText("Raumschiffe");
  expect(screen.queryByRole("alert")).toBeNull();
});

/** Wie ein Nachladen im Hintergrund scheitert: Der Server antwortet mit 500, oder er ist nicht erreichbar. */
const FAILURES = [
  ["500", "failing"],
  ["Netzwerkfehler", "offline"],
] as const;

test.each(FAILURES)(
  "scheitert nur das Nachladen, behalten Wand und Seitenleiste ihre Projekte (%s)",
  async (_kind, how) => {
    const failures = { failing: [] as string[], offline: [] as string[] };
    fakeServer({
      loggedIn: true,
      projects: [SPACE],
      cast: { "space-boys": castOf("space-boys", { new: 1 }) },
      ...failures,
    });
    const router = renderApp("/");
    const main = await page();
    await main.findByText("Raumschiffe");
    await sidebar().findByRole("link", { name: /^Space Boys/ });

    failures[how].push("GET /projects");
    const queryClient = router.options.context.queryClient;
    await refetchOnce(queryClient);

    const state = queryClient.getQueryState(projectsQuery.queryKey);
    expect([state?.status, state?.data !== undefined]).toEqual(["error", true]); // gescheitert, Daten noch da
    expect(screen.queryByRole("alert")).toBeNull();
    expect(main.getByText("Raumschiffe")).toBeTruthy();
    expect(sidebar().getByRole("link", { name: /^Space Boys/ })).toBeTruthy();
  },
);

test.each(FAILURES)(
  "scheitert nur das Nachladen, behält die Projektseite Name und Beschreibung (%s)",
  async (_kind, how) => {
    const failures = { failing: [] as string[], offline: [] as string[] };
    fakeServer({ loggedIn: true, projects: [SPACE], assets: [], ...failures });
    const router = renderApp("/p/space-boys");
    await screen.findByRole("heading", { name: "Space Boys", level: 1 });

    failures[how].push("GET /projects/space-boys");
    const queryClient = router.options.context.queryClient;
    await refetchOnce(queryClient);

    const state = queryClient.getQueryState(projectQuery("space-boys").queryKey);
    expect([state?.status, state?.data !== undefined]).toEqual(["error", true]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("heading", { name: "Space Boys", level: 1 })).toBeTruthy();
    expect(screen.getByText("Raumschiffe")).toBeTruthy();
  },
);

test("Projektseite ohne Daten: Fehleranzeige statt der Seite, danach erneut versuchen", async () => {
  const state = {
    loggedIn: true,
    projects: [SPACE],
    assets: [],
    failing: ["GET /projects/space-boys"],
  };
  fakeServer(state);
  renderApp("/p/space-boys");

  const alert = await (await page()).findByRole("alert");
  expect(alert.textContent).toBe("Internal server errorTry again");
  expect(screen.queryByRole("heading", { name: "Space Boys", level: 1 })).toBeNull();

  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Space Boys", level: 1 });
  expect(screen.queryByRole("alert")).toBeNull();
}, 15_000); // das Wiederholen der Abfrage wartet eine Sekunde, ehe sie aufgibt

test("Projektseite per Adresse: Name, Beschreibung, Eintrag in der Seitenleiste markiert", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  const router = renderApp("/p/space-boys");

  expect(await screen.findByRole("heading", { name: "Space Boys" })).toBeTruthy();
  expect(screen.getByText("Raumschiffe")).toBeTruthy();
  const link = await sidebar().findByRole("link", { name: "Space Boys" });
  expect(link.getAttribute("aria-current")).toBe("page");
  expect(router.state.location.pathname).toBe("/p/space-boys");
});

test("archiviertes Projekt ist über seine Adresse erreichbar und gekennzeichnet", async () => {
  fakeServer({ loggedIn: true, projects: [OLD] });
  renderApp("/p/old-stuff");

  await screen.findByRole("heading", { name: "Old Stuff" });
  expect((await page()).getByText("Archived")).toBeTruthy();
});

test("unbekanntes Projekt: 404-Seite im App-Rahmen, ohne Wiederholungen", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE] });
  renderApp("/p/gibt-es-nicht");

  await screen.findByRole("heading", { name: "Page not found" });
  expect(await sidebar().findByRole("link", { name: "1 empty project" })).toBeTruthy();
  expect(calls.filter((c) => c.route === "GET /projects/gibt-es-nicht").length).toBe(1);
});

test("unbekannte Adresse: 404-Seite mit Weg zurück zum Start", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  const router = renderApp("/gibt/es/nicht");

  await screen.findByRole("heading", { name: "Page not found" });
  fireEvent.click(screen.getByRole("link", { name: "Back to Start" }));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(router.state.location.pathname).toBe("/");
});

test("unbekannte Adresse ohne Anmeldung führt zum Login mit Rücksprung", async () => {
  fakeServer({ loggedIn: false });
  const router = renderApp("/gibt/es/nicht");

  await screen.findByRole("heading", { name: "Sign in" });
  expect(router.state.location.search).toEqual({ redirect: "/gibt/es/nicht" });
});

test("Handy: Menü öffnet die Seitenleiste, ein Projekt schließt sie wieder", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { "space-boys": castOf("space-boys", { never: 1 }) },
  });
  const router = renderApp("/");

  const menu = await screen.findByRole("button", { name: "Menu" });
  expect(menu.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(menu);
  expect(menu.getAttribute("aria-expanded")).toBe("true");

  fireEvent.click(await sidebar().findByRole("link", { name: "Space Boys" }));
  await screen.findByRole("heading", { name: "Space Boys", level: 1 });
  expect(router.state.location.pathname).toBe("/p/space-boys");
  expect(menu.getAttribute("aria-expanded")).toBe("false");
});

test("Oberfläche lässt sich auf Deutsch umschalten", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, OLD],
    cast: { "space-boys": castOf("space-boys", { new: 2 }) },
  });
  renderApp("/");

  try {
    fireEvent.click(await screen.findByRole("button", { name: "Auf Deutsch umschalten" }));
    await screen.findByRole("heading", { name: "Start", level: 1 });
    const main = await page();
    expect(await main.findByText(/2 neu in 1 Projekt$/)).toBeTruthy();
    expect(main.getByRole("link", { name: /^Durchgang starten/ })).toBeTruthy();
    expect(main.getByRole("button", { name: "Neues Projekt" })).toBeTruthy();
    expect(main.getByText("Archiviert (1)")).toBeTruthy();
    expect(main.getByRole("region", { name: /^Fragen an dich/ })).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

// Rollen (F-72, ADR 0016): Projekte anlegen nur globale Admins; wiederherstellen nur der Projekt-Admin des jeweiligen
// Projekts und globale Admins (bearbeiten und archivieren: Einstellungen des Projekts, `project-settings.test.tsx`). Der
// Server prüft ohnehin; hier, was die Oberfläche anbietet.

/** Wer was auf dem Start sieht: „New project“ und „Restore“ an einem archivierten Projekt. */
const BY_ROLE = [
  { who: "global admin", isAdmin: true, role: "viewer", create: true, manage: true },
  { who: "project_admin", isAdmin: false, role: "project_admin", create: false, manage: true },
  { who: "editor", isAdmin: false, role: "editor", create: false, manage: false },
  { who: "commenter", isAdmin: false, role: "commenter", create: false, manage: false },
  { who: "viewer", isAdmin: false, role: "viewer", create: false, manage: false },
] as const;

test("die Tabelle deckt jede Projektrolle ab", () => {
  expect(BY_ROLE.filter((r) => !r.isAdmin).map((r) => r.role)).toEqual([...ROLES].reverse());
});

test.each(BY_ROLE)(
  "$who: „New project“ $create, Wiederherstellen $manage",
  async ({ isAdmin, role, create, manage }) => {
    fakeServer({
      loggedIn: true,
      me: { isAdmin },
      projects: [
        project("space-boys", { name: "Space Boys", role }),
        project("old", { name: "Old", role, archivedAt: "2026-01-02T00:00:00.000Z" }),
      ],
    });
    renderApp("/");
    await roleLoaded("Space Boys");
    const main = await page();
    await main.findByRole("link", { name: "Space Boys" });
    fireEvent.click(main.getByText("Archived (1)"));

    expect(main.queryByRole("button", { name: "New project" }) !== null).toBe(create);
    expect(main.queryByRole("button", { name: "Restore Old" }) !== null).toBe(manage);
  },
);

test("Projekt-Admin von A und Bearbeiter in B: „Restore“ nur an A", async () => {
  fakeServer({
    loggedIn: true,
    me: { isAdmin: false },
    projects: [
      project("alpha", {
        name: "Alpha",
        role: "project_admin",
        archivedAt: "2026-01-02T00:00:00.000Z",
      }),
      project("beta", { name: "Beta", role: "editor", archivedAt: "2026-01-02T00:00:00.000Z" }),
      project("gamma", { name: "Gamma", role: "project_admin" }),
    ],
  });
  renderApp("/");
  await roleLoaded("Gamma");
  const main = await page();
  fireEvent.click(await main.findByText("Archived (2)"));

  expect(main.getByRole("button", { name: "Restore Alpha" })).toBeTruthy();
  expect(main.queryByRole("button", { name: "Restore Beta" })).toBeNull();
  expect(main.getByText("Beta")).toBeTruthy();
  expect(main.queryByRole("button", { name: "New project" })).toBeNull();
});

test("Betrachter: „View · n“ statt „Start pass · n“ an der Kachel (im Durchgang kann er nur blättern); Kommentatoren urteilen", async () => {
  fakeServer({
    loggedIn: true,
    me: { isAdmin: false },
    projects: [
      project("space-boys", { name: "Space Boys", role: "viewer" }),
      project("moon", { name: "Moon", role: "commenter" }),
    ],
    cast: {
      "space-boys": castOf("space-boys", { new: 2 }),
      moon: castOf("moon", { new: 1 }),
    },
  });
  renderApp("/");
  await roleLoaded("Moon");
  const space = within(await tile("Space Boys"));
  const view = await space.findByRole("link", { name: "View, 2 new" });
  expect(view.getAttribute("href")).toBe("/p/space-boys/durchgang");
  expect(space.queryByRole("link", { name: /^Start pass/ })).toBeNull();
  expect(within(await tile("Moon")).getByRole("link", { name: "Start pass, 1 new" })).toBeTruthy();
});

test("die Zähler halten den Start frisch: Ändern sie sich (ein Agent hat geliefert), sind die Listen veraltet", async () => {
  const counts = { me: 1, agents: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(counts)),
  );
  try {
    const queryClient = new QueryClient();
    const list = inboxQuery("me").queryKey;
    queryClient.setQueryData(list, { pages: [], pageParams: [] });
    const refresh = () => queryClient.fetchQuery({ ...inboxCountsQuery, staleTime: 0 });
    const stale = () => queryClient.getQueryState(list)?.isInvalidated;

    await refresh();
    // Der erste Stand ist nichts Neues; derselbe Stand auch nicht.
    await refresh();
    expect(stale()).toBe(false);

    counts.me = 2;
    await refresh();
    expect(stale()).toBe(true);
    // Der Start fragt von selbst nach, solange die Seite offen ist (jede Minute).
    expect(inboxCountsQuery.refetchInterval).toBe(60_000);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("lädt eine Liste schon, löst eine Änderung der Zähler keinen zweiten Abruf aus", async () => {
  // Eine eigene Änderung macht Liste und Zähler zugleich ungültig; beide laden, und die Liste braucht keinen zweiten Abruf.
  const counts = { me: 1, agents: 0 };
  let listCalls = 0;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(new Request(input, init).url);
      if (pathname.endsWith("/inbox/counts")) return Response.json(counts);
      listCalls += 1;
      await gate;
      return Response.json({ items: [] });
    }),
  );
  try {
    const queryClient = new QueryClient();
    await queryClient.fetchQuery({ ...inboxCountsQuery, staleTime: 0 });
    // Der Start zeigt die Liste und lädt sie im Hintergrund neu (nur eine beobachtete Liste mit Daten wird beim zweiten
    // `invalidateQueries` abgebrochen und beginnt von vorn).
    queryClient.setQueryData(inboxQuery("me").queryKey, {
      pages: [{ items: [] }],
      pageParams: [undefined],
    });
    const unsubscribe = new InfiniteQueryObserver(queryClient, inboxQuery("me")).subscribe(
      () => {},
    );
    await waitFor(() => expect(listCalls).toBe(1));

    counts.me = 2;
    await queryClient.fetchQuery({ ...inboxCountsQuery, staleTime: 0 });
    expect(listCalls).toBe(1);

    release();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    unsubscribe();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("Fragen an dich: ein Set, über das gerade entschieden wird (zurückgehalten), steht nicht mehr da; „Rückgängig“ holt es zurück", async () => {
  const run = inboxEntry("space-boys", "Anker run", { kind: "candidate_set" });
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    inbox: { me: [run, inboxEntry("space-boys", "Tor")], agents: [] },
  });
  renderApp("/");
  const questions = within(await screen.findByRole("region", { name: /^Questions for you/ }));
  // Ein Kandidat, also die Einzahl.
  expect((await questions.findByRole("link", { name: /^Anker run/ })).textContent).toBe(
    "Anker run1 candidate",
  );

  let held: ReturnType<typeof holdAction> | undefined;
  act(() => {
    held = holdAction({
      kind: "take",
      target: {
        kind: "set",
        id: run.assetId,
        projectSlug: "space-boys",
        slug: run.slug,
        name: run.name,
      },
      number: 1,
      body: { kind: "picked", number: 1, makeCurrent: true },
      from: "/",
    });
  });
  await waitFor(() => expect(questions.queryByRole("link", { name: /^Anker run/ })).toBeNull());
  expect(questions.getByRole("link", { name: /^Tor/ })).toBeTruthy();

  act(() => {
    if (held) heldActions.undo(held.id);
  });
  expect(await questions.findByRole("link", { name: /^Anker run/ })).toBeTruthy();
});

test("scheitert das Nachladen einer Seite, bleibt es bei einer Anfrage, die Karte nennt den Fehler und „Try again“ lädt", async () => {
  const me = Array.from({ length: 60 }, (_, i) => inboxEntry("space-boys", `Asset ${i}`));
  const state: Parameters<typeof fakeServer>[0] = {
    loggedIn: true,
    projects: [SPACE],
    inbox: { me, agents: [] },
  };
  const calls = fakeServer(state);
  renderApp("/");
  const questions = within(await screen.findByRole("region", { name: /^Questions for you/ }));
  await questions.findByRole("link", { name: /^Asset 49F/ });
  const pages = () =>
    calls.filter(
      (c) => c.route === "GET /inbox" && c.query.get("side") === "me" && c.query.get("cursor"),
    );

  state.failing = ["GET /inbox"];
  scrollToEnd();
  const alert = await questions.findByRole("alert");
  expect(alert.textContent).toMatch(/Internal server error/);
  // Danach fragt niemand von selbst nach (die Abfrage wiederholt einmal, bevor sie scheitert), auch wenn das Ende der
  // Liste weiter im Blick ist: Sonst feuerte der Beobachter sofort wieder, ohne Ende.
  const failed = pages().length;
  scrollToEnd();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(pages()).toHaveLength(failed);
  expect(questions.getAllByRole("link")).toHaveLength(50);

  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await questions.findByRole("link", { name: /^Asset 59F/ });
  expect(questions.queryByRole("alert")).toBeNull();
  expect(pages()).toHaveLength(failed + 1);
});
