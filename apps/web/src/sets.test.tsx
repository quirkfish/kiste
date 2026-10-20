import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import {
  type Call,
  candidate,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  THUMB,
  version,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const MOON = project("moon-base", { name: "Moon Base" });
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;

/** Ein Set mit 5 Kandidaten: 2 Favoriten (einer übernommen), 1 verworfen, 2 offen. */
const ANCHOR = hit("space-boys", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 5,
  thumbnailSha256: THUMB,
});
const ANCHOR_CANDIDATES = [
  candidate("set1", 1, { mark: "favorite", creator: COMFY, thumbnailSha256: "1".repeat(64) }),
  candidate("set1", 2, { thumbnailSha256: "2".repeat(64) }),
  candidate("set1", 3, { mark: "rejected" }),
  candidate("set1", 4, {
    mark: "favorite",
    promoted: { versionId: "x", assetId: "a-x", ref: "space-boys/x", version: 1 },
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
  await page.findByRole("heading", { name: "Hull", level: 2 });
  expect(page.queryByRole("heading", { name: "Anchor Run" })).toBeNull();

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
  await page.findByRole("heading", { name: "Hull", level: 2 });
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

test("Liste der Sets: Anzahl, Fortschritt, Ersteller, Vorschau der ersten Kandidaten und Link zum Kontaktabzug", async () => {
  const calls = server();
  renderApp("/p/space-boys/sets");
  const page = await main();

  const heading = await page.findByRole("heading", { name: "Anchor Run", level: 2 });
  const card = within(heading.closest("li") as HTMLElement);
  expect(card.getByRole("link", { name: "Anchor Run" }).getAttribute("href")).toBe(
    "/p/space-boys/sets/anchor-run",
  );
  expect(card.getByText("5 candidates")).toBeTruthy();
  expect(card.getByText("2 open · 2 favorited · 1 rejected · 1 promoted")).toBeTruthy();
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

test("Suche über alle Projekte: Der Filter „Kind“ findet Sets, ihre Karte führt zum Kontaktabzug", async () => {
  const calls = server();
  const router = renderApp("/bibliothek");
  const page = await main();

  // Standard: nur Assets, kein `kind` im Request.
  await page.findByRole("heading", { name: "Hull", level: 2 });
  expect(page.queryByRole("heading", { name: "Anchor Run" })).toBeNull();
  expect(searches(calls).at(-1)?.query.has("kind")).toBe(false);

  fireEvent.change(page.getByLabelText("Kind"), { target: { value: "candidate_set" } });
  await page.findByRole("heading", { name: "Anchor Run", level: 2 });
  await page.findByRole("heading", { name: "Backdrop Run", level: 2 });
  expect(page.queryByRole("heading", { name: "Hull" })).toBeNull();
  expect(searches(calls).at(-1)?.query.get("kind")).toBe("candidate_set");
  expect(router.state.location.search).toMatchObject({ kind: "candidate_set" });

  // Eigene Karte: Marke „Candidate set“ mit der Zahl der Kandidaten, Projekt, Link zum Kontaktabzug, kein Status.
  const card = within(
    (await page.findByRole("heading", { name: "Anchor Run", level: 2 })).closest(
      "li",
    ) as HTMLElement,
  );
  expect(card.getByText("Candidate set")).toBeTruthy();
  expect(card.getByText("5 candidates")).toBeTruthy();
  expect(card.getByRole("link", { name: "Space Boys" }).getAttribute("href")).toBe("/p/space-boys");
  expect(card.queryByText("Draft")).toBeNull();
  expect(card.queryByText("Image")).toBeNull();
  expect(card.getByRole("link", { name: "Anchor Run" }).getAttribute("href")).toBe(
    "/p/space-boys/sets/anchor-run",
  );
  expect(
    within(
      (await page.findByRole("heading", { name: "Backdrop Run", level: 2 })).closest(
        "li",
      ) as HTMLElement,
    )
      .getByRole("link", { name: "Backdrop Run" })
      .getAttribute("href"),
  ).toBe("/p/moon-base/sets/backdrop-run");

  fireEvent.click(card.getByRole("link", { name: "Anchor Run" }));
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  expect(router.state.location.pathname).toBe("/p/space-boys/sets/anchor-run");
});

test("Suche mit Suchbegriff: Passende Sets stehen als eigene Zeile über den Assets, mit Link auf alle", async () => {
  const anchorAsset = hit("space-boys", "Anchor Hull");
  const calls = server({ assets: [ANCHOR, HULL, BACKDROP, anchorAsset] });
  const router = renderApp("/bibliothek?q=anchor");
  const page = await main();

  // Die Zeile zeigt das passende Set mit der Karte der Sets (Name als Überschrift unter der der Zeile) …
  const row = within(await page.findByRole("region", { name: "Candidate sets" }));
  const setCard = within(
    row.getByRole("heading", { name: "Anchor Run", level: 3 }).closest("li") as HTMLElement,
  );
  expect(setCard.getByText("Candidate set")).toBeTruthy();
  expect(setCard.getByText("5 candidates")).toBeTruthy();
  expect(setCard.getByRole("link", { name: "Anchor Run" }).getAttribute("href")).toBe(
    "/p/space-boys/sets/anchor-run",
  );
  expect(row.queryByRole("heading", { name: "Backdrop Run" })).toBeNull(); // passt nicht zum Suchbegriff
  // … die Asset-Treffer darunter bleiben, was sie waren: nur Assets.
  await page.findByRole("heading", { name: "Anchor Hull", level: 2 });
  expect(page.queryByRole("heading", { name: "Anchor Run", level: 2 })).toBeNull();
  // Zwei Anfragen: die Assets wie bisher (ohne `kind`), die Sets klein (4) mit demselben Suchbegriff.
  const asked = calls
    .filter((c) => c.route === "GET /search")
    .map((c) => Object.fromEntries(c.query));
  expect(asked.find((q) => q.kind === undefined)).toMatchObject({ q: "anchor", limit: "48" });
  expect(asked.find((q) => q.kind === "candidate_set")).toMatchObject({ q: "anchor", limit: "4" });

  // „Alle zeigen“ setzt den Filter „Kind“: Die Sets sind jetzt die Treffer, die Zeile ist weg.
  const all = row.getByRole("link", { name: "Show all candidate sets" });
  expect(
    Object.fromEntries(new URL(all.getAttribute("href") ?? "", "http://kiste.test").searchParams),
  ).toEqual({
    q: "anchor",
    kind: "candidate_set",
  });
  fireEvent.click(all);
  await page.findByRole("heading", { name: "Anchor Run", level: 2 });
  expect(router.state.location.search).toMatchObject({ q: "anchor", kind: "candidate_set" });
  expect(page.queryByRole("region", { name: "Candidate sets" })).toBeNull();
  expect(page.queryByRole("heading", { name: "Anchor Hull" })).toBeNull();
  expect(page.getByLabelText("Kind")).toHaveProperty("value", "candidate_set");
});

test("keine Zeile mit Sets: ohne Set-Treffer, ohne Suchbegriff, mit gewähltem Kind und in der Projektansicht", async () => {
  const anchorAsset = hit("space-boys", "Anchor Hull");
  const state = { assets: [ANCHOR, HULL, BACKDROP, anchorAsset] };
  const setRequests = (calls: Call[]) =>
    searches(calls).filter((c) => c.query.get("limit") === "4");

  // Der Suchbegriff passt nur zu einem Asset: Die Sets werden gefragt, die Zeile bleibt leer.
  let calls = server(state);
  renderApp("/bibliothek?q=hull");
  await screen.findByRole("heading", { name: "Anchor Hull", level: 2 });
  await waitFor(() => expect(setRequests(calls)).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole("region", { name: "Candidate sets" })).toBeNull();
  cleanup();

  // Ohne Suchbegriff gibt es keine Anfrage und keine Zeile.
  calls = server(state);
  renderApp("/bibliothek");
  await screen.findByRole("heading", { name: "Hull", level: 2 });
  expect(setRequests(calls)).toHaveLength(0);
  expect(screen.queryByRole("region", { name: "Candidate sets" })).toBeNull();
  cleanup();

  // Mit gewähltem Kind sind die Sets die Treffer; eine zweite Zeile dazu gäbe es doppelt.
  calls = server(state);
  renderApp("/bibliothek?q=anchor&kind=candidate_set");
  await screen.findByRole("heading", { name: "Anchor Run", level: 2 });
  expect(setRequests(calls)).toHaveLength(0);
  expect(screen.queryByRole("region", { name: "Candidate sets" })).toBeNull();
  cleanup();

  // Die Projektansicht hat für Sets den Reiter: keine Zeile, auch nicht mit Suchbegriff.
  calls = server(state);
  renderApp("/p/space-boys?q=anchor");
  await screen.findByRole("heading", { name: "Anchor Hull", level: 2 });
  expect(setRequests(calls)).toHaveLength(0);
  expect(screen.queryByRole("region", { name: "Candidate sets" })).toBeNull();
});

test("der Filter „Kind“ gehört nur der Suche über alle Projekte; die Projektansicht ignoriert ein `kind` in der Adresse", async () => {
  const calls = server();
  renderApp("/p/space-boys?kind=candidate_set");
  const page = await main();

  await page.findByRole("heading", { name: "Hull", level: 2 });
  expect(page.queryByLabelText("Kind")).toBeNull();
  expect(page.queryByRole("heading", { name: "Anchor Run" })).toBeNull();
  expect(searches(calls).every((c) => !c.query.has("kind"))).toBe(true);
});

test("Status: bei „Art → Sets“ ist der Filter weg und der Status fällt aus der Adresse und der Anfrage", async () => {
  const anchorAsset = hit("space-boys", "Anchor Hull", { status: "approved" });
  const calls = server({ assets: [ANCHOR, HULL, BACKDROP, anchorAsset] });
  const router = renderApp("/bibliothek?q=anchor&status=approved");
  const page = await main();

  // Bei Assets gibt es den Filter, und er wirkt; die Zeile mit den Sets fragt ohne Status (Sets haben keinen).
  await page.findByRole("heading", { name: "Anchor Hull", level: 2 });
  expect(page.getByLabelText("Status")).toHaveProperty("value", "approved");
  const row = within(await page.findByRole("region", { name: "Candidate sets" }));
  await row.findByRole("heading", { name: "Anchor Run", level: 3 });
  const setRequest = searches(calls).find((c) => c.query.get("kind") === "candidate_set");
  expect(setRequest?.query.has("status")).toBe(false);
  expect(
    searches(calls)
      .find((c) => !c.query.has("kind"))
      ?.query.get("status"),
  ).toBe("approved");

  // „Art → Sets“: Das Feld verschwindet, der Status auch aus der Adresse, und die Anfrage trägt ihn nicht.
  fireEvent.change(page.getByLabelText("Kind"), { target: { value: "candidate_set" } });
  await page.findByRole("heading", { name: "Anchor Run", level: 2 });
  expect(page.queryByLabelText("Status")).toBeNull();
  expect(router.state.location.search.status).toBeUndefined();
  expect(searches(calls).at(-1)?.query.get("kind")).toBe("candidate_set");
  expect(searches(calls).at(-1)?.query.has("status")).toBe(false);
  expect(page.getByLabelText("Type")).toBeTruthy();

  // Zurück zu den Assets: Das Feld ist wieder da, ohne Wert.
  fireEvent.change(page.getByLabelText("Kind"), { target: { value: "" } });
  await page.findByRole("heading", { name: "Anchor Hull", level: 2 });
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
