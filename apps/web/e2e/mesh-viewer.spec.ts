// OBJ and STL in the 3D viewer: shown directly, rotated and scaled by `metadata.model`, dimensions in mm; setting axis
// and unit afterwards applies at once and stays after saving; everything fits on the phone.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { unwrap } from "@quirkfish/kiste-api";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

const fixture = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../packages/core/test/fixtures/${name}`, import.meta.url)),
  );
const viewerOf = (page: Page) => page.getByRole("region", { name: "3D viewer" });
const stageOf = (page: Page, name: string) =>
  page.getByRole("application", { name: `3D view: ${name}` });
const ASSUMED = /assuming Y up and meters/;

/** Creates a model asset with a main file and extras; `metadata` as supplied by the agent. */
async function createMesh(
  data: ReturnType<typeof seed>,
  name: string,
  files: { path: string; data: Buffer; mime: string; role: "main" | "extra" }[],
  metadata?: Record<string, unknown>,
) {
  const uploaded = await Promise.all(
    files.map(async (file) => {
      const blob = await data.client.uploadBlob(
        new Blob([new Uint8Array(file.data)], { type: file.mime }),
      );
      return { path: file.path, sha256: blob.sha256, role: file.role };
    }),
  );
  const asset = unwrap(
    await data.client.api.POST("/assets", {
      body: { project: "minis", name, version: { files: uploaded, metadata } },
    }),
  );
  // A background job reads polycount and bounding box from the file.
  await expect
    .poll(async () => (await data.versions(asset.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12, unitAssumed: true } });
  return asset;
}

/** Does the scene draw the model? In wireframe the middle of the view looks different, afterwards as before again. */
async function expectModelDrawn(page: Page, stage: Locator) {
  await expect(stage).toHaveAttribute("aria-busy", "false");
  const center = async () => {
    const box = await stage.boundingBox();
    if (!box) throw new Error("View not visible");
    const clip = { x: box.x + box.width / 2 - 20, y: box.y + box.height / 2 - 20 };
    return page.screenshot({ clip: { ...clip, width: 40, height: 40 } });
  };
  let solid = await center();
  await expect
    .poll(async () => {
      const next = await center();
      const same = next.equals(solid);
      solid = next;
      return same;
    })
    .toBe(true);
  const wireframe = page.getByRole("button", { name: "Wireframe" });
  await wireframe.click();
  await expect.poll(async () => (await center()).equals(solid)).toBe(false);
  await wireframe.click();
  await expect.poll(async () => (await center()).equals(solid)).toBe(true);
}

test("OBJ (Z up, mm) with MTL and texture: drawn upright, size in mm, everything from its own version", async ({
  page,
  baseURL,
}) => {
  const requests: string[] = [];
  page.context().on("request", (request) => requests.push(request.url()));
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Minis");
  await createMesh(
    data,
    "Paladin",
    [
      {
        path: "paladin_mini.obj",
        data: fixture("mini-zup-mm.obj"),
        mime: "application/octet-stream",
        role: "main",
      },
      { path: "mini.mtl", data: fixture("mini.mtl"), mime: "text/plain", role: "extra" },
      {
        path: "mini-texture.png",
        data: fixture("mini-texture.png"),
        mime: "image/png",
        role: "extra",
      },
    ],
    { model: { up: "z", unit: "mm" } },
  );

  await page.goto("/p/minis/a/paladin");
  const viewer = viewerOf(page);
  const stage = stageOf(page, "Paladin");
  await expect(stage.locator("canvas")).toBeVisible();
  await expect(viewer.getByText("12 triangles")).toBeVisible();
  await expect(viewer.getByText("20 × 41.3 × 16 mm")).toBeVisible();
  await expect(viewer.getByText(ASSUMED)).toHaveCount(0);
  await expectModelDrawn(page, stage);

  const origin = new URL(baseURL ?? "").origin;
  expect(
    requests.filter((url) => !/^(data|blob):/.test(url) && new URL(url).origin !== origin),
  ).toEqual([]);
  expect(requests.some((url) => url.endsWith("/files/mini.mtl"))).toBe(true);
  expect(requests.some((url) => url.endsWith("/files/mini-texture.png"))).toBe(true);
  expect(problems).toEqual([]);
});

test("STL without orientation: hint, orientation and unit apply at once, saving keeps them", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Minis");
  const asset = await createMesh(data, "Print", [
    { path: "mini.stl", data: fixture("mini.stl"), mime: "model/stl", role: "main" },
  ]);

  await page.goto("/p/minis/a/print");
  const viewer = viewerOf(page);
  const stage = stageOf(page, "Print");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(viewer.getByText(ASSUMED)).toBeVisible();
  await expect(viewer.getByText("20 × 16 × 41.3 m")).toBeVisible();
  await expectModelDrawn(page, stage);

  await page.getByRole("button", { name: "Orientation and unit" }).click();
  const form = page.getByRole("form", { name: "Orientation and unit" });
  await form.getByRole("button", { name: "Z" }).click();
  await form.getByRole("button", { name: "mm" }).click();
  // At once, still unsaved: dimensions in mm, the model stands upright.
  await expect(viewer.getByText("20 × 41.3 × 16 mm")).toBeVisible();
  await expectModelDrawn(page, stage);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Orientation and unit saved.")).toBeVisible();
  expect((await data.versions(asset.id))[0]?.metadata.model).toEqual({ up: "z", unit: "mm" });

  await page.reload();
  await expect(stageOf(page, "Print")).toHaveAttribute("aria-busy", "false");
  await expect(viewerOf(page).getByText("20 × 41.3 × 16 mm")).toBeVisible();
  await expect(viewerOf(page).getByText(ASSUMED)).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("STL: toolbar, hint and the orientation form fit the screen, every target is 44 px", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Minis");
    await createMesh(data, "Print", [
      { path: "mini.stl", data: fixture("mini.stl"), mime: "model/stl", role: "main" },
    ]);
    await page.goto("/p/minis/a/print");
    await expect(stageOf(page, "Print")).toHaveAttribute("aria-busy", "false");
    await expect(viewerOf(page).getByText(ASSUMED)).toBeVisible();
    await expectPhoneFit(page, "3D viewer with an STL");
    await page.getByRole("button", { name: "Orientation and unit" }).tap();
    await expect(page.getByRole("form", { name: "Orientation and unit" })).toBeVisible();
    await expectPhoneFit(page, "3D viewer with the orientation form");
  });
});
