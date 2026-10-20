import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { fakeServer, hit, project, renderApp, type } from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const MOON = project("moon-base", { name: "Moon Base" });
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });
// `GET /users` liefert Menschen und Agenten nach Handle sortiert.
const BLENDER = { id: "u-blender", handle: "blender", name: "Blender", kind: "agent" } as const;
const COMFY = { id: "u-comfy", handle: "comfy-bot", name: "ComfyUI", kind: "agent" } as const;
const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;

const HULL = hit("space-boys", "Hull");
const CABIN = hit("moon-base", "Cabin");

afterEach(cleanup);

const nav = async (name: string) => within(await screen.findByRole("navigation", { name }));
/** Namen der Karten in der Reihenfolge der Liste (siehe `assets.test.tsx`). */
const cards = () => [...document.querySelectorAll("main h2")].map((heading) => heading.textContent);
const searches = (calls: { route: string; query: URLSearchParams }[]) =>
  calls.filter((c) => c.route === "GET /search");

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden.
test("Seitenleiste: Bibliothek, aktive Projekte mit „Manage“ und nur die Agenten; die Werkstatt fehlt noch", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON, OLD],
    users: [BLENDER, COMFY, RAINER],
  });
  renderApp("/bibliothek");

  const library = await nav("Main");
  expect(library.getByRole("heading", { name: "Library" })).toBeTruthy();
  expect(library.getByRole("link", { name: "All assets" }).getAttribute("href")).toBe(
    "/bibliothek",
  );
  expect(library.getByRole("button", { name: "Search" })).toBeTruthy();
  // Was noch nicht gebaut ist (M4.5-03), erscheint nicht: weder Gruppe noch Einträge.
  for (const text of ["Workshop", "Inbox", "Waiting for agents"]) {
    expect(screen.queryByText(text)).toBeNull();
  }

  const projects = await nav("Projects");
  const link = (name: string) => projects.getByRole("link", { name }).getAttribute("href");
  await projects.findByRole("link", { name: "Space Boys" });
  expect(link("Moon Base")).toBe("/bibliothek?project=moon-base");
  expect(link("Space Boys")).toBe("/bibliothek?project=space-boys");
  expect(projects.queryByRole("link", { name: "Old Stuff" })).toBeNull();
  expect(link("Manage")).toBe("/projekte");
  expect(projects.getAllByRole("link")).toHaveLength(3);

  const agents = await nav("Agents");
  const agentLinks = await agents.findAllByRole("link");
  expect(agentLinks.map((a) => a.getAttribute("href"))).toEqual([
    "/bibliothek?creator=blender",
    "/bibliothek?creator=comfy-bot",
  ]);
  expect(agents.getByRole("link", { name: "ComfyUI" })).toBeTruthy();
  expect(agents.queryByRole("link", { name: "Rainer" })).toBeNull();
}, 30_000);

test("ohne Agenten gibt es den Abschnitt „Agents“ nicht", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], users: [RAINER] });
  renderApp("/bibliothek");

  await (await nav("Projects")).findByRole("link", { name: "Space Boys" });
  await waitFor(() => expect(screen.queryByRole("status", { name: "Loading …" })).toBeNull());
  expect(screen.queryByRole("navigation", { name: "Agents" })).toBeNull();
});

test("Agenten: Ladefehler zeigen sich im Abschnitt, „Try again“ lädt sie", async () => {
  const state = { loggedIn: true, users: [COMFY], failing: ["GET /users"] };
  fakeServer(state);
  renderApp("/bibliothek");

  const agents = await nav("Agents");
  const alert = await agents.findByRole("alert");
  expect(alert.textContent).toBe("Internal server errorTry again");

  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await agents.findByRole("link", { name: "ComfyUI" });
  expect(screen.queryByRole("alert")).toBeNull();
}, 15_000); // das Wiederholen der Abfrage wartet eine Sekunde, ehe sie aufgibt

test("markiert ist genau ein Eintrag: Alle Assets, das Projekt oder der Agent der Adresse", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], users: [COMFY] });
  const router = renderApp("/bibliothek?q=hull");

  const all = await screen.findByRole("link", { name: "All assets" });
  const space = await screen.findByRole("link", { name: "Space Boys" });
  const comfy = await screen.findByRole("link", { name: "ComfyUI" });
  const marked = () =>
    [all, space, comfy].map((link) => link.getAttribute("aria-current") === "page");

  // Suchbegriff und Filter ändern nichts daran, welche Ansicht gemeint ist.
  expect(marked()).toEqual([true, false, false]);
  router.history.push("/bibliothek?type=image");
  await waitFor(() => expect(marked()).toEqual([true, false, false]));

  router.history.push("/bibliothek?project=space-boys&type=image");
  await waitFor(() => expect(marked()).toEqual([false, true, false]));
  router.history.push("/bibliothek?creator=comfy-bot");
  await waitFor(() => expect(marked()).toEqual([false, false, true]));
  // In einem Projekt (seine Seite) bleibt es markiert, wie bisher.
  router.history.push("/p/space-boys");
  await waitFor(() => expect(marked()).toEqual([false, true, false]));
  // Anderswo ist nichts markiert; „Manage“ markiert sich selbst.
  router.history.push("/projekte");
  await waitFor(() => expect(marked()).toEqual([false, false, false]));
  const manage = await screen.findByRole("link", { name: "Manage" });
  expect(manage.getAttribute("aria-current")).toBe("page");
});

test("`/` führt zur Bibliothek", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/");

  await screen.findByRole("heading", { name: "Library", level: 1 });
  expect(router.state.location.pathname).toBe("/bibliothek");
});

test("die alte Adresse /search leitet mit Suchbegriff und Filtern auf /bibliothek um", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/search?q=hull&type=image&tag=stil");

  await screen.findByRole("heading", { name: "Library", level: 1 });
  expect(router.state.location.pathname).toBe("/bibliothek");
  expect(router.state.location.search).toEqual({ q: "hull", type: "image", tag: "stil" });
});

test("Projekt in der Seitenleiste filtert die Bibliothek; Filter darin und der Hinweis lassen es stehen bzw. heben es auf", async () => {
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: [HULL, CABIN],
  });
  const router = renderApp("/bibliothek");
  await waitFor(() => expect(cards()).toEqual(["Hull", "Cabin"]));
  expect(screen.queryByRole("button", { name: /^Project:/ })).toBeNull();

  // Die Karten tragen den Projektnamen als Link; gemeint ist der Eintrag der Seitenleiste.
  fireEvent.click(await (await nav("Projects")).findByRole("link", { name: "Space Boys" }));
  await waitFor(() => expect(cards()).toEqual(["Hull"]));
  expect(router.state.location.pathname).toBe("/bibliothek");
  expect(router.state.location.search).toEqual({ project: "space-boys" });
  expect(searches(calls).at(-1)?.query.get("project")).toBe("space-boys");

  // Ein Filter in der Bibliothek lässt das Projekt stehen.
  type("Tag", "stil");
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "space-boys", tag: "stil" }),
  );

  // Der Hinweis nennt das Projekt und hebt es auf, ohne den Filter anzutasten.
  const hint = screen.getByRole("button", { name: "Project: Space Boys" });
  fireEvent.click(hint);
  await waitFor(() => expect(router.state.location.search).toEqual({ tag: "stil" }));
  expect(screen.queryByRole("button", { name: /^Project:/ })).toBeNull();
});

test("⌘K führt von jeder Seite zur Bibliothek und fokussiert das Suchfeld", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/password");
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
});

test("K ohne Strg oder Meta, mit Alt oder Umschalt tut nichts", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/password");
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
  expect(router.state.location.pathname).toBe("/password");
});

test("⌘K gilt nicht in einem offenen Dialog: Die Seite dahinter bleibt, wo sie ist", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  const router = renderApp("/projekte");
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
  expect(router.state.location.pathname).toBe("/projekte");
});

test("der Eintrag „Search“ in der Seitenleiste tut dasselbe wie ⌘K", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/password");

  fireEvent.click(await (await nav("Main")).findByRole("button", { name: "Search" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/bibliothek"));
  const field = await screen.findByRole("searchbox", { name: "Search text" });
  await waitFor(() => expect(document.activeElement).toBe(field));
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
  fakeServer({ loggedIn: true, projects: [SPACE], users: [COMFY] });
  renderApp("/bibliothek");

  try {
    fireEvent.click(await screen.findByRole("button", { name: "Auf Deutsch umschalten" }));
    const library = await nav("Hauptnavigation");
    expect(library.getByRole("heading", { name: "Bibliothek" })).toBeTruthy();
    expect(library.getByRole("link", { name: "Alle Assets" })).toBeTruthy();
    expect(library.getByRole("button", { name: "Suche" })).toBeTruthy();
    const projects = await nav("Projekte");
    expect(await projects.findByRole("link", { name: "Verwalten" })).toBeTruthy();
    expect(await nav("Agenten")).toBeTruthy();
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
