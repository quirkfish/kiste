import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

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

/** Ein Ausschnitt der Seite, sobald er sich nicht mehr ändert. */
async function stableShot(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
) {
  let last = await page.screenshot({ clip });
  await expect
    .poll(async () => {
      const next = await page.screenshot({ clip });
      const same = next.equals(last);
      last = next;
      return same;
    })
    .toBe(true);
  return last;
}

/**
 * Zeichnet die Szene das Modell? Die Mitte der Ansicht zeigt das Modell (die Kamera zielt auf seine Mitte); mit
 * Drahtgitter sieht sie anders aus und danach wieder wie vorher. Ohne Modell änderte das Umschalten nichts.
 */
async function expectModelDrawn(page: Page, stage: Locator) {
  await expect(stage).toHaveAttribute("aria-busy", "false"); // das erste Bild steht
  const box = await stage.boundingBox();
  if (!box) throw new Error("Ansicht nicht sichtbar");
  const clip = {
    x: box.x + box.width / 2 - 20,
    y: box.y + box.height / 2 - 20,
    width: 40,
    height: 40,
  };
  const solid = await stableShot(page, clip);
  const wireframe = page.getByRole("button", { name: "Wireframe" });
  await wireframe.click();
  await expect(wireframe).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await page.screenshot({ clip })).equals(solid)).toBe(false);
  await wireframe.click();
  await expect.poll(async () => (await page.screenshot({ clip })).equals(solid)).toBe(true);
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
    const { previewSha256 } = await data.createBlendWithPreview("models", "Ship");

    await page.goto("/p/models/a/ship");
    const viewer = viewerOf(page);
    const stage = stageOf(page, "Ship");
    await expect(stage).toHaveAttribute("aria-busy", "false");
    await expect(
      viewer.getByText("Showing the uploaded .glb preview; the main file is ship.blend."),
    ).toBeVisible();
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
