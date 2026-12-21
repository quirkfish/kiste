import type { Page } from "@playwright/test";
import { createKisteClient, unwrap } from "@quirkfish/kiste-api";
import { seed, setupAdmin } from "./data.ts";
import { ADMIN_TOKEN, expect, test } from "./fixtures.ts";

const stageOf = (page: Page) => page.getByRole("application", { name: "3D view: Hull" });
const clip = (page: Page) => page.getByRole("combobox", { name: "Animation clip" });
/** The picture of the model, inset so the stage's focus ring (drawn over the edge) does not count. */
async function shot(page: Page) {
  const box = await stageOf(page).locator("canvas").boundingBox();
  if (!box) throw new Error("No canvas");
  const inset = 12;
  return page.screenshot({
    clip: {
      x: box.x + inset,
      y: box.y + inset,
      width: box.width - 2 * inset,
      height: box.height - 2 * inset,
    },
  });
}

test("3D viewer: an animated glTF stands still until a clip is picked; pause, placing a point and the static pose stop it", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const hull = await data.createSlidingHull("models", "Hull");
  const api = createKisteClient({ baseUrl: baseURL ?? "", token: ADMIN_TOKEN });

  await page.goto("/p/models/a/hull");
  await expect(stageOf(page)).toHaveAttribute("aria-busy", "false");
  await expect(clip(page)).toHaveValue("-1");
  await expect(clip(page).getByRole("option")).toHaveText(["Static pose", "Slide", "Clip 2"]);
  await expect(page.getByRole("button", { name: "Play animation" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );

  // The thumbnail from the viewer shows the static pose (it is made before anything plays).
  await expect
    .poll(
      async () =>
        unwrap(
          await api.api.GET("/assets/{id}/versions/{n}/renditions", {
            params: { path: { id: hull.id, n: 1 } },
          }),
        ).items.length,
    )
    .toBe(2);

  const still = await shot(page);
  await page.waitForTimeout(300);
  expect((await shot(page)).equals(still)).toBe(true);

  // Picked by keyboard: the clip plays and the box moves.
  await clip(page).focus();
  await clip(page).selectOption("Slide");
  await expect(page.getByRole("button", { name: "Pause animation" })).toBeVisible();
  await expect.poll(async () => (await shot(page)).equals(still)).toBe(false);

  // Paused: the frame stays.
  await page.getByRole("button", { name: "Pause animation" }).press("Enter");
  await expect(page.getByRole("button", { name: "Play animation" })).toBeVisible();
  const paused = await shot(page);
  await page.waitForTimeout(300);
  expect((await shot(page)).equals(paused)).toBe(true);

  // "Use this view as thumbnail" renders the static pose, then the stage shows the paused frame again.
  const renditions = async () =>
    unwrap(
      await api.api.GET("/assets/{id}/versions/{n}/renditions", {
        params: { path: { id: hull.id, n: 1 } },
      }),
    ).items;
  const auto = (await renditions()).find((r) => r.kind === "thumb-256")?.sha256;
  await page.getByRole("button", { name: "Use this view as thumbnail" }).click();
  await expect(page.getByText("Thumbnail updated from this view.")).toBeVisible();
  // Same camera, same pose: the new still is byte for byte the automatic one, not the paused frame.
  expect((await renditions()).find((r) => r.kind === "thumb-256")?.sha256).toBe(auto);
  await page.waitForTimeout(300);
  expect((await shot(page)).equals(paused)).toBe(true);

  // Placing a point pauses a running clip.
  await page.getByRole("button", { name: "Play animation" }).click();
  await expect(page.getByRole("button", { name: "Pause animation" })).toBeVisible();
  await page.getByRole("button", { name: "Place a point" }).click();
  await expect(page.getByRole("button", { name: "Play animation" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Back to the static pose: the model stands where it stood.
  await clip(page).selectOption("Static pose");
  await expect.poll(async () => (await shot(page)).equals(still)).toBe(true);
});
