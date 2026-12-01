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

const SPACE = project("moonbase", { name: "Moonbase" });
const MOON = project("asteroid-belt", { name: "Asteroid Belt" });
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });
const EMPTY = project("empty-box", { name: "Empty Box" });
// `GET /users` returns humans and agents sorted by handle.
const BLENDER = { id: "u-blender", handle: "blender", name: "Blender", kind: "agent" } as const;
const COMFY = { id: "u-comfy", handle: "comfy-bot", name: "ComfyUI", kind: "agent" } as const;
const ALEX = { id: "u1", handle: "alex", name: "Alex", kind: "human" } as const;

const HULL = hit("moonbase", "Hull");
const CABIN = hit("asteroid-belt", "Cabin");
/** One decided asset each: the projects are not empty and have nothing new (the sidebar shows “n new”). */
const STOCK = [
  hit("moonbase", "Anchor", { status: "approved" }),
  hit("asteroid-belt", "Dome", { status: "approved" }),
];

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const nav = async (name: string) => within(await screen.findByRole("navigation", { name }));
/** Card names in list order (see `assets.test.tsx`). */
const cards = hitNames;
const searches = (calls: { route: string; query: URLSearchParams }[]) =>
  calls.filter((c) => c.route === "GET /search");

// The file's first test loads the route chunks cold; on a slow runner that takes several seconds.
test("sidebar: Start with the count of questions, Library, the projects with assets by name, the empty ones counted", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON, OLD, EMPTY],
    assets: STOCK,
    users: [BLENDER, COMFY, ALEX],
    inbox: {
      me: [inboxEntry("moonbase", "Hull"), inboxEntry("asteroid-belt", "Cabin")],
      agents: [inboxEntry("moonbase", "Door")],
    },
  });
  renderApp("/bibliothek");

  const main = await nav("Main");
  // Start with the number of “Questions for you” (ADR 0029); “With Claude” has no count and no entry.
  const start = await main.findByRole("link", { name: "Start 2" });
  expect(start.getAttribute("href")).toBe("/");
  // On the library it is not the current view.
  expect(start.getAttribute("aria-current")).toBeNull();
  // The library is one entry; “Search”, “All assets” and the groups “Workshop” and “Library” no longer exist.
  const library = main.getByRole("link", { name: "Library" });
  expect(library.getAttribute("href")).toBe("/bibliothek");
  expect(library.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
  expect(main.getAllByRole("link")).toHaveLength(2);
  expect(main.queryByRole("button")).toBeNull();
  expect(main.queryByRole("heading")).toBeNull();

  const projects = await nav("Projects");
  // Projects link to their page, the cast (ADR 0025), by name; the line below counts the empty one and leads to Start
  // with the “Empty” chips. Archived projects are not listed.
  await projects.findByRole("link", { name: "1 empty project" });
  expect(projects.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual(
    [
      ["Asteroid Belt", "/p/asteroid-belt"],
      ["Moonbase", "/p/moonbase"],
      ["1 empty project", "/"],
    ],
  );
  // The full name is also the `title` in case the width shortens it; the crate is decoration.
  expect(projects.getByText("Asteroid Belt").getAttribute("title")).toBe("Asteroid Belt");
  expect(projects.getByRole("link", { name: "Asteroid Belt" }).getAttribute("data-crate")).toBe(
    "amber",
  );

  // The “Agents” group no longer exists (ADR 0029); the agents are in the admin area.
  expect(screen.queryByRole("navigation", { name: "Agents" })).toBeNull();
}, 30_000);

test("without questions there is no count on Start", async () => {
  fakeServer({ loggedIn: true, inbox: { me: [], agents: [inboxEntry("moonbase", "Door")] } });
  renderApp("/bibliothek");

  const main = await nav("Main");
  expect(await main.findByRole("link", { name: "Start" })).toBeTruthy();
});

test("counts: “n new” on the project, also with three digits; without empty projects no line for them", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: STOCK,
    cast: {
      moonbase: {
        items: Array.from({ length: 280 }, (_, i) =>
          castEntry("moonbase", `New ${i}`, { state: "new" }),
        ),
      },
    },
  });
  renderApp("/bibliothek");

  const projects = await nav("Projects");
  expect(await projects.findByRole("link", { name: "Moonbase, 280 new" })).toBeTruthy();
  expect(projects.getByRole("link", { name: "Asteroid Belt" })).toBeTruthy();
  expect(projects.queryByRole("link", { name: /empty/ })).toBeNull();
});

test("exactly one entry is marked: the library or the project of the address", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: STOCK });
  const router = renderApp("/bibliothek?q=hull");

  const library = await screen.findByRole("link", { name: "Library" });
  const space = await screen.findByRole("link", { name: "Moonbase" });
  const marked = () => [library, space].map((link) => link.getAttribute("aria-current") === "page");

  // Search term, filters and creator do not change which view is meant.
  expect(marked()).toEqual([true, false]);
  router.history.push("/bibliothek?type=image");
  await waitFor(() => expect(marked()).toEqual([true, false]));
  router.history.push("/bibliothek?creator=comfy-bot");
  await waitFor(() => expect(marked()).toEqual([true, false]));

  router.history.push("/bibliothek?project=moonbase&type=image");
  await waitFor(() => expect(marked()).toEqual([false, true]));
  // Within a project (its page) it stays marked.
  router.history.push("/p/moonbase");
  await waitFor(() => expect(marked()).toEqual([false, true]));
  // Elsewhere nothing is marked.
  router.history.push("/account");
  await waitFor(() => expect(marked()).toEqual([false, false]));
});

test("an empty project is listed in the sidebar while you are on its pages", async () => {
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

test("`/` is Start, and the sidebar marks it; old inbox addresses also land there", async () => {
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

  router.history.push("/?side=agents&project=moonbase");
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  expect(marked()).toEqual([true, false]);
  router.history.push("/bibliothek");
  await waitFor(() => expect(marked()).toEqual([false, true]));
});

test("the old address /search redirects to /bibliothek with search term and filters", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/search?q=hull&type=image&tag=style");

  await screen.findByRole("heading", { name: "Library", level: 1 });
  expect(router.state.location.pathname).toBe("/bibliothek");
  expect(router.state.location.search).toEqual({ q: "hull", type: "image", tag: "style" });
});

test("library with a project (linked from the project page): filters keep it, the “Project” facet clears it", async () => {
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: [HULL, CABIN],
  });
  const router = renderApp("/p/moonbase");
  // The project page's search field jumps to the library with ↵; without a term, only with the project filter.
  const field = await screen.findByRole("searchbox", { name: "Search the library in Moonbase" });
  fireEvent.submit(field);
  await waitFor(() => expect(cards()).toEqual(["Hull"]));
  expect(router.state.location.pathname).toBe("/bibliothek");
  expect(router.state.location.search).toEqual({ project: "moonbase" });
  expect(searches(calls).at(-1)?.query.get("project")).toBe("moonbase");
  // The project's sidebar entry stays marked.
  expect(
    (await nav("Projects")).getByRole("link", { name: /^Moonbase/ }).getAttribute("aria-current"),
  ).toBe("page");

  // A filter in the library keeps the project.
  await libraryFilters();
  type("Tag", "style");
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "moonbase", tag: "style" }),
  );

  // The facet names the project and clears it (“All projects”) without touching the filter.
  expect((screen.getByLabelText("Project") as HTMLSelectElement).value).toBe("moonbase");
  type("Project", "");
  await waitFor(() => expect(router.state.location.search).toEqual({ tag: "style" }));
  expect((screen.getByLabelText("Project") as HTMLSelectElement).value).toBe("");
});

test("⌘K leads from any page to the library and focuses the search field", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/account");
  await screen.findByRole("heading", { name: "Change password" });

  fireEvent.keyDown(document.body, { key: "k", metaKey: true });

  await waitFor(() => expect(router.state.location.pathname).toBe("/bibliothek"));
  const field = await screen.findByRole("searchbox", { name: "Search text" });
  await waitFor(() => expect(document.activeElement).toBe(field));
});

test("Ctrl+K works too; in the library it brings the focus back and keeps the address", async () => {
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

  // The browser must not do its own thing on Ctrl+K (Firefox and Chrome focus the address bar).
  expect(event.defaultPrevented).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(field.value).toBe("hull");
  expect(router.state.location.search).toEqual({ q: "hull" });
  // Sidebar and search field show the shortcut the same way, as the platform writes it (jsdom is not a Mac).
  expect(field.parentElement?.querySelector("kbd")?.textContent).toBe("Ctrl K");
  expect(screen.getByRole("navigation", { name: "Main" }).querySelector("kbd")?.textContent).toBe(
    "Ctrl K",
  );
});

test("K without Ctrl or Meta, or with Alt or Shift, does nothing", async () => {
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

test("⌘K does not apply in an open dialog: the page behind it stays where it is", async () => {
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

test("light/dark: the toggle at the bottom of the sidebar sets the class and remembers the choice", async () => {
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

test("language: the sidebar follows the switch", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: STOCK });
  renderApp("/bibliothek");

  // The German names match de.json.
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Auf Deutsch umschalten" }));
    const main = await nav("Hauptnavigation");
    expect(main.getByRole("link", { name: "Start" })).toBeTruthy();
    expect(main.getByRole("link", { name: "Bibliothek" })).toBeTruthy();
    const projects = await nav("Projekte");
    expect(await projects.findByRole("link", { name: "Moonbase" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Bibliothek", level: 1 })).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("phone: Esc closes the drawer, but an open menu inside it first", async () => {
  fakeServer({ loggedIn: true });
  renderApp("/bibliothek");
  const drawer = await screen.findByRole("button", { name: "Menu" });
  fireEvent.click(drawer);
  expect(drawer.getAttribute("aria-expanded")).toBe("true");

  // The user menu is in the drawer: the first Esc closes only the menu.
  fireEvent.keyDown(await screen.findByRole("button", { name: "User menu" }), { key: "Enter" });
  fireEvent.keyDown(await screen.findByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(drawer.getAttribute("aria-expanded")).toBe("true");

  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(drawer.getAttribute("aria-expanded")).toBe("false");
});
