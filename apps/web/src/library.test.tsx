import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readRecent } from "./lib/recent";
import {
  type Call,
  candidate,
  chooseFilter,
  fakeServer,
  hit,
  hitNames,
  hitRow,
  libraryFilters,
  project,
  renderApp,
  sortBy,
  type,
  version,
} from "./test-utils";

const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;
const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;

const SPACE = project("space-boys", { name: "Space Boys" });
const MOON = project("moon-base", { name: "Moon Base" });

/** Drei Audio-Assets: freigegeben mit zwei Treffern in Beschreibung und Tags, in Prüfung mit einem, verworfen. */
const HANGAR = hit("space-boys", "Hangar Ambience", {
  type: "audio",
  status: "approved",
  currentVersion: 2,
  description: "A calm ambient pad for the hangar, space atmosphere, loops seamlessly.",
  tags: ["audio/ambient", "calm", "space"],
  highlights: {
    description: "A <mark>calm</mark> ambient pad for the hangar, <mark>space</mark> atmosphere",
    tags: "audio/ambient <mark>calm</mark> <mark>space</mark>",
  },
  matchedTerms: { description: ["calm", "space"], tags: ["calm", "space"] },
  updatedAt: "2026-01-02T00:00:00.000Z",
  creator: COMFY,
  // Das Spiel benutzt noch v1, die aktuelle ist v2 (ADR 0023).
  usage: { state: "in_game", versions: [1], modified: false },
});
const DRONE = hit("space-boys", "Space Drone", {
  type: "audio",
  status: "review",
  description: "Dark drone layer for tension scenes.",
  tags: ["audio/drone", "space"],
  highlights: { name: "<mark>Space</mark> Drone", tags: "audio/drone <mark>space</mark>" },
  matchedTerms: { name: ["space"], tags: ["space"] },
  creator: RAINER,
});
const OLD = hit("moon-base", "Old Pad", {
  type: "audio",
  status: "rejected",
  description: "calm but too loud",
  tags: ["calm"],
});
const ANCHOR = hit("space-boys", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  status: null,
  currentVersion: 5,
  description: "calm anchor variants",
  creator: COMFY,
  counts: { total: 5, kept: 0 },
  pick: 4,
});
const ALL = [DRONE, OLD, HANGAR, ANCHOR];

const WAV = {
  path: "hangar.wav",
  sha256: "a".repeat(64),
  role: "main",
  size: 5_000_000,
  mime: "audio/wav",
} as const;

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
});

/** Der Text aller Ansagen (`aria-live`) der Seite. */
const announced = () =>
  [...document.querySelectorAll("[aria-live]")].map((el) => el.textContent).join("|");
/** Die Taste drücken, wie ein Mensch auf der Seite ohne Fokus in einem Feld. */
const key = (k: string) => fireEvent.keyDown(document.body, { key: k });
/** Die Zeile mit dem Cursor. */
const cursorRow = () =>
  document.querySelector('[role="row"][aria-current]')?.getAttribute("data-hit-id");

const searches = (calls: Call[]) => calls.filter((c) => c.route === "GET /search");
const lastSearch = (calls: Call[]) => Object.fromEntries(searches(calls).at(-1)?.query ?? []);
const main = async () => within(await screen.findByRole("main"));

const server = (assets = ALL) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets,
    versions: {
      set1: [1, 2, 3, 4, 5].map((n) => candidate("set1", n)),
      [HANGAR.id]: [
        version(HANGAR.id, 1),
        version(HANGAR.id, 2, {
          files: [WAV],
          creator: COMFY,
          provenance: { tool: "comfyui" },
        }),
      ],
      [DRONE.id]: [version(DRONE.id, 1, { files: [{ ...WAV, path: "drone.wav" }] })],
    },
  });

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden (siehe
// assets.test.tsx). Darum ein großzügiges Timeout; die 5 s des Standards bleiben für alle anderen.
test("Trefferliste als Tabelle: Name mit Projekt, Beschreibung mit Treffern, Tags, Status mit Version", async () => {
  server();
  renderApp("/bibliothek?q=calm+space&view=list");
  const page = await main();

  const table = await page.findByRole("table", { name: "Hits" });
  // Freigegebene zuerst, dann in Prüfung; verworfene sind ausgeblendet, das Set zählt wie ein Entwurf.
  await waitFor(() => expect(hitNames()).toEqual(["Hangar Ambience", "Space Drone", "Anchor Run"]));
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Select", "Preview", "Name and description", "Creator", "Status", "Activity"]);

  const hangar = hitRow("Hangar Ambience");
  const link = hangar.getByRole("link", { name: "Hangar Ambience" });
  expect(link.getAttribute("href")).toBe("/p/space-boys/a/hangar-ambience");
  expect(hangar.getByRole("link", { name: "Space Boys" }).getAttribute("href")).toBe(
    "/p/space-boys",
  );
  // Treffer als <mark>, in Beschreibung und Tags; der Rest bleibt Text.
  expect(hangar.getAllByText(/^(calm|space)$/, { selector: "mark" })).toHaveLength(4);
  expect(hangar.getByText("Matches in description and tags")).toBeTruthy();
  expect(hangar.getByText("Approved")).toBeTruthy();
  expect(hangar.getByText("v2")).toBeTruthy();
  expect(hangar.getByText("Game uses v1")).toBeTruthy();
  expect(hangar.getByText("Audio")).toBeTruthy();
  expect(hangar.getAllByRole("listitem", { name: "" }).map((li) => li.textContent)).toEqual([
    "audio/ambient",
    "calm",
    "space",
  ]);

  expect(hitRow("Space Drone").getByText("Matches in name and tags")).toBeTruthy();
  expect(hitRow("Space Drone").getByText("In review")).toBeTruthy();
}, 30_000);

test("Kandidaten-Set in der Liste: Marke „Candidate set“, Zahl der Kandidaten, kein Status, Link zum Kontaktabzug", async () => {
  server();
  renderApp("/bibliothek");
  await waitFor(() => expect(hitNames()).toContain("Anchor Run"));

  const set = hitRow("Anchor Run");
  expect(set.getByRole("link", { name: "Anchor Run" }).getAttribute("href")).toBe(
    "/p/space-boys/sets/anchor-run",
  );
  expect(set.getByText("Candidate set")).toBeTruthy();
  expect(set.getByText("5 candidates")).toBeTruthy();
  for (const status of ["Draft", "In review", "Approved", "Rejected"]) {
    expect(set.queryByText(status)).toBeNull();
  }
});

test("Ersteller und Wahl kommen aus dem Treffer: Form nach der Art des Benutzers, keine Anfrage je Set", async () => {
  const unknown = hit("space-boys", "Token Pad", { type: "audio" }); // ohne Ersteller (Admin-Token)
  // Ein Set, über das ein Mensch entschieden hat.
  const decided = hit("space-boys", "Wing Run", {
    id: "set2",
    kind: "candidate_set",
    status: null,
    currentVersion: 3,
    counts: { total: 3, kept: 0 },
    pick: 2,
    decision: "picked",
  });
  const calls = server([HANGAR, DRONE, ANCHOR, unknown, decided]);
  renderApp("/bibliothek?view=list");
  await waitFor(() => expect(hitNames()).toHaveLength(5));

  // Agent: abgerundetes Quadrat mit Roboter-Symbol und Name; die Art steht auch für Screenreader da.
  const agent = hitRow("Hangar Ambience").getByRole("img", { name: "Agent" });
  expect(hitRow("Hangar Ambience").getByText("ComfyUI Bot")).toBeTruthy();
  expect(agent.className).toContain("rounded-[5px]");
  expect(agent.className).not.toContain("rounded-full");
  expect(agent.querySelector("svg")).not.toBeNull();
  // Mensch: Kreis mit dem Anfangsbuchstaben.
  const human = hitRow("Space Drone").getByRole("img", { name: "Person" });
  expect(hitRow("Space Drone").getByText("Rainer")).toBeTruthy();
  expect(human.className).toContain("rounded-full");
  expect(human.textContent).toBe("R");
  // Ein Set hat den Ersteller seines ersten Kandidaten und die Wahl (ADR 0020); Markierungen zählen nicht mehr. Ohne
  // Entscheidung ist die Wahl der Favorit des Agenten, „Picked“ heißt sie erst danach (ADR 0021).
  expect(hitRow("Anchor Run").getByRole("img", { name: "Agent" })).toBeTruthy();
  expect(hitRow("Anchor Run").getByText("Agent's favorite: #4")).toBeTruthy();
  expect(hitRow("Anchor Run").queryByText(/Picked/)).toBeNull();
  expect(hitRow("Anchor Run").queryByText(/favorited/)).toBeNull();
  expect(hitRow("Wing Run").getByText("Picked: #2")).toBeTruthy();
  expect(hitRow("Wing Run").queryByText(/favorite/)).toBeNull();
  // Ohne Ersteller steht keine Marke da.
  expect(hitRow("Token Pad").queryByRole("img")).toBeNull();
  // Nichts davon braucht eine Anfrage je Zeile.
  expect(calls.filter((c) => c.route.includes("/candidate-sets/"))).toEqual([]);
  expect(calls.filter((c) => c.route.startsWith("GET /assets/"))).toEqual([]);
});

test("Suche nach Bedarf: ein Wort genügt, Freigegebene zuerst; die Standardwerte stehen nicht in der Adresse", async () => {
  const calls = server();
  const router = renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(hitNames()).toEqual(["Space Drone", "Hangar Ambience", "Anchor Run"]));

  type("Search text", "calm space ambience");
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "calm space ambience" }));
  // Hangar Ambience trifft drei Wörter, Space Drone eines: die Relevanz entscheidet, nicht der Status.
  await waitFor(() => expect(hitNames()).toEqual(["Hangar Ambience", "Space Drone", "Anchor Run"]));
  expect(lastSearch(calls)).toEqual({
    q: "calm space ambience",
    match: "any",
    sort: "relevance",
    kind: "any",
    limit: "48",
  });
  expect(page.getByRole("button", { name: "Sort by: Relevance" })).toBeTruthy();

  // Stichwörter statt Sätze: Der Hinweis hängt am Suchfeld.
  const field = page.getByRole("searchbox", { name: "Search text" });
  const hint = document.getElementById(field.getAttribute("aria-describedby") ?? "");
  expect(hint?.textContent).toBe(
    "Keywords work better than sentences: filler words count as words too.",
  );

  // „Alle Wörter“ verlangt jedes: nur noch das eine Asset mit allen drei.
  fireEvent.click((await libraryFilters()).getByRole("checkbox", { name: "All words must match" }));
  await waitFor(() => expect(hitNames()).toEqual(["Hangar Ambience"]));
  expect(router.state.location.search).toEqual({ q: "calm space ambience", match: "all" });
  expect(lastSearch(calls).match).toBe("all");
  // Mit einem Wort gibt es die Wahl nicht; sie bleibt aber stehen, falls ein zweites Wort folgt.
  type("Search text", "calm");
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "calm", match: "all" }));
  expect(screen.queryByRole("checkbox", { name: "All words must match" })).toBeNull();
});

test("verworfene Treffer sind ausgeblendet, mit Hinweis; der Status „Rejected“ und die Wahl zeigen sie", async () => {
  const calls = server();
  const router = renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(hitNames()).not.toContain("Old Pad"));
  const hide = (await libraryFilters()).getByRole("checkbox", {
    name: "Hide rejected",
  }) as HTMLInputElement;
  expect(hide.checked).toBe(true);
  expect(page.getByText("1 rejected hit hidden")).toBeTruthy();
  expect(page.getByText("3 hits")).toBeTruthy();
  expect(page.getByText("1 approved")).toBeTruthy();

  // Das Ausblenden macht die Oberfläche: Der Server bekommt nichts davon.
  fireEvent.click(hide);
  await waitFor(() => expect(hitNames()).toContain("Old Pad"));
  expect(router.state.location.search).toEqual({ withRejected: true });
  expect(Object.keys(lastSearch(calls))).not.toContain("withRejected");
  expect(hitRow("Old Pad").getByText("Rejected")).toBeTruthy();
  expect(page.queryByText(/hidden/)).toBeNull();
  expect(screen.getByText("Hide rejected", { selector: "label span" })).toBeTruthy();
  // Die Abweichung vom Standard steht als Chip da.
  expect(page.getByRole("button", { name: "Remove filter Rejected shown" })).toBeTruthy();

  // Wieder ausblenden, dann der Hinweis „Show“ und der Filter „Rejected“.
  fireEvent.click(hide);
  await waitFor(() => expect(hitNames()).not.toContain("Old Pad"));
  fireEvent.click(page.getByRole("button", { name: "Show rejected hits" }));
  await waitFor(() => expect(hitNames()).toContain("Old Pad"));
  expect(router.state.location.search).toEqual({ withRejected: true });
  await chooseFilter("Status", "Rejected");
  await waitFor(() => expect(hitNames()).toEqual(["Old Pad"]));
  fireEvent.click(hide); // wieder ausblenden …
  await waitFor(() => expect(router.state.location.search).toEqual({ status: "rejected" }));
  expect(hitNames()).toEqual(["Old Pad"]); // … aber wer „Rejected“ verlangt, bekommt sie
});

test("Facetten: Projekt, Typ und Sortierung stehen in der Adresse und gehen an den Server", async () => {
  const calls = server();
  const router = renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));

  const project = (await libraryFilters()).getByLabelText("Project") as HTMLSelectElement;
  expect([...project.options].map((o) => o.textContent)).toEqual([
    "All projects",
    "Moon Base",
    "Space Boys",
  ]);
  fireEvent.change(project, { target: { value: "space-boys" } });
  await waitFor(() => expect(router.state.location.search).toEqual({ project: "space-boys" }));
  expect(lastSearch(calls).project).toBe("space-boys");

  await chooseFilter("Type", "Audio");
  await waitFor(() => expect(hitNames()).toEqual(["Space Drone", "Hangar Ambience"]));
  // Der Knopf zählt die Filter; das Projekt steht als Chip mit Namen da, zählt aber nicht.
  expect(screen.getByRole("button", { name: "Filters (1)" })).toBeTruthy();
  expect(page.getByRole("button", { name: "Remove filter Project: Space Boys" })).toBeTruthy();
  expect(page.getByRole("button", { name: "Remove filter Type: Audio" })).toBeTruthy();
  expect(router.state.location.search).toEqual({ project: "space-boys", type: "audio" });
  // Das Projekt ist eine Facette, kein Filter: Es zählt nicht, „Reset filters“ lässt es stehen.
  fireEvent.click(page.getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ project: "space-boys" }));

  fireEvent.keyDown(page.getByRole("button", { name: "Sort by: Newest first" }), { key: "Enter" });
  const sorts = await screen.findAllByRole("menuitemradio");
  expect(sorts.map((o) => o.textContent)).toEqual([
    "Relevance",
    "Newest first",
    "Latest activity",
    "Name (A–Z)",
    "Approved first",
  ]);
  // Relevanz braucht einen Suchbegriff.
  expect(sorts[0]?.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Approved first" }));
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ project: "space-boys", sort: "approved" }),
  );
  await waitFor(() => expect(hitNames()).toEqual(["Hangar Ambience", "Space Drone", "Anchor Run"]));
});

test("„Filters (1)“ mit „alle Wörter“: „Reset filters“ steht da und nimmt es zurück, der Suchbegriff bleibt", async () => {
  server();
  const router = renderApp("/bibliothek?q=space+drone&match=all");
  const page = await main();
  expect(await screen.findByRole("button", { name: "Filters (1)" })).toBeTruthy();
  fireEvent.click(page.getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ q: "space drone" }));
  expect(screen.getByRole("button", { name: "Filters" })).toBeTruthy();
  expect(page.queryByRole("button", { name: "Reset filters" })).toBeNull();
});

test("Auswahl: Leiste mit Zahl und Namen, Referenzen kopieren, Herunterladen nur bei einem Asset, Ansage", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  server();
  renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  expect(page.queryByRole("region", { name: "Selection" })).toBeNull();

  fireEvent.click(page.getByRole("checkbox", { name: "Select Hangar Ambience" }));
  const bar = within(await page.findByRole("region", { name: "Selection" }));
  expect(bar.getByText("1 selected")).toBeTruthy();
  expect(bar.getByText("Hangar Ambience")).toBeTruthy();
  expect(announced()).toContain("1 selected: Hangar Ambience");
  // Ein Asset: Herunterladen ist ein Link auf die Hauptdatei der aktuellen Version.
  const download = await bar.findByRole("link", { name: "Download" });
  expect(download.getAttribute("href")).toBe(
    `/api/v1/assets/${HANGAR.id}/versions/2/files/hangar.wav`,
  );
  expect(download.hasAttribute("download")).toBe(true);

  fireEvent.click(page.getByRole("checkbox", { name: "Select Space Drone" }));
  expect(bar.getByText("2 selected")).toBeTruthy();
  expect(bar.getByText("Hangar Ambience, Space Drone")).toBeTruthy();
  expect(announced()).toContain("2 selected: Hangar Ambience, Space Drone");
  // Bei mehreren gibt es kein Herunterladen, aber der Hinweis sagt, warum.
  expect(bar.queryByRole("link", { name: "Download" })).toBeNull();
  const disabled = bar.getByRole("button", { name: "Download" });
  expect(disabled.getAttribute("aria-disabled")).toBe("true");
  expect(disabled.getAttribute("title")).toBe("Download works for one asset at a time");

  // Eine Zeile je Eintrag, in der Reihenfolge der Auswahl.
  fireEvent.click(bar.getByRole("button", { name: "Copy reference" }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("space-boys/hangar-ambience\nspace-boys/space-drone"),
  );

  // Die Auswahl überlebt eine neue Suche: Die Referenzen bleiben gültig, auch wenn der Treffer nicht mehr dasteht.
  type("Search text", "anchor");
  await waitFor(() => expect(hitNames()).toEqual(["Anchor Run"]));
  expect(bar.getByText("2 selected")).toBeTruthy();
  expect(
    (page.getByRole("checkbox", { name: "Select Anchor Run" }) as HTMLInputElement).checked,
  ).toBe(false);

  fireEvent.click(bar.getByRole("button", { name: "Clear selection" }));
  expect(page.queryByRole("region", { name: "Selection" })).toBeNull();
  expect(announced()).toContain("Nothing selected");
});

test("Tastatur: j und k bewegen den Cursor, x wählt, die Leertaste zeigt die Vorschau, Enter öffnet, Esc schließt", async () => {
  server();
  const router = renderApp("/bibliothek?view=list");
  const page = await main();
  await waitFor(() => expect(hitNames()).toEqual(["Space Drone", "Hangar Ambience", "Anchor Run"]));

  // Ohne Wahl ist der erste Treffer der Cursor: Die Leertaste wirkt gleich.
  expect(cursorRow()).toBe(DRONE.id);
  key("j");
  expect(cursorRow()).toBe(HANGAR.id);
  expect(announced()).toContain("Hangar Ambience, 2 of 3");
  key("j");
  key("j"); // am Ende bleibt er stehen
  expect(cursorRow()).toBe(ANCHOR.id);
  key("k");
  expect(cursorRow()).toBe(HANGAR.id);

  key("x");
  expect(
    (page.getByRole("checkbox", { name: "Select Hangar Ambience" }) as HTMLInputElement).checked,
  ).toBe(true);
  expect(announced()).toContain("1 selected: Hangar Ambience");
  key("x");
  expect(page.queryByRole("region", { name: "Selection" })).toBeNull();

  // Die Vorschau folgt dem Cursor und schließt mit Esc; die Leertaste öffnet und schließt sie.
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();
  key(" ");
  const preview = within(await page.findByRole("complementary", { name: "Preview" }));
  expect(preview.getByRole("heading", { name: "Hangar Ambience" })).toBeTruthy();
  key("j");
  expect(await preview.findByRole("heading", { name: "Anchor Run" })).toBeTruthy();
  // Dieselbe Tafel, kein neuer Aufbau: Ein Fokus darin ginge sonst verloren.
  expect(page.getByRole("complementary", { name: "Preview" })).toBe(
    preview.getByRole("heading", { name: "Anchor Run" }).closest("aside"),
  );
  key("Escape");
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();
  key(" ");
  await page.findByRole("complementary", { name: "Preview" });
  key(" ");
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();

  // Enter öffnet den Treffer am Cursor: ein Set führt zum Kontaktabzug.
  key("Enter");
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/space-boys/sets/anchor-run"));
});

test("Tastatur: im Suchfeld führt ↓ zu den Treffern, Tasten im Feld gehören ihm", async () => {
  server();
  renderApp("/bibliothek?view=list");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));

  const field = page.getByRole("searchbox", { name: "Search text" });
  field.focus();
  // Im Feld sind `j`, `x` und Leertaste Text, keine Kürzel.
  fireEvent.keyDown(field, { key: "j" });
  fireEvent.keyDown(field, { key: " " });
  expect(cursorRow()).toBe(DRONE.id);
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();

  fireEvent.keyDown(field, { key: "ArrowDown" });
  expect(document.activeElement?.getAttribute("data-hit-name")).toBe("Space Drone");
  // Der Fokus in der Liste macht die Zeile zum Cursor, und `j` zieht ihn mit.
  fireEvent.keyDown(document.activeElement as Element, { key: "j" });
  expect(cursorRow()).toBe(HANGAR.id);
  expect(document.activeElement?.getAttribute("data-hit-name")).toBe("Hangar Ambience");
});

test("Vorschau eines Bildes: Angaben, Referenz, Öffnen und Herunterladen; der Knopf öffnet sie mit Fokus und Esc bringt ihn zurück", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const hull = hit("space-boys", "Hull", {
    tags: ["schiff"],
    status: "approved",
    thumbnailSha256: "c".repeat(64),
    creator: COMFY,
  });
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [hull],
    versions: {
      [hull.id]: [
        version(hull.id, 1, {
          metadata: {
            auto: {
              image: { width: 1024, height: 768, format: "png" },
              generator: { tool: "comfyui", model: "sdxl", prompt: "lowpoly hull" },
            },
          },
        }),
      ],
    },
  });
  renderApp("/bibliothek?view=list");
  const page = await main();
  await waitFor(() => expect(hitNames()).toEqual(["Hull"]));

  const opener = page.getByRole("button", { name: "Preview of Hull" });
  fireEvent.click(opener);
  const panel = page.getByRole("complementary", { name: "Preview" });
  const preview = within(panel);
  // Der Fokus geht auf die Überschrift (Tastatur und Screenreader folgen der Vorschau).
  expect(document.activeElement).toBe(preview.getByRole("heading", { name: "Hull" }));
  // Bis die Version da ist, steht das Thumbnail; dann das Bild selbst.
  const image = await preview.findByRole("img", { name: "Hull" });
  expect(image.getAttribute("src")).toBe(`/api/v1/assets/${hull.id}/versions/1/files/hull.png`);
  expect(await preview.findByText("1,024 × 768 px")).toBeTruthy();
  expect(preview.getByText("PNG")).toBeTruthy();
  expect(preview.getByText("ComfyUI · sdxl")).toBeTruthy();
  expect(preview.getByText("lowpoly hull")).toBeTruthy();
  // Der Ersteller kommt vom Treffer: Agenten sind Quadrate, die Art steht auch für Screenreader da.
  expect(preview.getByText("ComfyUI Bot")).toBeTruthy();
  expect(preview.getByRole("img", { name: "Agent" })).toBeTruthy();
  expect(preview.getByText("space-boys/hull")).toBeTruthy();
  expect(preview.getByRole("link", { name: "Open" }).getAttribute("href")).toBe(
    "/p/space-boys/a/hull",
  );
  expect(preview.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${hull.id}/versions/1/files/hull.png`,
  );
  fireEvent.click(preview.getByRole("button", { name: "Copy reference" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("space-boys/hull"));

  // Esc schließt; lag der Fokus in der Vorschau, kehrt er zum Knopf zurück.
  key("Escape");
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();
  expect(document.activeElement).toBe(opener);

  fireEvent.click(opener);
  fireEvent.click(
    within(page.getByRole("complementary", { name: "Preview" })).getByRole("button", {
      name: "Close preview",
    }),
  );
  expect(page.queryByRole("complementary", { name: "Preview" })).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("Vorschau von Audio spielt die Datei ab, die eines Sets zeigt Zahl und Wahl aus dem Treffer", async () => {
  // jsdom kennt keine Audioformate; der Browser sagt „maybe“.
  const canPlay = vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
  const calls = server();
  renderApp("/bibliothek?view=list");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));

  fireEvent.click(page.getByRole("button", { name: "Preview of Hangar Ambience" }));
  const audio = within(page.getByRole("complementary", { name: "Preview" }));
  // Der Player der Detailseite mit Name, Typ und Größe der Datei; die Waveform folgt (F-35).
  const player = within(await audio.findByRole("region", { name: "Audio player" }));
  expect(player.getByText("hangar.wav")).toBeTruthy();
  expect(player.getByText("audio/wav · 4.8 MB")).toBeTruthy();
  expect(document.querySelector("[data-quick-look] audio")?.getAttribute("src")).toBe(
    `/api/v1/assets/${HANGAR.id}/versions/2/files/hangar.wav`,
  );
  expect(audio.getByText("Version 2")).toBeTruthy();
  canPlay.mockRestore();

  fireEvent.click(page.getByRole("button", { name: "Preview of Anchor Run" }));
  const set = within(page.getByRole("complementary", { name: "Preview" }));
  expect(set.getByText("Agent's favorite: #4")).toBeTruthy();
  expect(set.getByText("ComfyUI Bot")).toBeTruthy();
  expect(set.getByText("Candidate set")).toBeTruthy();
  expect(set.getByText("5 candidates")).toBeTruthy();
  expect(set.getByRole("link", { name: "Open contact sheet" }).getAttribute("href")).toBe(
    "/p/space-boys/sets/anchor-run",
  );
  expect(set.queryByRole("link", { name: "Download" })).toBeNull();
  // Zähler und Ersteller des Sets stehen im Treffer: Die Vorschau fragt das Set nicht ab.
  expect(calls.filter((c) => c.route.includes("/candidate-sets/"))).toEqual([]);
});

test("Agent-Sicht: der Befehl folgt der Suche, ist kopierbar und nennt, was die CLI nicht kennt", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  server();
  const router = renderApp("/bibliothek?q=calm+space&type=audio&status=approved&creator=comfy-bot");
  const page = await main();
  const agent = within(await page.findByRole("region", { name: "Agent view" }));

  const command = 'kiste search "calm space" --type audio --status approved --any --kind any';
  expect(agent.getByText(command)).toBeTruthy();
  expect(agent.getByText("The CLI does not know these filters: Creator.")).toBeTruthy();
  fireEvent.click(agent.getByRole("button", { name: "Copy command" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(command));

  // Er folgt dem Zustand: andere Wörter, „alle Wörter“, andere Sortierung, Art Sets.
  type("Search text", "calm");
  await waitFor(() => expect(router.state.location.search.q).toBe("calm"));
  await sortBy("Relevance");
  await waitFor(() => expect(router.state.location.search.sort).toBe("relevance"));
  await chooseFilter("Kind", "Sets");
  await waitFor(() =>
    expect(
      agent.getByText('kiste search "calm" --type audio --any --kind candidate_set'),
    ).toBeTruthy(),
  );
});

test("Agent-Sicht: mit Projekt in der Adresse steht das Projekt im Befehl", async () => {
  server();
  renderApp("/bibliothek?project=space-boys&q=hull");
  const page = await main();
  const agent = within(await page.findByRole("region", { name: "Agent view" }));
  expect(agent.getByText('kiste search "hull" --project space-boys --any --kind any')).toBeTruthy();
});

test("Brief „Nichts Passendes dabei?“: Text aus Suchtext, Typ und Referenzen, vor dem Kopieren bearbeitbar, startet nichts", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const calls = server();
  renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  // Ohne Suchtext gibt es keinen Brief.
  expect(page.queryByRole("region", { name: "Nothing suitable?" })).toBeNull();

  type("Search text", "calm space ambience");
  await chooseFilter("Type", "Audio");
  const region = within(await page.findByRole("region", { name: "Nothing suitable?" }));
  const brief = region.getByRole("textbox", { name: "Brief" }) as HTMLTextAreaElement;
  await waitFor(() =>
    expect(brief.value).toBe(
      [
        "Create a new asset: calm space ambience",
        "Type: Audio",
        'Deliver the results as a candidate set in Kiste: kiste set create <project> "<name>, run 1"',
      ].join("\n"),
    ),
  );
  expect(region.getByText(/Nothing is assigned or started/)).toBeTruthy();

  // Gewählte Treffer werden Referenzen, ihr Projekt das Ziel.
  await waitFor(() => expect(hitNames()).toContain("Hangar Ambience"));
  fireEvent.click(page.getByRole("checkbox", { name: "Select Hangar Ambience" }));
  await waitFor(() =>
    expect(brief.value).toContain(
      "References (for orientation, do not copy): space-boys/hangar-ambience",
    ),
  );
  expect(brief.value).toContain('kiste set create space-boys "');

  // Wer den Text ändert, behält ihn, auch wenn sich die Suche ändert; „Reset text“ kehrt zur Vorlage zurück.
  fireEvent.change(brief, { target: { value: "Mein Auftrag" } });
  type("Search text", "calm space");
  await waitFor(() => expect(hitNames()).not.toHaveLength(0));
  expect(brief.value).toBe("Mein Auftrag");
  fireEvent.click(region.getByRole("button", { name: "Copy brief" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("Mein Auftrag"));
  fireEvent.click(region.getByRole("button", { name: "Reset text" }));
  expect(brief.value).toContain("Create a new asset: calm space");
  expect(region.queryByRole("button", { name: "Reset text" })).toBeNull();

  // Kiste startet nichts und weist nichts zu: Es gibt nur lesende Anfragen.
  expect(calls.filter((c) => !c.route.startsWith("GET "))).toEqual([]);
});

test("Zuletzt angesehen: ohne Suchtext eine Reihe der zuletzt geöffneten Assets, aus dem Browser", async () => {
  localStorage.setItem(
    "kiste.user.u1.recent",
    JSON.stringify([
      { project: "space-boys", slug: "hangar-ambience", name: "Hangar Ambience", type: "audio" },
      {
        project: "moon-base",
        slug: "old-pad",
        name: "Old Pad",
        type: "audio",
        thumbnailSha256: "b".repeat(64),
      },
    ]),
  );
  server();
  renderApp("/bibliothek");
  const page = await main();
  const section = await page.findByRole("region", { name: "Recently viewed" });
  const recent = within(section);
  const links = recent.getAllByRole("link");
  expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    ["Hangar Ambience", "/p/space-boys/a/hangar-ambience"],
    ["Old Pad", "/p/moon-base/a/old-pad"],
  ]);
  expect([...section.querySelectorAll("img")].map((img) => img.getAttribute("src"))).toEqual([
    `/api/v1/blobs/${"b".repeat(64)}`,
  ]);

  // Mit einem Projekt nur dessen Assets, mit Suchtext gar nicht.
  fireEvent.change((await libraryFilters()).getByLabelText("Project"), {
    target: { value: "moon-base" },
  });
  await waitFor(() => expect(recent.queryByRole("link", { name: "Hangar Ambience" })).toBeNull());
  expect(recent.getByRole("link", { name: "Old Pad" })).toBeTruthy();
  type("Search text", "calm");
  await waitFor(() => expect(page.queryByRole("region", { name: "Recently viewed" })).toBeNull());
});

test("Zuletzt angesehen: Die Asset-Seite merkt sich das Asset, ein Set nicht", async () => {
  server();
  renderApp("/p/space-boys/a/hangar-ambience");
  await screen.findByRole("heading", { name: "Hangar Ambience", level: 1 });
  expect(readRecent("u1")).toEqual([
    {
      project: "space-boys",
      slug: "hangar-ambience",
      name: "Hangar Ambience",
      type: "audio",
      thumbnailSha256: undefined,
    },
  ]);
  cleanup();

  renderApp("/p/space-boys/a/anchor-run");
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  expect(readRecent("u1").map((r) => r.slug)).toEqual(["hangar-ambience"]);
});

test("Raster als Standard, Tabelle als zweite Darstellung: Karten mit Auswahl und Cursor, steht in der Adresse", async () => {
  server();
  const router = renderApp("/bibliothek?view=list");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  expect(page.queryByRole("list", { name: "Hits" })).toBeNull();

  fireEvent.click(page.getByRole("radio", { name: "Grid" }));
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  // Keine Tabelle mehr, dieselben Treffer als Karten; Kästchen und Cursor wirken wie in der Tabelle.
  expect(page.queryByRole("table")).toBeNull();
  expect(hitNames()).toEqual(["Space Drone", "Hangar Ambience", "Anchor Run"]);
  const hangar = hitRow("Hangar Ambience");
  expect(hangar.getByText("Approved")).toBeTruthy();
  expect(hitRow("Anchor Run").getByText("Candidate set")).toBeTruthy();
  expect(hitRow("Anchor Run").getByText("Agent's favorite: #4")).toBeTruthy();
  // Der Ersteller steht auch auf den Karten, in der Form nach der Art: Agent ein Quadrat, Mensch ein Kreis.
  expect(hangar.getByText("ComfyUI Bot")).toBeTruthy();
  expect(hangar.getByRole("img", { name: "Agent" }).className).toContain("rounded-[7px]");
  expect(hitRow("Anchor Run").getByText("ComfyUI Bot")).toBeTruthy();
  expect(hitRow("Anchor Run").getByRole("img", { name: "Agent" })).toBeTruthy();
  expect(hitRow("Space Drone").getByRole("img", { name: "Person" }).className).toContain(
    "rounded-full",
  );
  fireEvent.click(hangar.getByRole("checkbox", { name: "Select Hangar Ambience" }));
  expect(await page.findByRole("region", { name: "Selection" })).toBeTruthy();
  key("j");
  expect(document.querySelector("li[aria-current]")?.getAttribute("data-hit-id")).toBe(HANGAR.id);

  fireEvent.click(page.getByRole("radio", { name: "List" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ view: "list" }));
  expect(await page.findByRole("table", { name: "Hits" })).toBeTruthy();
  expect(
    (page.getByRole("checkbox", { name: "Select Hangar Ambience" }) as HTMLInputElement).checked,
  ).toBe(true);
});

test("Filter als Chips: jeder aktive Filter steht mit seinem Wert da und ist einzeln entfernbar", async () => {
  server();
  const router = renderApp(
    "/bibliothek?q=calm+space&match=all&project=space-boys&type=audio&status=approved&inGame=in_game&tag=calm&creator=comfy-bot&from=2026-01-01&to=2026-02-01&openComments=true&withRejected=true&archived=true&deletionSuggested=true&trash=true",
  );
  const page = await main();
  const chips = within(await page.findByRole("list", { name: "Active filters" }));
  expect(chips.getAllByRole("button").map((chip) => chip.getAttribute("aria-label"))).toEqual([
    "Remove filter Project: Space Boys",
    "Remove filter Type: Audio",
    "Remove filter Status: Approved",
    "Remove filter In the game",
    "Remove filter Tag: calm",
    "Remove filter Creator: comfy-bot",
    "Remove filter Created: Jan 1, 2026 – Feb 1, 2026",
    "Remove filter All words",
    "Remove filter With open comments",
    "Remove filter Rejected shown",
    "Remove filter Archived shown",
    "Remove filter Deletion suggestions",
    "Remove filter Trash",
  ]);
  // Der Knopf zählt die Chips ohne das Projekt (es ist kein Filter, siehe `FILTER_KEYS`).
  const button = page.getByRole("button", { name: "Filters (12)" });

  // Ein Chip entfernt nur seinen Filter; der Fokus geht auf „Filter“, nicht an den Seitenanfang.
  fireEvent.click(chips.getByRole("button", { name: "Remove filter Tag: calm" }));
  await waitFor(() => expect(router.state.location.search.tag).toBeUndefined());
  expect(router.state.location.search.creator).toBe("comfy-bot");
  expect(document.activeElement).toBe(button);
  // Der Zeitraum ist ein Chip für beide Daten.
  fireEvent.click(chips.getByRole("button", { name: /^Remove filter Created/ }));
  await waitFor(() => expect(router.state.location.search.from).toBeUndefined());
  expect(router.state.location.search.to).toBeUndefined();
  fireEvent.click(chips.getByRole("button", { name: "Remove filter Project: Space Boys" }));
  await waitFor(() => expect(router.state.location.search.project).toBeUndefined());

  // Ohne Abweichung vom Standard keine Chips: Verworfene ausgeblendet, ein Wort genügt.
  cleanup();
  renderApp("/bibliothek?q=calm");
  const plain = await main();
  await waitFor(() => expect(hitNames()).not.toHaveLength(0));
  expect(plain.queryByRole("list", { name: "Active filters" })).toBeNull();
  expect(plain.getByRole("button", { name: "Filters" })).toBeTruthy();
});

test("Popover „Filter“ per Tastatur: der Fokus geht hinein, Esc schließt, der Fokus kehrt zum Knopf zurück", async () => {
  server();
  renderApp("/bibliothek");
  const page = await main();
  await waitFor(() => expect(hitNames()).toHaveLength(3));
  // Vor den Treffern nur das Suchfeld und die Knöpfe: Die Filter stehen im Popover.
  expect(screen.queryByRole("radiogroup", { name: "Type" })).toBeNull();
  expect(screen.queryByLabelText("Project")).toBeNull();

  const button = page.getByRole("button", { name: "Filters" });
  button.focus();
  fireEvent.click(button);
  const dialog = await screen.findByRole("dialog", { name: "Filters" });
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  // Jeder Filter steht darin.
  const panel = within(dialog);
  for (const group of ["Kind", "Type", "Status", "In the game"]) {
    expect(panel.getByRole("radiogroup", { name: group })).toBeTruthy();
  }
  for (const label of ["Project", "Creator", "Tag", "Created from", "Created to"]) {
    expect(panel.getByLabelText(label)).toBeTruthy();
  }
  for (const toggle of [
    "With open comments",
    "Hide rejected",
    "Show archived",
    "Deletion suggestions",
    "Trash",
  ]) {
    expect(panel.getByRole("checkbox", { name: toggle })).toBeTruthy();
  }
  fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Filters" })).toBeNull());
  expect(document.activeElement).toBe(button);
});

test("Alte Adressen fragen den Server wie zuvor: Filter, Suchbegriff und Sortierung aus der Adresse", async () => {
  const cases: [string, Record<string, string>][] = [
    ["/bibliothek", { kind: "any", sort: "created" }],
    [
      "/bibliothek?q=calm+space&match=all&sort=approved",
      { q: "calm space", match: "all", kind: "any", sort: "approved" },
    ],
    [
      "/bibliothek?project=space-boys&type=audio&status=review&inGame=never&tag=calm&creator=rainer",
      {
        project: "space-boys",
        kind: "any",
        type: "audio",
        status: "review",
        inGame: "never",
        tag: "calm",
        creator: "rainer",
        sort: "created",
      },
    ],
    [
      "/bibliothek?kind=candidate_set&status=approved&from=2026-01-01&to=2026-02-01&openComments=true",
      {
        kind: "candidate_set",
        from: "2026-01-01",
        to: "2026-02-01",
        openComments: "true",
        sort: "created",
      },
    ],
    [
      "/bibliothek?archived=true&deletionSuggested=true&withRejected=true&view=list",
      { kind: "any", archive: "all", deletionSuggested: "true", sort: "created" },
    ],
    ["/bibliothek?trash=true&archived=true", { kind: "any", archive: "trash", sort: "created" }],
  ];
  for (const [url, query] of cases) {
    const calls = server();
    renderApp(url);
    await waitFor(() => expect(searches(calls)).not.toHaveLength(0));
    expect(lastSearch(calls), url).toEqual({ ...query, limit: "48" });
    cleanup();
  }
});
