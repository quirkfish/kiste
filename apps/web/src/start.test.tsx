// The Start page (ADR 0029, section 2): project wall, “Empty”, “Archived”, “Questions for you” and “With agents”, and the
// redirects of the old addresses; plus the project page and the 404 page that leads back to Start.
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

const SPACE = project("moonbase", {
  name: "Moonbase",
  description: "Spaceships",
  color: "sky",
});
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });

type State = "waiting" | "new" | "in_game" | "needed" | "left_game" | "never";
/** A project's cast with this many entries per state. */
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

// The project page also has tabs (“Project views”): the sidebar is the “Projects” navigation.
const sidebar = () => within(screen.getByRole("navigation", { name: "Projects" }));
const mainNav = () => within(screen.getByRole("navigation", { name: "Main" }));
/** The page's main area; present only once the frame has rendered after sign-in and route chunks. */
const page = async () => within(await screen.findByRole("main"));
const dialog = () => within(screen.getByRole("dialog"));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const wall = async () => (await page()).findByRole("list", { name: "Projects" });
const tile = async (name: string) =>
  (await within(await wall()).findByRole("link", { name })).closest("li") as HTMLElement;
const card = (name: string) => within(screen.getByRole("region", { name: new RegExp(`^${name}`) }));

test("wall: one tile per active project with assets, most new first; empty ones as chips, archived ones collapsed", async () => {
  fakeServer({
    loggedIn: true,
    projects: [
      SPACE,
      project("moon", {
        name: "Moon",
        color: "amber",
        description: "**Craters** and [bases](https://example.com)",
      }),
      project("dust", { name: "Dust" }),
      // Only a waiting set without a target: a tile, no chip under “Empty”.
      project("waits", { name: "Waits" }),
      OLD,
    ],
    cast: {
      moonbase: castOf("moonbase", { new: 2, never: 5 }),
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
    ).toEqual(["Moon", "Moonbase", "Waits"]),
  );
  expect(screen.getByText(/9 new in 2 projects/)).toBeTruthy();

  // Tile: crate in the project color, description as plain text, legend, “Start pass” into the pass.
  const spaceTile = await tile("Moonbase");
  const space = within(spaceTile);
  expect(spaceTile.getAttribute("data-crate")).toBe("sky");
  expect(space.getByText("Spaceships")).toBeTruthy();
  expect(space.getByRole("link", { name: "Moonbase" }).getAttribute("href")).toBe("/p/moonbase");
  expect(space.getByRole("link", { name: /^Start pass/ }).getAttribute("href")).toBe(
    "/p/moonbase/pass",
  );
  // Without game sync: never in game counts as inventory, plus “no game sync”.
  expect(space.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "2 New",
    "5 Inventory",
    "no game sync",
  ]);
  const moon = within(await tile("Moon"));
  // Markdown as plain text (ADR 0029).
  expect(moon.getByText("Craters and bases")).toBeTruthy();
  expect(moon.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "7 New",
    "3 In game",
    "1 Needed",
  ]);
  // Nothing new: “Open” instead of “Start pass”.
  const waits = within(await tile("Waits"));
  expect(waits.getByRole("link", { name: "Open Waits" }).getAttribute("href")).toBe("/p/waits");
  expect(waits.queryByRole("link", { name: /^Start pass/ })).toBeNull();

  // Empty: chips linking to the project; “New project” for the global admin after them.
  const main = await page();
  const empty = within(main.getByRole("list", { name: "Empty" }));
  expect(empty.getByRole("link", { name: "Dust" }).getAttribute("href")).toBe("/p/dust");
  expect(empty.queryByRole("link", { name: "Waits" })).toBeNull();
  expect(main.getByRole("button", { name: "New project" })).toBeTruthy();

  // Archived: not on the wall and not in the sidebar, only in the collapsed section.
  expect(within(list).queryByText("Old Stuff")).toBeNull();
  expect(sidebar().queryByRole("link", { name: "Old Stuff" })).toBeNull();
  const archived = main.getByText("Archived (1)").closest("details") as HTMLDetailsElement;
  expect(archived.open).toBe(false);
  expect(within(archived).getByText("Old Stuff")).toBeTruthy();
});

test("the inventory strip: one cell per asset, from 400 assets on 400 by share, hidden from screen readers", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, project("big", { name: "Big" })],
    cast: {
      moonbase: castOf("moonbase", { new: 3, never: 4 }),
      big: castOf("big", { new: 1000, never: 600 }),
    },
  });
  renderApp("/");
  const strip = async (name: string) =>
    (await tile(name)).querySelector('[data-slot="inventory-strip"]') as HTMLElement;
  const space = await strip("Moonbase");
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

test("questions for you: grouped by project, title and reason, link to asset or set; With agents with project and reason", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, project("moon", { name: "Moon", color: "amber" })],
    inbox: {
      me: [
        inboxEntry("moonbase", "Anchor", { reasons: ["fix_reported", "mentioned"] }),
        inboxEntry("moon", "Crater run", { kind: "candidate_set", counts: { total: 3, kept: 0 } }),
        inboxEntry("moonbase", "Gate"),
      ],
      agents: [
        inboxEntry("moon", "Crater run 1", {
          kind: "candidate_set",
          reasons: ["outcome"],
          counts: { total: 2, kept: 0 },
        }),
        inboxEntry("moonbase", "Hull", { reasons: ["rejected"] }),
      ],
    },
  });
  renderApp("/");

  await screen.findByRole("region", { name: /^Questions for you/ });
  const questions = card("Questions for you");
  const space = within(await questions.findByRole("region", { name: "Moonbase" }));
  expect(space.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    // Whoever waits because of a comment lands on the asset page's “Comments” tab (ADR 0029).
    ["AnchorFixes your feedback · Mentions you", "/p/moonbase/a/anchor?tab=comments"],
    ["GateFixes your feedback", "/p/moonbase/a/gate?tab=comments"],
  ]);
  const moon = within(questions.getByRole("region", { name: "Moon" }));
  expect(moon.getByRole("link").getAttribute("href")).toBe("/p/moon/sets/crater-run");
  expect(moon.getByRole("link").textContent).toBe("Crater run3 candidates");
  // The count appears at the title and at Start in the sidebar.
  expect(await questions.findByRole("heading", { name: "Questions for you 3" })).toBeTruthy();
  expect(mainNav().getByRole("link", { name: "Start 3" })).toBeTruthy();

  const claude = card("With agents");
  const links = await claude.findAllByRole("link");
  expect(links.map((a) => a.getAttribute("href"))).toEqual([
    "/p/moon/sets/crater-run-1",
    "/p/moonbase/a/hull",
  ]);
  expect(links[0]?.textContent).toContain("Moon · None fits");
  expect(links[1]?.textContent).toContain("Moonbase · Rejected");
});

test("empty: “Nothing is waiting for you”; Start in the sidebar has no counter and is marked", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], inbox: { me: [], agents: [] } });
  renderApp("/");
  await screen.findByRole("region", { name: /^Questions for you/ });
  expect(await card("Questions for you").findByText("Nothing is waiting for you.")).toBeTruthy();
  expect(await card("With agents").findByText("Nothing is waiting for an agent.")).toBeTruthy();
  expect(mainNav().getByRole("link", { name: "Start" }).getAttribute("aria-current")).toBe("page");
});

test("more than 50 questions: the list loads the next page at the end of the card until all are there", async () => {
  const me = Array.from({ length: 120 }, (_, i) => inboxEntry("moonbase", `Asset ${i}`));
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

test("partial outage: if GET /inbox fails the wall still shows its projects; if GET /cast/counts fails the side column still shows its questions", async () => {
  const state = {
    loggedIn: true,
    projects: [SPACE],
    cast: { moonbase: castOf("moonbase", { new: 1 }) },
    inbox: { me: [inboxEntry("moonbase", "Anchor")], agents: [] },
    failing: ["GET /inbox"],
  };
  fakeServer(state);
  renderApp("/");
  expect(await tile("Moonbase")).toBeTruthy();
  const questions = card("Questions for you");
  const alert = await questions.findByRole("alert");
  expect(alert.textContent).toBe("Internal server errorTry again");
  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await questions.findByRole("link", { name: /^Anchor/ })).toBeTruthy();
  cleanup();

  fakeServer({ ...state, failing: ["GET /cast/counts"] });
  renderApp("/");
  await screen.findByRole("region", { name: /^Questions for you/ });
  expect(await card("Questions for you").findByRole("link", { name: /^Anchor/ })).toBeTruthy();
  const wallSection = within((await page()).getByRole("region", { name: "Projects" }));
  expect((await wallSection.findByRole("alert")).textContent).toBe(
    "Internal server errorTry again",
  );
  expect(wallSection.queryByRole("list", { name: "Projects" })).toBeNull();
}, 15_000); // the query's retry waits one second before giving up

test("search jumps to the library with ↵", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [] });
  const router = renderApp("/");
  const field = await screen.findByRole("searchbox", { name: "Search the library" });
  // The field sits in a search landmark (`<search>`; jsdom does not know its role yet).
  expect(field.closest("search")).not.toBeNull();
  fireEvent.change(field, { target: { value: "anchor rust" } });
  fireEvent.submit(field);
  await waitFor(() => expect(router.state.location.pathname).toBe("/library"));
  expect(router.state.location.search).toMatchObject({ q: "anchor rust" });
});

test.each([
  ["/projekte", "/"],
  ["/?side=agents", "/"],
  ["/?side=agents&project=moonbase&type=image", "/"],
  ["/?entry=moonbase%2Fanchor", "/p/moonbase/a/anchor"],
])("redirect: %s leads to %s", async (from, to) => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [hit("moonbase", "Anchor")] });
  const router = renderApp(from);
  await waitFor(() => expect(router.state.location.pathname).toBe(to));
  expect(router.state.location.search).toEqual({});
});

test.each([
  ["/bibliothek?q=hull", "/library", { q: "hull" }],
  ["/p/moonbase/durchgang?at=anchor", "/p/moonbase/pass", { at: "anchor" }],
])(
  "redirect: the former German URL %s leads to %s and keeps the search",
  async (from, to, search) => {
    fakeServer({ loggedIn: true, projects: [SPACE], assets: [hit("moonbase", "Anchor")] });
    const router = renderApp(from);
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
    expect(router.state.location.search).toMatchObject(search);
  },
);

test("redirect: ?entry= of a set leads via the asset address to the set's page", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [hit("moonbase", "Hull run", { kind: "candidate_set" })],
  });
  const router = renderApp("/?entry=moonbase%2Fhull-run");
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/moonbase/sets/hull-run"));
});

test("archived projects can be expanded and restored", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE, OLD] });
  renderApp("/");
  const main = await page();

  fireEvent.click(await main.findByText("Archived (1)"));
  fireEvent.click(main.getByRole("button", { name: "Restore Old Stuff" }));

  // Both without assets: the sidebar counts them under “n empty projects” (ADR 0029).
  await sidebar().findByRole("link", { name: "2 empty projects" });
  expect(calls.map((c) => c.route)).toContain("POST /projects/id-old-stuff/unarchive");
  // Nothing archived any more: the section disappears, the project is listed under “Empty” (it has no assets).
  await waitFor(() => expect(main.queryByText(/^Archived/)).toBeNull());
  const empty = within(main.getByRole("list", { name: "Empty" }));
  expect(empty.getByRole("link", { name: "Old Stuff" })).toBeTruthy();
});

test("create project: the slug follows the name until it is changed by hand", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [] });
  renderApp("/");

  fireEvent.click(await (await page()).findByRole("button", { name: "New project" }));
  await screen.findByRole("dialog", { name: "New project" });
  type("Name", "Salvage Tug Hull");
  expect((screen.getByLabelText("Slug") as HTMLInputElement).value).toBe("salvage-tug-hull");

  type("Slug", "hull");
  type("Name", "Salvage Tug Hull 2");
  expect((screen.getByLabelText("Slug") as HTMLInputElement).value).toBe("hull");

  type("Description", "The wreck");
  fireEvent.click(dialog().getByRole("button", { name: "Save" }));

  await closed();
  expect(calls.find((c) => c.route === "POST /projects")?.body).toEqual({
    name: "Salvage Tug Hull 2",
    slug: "hull",
    description: "The wreck",
  });
  // No assets yet: a chip under “Empty”, only counted in the sidebar (ADR 0029).
  const empty = within(await (await page()).findByRole("list", { name: "Empty" }));
  const link = await empty.findByRole("link", { name: "Salvage Tug Hull 2" });
  expect(link.getAttribute("href")).toBe("/p/hull");
  expect(sidebar().getByRole("link", { name: "1 empty project" }).getAttribute("href")).toBe("/");
});

test("taken slug: error message, the dialog stays open with the input", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  renderApp("/");

  fireEvent.click(await (await page()).findByRole("button", { name: "New project" }));
  await screen.findByRole("dialog");
  type("Name", "Moonbase");
  fireEvent.click(dialog().getByRole("button", { name: "Save" }));

  expect((await dialog().findByRole("alert")).textContent).toContain("already taken");
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Moonbase");

  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
});

test("empty states: no projects and only archived ones", async () => {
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

test("loading state as skeleton, then the wall", async () => {
  let release = () => {};
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { moonbase: castOf("moonbase", { new: 1 }) },
    projectsBlocked: new Promise((resolve) => {
      release = resolve;
    }),
  });
  renderApp("/");

  const wallSection = within(await (await page()).findByRole("region", { name: "Projects" }));
  expect(wallSection.getByRole("status", { name: "Loading …" })).toBeTruthy();
  expect(await sidebar().findByRole("status", { name: "Loading …" })).toBeTruthy(); // sidebar
  release();
  await screen.findByText("Spaceships");
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
});

test("error in the uniform API format, then try again", async () => {
  const state = {
    loggedIn: true,
    projects: [SPACE],
    cast: { moonbase: castOf("moonbase", { new: 1 }) },
    inbox: { me: [], agents: [] },
    failing: ["GET /projects"],
  };
  fakeServer(state);
  renderApp("/");

  const alerts = await screen.findAllByRole("alert");
  expect(alerts.map((a) => a.textContent)).toEqual([
    "Internal server errorTry again", // wall
    "Internal server errorTry again", // sidebar
  ]);

  state.failing = [];
  fireEvent.click(within(alerts[0] as HTMLElement).getByRole("button", { name: "Try again" }));
  await screen.findByText("Spaceships");
  expect(screen.queryByRole("alert")).toBeNull();
});

/** How a background refetch fails: the server answers 500, or it is unreachable. */
const FAILURES = [
  ["500", "failing"],
  ["network error", "offline"],
] as const;

test.each(FAILURES)(
  "if only the refetch fails, wall and sidebar keep their projects (%s)",
  async (_kind, how) => {
    const failures = { failing: [] as string[], offline: [] as string[] };
    fakeServer({
      loggedIn: true,
      projects: [SPACE],
      cast: { moonbase: castOf("moonbase", { new: 1 }) },
      ...failures,
    });
    const router = renderApp("/");
    const main = await page();
    await main.findByText("Spaceships");
    await sidebar().findByRole("link", { name: /^Moonbase/ });

    failures[how].push("GET /projects");
    const queryClient = router.options.context.queryClient;
    await refetchOnce(queryClient);

    const state = queryClient.getQueryState(projectsQuery.queryKey);
    expect([state?.status, state?.data !== undefined]).toEqual(["error", true]); // failed, data still there
    expect(screen.queryByRole("alert")).toBeNull();
    expect(main.getByText("Spaceships")).toBeTruthy();
    expect(sidebar().getByRole("link", { name: /^Moonbase/ })).toBeTruthy();
  },
);

test.each(FAILURES)(
  "if only the refetch fails, the project page keeps name and description (%s)",
  async (_kind, how) => {
    const failures = { failing: [] as string[], offline: [] as string[] };
    fakeServer({ loggedIn: true, projects: [SPACE], assets: [], ...failures });
    const router = renderApp("/p/moonbase");
    await screen.findByRole("heading", { name: "Moonbase", level: 1 });

    failures[how].push("GET /projects/moonbase");
    const queryClient = router.options.context.queryClient;
    await refetchOnce(queryClient);

    const state = queryClient.getQueryState(projectQuery("moonbase").queryKey);
    expect([state?.status, state?.data !== undefined]).toEqual(["error", true]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("heading", { name: "Moonbase", level: 1 })).toBeTruthy();
    expect(screen.getByText("Spaceships")).toBeTruthy();
  },
);

test("project page without data: error display instead of the page, then try again", async () => {
  const state = {
    loggedIn: true,
    projects: [SPACE],
    assets: [],
    failing: ["GET /projects/moonbase"],
  };
  fakeServer(state);
  renderApp("/p/moonbase");

  const alert = await (await page()).findByRole("alert");
  expect(alert.textContent).toBe("Internal server errorTry again");
  expect(screen.queryByRole("heading", { name: "Moonbase", level: 1 })).toBeNull();

  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Moonbase", level: 1 });
  expect(screen.queryByRole("alert")).toBeNull();
}, 15_000); // the query's retry waits one second before giving up

test("project page by address: name, description, sidebar entry marked", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  const router = renderApp("/p/moonbase");

  expect(await screen.findByRole("heading", { name: "Moonbase" })).toBeTruthy();
  expect(screen.getByText("Spaceships")).toBeTruthy();
  const link = await sidebar().findByRole("link", { name: "Moonbase" });
  expect(link.getAttribute("aria-current")).toBe("page");
  expect(router.state.location.pathname).toBe("/p/moonbase");
});

test("an archived project is reachable by its address and marked as such", async () => {
  fakeServer({ loggedIn: true, projects: [OLD] });
  renderApp("/p/old-stuff");

  await screen.findByRole("heading", { name: "Old Stuff" });
  expect((await page()).getByText("Archived")).toBeTruthy();
});

test("unknown project: 404 page inside the app frame, without retries", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE] });
  renderApp("/p/does-not-exist");

  await screen.findByRole("heading", { name: "Page not found" });
  expect(await sidebar().findByRole("link", { name: "1 empty project" })).toBeTruthy();
  expect(calls.filter((c) => c.route === "GET /projects/does-not-exist").length).toBe(1);
});

test("unknown address: 404 page with a way back to Start", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE] });
  const router = renderApp("/does/not/exist");

  await screen.findByRole("heading", { name: "Page not found" });
  fireEvent.click(screen.getByRole("link", { name: "Back to Start" }));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(router.state.location.pathname).toBe("/");
});

test("unknown address without sign-in leads to the login with a redirect back", async () => {
  fakeServer({ loggedIn: false });
  const router = renderApp("/does/not/exist");

  await screen.findByRole("heading", { name: "Sign in" });
  expect(router.state.location.search).toEqual({ redirect: "/does/not/exist" });
});

test("phone: the menu opens the sidebar, a project closes it again", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    cast: { moonbase: castOf("moonbase", { never: 1 }) },
  });
  const router = renderApp("/");

  const menu = await screen.findByRole("button", { name: "Menu" });
  expect(menu.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(menu);
  expect(menu.getAttribute("aria-expanded")).toBe("true");

  fireEvent.click(await sidebar().findByRole("link", { name: "Moonbase" }));
  await screen.findByRole("heading", { name: "Moonbase", level: 1 });
  expect(router.state.location.pathname).toBe("/p/moonbase");
  expect(menu.getAttribute("aria-expanded")).toBe("false");
});

test("the UI can be switched to German", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, OLD],
    cast: { moonbase: castOf("moonbase", { new: 2 }) },
  });
  renderApp("/");

  try {
    fireEvent.click(await screen.findByRole("button", { name: "DE: Auf Deutsch umschalten" }));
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

// Roles (F-72, ADR 0016): only global admins create projects; only the project admin of the respective project and
// global admins restore them (edit and archive: project settings, `project-settings.test.tsx`). The server checks
// anyway; this is about what the UI offers.

/** Who sees what on Start: “New project”, and “Restore” on an archived project. */
const BY_ROLE = [
  { who: "global admin", isAdmin: true, role: "viewer", create: true, manage: true },
  { who: "project_admin", isAdmin: false, role: "project_admin", create: false, manage: true },
  { who: "editor", isAdmin: false, role: "editor", create: false, manage: false },
  { who: "commenter", isAdmin: false, role: "commenter", create: false, manage: false },
  { who: "viewer", isAdmin: false, role: "viewer", create: false, manage: false },
] as const;

test("the table covers every project role", () => {
  expect(BY_ROLE.filter((r) => !r.isAdmin).map((r) => r.role)).toEqual([...ROLES].reverse());
});

test("an archived project is deleted from the list after one plain confirmation; the list stays", async () => {
  const OTHER = project("older", { name: "Older", archivedAt: "2026-01-01T00:00:00.000Z" });
  const calls = fakeServer({ loggedIn: true, projects: [SPACE, OLD, OTHER] });
  const router = renderApp("/");
  const main = await page();

  fireEvent.click(await main.findByText("Archived (2)"));
  fireEvent.click(main.getByRole("button", { name: "Delete Old Stuff" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Delete project “Old Stuff”?" }));
  // The summary from the preview, no text input.
  expect((await dialog.findByText(/0 assets/)).textContent).toBe(
    "0 assets · 1 member loses access",
  );
  expect(dialog.queryByRole("textbox")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Delete" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await main.findByText("Archived (1)");
  expect(main.queryByText("Old Stuff")).toBeNull();
  expect(main.getByText("Older")).toBeTruthy();
  const deleted = calls.find((c) => c.route === "DELETE /projects/id-old-stuff");
  expect(deleted?.body).toEqual({ confirm: "old-stuff" });
  expect(router.state.location.pathname).toBe("/");
});

test.each(BY_ROLE)(
  "$who: “New project” $create, restore and delete $manage",
  async ({ isAdmin, role, create, manage }) => {
    fakeServer({
      loggedIn: true,
      me: { isAdmin },
      projects: [
        project("moonbase", { name: "Moonbase", role }),
        project("old", { name: "Old", role, archivedAt: "2026-01-02T00:00:00.000Z" }),
      ],
    });
    renderApp("/");
    await roleLoaded("Moonbase");
    const main = await page();
    await main.findByRole("link", { name: "Moonbase" });
    fireEvent.click(main.getByText("Archived (1)"));

    expect(main.queryByRole("button", { name: "New project" }) !== null).toBe(create);
    expect(main.queryByRole("button", { name: "Restore Old" }) !== null).toBe(manage);
    expect(main.queryByRole("button", { name: "Delete Old" }) !== null).toBe(manage);
  },
);

test("project admin of A and editor in B: “Restore” only on A", async () => {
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
  expect(main.getByRole("button", { name: "Delete Alpha" })).toBeTruthy();
  expect(main.queryByRole("button", { name: "Delete Beta" })).toBeNull();
  expect(main.getByText("Beta")).toBeTruthy();
  expect(main.queryByRole("button", { name: "New project" })).toBeNull();
});

test("viewer: “View · n” instead of “Start pass · n” on the tile (in the pass they can only browse); commenters give verdicts", async () => {
  fakeServer({
    loggedIn: true,
    me: { isAdmin: false },
    projects: [
      project("moonbase", { name: "Moonbase", role: "viewer" }),
      project("moon", { name: "Moon", role: "commenter" }),
    ],
    cast: {
      moonbase: castOf("moonbase", { new: 2 }),
      moon: castOf("moon", { new: 1 }),
    },
  });
  renderApp("/");
  await roleLoaded("Moon");
  const space = within(await tile("Moonbase"));
  const view = await space.findByRole("link", { name: "View, 2 new" });
  expect(view.getAttribute("href")).toBe("/p/moonbase/pass");
  expect(space.queryByRole("link", { name: /^Start pass/ })).toBeNull();
  expect(within(await tile("Moon")).getByRole("link", { name: "Start pass, 1 new" })).toBeTruthy();
});

test("the counts keep Start fresh: when they change (an agent delivered), the lists are stale", async () => {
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
    // The first state is nothing new; neither is the same state again.
    await refresh();
    expect(stale()).toBe(false);

    counts.me = 2;
    await refresh();
    expect(stale()).toBe(true);
    // Start polls by itself while the page is open (every minute).
    expect(inboxCountsQuery.refetchInterval).toBe(60_000);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("while a list is already loading, a change of the counts does not trigger a second fetch", async () => {
  // One's own change invalidates list and counts at once; both load, and the list needs no second fetch.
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
    // Start shows the list and refetches it in the background (only an observed list with data is cancelled by the
    // second `invalidateQueries` and starts over).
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

test("questions for you: a set being decided right now (held) is no longer listed; “Undo” brings it back", async () => {
  const run = inboxEntry("moonbase", "Anchor run", { kind: "candidate_set" });
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    inbox: { me: [run, inboxEntry("moonbase", "Gate")], agents: [] },
  });
  renderApp("/");
  const questions = within(await screen.findByRole("region", { name: /^Questions for you/ }));
  // One candidate, hence the singular.
  expect((await questions.findByRole("link", { name: /^Anchor run/ })).textContent).toBe(
    "Anchor run1 candidate",
  );

  let held: ReturnType<typeof holdAction> | undefined;
  act(() => {
    held = holdAction({
      kind: "take",
      target: {
        kind: "set",
        id: run.assetId,
        projectSlug: "moonbase",
        slug: run.slug,
        name: run.name,
      },
      number: 1,
      body: { kind: "picked", number: 1, makeCurrent: true },
      from: "/",
    });
  });
  await waitFor(() => expect(questions.queryByRole("link", { name: /^Anchor run/ })).toBeNull());
  expect(questions.getByRole("link", { name: /^Gate/ })).toBeTruthy();

  act(() => {
    if (held) heldActions.undo(held.id);
  });
  expect(await questions.findByRole("link", { name: /^Anchor run/ })).toBeTruthy();
});

test("if loading a page fails, it stays at one request, the card names the error and “Try again” loads", async () => {
  const me = Array.from({ length: 60 }, (_, i) => inboxEntry("moonbase", `Asset ${i}`));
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
  // After that nothing polls by itself (the query retries once before failing), even while the end of the list stays
  // in view: otherwise the observer would fire again immediately, without end.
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
