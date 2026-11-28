import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { SetPick } from "./components/sets/set-pick";
import {
  type Call,
  candidate,
  castEntry,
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
    // Die Projektseite ist die Besetzung (ADR 0025): Hull steht dort als Zeile, das Set nicht.
    cast: { "space-boys": { items: [castEntry("space-boys", "Hull")] } },
    ...extra,
  });

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden.
test("Projektansicht: der Reiter „Assets“ ist ein Link und aktiv, einen Reiter für Sets gibt es nicht mehr (ADR 0025)", async () => {
  server();
  renderApp("/p/space-boys");
  const page = await main();

  await page.findByRole("heading", { name: "Space Boys", level: 1 });
  const tabs = screen.getByRole("navigation", { name: "Project views" });
  const assets = within(tabs).getByRole("link", { name: "Assets" });
  expect(assets.getAttribute("href")).toBe("/p/space-boys");
  expect(assets.getAttribute("aria-current")).toBe("page");
  expect(within(tabs).queryByRole("link", { name: "Candidate sets" })).toBeNull();
  // Die Besetzung zeigt die Assets; Sets mit Ziel haben keine eigene Zeile (das entscheidet der Server).
  await page.findByRole("link", { name: "Hull" });
}, 30_000);

test("Reiter: Der aktive trägt aria-current auch mit Suchparametern der Asset-Ansicht in der Adresse", async () => {
  server();
  for (const search of ["?q=hull", "?type=image&sort=name", "?openComments=true&archived=true"]) {
    const router = renderApp(`/p/space-boys${search}`);
    await main();
    const tabs = await screen.findByRole("navigation", { name: "Project views" });
    const assets = within(tabs).getByRole("link", { name: "Assets" });
    await waitFor(() => expect(assets.getAttribute("aria-current"), search).toBe("page"));
    // Der aktive Reiter ist auch der gezeigte (Unterstreichung), nicht nur der markierte.
    expect(assets.className).toContain("border-primary");
    expect(router.state.location.pathname).toBe("/p/space-boys");
    cleanup();
  }
}, 15_000); // drei Seiten nacheinander rendern

test("die alte Adresse /p/<projekt>/sets leitet auf die Projektseite um, ohne die Liste zu laden", async () => {
  const calls = server();
  const router = renderApp("/p/space-boys/sets");
  const page = await main();

  await page.findByRole("link", { name: "Hull" });
  expect(router.state.location.pathname).toBe("/p/space-boys");
  expect(calls.filter((c) => c.route === "GET /projects/space-boys/candidate-sets")).toEqual([]);
});

test("nach einer Entscheidung `picked` sagen Zeile und Vorschau „Picked“, auf Deutsch „Gewählt“", async () => {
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
