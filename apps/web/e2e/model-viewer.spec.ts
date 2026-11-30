import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, colorsIn, expectPhoneFit, touch } from "./helpers.ts";

/** Der Schalter für Kollisions- und Hilfsformen; es gibt ihn nur, wenn das Modell solche Knoten hat (#272). */
const SHOW_HIDDEN = "Show collision and helper shapes";
const viewerOf = (page: Page) => page.getByRole("region", { name: "3D viewer" });
const stageOf = (page: Page, name: string) =>
  page.getByRole("application", { name: `3D view: ${name}` });

/** Alle Anfragen der Seite (auch von Workern), um am Ende zu prüfen, dass keine den eigenen Server verlässt (N-5). */
function recordRequests(page: Page) {
  const urls: string[] = [];
  page.context().on("request", (request) => urls.push(request.url()));
  return {
    urls,
    foreign: (baseURL: string) =>
      urls.filter(
        (url) => !/^(data|blob):/.test(url) && new URL(url).origin !== new URL(baseURL).origin,
      ),
  };
}

/** Fehler und Warnungen von three.js auf der Konsole; der Viewer soll ohne sie auskommen. */
function recordConsoleProblems(page: Page) {
  const problems: string[] = [];
  page.on("console", (message) => {
    const three = message.type() === "warning" && message.text().includes("THREE");
    if (message.type() === "error" || three) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  return problems;
}

/** Ein Bildschirmfoto eines Ausschnitts. */
type Shot = () => Promise<Buffer>;

/** Das Foto, sobald es sich nicht mehr ändert. */
async function stableShot(shot: Shot) {
  let last = await shot();
  await expect
    .poll(async () => {
      const next = await shot();
      const same = next.equals(last);
      last = next;
      return same;
    })
    .toBe(true);
  return last;
}

/**
 * Die Mitte der Ansicht (40 × 40 px). Wo sie liegt, wird vor jedem Foto neu gemessen: Playwright scrollt vor einem Klick
 * sein Ziel ins Bild („Rebuild view“ unter der Ansicht, „Wireframe“ über ihr). Ein einmal gemessener Ausschnitt zeigte
 * danach je nach Höhe der Seite etwas anderes als die Ansicht, etwa die Tag-Zeile darüber.
 */
const centerOf =
  (page: Page, stage: Locator): Shot =>
  async () => {
    const box = await stage.boundingBox();
    if (!box) throw new Error("Ansicht nicht sichtbar");
    const clip = { x: box.x + box.width / 2 - 20, y: box.y + box.height / 2 - 20 };
    return page.screenshot({ clip: { ...clip, width: 40, height: 40 } });
  };

/**
 * Zeichnet die Szene das Modell? Die Mitte der Ansicht zeigt das Modell (die Kamera zielt auf seine Mitte); mit
 * Drahtgitter sieht sie anders aus und danach wieder wie vorher. Ohne Modell änderte das Umschalten nichts.
 */
async function expectModelDrawn(page: Page, stage: Locator) {
  await expect(stage).toHaveAttribute("aria-busy", "false"); // das erste Bild steht
  const center = centerOf(page, stage);
  const solid = await stableShot(center);
  const wireframe = page.getByRole("button", { name: "Wireframe" });
  await wireframe.click();
  await expect(wireframe).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await center()).equals(solid)).toBe(false);
  await wireframe.click();
  await expect(wireframe).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await center()).equals(solid)).toBe(true);
}

test("3D viewer: box.glb shows with its triangles and size in meters, without foreign requests", async ({
  page,
  baseURL,
}) => {
  const requests = recordRequests(page);
  const problems = recordConsoleProblems(page);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const box = await data.createBox("models", "Box");
  // Polycount und Bounding Box liest ein Hintergrund-Job aus der Datei.
  await expect
    .poll(async () => (await data.versions(box.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12 } });

  await page.goto("/p/models/a/box");
  const viewer = viewerOf(page);
  const stage = stageOf(page, "Box");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(stage.locator("canvas")).toBeVisible();
  await expect(viewer.getByText("12 triangles")).toBeVisible();
  await expect(viewer.getByText("2 × 1 × 0.5 m")).toBeVisible();
  await expect(viewer.getByText(/uploaded .glb preview/)).toHaveCount(0);
  // Ohne Kollisions- oder Hilfsformen gibt es nichts einzublenden.
  await expect(page.getByRole("button", { name: SHOW_HIDDEN })).toHaveCount(0);
  await expectModelDrawn(page, stage);

  // Werkzeugleiste: Schalter zeigen ihren Zustand, die Licht-Presets wechseln.
  const turntable = page.getByRole("button", { name: "Turntable (rotate automatically)" });
  await turntable.click();
  await expect(turntable).toHaveAttribute("aria-pressed", "true");
  await turntable.click();
  await page.getByRole("button", { name: "Outdoor" }).click();
  await expect(page.getByRole("button", { name: "Outdoor" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Neutral" }).click();
  await page.getByRole("button", { name: "Reset camera" }).click();
  // Tasten wirken, sobald die Ansicht den Fokus hat.
  await stage.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("0");

  expect(requests.urls).toContain(`${baseURL}/api/v1/assets/${box.id}/versions/1/files/box.glb`);
  expect(requests.foreign(baseURL)).toEqual([]);
  expect(problems).toEqual([]);
});

test("3D viewer: a collision-only node is hidden and left out of the numbers; the toggle shows it and hides it again", async ({
  page,
  baseURL,
}) => {
  const problems = recordConsoleProblems(page);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const drone = await data.createCollisionBox("models", "Drone");
  // Kennzahlen nur des Quaders, die Kollisionsform zählt als ausgeblendet. Erst abwarten: Dann ist die Seite immer gleich
  // hoch (`centerOf`).
  await expect
    .poll(async () => (await data.versions(drone.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12, meshes: 1, hiddenNodes: 1 } });

  await page.goto("/p/models/a/drone");
  const viewer = viewerOf(page);
  const stage = stageOf(page, "Drone");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(viewer.getByText("12 triangles")).toBeVisible();
  await expect(viewer.getByText("2 × 1 × 0.5 m")).toBeVisible();
  const facts = page.getByRole("region", { name: "Metadata" });
  await expect(facts.getByText("Hidden (collision etc.)")).toBeVisible();
  await expectModelDrawn(page, stage);

  // Eingeblendet liegt die Kollisionsform halbtransparent über dem Quader: Die Mitte sieht anders aus, danach wie vorher.
  const center = centerOf(page, stage);
  const solid = await stableShot(center);
  const toggle = page.getByRole("button", { name: SHOW_HIDDEN });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await center()).equals(solid)).toBe(false);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await center()).equals(solid)).toBe(true);
  expect(problems).toEqual([]);
});

test("3D viewer: a lost WebGL context shows a notice, the model is drawn again after the restore or a rebuild", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const box = await data.createBox("models", "Box");
  // Erst die Metadaten abwarten: Mit ihnen ist die Seite immer gleich hoch, statt je nach Tempo des Jobs. Dann scrollt
  // der Klick auf „Rebuild view“ die Werkzeugleiste aus dem Bild und der auf „Wireframe“ wieder zurück (`centerOf`).
  await expect
    .poll(async () => (await data.versions(box.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12 } });

  await page.goto("/p/models/a/box");
  const stage = stageOf(page, "Box");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expectModelDrawn(page, stage);

  /** Der Browser entzieht den WebGL-Kontext der Leinwand; `restore` gibt ihn zurück. */
  const loseContext = () =>
    page.locator("canvas").evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      const extension = gl?.getExtension("WEBGL_lose_context");
      if (!extension) throw new Error("WEBGL_lose_context fehlt");
      Object.assign(window, { restoreContext: () => extension.restoreContext() });
      extension.loseContext();
    });
  const restoreContext = () =>
    page.evaluate(() => (window as unknown as { restoreContext: () => void }).restoreContext());
  const notice = page.getByRole("alert").filter({ hasText: "The graphics driver interrupted" });

  // Gibt der Browser den Kontext zurück, verschwindet der Hinweis, und das Modell ist wieder zu sehen.
  await loseContext();
  await expect(notice).toBeVisible();
  await restoreContext();
  await expect(notice).toBeHidden();
  await expectModelDrawn(page, stage);

  // Kommt er nicht zurück, baut „Rebuild view“ die Szene mit einem neuen Kontext auf.
  await loseContext();
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Rebuild view" }).click();
  await expect(notice).toBeHidden();
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expectModelDrawn(page, stage);
});

test("3D viewer: a .gltf with an embedded buffer and texture loads from data: and blob: addresses", async ({
  page,
  baseURL,
}) => {
  const requests = recordRequests(page);
  const problems = recordConsoleProblems(page);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  await data.createEmbeddedBox("models", "Embedded");

  await page.goto("/p/models/a/embedded");
  const stage = stageOf(page, "Embedded");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  // Konnte der Loader Buffer oder Textur nicht lesen, fiele der Viewer auf die Dateiinfo zurück, ohne Canvas.
  await expect(stage.locator("canvas")).toBeVisible();
  await expectModelDrawn(page, stage);
  expect(requests.foreign(baseURL)).toEqual([]);
  expect(problems).toEqual([]);
});

test("3D viewer: three.js loads only once a model is shown, not with the rest of the app", async ({
  page,
  baseURL,
}) => {
  const scripts: Promise<string>[] = [];
  page.on("response", (response) => {
    if (response.request().resourceType() === "script") scripts.push(response.text());
  });
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  await data.createImage("models", "Hull");
  await data.createBox("models", "Box");

  // Ein Bild: App, Detailseite und Bild-Viewer sind geladen, three.js nicht (es setzt beim Laden `window.__THREE__`).
  await page.goto("/p/models/a/hull");
  await expect(page.getByRole("region", { name: "Image viewer" })).toBeVisible();
  const before = await Promise.all(scripts);
  expect(before.length).toBeGreaterThan(0);
  expect(before.filter((script) => script.includes("__THREE__"))).toEqual([]);
  expect(await page.evaluate(() => "__THREE__" in window)).toBe(false);

  // In der App zum Modell (ohne Neuladen): Jetzt kommt der Chunk mit three.js dazu.
  await page.getByRole("link", { name: "Models", exact: true }).first().click();
  await page.getByRole("link", { name: "Box", exact: true }).click();
  await expect(stageOf(page, "Box")).toHaveAttribute("aria-busy", "false");
  expect(await page.evaluate(() => (window as { __THREE__?: string }).__THREE__)).toMatch(/^\d+$/);
  const after = await Promise.all(scripts);
  expect(after.filter((script) => script.includes("__THREE__"))).toHaveLength(1);
});

test.describe("on a phone with touch", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("3D viewer: the toolbar with the toggle for collision shapes fits the screen, every target is 44 px", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Models");
    const drone = await data.createCollisionBox("models", "Drone");
    await expect
      .poll(async () => (await data.versions(drone.id))[0]?.metadata.auto)
      .toMatchObject({ model: { hiddenNodes: 1 } });
    await page.goto("/p/models/a/drone");
    await expect(stageOf(page, "Drone")).toHaveAttribute("aria-busy", "false");
    const toggle = page.getByRole("button", { name: SHOW_HIDDEN });
    await expect(toggle).toBeVisible();
    await expectPhoneFit(page, "3D viewer with collision shapes");
    await toggle.tap();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expectPhoneFit(page, "3D viewer with collision shapes shown");
  });

  test("3D viewer: the stage is low enough to scroll beside it; one finger on it orbits in every direction and does not scroll", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Models");
    await data.createBox("models", "Box");

    await page.goto("/p/models/a/box");
    const stage = stageOf(page, "Box");
    await expect(stage).toHaveAttribute("aria-busy", "false");
    const main = page.getByRole("main");
    const scrolled = () => main.evaluate((el) => el.scrollTop);
    expect(await main.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);

    // Die Bühne lässt Platz zum Scrollen: höchstens 45 % des Bildschirms (325 px von 812), also bleibt neben ihr über die
    // Hälfte der Seite frei, und sie ist hoch genug, das Modell zu beurteilen.
    const frame = await box(stage);
    expect(frame.height).toBeLessThanOrEqual(0.45 * 812);
    expect(frame.height).toBeGreaterThanOrEqual(256);
    expect(frame.width).toBeGreaterThan(340); // sie füllt die Breite: Seitlich ist kein Platz, darum oben und unten
    await expectModelDrawn(page, stage);
    expect(await scrolled()).toBe(0);

    // Über der Bühne stehen Zeilen mit Knöpfen von 44 px: Sie beginnt tief im Fenster, bei einer Seite mit den Maßen des
    // Modells (die der Job erst nach dem Laden liefert) noch tiefer. Eine Berührung außerhalb des Fensters kommt nicht an:
    // Sie trifft die Seite, nicht die Bühne, und der Finger drehte nichts. Darum erst ganz ins Bild holen und dort messen;
    // ab hier zählt die Lage der Seite (`resting`), nicht mehr 0.
    await stage.scrollIntoViewIfNeeded();
    const resting = await scrolled();
    const shown = await box(stage);

    // Ein Finger, der auf der Bühne senkrecht nach oben zieht (das scrollte die Seite nach unten, wenn die Bühne es zuließe),
    // dreht das Modell und scrollt die Seite nicht. Das Nachrollen eines Wischens abwarten, bevor gemessen wird.
    const before = await stableShot(() => page.screenshot({ clip: shown }));
    const c = { x: shown.x + shown.width / 2, y: shown.y + shown.height / 2 };
    await touch(page, [{ from: { x: c.x, y: c.y + 80 }, to: { x: c.x, y: c.y - 80 } }]);
    await expect
      .poll(async () => (await page.screenshot({ clip: shown })).equals(before))
      .toBe(false);
    await page.waitForTimeout(500);
    expect(await scrolled()).toBe(resting);
    // Auch waagerecht, wie vorher.
    const tilted = await stableShot(() => page.screenshot({ clip: shown }));
    await touch(page, [{ from: { x: c.x - 80, y: c.y }, to: { x: c.x + 80, y: c.y } }]);
    await expect
      .poll(async () => (await page.screenshot({ clip: shown })).equals(tilted))
      .toBe(false);
    await page.waitForTimeout(500);
    expect(await scrolled()).toBe(resting);

    // Gegenprobe: Ein Finger neben der Bühne (über ihr, auf der Werkzeugleiste) scrollt die Seite.
    const above = { x: shown.x + 8, y: shown.y - 10 };
    await touch(page, [{ from: above, to: { x: above.x, y: above.y - 120 } }]);
    await expect.poll(scrolled).toBeGreaterThan(resting);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("3D viewer: a .blend main file shows its uploaded preview-glb; the toolbar fits the screen", async ({
    page,
    baseURL,
  }) => {
    const requests = recordRequests(page);
    const problems = recordConsoleProblems(page);
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Models");
    const { asset, previewSha256 } = await data.createBlendWithPreview("models", "Ship");
    // Die .blend ist nur ein Platzhalter: Polycount und Maße liest der Hintergrund-Job aus der Vorschau. Erst abwarten,
    // dann ist die Seite immer gleich hoch (`centerOf`), statt je nach Tempo des Jobs.
    await expect
      .poll(async () => (await data.versions(asset.id))[0]?.metadata.auto)
      .toMatchObject({ model: { triangles: 12, source: "preview-glb" } });

    await page.goto("/p/models/a/ship");
    const viewer = viewerOf(page);
    const stage = stageOf(page, "Ship");
    await expect(stage).toHaveAttribute("aria-busy", "false");
    await expect(
      viewer.getByText("Showing the uploaded .glb preview; the main file is ship.blend."),
    ).toBeVisible();
    // Kennzahlen aus der Vorschau, mit Hinweis auf die Quelle: Sie beschreiben die Vorschau, nicht die .blend.
    await expect(viewer.getByText("12 triangles")).toBeVisible();
    await expect(viewer.getByText("2 × 1 × 0.5 m")).toBeVisible();
    await expect(viewer.getByText("from the preview")).toBeVisible();
    // Auch die Fakten im Metadaten-Panel nennen die Vorschau als Quelle statt die .blend.
    const facts = page.getByRole("region", { name: "Metadata" });
    await expect(facts.getByText("Measured on")).toBeVisible();
    await expect(facts.getByText("preview-glb")).toBeVisible();
    expect(requests.urls).toContain(`${baseURL}/api/v1/blobs/${previewSha256}`);
    await expectModelDrawn(page, stage);

    // Die Werkzeugleiste bricht um, statt die Seite seitlich scrollen zu lassen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
    for (const name of ["Reset camera", "Wireframe", "Studio", "Outdoor", "Neutral"]) {
      const button = await page.getByRole("button", { name }).boundingBox();
      expect(button && button.x + button.width).toBeLessThanOrEqual(375);
    }

    expect(requests.foreign(baseURL)).toEqual([]);
    expect(problems).toEqual([]);
  });
});

// ADR 0029: Die 3D-Szene steht auf der Bühne; ihr Fokusring (`stage-ring`, innen am Rand) liegt über dem Canvas.
test("3D viewer: on the stage, the focus ring is drawn over the canvas", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space");
  const asset = await data.createHull("space", "Hull");
  await page.goto(`/p/space/a/${asset.slug}`);
  const stage = stageOf(page, "Hull");
  await expect(stage).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
  await expect(stage).toHaveAttribute("data-slot", "stage");
  await page.keyboard.press("Shift");
  await stage.focus();
  await expect(stage).toHaveCSS("outline-style", "solid");
  const frame = await box(stage);
  const edge = { x: frame.x + 1, y: frame.y + frame.height / 2 - 20, width: 3, height: 40 };
  expect(await colorsIn(page, edge)).toContain("147,171,255");
});
