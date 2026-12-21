import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import type { FileChooser, Page, Request } from "@playwright/test";
import { unwrap } from "@quirkfish/kiste-api";
import { COMFY_PNG, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetTab, dropFiles } from "./helpers.ts";

const MB = 1024 * 1024;
const PROMPT = "lowpoly spaceship hull, orange paint, studio light";

const uploadBar = (page: Page) => page.getByRole("region", { name: "Uploads" });

/** Chooses files through the button, i.e. the browser's real file chooser. */
async function chooseFiles(
  page: Page,
  button: string,
  files: Parameters<FileChooser["setFiles"]>[0],
) {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: button, exact: true }).click(),
  ]);
  await chooser.setFiles(files);
}

/** Records the browser's tus requests with their offset, also across a reload. */
function watchUploads(page: Page) {
  const requests: string[] = [];
  page.on("request", (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/v1/uploads")) return;
    const offset = request.headers()["upload-offset"];
    requests.push([request.method(), offset].filter(Boolean).join(" "));
  });
  return {
    all: requests,
    patches: () => requests.filter((r) => r.startsWith("PATCH")).map((r) => r.split(" ")[1]),
    count: (method: string) => requests.filter((r) => r.startsWith(method)).length,
  };
}

/** A large file on disk: when chosen again it has the same modification time as the first time. */
function bigFileOnDisk(bytes: Buffer) {
  const path = test.info().outputPath("big.bin");
  writeFileSync(path, bytes);
  return path;
}

/** Main file of the current version of the only asset in the project, through the API (as an agent would read it). */
async function onlyAssetFile(baseURL: string, project: string) {
  const data = seed(baseURL);
  const [asset] = await data.search({ project });
  if (!asset) throw new Error("no asset in the project");
  const { items } = unwrap(
    await data.client.api.GET("/assets/{id}/versions", { params: { path: { id: asset.id } } }),
  );
  return { asset, versions: items, file: items.at(-1)?.files[0] };
}

test("upload: drop an image on a project, the asset appears with its thumbnail", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Moon Base");
  await page.goto("/p/moon-base");
  await expect(page.getByText("No assets in this project yet")).toBeVisible();

  await dropFiles(page, [{ name: "Spaceship.png", type: "image/png", bytes: COMFY_PNG }]);

  // The name follows the file name; the cast shows the asset without reloading, the thumbnail follows from a job.
  await expect(uploadBar(page).getByText("1 file uploaded")).toBeVisible();
  const spaceship = page.locator('main [data-cast-row="Spaceship"]');
  await expect(spaceship).toBeVisible();
  const thumbnail = spaceship.locator("img");
  await expect(thumbnail).toBeVisible();
  await expect
    .poll(() => thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);

  // The row in the bar leads to the asset; the first version names the signed-in person as its creator.
  await uploadBar(page).getByRole("link", { name: "Open Spaceship.png" }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/a\/spaceship$/);
  await expect(page.getByText(PROMPT)).toBeVisible();
  await assetTab(page, "Versions");
  const versions = page.getByRole("region", { name: "Versions", exact: true });
  await expect(versions.getByText("E2E Admin")).toBeVisible();
  await expect(versions.getByText("(person)")).toHaveCount(1);
});

test("upload: ten images chosen at once become ten assets with thumbnails", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Moon Base");
  await page.goto("/p/moon-base");

  await chooseFiles(
    page,
    "Upload files",
    Array.from({ length: 10 }, (_, i) => ({
      name: `Image ${i + 1}.png`,
      mimeType: "image/png",
      buffer: COMFY_PNG,
    })),
  );

  await expect(uploadBar(page).getByText("10 files uploaded")).toBeVisible();
  const cards = page.locator("main [data-cast-row]");
  await expect(cards).toHaveCount(10);
  // All thumbnails appear without the page reloading.
  await expect
    .poll(() =>
      page
        .locator("main [data-cast-row] img")
        .evaluateAll(
          (images) => images.filter((img) => (img as HTMLImageElement).naturalWidth > 0).length,
        ),
    )
    .toBe(10);
});

test("upload: drop a file on an asset for a new version with a note", async ({ page, baseURL }) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createImage("moon-base", "Hull");
  await page.goto("/p/moon-base/a/hull");
  await expect(page.getByText("Showing version 1 (current)")).toBeVisible();

  await dropFiles(page, [{ name: "hull-v2.png", type: "image/png", bytes: COMFY_PNG }]);
  const dialog = page.getByRole("dialog", { name: "New version of Hull" });
  await expect(dialog.getByText("hull-v2.png")).toBeVisible();
  await dialog.getByLabel("Change note (optional)").fill("second try");
  await dialog.getByRole("button", { name: "Upload", exact: true }).click();

  // The page switches to the new current version by itself; file list, note and prompt follow.
  await expect(uploadBar(page).getByText("Version 2 created")).toBeVisible();
  await expect(page.getByText("Showing version 2 (current)")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Files", exact: true }).getByText("hull-v2.png"),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Metadata", exact: true }).getByText(PROMPT),
  ).toBeVisible();
  await assetTab(page, "Versions");
  const versions = page.getByRole("region", { name: "Versions", exact: true });
  await expect(versions.getByText("second try")).toBeVisible();
  const { versions: stored } = await onlyAssetFile(baseURL, "moon-base");
  expect(stored.map((v) => v.number)).toEqual([1, 2]);
});

test("upload: a large file continues after an interrupted request instead of starting over", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Moon Base");
  await page.goto("/p/moon-base");
  const bytes = randomBytes(9 * MB);
  const uploads = watchUploads(page);
  // The connection breaks on the second chunk; after that everything goes through.
  let patches = 0;
  await page.route("**/api/v1/uploads/*", (route) =>
    route.request().method() === "PATCH" && ++patches === 2
      ? route.abort("connectionreset")
      : route.continue(),
  );

  await chooseFiles(page, "Upload files", {
    name: "big.bin",
    mimeType: "application/octet-stream",
    buffer: bytes,
  });

  await expect(uploadBar(page).getByText("1 file uploaded")).toBeVisible({ timeout: 20_000 });
  // 0 arrived, 4 MB broke off, after the HEAD it continued at 4 MB: a single upload, not from the start.
  expect(uploads.patches()).toEqual(["0", String(4 * MB), String(4 * MB), String(8 * MB)]);
  expect(uploads.count("POST")).toBe(1);
  expect(uploads.count("HEAD")).toBe(1);
  // The server has the file complete and unchanged.
  const { file } = await onlyAssetFile(baseURL, "moon-base");
  expect(file).toMatchObject({
    path: "big.bin",
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
});

test("upload: after a reload the same file continues where it stopped; the page warned before leaving", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Moon Base");
  await page.goto("/p/moon-base");
  const bytes = randomBytes(9 * MB);
  const path = bigFileOnDisk(bytes);
  const uploads = watchUploads(page);
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type());
    void dialog.accept();
  });
  // The first chunk arrives, all further ones break off.
  let patches = 0;
  await page.route("**/api/v1/uploads/*", (route) =>
    route.request().method() === "PATCH" && ++patches > 1
      ? route.abort("connectionreset")
      : route.continue(),
  );

  await chooseFiles(page, "Upload files", path);
  await expect(uploadBar(page).getByRole("progressbar")).toBeVisible();
  await expect.poll(() => uploads.count("PATCH")).toBeGreaterThanOrEqual(2);
  await page.reload();
  expect(dialogs).toEqual(["beforeunload"]);
  await expect(page.getByText("No assets in this project yet")).toBeVisible();
  await expect(uploadBar(page)).toBeHidden();

  // After reloading the connection is back; choosing the same file again resumes the upload.
  await page.unroute("**/api/v1/uploads/*");
  await chooseFiles(page, "Upload files", path);
  await expect(uploadBar(page).getByText("1 file uploaded")).toBeVisible({ timeout: 20_000 });

  // Only one upload created; after reloading from 4 MB instead of from 0.
  expect(uploads.count("POST")).toBe(1);
  const afterReload = uploads.all.slice(uploads.all.lastIndexOf("HEAD"));
  expect(afterReload).toEqual(["HEAD", `PATCH ${4 * MB}`, `PATCH ${8 * MB}`]);
  const { file } = await onlyAssetFile(baseURL, "moon-base");
  expect(file?.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
});

test("upload: signing out while an upload runs asks first; staying keeps the upload, confirming cancels it and signs out", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await page.goto("/p/moon-base");
  await expect(page.getByText("No assets in this project yet")).toBeVisible();
  // The server only gets the file when the test allows it.
  let gate = Promise.resolve();
  await page.route("**/api/v1/blobs", async (route) => {
    await gate;
    // If the request was aborted meanwhile (sign-out), there is nothing left to continue.
    await route.continue().catch(() => {});
  });
  const signOut = async () => {
    await page.getByRole("button", { name: "User menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
  };
  const dialog = page.getByRole("dialog", { name: "Sign out?" });

  // With an upload running, "Sign out" asks first; the focus in the dialog is on the safe choice.
  let release = () => {};
  gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await dropFiles(page, [{ name: "Spaceship.png", type: "image/png", bytes: COMFY_PNG }]);
  await expect(uploadBar(page).getByRole("progressbar")).toBeVisible();
  await signOut();
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText("Uploads are still running. Signing out cancels them."),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Stay signed in" })).toBeFocused();

  // Esc closes the confirmation; the focus returns to the user menu, nothing happened.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "User menu" })).toBeFocused();
  await expect(page).toHaveURL(/\/p\/moon-base$/);

  // "Stay signed in" likewise; the upload keeps running and finishes.
  await signOut();
  await dialog.getByRole("button", { name: "Stay signed in" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "User menu" })).toBeFocused();
  release();
  await expect(uploadBar(page).getByText("1 file uploaded")).toBeVisible();
  await expect(page.locator('main [data-cast-row="Spaceship"]')).toBeVisible();

  // Confirming cancels the next upload and signs out; the file never arrives.
  gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await dropFiles(page, [{ name: "Cruiser.png", type: "image/png", bytes: COMFY_PNG }]);
  await expect(uploadBar(page).getByText("Uploading 1 of 2 …")).toBeVisible();
  await signOut();
  await dialog.getByRole("button", { name: "Sign out and cancel uploads" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  release();
  await page.waitForLoadState("networkidle");
  expect((await data.search({ project: "moon-base" })).map((asset) => asset.name)).toEqual([
    "Spaceship",
  ]);
});

test("upload: on a phone the bar fits the screen and nothing overflows", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await setupAdmin(page);
  await seed(baseURL).createProject("Moon Base");
  await page.goto("/p/moon-base");
  await expect(page.getByRole("button", { name: "Upload files", exact: true })).toBeVisible();

  await chooseFiles(
    page,
    "Upload files",
    Array.from({ length: 4 }, (_, i) => ({
      name: `A fairly long file name for image number ${i + 1}.png`,
      mimeType: "image/png",
      buffer: COMFY_PNG,
    })),
  );

  await expect(uploadBar(page).getByText("4 files uploaded")).toBeVisible();
  const box = await uploadBar(page).boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 375).toBe(true);
  const overflows = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflows).toBe(false);
  await page.screenshot({ path: test.info().outputPath("phone-upload-bar.png") });
});
