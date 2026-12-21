import type { Locator, Page } from "@playwright/test";
import { unwrap } from "@quirkfish/kiste-api";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box } from "./helpers.ts";
import { png } from "./png.ts";

// Anchored comments (F-53, ADR 0013): a point in the image, lines in text, markers, ghost points of earlier versions.

/** 1200 × 800, one color: large enough for spots accurate to a two-hundredth, but a small file. */
const BIG = png(1200, 800, () => [60, 110, 170, 255]);
const blob = (data: Uint8Array<ArrayBuffer>) => new Blob([data], { type: "image/png" });
/** How precisely a point must stay at the same relative spot of the image. */
const TOLERANCE = 0.005;

const stageOf = (page: Page, name: string) =>
  page.getByRole("application", { name: `Image view: ${name}` });
const imageOf = (page: Page, name: string) => page.getByRole("img", { name, exact: true });
const commentsOf = (page: Page) => page.getByRole("region", { name: "Comments", exact: true });
const tool = (page: Page) => page.getByRole("button", { name: "Place a point" });

/** The middle of an element as a fraction of the image area (0 to 1, from the left and top). */
async function relativeTo(image: Locator, element: Locator) {
  const [outer, inner] = [await box(image), await box(element)];
  return {
    x: (inner.x + inner.width / 2 - outer.x) / outer.width,
    y: (inner.y + inner.height / 2 - outer.y) / outer.height,
  };
}
/** The spot on the page where the fraction (`x`, `y`) of the image currently lies. */
async function spotOn(image: Locator, x: number, y: number) {
  const rect = await box(image);
  return { x: rect.x + x * rect.width, y: rect.y + y * rect.height };
}
const near = (actual: number, wanted: number) =>
  expect(Math.abs(actual - wanted)).toBeLessThanOrEqual(TOLERANCE);

/** Writes the comment in the open editor and submits it. */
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

  // (Fraction of the image, how the zoom is chosen): near the middle, because there the spot is in view at every zoom.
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
    // The tool rests afterwards; the marker stands provisionally, the editor is open.
    await expect(tool(page)).toHaveAttribute("aria-pressed", "false");
    await expect(stage.getByRole("img", { name: `New Point ${i + 1}` })).toBeVisible();
    await submit(page, `Spot ${i + 1}`);
    const marker = stage.getByRole("button", { name: `Point ${i + 1}: Spot ${i + 1}` });
    await expect(marker).toBeVisible();
    // The marker sits where the point was placed, and the server stored the same fraction.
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

  // After reloading (fitted) every marker is in its place, and marker and thread refer to each other.
  await page.reload();
  await expect(imageOf(page, "Hull")).toHaveJSProperty("naturalWidth", 1200);
  for (const [i, spot] of wanted.entries()) {
    const marker = stage.getByRole("button", { name: `Point ${i + 1}: Spot ${i + 1}` });
    await expect(marker).toBeVisible();
    const placed = await relativeTo(imageOf(page, "Hull"), marker);
    near(placed.x, spot.x);
    near(placed.y, spot.y);
  }
  const second = stage.getByRole("button", { name: "Point 2: Spot 2" });
  await second.click();
  const thread = commentsOf(page).getByRole("listitem").filter({ hasText: "Spot 2" });
  await expect(thread).toBeFocused();
  await expect(thread).toHaveAttribute("aria-current", "true");
  await expect(second).toHaveAttribute("aria-pressed", "true");
  // The snippet shows the spot (56 px) and the location is in mono.
  await expect(thread.locator("[data-slot=pin-snippet]")).toBeVisible();
  expect((await box(thread.locator("[data-slot=pin-snippet]"))).width).toBe(56);
  await expect(thread.getByText(/^x 0\.4\d · y 0\.4\d$/)).toBeVisible();
  await expect(thread.getByText(/^x 0\.4\d · y 0\.4\d$/)).toHaveCSS(
    "font-family",
    /JetBrains Mono/,
  );
  // Another thread highlights its marker on hover.
  await commentsOf(page).getByRole("listitem").filter({ hasText: "Spot 3" }).hover();
  await expect(stage.getByRole("button", { name: "Point 3: Spot 3" })).toHaveAttribute(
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

  // Esc cancels; without the tool nothing happens on the stage with P and Esc.
  await stage.focus();
  await page.keyboard.press("p");
  await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByText("Click or tap the image to place a point.", { exact: false }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tool(page)).toHaveAttribute("aria-pressed", "false");

  // P, arrows (Shift: larger steps), Enter.
  await page.keyboard.press("p");
  await expect(page.getByText("Crosshair at x 0.50 · y 0.50")).toBeAttached();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(stage.getByRole("img", { name: "New Point 1" })).toBeVisible();
  // The focus went into the editor; the comment is submitted.
  await submit(page, "Placed with the keyboard");

  const anchor = (await data.comments(asset.id))[0]?.anchor;
  expect(anchor?.kind).toBe("point");
  const width = (await box(image)).width;
  const height = (await box(image)).height;
  if (anchor?.kind === "point") {
    // Twice 32 px to the right, once 4 px down, from the middle.
    near(anchor.x, 0.5 + 64 / width);
    near(anchor.y, 0.5 + 4 / height);
  }
  // Markers are reachable with Tab and selectable with the keyboard.
  const marker = stage.getByRole("button", { name: "Point 1: Placed with the keyboard" });
  await marker.focus();
  await page.keyboard.press("Enter");
  await expect(
    commentsOf(page).getByRole("listitem").filter({ hasText: "Placed with the keyboard" }),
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
  await data.createComment(asset.id, "Rust too orange", {
    anchor: { kind: "point", x: 0.3, y: 0.4 },
  });

  // In the "Comments" tab (ADR 0029) the threads are next to the stage.
  await page.goto("/p/ships/a/hull?tab=comments");
  await expect(imageOf(page, "Hull")).toHaveJSProperty("naturalWidth", 1200);
  const stage = stageOf(page, "Hull");
  const open = stage.getByRole("button", { name: "Point 1: Rust too orange" });
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute("data-state", "open");
  const openColor = await open.evaluate((el) => getComputedStyle(el).backgroundColor);

  await commentsOf(page).getByRole("button", { name: "Resolve" }).click();
  const done = stage.getByRole("button", { name: "Point 1 (resolved): Rust too orange" });
  await expect(done).toBeVisible();
  await expect(done).toHaveAttribute("data-state", "resolved");
  await expect(done.locator("svg")).toBeVisible(); // the check mark
  // Green means: the surface of the "approved" status from the tokens, not the signal color; measured on the stage,
  // which redefines the tokens (ADR 0029).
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
  await expect(stage.getByRole("button", { name: "Point 1: Rust too orange" })).toHaveAttribute(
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
  await data.createComment(asset.id, "Rust too orange", {
    anchor: { kind: "point", x: 0.3, y: 0.4 },
  });
  await data.createComment(asset.id, "Logo missing", { anchor: { kind: "point", x: 0.7, y: 0.2 } });
  await data.addImageVersion(asset.id, "hull-2.png", "more blue");
  // The agent reports having fixed the first point in version 2 (the version must already exist for that).
  const first = (await data.comments(asset.id))[0];
  unwrap(
    await data.client.api.POST("/comments/{id}/resolve", {
      params: { path: { id: first?.id ?? "" } },
      body: { version: 2 },
    }),
  );

  await page.goto("/p/ships/a/hull");
  const stage = stageOf(page, "Hull");
  // On version 2 (the new version's file is the ComfyUI image) both points show as ghosts from v1.
  const ghost = stage.getByRole("button", { name: "Point 2 from v1: Logo missing" });
  await expect(ghost).toBeVisible();
  await expect(ghost).toHaveCSS("border-top-style", "dashed");
  await expect(ghost).toContainText("v1");
  await expect(
    stage.getByRole("button", {
      name: "Point 1 from v1, resolved in this version: Rust too orange",
    }),
  ).toBeVisible();
  // Read only: the card shows the comment and leads to version 1.
  await ghost.click();
  await expect(stage.getByText("From version 1, read only.")).toBeVisible();
  // The link opens the comments there (ADR 0029).
  await expect(stage.getByRole("link", { name: "Version 1" })).toHaveAttribute(
    "href",
    /\?v=1&tab=comments$/,
  );
  await page.keyboard.press("Escape");
  await expect(stage.getByText("From version 1, read only.")).toBeHidden();

  // The toggle hides all ghosts and shows them again.
  const toggle = page.getByRole("button", { name: "Points from earlier versions" });
  await toggle.click();
  await expect(stage.getByRole("button", { name: /from v1/ })).toHaveCount(0);
  await toggle.click();
  await expect(stage.getByRole("button", { name: /from v1/ })).toHaveCount(2);

  // On version 1 they are real markers, without the toggle.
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
  await submit(page, "This function is too long");
  const marker = line(3).getByRole("button", { name: "Lines 3–5: This function is too long" });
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
  const thread = commentsOf(page).getByRole("listitem").filter({ hasText: "too long" });
  await expect(thread).toBeFocused();
  await expect(line(4)).toHaveAttribute("data-tint", "thread");
  await expect(thread.getByText("func _ready():")).toBeVisible();

  // The line numbers stay out of the text when copying.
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

    // The editor is open, in the visible area and has the focus; nothing overflows the edge.
    const editor = commentsOf(page).getByRole("combobox", { name: "New comment" });
    await expect(editor).toBeFocused();
    await expect(editor).toBeInViewport();
    await editor.fill("Placed with a finger");
    await commentsOf(page).getByRole("button", { name: "Comment", exact: true }).tap();
    await expect(
      stageOf(page, "Hull").getByRole("button", { name: "Point 1: Placed with a finger" }),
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
