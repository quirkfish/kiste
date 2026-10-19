import type { RenditionList, Version } from "@kiste/api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type Call,
  type FakeState,
  fakeServer,
  hit,
  project,
  refetchOnce,
  renderApp,
  version,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const HULL = hit("space-boys", "Hull", { currentVersion: 3 });
const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;

const png = (path: string, size = 2048) => [
  { path, sha256: path.padEnd(64, "0"), role: "main" as const, size, mime: "image/png" },
];
const V1 = version(HULL.id, 1, {
  note: "first sketch",
  creator: RAINER,
  createdBy: RAINER.id,
  createdAt: "2026-01-01T10:00:00.000Z",
  files: png("hull.png"),
  metadata: {
    auto: {
      image: { width: 512, height: 512, format: "png" },
      generator: { tool: "comfyui", prompt: "lowpoly spaceship hull", seed: 1, steps: 20 },
    },
  },
});
const V2 = version(HULL.id, 2, {
  note: "with texture",
  status: "approved",
  creator: COMFY,
  createdBy: COMFY.id,
  createdAt: "2026-01-02T10:00:00.000Z",
  files: png("hull-v2.png", 3 * 1024 * 1024),
  metadata: {
    auto: {
      image: { width: 1024, height: 768, format: "png" },
      generator: {
        tool: "comfyui",
        prompt: "lowpoly spaceship hull, orange paint",
        seed: 42,
        steps: 20,
      },
    },
  },
});
/** Eine Version, die kein Bild ist: Der Schieberegler ist dann nicht möglich. */
const V3 = version(HULL.id, 3, {
  note: "as archive",
  creator: RAINER,
  createdBy: RAINER.id,
  createdAt: "2026-01-03T10:00:00.000Z",
  files: [
    { path: "hull.zip", sha256: "d".repeat(64), role: "main", size: 5000, mime: "application/zip" },
  ],
});

const server = (versions: Version[] = [V1, V2, V3], extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL],
    versions: { [HULL.id]: versions },
    ...extra,
  });

/** Der Rahmen des Viewers hat in jsdom keine Größe; hier misst er 800 × 600. */
function mockFrame(width = 800, height = 600) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width,
    height,
    right: width,
    bottom: height,
    toJSON: () => ({}),
  });
}

beforeEach(() => {
  mockFrame();
  Element.prototype.setPointerCapture = vi.fn(); // jsdom kennt es nicht
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
});

const COMPARE = "/p/space-boys/a/hull/compare";
const main = async () => within(await screen.findByRole("main"));
/**
 * Öffnet die Vergleichsseite. Mit `compared` (Standard) wartet es, bis beide Versionen geladen sind; ohne, bis der Kopf da
 * ist (Fehler- und Auswahlzustände).
 */
async function open(path: string, { compared = true } = {}) {
  const router = renderApp(path);
  const page = await main();
  await page.findByRole("heading", { name: "Compare versions of Hull", level: 1 });
  if (compared) await page.findByRole("region", { name: "Differences in metadata" });
  return { router, page };
}
const side = (page: ReturnType<typeof within>, name: string) =>
  within(page.getByRole("region", { name, exact: true }));
const routes = (calls: Call[]) => calls.map((c) => c.route);
const slider = (page: ReturnType<typeof within>, a = 1, b = 2) =>
  page.getByRole("slider", {
    name: `Comparison slider: version ${a} on the left, version ${b} on the right`,
  });
const now = (el: HTMLElement) => el.getAttribute("aria-valuenow");

test("Versionsliste: zwei Versionen ankreuzen, der Link führt zum Vergleich (ältere links)", async () => {
  server();
  const router = renderApp("/p/space-boys/a/hull");
  const page = await main();
  const versions = within(await page.findByRole("region", { name: "Versions" }));
  const box = (number: number) =>
    versions.getByRole("checkbox", { name: `Select version ${number} for comparison` });

  // Ohne Auswahl nur der Hinweis, kein Link.
  expect(versions.getByText("Select two versions to compare them.")).toBeTruthy();
  expect(versions.queryByRole("link", { name: /^Compare versions/ })).toBeNull();

  // Eine Auswahl reicht nicht.
  fireEvent.click(box(3));
  expect(versions.queryByRole("link", { name: /^Compare versions/ })).toBeNull();

  // Zwei: Der Link nennt sie aufsteigend, egal in welcher Reihenfolge sie gewählt wurden.
  fireEvent.click(box(1));
  const link = versions.getByRole("link", { name: "Compare versions 1 and 3" });
  expect(link.getAttribute("href")).toBe(`${COMPARE}?a=1&b=3`);
  expect(versions.queryByText("Select two versions to compare them.")).toBeNull();

  // Mehr als zwei gehen nicht: Die übrigen sind gesperrt, bis eine Auswahl zurückgenommen wird.
  expect((box(2) as HTMLInputElement).disabled).toBe(true);
  expect((box(1) as HTMLInputElement).disabled).toBe(false);
  fireEvent.click(box(3));
  expect((box(2) as HTMLInputElement).disabled).toBe(false);
  expect(versions.queryByRole("link", { name: /^Compare versions/ })).toBeNull();
  fireEvent.click(box(2));
  fireEvent.click(versions.getByRole("link", { name: "Compare versions 1 and 2" }));

  // Der Vergleich öffnet unter der Adresse mit beiden Nummern.
  await screen.findByRole("heading", { name: "Compare versions of Hull", level: 1 });
  expect(router.state.location.pathname).toBe(COMPARE);
  expect(router.state.location.search).toEqual({ a: 1, b: 2 });
});

test("mit nur einer Version gibt es nichts zu vergleichen: keine Auswahl", async () => {
  server([V1]);
  renderApp("/p/space-boys/a/hull");
  const page = await main();
  const versions = within(await page.findByRole("region", { name: "Versions" }));
  expect(versions.queryByRole("checkbox")).toBeNull();
  expect(versions.queryByText("Select two versions to compare them.")).toBeNull();
});

test("Vergleich: beide Seiten mit Nummer, Datum, Ersteller und Notiz, je mit dem Viewer ihrer Version", async () => {
  const calls = server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);

  expect(page.getByRole("link", { name: "Back to Hull" }).getAttribute("href")).toBe(
    "/p/space-boys/a/hull",
  );
  const first = side(page, "Version 1");
  expect(first.getByText("Rainer")).toBeTruthy();
  expect(first.getByText("(person)")).toBeTruthy();
  expect(first.getByText("first sketch")).toBeTruthy();
  expect(first.getByText("Draft")).toBeTruthy();
  expect(document.querySelector("time[datetime='2026-01-01T10:00:00.000Z']")?.textContent).toMatch(
    /2026/,
  );
  const second = side(page, "Version 2");
  expect(second.getByText("ComfyUI Bot")).toBeTruthy();
  expect(second.getByText("(agent)")).toBeTruthy();
  expect(second.getByText("with texture")).toBeTruthy();
  expect(second.getByText("Approved")).toBeTruthy();
  // Die aktuelle Version des Assets ist die 3: weder 1 noch 2 trägt die Marke.
  expect(page.queryByText("Current")).toBeNull();

  // Jede Seite hat den Bild-Viewer, wie auf der Detailseite, für ihre Datei und mit eindeutigem Namen.
  const left = await first.findByRole("application", { name: "Image view: Hull (version 1)" });
  expect(within(left).getByRole("img", { name: "Hull (version 1)" }).getAttribute("src")).toBe(
    `/api/v1/assets/${HULL.id}/versions/1/files/hull.png`,
  );
  const right = await second.findByRole("application", { name: "Image view: Hull (version 2)" });
  expect(within(right).getByRole("img", { name: "Hull (version 2)" }).getAttribute("src")).toBe(
    `/api/v1/assets/${HULL.id}/versions/2/files/hull-v2.png`,
  );
  expect(first.getByText("512 × 512 px")).toBeTruthy();
  expect(second.getByText("1,024 × 768 px")).toBeTruthy();

  // Nur die zwei Versionen werden geladen, nicht die Liste aller mit ihren Metadaten.
  expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/1`);
  expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/2`);
  expect(routes(calls)).not.toContain(`GET /assets/${HULL.id}/versions`);
  expect(routes(calls)).not.toContain(`GET /assets/${HULL.id}/versions/3`);
});

test("Vergleich von der Detailseite aus: Die Versionen kommen aus der frischen Liste, ohne weitere Abrufe", async () => {
  const calls = server();
  const router = renderApp("/p/space-boys/a/hull");
  const page = await main();
  const versions = within(await page.findByRole("region", { name: "Versions" }));
  fireEvent.click(versions.getByRole("checkbox", { name: "Select version 1 for comparison" }));
  fireEvent.click(versions.getByRole("checkbox", { name: "Select version 2 for comparison" }));
  fireEvent.click(versions.getByRole("link", { name: "Compare versions 1 and 2" }));

  const first = await screen.findByRole("region", { name: "Version 1" });
  expect(within(first).getByText("first sketch")).toBeTruthy();
  expect(await screen.findByRole("region", { name: "Differences in metadata" })).toBeTruthy();
  expect(router.state.location.search).toEqual({ a: 1, b: 2 });
  // Die Liste kam einmal, von der Detailseite; für den Vergleich fragt niemand nach den Versionen.
  expect(routes(calls).filter((r) => /\/versions(\/\d+)?$/.test(r))).toEqual([
    `GET /assets/${HULL.id}/versions`,
  ]);
});

test("Liste nicht mehr frisch: Der Vergleich zeigt die Version aus dem Cache und holt sie im Hintergrund neu", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const calls = server();
    renderApp("/p/space-boys/a/hull");
    const page = await main();
    const versions = within(await page.findByRole("region", { name: "Versions" }));
    fireEvent.click(versions.getByRole("checkbox", { name: "Select version 1 for comparison" }));
    fireEvent.click(versions.getByRole("checkbox", { name: "Select version 2 for comparison" }));
    vi.setSystemTime(Date.now() + 60_000);
    fireEvent.click(versions.getByRole("link", { name: "Compare versions 1 and 2" }));

    expect(await screen.findByRole("region", { name: "Version 1" })).toBeTruthy();
    await waitFor(() => expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/1`));
    expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/2`);
  } finally {
    vi.useRealTimers();
  }
});

test("Unterschiede in den Metadaten: nur Zeilen mit Unterschied, Prompt zuerst", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  const diff = within(page.getByRole("region", { name: "Differences in metadata" }));

  expect(diff.getByRole("columnheader", { name: "Version 1" })).toBeTruthy();
  expect(diff.getByRole("columnheader", { name: "Version 2" })).toBeTruthy();
  const rows = diff
    .getAllByRole("row")
    .slice(1) // Kopfzeile
    .map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent));
  expect(rows).toEqual([
    ["Prompt", "lowpoly spaceship hull", "lowpoly spaceship hull, orange paint"],
    ["Size", "2 KB", "3 MB"],
    ["Dimensions", "512 × 512 px", "1,024 × 768 px"],
    ["Seed", "1", "42"],
  ]);
  // Gleiche Werte (Format, Werkzeug, Schritte) fehlen.
  for (const same of ["Format", "Tool", "Steps"]) expect(diff.queryByText(same)).toBeNull();
});

test("gleiche Metadaten: Hinweis statt leerer Tabelle; ein Wert nur auf einer Seite zeigt einen Strich", async () => {
  const twin = version(HULL.id, 2, { ...V1, id: "twin", number: 2 });
  server([V1, twin, V3]);
  const { page, router } = await open(`${COMPARE}?a=1&b=2`);
  expect(page.getByText("The metadata of both versions is identical.")).toBeTruthy();
  expect(page.queryByRole("table")).toBeNull();

  router.history.push(`${COMPARE}?a=1&b=3`);
  // Mit anderen Versionen entsteht die Tabelle neu: Das Element von eben ist weg, also jedes Mal neu suchen.
  const seed = await waitFor(() =>
    within(page.getByRole("region", { name: "Differences in metadata" })).getByRole("row", {
      name: /^Seed/,
    }),
  );
  // Version 3 hat keinen Seed: Strich für die Augen, „nicht vorhanden“ für Screenreader.
  expect(
    within(seed)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["1", "–not available"]);
});

test("lange Werte sind gekürzt und lassen sich aufklappen; alles erscheint nur als Text", async () => {
  const long = `${"orange paint, ".repeat(30)}<img src=x onerror="alert(1)"> end of prompt`;
  const wordy = version(HULL.id, 2, {
    ...V2,
    metadata: { auto: { generator: { tool: "comfyui", prompt: long } } },
  });
  server([V1, wordy, V3]);
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  const diff = within(page.getByRole("region", { name: "Differences in metadata" }));
  const prompt = diff.getByRole("row", { name: /Prompt/ });
  const cell = () => within(prompt).getAllByRole("cell")[1] as HTMLElement;

  expect(cell().textContent?.endsWith("…")).toBe(true);
  expect(cell().textContent).not.toContain("end of prompt");
  const toggle = within(prompt).getByRole("button", { name: "Show all (Prompt)" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(toggle);
  expect(cell().textContent).toBe(long);
  expect(
    within(prompt)
      .getByRole("button", { name: "Show less (Prompt)" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  // Der Prompt mit Markup steht als Text da; es entsteht kein Element.
  expect(cell().querySelector("img")).toBeNull();

  fireEvent.click(within(prompt).getByRole("button", { name: "Show less (Prompt)" }));
  expect(cell().textContent?.endsWith("…")).toBe(true);
  // Kurze Werte brauchen keinen Schalter.
  expect(within(diff.getByRole("row", { name: /^Size/ })).queryByRole("button")).toBeNull();
});

test("ungültige Adresse: Bitte um die Auswahl, ohne etwas zu laden", async () => {
  const calls = server();
  const { page, router } = await open(COMPARE, { compared: false });
  const asksForChoice = () => page.getByText("Choose two versions to compare");
  expect(asksForChoice()).toBeTruthy();
  expect(
    page.getByText("Select two different versions in the version list of the asset."),
  ).toBeTruthy();

  // Nur eine Version, dieselbe Version zweimal, Unsinn: überall dasselbe, kein Absturz.
  for (const search of ["?a=1", "?b=2", "?a=2&b=2", "?a=abc&b=2", "?a=0&b=-1", "?a=1&b=1.5"]) {
    router.history.push(`${COMPARE}${search}`);
    await waitFor(() => expect(router.state.location.href).toBe(`${COMPARE}${search}`));
    expect(asksForChoice(), search).toBeTruthy();
    expect(page.queryByRole("region", { name: "Version 1" })).toBeNull();
  }
  expect(routes(calls).filter((r) => /\/versions/.test(r))).toEqual([]);
  // Der Rückweg zur Detailseite bleibt.
  expect(page.getByRole("link", { name: "Back to Hull" })).toBeTruthy();
});

test("fehlt die Auswahl, führt „Choose versions“ zur Versionsliste der Detailseite", async () => {
  server();
  const { page, router } = await open(`${COMPARE}?a=1`, { compared: false });

  const link = page.getByRole("link", { name: "Choose versions" });
  expect(link.getAttribute("href")).toBe("/p/space-boys/a/hull");
  fireEvent.click(link);
  expect(await page.findByRole("region", { name: "Versions" })).toBeTruthy();
  expect(router.state.location.pathname).toBe("/p/space-boys/a/hull");
});

test("unbekannte Version: Hinweis mit der Nummer; sonstiger Fehler: Meldung mit „Erneut versuchen“", async () => {
  const calls = server();
  const { page, router } = await open(`${COMPARE}?a=1&b=9`, { compared: false });
  await page.findByText("Version 9 does not exist");
  expect(page.queryByRole("region", { name: "Version 1" })).toBeNull();

  router.history.push(`${COMPARE}?a=8&b=2`);
  await page.findByText("Version 8 does not exist");
  expect(routes(calls)).toContain(`GET /assets/${HULL.id}/versions/9`);

  cleanup();
  server([V1, V2, V3], { failing: [`GET /assets/${HULL.id}/versions/2`] });
  const again = await open(`${COMPARE}?a=1&b=2`, { compared: false });
  expect(
    within(await again.page.findByRole("alert")).getByText("Internal server error"),
  ).toBeTruthy();
  expect(again.page.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("schlägt nur das Auffrischen der Versionen fehl, bleibt der Vergleich mit dem letzten Stand stehen", async () => {
  const failing: string[] = [];
  server([V1, V2, V3], { failing });
  const { router, page } = await open(`${COMPARE}?a=1&b=2`);

  failing.push(`GET /assets/${HULL.id}/versions/1`, `GET /assets/${HULL.id}/versions/2`);
  const queryClient = router.options.context.queryClient;
  await refetchOnce(queryClient);

  const failed = queryClient.getQueryCache().findAll({
    predicate: (query) => query.state.status === "error",
  });
  expect(failed).toHaveLength(2); // beide Versionen gescheitert, ihre Daten noch da
  expect(page.queryByRole("alert")).toBeNull();
  expect(side(page, "Version 1").getByText("first sketch")).toBeTruthy();
  expect(side(page, "Version 2").getByText("with texture")).toBeTruthy();
  expect(page.getByRole("region", { name: "Differences in metadata" })).toBeTruthy();
});

test("unbekanntes Asset: 404-Seite", async () => {
  server();
  renderApp("/p/space-boys/a/nope/compare?a=1&b=2");
  expect(await screen.findByRole("heading", { name: "Page not found" })).toBeTruthy();
});

test("ohne Bild auf einer Seite: kein Schieberegler, die andere Seite zeigt weiter ihren Viewer", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=3`);

  expect(page.queryByRole("button", { name: "Slider" })).toBeNull();
  expect(await side(page, "Version 1").findByRole("application")).toBeTruthy();
  // Version 3 ist ein Archiv: Dateiinfo mit Download, wie auf der Detailseite.
  const archive = side(page, "Version 3");
  expect(archive.getByText("No preview for this file type yet.")).toBeTruthy();
  expect(archive.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${HULL.id}/versions/3/files/hull.zip`,
  );
  // Die Unterschiede gibt es trotzdem: Größe und Format.
  const diff = within(page.getByRole("region", { name: "Differences in metadata" }));
  expect(diff.getByText("application/zip")).toBeTruthy();
});

test("Schieberegler: Ansicht umschalten; beide Bilder übereinander, die Seiten behalten ihre Angaben", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  const sideBySide = page.getByRole("button", { name: "Side by side" });
  const sliderMode = page.getByRole("button", { name: "Slider" });
  expect(sideBySide.getAttribute("aria-pressed")).toBe("true");
  expect(sliderMode.getAttribute("aria-pressed")).toBe("false");
  await side(page, "Version 1").findByRole("application");

  fireEvent.click(sliderMode);
  expect(sliderMode.getAttribute("aria-pressed")).toBe("true");
  expect(sideBySide.getAttribute("aria-pressed")).toBe("false");
  // Ein gemeinsamer Rahmen statt zweier Viewer; die Angaben zu den Versionen bleiben.
  const stage = await page.findByRole("application", {
    name: "Image comparison: Hull (version 1) and Hull (version 2)",
  });
  expect(page.getAllByRole("application")).toHaveLength(1);
  expect(page.getByRole("region", { name: "Image comparison" })).toBeTruthy();
  expect(side(page, "Version 1").getByText("first sketch")).toBeTruthy();
  expect(side(page, "Version 2").getByText("with texture")).toBeTruthy();
  expect(within(stage).getByRole("img", { name: "Hull (version 1)" })).toBeTruthy();
  expect(within(stage).getByRole("img", { name: "Hull (version 2)" })).toBeTruthy();
  // Die Metadaten-Tabelle gibt es in beiden Ansichten.
  expect(page.getByRole("region", { name: "Differences in metadata" })).toBeTruthy();

  fireEvent.click(sideBySide);
  expect(
    await side(page, "Version 2").findByRole("application", { name: /Image view/ }),
  ).toBeTruthy();
  expect(page.queryByRole("slider")).toBeNull();
});

/** Die Bildflächen im Rahmen des Vergleichs: je Bild die Fläche, auf der es liegt (Größe und Lage). */
const layers = (page: ReturnType<typeof within>) =>
  ["Hull (version 1)", "Hull (version 2)"].map((name) => {
    const img = page.getByRole("img", { name });
    const canvas = img.parentElement as HTMLElement;
    const clip = (canvas.parentElement as HTMLElement).style.clipPath;
    const { width, height, transform } = canvas.style;
    return { img, width, height, transform, clip };
  });

test("Schieberegler: gleiche Anzeigegröße für unterschiedlich große Bilder, jedes zeigt nur seine Seite", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("button", { name: "Slider" }));
  await page.findByRole("slider");

  // 512 × 512 und 1024 × 768: beide liegen auf der Fläche, in die beide passen (1024 × 768), eingepasst in den Rahmen 800 × 600.
  const [first, second] = layers(page);
  expect(first).toMatchObject({ width: "1024px", height: "768px" });
  expect(second).toMatchObject({ width: "1024px", height: "768px" });
  expect(first?.transform).toBe(second?.transform);
  expect(first?.transform).toContain("scale(0.78125)");
  // Beide behalten ihr Seitenverhältnis (das quadratische bekommt Ränder), statt sich zu verzerren.
  expect(first?.img.className).toContain("object-contain");
  expect(second?.img.className).toContain("object-contain");
  // In der Mitte des Bildes (es füllt den Rahmen von 800 px): links die erste Version, rechts die zweite.
  expect(first?.clip).toBe("inset(0 400px 0 0)");
  expect(second?.clip).toBe("inset(0 0 0 400px)");

  // Zoom und Lage gelten für beide gemeinsam.
  fireEvent.click(page.getByRole("button", { name: "Actual size (1:1)" }));
  const [zoomedFirst, zoomedSecond] = layers(page);
  expect(zoomedFirst?.transform).toBe(zoomedSecond?.transform);
  expect(zoomedFirst?.transform).toContain("scale(1)");
});

test("Schieberegler per Tastatur: Pfeile, Bild auf/ab, Pos1 und Ende; Werte stehen in ARIA", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("button", { name: "Slider" }));
  const handle = slider(page);

  expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
  expect(handle.getAttribute("aria-valuemin")).toBe("0");
  expect(handle.getAttribute("aria-valuemax")).toBe("100");
  expect(now(handle)).toBe("50");
  expect(handle.getAttribute("aria-valuetext")).toBe("50% version 1, 50% version 2");
  expect(handle.tabIndex).toBe(0);

  const press = (key: string) => fireEvent.keyDown(handle, { key });
  press("ArrowRight");
  expect(now(handle)).toBe("51");
  press("ArrowLeft");
  press("ArrowLeft");
  expect(now(handle)).toBe("49");
  press("PageUp");
  expect(now(handle)).toBe("59");
  press("PageDown");
  press("PageDown");
  expect(now(handle)).toBe("39");
  press("End");
  expect(now(handle)).toBe("100");
  press("ArrowRight"); // am Rand bleibt es
  expect(now(handle)).toBe("100");
  expect(handle.getAttribute("aria-valuetext")).toBe("100% version 1, 0% version 2");
  press("Home");
  expect(now(handle)).toBe("0");

  // Die Bilder folgen: Ganz links ist nur noch die zweite Version zu sehen.
  const [first, second] = layers(page);
  expect(first?.clip).toBe("inset(0 800px 0 0)");
  expect(second?.clip).toBe("inset(0 0 0 0px)");

  // Andere Tasten bewegen nichts und werden nicht verschluckt; Strg/Befehl gehören dem Browser.
  expect(fireEvent.keyDown(handle, { key: "Tab" })).toBe(true);
  expect(fireEvent.keyDown(handle, { key: "ArrowRight", ctrlKey: true })).toBe(true);
  expect(now(handle)).toBe("0");
  expect(fireEvent.keyDown(handle, { key: "ArrowRight" })).toBe(false); // behandelt: kein Scrollen der Seite
});

test("Schieberegler per Maus und Finger: Ziehen verschiebt die Linie, nicht das Bild", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("button", { name: "Slider" }));
  const handle = slider(page);
  // Zoomen, damit das Bild ragt und sich verschieben ließe.
  fireEvent.click(page.getByRole("button", { name: "Actual size (1:1)" }));
  const before = layers(page)[0]?.transform;

  const pointer = (
    type: "pointerDown" | "pointerMove" | "pointerUp",
    clientX: number,
    pointerType = "mouse",
  ) => fireEvent[type](handle, { pointerId: 1, pointerType, button: 0, clientX, clientY: 300 });

  // Maus: Fassen etwas neben der Linie (410 statt 400); sie springt nicht, sondern wandert um den Weg mit.
  pointer("pointerDown", 410);
  expect(now(handle)).toBe("50");
  pointer("pointerMove", 610);
  expect(now(handle)).toBe("75");
  pointer("pointerMove", 100000); // weit über den Rand hinaus
  expect(now(handle)).toBe("100");
  pointer("pointerUp", 0);
  pointer("pointerMove", 200); // nach dem Loslassen passiert nichts mehr
  expect(now(handle)).toBe("100");

  // Finger: ebenso.
  pointer("pointerDown", 800, "touch");
  pointer("pointerMove", 200, "touch");
  expect(now(handle)).toBe("25");
  pointer("pointerUp", 0, "touch");

  // Rechte Maustaste fasst nicht an.
  fireEvent.pointerDown(handle, { pointerId: 2, pointerType: "mouse", button: 2, clientX: 200 });
  fireEvent.pointerMove(handle, { pointerId: 2, pointerType: "mouse", clientX: 700 });
  expect(now(handle)).toBe("25");

  // Das Bild blieb, wo es war.
  expect(layers(page)[0]?.transform).toBe(before);
  // Der Griff hat eine große Trefferfläche; waagerechtes Wischen gehört ihm, senkrechtes scrollt die Seite.
  expect(handle.className).toContain("touch-pan-y");
  expect(handle.className).not.toContain("touch-none");
});

/** Zwei Hochformat-Bilder: Auf der Fläche 300 × 600 liegen sie im Rahmen 800 × 600 bei Pixel 250 bis 550. */
const portraitPair = () => {
  const portrait = (v: Version, width: number, height: number) =>
    version(HULL.id, v.number, { ...v, metadata: { auto: { image: { width, height } } } });
  return [portrait(V1, 300, 600), portrait(V2, 150, 300), V3];
};
/** Wo die Linie im Rahmen steht (Pixel von links). */
const lineAt = (handle: HTMLElement) => Number.parseFloat(handle.style.left);

test("Schieberegler: Die Linie wandert nur über das Bild, nicht über den leeren Rand des Rahmens", async () => {
  server(portraitPair());
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("button", { name: "Slider" }));
  const handle = await page.findByRole("slider");
  const clips = () => layers(page).map((layer) => layer.clip);

  // Mitte: Pixel 400 (Mitte des Bildes). Pos1 und Ende sind die Ränder des Bildes, nicht die des Rahmens.
  expect(lineAt(handle)).toBe(400);
  fireEvent.keyDown(handle, { key: "Home" });
  expect(lineAt(handle)).toBe(250);
  expect(clips()).toEqual(["inset(0 550px 0 0)", "inset(0 0 0 250px)"]);
  fireEvent.keyDown(handle, { key: "End" });
  expect(lineAt(handle)).toBe(550);
  expect(clips()).toEqual(["inset(0 250px 0 0)", "inset(0 0 0 550px)"]);

  // Jeder Tastendruck bewegt die Linie und ändert, was zu sehen ist: keine tote Strecke von Rand zu Rand.
  fireEvent.keyDown(handle, { key: "Home" });
  const lines = [lineAt(handle)];
  const seen = [clips()[0]];
  for (let i = 0; i < 10; i++) {
    fireEvent.keyDown(handle, { key: "PageUp" });
    lines.push(lineAt(handle));
    seen.push(clips()[0]);
  }
  expect(lines).toEqual([250, 280, 310, 340, 370, 400, 430, 460, 490, 520, 550]);
  expect(new Set(seen).size).toBe(11);
  fireEvent.keyDown(handle, { key: "Home" });
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(lineAt(handle)).toBe(253); // 1 % von 300 Pixeln

  // Die Beschriftungen sitzen an den oberen Ecken des Bildes, nicht des Rahmens.
  const [first, second] = [
    page.getByText("Version 1", { selector: "span[aria-hidden]" }),
    page.getByText("Version 2", { selector: "span[aria-hidden]" }),
  ];
  expect(first.style.left).toBe("258px"); // 250 + 8
  expect(second.style.left).toBe("542px"); // 550 - 8, mit der Breite nach links verschoben
  expect(second.className).toContain("-translate-x-full");
});

test("Schieberegler per Maus: Der Zeiger im Rand neben dem Bild setzt die Linie an dessen Kante", async () => {
  server(portraitPair());
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("button", { name: "Slider" }));
  const handle = await page.findByRole("slider");
  const pointer = (type: "pointerDown" | "pointerMove" | "pointerUp", clientX: number) =>
    fireEvent[type](handle, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX,
      clientY: 300,
    });

  pointer("pointerDown", 400); // genau auf der Linie
  pointer("pointerMove", 475); // Dreiviertel des Bildes: 250 + 0,75 × 300 = 475
  expect(now(handle)).toBe("75");
  expect(lineAt(handle)).toBe(475);
  pointer("pointerMove", 100); // im Rand links vom Bild
  expect(now(handle)).toBe("0");
  expect(lineAt(handle)).toBe(250);
  pointer("pointerMove", 790); // im Rand rechts
  expect(now(handle)).toBe("100");
  expect(lineAt(handle)).toBe(550);
  pointer("pointerUp", 790);

  // Gefasst neben der Linie (10 px rechts davon): Sie springt nicht, sondern folgt dem Weg des Zeigers.
  pointer("pointerDown", 560);
  pointer("pointerMove", 500);
  expect(lineAt(handle)).toBe(490);
  expect(now(handle)).toBe("80");
  pointer("pointerUp", 500);
});

test("Schieberegler: Zoomt man über den Rahmen hinaus, bleibt die Linie im Rahmen und folgt dem Rahmen", async () => {
  server(portraitPair());
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("button", { name: "Slider" }));
  const handle = await page.findByRole("slider");
  for (let i = 0; i < 5; i++) fireEvent.click(page.getByRole("button", { name: "Zoom in" })); // 300 px -> 916 px Breite
  fireEvent.keyDown(handle, { key: "Home" });
  expect(lineAt(handle)).toBe(0);
  fireEvent.keyDown(handle, { key: "End" });
  expect(Math.abs(lineAt(handle) - 800)).toBeLessThan(1); // halber Pixel Rundung, siehe `visibleRect`
  fireEvent.keyDown(handle, { key: "Home" });
  fireEvent.keyDown(handle, { key: "PageUp" });
  expect(lineAt(handle)).toBeCloseTo(80, 0);
});

test("Pfeiltasten am Regler verschieben nicht das Bild; am Rahmen schon", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("button", { name: "Slider" }));
  const handle = slider(page);
  const stage = page.getByRole("application");
  fireEvent.click(page.getByRole("button", { name: "Actual size (1:1)" }));
  const before = layers(page)[0]?.transform;

  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(now(handle)).toBe("51");
  expect(layers(page)[0]?.transform).toBe(before);

  // Am Rahmen verschieben die Pfeile das Bild wie im Viewer, der Regler bleibt.
  fireEvent.keyDown(stage, { key: "ArrowRight" });
  expect(layers(page)[0]?.transform).not.toBe(before);
  expect(now(handle)).toBe("51");
  // Zoomtasten gelten auch bei Fokus auf dem Regler (sie bubblen zum Rahmen).
  fireEvent.keyDown(handle, { key: "0" });
  expect(layers(page)[0]?.transform).toContain("scale(0.78125)");
});

test("Schieberegler: zuerst die Thumbnails beider Versionen, die Originale erst danach", async () => {
  const thumb = (sha: string): RenditionList => ({
    status: "done",
    items: [
      { kind: "thumb-1024", sha256: sha, source: "generated", size: 900, mime: "image/webp" },
    ],
  });
  const T1 = "1".repeat(64);
  const T2 = "2".repeat(64);
  server([V1, V2, V3], {
    renditions: { [`${HULL.id}/1`]: thumb(T1), [`${HULL.id}/2`]: thumb(T2) },
  });
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("button", { name: "Slider" }));
  await page.findByRole("slider");
  const sources = () =>
    [...document.querySelectorAll("main img")].map((i) => i.getAttribute("src"));
  // Zuerst nur die Vorschauen beider Versionen; die Originale laden noch nicht.
  await waitFor(() => expect(sources()).toContain(`/api/v1/blobs/${T1}`));
  expect(sources()).toContain(`/api/v1/blobs/${T2}`);
  expect(sources().filter((s) => s?.includes("/files/"))).toEqual([]);

  // Sind die Vorschauen da, folgen die Originale.
  for (const preview of document.querySelectorAll<HTMLImageElement>("main img")) {
    fireEvent.load(preview);
  }
  await waitFor(() =>
    expect(sources().filter((s) => s?.includes("/files/"))).toEqual([
      `/api/v1/assets/${HULL.id}/versions/1/files/hull.png`,
      `/api/v1/assets/${HULL.id}/versions/2/files/hull-v2.png`,
    ]),
  );
});

test("Ladefehler eines Bildes im Vergleich nennt, welche Version es ist", async () => {
  server();
  const { page } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("button", { name: "Slider" }));
  await page.findByRole("slider");

  fireEvent.error(page.getByRole("img", { name: "Hull (version 2)" }));
  expect((await page.findByRole("alert")).textContent).toBe(
    "Hull (version 2): The image could not be displayed.",
  );
  // Das andere Bild und der Regler bleiben bedienbar.
  expect(page.getByRole("img", { name: "Hull (version 1)" })).toBeTruthy();
  fireEvent.keyDown(slider(page), { key: "ArrowLeft" });
  expect(now(slider(page))).toBe("49");
});

test("Wechsel der Versionen in der Adresse beginnt neu: neue Daten, Ansicht zurück auf nebeneinander", async () => {
  server([V1, V2, version(HULL.id, 3, { ...V2, id: "v3png", number: 3, note: "third" })]);
  const { page, router } = await open(`${COMPARE}?a=1&b=2`);
  fireEvent.click(page.getByRole("button", { name: "Slider" }));
  await page.findByRole("slider");

  router.history.push(`${COMPARE}?a=2&b=3`);
  await page.findByText("third");
  expect(page.queryByRole("region", { name: "Version 1" })).toBeNull();
  expect(page.getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(await side(page, "Version 3").findByRole("application")).toBeTruthy();
});
