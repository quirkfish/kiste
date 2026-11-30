import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import {
  type Call,
  chooseFilter,
  chosenFilter,
  fakeServer,
  hit,
  hitNames,
  hitRow,
  libraryFilters,
  project,
  renderApp,
  scrollToEnd,
  shownSort,
  sortBy,
  sortMenu,
  type,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const MOON = project("moon-base", { name: "Moon Base" });
const SHA = "a".repeat(64);

const HULL = hit("space-boys", "Hull", {
  tags: ["schiff", "stil/lowpoly"],
  status: "approved",
  thumbnailSha256: SHA,
});
const ANCHOR = hit("space-boys", "Anchor", { type: "model", tags: ["stil"], status: "review" });
const CABIN = hit("moon-base", "Cabin", { type: "text", tags: ["wohnen"] });
const LEGACY = hit("space-boys", "Legacy", { archivedAt: "2026-01-02T00:00:00.000Z" });
const ASSETS = [HULL, ANCHOR, CABIN, LEGACY];

afterEach(cleanup);

const main = async () => within(await screen.findByRole("main"));
/** Namen der Zeilen in der Reihenfolge der Liste (direkte DOM-Abfrage: Rollenabfragen sind bei 1.000 Zeilen zu langsam). */
const cards = (_page?: unknown) => hitNames();
/** Die Zeile mit diesem Namen. */
const card = hitRow;
const thumbnails = () => [...document.querySelectorAll<HTMLImageElement>("main [data-hit-id] img")];
const searches = (calls: Call[]) => calls.filter((c) => c.route === "GET /search");
const lastSearch = (calls: Call[]) => searches(calls).at(-1)?.query;

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner (viel langsamer, alle Dateien parallel)
// braucht er dafür mehrere Sekunden. Darum ein großzügiges Timeout; die 5 s des Standards bleiben für alle anderen.
test("Bibliothek mit Projektfilter zeigt die Assets des Projekts als Zeilen, archivierte nicht", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE, MOON], assets: ASSETS });
  renderApp("/bibliothek?project=space-boys");
  const page = await main();

  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  const hull = card("Hull");
  expect(hull.getByText("Image")).toBeTruthy();
  expect(hull.getByText("Approved")).toBeTruthy();
  expect(hull.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "schiff",
    "stil/lowpoly",
  ]);
  // Der Name der Karte führt zur Detailseite des Assets.
  expect(hull.getByRole("link", { name: "Hull" }).getAttribute("href")).toBe(
    "/p/space-boys/a/hull",
  );
  const anchor = card("Anchor");
  expect(anchor.getByText("3D model")).toBeTruthy();
  expect(anchor.getByText("In review")).toBeTruthy();
  expect(Object.fromEntries(lastSearch(calls) ?? [])).toEqual({
    kind: "any",
    project: "space-boys",
    sort: "created",
    limit: "48",
  });
}, 30_000);

test("Thumbnail lädt lazy aus den Blobs; ohne Thumbnail steht ein Platzhalter da", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR] });
  renderApp("/bibliothek?project=space-boys");
  const page = await main();

  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  expect(thumbnails()).toHaveLength(1); // nur Hull hat ein Thumbnail
  const img = thumbnails()[0] as HTMLImageElement;
  expect(img.getAttribute("src")).toBe(`/api/v1/blobs/${SHA}`);
  expect(img.getAttribute("loading")).toBe("lazy");

  // Lädt das Bild nicht (mehr), erscheint der Platzhalter statt eines kaputten Bildes.
  fireEvent.error(img);
  expect(thumbnails()).toHaveLength(0);
});

test("Filter stehen in der Adresse und gehen an den Server; Zurücksetzen räumt auf", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek?project=space-boys");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));

  await chooseFilter("Type", "3D model");
  await waitFor(() => expect(cards(page)).toEqual(["Anchor"]));
  expect(router.state.location.search).toEqual({ project: "space-boys", type: "model" });
  expect(lastSearch(calls)?.get("type")).toBe("model");

  await chooseFilter("Status", "Approved");
  await waitFor(() => expect(page.getByText("No matching assets")).toBeTruthy());
  expect(router.state.location.search).toEqual({
    project: "space-boys",
    type: "model",
    status: "approved",
  });

  fireEvent.click(page.getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  expect(router.state.location.search).toEqual({ project: "space-boys" });

  fireEvent.click((await libraryFilters()).getByRole("checkbox", { name: "Show archived" }));
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor", "Legacy"]));
  expect(router.state.location.search).toEqual({ project: "space-boys", archived: true });
  expect(lastSearch(calls)?.get("archive")).toBe("all");

  type("Created from", "2026-01-01");
  fireEvent.blur(screen.getByLabelText("Created from"));
  await waitFor(() => expect(lastSearch(calls)?.get("from")).toBe("2026-01-01"));
  type("Created to", "2026-02-01");
  fireEvent.blur(screen.getByLabelText("Created to"));
  await waitFor(() => expect(lastSearch(calls)?.get("to")).toBe("2026-02-01"));
  expect(lastSearch(calls)?.get("from")).toBe("2026-01-01");

  await sortBy("Name (A–Z)");
  await waitFor(() => expect(cards(page)).toEqual(["Anchor", "Hull", "Legacy"]));
  expect(router.state.location.search).toMatchObject({ sort: "name", archived: true });
});

test("eine Datumswahl gilt nach kurzer Ruhe, ohne das Feld zu verlassen; ein halb getipptes Jahr (0002, 0020, 0202) löst nie eine Suche aus", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek?project=space-boys");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  const before = searches(calls).length;
  await libraryFilters();

  // Beim Tippen des Jahres sind „0002-01-01“, „0020-01-01“ und „0202-01-01“ schon gültige Daten.
  for (const typed of ["0002-01-01", "0020-01-01", "0202-01-01"]) type("Created from", typed);
  // Länger als die Ruhezeit der Textfelder (300 ms): Auch sie übernimmt das Datum nicht.
  await new Promise((resolve) => setTimeout(resolve, 450));
  expect(router.state.location.search).toEqual({ project: "space-boys" });
  expect(searches(calls)).toHaveLength(before);
  expect((screen.getByLabelText("Created from") as HTMLInputElement).value).toBe("0202-01-01");

  // Das Jahr ist fertig (oder das Datum kommt aus dem Kalender des Browsers): Es gilt nach der Ruhezeit, ohne Verlassen.
  type("Created from", "2026-01-01");
  expect(router.state.location.search).toEqual({ project: "space-boys" }); // nicht sofort: erst nach der Ruhezeit
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "space-boys", from: "2026-01-01" }),
  );
  await waitFor(() => expect(lastSearch(calls)?.get("from")).toBe("2026-01-01"));
  expect(document.activeElement).not.toBe(screen.getByLabelText("Created to")); // nichts verlassen, nichts angeklickt

  // Auch eine zweite Wahl im selben Feld, und das Leeren des Feldes.
  type("Created from", "2026-03-05");
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "space-boys", from: "2026-03-05" }),
  );
  type("Created from", "");
  await waitFor(() => expect(router.state.location.search).toEqual({ project: "space-boys" }));
});

test("ein halb getipptes Jahr gilt erst beim Verlassen des Feldes oder mit Enter", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek?project=space-boys");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));

  await libraryFilters();
  type("Created from", "0020-01-01");
  await new Promise((resolve) => setTimeout(resolve, 450));
  expect(router.state.location.search).toEqual({ project: "space-boys" });
  fireEvent.blur(screen.getByLabelText("Created from"));
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "space-boys", from: "0020-01-01" }),
  );
  await waitFor(() => expect(lastSearch(calls)?.get("from")).toBe("0020-01-01"));

  // Enter im Formular übernimmt ebenfalls, ohne das Feld zu verlassen.
  type("Created to", "0202-01-01");
  await new Promise((resolve) => setTimeout(resolve, 450));
  expect(router.state.location.search).toEqual({ project: "space-boys", from: "0020-01-01" });
  fireEvent.submit(page.getByRole("search", { name: "Filter assets" }));
  await waitFor(() =>
    expect(router.state.location.search).toEqual({
      project: "space-boys",
      from: "0020-01-01",
      to: "0202-01-01",
    }),
  );
});

test("zu langer Suchbegriff und ungültiger Tag: Hinweis statt Fehlerkarte, ohne Anfrage", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  // Der Tag kommt aus einem alten Link; der Server würde ihn mit 422 ablehnen.
  const router = renderApp("/bibliothek?project=space-boys&tag=a%20b%3F");
  const page = await main();

  await page.findByText("Invalid search");
  expect(page.getByText(/The tag is invalid/)).toBeTruthy();
  expect(page.queryByRole("alert")).toBeNull();
  expect(searches(calls)).toHaveLength(0);
  // Das Feld zeigt den Wert weiter an, damit man ihn korrigieren kann.
  expect(((await libraryFilters()).getByLabelText("Tag") as HTMLInputElement).value).toBe("a b?");

  type("Tag", "stil");
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  expect(page.queryByText("Invalid search")).toBeNull();
  expect(lastSearch(calls)?.get("tag")).toBe("stil");

  // Ebenso ein Suchbegriff über den 500 Zeichen, die der Server annimmt.
  const asked = searches(calls).length;
  type("Search text", "x".repeat(501));
  await page.findByText(/The search text is too long/);
  expect(page.queryByRole("alert")).toBeNull();
  expect(router.state.location.search.q).toHaveLength(501);
  expect(searches(calls)).toHaveLength(asked);

  type("Search text", "x".repeat(500));
  await waitFor(() => expect(searches(calls)).toHaveLength(asked + 1));
  expect(page.queryByText("Invalid search")).toBeNull();
});

test("Tag-Filter „stil“ zeigt auch Assets mit dem Tag „stil/lowpoly“", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL, ANCHOR, CABIN] });
  const router = renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor", "Cabin"]));

  await libraryFilters();
  type("Tag", "stil");
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  expect(router.state.location.search).toEqual({ tag: "stil" });
  expect(lastSearch(calls)?.get("tag")).toBe("stil");
});

test("Tag-Vorschläge kommen beim Tippen vom Server", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  renderApp("/bibliothek?project=space-boys");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  // Vor der ersten Eingabe fragt die Ansicht keine Vorschläge ab.
  expect(calls.some((c) => c.route === "GET /tags")).toBe(false);

  const field = (await libraryFilters()).getByLabelText("Tag");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: "sti" } });
  await waitFor(() =>
    expect(
      [...document.querySelectorAll("datalist option")].map((o) => o.getAttribute("value")),
    ).toEqual(["stil/lowpoly", "stil"]),
  );
  expect(
    calls
      .filter((c) => c.route === "GET /tags")
      .at(-1)
      ?.query.get("prefix"),
  ).toBe("sti");
  expect(document.querySelector("datalist option")?.getAttribute("label")).toBe("1 asset");
});

test("Zustand kommt aus der Adresse; Ungültiges fällt weg", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  renderApp(
    "/bibliothek?project=space-boys&type=model&status=review&tag=stil&creator=rainer&from=2026-01-01&sort=name&archived=true",
  );
  const page = await main();

  await waitFor(() => expect(cards(page)).toEqual(["Anchor"]));
  const filters = await libraryFilters();
  expect(chosenFilter("Type")).toBe("3D model");
  expect(chosenFilter("Status")).toBe("In review");
  expect((filters.getByLabelText("Tag") as HTMLInputElement).value).toBe("stil");
  expect((filters.getByLabelText("Creator") as HTMLInputElement).value).toBe("rainer");
  expect((filters.getByLabelText("Created from") as HTMLInputElement).value).toBe("2026-01-01");
  expect(shownSort()).toBe("Sort by: Name (A–Z)");
  expect(
    (filters.getByRole("checkbox", { name: "Show archived" }) as HTMLInputElement).checked,
  ).toBe(true);
  expect(Object.fromEntries(lastSearch(calls) ?? [])).toMatchObject({
    type: "model",
    status: "review",
    tag: "stil",
    creator: "rainer",
    from: "2026-01-01",
    sort: "name",
    archive: "all",
  });
  cleanup();

  // Kaputte Werte (von Hand getippt oder aus alten Links) brechen die Seite nicht.
  const bad = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  renderApp("/bibliothek?project=space-boys&type=bogus&sort=relevance&from=gestern&foo=bar");
  await waitFor(() => expect(cards()).toEqual(["Hull", "Anchor"]));
  await libraryFilters();
  expect(chosenFilter("Type")).toBe("All types");
  expect(shownSort()).toBe("Sort by: Newest first");
  expect(Object.fromEntries(lastSearch(bad) ?? [])).toEqual({
    kind: "any",
    project: "space-boys",
    sort: "created",
    limit: "48",
  });
});

test("Zurück-Taste stellt den vorigen Filterzustand wieder her", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek?project=space-boys");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));

  await chooseFilter("Type", "3D model");
  await waitFor(() => expect(cards(page)).toEqual(["Anchor"]));
  type("Tag", "stil");
  await waitFor(() =>
    expect(router.state.location.search).toEqual({
      project: "space-boys",
      type: "model",
      tag: "stil",
    }),
  );

  router.history.back();
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "space-boys", type: "model" }),
  );
  expect((screen.getByLabelText("Tag") as HTMLInputElement).value).toBe("");

  router.history.back();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));
  expect(chosenFilter("Type")).toBe("All types");
  expect(router.state.location.search).toEqual({ project: "space-boys" });
});

test("Enter im Suchfeld übernimmt den Text sofort, ohne die Ruhezeit abzuwarten", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek?project=space-boys");
  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Anchor"]));

  const field = page.getByRole("searchbox", { name: "Search text" });
  fireEvent.change(field, { target: { value: "  hull " } });
  fireEvent.submit(field.closest("form") as HTMLFormElement);
  await waitFor(
    () => expect(router.state.location.search).toEqual({ project: "space-boys", q: "hull" }),
    {
      timeout: 200,
    },
  );
  await waitFor(() => expect(cards(page)).toEqual(["Hull"]));
  // Mit Suchbegriff gilt die Suche nach Bedarf: ein Wort genügt, und die Relevanz entscheidet die Reihenfolge.
  expect(lastSearch(calls)?.get("sort")).toBe("relevance");
  expect(lastSearch(calls)?.get("match")).toBe("any");
  expect(shownSort()).toBe("Sort by: Relevance");
});

test("Suche in der Bibliothek zeigt Treffer über alle Projekte mit Hervorhebung und Projektname", async () => {
  const hullDoor = hit("moon-base", "Hull Door", {
    highlights: {
      name: "<mark>Hull</mark> Door",
      description: "…a &lt;b&gt;big&lt;/b&gt; &amp; heavy <mark>hull</mark> door…",
      prompt: "orange spaceship <mark>hull</mark>",
    },
  });
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: [
      {
        ...HULL,
        highlights: { name: "<mark>Hull</mark>", tags: "<mark>schiff</mark> stil/lowpoly" },
      },
      hullDoor,
      ANCHOR,
    ],
  });
  const router = renderApp("/bibliothek");

  await screen.findByRole("heading", { name: "Library", level: 1 });
  type("Search text", "hull");

  const page = await main();
  await waitFor(() => expect(cards(page)).toEqual(["Hull", "Hull Door"]));
  expect(router.state.location.pathname).toBe("/bibliothek");
  expect(router.state.location.search).toEqual({ q: "hull" });
  expect(lastSearch(calls)?.has("project")).toBe(false);

  // Projektname am Treffer, verlinkt auf das Projekt.
  const door = card("Hull Door");
  expect(door.getByRole("link", { name: "Moon Base" }).getAttribute("href")).toBe("/p/moon-base");
  // Treffer als <mark>; alles andere bleibt Text, auch wenn es wie HTML aussieht.
  expect(door.getAllByText("hull", { selector: "mark" })).toHaveLength(2);
  expect(door.getByText(/a <b>big<\/b> & heavy/)).toBeTruthy();
  expect(door.getByText(/Prompt:/)).toBeTruthy();
  expect(door.queryByRole("strong")).toBeNull();
  expect(document.querySelector("main b")).toBeNull();
  // Auch Tags werden hervorgehoben.
  expect(card("Hull").getByText("schiff", { selector: "mark" })).toBeTruthy();
});

test("Relevanz ist nur mit Suchbegriff wählbar", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets: ASSETS });
  const router = renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(cards(page)).toHaveLength(3));

  const relevance = async () =>
    (await sortMenu())
      .find((item) => item.textContent === "Relevance")
      ?.getAttribute("aria-disabled");
  const closeMenu = () => fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  expect(shownSort()).toBe("Sort by: Newest first");
  expect(await relevance()).toBe("true");
  closeMenu();

  // Mit Suchbegriff ist „Relevanz“ der Standard und damit wählbar; weil sie der Standard ist, steht sie nicht in der
  // Adresse. Eine andere Wahl steht dort schon.
  type("Search text", "hull");
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "hull" }));
  await waitFor(() => expect(shownSort()).toBe("Sort by: Relevance"));
  expect(await relevance()).toBeNull();
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Name (A–Z)" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "hull", sort: "name" }));

  // Fällt der Begriff weg, ist Relevanz wieder gesperrt; „Name“ gilt auch ohne ihn und bleibt stehen.
  type("Search text", "");
  await waitFor(() => expect(router.state.location.search).toEqual({ sort: "name" }));
  expect(await relevance()).toBe("true");
  closeMenu();
  expect(lastSearch(calls)?.get("sort")).toBe("name");
});

// 21 Seiten mit zusammen 1.000 Karten im Dokument: lokal rund 1 s, auf dem NAS-Runner über 5 s (CI-Fehlschlag in #72).
// Darum ein großzügiges Timeout; die 5 s des Standards bleiben für alle anderen.
test("1.000 Assets laden seitenweise per Cursor, nur wenn man ans Ende scrollt", async () => {
  const assets = Array.from({ length: 1000 }, (_, i) =>
    hit("space-boys", `Asset ${String(i).padStart(4, "0")}`, { thumbnailSha256: SHA }),
  );
  const calls = fakeServer({ loggedIn: true, projects: [SPACE], assets });
  renderApp("/bibliothek?project=space-boys");
  const page = await main();

  await waitFor(() => expect(cards(page)).toHaveLength(48));
  // Nicht 1.000 Karten auf einmal, nur die erste Seite, und alle Bilder laden erst beim Scrollen.
  expect(thumbnails()).toHaveLength(48);
  for (const img of thumbnails()) {
    expect(img.getAttribute("loading")).toBe("lazy");
  }
  expect(searches(calls)).toHaveLength(1);

  scrollToEnd();
  await waitFor(() => expect(cards(page)).toHaveLength(96));
  expect(searches(calls)).toHaveLength(2);
  expect(lastSearch(calls)?.get("cursor")).toBe("48");

  // Bis zum Ende: 21 Seiten, jede mit begrenzter Größe, danach lädt nichts mehr nach.
  for (let loaded = 96; loaded < 1000; loaded = Math.min(loaded + 48, 1000)) {
    scrollToEnd();
    await waitFor(() => expect(cards(page)).toHaveLength(Math.min(loaded + 48, 1000)));
  }
  scrollToEnd();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(searches(calls)).toHaveLength(21);
  expect(searches(calls).map((c) => c.query.get("limit"))).toEqual(Array(21).fill("48"));
  expect(new Set(cards(page)).size).toBe(1000); // keine Doppelten
}, 30_000);

test("Fehler beim Laden: Meldung, danach erneut versuchen", async () => {
  const state = {
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL],
    failing: ["GET /search"],
  };
  fakeServer(state);
  renderApp("/bibliothek?project=space-boys");
  const page = await main();

  const alert = await page.findByRole("alert");
  expect(alert.textContent).toContain("Internal server error");
  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(cards(page)).toEqual(["Hull"]));
  expect(page.queryByRole("alert")).toBeNull();
});

test("Server nicht erreichbar: „No connection to the server“ statt „Unknown error“", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL], offline: ["GET /search"] });
  renderApp("/bibliothek?project=space-boys");
  const page = await main();

  const alert = await page.findByRole("alert", undefined, { timeout: 4000 });
  expect(alert.textContent).toContain("No connection to the server.");
  expect(alert.textContent).not.toContain("Unknown error");
});

test("Fehler beim Nachladen lässt die Karten stehen und lädt auf Wunsch weiter", async () => {
  const assets = Array.from({ length: 60 }, (_, i) => hit("space-boys", `Asset ${i}`));
  const state = { loggedIn: true, projects: [SPACE], assets, failing: [] as string[] };
  const calls = fakeServer(state);
  renderApp("/bibliothek?project=space-boys");
  const page = await main();
  await waitFor(() => expect(cards(page)).toHaveLength(48));

  state.failing = ["GET /search"];
  scrollToEnd();
  const alert = await page.findByRole("alert");
  expect(cards(page)).toHaveLength(48);

  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(cards(page)).toHaveLength(60));
  expect(page.queryByRole("alert")).toBeNull();
  expect(lastSearch(calls)?.get("cursor")).toBe("48");
});

// Den Leerzustand der Projektseite prüft `cast.test.tsx` (die Projektseite ist die Besetzung, ADR 0025).
test("leere Zustände: Projekt ohne Assets, Suche ohne Treffer mit Zurücksetzen", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE, MOON], assets: [HULL] });
  const router = renderApp("/bibliothek?project=moon-base");
  const page = await main();
  await page.findByText("No assets yet");
  expect(page.queryByRole("button", { name: "Clear search and filters" })).toBeNull();

  router.history.push("/bibliothek?q=gibtsnicht&type=image");
  await page.findByText("No matching assets");
  fireEvent.click(page.getByRole("button", { name: "Clear search and filters" }));
  await waitFor(() => expect(cards(page)).toEqual(["Hull"]));
  expect(router.state.location.search).toEqual({});
});

test("leere Suche über alle Projekte: der Hinweis spricht nicht von „diesem Projekt“", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [] });
  renderApp("/bibliothek");
  const page = await main();

  await page.findByText("No assets yet");
  expect(page.getByText("Assets from all projects appear here.")).toBeTruthy();
  expect(page.queryByText(/this project/)).toBeNull();
});

test("Ladezustand als Skeleton, bis die erste Seite da ist", async () => {
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [HULL] });
  renderApp("/bibliothek?project=space-boys");
  const page = await main();
  expect(await page.findAllByRole("status", { name: "Loading …" })).toBeTruthy();
  await waitFor(() => expect(cards(page)).toEqual(["Hull"]));
  expect(page.queryByRole("status", { name: "Loading …" })).toBeNull();
});
