import type { Asset, AssetRun, RenditionList, Version } from "@kiste/api";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ASSETS_KEY, assetQuery, renditionsQuery } from "./api";
import { useAssetUpdate } from "./components/asset-detail/use-asset-update";
import {
  assetMenu,
  type Call,
  castEntry,
  chooseAssetAction,
  type FakeState,
  fakeServer,
  hit,
  project,
  refetchOnce,
  renderApp,
  type,
  usageRow,
  version,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const MOON = project("moon-base", { name: "Moon Base" });
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });

const THUMB_1 = "1".repeat(64);
const THUMB_2 = "2".repeat(64);
const HULL = hit("space-boys", "Hull", {
  description: "Hauptrumpf",
  tags: ["schiff"],
  status: "approved",
  currentVersion: 2,
  thumbnailSha256: THUMB_2,
});
// Ein weiteres Asset mit Tags: Quelle der Tag-Vorschläge.
const ANCHOR = hit("space-boys", "Anchor", { tags: ["stil/lowpoly", "schiff", "stil"] });
const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;

const PROMPT = "lowpoly spaceship hull, orange paint";
const V1 = version(HULL.id, 1, {
  note: "first sketch",
  creator: RAINER,
  createdBy: RAINER.id,
  createdAt: "2026-01-01T10:00:00.000Z",
  files: [
    { path: "hull.png", sha256: "a".repeat(64), role: "main", size: 2048, mime: "image/png" },
  ],
  metadata: { auto: { image: { width: 512, height: 512, format: "png", hasAlpha: false } } },
});
const V2 = version(HULL.id, 2, {
  note: "with texture",
  status: "approved",
  creator: COMFY,
  createdBy: COMFY.id,
  createdAt: "2026-01-02T10:00:00.000Z",
  files: [
    {
      path: "hull-v2.png",
      sha256: "b".repeat(64),
      role: "main",
      size: 3 * 1024 * 1024,
      mime: "image/png",
    },
    {
      path: "textures/paint 1.png",
      sha256: "c".repeat(64),
      role: "extra",
      size: 100,
      mime: "image/png",
    },
  ],
  metadata: {
    stil: "lowpoly",
    auto: {
      image: { width: 1024, height: 768, format: "png", hasAlpha: false },
      generator: { tool: "comfyui", prompt: PROMPT, negativePrompt: "blurry", seed: 42, steps: 20 },
    },
  },
  provenance: { tool: "comfyui", sources: ["space-boys/sketch@1"] },
});
const rendition = (sha256: string): RenditionList => ({
  status: "done",
  items: [{ kind: "thumb-256", sha256, source: "generated", size: 900, mime: "image/webp" }],
});
const RENDITIONS = { [`${HULL.id}/1`]: rendition(THUMB_1), [`${HULL.id}/2`]: rendition(THUMB_2) };

const server = (versions: Version[] = [V1, V2], extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON, OLD],
    assets: [HULL, ANCHOR],
    versions: { [HULL.id]: versions },
    renditions: RENDITIONS,
    // Die Projektseite ist die Besetzung (ADR 0025): Hull steht dort als Zeile.
    cast: { "space-boys": { items: [castEntry("space-boys", "Hull")] } },
    ...extra,
  });

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
});

const main = async () => within(await screen.findByRole("main"));
/** Die Seite ist geladen, sobald Kopf und Versionsliste da sind. */
async function detail(path = "/p/space-boys/a/hull") {
  const router = renderApp(path);
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });
  return { router, page };
}
const panel = (page: ReturnType<typeof within>, name: string) =>
  within(page.getByRole("region", { name }));
const routes = (calls: Call[]) => calls.map((c) => c.route);
const calledWith = (calls: Call[], route: string) => calls.find((c) => c.route === route);

// Der erste Test der Datei lädt die Routen-Chunks kalt; auf dem NAS-Runner (viel langsamer, alle Dateien parallel)
// braucht er dafür mehrere Sekunden. Darum ein großzügiges Timeout; die 5 s des Standards bleiben für alle anderen.
test("Detailseite zeigt Kopf, Versionen (neueste zuerst, Mensch/Agent erkennbar) und Dateien", async () => {
  const calls = server();
  const { page } = await detail();

  // Kopf: Projekt, Beschreibung, Typ, Status der angezeigten (aktuellen) Version, Tags.
  expect(page.getByRole("link", { name: "Space Boys" }).getAttribute("href")).toBe("/p/space-boys");
  expect(page.getByText("Hauptrumpf")).toBeTruthy();
  // Typ mit Maßen als Anhänger im Kopf.
  expect(page.getByText(/^Image · 1,024 × 768 px/)).toBeTruthy();
  expect(page.getByText("Showing version 2 (current)")).toBeTruthy();
  expect(page.getByRole("list", { name: "Tags" }).textContent).toBe("schiff");

  // Versionsliste: neueste zuerst, markiert ist die angezeigte; Ersteller mit Art, Datum, Notiz, Status.
  const versions = panel(page, "Versions");
  const items = versions.getAllByRole("listitem");
  expect(items.map((li) => li.textContent)).toEqual([
    expect.stringContaining("Version 2"),
    expect.stringContaining("Version 1"),
  ]);
  const [second, first] = items.map((li) => within(li)) as [
    ReturnType<typeof within>,
    ReturnType<typeof within>,
  ];
  expect(second.getByText("Current")).toBeTruthy();
  expect(second.getByText("Approved")).toBeTruthy();
  expect(second.getByText("ComfyUI Bot")).toBeTruthy();
  expect(second.getByText("(agent)")).toBeTruthy();
  expect(second.getByText("with texture")).toBeTruthy();
  expect(second.getByRole("link", { name: "Version 2" }).getAttribute("aria-current")).toBeTruthy();
  expect(first.getByText("Rainer")).toBeTruthy();
  expect(first.getByText("(person)")).toBeTruthy();
  expect(first.getByText("Draft")).toBeTruthy();
  expect(first.queryByText("Current")).toBeNull();
  expect(first.getByRole("link", { name: "Version 1" }).getAttribute("aria-current")).toBeNull();
  const created = document.querySelector("time[datetime='2026-01-02T10:00:00.000Z']");
  expect(created?.textContent).toMatch(/2026/);

  // Dateien mit Größe und Download (Pfade mit Leerzeichen und `/` korrekt kodiert), Renditions aufgelistet.
  const files = panel(page, "Files");
  expect(files.getByText("hull-v2.png")).toBeTruthy();
  expect(files.getByText("Main file")).toBeTruthy();
  expect(files.getByText("image/png · 3 MB")).toBeTruthy();
  expect(files.getByRole("link", { name: "Download hull-v2.png" }).getAttribute("href")).toBe(
    `/api/v1/assets/${HULL.id}/versions/2/files/hull-v2.png`,
  );
  expect(
    files.getByRole("link", { name: "Download textures/paint 1.png" }).getAttribute("href"),
  ).toBe(`/api/v1/assets/${HULL.id}/versions/2/files/textures/paint%201.png`);
  expect(await files.findByText("thumb-256")).toBeTruthy();
  expect(files.getByText("generated · 900 B")).toBeTruthy();
  expect(files.getByRole("link", { name: "Open rendition thumb-256" }).getAttribute("href")).toBe(
    `/api/v1/blobs/${THUMB_2}`,
  );

  // Der Bild-Viewer zeigt die Hauptdatei mit den Maßen aus den Metadaten; ohne thumb-1024 lädt gleich das Original.
  const viewer = within(await page.findByRole("application", { name: "Image view: Hull" }));
  expect(viewer.getByRole("img", { name: "Hull" }).getAttribute("src")).toBe(
    `/api/v1/assets/${HULL.id}/versions/2/files/hull-v2.png`,
  );
  expect(
    within(page.getByRole("region", { name: "Image viewer" })).getByText("1,024 × 768 px"),
  ).toBeTruthy();
  expect(page.queryByText("No preview for this file type yet.")).toBeNull();
  expect(routes(calls)).toContain("GET /assets/by-ref");
  expect(calledWith(calls, "GET /assets/by-ref")?.query.get("ref")).toBe("space-boys/hull");
}, 30_000);

test("ohne Viewer für die Hauptdatei: Dateiinfo und Download (F-33)", async () => {
  const archive = version(HULL.id, 2, {
    files: [
      {
        path: "hull.zip",
        sha256: "d".repeat(64),
        role: "main",
        size: 5000,
        mime: "application/zip",
      },
    ],
  });
  server([V1, archive]);
  const { page } = await detail();

  expect((await page.findByRole("link", { name: "Download" })).getAttribute("href")).toBe(
    `/api/v1/assets/${HULL.id}/versions/2/files/hull.zip`,
  );
  expect(page.getByText("No preview for this file type yet.")).toBeTruthy();
  expect(page.queryByRole("application")).toBeNull();
});

test("Version wechseln: Die Adresse trägt ?v, Panels folgen, die Zurück-Taste kehrt zurück", async () => {
  const calls = server();
  const { router, page } = await detail();

  fireEvent.click(page.getByRole("link", { name: "Version 1" }));
  await page.findByText("Showing version 1");
  // Der Link der Liste bleibt im Reiter „Versionen“.
  expect(router.state.location.search).toEqual({ v: 1, tab: "versions" });
  expect(page.getByRole("link", { name: "Version 1" }).getAttribute("aria-current")).toBeTruthy();
  expect(page.getByRole("link", { name: "Version 2" }).getAttribute("aria-current")).toBeNull();
  // Status, Dateien, Metadaten und Renditions sind die der Version 1.
  expect(page.getByText("Draft", { selector: "header li *" })).toBeTruthy();
  expect(panel(page, "Files").getByText("hull.png")).toBeTruthy();
  expect(panel(page, "Files").queryByText("hull-v2.png")).toBeNull();
  expect(panel(page, "Metadata").getByText("512 × 512 px")).toBeTruthy();
  expect(page.queryByText(PROMPT)).toBeNull();
  await waitFor(() =>
    expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/1/renditions`),
  );

  router.history.back();
  await page.findByText("Showing version 2 (current)");
  expect(router.state.location.search).toEqual({});
});

test("Wechsel zu einem anderen Asset beginnt neu: ein angefangener Kommentar wandert nicht mit", async () => {
  server([V1, V2], {
    versions: { [HULL.id]: [V1, V2], [ANCHOR.id]: [version(ANCHOR.id, 1)] },
  });
  const { router, page } = await detail();
  const go = (asset: string) =>
    act(() =>
      router.navigate({ to: "/p/$project/a/$asset", params: { project: "space-boys", asset } }),
    );
  // Beide Assets sind geladen, ein Wechsel kommt also ohne Ladezustand aus, in dem die Seite ohnehin neu begänne.
  await go("anchor");
  await page.findByRole("heading", { name: "Anchor", level: 1 });
  await go("hull");
  await page.findByRole("heading", { name: "Hull", level: 1 });

  fireEvent.click(page.getByRole("button", { name: /Write a comment/ }));
  fireEvent.change(page.getByRole("combobox", { name: "New comment" }), {
    target: { value: "Entwurf zu Hull" },
  });
  await go("anchor");
  await page.findByRole("heading", { name: "Anchor", level: 1 });
  expect(page.queryByRole("combobox", { name: "New comment" })).toBeNull();
  expect(page.getByRole("button", { name: /Write a comment/ })).toBeTruthy();

  // Zurück zu Hull: auch dort ist der Entwurf weg.
  await go("hull");
  await page.findByRole("heading", { name: "Hull", level: 1 });
  expect(page.queryByRole("combobox", { name: "New comment" })).toBeNull();
});

test("?v in der Adresse: bekannte Version wird gezeigt, unbekannte und ungültige nicht verwechselt", async () => {
  server();
  const { router, page } = await detail("/p/space-boys/a/hull?v=1");
  expect(page.getByText("Showing version 1")).toBeTruthy();
  expect(panel(page, "Files").getByText("hull.png")).toBeTruthy();

  // Version 9 gibt es nicht: Hinweis statt stiller Ersatz; der Link führt zur aktuellen Version.
  router.history.push("/p/space-boys/a/hull?v=9");
  await page.findByText("Version 9 does not exist");
  expect(page.queryByRole("region", { name: "Files" })).toBeNull();
  expect(page.getByRole("region", { name: "Versions" })).toBeTruthy(); // zur Auswahl bleibt die Liste
  fireEvent.click(page.getByRole("link", { name: "Show current version" }));
  await page.findByText("Showing version 2 (current)");
  expect(router.state.location.search).toEqual({});

  // Kein Zahlenwert: wie ohne Angabe die aktuelle Version, ohne Fehler.
  router.history.push("/p/space-boys/a/hull?v=abc");
  await page.findByText("Showing version 2 (current)");
});

test("ältere Version als aktuell markieren: Liste aktualisiert sich, die Asset-Liste zeigt ihr Thumbnail", async () => {
  const calls = server();
  const router = renderApp("/bibliothek?project=space-boys");
  const page = await main();

  // Von der Bibliothek per Karte auf die Detailseite (Karten sind verlinkt).
  const link = await page.findByRole("link", { name: "Hull" });
  expect(link.getAttribute("href")).toBe("/p/space-boys/a/hull");
  const thumbnail = () =>
    document.querySelector<HTMLImageElement>("main [data-hit-id] img")?.getAttribute("src");
  await waitFor(() => expect(thumbnail()).toBe(`/api/v1/blobs/${THUMB_2}`));
  fireEvent.click(link);
  await page.findByRole("region", { name: "Versions" });
  expect(router.state.location.pathname).toBe("/p/space-boys/a/hull");

  fireEvent.click(page.getByRole("button", { name: "Make version 1 current" }));
  const versions = () =>
    panel(page, "Versions")
      .getAllByRole("listitem")
      .map((li) => within(li)) as [ReturnType<typeof within>, ReturnType<typeof within>];
  await waitFor(() => expect(versions()[1].queryByText("Current")).toBeTruthy());
  expect(calledWith(calls, `POST /assets/${HULL.id}/versions/1/make-current`)).toBeTruthy();
  const [second, first] = versions();
  expect(second.queryByText("Current")).toBeNull();
  expect(second.getByRole("button", { name: "Make version 2 current" })).toBeTruthy();
  expect(first.queryByRole("button")).toBeNull();

  // Zurück zur Liste: Sie holt neu (statt den Cache von vorhin zu zeigen) und zeigt das Thumbnail der Version 1.
  const searches = () => calls.filter((c) => c.route === "GET /search").length;
  const before = searches();
  router.history.back();
  await waitFor(() => expect(thumbnail()).toBe(`/api/v1/blobs/${THUMB_1}`));
  expect(searches()).toBeGreaterThan(before);
});

test("Versionsliste bleibt 30 s gültig: Wer zur Detailseite zurückkehrt, löst keine neue Abfrage aus", async () => {
  const calls = server();
  const { page } = await detail();
  const listCalls = () => routes(calls).filter((r) => r === `GET /assets/${HULL.id}/versions`);
  expect(listCalls()).toHaveLength(1);

  // Zur Projektseite und zurück zur Detailseite: Das Asset selbst lädt neu, die Versionen kommen aus dem Cache.
  fireEvent.click(page.getByRole("link", { name: "Space Boys" }));
  fireEvent.click(await page.findByRole("link", { name: "Hull" }));
  await page.findByRole("region", { name: "Versions" });
  await page.findByRole("heading", { name: "Hull", level: 1 });
  expect(listCalls()).toHaveLength(1);
});

test("neue Version, während die Versionsliste noch im Cache liegt: kein „Version 2 does not exist“, die Liste lädt neu", async () => {
  // Zuerst kennt der Server nur Version 1; das Asset zeigt auf sie.
  const one = { ...HULL, currentVersion: 1, status: "draft" as const };
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [one],
    versions: { [HULL.id]: [V1] },
    renditions: RENDITIONS,
    cast: { "space-boys": { items: [castEntry("space-boys", "Hull")] } },
  });
  const router = renderApp("/p/space-boys/a/hull");
  const page = await main();
  await page.findByRole("region", { name: "Versions" });
  expect(page.getByText("Showing version 1 (current)")).toBeTruthy();

  // Ein Agent legt Version 2 an: Asset und Liste kennen sie ab jetzt, die Liste im Cache der Seite noch nicht.
  const live = fetch;
  let listFetches = 0; // Abfragen der Versionsliste, seit Version 2 da ist
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path.endsWith("/assets/by-ref"))
        return Promise.resolve(Response.json({ ...one, currentVersion: 2 }));
      if (path.endsWith(`/assets/${HULL.id}/versions`)) {
        listFetches++;
        return Promise.resolve(Response.json({ items: [V1, V2] }));
      }
      return live(request);
    }),
  );

  // Weg und zurück innerhalb der 30 s: Das Asset lädt neu (Version 2), die Versionen kämen aus dem Cache.
  // Die Meldung „Version 2 does not exist“ darf auch nicht kurz erscheinen.
  let sawMissing = false;
  const watcher = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes)
        if (node.textContent?.includes("does not exist")) sawMissing = true;
    }
  });
  watcher.observe(document.body, { childList: true, subtree: true });
  fireEvent.click(page.getByRole("link", { name: "Space Boys" }));
  fireEvent.click(await page.findByRole("link", { name: "Hull" }));
  // Statt dessen lädt die Liste neu, und die Seite zeigt Version 2.
  expect(await page.findByText("Showing version 2 (current)")).toBeTruthy();
  watcher.disconnect();
  expect(sawMissing).toBe(false);
  expect(panel(page, "Versions").getAllByRole("listitem")).toHaveLength(2);
  expect(router.state.location.pathname).toBe("/p/space-boys/a/hull");
  // Genau eine Abfrage (die Liste von vorhin kam aus dem Cache) und keine Dauerschleife.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(listFetches).toBe(1);
});

test("eine Version, die es nicht gibt (?v=9), bleibt „does not exist“, ohne die Liste ständig neu zu laden", async () => {
  const calls = server();
  const { page } = await detail("/p/space-boys/a/hull?v=9");
  expect(page.getByText("Version 9 does not exist")).toBeTruthy();
  const lists = () => calls.filter((c) => c.route === `GET /assets/${HULL.id}/versions`).length;
  expect(lists()).toBe(1); // die Liste kam frisch, nach dem Asset: nichts nachzuladen
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(lists()).toBe(1);
});

test("Änderung am Asset: Der Aufrufer wartet nicht auf das Neuladen der Listen", async () => {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  // Eine geöffnete Liste, deren Neuladen hängt (langsames Netz, viele Seiten).
  let release = () => {};
  const blocked = new Promise<null>((resolve) => {
    release = () => resolve(null);
  });
  const key = [...ASSETS_KEY, "search"];
  queryClient.setQueryData(key, "alt");
  const stop = new QueryObserver(queryClient, { queryKey: key, queryFn: () => blocked }).subscribe(
    () => {},
  );
  try {
    const { result } = renderHook(() => useAssetUpdate(), { wrapper });
    const saved = { ...HULL, name: "Hull neu" } as Asset;
    const outcome = await Promise.race([
      Promise.resolve(result.current(saved)).then(() => "fertig"),
      new Promise((resolve) => setTimeout(() => resolve("wartet"), 200)),
    ]);
    expect(outcome).toBe("fertig");
    // Das Asset steht sofort unter seiner Adresse, die Liste ist als veraltet markiert und lädt im Hintergrund.
    expect(queryClient.getQueryData(assetQuery("space-boys", "hull").queryKey)).toBe(saved);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(key)?.fetchStatus).toBe("fetching");
  } finally {
    stop();
    release();
  }
});

test("Name und Beschreibung direkt bearbeiten; Esc verwirft; die Adresse bleibt", async () => {
  const calls = server();
  const { router, page } = await detail();

  fireEvent.click(page.getByRole("button", { name: "Edit name" }));
  const name = page.getByLabelText("Name") as HTMLInputElement;
  expect(document.activeElement).toBe(name);
  expect(name.value).toBe("Hull");
  type("Name", "Bergeschlepper Rumpf");
  fireEvent.keyDown(name, { key: "Escape" });
  expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
  expect(document.activeElement).toBe(page.getByRole("button", { name: "Edit name" }));
  expect(routes(calls)).not.toContain(`PATCH /assets/${HULL.id}`);

  fireEvent.click(page.getByRole("button", { name: "Edit name" }));
  type("Name", "  Bergeschlepper Rumpf  ");
  fireEvent.submit(page.getByLabelText("Name"));
  await page.findByRole("heading", { name: "Bergeschlepper Rumpf", level: 1 });
  expect(calledWith(calls, `PATCH /assets/${HULL.id}`)?.body).toEqual({
    name: "Bergeschlepper Rumpf",
  });
  expect(router.state.location.pathname).toBe("/p/space-boys/a/hull"); // der Slug bleibt

  fireEvent.click(page.getByRole("button", { name: "Edit description" }));
  type("Description", "Neu\nzweite Zeile");
  fireEvent.click(page.getByRole("button", { name: "Save" }));
  await page.findByText(/zweite Zeile/);
  expect(calls.filter((c) => c.route === `PATCH /assets/${HULL.id}`).at(-1)?.body).toEqual({
    description: "Neu\nzweite Zeile",
  });

  // Beschreibung leeren: Platzhalter; unverändert speichern schickt nichts.
  fireEvent.click(page.getByRole("button", { name: "Edit description" }));
  type("Description", "");
  fireEvent.click(page.getByRole("button", { name: "Save" }));
  await page.findByText("No description");
  const patches = () => routes(calls).filter((r) => r.startsWith("PATCH")).length;
  const before = patches();
  fireEvent.click(page.getByRole("button", { name: "Edit description" }));
  fireEvent.click(page.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(page.queryByLabelText("Description")).toBeNull());
  expect(patches()).toBe(before);
});

test("Fehler beim Speichern: Meldung, das Feld bleibt mit der Eingabe offen", async () => {
  server([V1, V2], { failing: [`PATCH /assets/${HULL.id}`] });
  const { page } = await detail();

  fireEvent.click(page.getByRole("button", { name: "Edit name" }));
  type("Name", "Neuer Name");
  fireEvent.click(page.getByRole("button", { name: "Save" }));

  expect((await page.findByRole("alert")).textContent).toBe("Internal server error");
  expect((page.getByLabelText("Name") as HTMLInputElement).value).toBe("Neuer Name");
  expect(page.queryByRole("heading", { name: "Neuer Name" })).toBeNull();
});

test("Tags: Vorschläge der vorhandenen Tags, hinzufügen (normalisiert), entfernen", async () => {
  const calls = server();
  const { page } = await detail();
  const tags = () => page.queryByRole("list", { name: "Tags" })?.textContent;
  const field = page.getByLabelText("Add tag");

  // Vorschläge erst, wenn das Feld benutzt wird; ohne die Tags, die das Asset schon hat.
  expect(routes(calls)).not.toContain("GET /tags");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: "s" } });
  await waitFor(() =>
    expect(
      [...document.querySelectorAll("datalist option")].map((o) => o.getAttribute("value")),
    ).toEqual(["stil/lowpoly", "stil"]),
  );

  fireEvent.change(field, { target: { value: " Stil/Lowpoly " } });
  fireEvent.click(page.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(tags()).toBe("schiffstil/lowpoly"));
  expect(calledWith(calls, `PUT /assets/${HULL.id}/tags`)?.body).toEqual({
    tags: ["schiff", "stil/lowpoly"],
  });
  expect((field as HTMLInputElement).value).toBe(""); // erst nach dem Speichern geleert

  fireEvent.click(page.getByRole("button", { name: "Remove tag schiff" }));
  await waitFor(() => expect(tags()).toBe("stil/lowpoly"));
  expect(calls.filter((c) => c.route.startsWith("PUT")).at(-1)?.body).toEqual({
    tags: ["stil/lowpoly"],
  });
  // Änderungen an Tags erneuern die Vorschläge (Häufigkeiten).
  await waitFor(() =>
    expect(routes(calls).filter((r) => r === "GET /tags").length).toBeGreaterThan(1),
  );
});

test("Tags: Ungültiges und Doppeltes gehen nicht an den Server", async () => {
  const calls = server();
  const { page } = await detail();
  const field = page.getByLabelText("Add tag");
  const puts = () => routes(calls).filter((r) => r.startsWith("PUT")).length;

  fireEvent.change(field, { target: { value: "no good!" } });
  fireEvent.click(page.getByRole("button", { name: "Add" }));
  expect((await page.findByRole("alert")).textContent).toContain("Tags may contain letters");
  expect((field as HTMLInputElement).value).toBe("no good!");
  fireEvent.change(field, { target: { value: "x" } });
  expect(page.queryByRole("alert")).toBeNull();

  fireEvent.change(field, { target: { value: "SCHIFF" } });
  fireEvent.click(page.getByRole("button", { name: "Add" }));
  await waitFor(() => expect((field as HTMLInputElement).value).toBe(""));
  expect(puts()).toBe(0);
});

test("Verschieben ändert die Adresse; bei vergebenem Slug folgt sie dem neuen; ?v bleibt", async () => {
  const taken = hit("moon-base", "Hull");
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON, OLD],
    assets: [HULL, taken],
    versions: { [HULL.id]: [V1, V2] },
    renditions: RENDITIONS,
  });
  const { router, page } = await detail("/p/space-boys/a/hull?v=1");

  await chooseAssetAction("Move");
  const dialog = within(await screen.findByRole("dialog", { name: "Move asset" }));
  // Archivierte Projekte und das eigene stehen nicht zur Wahl.
  expect(
    [...(screen.getByLabelText("Target project") as HTMLSelectElement).options].map((o) => o.text),
  ).toEqual(["Moon Base"]);
  fireEvent.click(dialog.getByRole("button", { name: "Move" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/p/moon-base/a/hull-2"));
  expect(calledWith(calls, `POST /assets/${HULL.id}/move`)?.body).toEqual({ project: "moon-base" });
  expect(router.state.location.search).toEqual({ v: 1 });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // Die Seite zeigt das Asset unter der neuen Adresse, ohne 404 dazwischen.
  expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
  expect(page.getByRole("link", { name: "Moon Base" }).getAttribute("href")).toBe("/p/moon-base");
  expect(page.getByText("Showing version 1")).toBeTruthy();
  expect(page.queryByText("Page not found")).toBeNull();
  expect(
    calls.filter((c) => c.route === "GET /assets/by-ref").map((c) => c.query.get("ref")),
  ).not.toContain("space-boys/hull-2");
});

test("Verschieben: ohne anderes aktives Projekt gibt es keine Wahl", async () => {
  fakeServer({
    loggedIn: true,
    projects: [SPACE, OLD],
    assets: [HULL],
    versions: { [HULL.id]: [V1, V2] },
  });
  await detail();

  await chooseAssetAction("Move");
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("There is no other active project to move to.")).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Move" }) as HTMLButtonElement).disabled).toBe(true);
});

test("Archivieren und Wiederherstellen", async () => {
  const calls = server();
  const { page } = await detail();
  expect(page.queryByText("Archived")).toBeNull();

  await chooseAssetAction("Archive");
  await page.findByText("Archived");
  expect(routes(calls)).toContain(`POST /assets/${HULL.id}/archive`);

  // Im Menü heißt der Eintrag jetzt „Restore“.
  await chooseAssetAction("Restore");
  await waitFor(() => expect(page.queryByText("Archived")).toBeNull());
  expect(routes(calls)).toContain(`POST /assets/${HULL.id}/unarchive`);
  expect((await assetMenu()).getByRole("menuitem", { name: "Archive" })).toBeTruthy();
});

test("Löschvorschlag: Hinweis mit Grund, Verwerfen; dann in den Papierkorb und zurück", async () => {
  const suggested = {
    at: "2026-01-01T00:00:00.000Z",
    by: { id: "u-bot", handle: "bot", name: "Bot", kind: "agent" as const },
    reason: "Doppelt",
  };
  const calls = server(undefined, {
    assets: [{ ...HULL, deletionSuggestion: suggested }, ANCHOR],
  });
  const { page } = await detail();
  await page.findByText(/Bot suggests deleting it/);
  fireEvent.click(page.getByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(page.queryByText(/suggests deleting/)).toBeNull());
  expect(routes(calls)).toContain(`DELETE /assets/${HULL.id}/deletion-suggestion`);

  await chooseAssetAction("Move to trash");
  await page.findByText("In the trash");
  fireEvent.click(page.getByRole("button", { name: "Restore" }));
  await waitFor(() => expect(page.queryByText("In the trash")).toBeNull());
  expect(routes(calls)).toContain(`POST /assets/${HULL.id}/restore`);
});

test("Metadaten: Prompt hervorgehoben und kopierbar, ausgelesene Werte, freie Metadaten und Herkunft als JSON", async () => {
  server();
  const { page } = await detail();
  const metadata = panel(page, "Metadata");

  expect(metadata.getByRole("heading", { name: "Prompt" })).toBeTruthy();
  expect(metadata.getByText(PROMPT)).toBeTruthy();
  expect(metadata.getByText("blurry")).toBeTruthy();
  const facts = Object.fromEntries(
    [...document.querySelectorAll("section dl dt")].map((dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ]),
  );
  expect(facts).toEqual({
    Size: "3 MB",
    Format: "PNG",
    Dimensions: "1,024 × 768 px",
    Tool: "ComfyUI",
    Seed: "42",
    Steps: "20",
  });
  const json = [...document.querySelectorAll("section pre")].map((pre) => pre.textContent);
  expect(json).toEqual([
    JSON.stringify({ stil: "lowpoly" }, null, 2),
    JSON.stringify(V2.provenance, null, 2),
  ]);

  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  fireEvent.click(metadata.getByRole("button", { name: "Copy" }));
  await metadata.findByRole("button", { name: "Copied" });
  expect(writeText).toHaveBeenCalledWith(PROMPT);
});

test("Metadaten einer .blend: Dreiecke und Maße nennen die Vorschau als Quelle", async () => {
  const ship = version(HULL.id, 1, {
    files: [
      {
        path: "ship.blend",
        sha256: "d".repeat(64),
        role: "main",
        size: 10 * 1024,
        mime: "application/x-blender",
      },
    ],
    metadata: {
      auto: {
        model: {
          meshes: 1,
          triangles: 12,
          materials: 1,
          textures: 0,
          animations: 0,
          boundingBox: { size: [2, 1, 0.5] },
          source: "preview-glb",
        },
      },
    },
  });
  // Ohne Vorschau-Rendition zeigt der Viewer die Dateiinfo; hier geht es um das Panel.
  server([ship], { renditions: { [`${HULL.id}/1`]: { status: "none", items: [] } } });
  const { page } = await detail("/p/space-boys/a/hull?v=1");
  expect(panel(page, "Metadata").getByText("preview-glb")).toBeTruthy();

  const facts = Object.fromEntries(
    [...document.querySelectorAll("section dl dt")].map((dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ]),
  );
  expect(facts).toEqual({
    Size: "10 KB",
    Format: "application/x-blender",
    Triangles: "12",
    Meshes: "1",
    Materials: "1",
    Textures: "0",
    Animations: "0",
    "Bounding box": "2 × 1 × 0.5 m",
    "Measured on": "preview-glb",
  });
});

test("Metadaten: Prompt aus der Herkunft, wenn die Datei keinen hat; Hinweise des Auslesens auf Englisch", async () => {
  const bare = version(HULL.id, 1, {
    provenance: { prompt: "vom Agenten gesetzt" },
    metadata: {
      auto: {
        warnings: [
          { code: "image_unreadable", params: { detail: "unsupported image format" } },
          // Von vor den Codes: Der deutsche Satz wird erkannt und übersetzt.
          "Datei größer als 100 MB, keine automatischen Metadaten",
        ],
      },
    },
  });
  server([bare], {});
  const { page } = await detail("/p/space-boys/a/hull?v=1");
  const metadata = panel(page, "Metadata");

  expect(metadata.getByText("vom Agenten gesetzt", { selector: "p" })).toBeTruthy();
  expect([...metadata.getAllByRole("listitem")].map((item) => item.textContent)).toEqual([
    "Image not readable (unsupported image format)",
    "File larger than 100 MB, no metadata read",
  ]);
  // Die englische Oberfläche zeigt keine deutschen Hinweise.
  expect(metadata.queryByText(/nicht lesbar|größer als/)).toBeNull();
  // Keine freien Metadaten: kein leerer Block.
  expect(metadata.queryByText("Free metadata")).toBeNull();
});

test("Datei fehlt im Speicher: Hinweis und Fehler der Renditions auf Englisch, nichts Deutsches", async () => {
  const missing = version(HULL.id, 1, {
    metadata: { auto: { warnings: [{ code: "blob_missing" }] } },
  });
  const failed: RenditionList = { status: "failed", error: { code: "blob_missing" }, items: [] };
  server([missing], { renditions: { [`${HULL.id}/1`]: failed } });
  const { page } = await detail("/p/space-boys/a/hull?v=1");

  const metadata = panel(page, "Metadata");
  expect(metadata.getByText("The file is missing from storage")).toBeTruthy();
  const files = panel(page, "Files");
  await files.findByRole("alert");
  expect(files.getByText("The file is missing from storage")).toBeTruthy();
  expect(page.queryByText(/fehlt|nicht gefunden|nicht lesbar/)).toBeNull();
});

test("freie Metadaten, Herkunft und Prompt werden als Text angezeigt, nie als HTML", async () => {
  const evil = "<img src=x onerror=alert(1)><script>alert(2)</script>";
  const v = version(HULL.id, 1, {
    metadata: { note: evil, auto: { generator: { prompt: evil } } },
    provenance: { tool: evil },
  });
  server([v], {});
  const { page } = await detail("/p/space-boys/a/hull?v=1");

  expect(document.querySelector("main img[src='x']")).toBeNull();
  expect(document.querySelector("main script")).toBeNull();
  const pres = [...document.querySelectorAll("main pre")].map((pre) => pre.textContent);
  expect(pres).toEqual([
    JSON.stringify({ note: evil }, null, 2),
    JSON.stringify({ tool: evil }, null, 2),
  ]);
  expect(panel(page, "Metadata").getByText(evil, { selector: "p" })).toBeTruthy();
});

test("Renditions: Stand der Erzeugung und Fehler werden angezeigt", async () => {
  const pending: RenditionList = { status: "pending", items: [] };
  const failed: RenditionList = {
    status: "failed",
    error: { code: "job_timeout", params: { seconds: 120 } },
    items: [],
  };
  server([V1, V2], {
    renditions: { [`${HULL.id}/1`]: pending, [`${HULL.id}/2`]: failed },
  });
  const { page } = await detail();

  const files = panel(page, "Files");
  expect((await files.findByRole("alert")).textContent).toContain(
    "Generating the renditions failed.",
  );
  expect(files.getByText("Took longer than 120 s and was stopped")).toBeTruthy();
  expect(files.queryByText("No renditions")).toBeNull();

  fireEvent.click(page.getByRole("link", { name: "Version 1" }));
  expect((await files.findByRole("status")).textContent).toBe("Renditions are being generated …");
});

test.each([
  ["500", "failing"],
  ["Netzwerkfehler", "offline"],
] as const)(
  "scheitert nur das Nachladen der Renditions, bleiben sie im Dateien-Panel stehen (%s)",
  async (_kind, how) => {
    const failures = { failing: [] as string[], offline: [] as string[] };
    server([V1, V2], failures);
    const { router, page } = await detail();
    const files = panel(page, "Files");
    expect(await files.findByText("thumb-256")).toBeTruthy();

    failures[how].push(`GET /assets/${HULL.id}/versions/2/renditions`);
    const queryClient = router.options.context.queryClient;
    await refetchOnce(queryClient);

    const state = queryClient.getQueryState(renditionsQuery(HULL.id, 2).queryKey);
    expect([state?.status, state?.data !== undefined]).toEqual(["error", true]); // gescheitert, Daten noch da
    expect(files.queryByRole("alert")).toBeNull();
    expect(files.getByText("thumb-256")).toBeTruthy();
  },
);

test("Renditions ohne Daten: Fehleranzeige im Dateien-Panel, danach erneut versuchen", async () => {
  const failing = [`GET /assets/${HULL.id}/versions/2/renditions`];
  server([V1, V2], { failing });
  const { page } = await detail();

  const files = panel(page, "Files");
  const alert = await files.findByRole("alert");
  expect(alert.textContent).toBe("Internal server errorTry again");
  expect(files.getByText("hull-v2.png")).toBeTruthy(); // der Rest des Panels bleibt
  expect(files.queryByText("thumb-256")).toBeNull();

  failing.length = 0;
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await files.findByText("thumb-256")).toBeTruthy();
  expect(files.queryByRole("alert")).toBeNull();
}, 15_000); // das Wiederholen der Abfrage wartet eine Sekunde, ehe sie aufgibt

test("Renditions werden nachgefragt, solange die Erzeugung läuft", async () => {
  server([V1, V2], { renditions: { [`${HULL.id}/2`]: { status: "pending", items: [] } } });
  const served = globalThis.fetch;
  let polls = 0;
  // Ab der zweiten Abfrage sind die Renditions fertig.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) =>
      new URL(request.url).pathname.endsWith("/versions/2/renditions") && ++polls > 1
        ? Response.json(rendition(THUMB_2))
        : served(request),
    ),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { page } = await detail();
    const files = panel(page, "Files");
    await files.findByText("Renditions are being generated …");

    await vi.advanceTimersByTimeAsync(3100);
    await files.findByText("thumb-256");
    expect(files.queryByText("Renditions are being generated …")).toBeNull();
    // Fertig: keine weitere Abfrage.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(polls).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("Metadaten erscheinen ohne Neuladen, sobald die Erzeugung der Renditions endet", async () => {
  const fresh = { ...V2, metadata: {} }; // der Metadaten-Job ist noch nicht durch
  server([V1, fresh], { renditions: { [`${HULL.id}/2`]: { status: "pending", items: [] } } });
  const served = globalThis.fetch;
  let polls = 0;
  let loads = 0;
  // Ab der zweiten Abfrage sind die Renditions fertig, und die Versionen kommen mit den Metadaten.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/versions/2/renditions") && ++polls > 1) {
        return Response.json(rendition(THUMB_2));
      }
      if (path.endsWith(`/assets/${HULL.id}/versions`) && ++loads > 1) {
        return Response.json({ items: [V1, V2] });
      }
      return served(request);
    }),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { page } = await detail();
    const metadata = panel(page, "Metadata");
    await panel(page, "Files").findByText("Renditions are being generated …");
    expect(metadata.queryByText(PROMPT)).toBeNull();
    expect(loads).toBe(1);

    await vi.advanceTimersByTimeAsync(3100);
    await metadata.findByText(PROMPT, { exact: false });
    expect(loads).toBe(2);
    // Danach ist Ruhe: weder Renditions noch Versionen werden weiter abgefragt.
    await vi.advanceTimersByTimeAsync(10_000);
    expect([polls, loads]).toEqual([2, 2]);
  } finally {
    vi.useRealTimers();
  }
});

test("schlägt nur das Auffrischen fehl, bleibt die Seite mit dem letzten Stand stehen", async () => {
  const failing: string[] = [];
  const calls = server([V1, V2], { failing });
  const router = renderApp("/p/space-boys/a/hull");
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });

  // Beide Abfragen scheitern im Hintergrund (nach einem Wiederholen): Die Seite zeigt weiter alles.
  failing.push("GET /assets/by-ref", `GET /assets/${HULL.id}/versions`);
  const before = calls.length;
  await router.options.context.queryClient.invalidateQueries();
  await waitFor(
    () => {
      const failed = calls.slice(before).filter((c) => failing.includes(c.route));
      expect(failed.length).toBeGreaterThanOrEqual(4); // zwei Abfragen, je mit einem Wiederholen
    },
    { timeout: 4000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(page.queryByRole("alert")).toBeNull();
  expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
  expect(panel(page, "Versions").getAllByRole("listitem")).toHaveLength(2);
  expect(panel(page, "Files").getByText("hull-v2.png")).toBeTruthy();
});

test("404 beim Auffrischen im Hintergrund: das gelöschte Asset verschwindet, die 404-Seite erscheint", async () => {
  const calls = server();
  const router = renderApp("/p/space-boys/a/hull");
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });

  // Jemand löscht das Asset: Beim nächsten Auffrischen antwortet der Server mit 404.
  const live = fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return new URL(request.url).pathname.endsWith("/assets/by-ref")
        ? Promise.resolve(
            Response.json({ error: { code: "not_found", message: "not_found" } }, { status: 404 }),
          )
        : live(request);
    }),
  );
  await refetchOnce(router.options.context.queryClient);

  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();
  expect(page.queryByRole("heading", { name: "Hull", level: 1 })).toBeNull();
  expect(calls.some((c) => c.route === "GET /assets/by-ref")).toBe(true);
});

test("Asset ohne Version: Hinweis, keine Panels", async () => {
  const empty = hit("space-boys", "Hull", { currentVersion: null, status: null });
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [empty], versions: {} });
  const router = renderApp("/p/space-boys/a/hull");
  const page = await main();

  await page.findByText("No versions yet");
  // Nur Beschreibung, Tags und Gast-Links (ohne Version gibt es nichts zu zeigen, zu vergleichen oder zu kommentieren).
  expect(
    page
      .getAllByRole("region")
      .map(
        (region) =>
          region.getAttribute("aria-labelledby") && region.querySelector("h2")?.textContent,
      ),
  ).toEqual(["Description and tags", "Guest links"]);
  // Kopf und Aktionen gibt es trotzdem.
  expect((await assetMenu()).getByRole("menuitem", { name: "Move" })).toBeTruthy();
  router.history.push("/p/space-boys/a/hull?v=2");
  await page.findByText("Version 2 does not exist");
  expect(page.queryByRole("link", { name: "Show current version" })).toBeNull();
});

test("unbekanntes Asset oder Projekt: 404-Seite", async () => {
  server();
  const router = renderApp("/p/space-boys/a/gibt-es-nicht");
  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();

  router.history.push("/p/nirgends/a/hull");
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/nirgends/a/hull"));
  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();
});

/** Ein Lauf von Hull (ADR 0021): ein Set mit dem Ziel Hull, ohne Angabe mit zwei Kandidaten und ohne Wahl. */
function run(name: string, fields: Partial<AssetRun> = {}): AssetRun {
  const slug = name.toLowerCase().replace(/\W+/g, "-");
  return {
    id: `set-${slug}`,
    ref: `space-boys/${slug}`,
    projectSlug: "space-boys",
    slug,
    name,
    createdAt: "2026-01-03T10:00:00.000Z",
    candidates: 2,
    favorite: null,
    pick: null,
    decision: null,
    raw: false,
    current: false,
    url: `http://localhost:3000/p/space-boys/sets/${slug}`,
    ...fields,
  };
}
/** Je Lauf die erste Zeile und die Angaben darunter (Anzahl, Wahl, Rohmaterial), in der Reihenfolge der Liste. */
const runLines = (page: ReturnType<typeof within>) =>
  panel(page, "Runs")
    .getAllByRole("listitem")
    .map((item) => {
      const [head, details] = item.children;
      return [head?.textContent, ...[...(details?.children ?? [])].map((el) => el.textContent)];
    });

test("Läufe (ADR 0021): der Lauf der aktuellen Version zuerst, „From set …“; je Lauf Anzahl, Wahl, Rohmaterial und der Weg zum Set", async () => {
  const calls = server([V1, V2], {
    runs: {
      [HULL.id]: [
        run("Hull, run 3", {
          candidates: 4,
          favorite: 1,
          pick: 3,
          decision: "picked",
          current: true,
        }),
        run("Hull, run 2", { favorite: 2, pick: 2, raw: true }),
        run("Hull, run 1", { candidates: 1 }),
        run("Hull, run 0", { candidates: 3, decision: "none" }),
      ],
    },
  });
  const { page } = await detail();

  // Neben dem Viewer gleich nach den Versionen.
  const runs = await page.findByRole("region", { name: "Runs" });
  const headings = page.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(headings.indexOf("Runs")).toBe(headings.indexOf("Description and tags") + 1);
  expect(calledWith(calls, `GET /assets/${HULL.id}/runs`)).toBeTruthy();

  // „Picked“ erst nach einer Entscheidung, dann mit einem abweichenden Favoriten; ohne Entscheidung der Favorit.
  expect(runLines(page)).toEqual([
    ["From set Hull, run 3 · 3 more candidates", "Picked: #3 · Agent's favorite: #1"],
    ["Hull, run 2", "2 candidates", "Agent's favorite: #2", "Raw material"],
    ["Hull, run 1", "1 candidate", "No pick yet"],
    ["Hull, run 0", "3 candidates", "Decided: none fits"],
  ]);
  // Der Name führt zur Seite des Sets; dort ist „Nehmen“ der zweite Klick.
  expect(
    within(runs)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["Hull, run 3", "/p/space-boys/sets/hull-run-3"],
    ["Hull, run 2", "/p/space-boys/sets/hull-run-2"],
    ["Hull, run 1", "/p/space-boys/sets/hull-run-1"],
    ["Hull, run 0", "/p/space-boys/sets/hull-run-0"],
  ]);
});

test("Läufe: ohne Läufe und wenn sie nicht laden, entfällt der Bereich ohne Meldung", async () => {
  const calls = server();
  const { page } = await detail();
  await waitFor(() => expect(calledWith(calls, `GET /assets/${HULL.id}/runs`)).toBeTruthy());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(page.queryByRole("region", { name: "Runs" })).toBeNull();
  cleanup();

  // Ein Fehler (nach einem Wiederholen) zeigt nichts an; der Rest der Seite bleibt.
  const runs = { [HULL.id]: [run("Hull, run 1", { current: true })] };
  const failing = server([V1, V2], { runs, failing: [`GET /assets/${HULL.id}/runs`] });
  const again = await detail();
  await waitFor(
    () => expect(failing.filter((c) => c.route === `GET /assets/${HULL.id}/runs`)).toHaveLength(2),
    { timeout: 4000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(again.page.queryByRole("region", { name: "Runs" })).toBeNull();
  expect(again.page.queryByRole("alert")).toBeNull();
  expect(panel(again.page, "Versions").getAllByRole("listitem")).toHaveLength(2);
});

test("Läufe liegen unter ASSETS_KEY: Nach einer Entscheidung steht der neu gewählte Lauf vorn; ohne weitere Kandidaten keine Zahl", async () => {
  const runs = {
    [HULL.id]: [
      run("Hull, run 2", { candidates: 1, favorite: 1, pick: 1, current: true }),
      run("Hull, run 1", { favorite: 1, pick: 1 }),
    ],
  };
  server([V1, V2], { runs });
  const { router, page } = await detail();
  await page.findByRole("region", { name: "Runs" });
  expect(runLines(page)).toEqual([
    ["From set Hull, run 2", "Agent's favorite: #1"],
    ["Hull, run 1", "2 candidates", "Agent's favorite: #1"],
  ]);

  // Jemand nimmt #2 in Lauf 1 (die Seite des Sets frischt danach `ASSETS_KEY` auf): Lauf 1 ist jetzt der aktuelle.
  runs[HULL.id] = [
    run("Hull, run 1", { favorite: 1, pick: 2, decision: "picked", current: true }),
    run("Hull, run 2", { candidates: 1, favorite: 1, pick: 1 }),
  ];
  await act(() => router.options.context.queryClient.invalidateQueries({ queryKey: ASSETS_KEY }));
  await waitFor(() =>
    expect(runLines(page)).toEqual([
      ["From set Hull, run 1 · 1 more candidate", "Picked: #2 · Agent's favorite: #1"],
      ["Hull, run 2", "1 candidate", "Agent's favorite: #1"],
    ]),
  );
});

test("Fehler beim Laden der Versionen: Meldung mit „Try again“", async () => {
  server([V1, V2], { failing: [`GET /assets/${HULL.id}/versions`] });
  const router = renderApp("/p/space-boys/a/hull");
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });

  expect((await page.findByRole("alert")).textContent).toContain("Internal server error");
  expect(page.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(router.state.location.pathname).toBe("/p/space-boys/a/hull");
});

test("Im Spiel (ADR 0026): die Zeilen je Verbraucher, der Name vor dem Pfad, sobald es mehrere sind; ohne Spiel kein Bereich", async () => {
  const inGame = {
    ...HULL,
    usage: { state: "in_game" as const, versions: [1, 2], modified: false },
  };
  const calls = server([V1, V2], {
    assets: [inGame, ANCHOR],
    usage: {
      [HULL.id]: [
        usageRow("assets/hull.png", { version: 2 }),
        usageRow("models/hull.png", { consumer: "kritzel-spiel" }),
        usageRow("old/hull.png", { until: "2026-11-19T10:00:00.000Z" }),
      ],
    },
  });
  const { page } = await detail();
  const inGamePanel = within(await page.findByRole("region", { name: "In the game" }));
  await inGamePanel.findByText("kritzel-spiel · models/hull.png");
  const lines = inGamePanel.getAllByRole("listitem").map((li) => li.textContent);
  expect(lines).toEqual([
    expect.stringMatching(/^default · assets\/hull\.pngv2 · since /),
    expect.stringMatching(/^default · old\/hull\.pngv1 · until 11\/19/),
    expect.stringMatching(/^kritzel-spiel · models\/hull\.pngv1 · since /),
  ]);
  expect(routes(calls)).toContain(`GET /assets/${HULL.id}/usage`);
  cleanup();

  // Nur `default`: der Pfad allein.
  server([V1, V2], {
    assets: [inGame, ANCHOR],
    usage: { [HULL.id]: [usageRow("assets/hull.png", { version: 2 })] },
  });
  const single = await detail();
  const only = within(await single.page.findByRole("region", { name: "In the game" }));
  expect(await only.findByText("assets/hull.png")).toBeTruthy();
  expect(only.queryByText(/default/)).toBeNull();
  cleanup();

  // Nie im Spiel: kein Bereich und keine Anfrage.
  const never = server();
  const none = await detail();
  expect(none.page.queryByRole("region", { name: "In the game" })).toBeNull();
  expect(routes(never)).not.toContain(`GET /assets/${HULL.id}/usage`);
});
