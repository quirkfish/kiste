import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { projectQuery, projectsQuery } from "./api";
import { ROLES, roleLoaded } from "./test-roles";
import { fakeServer, project, refetchOnce, renderApp, type } from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys", description: "Raumschiffe" });
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });

afterEach(cleanup);

// Die Projektseite hat daneben die Reiter („Ansichten des Projekts“): Die Seitenleiste ist die Navigation „Projects“.
const sidebar = () => within(screen.getByRole("navigation", { name: "Projects" }));
/** Hauptbereich der Seite; erst da, wenn der Rahmen nach Anmeldung und Routen-Chunks gerendert ist. */
const page = async () => within(await screen.findByRole("main"));
const dialog = () => within(screen.getByRole("dialog"));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

test("Übersicht und Seitenleiste zeigen die aktiven Projekte, nicht die archivierten", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE, OLD] });
  renderApp("/projekte");

  await screen.findByRole("heading", { name: "Projects", level: 1 });
  expect(await sidebar().findByRole("link", { name: "Space Boys" })).toBeTruthy();
  expect(sidebar().queryByRole("link", { name: "Old Stuff" })).toBeNull();
  const main = await page();
  expect(main.getByRole("link", { name: "Space Boys" })).toBeTruthy();
  expect(main.getByText("Raumschiffe")).toBeTruthy();
  expect(main.queryByText("Old Stuff")).toBeNull();
});

test("archivierte Projekte lassen sich einblenden und wiederherstellen", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE, OLD] });
  renderApp("/projekte");
  const main = await page();

  fireEvent.click(await main.findByRole("checkbox", { name: "Show archived (1)" }));
  expect(main.getByText("Archived")).toBeTruthy();
  fireEvent.click(main.getByRole("button", { name: "Restore Old Stuff" }));

  await sidebar().findByRole("link", { name: "Old Stuff" });
  expect(calls.map((c) => c.route)).toContain("POST /projects/id-old-stuff/unarchive");
  // Nichts Archiviertes mehr: die Auswahl verschwindet, das Projekt bleibt in der Liste.
  expect(main.queryByRole("checkbox")).toBeNull();
  expect(main.getByRole("link", { name: "Old Stuff" })).toBeTruthy();
});

test("Projekt archivieren nimmt es aus Übersicht und Seitenleiste", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE] });
  renderApp("/projekte");
  const main = await page();

  fireEvent.click(await main.findByRole("button", { name: "Archive Space Boys" }));

  await main.findByText("No active projects");
  expect(calls.map((c) => c.route)).toContain("POST /projects/id-space-boys/archive");
  await waitFor(() => expect(sidebar().queryByRole("link", { name: "Space Boys" })).toBeNull());
  expect(main.getByRole("checkbox", { name: "Show archived (1)" })).toBeTruthy();
});

test("Projekt anlegen: Slug folgt dem Namen, bis er von Hand geändert wird", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [] });
  renderApp("/projekte");

  fireEvent.click(await screen.findByRole("button", { name: "New project" }));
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
  const link = await sidebar().findByRole("link", { name: "Bergeschlepper Rumpf 2" });
  expect(link.getAttribute("href")).toBe("/bibliothek?project=rumpf");
  expect((await page()).getByText("Das Wrack")).toBeTruthy();
});

test("vergebener Slug: Fehlermeldung, Dialog bleibt mit den Eingaben offen", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  renderApp("/projekte");

  fireEvent.click(await screen.findByRole("button", { name: "New project" }));
  await screen.findByRole("dialog");
  type("Name", "Space Boys");
  fireEvent.click(dialog().getByRole("button", { name: "Save" }));

  expect((await dialog().findByRole("alert")).textContent).toContain("already taken");
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Space Boys");

  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
});

test("Projekt umbenennen und beschreiben ändert den Slug nicht", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE] });
  renderApp("/projekte");

  fireEvent.click(await screen.findByRole("button", { name: "Edit Space Boys" }));
  await screen.findByRole("dialog", { name: "Edit project" });
  expect(screen.queryByLabelText("Slug")).toBeNull();
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Space Boys");
  type("Name", "Star Boys");
  type("Description", "Sterne");
  fireEvent.click(dialog().getByRole("button", { name: "Save" }));

  await closed();
  expect(calls.find((c) => c.route === "PATCH /projects/id-space-boys")?.body).toEqual({
    name: "Star Boys",
    description: "Sterne",
  });
  const link = await sidebar().findByRole("link", { name: "Star Boys" });
  expect(link.getAttribute("href")).toBe("/bibliothek?project=space-boys");
  expect((await page()).getByText("Sterne")).toBeTruthy();
});

test("leere Zustände: keine Projekte und nur archivierte", async () => {
  fakeServer({ loggedIn: true, projects: [] });
  renderApp("/projekte");
  const main = await page();
  await main.findByText("No projects yet");
  expect(main.getByText(/Create the first one with “New project”/)).toBeTruthy();
  expect(await sidebar().findByText("No active projects")).toBeTruthy();
  cleanup();

  fakeServer({ loggedIn: true, projects: [OLD] });
  renderApp("/projekte");
  await (await page()).findByText("No active projects");
});

test("Ladezustand als Skeleton, dann die Liste", async () => {
  let release = () => {};
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    projectsBlocked: new Promise((resolve) => {
      release = resolve;
    }),
  });
  renderApp("/projekte");

  expect(await (await page()).findByRole("status", { name: "Loading …" })).toBeTruthy(); // Übersicht
  expect(await sidebar().findByRole("status", { name: "Loading …" })).toBeTruthy(); // Seitenleiste
  release();
  await screen.findByText("Raumschiffe");
  expect(screen.queryByRole("status")).toBeNull();
});

test("Fehler im einheitlichen API-Format, danach erneut versuchen", async () => {
  const state = { loggedIn: true, projects: [SPACE], failing: ["GET /projects"] };
  fakeServer(state);
  renderApp("/projekte");

  const alerts = await screen.findAllByRole("alert");
  expect(alerts.map((a) => a.textContent)).toEqual([
    "Internal server errorTry again", // Übersicht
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
  "scheitert nur das Nachladen, behalten Übersicht und Seitenleiste ihre Projekte (%s)",
  async (_kind, how) => {
    const failures = { failing: [] as string[], offline: [] as string[] };
    fakeServer({ loggedIn: true, projects: [SPACE], ...failures });
    const router = renderApp("/projekte");
    const main = await page();
    await main.findByText("Raumschiffe");
    await sidebar().findByRole("link", { name: "Space Boys" });

    failures[how].push("GET /projects");
    const queryClient = router.options.context.queryClient;
    await refetchOnce(queryClient);

    const state = queryClient.getQueryState(projectsQuery.queryKey);
    expect([state?.status, state?.data !== undefined]).toEqual(["error", true]); // gescheitert, Daten noch da
    expect(screen.queryByRole("alert")).toBeNull();
    expect(main.getByText("Raumschiffe")).toBeTruthy();
    expect(sidebar().getByRole("link", { name: "Space Boys" })).toBeTruthy();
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
  expect(sidebar().getByRole("link", { name: "Space Boys" })).toBeTruthy();
  expect(calls.filter((c) => c.route === "GET /projects/gibt-es-nicht").length).toBe(1);
});

test("unbekannte Adresse: 404-Seite mit Weg zurück zu den Projekten", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  const router = renderApp("/gibt/es/nicht");

  await screen.findByRole("heading", { name: "Page not found" });
  fireEvent.click(screen.getByRole("link", { name: "Back to projects" }));
  await screen.findByRole("heading", { name: "Projects", level: 1 });
  expect(router.state.location.pathname).toBe("/projekte");
});

test("unbekannte Adresse ohne Anmeldung führt zum Login mit Rücksprung", async () => {
  fakeServer({ loggedIn: false });
  const router = renderApp("/gibt/es/nicht");

  await screen.findByRole("heading", { name: "Sign in" });
  expect(router.state.location.search).toEqual({ redirect: "/gibt/es/nicht" });
});

test("Handy: Menü öffnet die Seitenleiste, ein Projekt schließt sie wieder", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  const router = renderApp("/projekte");

  const menu = await screen.findByRole("button", { name: "Menu" });
  expect(menu.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(menu);
  expect(menu.getAttribute("aria-expanded")).toBe("true");

  fireEvent.click(await sidebar().findByRole("link", { name: "Space Boys" }));
  await screen.findByRole("heading", { name: "Library", level: 1 });
  expect(router.state.location.pathname).toBe("/bibliothek");
  expect(router.state.location.search).toEqual({ project: "space-boys" });
  expect(menu.getAttribute("aria-expanded")).toBe("false");
});

test("Oberfläche lässt sich auf Deutsch umschalten", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE, OLD] });
  renderApp("/projekte");

  try {
    fireEvent.click(await screen.findByRole("button", { name: "Auf Deutsch umschalten" }));
    await screen.findByRole("heading", { name: "Projekte", level: 1 });
    const main = await page();
    expect(main.getByRole("button", { name: "Neues Projekt" })).toBeTruthy();
    expect(await main.findByRole("button", { name: "Space Boys archivieren" })).toBeTruthy();
    expect(main.getByRole("checkbox", { name: "Archivierte anzeigen (1)" })).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

// Rollen (F-72, ADR 0016): Projekte anlegen nur globale Admins; bearbeiten, archivieren und wiederherstellen nur der
// Projekt-Admin des jeweiligen Projekts und globale Admins. Der Server prüft ohnehin; hier, was die Oberfläche anbietet.

/** Wer was auf `/projekte` sieht: „New project“ und die zwei Knöpfe der Karte. */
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
  "$who: „New project“ $create, Bearbeiten und Archivieren $manage",
  async ({ isAdmin, role, create, manage }) => {
    fakeServer({
      loggedIn: true,
      me: { isAdmin },
      projects: [project("space-boys", { name: "Space Boys", role })],
    });
    renderApp("/projekte");
    await roleLoaded("Space Boys");
    const main = await page();
    await main.findByRole("link", { name: "Space Boys" });

    expect(main.queryByRole("button", { name: "New project" }) !== null).toBe(create);
    expect(main.queryByRole("button", { name: "Edit Space Boys" }) !== null).toBe(manage);
    expect(main.queryByRole("button", { name: "Archive Space Boys" }) !== null).toBe(manage);
  },
);

test("Projekt-Admin von A und Bearbeiter in B: die Knöpfe nur an der Karte von A, auch an archivierten", async () => {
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
      project("delta", { name: "Delta", role: "editor" }),
    ],
  });
  renderApp("/projekte");
  await roleLoaded("Gamma");
  const main = await page();
  fireEvent.click(await main.findByRole("checkbox", { name: "Show archived (2)" }));

  expect(main.getByRole("button", { name: "Edit Gamma" })).toBeTruthy();
  expect(main.getByRole("button", { name: "Archive Gamma" })).toBeTruthy();
  expect(main.getByRole("button", { name: "Restore Alpha" })).toBeTruthy();
  expect(main.queryByRole("button", { name: "Edit Delta" })).toBeNull();
  expect(main.queryByRole("button", { name: "Archive Delta" })).toBeNull();
  expect(main.queryByRole("button", { name: "Edit Beta" })).toBeNull();
  expect(main.queryByRole("button", { name: "Restore Beta" })).toBeNull();
  // Die Karte ohne Knöpfe bleibt ein Link mit Namen und der Marke „Archiviert“.
  const beta = main.getByRole("link", { name: "Beta" }).closest("li") as HTMLElement;
  expect(within(beta).getByText("Archived")).toBeTruthy();
  expect(within(beta).queryAllByRole("button")).toEqual([]);
  expect(main.queryByRole("button", { name: "New project" })).toBeNull();
});

test("vor dem Laden der Liste: der globale Admin sieht „New project“ sofort, alle anderen keinen Knopf", async () => {
  let release = () => {};
  const blocked = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  fakeServer({ loggedIn: true, projects: [SPACE], projectsBlocked: blocked() });
  renderApp("/projekte");
  const main = await page();
  expect(await main.findByRole("status", { name: "Loading …" })).toBeTruthy();
  expect(main.getByRole("button", { name: "New project" })).toBeTruthy();
  release();
  // Mit der Liste kommen die Karten, beim globalen Admin gleich mit beiden Knöpfen.
  expect(await main.findByRole("button", { name: "Edit Space Boys" })).toBeTruthy();
  expect(main.getByRole("button", { name: "Archive Space Boys" })).toBeTruthy();
  cleanup();

  fakeServer({
    loggedIn: true,
    me: { isAdmin: false },
    projects: [project("space-boys", { name: "Space Boys", role: "project_admin" })],
    projectsBlocked: blocked(),
  });
  renderApp("/projekte");
  const other = await page();
  expect(await other.findByRole("status", { name: "Loading …" })).toBeTruthy();
  expect(other.queryAllByRole("button")).toEqual([]);
  release();
  expect(await other.findByRole("button", { name: "Edit Space Boys" })).toBeTruthy();
  expect(other.queryByRole("button", { name: "New project" })).toBeNull();
});
