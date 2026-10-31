import { AnchorSchema } from "@kiste/core/anchors";
import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect as baseExpect, test } from "./fixtures.ts";
import { box, decisionFlash, silhouetteDistance } from "./helpers.ts";

// Das Finale mit 3D-Modellen (F-26): eine Kamera für alle Karten, ein gemeinsamer Turntable, Punkte am Modell. Gezeichnet
// wird wirklich (WebGL); die Kandidaten sind gleiche Quader (`outwardBoxGlb`, je eine eigene Datei): Bei gleicher Kamera
// zeigen sie gleiche Bilder, und wo eine Karte ihrer Kamera nicht folgt, sieht man es.

/**
 * Auf dem NAS-Runner rendert WebGL in Software: Bilder, Drehungen und der Nachlauf der Steuerung dauern dort ein Vielfaches.
 * Alle Erwartungen dieser Datei warten darum länger als die 5 s der Vorgabe (die Konfiguration bleibt, wie sie ist).
 */
const expect = baseExpect.configure({ timeout: 30_000 });

const stageOf = (page: Page, n: number) =>
  page.getByRole("application", { name: `3D view: Candidate ${n}` });
const card = (page: Page, n: number) => page.getByRole("article", { name: `Candidate ${n}` });
const decision = (page: Page) => page.getByRole("complementary", { name: "Decision" });

/**
 * Wie verschieden die Silhouetten zweier Bühnen höchstens sein dürfen, damit die Bilder „gleich“ gelten: Gleiche Kamera, aber
 * die Karten stehen um Bruchteile eines Pixels versetzt, an den Rändern der kleinen Quader sind das einige Prozent.
 */
const SAME = 0.1;
/** Wie verschieden sie mindestens sein müssen, damit sich ein Bild „bewegt“ hat (eine Drehung von 60° ändert 70 %). */
const MOVED = 0.3;
/** Wie verschieden eine Karte nach einigen Sekunden Turntable aussehen muss (er dreht langsam, auf einem langsamen Rechner noch langsamer). */
const RUNNING = 0.12;
/** Fünf Rasten des Mausrads zoomen um rund ein Viertel. */
const ZOOMED = 0.15;

/** Das Foto der Bühne, sobald es sich nicht mehr ändert (die Steuerung läuft nach dem Ziehen aus). */
async function stableShot(stage: Locator) {
  let last = await stage.screenshot();
  await expect
    .poll(async () => {
      const next = await stage.screenshot();
      const same = next.equals(last);
      last = next;
      return same;
    })
    .toBe(true);
  return last;
}

/** Wie weit sich zwei Bühnen unterscheiden (Anteil der Pixel). */
async function apart(page: Page, a: Locator, b: Locator) {
  return silhouetteDistance(page, await a.screenshot(), await b.screenshot());
}

/**
 * Zieht mit der Maus über die Bühne, wie ein Mensch das Modell dreht: von der Ecke links unten (dort steht kein Modell)
 * um `dx` Pixel nach rechts. Die Steuerung dreht um eine volle Runde je Bühnenhöhe und läuft nach dem Loslassen aus.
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

test("finale 3D: one camera for all cards, one turntable, a point on the best model goes to the new version", async ({
  page,
  baseURL,
}) => {
  // Drei Szenen mit Software-WebGL, mehrere Drehungen mit Nachlauf und der Turntable in einem Test.
  test.setTimeout(180_000);
  await setupAdmin(page);
  const data = seed(baseURL as string);
  await data.createProject("Moon Base");
  const { set, candidates } = await data.createModelCandidateSet("moon-base", "Rumpf, Lauf 1", 3);
  await data.markCandidates(
    set.id,
    candidates.map((candidate) => candidate.id),
    "favorite",
  );

  await page.goto("/p/moon-base/sets/rumpf-lauf-1/finale");
  const [one, two, three] = [1, 2, 3].map((n) => stageOf(page, n)) as [Locator, Locator, Locator];
  for (const stage of [one, two, three]) await expect(stage).toHaveAttribute("aria-busy", "false");
  // Die Werkzeuge gibt es einmal, nicht je Karte.
  const turntable = page.getByRole("button", { name: "Turntable (rotate automatically)" });
  await expect(turntable).toHaveCount(1);
  await expect(turntable).toHaveAttribute("aria-pressed", "true");

  // Der Turntable läuft zu Beginn und dreht alle Karten (die erste führt, die anderen folgen ihrer Kamera).
  for (const stage of [one, two, three]) {
    const before = await stage.screenshot();
    await expect
      .poll(async () => silhouetteDistance(page, before, await stage.screenshot()))
      .toBeGreaterThan(RUNNING);
  }
  // Angehalten stehen alle auf demselben Bild: Die gemeinsame Kamera gilt auch nach dem Turntable.
  await turntable.click();
  await expect(turntable).toHaveAttribute("aria-pressed", "false");
  await stableShot(one);
  await expect.poll(() => apart(page, one, two)).toBeLessThan(SAME);
  await expect.poll(() => apart(page, one, three)).toBeLessThan(SAME);

  // Dreht man eine Karte, drehen sich alle mit: Die zweite und die dritte zeigen danach das Bild der ersten, nicht mehr
  // das von vorher.
  const before = await stableShot(two);
  await drag(page, one, 50);
  await stableShot(one);
  await expect.poll(() => apart(page, one, two)).toBeLessThan(SAME);
  await expect.poll(() => apart(page, one, three)).toBeLessThan(SAME);
  expect(await silhouetteDistance(page, before, await two.screenshot())).toBeGreaterThan(MOVED);

  // Zoomt man in einer anderen Karte (Mausrad), zoomen alle: Die erste und die zweite folgen der dritten. Der Turntable lief
  // vorher in der ersten, die noch nachläuft: Ihr Nachlauf überschreibt das Zoomen nicht.
  const zoomedFrom = await stableShot(one);
  const frame = await box(three);
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -100);
  await stableShot(three);
  await expect.poll(() => apart(page, three, one)).toBeLessThan(SAME);
  await expect.poll(() => apart(page, three, two)).toBeLessThan(SAME);
  expect(await silhouetteDistance(page, zoomedFrom, await one.screenshot())).toBeGreaterThan(
    ZOOMED,
  );

  // Gegenprobe: Ohne Kopplung dreht eine Karte allein.
  await page.getByRole("checkbox", { name: "Couple views" }).uncheck();
  const alone = await stableShot(two);
  await drag(page, one, -50);
  await stableShot(one);
  await expect.poll(() => apart(page, one, two)).toBeGreaterThan(MOVED);
  expect(await silhouetteDistance(page, alone, await two.screenshot())).toBeLessThan(SAME);
  await page.getByRole("checkbox", { name: "Couple views" }).check();

  // Ein Punkt am Besten (Karte 2): P startet das Werkzeug, Enter wirft den Strahl durch die Mitte, der Editor nimmt den Text.
  await card(page, 2).getByRole("radio", { name: "Best" }).check();
  await page.keyboard.press("p");
  await page.keyboard.press("Enter");
  const editor = page.getByRole("combobox", { name: "Text of point 1" });
  await expect(editor).toBeFocused();
  await page.keyboard.type("Heck breiter");
  await page.keyboard.press("ControlOrMeta+Enter");
  const points = page.getByRole("region", { name: "Points on #2" });
  await expect(points.getByText("Heck breiter")).toBeVisible();
  await expect(points.getByText(/Hull_Aft · x [−\d.]+ y [−\d.]+ z [−\d.]+ m/)).toBeVisible();
  // Der Marker steht auf dem Modell des Besten, nicht auf den anderen Karten.
  await expect(two.getByRole("button", { name: /^Point 1/ })).toBeVisible();
  await expect(one.getByRole("button", { name: /^Point 1/ })).toHaveCount(0);

  // „Übernehmen & verbessern“: Der Name ist „Rumpf“, der Punkt hängt als offener Thread mit Anker `surface` an Version 1.
  await page.keyboard.press("2");
  await expect(decision(page).getByLabel("Name of the new asset")).toHaveValue("Rumpf");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(decisionFlash(page).getByRole("link", { name: "Open asset" })).toHaveAttribute(
    "href",
    "/p/moon-base/a/rumpf",
  );
  const [asset] = await data.search({ project: "moon-base" });
  const comments = await data.comments(asset?.id ?? "");
  expect(comments).toHaveLength(1);
  expect(comments[0]).toMatchObject({
    body: "Heck breiter",
    version: 1,
    state: "open",
    anchor: { kind: "surface", node: "Hull_Aft" },
  });
  expect(() => AnchorSchema.parse(comments[0]?.anchor)).not.toThrow();
});
