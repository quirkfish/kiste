import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test, vi } from "vitest";
import { castEntry } from "./test-cast";
import {
  fakeServer,
  hit,
  hitNames,
  inboxEntry,
  libraryFilters,
  project,
  renderApp,
  type,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const MOON = project("moon-base", { name: "Moon Base" });
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });
const EMPTY = project("empty-box", { name: "Empty Box" });
// `GET /users` liefert Menschen und Agenten nach Handle sortiert.
const BLENDER = { id: "u-blender", handle: "blender", name: "Blender", kind: "agent" } as const;
const COMFY = { id: "u-comfy", handle: "comfy-bot", name: "ComfyUI", kind: "agent" } as const;
const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;

const HULL = hit("space-boys", "Hull");
const CABIN = hit("moon-base", "Cabin");
/** Je ein entschiedenes Asset: Die Projekte sind nicht leer und haben nichts Neues (die Seitenleiste zeigt „n new“). */
const STOCK = [
  hit("space-boys", "Anchor", { status: "approved" }),
  hit("moon-base", "Dome", { status: "approved" }),
];

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const nav = async (name: string) => within(await screen.findByRole("navigation", { name }));
/** Namen der Karten in der Reihenfolge der Liste (siehe `assets.test.tsx`). */
const cards = hitNames;
const searches = (calls: { route: string; query: URLSearchParams }[]) =>
  calls.filter((c) => c.route === "GET /search");

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden.
test("Seitenleiste: Start mit dem Zähler der Fragen, Bibliothek, die Projekte mit Assets nach Name, die leeren gezählt", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON, OLD, EMPTY],
    assets: STOCK,
    users: [BLENDER, COMFY, RAINER],
    inbox: {
      me: [inboxEntry("space-boys", "Hull"), inboxEntry("moon-base", "Cabin")],
      agents: [inboxEntry("space-boys", "Door")],
    },
  });
  renderApp("/bibliothek");

  const main = await nav("Main");
  // Der Start mit der Zahl der „Fragen an dich“ (ADR 0029); für „Bei Claude“ gibt es keinen Zähler und keinen Eintrag.
  const start = await main.findByRole("link", { name: "Start 2" });
  expect(start.getAttribute("href")).toBe("/");
  // Auf der Bibliothek ist er nicht die aktuelle Ansicht.
  expect(start.getAttribute("aria-current")).toBeNull();
  // Die Bibliothek ist ein Eintrag; „Search“, „All assets“ und die Gruppen „Workshop“ und „Library“ gibt es nicht mehr.
  const library = main.getByRole("link", { name: "Library" });
  expect(library.getAttribute("href")).toBe("/bibliothek");
  expect(library.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
  expect(main.getAllByRole("link")).toHaveLength(2);
  expect(main.queryByRole("button")).toBeNull();
  expect(main.queryByRole("heading")).toBeNull();

  const projects = await nav("Projects");
  // Projekte führen auf ihre Seite, die Besetzung (ADR 0025), nach Name; das leere zählt die Zeile darunter, sie führt
  // zum Start mit den Chips „Leer“. Archiviertes steht nicht da.
  await projects.findByRole("link", { name: "1 empty project" });
  expect(projects.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual(
    [
      ["Moon Base", "/p/moon-base"],
      ["Space Boys", "/p/space-boys"],
      ["1 empty project", "/"],
    ],
  );
  // Der volle Name steht auch als `title` da, falls die Breite ihn kürzt; die Kiste ist Schmuck.
  expect(projects.getByText("Moon Base").getAttribute("title")).toBe("Moon Base");
  expect(projects.getByRole("link", { name: "Moon Base" }).getAttribute("data-crate")).toBe(
    "amber",
  );

  // Die Gruppe „Agents“ gibt es nicht mehr (ADR 0029); die Agenten stehen in der Verwaltung.
  expect(screen.queryByRole("navigation", { name: "Agents" })).toBeNull();
}, 30_000);

test("ohne Fragen steht kein Zähler am Start", async () => {
  fakeServer({ loggedIn: true, inbox: { me: [], agents: [inboxEntry("space-boys", "Door")] } });
  renderApp("/bibliothek");

  const main = await nav("Main");
  expect(await main.findByRole("link", { name: "Start" })).toBeTruthy();
});

test("Zähler: „n new“ am Projekt, auch dreistellig; ohne leere Projekte keine Zeile dafür", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: STOCK,
    cast: {
      "space-boys": {
        items: Array.from({ length: 280 }, (_, i) =>
          castEntry("space-boys", `New ${i}`, { state: "new" }),
        ),
      },
    },
  });
  renderApp("/bibliothek");

  const projects = await nav("Projects");
  expect(await projects.findByRole("link", { name: "Space Boys, 280 new" })).toBeTruthy();
  expect(projects.getByRole("link", { name: "Moon Base" })).toBeTruthy();
  expect(projects.queryByRole("link", { name: /empty/ })).toBeNull();
});

test("markiert ist genau ein Eintrag: die Bibliothek oder das Projekt der Adresse", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: STOCK });
  const router = renderApp("/bibliothek?q=hull");

  const library = await screen.findByRole("link", { name: "Library" });
  const space = await screen.findByRole("link", { name: "Space Boys" });
  const marked = () => [library, space].map((link) => link.getAttribute("aria-current") === "page");

  // Suchbegriff, Filter und Ersteller ändern nichts daran, welche Ansicht gemeint ist.
  expect(marked()).toEqual([true, false]);
  router.history.push("/bibliothek?type=image");
  await waitFor(() => expect(marked()).toEqual([true, false]));
  router.history.push("/bibliothek?creator=comfy-bot");
  await waitFor(() => expect(marked()).toEqual([true, false]));

  router.history.push("/bibliothek?project=space-boys&type=image");
  await waitFor(() => expect(marked()).toEqual([false, true]));
  // In einem Projekt (seine Seite) bleibt es markiert, wie bisher.
  router.history.push("/p/space-boys");
  await waitFor(() => expect(marked()).toEqual([false, true]));
  // Anderswo ist nichts markiert.
  router.history.push("/account");
  await waitFor(() => expect(marked()).toEqual([false, false]));
});

test("ein leeres Projekt steht in der Seitenleiste, solange man auf seinen Seiten ist", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE, EMPTY], assets: STOCK });
  const router = renderApp("/p/empty-box");

  const projects = await nav("Projects");
  const empty = await projects.findByRole("link", { name: "Empty Box" });
  expect(empty.getAttribute("aria-current")).toBe("page");
  expect(projects.queryByRole("link", { name: /empty project/ })).toBeNull();

  router.history.push("/bibliothek");
  await projects.findByRole("link", { name: "1 empty project" });
  expect(projects.queryByRole("link", { name: "Empty Box" })).toBeNull();
});

test("`/` ist der Start, und die Seitenleiste markiert ihn; alte Adressen des Eingangs landen auch dort", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/");

  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(router.state.location.pathname).toBe("/");
  const main = await nav("Main");
  const marked = () =>
    ["Start", "Library"].map(
      (name) => main.getByRole("link", { name }).getAttribute("aria-current") === "page",
    );
  expect(marked()).toEqual([true, false]);

  router.history.push("/?side=agents&project=space-boys");
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  expect(marked()).toEqual([true, false]);
  router.history.push("/bibliothek");
  await waitFor(() => expect(marked()).toEqual([false, true]));
});

test("die alte Adresse /search leitet mit Suchbegriff und Filtern auf /bibliothek um", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/search?q=hull&type=image&tag=stil");

  await screen.findByRole("heading", { name: "Library", level: 1 });
  expect(router.state.location.pathname).toBe("/bibliothek");
  expect(router.state.location.search).toEqual({ q: "hull", type: "image", tag: "stil" });
});

test("Bibliothek mit Projekt (von der Projektseite verlinkt): Filter darin lassen es stehen, die Facette „Project“ hebt es auf", async () => {
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: [HULL, CABIN],
  });
  const router = renderApp("/p/space-boys");
  // Das Suchfeld der Projektseite springt mit ↵ in die Bibliothek, ohne Begriff nur mit dem Projektfilter.
  const field = await screen.findByRole("searchbox", { name: "Search the library in Space Boys" });
  fireEvent.submit(field);
  await waitFor(() => expect(cards()).toEqual(["Hull"]));
  expect(router.state.location.pathname).toBe("/bibliothek");
  expect(router.state.location.search).toEqual({ project: "space-boys" });
  expect(searches(calls).at(-1)?.query.get("project")).toBe("space-boys");
  // Der Eintrag des Projekts in der Seitenleiste bleibt markiert.
  expect(
    (await nav("Projects")).getByRole("link", { name: /^Space Boys/ }).getAttribute("aria-current"),
  ).toBe("page");

  // Ein Filter in der Bibliothek lässt das Projekt stehen.
  await libraryFilters();
  type("Tag", "stil");
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "space-boys", tag: "stil" }),
  );

  // Die Facette nennt das Projekt und hebt es auf („All projects“), ohne den Filter anzutasten.
  expect((screen.getByLabelText("Project") as HTMLSelectElement).value).toBe("space-boys");
  type("Project", "");
  await waitFor(() => expect(router.state.location.search).toEqual({ tag: "stil" }));
  expect((screen.getByLabelText("Project") as HTMLSelectElement).value).toBe("");
});

test("⌘K führt von jeder Seite zur Bibliothek und fokussiert das Suchfeld", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/account");
  await screen.findByRole("heading", { name: "Change password" });

  fireEvent.keyDown(document.body, { key: "k", metaKey: true });

  await waitFor(() => expect(router.state.location.pathname).toBe("/bibliothek"));
  const field = await screen.findByRole("searchbox", { name: "Search text" });
  await waitFor(() => expect(document.activeElement).toBe(field));
});

test("Strg+K gilt ebenso; in der Bibliothek holt es den Fokus zurück und lässt die Adresse stehen", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/bibliothek?q=hull");
  const field = (await screen.findByRole("searchbox", { name: "Search text" })) as HTMLInputElement;
  expect(document.activeElement).not.toBe(field);

  const event = new KeyboardEvent("keydown", {
    key: "k",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(event);

  // Der Browser soll mit Strg+K nichts Eigenes tun (Firefox und Chrome fokussieren damit die Adressleiste).
  expect(event.defaultPrevented).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(field.value).toBe("hull");
  expect(router.state.location.search).toEqual({ q: "hull" });
  // Seitenleiste und Suchfeld nennen das Kürzel gleich, wie die Plattform es schreibt (jsdom ist kein Mac).
  expect(field.parentElement?.querySelector("kbd")?.textContent).toBe("Ctrl K");
  expect(screen.getByRole("navigation", { name: "Main" }).querySelector("kbd")?.textContent).toBe(
    "Ctrl K",
  );
});

test("K ohne Strg oder Meta, mit Alt oder Umschalt tut nichts", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/account");
  await screen.findByRole("heading", { name: "Change password" });

  for (const modifiers of [
    {},
    { altKey: true, ctrlKey: true },
    { shiftKey: true, metaKey: true },
  ]) {
    const event = new KeyboardEvent("keydown", {
      key: "k",
      bubbles: true,
      cancelable: true,
      ...modifiers,
    });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(router.state.location.pathname).toBe("/account");
});

test("⌘K gilt nicht in einem offenen Dialog: Die Seite dahinter bleibt, wo sie ist", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  const router = renderApp("/");
  fireEvent.click(await screen.findByRole("button", { name: "New project" }));
  const dialog = await screen.findByRole("dialog", { name: "New project" });

  const event = new KeyboardEvent("keydown", {
    key: "k",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  within(dialog).getByLabelText("Name").dispatchEvent(event);

  expect(event.defaultPrevented).toBe(false);
  expect(router.state.location.pathname).toBe("/");
});

test("Hell/Dunkel: der Schalter unten in der Seitenleiste setzt die Klasse und merkt sich die Wahl", async () => {
  fakeServer({ loggedIn: true });
  renderApp("/bibliothek");
  const toggle = await screen.findByRole("button", { name: "Toggle light/dark" });

  try {
    fireEvent.click(toggle);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("theme")).toBe("dark");
    fireEvent.click(toggle);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("theme")).toBe("light");
  } finally {
    document.documentElement.classList.remove("dark");
    localStorage.removeItem("theme");
  }
});

test("Sprache: die Seitenleiste folgt dem Umschalter", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: STOCK });
  renderApp("/bibliothek");

  try {
    fireEvent.click(await screen.findByRole("button", { name: "Auf Deutsch umschalten" }));
    const main = await nav("Hauptnavigation");
    expect(main.getByRole("link", { name: "Start" })).toBeTruthy();
    expect(main.getByRole("link", { name: "Bibliothek" })).toBeTruthy();
    const projects = await nav("Projekte");
    expect(await projects.findByRole("link", { name: "Space Boys" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Bibliothek", level: 1 })).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("Handy: Esc schließt die Schublade, aber erst ein offenes Menü darin", async () => {
  fakeServer({ loggedIn: true });
  renderApp("/bibliothek");
  const drawer = await screen.findByRole("button", { name: "Menu" });
  fireEvent.click(drawer);
  expect(drawer.getAttribute("aria-expanded")).toBe("true");

  // Das Benutzermenü liegt in der Schublade: Das erste Esc schließt nur das Menü.
  fireEvent.keyDown(await screen.findByRole("button", { name: "User menu" }), { key: "Enter" });
  fireEvent.keyDown(await screen.findByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(drawer.getAttribute("aria-expanded")).toBe("true");

  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(drawer.getAttribute("aria-expanded")).toBe("false");
});
