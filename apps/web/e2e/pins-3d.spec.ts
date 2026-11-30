import { AnchorSchema } from "@kiste/core/anchors";
import type { Locator, Page } from "@playwright/test";
import { BOX_GLB, seed, setupAdmin } from "./data.ts";
import { expect as baseExpect, test } from "./fixtures.ts";
import { box } from "./helpers.ts";

// Verortete Kommentare am 3D-Modell (F-53, ADR 0013): Punkt setzen mit Maus, Tastatur und Finger, Marker an der Fläche,
// verdeckt abgeblendet, die gespeicherte Kamera zurückholen. Gezeichnet wird wirklich (WebGL); der Quader ist
// `outwardBoxGlb` (2 m × 1 m × 0,5 m, Flächen nach außen, ein Knoten namens „Hull_Aft“).

const stageOf = (page: Page, name: string) =>
  page.getByRole("application", { name: `3D view: ${name}` });
const commentsOf = (page: Page) => page.getByRole("region", { name: "Comments", exact: true });
const tool = (page: Page) => page.getByRole("button", { name: "Place a point" });

/**
 * Die Mitte eines Markers in Pixeln der Bühne (von links oben). Nicht der Seite: Sie scrollt, wenn der Editor aufgeht, und
 * der Hinweis zum Werkzeug schiebt die Bühne nach unten. Beide Rechtecke werden in einem Zug gemessen.
 */
const onStage = (marker: Locator) =>
  marker.evaluate((element) => {
    const stage = element.closest("[role=application]")?.getBoundingClientRect();
    const at = element.getBoundingClientRect();
    if (!stage) throw new Error("Marker ohne Bühne");
    return { x: at.x + at.width / 2 - stage.x, y: at.y + at.height / 2 - stage.y };
  });
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Auf dem NAS-Runner rendert WebGL in Software: Bilder, Kamerafahrten und der Nachlauf der Steuerung (er rechnet je Bild)
 * dauern dort ein Vielfaches. Alle Erwartungen dieser Datei warten darum länger als die 5 s der Vorgabe (die Konfiguration
 * bleibt, wie sie ist); wer prüft, dass etwas stehen bleibt, wartet auf Bilder statt auf eine Zeit (`frames`).
 */
const expect = baseExpect.configure({ timeout: 30_000 });
/** Wartet auf `count` weitere Bilder der Seite; auf einem langsamen Rechner dauert das länger, prüft aber gleich viel. */
const frames = (page: Page, count: number) =>
  page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        let left = n;
        const tick = () => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    count,
  );

/**
 * Zieht mit der Maus über die Bühne, wie ein Mensch das Modell dreht: von der Ecke links unten (dort steht weder Modell
 * noch Marker) um `dx` Pixel nach rechts. Die Steuerung dreht um eine volle Runde je Bühnenhöhe und läuft nach dem
 * Loslassen aus; die Pfeiltasten taugen dafür nicht, weil jeder Druck den vorigen noch nachlaufenden überschreibt.
 */
async function drag(page: Page, stage: Locator, dx: number) {
  await stage.scrollIntoViewIfNeeded(); // eine Maus außerhalb des Fensters zieht nichts
  const frame = await box(stage);
  const start = { x: frame.x + 40, y: frame.y + frame.height - 40 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y, { steps: 4 });
  await page.mouse.up();
}

/** Schreibt den Kommentar im offenen Editor und schickt ihn ab. */
async function submit(page: Page, text: string) {
  const editor = commentsOf(page).getByRole("combobox", { name: "New comment" });
  await expect(editor).toBeFocused();
  await editor.fill(text);
  await commentsOf(page).getByRole("button", { name: "Comment", exact: true }).click();
  await expect(editor).toBeHidden();
}

/**
 * Öffnet das Asset „Hull“ und wartet, bis die Szene gezeichnet ist. Die Metadaten werden vorher abgewartet: Mit ihnen ist
 * die Seite immer gleich hoch, statt je nach Tempo des Jobs, und die Bühne liegt beim Klicken still.
 */
async function openHull(page: Page, baseURL: string) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const asset = await data.createHull("models", "Hull");
  await expect
    .poll(async () => (await data.versions(asset.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12 } });
  await page.goto("/p/models/a/hull");
  const stage = stageOf(page, "Hull");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  return { data, asset, stage };
}

test("pins 3D: a point set with the tool keeps node, position and camera; the marker follows the camera, is dimmed behind the model, and a click brings the camera back", async ({
  page,
  baseURL,
}) => {
  // Mehrere Drehungen mit Nachlauf, Kamerafahrten, ein Neuladen und der Turntable in einem Test: Auf dem NAS-Runner (WebGL
  // in Software) braucht er das Dreifache und mehr; das Zeitlimit der Konfiguration bleibt, wie es ist.
  test.setTimeout(120_000);
  const { data, asset, stage } = await openHull(page, baseURL);
  await expect(stage).toHaveAttribute("aria-keyshortcuts", /\bP\b/);

  // Ein Klick aufs Modell setzt den Punkt: Das Werkzeug ruht danach, der Editor ist offen und nennt den Ort. Gemessen wird,
  // wenn der Hinweis zum Werkzeug da ist (er schiebt die Bühne nach unten).
  await tool(page).click();
  await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByText("Click or tap the model to place a point", { exact: false }),
  ).toBeVisible();
  const frame = await box(stage);
  const wanted = { x: frame.width / 2 + 120, y: frame.height / 2 - 10 };
  await page.mouse.click(frame.x + wanted.x, frame.y + wanted.y);
  await expect(tool(page)).toHaveAttribute("aria-pressed", "false");
  await expect(stage.getByRole("img", { name: "New Point 1" })).toBeVisible();
  await expect(
    commentsOf(page).getByText(/\(Hull_Aft · x [−\d.]+ y [−\d.]+ z [−\d.]+ m\)\./),
  ).toBeVisible();
  await submit(page, "Rumpf zu breit");

  // Der Anker: auf der Oberfläche des Quaders, am Knoten Hull_Aft, mit der Kamera der Startansicht (sie blickt auf die Mitte).
  const anchor = (await data.comments(asset.id))[0]?.anchor;
  expect(AnchorSchema.safeParse(anchor).success).toBe(true);
  expect(anchor?.kind).toBe("surface");
  if (anchor?.kind !== "surface") return;
  expect(anchor.node).toBe("Hull_Aft");
  expect(anchor.on).toBeUndefined();
  const [x = 0, y = 0, z = 0] = anchor.position;
  expect(Math.max(Math.abs(x) / 1, Math.abs(y) / 0.5, Math.abs(z) / 0.25)).toBeCloseTo(1, 3);
  expect(anchor.normal?.map(Math.abs).sort().reverse()[0]).toBeCloseTo(1, 3);
  expect(anchor.camera.fov).toBe(45);
  for (const v of anchor.camera.target) expect(Math.abs(v)).toBeLessThan(1e-3);

  // Der Marker steht dort, wo geklickt wurde, und das Panel nennt Knoten und Meter in Mono und „Kamera gespeichert“.
  const marker = stage.getByRole("button", { name: "Point 1: Rumpf zu breit" });
  const spot = marker.locator("xpath=..");
  await expect(spot).toHaveAttribute("data-view", "front");
  const placed = await onStage(marker);
  expect(distance(placed, wanted)).toBeLessThan(3);
  const thread = commentsOf(page).getByRole("listitem").filter({ hasText: "Rumpf zu breit" });
  const where = thread.getByText(/^Hull_Aft · x [−\d.]+ y [−\d.]+ z [−\d.]+ m$/);
  await expect(where).toBeVisible();
  await expect(where).toHaveCSS("font-family", /JetBrains Mono/);
  await expect(thread.getByText("Camera saved")).toBeVisible();
  await expect(thread.locator("[data-slot=pin-snippet]")).toHaveCount(0);

  // Dreht der Mensch das Modell, wandert der Marker mit.
  await drag(page, stage, 80);
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeGreaterThan(20);
  // Ein Klick auf den Marker fährt die Kamera zur gespeicherten Ansicht: Er steht wieder dort, wo er gesetzt wurde.
  await marker.click();
  await expect(thread).toBeFocused();
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeLessThan(2);

  // Auf der Rückseite (eine halbe Runde: die halbe Bühnenhöhe) verdeckt das Modell den Punkt: abgeblendet, aber
  // bedienbar; ein Klick auf ihn holt die Kamera zurück, und er ist wieder da.
  await drag(page, stage, Math.round(frame.height / 2));
  await expect(spot).toHaveAttribute("data-view", "behind");
  await expect(spot).toHaveCSS("opacity", "0.4");
  await marker.click();
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeLessThan(2);
  await expect(spot).toHaveAttribute("data-view", "front");

  // Nach dem Neuladen steht der Marker in der Startansicht wieder an seiner Stelle; die Kamera aus dem Anker holt der Thread.
  await page.reload();
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(marker).toBeVisible();
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeLessThan(3);
  await drag(page, stage, 80);
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeGreaterThan(20);
  await commentsOf(page)
    .getByRole("listitem")
    .filter({ hasText: "Rumpf zu breit" })
    .getByRole("button", { name: "Show Point 1 on the model" })
    .click();
  await expect(marker).toBeFocused();
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeLessThan(2);

  // Läuft der Turntable, fährt die Kamera trotzdem zur gespeicherten Ansicht und bleibt dort: Er ruht, solange der Punkt gewählt ist.
  await stage.focus();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Turntable (rotate automatically)" }).click();
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeGreaterThan(10);
  await marker.click({ force: true }); // er wandert noch: nicht auf Ruhe warten
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeLessThan(2);
  await frames(page, 30); // er ruht jetzt: Die Kamera dreht nicht weiter
  expect(distance(await onStage(marker), placed)).toBeLessThan(2);
});

test("pins 3D: setting a point works with the keyboard alone; Esc cancels, a miss keeps the tool, markers are reachable with Tab", async ({
  page,
  baseURL,
}) => {
  const { data, asset, stage } = await openHull(page, baseURL);

  // Esc bricht ab; ohne Werkzeug drehen die Pfeile das Modell weiter.
  await stage.focus();
  await page.keyboard.press("p");
  await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByText("Click or tap the model to place a point", { exact: false }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tool(page)).toHaveAttribute("aria-pressed", "false");

  // Das Fadenkreuz beginnt in der Mitte (dort steht das Modell) und sagt an, worauf es zielt.
  await page.keyboard.press("p");
  await expect(page.getByText(/^Crosshair at Hull_Aft · x /)).toBeAttached();
  // Weit nach rechts, neben das Modell: Eingabe setzt nichts, das Werkzeug bleibt.
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect(page.getByText("Crosshair beside the model")).toBeAttached();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Nothing hit: aim at the model.")).toBeVisible();
  await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
  // Zurück auf das Modell und setzen.
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowLeft");
  await expect(page.getByText(/^Crosshair at Hull_Aft · x /)).toBeAttached();
  await page.keyboard.press("Enter");
  await expect(stage.getByRole("img", { name: "New Point 1" })).toBeVisible();
  await submit(page, "Per Tastatur gesetzt");

  const anchor = (await data.comments(asset.id))[0]?.anchor;
  expect(AnchorSchema.safeParse(anchor).success).toBe(true);
  expect(anchor?.kind === "surface" && anchor.node).toBe("Hull_Aft");

  // Der Marker ist per Tab erreichbar und per Tastatur zu wählen; der Thread bekommt den Fokus.
  const marker = stage.getByRole("button", { name: "Point 1: Per Tastatur gesetzt" });
  await stage.focus();
  await page.keyboard.press("Tab");
  await expect(marker).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    commentsOf(page).getByRole("listitem").filter({ hasText: "Per Tastatur gesetzt" }),
  ).toBeFocused();
});

test("pins 3D: a .blend shows its preview and its anchor names it (on: preview-glb)", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const { asset } = await data.createBlendWithPreview("models", "Ship");
  await expect
    .poll(async () => (await data.versions(asset.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12, source: "preview-glb" } });

  await page.goto("/p/models/a/ship");
  const stage = stageOf(page, "Ship");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await tool(page).click();
  // Die Mitte der Bühne kann unter dem Fensterrand liegen; ein Mausklick dort trifft nichts.
  await stage.scrollIntoViewIfNeeded();
  const frame = await box(stage);
  await page.mouse.click(frame.x + frame.width / 2, frame.y + frame.height / 2);
  await submit(page, "Auf der Vorschau");

  const anchor = (await data.comments(asset.id))[0]?.anchor;
  expect(AnchorSchema.safeParse(anchor).success).toBe(true);
  expect(anchor?.kind).toBe("surface");
  expect(anchor?.on).toBe("preview-glb");
  await expect(stage.getByRole("button", { name: "Point 1: Auf der Vorschau" })).toBeVisible();
});

test("pins 3D: points of an earlier version do not show on the new one (no ghosts); on the version itself they do", async ({
  page,
  baseURL,
}) => {
  const { data, asset, stage } = await openHull(page, baseURL);
  await data.createComment(asset.id, "Alter Punkt", {
    anchor: {
      kind: "surface",
      position: [1, 0, 0],
      normal: [1, 0, 0],
      node: "Hull_Aft",
      camera: { position: [3, 2, 4], target: [0, 0, 0], fov: 45 },
    },
  });
  await data.client.uploadVersion(
    asset.id,
    [{ path: "hull.glb", data: new Blob([BOX_GLB], { type: "model/gltf-binary" }) }],
    { note: "zweite Fassung" },
  );

  await page.goto("/p/models/a/hull?tab=comments");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(commentsOf(page).getByText(/open on other versions|other version/)).toBeVisible();
  await expect(stage.getByRole("button", { name: /^Point/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Points from earlier versions" })).toHaveCount(0);

  await page.goto("/p/models/a/hull?v=1");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(stage.getByRole("button", { name: "Point 1: Alter Punkt" })).toBeVisible();
});

test.describe("on a phone with touch", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("pins 3D: a tap on the tool and a tap on the model set a point, a tap beside the model sets none", async ({
    page,
    baseURL,
  }) => {
    const { data, asset, stage } = await openHull(page, baseURL);
    await tool(page).tap();
    await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
    // Erst jetzt messen: Der Hinweis zum Werkzeug schiebt die Bühne nach unten.
    await expect(
      page.getByText("Click or tap the model to place a point", { exact: false }),
    ).toBeVisible();
    await stage.scrollIntoViewIfNeeded();
    const frame = await box(stage);
    // Ein Tippen neben das Modell (in der Ecke der Bühne) setzt nichts; das Werkzeug bleibt.
    await page.touchscreen.tap(frame.x + 16, frame.y + 16);
    await expect(page.getByText("Nothing hit: aim at the model.")).toBeVisible();
    await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
    // Ein Tippen auf das Modell setzt den Punkt.
    const at = await box(stage);
    await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
    await expect(tool(page)).toHaveAttribute("aria-pressed", "false");

    // Der Editor ist offen, im sichtbaren Bereich und hat den Fokus.
    const editor = commentsOf(page).getByRole("combobox", { name: "New comment" });
    await expect(editor).toBeFocused();
    await expect(editor).toBeInViewport();
    await editor.fill("Mit dem Finger gesetzt");
    await commentsOf(page).getByRole("button", { name: "Comment", exact: true }).tap();
    await expect(
      stage.getByRole("button", { name: "Point 1: Mit dem Finger gesetzt" }),
    ).toBeAttached();
    const anchor = (await data.comments(asset.id))[0]?.anchor;
    expect(anchor?.kind).toBe("surface");
    expect(
      await page.evaluate(() => {
        const main = document.querySelector("main");
        return !main || main.scrollWidth > main.clientWidth;
      }),
    ).toBe(false);
  });
});
