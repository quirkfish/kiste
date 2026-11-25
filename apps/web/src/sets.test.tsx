import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { SetPick } from "./components/sets/set-pick";
import {
  type Call,
  candidate,
  type FakeState,
  fakeServer,
  hit,
  hitNames,
  hitRow,
  project,
  renderApp,
  THUMB,
  version,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const MOON = project("moon-base", { name: "Moon Base" });
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;

/** Ein Set mit 5 Kandidaten, #4 ist behalten; #2 ist die Wahl (ADR 0020). */
const ANCHOR = hit("space-boys", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 5,
  thumbnailSha256: THUMB,
  creator: COMFY,
  counts: { total: 5, kept: 1 },
  pick: 2,
});
const ANCHOR_CANDIDATES = [
  candidate("set1", 1, { creator: COMFY, thumbnailSha256: "1".repeat(64) }),
  candidate("set1", 2, { thumbnailSha256: "2".repeat(64) }),
  candidate("set1", 3),
  candidate("set1", 4, {
    promoted: {
      versionId: "x",
      assetId: "a-x",
      ref: "space-boys/x",
      version: 1,
      by: null,
      at: "2026-10-19T12:00:00.000Z",
    },
  }),
  candidate("set1", 5, { thumbnailSha256: null }),
];
const HULL = hit("space-boys", "Hull");
const BACKDROP = hit("moon-base", "Backdrop Run", {
  id: "set2",
  kind: "candidate_set",
  currentVersion: 41,
});

afterEach(cleanup);

const main = async () => within(await screen.findByRole("main"));
const searches = (calls: Call[]) => calls.filter((c) => c.route === "GET /search");

const server = (extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: [ANCHOR, HULL, BACKDROP],
    versions: { set1: ANCHOR_CANDIDATES, set2: [candidate("set2", 1)] },
    choices: { set1: { favorite: 2, pick: 2 } },
    ...extra,
  });

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden.
test("Projektansicht: Reiter „Assets“ und „Candidate sets“ als Links, der aktive trägt aria-current", async () => {
  server();
  const router = renderApp("/p/space-boys");
  const page = await main();

  await page.findByRole("heading", { name: "Space Boys", level: 1 });
  const tabs = screen.getByRole("navigation", { name: "Project views" });
  const assets = within(tabs).getByRole("link", { name: "Assets" });
  const sets = within(tabs).getByRole("link", { name: "Candidate sets" });
  expect(assets.getAttribute("href")).toBe("/p/space-boys");
  expect(sets.getAttribute("href")).toBe("/p/space-boys/sets");
  expect(assets.getAttribute("aria-current")).toBe("page");
  expect(sets.getAttribute("aria-current")).toBeNull();
  // Die Asset-Liste zeigt keine Sets (der Server filtert sie heraus).
  await waitFor(() => expect(hitNames()).toContain("Hull"));
  expect(hitNames()).not.toContain("Anchor Run");

  fireEvent.click(sets);
  await page.findByRole("heading", { name: "Anchor Run", level: 2 });
  expect(router.state.location.pathname).toBe("/p/space-boys/sets");
  // Der Reiter bleibt in der Liste der Sets stehen, jetzt mit dem anderen als aktivem.
  const tabsAgain = screen.getByRole("navigation", { name: "Project views" });
  expect(
    within(tabsAgain).getByRole("link", { name: "Candidate sets" }).getAttribute("aria-current"),
  ).toBe("page");
  expect(
    within(tabsAgain).getByRole("link", { name: "Assets" }).getAttribute("aria-current"),
  ).toBeNull();
  expect(page.queryByRole("heading", { name: "Hull" })).toBeNull();

  fireEvent.click(within(tabsAgain).getByRole("link", { name: "Assets" }));
  await waitFor(() => expect(hitNames()).toContain("Hull"));
  expect(router.state.location.pathname).toBe("/p/space-boys");
}, 30_000);

test("Reiter: Der aktive trägt aria-current auch mit Suchparametern der Asset-Ansicht in der Adresse", async () => {
  server();
  for (const search of ["?q=hull", "?type=image&sort=name", "?openComments=true&archived=true"]) {
    const router = renderApp(`/p/space-boys${search}`);
    await main();
    const tabs = await screen.findByRole("navigation", { name: "Project views" });
    const assets = within(tabs).getByRole("link", { name: "Assets" });
    await waitFor(() => expect(assets.getAttribute("aria-current"), search).toBe("page"));
    expect(
      within(tabs).getByRole("link", { name: "Candidate sets" }).getAttribute("aria-current"),
    ).toBeNull();
    // Der aktive Reiter ist auch der gezeigte (Unterstreichung), nicht nur der markierte.
    expect(assets.className).toContain("border-primary");
    expect(router.state.location.pathname).toBe("/p/space-boys");
    cleanup();
  }

  // Auch die Liste der Sets bleibt aktiv, wenn die Adresse einen Suchparameter trägt.
  renderApp("/p/space-boys/sets?q=hull");
  const tabs = await screen.findByRole("navigation", { name: "Project views" });
  const sets = within(tabs).getByRole("link", { name: "Candidate sets" });
  await waitFor(() => expect(sets.getAttribute("aria-current")).toBe("page"));
  expect(sets.className).toContain("border-primary");
  expect(
    within(tabs).getByRole("link", { name: "Assets" }).getAttribute("aria-current"),
  ).toBeNull();
}, 15_000); // drei Seiten nacheinander rendern

test("Liste der Sets: Anzahl, Wahl, Ersteller, Vorschau der ersten Kandidaten und Link zur Seite des Sets", async () => {
  const calls = server();
  renderApp("/p/space-boys/sets");
  const page = await main();

  const heading = await page.findByRole("heading", { name: "Anchor Run", level: 2 });
  const card = within(heading.closest("li") as HTMLElement);
  expect(card.getByRole("link", { name: "Anchor Run" }).getAttribute("href")).toBe(
    "/p/space-boys/sets/anchor-run",
  );
  expect(card.getByText("5 candidates")).toBeTruthy();
  // Ohne Entscheidung ist die Wahl der Favorit des Agenten; „Picked“ heißt sie erst danach (ADR 0021).
  expect(card.getByText("Agent's favorite: #2")).toBeTruthy();
  expect(card.queryByText(/Picked/)).toBeNull();
  expect(card.queryByText(/favorited/)).toBeNull();
  // Der Ersteller ist der des ersten Kandidaten (das Set trägt keinen).
  await card.findByText("ComfyUI Bot");
  expect(card.getByText("Created by")).toBeTruthy();
  // Vorschau: die Thumbnails der ersten vier Kandidaten; der fünfte hat keins und ist nicht dabei.
  await waitFor(() =>
    expect(
      [...(heading.closest("li") as HTMLElement).querySelectorAll("img")].map((img) =>
        img.getAttribute("src"),
      ),
    ).toEqual([
      `/api/v1/blobs/${"1".repeat(64)}`,
      `/api/v1/blobs/${"2".repeat(64)}`,
      `/api/v1/blobs/${THUMB}`,
      `/api/v1/blobs/${THUMB}`,
    ]),
  );
  for (const img of (heading.closest("li") as HTMLElement).querySelectorAll("img")) {
    expect(img.getAttribute("loading")).toBe("lazy");
  }
  // Das Set eines anderen Projekts steht nicht da.
  expect(page.queryByRole("heading", { name: "Backdrop Run" })).toBeNull();
  // Vorschau und Ersteller stehen schon in der Liste: keine Anfrage an das Set.
  expect(calls.filter((c) => c.route.startsWith("GET /candidate-sets/"))).toEqual([]);
});

test("Liste der Sets: eine Anfrage für alle Karten, keine je Set", async () => {
  const many = Array.from({ length: 6 }, (_, i) =>
    hit("space-boys", `Run ${i + 1}`, { id: `many${i + 1}`, kind: "candidate_set" }),
  );
  const calls = server({
    assets: many,
    versions: Object.fromEntries(
      many.map((set) => [set.id, [candidate(set.id, 1, { creator: COMFY }), candidate(set.id, 2)]]),
    ),
  });
  renderApp("/p/space-boys/sets");
  const page = await main();
  for (const set of many) await page.findByRole("heading", { name: set.name, level: 2 });
  // Jede Karte hat Vorschau und Ersteller.
  expect(await page.findAllByText("ComfyUI Bot")).toHaveLength(6);
  expect(
    page.getAllByRole("listitem").flatMap((li) => [...li.querySelectorAll("img")]),
  ).toHaveLength(12);
  await new Promise((resolve) => setTimeout(resolve, 50)); // eine spätere Anfrage hätte Zeit

  expect(calls.filter((c) => c.route.startsWith("GET /candidate-sets"))).toEqual([]);
  expect(calls.filter((c) => c.route === "GET /projects/space-boys/candidate-sets")).toHaveLength(
    1,
  );
});

test("Karte eines Sets: Ersteller ist der des ersten Kandidaten, ohne Benutzer das Admin-Token, ohne Kandidaten keiner", async () => {
  const byToken = hit("space-boys", "Per Token", { id: "set-t", kind: "candidate_set" });
  const empty = hit("space-boys", "Leer", { id: "set-e", kind: "candidate_set" });
  server({
    assets: [empty, byToken, ANCHOR],
    versions: {
      "set-t": [candidate("set-t", 1)],
      "set-e": [],
      set1: ANCHOR_CANDIDATES,
    },
  });
  renderApp("/p/space-boys/sets");
  const page = await main();
  const card = (name: string) =>
    within(page.getByRole("heading", { name, level: 2 }).closest("li") as HTMLElement);
  await page.findByRole("heading", { name: "Per Token", level: 2 });

  expect(card("Anchor Run").getByText("ComfyUI Bot")).toBeTruthy();
  expect(card("Per Token").getByText("Admin token")).toBeTruthy();
  expect(card("Leer").queryByText("Created by")).toBeNull();
  expect(card("Leer").queryByText("Admin token")).toBeNull();
});

test("Karte eines Sets: offene Kommentare als Marke, wie beim Suchtreffer", async () => {
  const commented = hit("space-boys", "Kommentiert", {
    id: "set-c",
    kind: "candidate_set",
    openComments: 2,
  });
  const quiet = hit("space-boys", "Ruhig", { id: "set-q", kind: "candidate_set" });
  server({
    assets: [quiet, commented],
    versions: { "set-c": [candidate("set-c", 1)], "set-q": [candidate("set-q", 1)] },
  });
  renderApp("/p/space-boys/sets");
  const page = await main();

  const card = (name: string) =>
    within(page.getByRole("heading", { name, level: 2 }).closest("li") as HTMLElement);
  await page.findByRole("heading", { name: "Kommentiert", level: 2 });
  expect(card("Kommentiert").getByText("2 open comments")).toBeTruthy();
  expect(card("Ruhig").queryByText(/open comment/)).toBeNull();
});

test("Liste der Sets: leer, mit Fehler und mit „Mehr laden“", async () => {
  server({ assets: [], versions: {} });
  renderApp("/p/space-boys/sets");
  expect(await screen.findByText("No candidate sets yet")).toBeTruthy();
  cleanup();

  server({ failing: ["GET /projects/space-boys/candidate-sets"] });
  renderApp("/p/space-boys/sets");
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("Internal server error")).toBeTruthy();
  expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
  cleanup();

  // Mehr als eine Seite (24): Der Rest kommt auf Wunsch.
  const many = Array.from({ length: 30 }, (_, i) =>
    hit("space-boys", `Run ${String(i + 1).padStart(2, "0")}`, {
      id: `many${i + 1}`,
      kind: "candidate_set",
    }),
  );
  const calls = server({
    assets: many,
    versions: Object.fromEntries(many.map((set) => [set.id, [candidate(set.id, 1)]])),
  });
  renderApp("/p/space-boys/sets");
  await screen.findByRole("heading", { name: "Run 30", level: 2 }); // neueste zuerst
  expect(screen.queryByRole("heading", { name: "Run 01", level: 2 })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  await screen.findByRole("heading", { name: "Run 01", level: 2 });
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  const lists = calls.filter((c) => c.route === "GET /projects/space-boys/candidate-sets");
  expect(lists.map((c) => c.query.get("cursor"))).toEqual([null, "24"]);
}, 30_000);

test("nach einer Entscheidung `picked` sagen Karte, Zeile und Vorschau „Picked“, auf Deutsch „Gewählt“", async () => {
  const decision = {
    kind: "picked" as const,
    pick: { number: 3, ref: "space-boys/anchor", version: 2, url: "x" },
    favorite: 2,
    reasons: [],
    note: "",
    by: null,
    at: "2026-11-04T09:00:00.000Z",
  };
  server({
    assets: [{ ...ANCHOR, pick: 3, decision: "picked" }, HULL, BACKDROP],
    choices: { set1: { favorite: 2, pick: 3, decision } },
  });
  renderApp("/p/space-boys/sets");
  const page = await main();
  const heading = await page.findByRole("heading", { name: "Anchor Run", level: 2 });
  const card = within(heading.closest("li") as HTMLElement);
  expect(card.getByText("Picked: #3")).toBeTruthy();
  expect(card.queryByText(/favorite/)).toBeNull();
  cleanup();

  renderApp("/bibliothek?view=list");
  await main();
  await waitFor(() => expect(hitNames()).toContain("Anchor Run"));
  expect(hitRow("Anchor Run").getByText("Picked: #3")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Preview of Anchor Run" }));
  const preview = within(await screen.findByRole("complementary", { name: "Preview" }));
  expect(preview.getByText("Picked: #3")).toBeTruthy();
  await i18n.changeLanguage("de");
  try {
    expect(await preview.findByText("Gewählt: #3")).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("SetPick: ohne Entscheidung der Favorit, danach „Picked“ oder „Rejected“; ein anderer Favorit steht dabei, wenn er mitkommt", () => {
  const text = (props: Parameters<typeof SetPick>[0]) => {
    const { container, unmount } = render(<SetPick {...props} />);
    const shown = container.textContent;
    unmount();
    return shown;
  };
  expect(text({ pick: 3, decision: null })).toBe("Agent's favorite: #3");
  // Ohne Entscheidung ist die Wahl der Favorit: Er steht nicht zweimal da.
  expect(text({ pick: 3, decision: null, favorite: 3 })).toBe("Agent's favorite: #3");
  expect(text({ pick: 3, decision: "picked" })).toBe("Picked: #3");
  expect(text({ pick: 3, decision: "picked", favorite: 3 })).toBe("Picked: #3");
  expect(text({ pick: 3, decision: "picked", favorite: 1 })).toBe(
    "Picked: #3 · Agent's favorite: #1",
  );
  expect(text({ pick: 3, decision: "none", favorite: 1 })).toBe(
    "Rejected: #3 · Agent's favorite: #1",
  );
  expect(text({ pick: null, decision: null, favorite: null })).toBe("");
});

test("nach „Keiner passt“ ist die gespeicherte Wahl verworfen: Karte, Zeile und Vorschau sagen „Rejected“, nicht „Picked“", async () => {
  const decision = {
    kind: "none" as const,
    pick: { number: 2, ref: "space-boys/anchor", version: 1, url: "x" },
    favorite: 2,
    reasons: [],
    note: "",
    by: null,
    at: "2026-11-04T09:00:00.000Z",
  };
  server({
    assets: [{ ...ANCHOR, decision: "none" }, HULL, BACKDROP],
    choices: { set1: { favorite: 2, pick: 2, decision } },
  });
  renderApp("/p/space-boys/sets");
  const page = await main();
  const heading = await page.findByRole("heading", { name: "Anchor Run", level: 2 });
  const card = within(heading.closest("li") as HTMLElement);
  expect(card.getByText("Rejected: #2")).toBeTruthy();
  expect(card.queryByText("Picked: #2")).toBeNull();
  cleanup();

  renderApp("/bibliothek?view=list");
  await main();
  await waitFor(() => expect(hitNames()).toContain("Anchor Run"));
  expect(hitRow("Anchor Run").getByText("Rejected: #2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Preview of Anchor Run" }));
  const preview = within(await screen.findByRole("complementary", { name: "Preview" }));
  expect(preview.getByText("Rejected: #2")).toBeTruthy();
});

test("Bibliothek: Assets und Sets stehen in einer Liste, die Zeile des Sets führt zum Kontaktabzug", async () => {
  const calls = server();
  const router = renderApp("/bibliothek");
  await main();

  // Standard: beide Arten in einer Anfrage (`kind=any`), die Art ist keine Reiter-Wahl.
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Run", "Hull", "Backdrop Run"]));
  expect(searches(calls)).toHaveLength(1);
  expect(searches(calls).at(-1)?.query.get("kind")).toBe("any");
  expect(router.state.location.search).toEqual({});

  // Eigene Zeile: Marke „Candidate set“ mit der Zahl der Kandidaten, Projekt, Link zum Kontaktabzug, kein Status, kein Typ.
  const row = hitRow("Anchor Run");
  expect(row.getByText("Candidate set")).toBeTruthy();
  expect(row.getByText("5 candidates")).toBeTruthy();
  expect(row.getByRole("link", { name: "Space Boys" }).getAttribute("href")).toBe("/p/space-boys");
  expect(row.queryByText("Draft")).toBeNull();
  expect(row.queryByText("Image")).toBeNull();
  expect(row.getByRole("link", { name: "Anchor Run" }).getAttribute("href")).toBe(
    "/p/space-boys/sets/anchor-run",
  );
  expect(
    hitRow("Backdrop Run").getByRole("link", { name: "Backdrop Run" }).getAttribute("href"),
  ).toBe("/p/moon-base/sets/backdrop-run");
  // Die Zeile des Assets daneben hat Status und Version, aber keine Marke eines Sets.
  expect(hitRow("Hull").getByText("Draft")).toBeTruthy();
  expect(hitRow("Hull").queryByText("Candidate set")).toBeNull();
  // Die Wahl (ohne Entscheidung der Favorit) und der Ersteller des Sets kommen mit dem Treffer: keine Anfrage je Set-Zeile.
  expect(row.getByText("Agent's favorite: #2")).toBeTruthy();
  expect(row.getByText("ComfyUI Bot")).toBeTruthy();
  expect(calls.filter((c) => c.route.startsWith("GET /candidate-sets/"))).toEqual([]);

  fireEvent.click(row.getByRole("link", { name: "Anchor Run" }));
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  expect(router.state.location.pathname).toBe("/p/space-boys/sets/anchor-run");
});

test("Bibliothek: die Facette „Kind“ grenzt auf Assets oder Sets ein und steht in der Adresse", async () => {
  const calls = server();
  const router = renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  const kind = page.getByLabelText("Kind") as HTMLSelectElement;
  expect([...kind.options].map((o) => o.textContent)).toEqual([
    "Assets and sets",
    "Assets",
    "Sets",
  ]);

  fireEvent.change(kind, { target: { value: "candidate_set" } });
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Run", "Backdrop Run"]));
  expect(searches(calls).at(-1)?.query.get("kind")).toBe("candidate_set");
  expect(router.state.location.search).toEqual({ kind: "candidate_set" });

  fireEvent.change(kind, { target: { value: "asset" } });
  await waitFor(() => expect(hitNames()).toEqual(["Hull"]));
  expect(searches(calls).at(-1)?.query.get("kind")).toBe("asset");

  // „Assets and sets“ ist der Standard und steht nicht in der Adresse.
  fireEvent.change(kind, { target: { value: "" } });
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  expect(router.state.location.search).toEqual({});
});

test("Bibliothek mit Suchbegriff: Sets und Assets stehen in einer Liste, Freigegebene zuerst, Sets wie Entwürfe", async () => {
  const anchorAsset = hit("space-boys", "Anchor Hull", { status: "approved" });
  const draft = hit("space-boys", "Anchor Draft", { status: "draft" });
  const calls = server({ assets: [ANCHOR, draft, HULL, BACKDROP, anchorAsset] });
  renderApp("/bibliothek?q=anchor&sort=approved");
  await main();

  // Eine Anfrage (nicht je Art eine); mit „Freigegebene zuerst“ steht das freigegebene Asset vor Entwurf und Set.
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Hull", "Anchor Run", "Anchor Draft"]));
  expect(searches(calls)).toHaveLength(1);
  expect(Object.fromEntries(searches(calls)[0]?.query ?? [])).toEqual({
    q: "anchor",
    match: "any",
    sort: "approved",
    kind: "any",
    limit: "48",
  });
});

test("die Projektansicht ignoriert ein `kind` in der Adresse und hat keine Facetten „Kind“ und „Project“", async () => {
  const calls = server();
  renderApp("/p/space-boys?kind=candidate_set");
  const page = await main();

  await waitFor(() => expect(hitNames()).toEqual(["Hull"]));
  expect(page.queryByLabelText("Kind")).toBeNull();
  expect(page.queryByLabelText("Project")).toBeNull();
  expect(searches(calls).every((c) => !c.query.has("kind"))).toBe(true);
});

test("Status: bei „Kind → Sets“ ist der Filter weg und der Status fällt aus der Adresse und der Anfrage", async () => {
  const anchorAsset = hit("space-boys", "Anchor Hull", { status: "approved" });
  const calls = server({ assets: [ANCHOR, HULL, BACKDROP, anchorAsset] });
  const router = renderApp("/bibliothek?q=anchor&status=approved");
  const page = await main();

  // Mit einem Status schließt der Server die Sets aus (sie haben keinen).
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Hull"]));
  expect(page.getByLabelText("Status")).toHaveProperty("value", "approved");
  expect(searches(calls).at(-1)?.query.get("status")).toBe("approved");

  // „Kind → Sets“: Das Feld verschwindet, der Status auch aus der Adresse, und die Anfrage trägt ihn nicht.
  fireEvent.change(page.getByLabelText("Kind"), { target: { value: "candidate_set" } });
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Run"]));
  expect(page.queryByLabelText("Status")).toBeNull();
  expect(router.state.location.search.status).toBeUndefined();
  expect(searches(calls).at(-1)?.query.get("kind")).toBe("candidate_set");
  expect(searches(calls).at(-1)?.query.has("status")).toBe(false);
  expect(page.getByLabelText("Type")).toBeTruthy();

  // Zurück zu allen: Das Feld ist wieder da, ohne Wert.
  fireEvent.change(page.getByLabelText("Kind"), { target: { value: "" } });
  await waitFor(() => expect(hitNames()).toContain("Anchor Hull"));
  expect(page.getByLabelText("Status")).toHaveProperty("value", "");
});

test("die Detailseite eines Sets leitet zum Kontaktabzug weiter; ?v= wird zum Kandidaten", async () => {
  server();
  const router = renderApp("/p/space-boys/a/anchor-run?v=3");

  await screen.findByRole("heading", { name: "Candidate 3 of 5" });
  expect(router.state.location.pathname).toBe("/p/space-boys/sets/anchor-run");
  expect(router.state.location.search).toMatchObject({ c: 3 });
  // Ersetzt, nicht ergänzt: Die Zurück-Taste führt nicht in die Weiterleitung zurück.
  expect(router.history.length).toBe(1);
});

test("die Detailseite eines Sets ohne ?v= zeigt das Raster; ein normales Asset unter /sets/ geht zur Detailseite", async () => {
  const hullVersions = [version(HULL.id, 1)];
  server({ versions: { set1: ANCHOR_CANDIDATES, [HULL.id]: hullVersions } });
  const router = renderApp("/p/space-boys/a/anchor-run");
  await screen.findByRole("list", { name: "Candidates" });
  expect(router.state.location.pathname).toBe("/p/space-boys/sets/anchor-run");
  expect(router.state.location.search.c).toBeUndefined();
  cleanup();

  const other = renderApp("/p/space-boys/sets/hull");
  await screen.findByRole("heading", { name: "Hull", level: 1 });
  expect(other.state.location.pathname).toBe("/p/space-boys/a/hull");
});
