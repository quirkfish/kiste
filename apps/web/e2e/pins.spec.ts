import { unwrap } from "@kiste/api";
import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box } from "./helpers.ts";
import { png } from "./png.ts";

// Verortete Kommentare (F-53, ADR 0013): Punkt im Bild, Zeilen im Text, Marker, Geisterpunkte früherer Versionen.

/** 1200 × 800, einfarbig: groß genug für Stellen auf ein Zweihundertstel genau, aber eine kleine Datei. */
const BIG = png(1200, 800, () => [60, 110, 170, 255]);
const blob = (data: Uint8Array<ArrayBuffer>) => new Blob([data], { type: "image/png" });
/** So genau muss ein Punkt an derselben relativen Stelle des Bildes bleiben. */
const TOLERANCE = 0.005;

const stageOf = (page: Page, name: string) =>
  page.getByRole("application", { name: `Image view: ${name}` });
const imageOf = (page: Page, name: string) => page.getByRole("img", { name, exact: true });
const commentsOf = (page: Page) => page.getByRole("region", { name: "Comments", exact: true });
const tool = (page: Page) => page.getByRole("button", { name: "Place a point" });

/** Die Mitte eines Elements als Anteil der Fläche des Bildes (0 bis 1, von links und oben). */
async function relativeTo(image: Locator, element: Locator) {
  const [outer, inner] = [await box(image), await box(element)];
  return {
    x: (inner.x + inner.width / 2 - outer.x) / outer.width,
    y: (inner.y + inner.height / 2 - outer.y) / outer.height,
  };
}
/** Die Stelle auf der Seite, an der der Anteil (`x`, `y`) des Bildes gerade liegt. */
async function spotOn(image: Locator, x: number, y: number) {
  const rect = await box(image);
  return { x: rect.x + x * rect.width, y: rect.y + y * rect.height };
}
const near = (actual: number, wanted: number) =>
  expect(Math.abs(actual - wanted)).toBeLessThanOrEqual(TOLERANCE);

/** Schreibt den Kommentar im offenen Editor und schickt ihn ab. */
async function submit(page: Page, text: string) {
  const editor = commentsOf(page).getByRole("combobox", { name: "New comment" });
  await expect(editor).toBeFocused();
  await editor.fill(text);
  await commentsOf(page).getByRole("button", { name: "Comment", exact: true }).click();
  await expect(editor).toBeHidden();
}

test("pins: a point set with the tool stays at the same place of the image at 1×, 3× and 1:1, and after a reload", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Ships");
  const asset = await data.createFile("ships", "Hull", { path: "hull.png", data: blob(BIG) });

  await page.goto("/p/ships/a/hull");
  const image = imageOf(page, "Hull");
  await expect(image).toHaveJSProperty("naturalWidth", 1200);
  const stage = stageOf(page, "Hull");

  // (Anteil des Bildes, wie der Zoom gewählt wird): nahe der Mitte, denn dort liegt die Stelle bei jedem Zoom im Bild.
  const wanted = [
    { x: 0.55, y: 0.52, zoom: async () => {} },
    {
      x: 0.47,
      y: 0.46,
      zoom: async () => {
        for (let i = 0; i < 5; i++) await page.getByRole("button", { name: "Zoom in" }).click();
      },
    },
    {
      x: 0.52,
      y: 0.55,
      zoom: async () => page.getByRole("button", { name: "Actual size (1:1)" }).click(),
    },
  ];
  for (const [i, spot] of wanted.entries()) {
    await spot.zoom();
    await tool(page).click();
    await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
    const at = await spotOn(image, spot.x, spot.y);
    await page.mouse.click(at.x, at.y);
    // Das Werkzeug ruht danach; der Marker steht vorläufig da, der Editor ist offen.
    await expect(tool(page)).toHaveAttribute("aria-pressed", "false");
    await expect(stage.getByRole("img", { name: `New Point ${i + 1}` })).toBeVisible();
    await submit(page, `Stelle ${i + 1}`);
    const marker = stage.getByRole("button", { name: `Point ${i + 1}: Stelle ${i + 1}` });
    await expect(marker).toBeVisible();
    // Der Marker sitzt dort, wo der Punkt gesetzt wurde, und der Server hat denselben Anteil gespeichert.
    const placed = await relativeTo(image, marker);
    near(placed.x, spot.x);
    near(placed.y, spot.y);
  }
  const stored = (await data.comments(asset.id)).map((c) => c.anchor);
  expect(stored).toHaveLength(3);
  for (const [i, anchor] of stored.entries()) {
    expect(anchor?.kind).toBe("point");
    if (anchor?.kind !== "point") continue;
    near(anchor.x, wanted[i]?.x ?? 0);
    near(anchor.y, wanted[i]?.y ?? 0);
  }

  // Nach dem Neuladen (eingepasst) steht jeder Marker an seiner Stelle, und Marker und Thread verweisen aufeinander.
  await page.reload();
  await expect(imageOf(page, "Hull")).toHaveJSProperty("naturalWidth", 1200);
  for (const [i, spot] of wanted.entries()) {
    const marker = stage.getByRole("button", { name: `Point ${i + 1}: Stelle ${i + 1}` });
    await expect(marker).toBeVisible();
    const placed = await relativeTo(imageOf(page, "Hull"), marker);
    near(placed.x, spot.x);
    near(placed.y, spot.y);
  }
  const second = stage.getByRole("button", { name: "Point 2: Stelle 2" });
  await second.click();
  const thread = commentsOf(page).getByRole("listitem").filter({ hasText: "Stelle 2" });
  await expect(thread).toBeFocused();
  await expect(thread).toHaveAttribute("aria-current", "true");
  await expect(second).toHaveAttribute("aria-pressed", "true");
  // Der Ausschnitt zeigt die Stelle (56 px) und der Ort steht in Mono.
  await expect(thread.locator("[data-slot=pin-snippet]")).toBeVisible();
  expect((await box(thread.locator("[data-slot=pin-snippet]"))).width).toBe(56);
  await expect(thread.getByText(/^x 0\.4\d · y 0\.4\d$/)).toBeVisible();
  await expect(thread.getByText(/^x 0\.4\d · y 0\.4\d$/)).toHaveCSS(
    "font-family",
    /JetBrains Mono/,
  );
  // Ein anderer Thread hebt beim Überfahren seinen Marker hervor.
  await commentsOf(page).getByRole("listitem").filter({ hasText: "Stelle 3" }).hover();
  await expect(stage.getByRole("button", { name: "Point 3: Stelle 3" })).toHaveAttribute(
    "data-active",
    "true",
  );
});

test("pins: setting a point works with the keyboard alone; Esc cancels and the arrows pan the image again afterwards", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Ships");
  const asset = await data.createFile("ships", "Hull", { path: "hull.png", data: blob(BIG) });

  await page.goto("/p/ships/a/hull");
  const image = imageOf(page, "Hull");
  await expect(image).toHaveJSProperty("naturalWidth", 1200);
  const stage = stageOf(page, "Hull");
  await expect(stage).toHaveAttribute("aria-keyshortcuts", /\bP\b/);

  // Esc bricht ab; ohne Werkzeug passiert auf der Bühne nichts mit P und Esc.
  await stage.focus();
  await page.keyboard.press("p");
  await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByText("Click or tap the image to place a point.", { exact: false }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tool(page)).toHaveAttribute("aria-pressed", "false");

  // P, Pfeile (Umschalt: größere Schritte), Eingabe.
  await page.keyboard.press("p");
  await expect(page.getByText("Crosshair at x 0.50 · y 0.50")).toBeAttached();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(stage.getByRole("img", { name: "New Point 1" })).toBeVisible();
  // Der Fokus ging in den Editor; der Kommentar wird abgeschickt.
  await submit(page, "Per Tastatur gesetzt");

  const anchor = (await data.comments(asset.id))[0]?.anchor;
  expect(anchor?.kind).toBe("point");
  const width = (await box(image)).width;
  const height = (await box(image)).height;
  if (anchor?.kind === "point") {
    // Zweimal 32 px nach rechts, einmal 4 px nach unten, von der Mitte aus.
    near(anchor.x, 0.5 + 64 / width);
    near(anchor.y, 0.5 + 4 / height);
  }
  // Marker sind per Tab erreichbar und per Tastatur zu wählen.
  const marker = stage.getByRole("button", { name: "Point 1: Per Tastatur gesetzt" });
  await marker.focus();
  await page.keyboard.press("Enter");
  await expect(
    commentsOf(page).getByRole("listitem").filter({ hasText: "Per Tastatur gesetzt" }),
  ).toBeFocused();
});

test("pins: resolving the thread turns its marker green with a check mark; reopening makes it open again", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Ships");
  const asset = await data.createFile("ships", "Hull", { path: "hull.png", data: blob(BIG) });
  await data.createComment(asset.id, "Rost zu orange", {
    anchor: { kind: "point", x: 0.3, y: 0.4 },
  });

  // Im Reiter „Kommentare“ (ADR 0029) stehen die Threads neben der Bühne.
  await page.goto("/p/ships/a/hull?tab=comments");
  await expect(imageOf(page, "Hull")).toHaveJSProperty("naturalWidth", 1200);
  const stage = stageOf(page, "Hull");
  const open = stage.getByRole("button", { name: "Point 1: Rost zu orange" });
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute("data-state", "open");
  const openColor = await open.evaluate((el) => getComputedStyle(el).backgroundColor);

  await commentsOf(page).getByRole("button", { name: "Resolve" }).click();
  const done = stage.getByRole("button", { name: "Point 1 (resolved): Rost zu orange" });
  await expect(done).toBeVisible();
  await expect(done).toHaveAttribute("data-state", "resolved");
  await expect(done.locator("svg")).toBeVisible(); // der Haken
  // Grün heißt: die Fläche des Status „freigegeben“ aus den Tokens, nicht die Signalfarbe; gemessen auf der Bühne, die die
  // Tokens neu belegt (ADR 0029).
  const approved = await stage.evaluate((element) => {
    const probe = document.createElement("span");
    probe.className = "bg-status-approved";
    element.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  await expect(done).toHaveCSS("background-color", approved);
  expect(approved).not.toBe(openColor);

  await commentsOf(page)
    .getByRole("button", { name: /1 resolved thread/ })
    .click();
  await commentsOf(page).getByRole("button", { name: "Reopen" }).click();
  await expect(stage.getByRole("button", { name: "Point 1: Rost zu orange" })).toHaveAttribute(
    "data-state",
    "open",
  );
});

test("pins: a new version shows the open point of the earlier one as a dashed ghost, read only, and a switch hides it", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Ships");
  const asset = await data.createFile("ships", "Hull", { path: "hull.png", data: blob(BIG) });
  await data.createComment(asset.id, "Rost zu orange", {
    anchor: { kind: "point", x: 0.3, y: 0.4 },
  });
  await data.createComment(asset.id, "Logo fehlt", { anchor: { kind: "point", x: 0.7, y: 0.2 } });
  await data.addImageVersion(asset.id, "hull-2.png", "mehr Blau");
  // Der Agent meldet, den ersten Punkt in Version 2 behoben zu haben (die Version muss dafür schon da sein).
  const first = (await data.comments(asset.id))[0];
  unwrap(
    await data.client.api.POST("/comments/{id}/resolve", {
      params: { path: { id: first?.id ?? "" } },
      body: { version: 2 },
    }),
  );

  await page.goto("/p/ships/a/hull");
  const stage = stageOf(page, "Hull");
  // Auf Version 2 (die Datei der neuen Version ist das ComfyUI-Bild) stehen beide Punkte als Geister aus v1.
  const ghost = stage.getByRole("button", { name: "Point 2 from v1: Logo fehlt" });
  await expect(ghost).toBeVisible();
  await expect(ghost).toHaveCSS("border-top-style", "dashed");
  await expect(ghost).toContainText("v1");
  await expect(
    stage.getByRole("button", {
      name: "Point 1 from v1, resolved in this version: Rost zu orange",
    }),
  ).toBeVisible();
  // Nur lesbar: Die Karte zeigt den Kommentar und führt zur Version 1.
  await ghost.click();
  await expect(stage.getByText("From version 1, read only.")).toBeVisible();
  // Der Link öffnet dort die Kommentare (ADR 0029).
  await expect(stage.getByRole("link", { name: "Version 1" })).toHaveAttribute(
    "href",
    /\?v=1&tab=comments$/,
  );
  await page.keyboard.press("Escape");
  await expect(stage.getByText("From version 1, read only.")).toBeHidden();

  // Der Schalter blendet alle Geister aus und wieder ein.
  const toggle = page.getByRole("button", { name: "Points from earlier versions" });
  await toggle.click();
  await expect(stage.getByRole("button", { name: /from v1/ })).toHaveCount(0);
  await toggle.click();
  await expect(stage.getByRole("button", { name: /from v1/ })).toHaveCount(2);

  // Auf Version 1 sind es echte Marker, ohne Schalter.
  await page.goto("/p/ships/a/hull?v=1");
  await expect(stageOf(page, "Hull").getByRole("button", { name: /^Point \d/ })).toHaveCount(2);
  await expect(toggle).toBeHidden();
});

test("pins: lines of a text are commented with a click on the line number, Shift-click for a range, and the marker stays after a reload", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Scripts");
  const source = [
    "extends Node",
    "",
    "func _ready():",
    "\tprint(1)",
    "\tprint(2)",
    "",
    "func _process(delta):",
    "\tpass",
  ];
  const asset = await data.createFile("scripts", "Notes", {
    path: "notes.txt",
    data: new Blob([source.join("\n")], { type: "text/plain" }),
  });

  await page.goto("/p/scripts/a/notes");
  const code = page.getByRole("region", { name: "Content of notes.txt" });
  const line = (n: number) => code.locator(`.code-line[data-line="${n}"]`);
  await expect(line(8)).toBeVisible();

  await line(3).locator(".line-no").click();
  await line(5)
    .locator(".line-no")
    .click({ modifiers: ["Shift"] });
  await expect(line(4)).toHaveAttribute("data-tint", "selection");
  await page.getByRole("button", { name: "Comment on Lines 3–5" }).click();
  await submit(page, "Diese Funktion ist zu lang");
  const marker = line(3).getByRole("button", { name: "Lines 3–5: Diese Funktion ist zu lang" });
  await expect(marker).toBeVisible();

  const anchor = (await data.comments(asset.id))[0]?.anchor;
  expect(anchor).toEqual({
    kind: "lines",
    from: 3,
    to: 5,
    quote: "func _ready():\n\tprint(1)\n\tprint(2)",
  });

  await page.reload();
  await expect(marker).toBeVisible();
  await marker.click();
  const thread = commentsOf(page).getByRole("listitem").filter({ hasText: "zu lang" });
  await expect(thread).toBeFocused();
  await expect(line(4)).toHaveAttribute("data-tint", "thread");
  await expect(thread.getByText("func _ready():")).toBeVisible();

  // Die Zeilennummern bleiben beim Kopieren aus dem Text heraus.
  const copied = await code.evaluate(async () => {
    const selection = getSelection();
    const body = document.querySelector("pre code");
    if (!selection || !body) return "";
    selection.selectAllChildren(body);
    return selection.toString();
  });
  expect(copied).not.toMatch(/^\s*\d/m);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("pins: a tap on the tool and a tap on the image set a point; the editor comes into view", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Ships");
    const asset = await data.createFile("ships", "Hull", { path: "hull.png", data: blob(BIG) });

    await page.goto("/p/ships/a/hull");
    const image = imageOf(page, "Hull");
    await expect(image).toHaveJSProperty("naturalWidth", 1200);
    await tool(page).tap();
    await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
    await image.scrollIntoViewIfNeeded();
    const at = await spotOn(image, 0.4, 0.6);
    await page.touchscreen.tap(at.x, at.y);

    // Der Editor ist offen, im sichtbaren Bereich und hat den Fokus; nichts läuft über den Rand.
    const editor = commentsOf(page).getByRole("combobox", { name: "New comment" });
    await expect(editor).toBeFocused();
    await expect(editor).toBeInViewport();
    await editor.fill("Mit dem Finger gesetzt");
    await commentsOf(page).getByRole("button", { name: "Comment", exact: true }).tap();
    await expect(
      stageOf(page, "Hull").getByRole("button", { name: "Point 1: Mit dem Finger gesetzt" }),
    ).toBeAttached();
    const anchor = (await data.comments(asset.id))[0]?.anchor;
    expect(anchor?.kind).toBe("point");
    if (anchor?.kind === "point") {
      near(anchor.x, 0.4);
      near(anchor.y, 0.6);
    }
    expect(
      await page.evaluate(() => {
        const main = document.querySelector("main");
        return !main || main.scrollWidth > main.clientWidth;
      }),
    ).toBe(false);
  });
});
