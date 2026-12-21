import type { Page } from "@playwright/test";
import { createKisteClient, unwrap } from "@quirkfish/kiste-api";
import { seed, setupAdmin } from "./data.ts";
import { ADMIN_TOKEN, expect, test } from "./fixtures.ts";
import { png } from "./png.ts";

const stageOf = (page: Page, name: string) =>
  page.getByRole("application", { name: `3D view: ${name}` });

/** Width, height and the colours of a corner and the middle of an image from the server, decoded in the browser. */
async function inspect(page: Page, sha256: string) {
  return page.evaluate(async (hash) => {
    const blob = await (await fetch(`/api/v1/blobs/${hash}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No 2D context");
    context.drawImage(bitmap, 0, 0);
    const at = (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)];
    return {
      type: blob.type,
      width: bitmap.width,
      height: bitmap.height,
      corner: at(2, 2),
      middle: at(bitmap.width / 2, bitmap.height / 2),
    };
  }, sha256);
}

/** Roughly the thumbnail background `#26313c` (WebP is lossy). */
const isSlate = ([r = 0, g = 0, b = 0]: number[]) =>
  Math.abs(r - 0x26) < 8 && Math.abs(g - 0x31) < 8 && Math.abs(b - 0x3c) < 8;

test("3D viewer: a model without thumbnail gets one from the editor's view; a supplied one replaces it, the button replaces that", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const box = await data.createBox("models", "Box");
  const api = createKisteClient({ baseUrl: baseURL ?? "", token: ADMIN_TOKEN });
  const renditions = async () =>
    unwrap(
      await api.api.GET("/assets/{id}/versions/{n}/renditions", {
        params: { path: { id: box.id, n: 1 } },
      }),
    ).items;

  // The library shows the type icon: there is no thumbnail yet.
  expect(await renditions()).toEqual([]);

  await page.goto("/p/models/a/box");
  await expect(stageOf(page, "Box")).toHaveAttribute("aria-busy", "false");
  await expect
    .poll(async () => (await renditions()).map((r) => [r.kind, r.source]))
    .toEqual([
      ["thumb-1024", "viewer"],
      ["thumb-256", "viewer"],
    ]);
  const [large, small] = await renditions();
  const big = await inspect(page, large?.sha256 ?? "");
  expect([big.width, big.height]).toEqual([1024, 1024]);
  const still = await inspect(page, small?.sha256 ?? "");
  expect([still.width, still.height]).toEqual([256, 256]);
  // The slate background around the model, the model in the middle.
  expect(isSlate(still.corner), String(still.corner)).toBe(true);
  expect(isSlate(still.middle), String(still.middle)).toBe(false);

  // Reloading tries no second time: the version has its thumbnail.
  await page.reload();
  await expect(stageOf(page, "Box")).toHaveAttribute("aria-busy", "false");
  expect((await renditions()).map((r) => r.sha256)).toEqual([large?.sha256, small?.sha256]);

  // An agent's (supplied) thumbnail replaces the viewer's.
  const own = await api.uploadBlob(
    new Blob([png(8, 8, () => [200, 40, 40, 255])], { type: "image/png" }),
  );
  unwrap(
    await api.api.POST("/assets/{id}/versions/{n}/renditions", {
      params: { path: { id: box.id, n: 1 } },
      body: { kind: "thumb-256", sha256: own.sha256 },
    }),
  );
  expect((await renditions()).find((r) => r.kind === "thumb-256")?.source).toBe("uploaded");

  // The human's explicit "Use this view as thumbnail" replaces it with the current camera view.
  await page.reload();
  const stage = stageOf(page, "Box");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await stage.focus();
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("button", { name: "Use this view as thumbnail" }).click();
  await expect(page.getByText("Thumbnail updated from this view.")).toBeVisible();
  const after = await renditions();
  expect(after.map((r) => [r.kind, r.source])).toEqual([
    ["thumb-1024", "viewer"],
    ["thumb-256", "viewer"],
  ]);
  expect(after.find((r) => r.kind === "thumb-256")?.sha256).not.toBe(small?.sha256);

  // The library card shows the still instead of the cube.
  await page.goto("/p/models");
  await expect(page.locator(`img[src$="${after[1]?.sha256}"]`).first()).toBeVisible();
});
