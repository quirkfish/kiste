import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { unwrap } from "@kiste/api";
import type { FileChooser, Page, Request } from "@playwright/test";
import { COMFY_PNG, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

const MB = 1024 * 1024;
const PROMPT = "lowpoly spaceship hull, orange paint, studio light";

const uploadBar = (page: Page) => page.getByRole("region", { name: "Uploads" });
/** Karte eines Assets im Raster der Projektseite. */
const card = (page: Page, name: string) =>
  page
    .locator("main li")
    .filter({ has: page.getByRole("heading", { level: 2, name, exact: true }) });

/** Zieht Dateien auf die Seite, wie der Browser es bei einem Drop aus dem Dateimanager meldet. */
async function dropFiles(page: Page, files: { name: string; type: string; bytes: Buffer }[]) {
  await page.evaluate(
    (dropped) => {
      const transfer = new DataTransfer();
      for (const { name, type, base64 } of dropped) {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        transfer.items.add(new File([bytes], name, { type }));
      }
      for (const type of ["dragenter", "dragover", "drop"]) {
        const init = { dataTransfer: transfer, bubbles: true, cancelable: true };
        document.body.dispatchEvent(new DragEvent(type, init));
      }
    },
    files.map((file) => ({ ...file, base64: file.bytes.toString("base64") })),
  );
}

/** Wählt Dateien über die Schaltfläche, also den echten Dateiauswahldialog des Browsers. */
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

/** Merkt sich die tus-Anfragen des Browsers mit ihrem Offset, auch über ein Neuladen hinweg. */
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

/** Eine große Datei auf Platte: Beim erneuten Wählen hat sie dieselbe Änderungszeit wie beim ersten Mal. */
function bigFileOnDisk(bytes: Buffer) {
  const path = test.info().outputPath("big.bin");
  writeFileSync(path, bytes);
  return path;
}

/** Hauptdatei der aktuellen Version des einzigen Assets im Projekt, per API (wie ein Agent sie läse). */
async function onlyAssetFile(baseURL: string, project: string) {
  const data = seed(baseURL);
  const [asset] = await data.search({ project });
  if (!asset) throw new Error("kein Asset im Projekt");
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
  await expect(page.getByText("No assets yet")).toBeVisible();

  await dropFiles(page, [{ name: "Spaceship.png", type: "image/png", bytes: COMFY_PNG }]);

  // Der Name folgt dem Dateinamen; das Raster zeigt das Asset ohne Neuladen, das Thumbnail folgt per Job.
  await expect(uploadBar(page).getByText("1 file uploaded")).toBeVisible();
  const spaceship = card(page, "Spaceship");
  await expect(spaceship).toBeVisible();
  const thumbnail = spaceship.locator("img");
  await expect(thumbnail).toBeVisible();
  await expect
    .poll(() => thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);

  // Die Zeile in der Leiste führt zum Asset; die erste Version nennt die angemeldete Person als Ersteller.
  await uploadBar(page).getByRole("link", { name: "Open Spaceship.png" }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/a\/spaceship$/);
  const versions = page.getByRole("region", { name: "Versions", exact: true });
  await expect(versions.getByText("E2E Admin")).toBeVisible();
  await expect(versions.getByText("(person)")).toHaveCount(1);
  await expect(page.getByText(PROMPT)).toBeVisible();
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
  const cards = page.locator("main li").filter({ has: page.getByRole("heading", { level: 2 }) });
  await expect(cards).toHaveCount(10);
  // Alle Thumbnails erscheinen, ohne dass die Seite neu geladen wird.
  await expect
    .poll(() =>
      page
        .locator("main li img")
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

  // Die Seite wechselt von selbst auf die neue aktuelle Version; Dateiliste, Notiz und Prompt folgen.
  await expect(uploadBar(page).getByText("Version 2 created")).toBeVisible();
  await expect(page.getByText("Showing version 2 (current)")).toBeVisible();
  const versions = page.getByRole("region", { name: "Versions", exact: true });
  await expect(versions.getByText("second try")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Files", exact: true }).getByText("hull-v2.png"),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Metadata", exact: true }).getByText(PROMPT),
  ).toBeVisible();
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
  // Die Verbindung reißt beim zweiten Abschnitt ab; danach geht alles durch.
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
  // 0 kam an, 4 MB riss ab, nach dem HEAD ging es bei 4 MB weiter: ein einziger Upload, nicht von vorn.
  expect(uploads.patches()).toEqual(["0", String(4 * MB), String(4 * MB), String(8 * MB)]);
  expect(uploads.count("POST")).toBe(1);
  expect(uploads.count("HEAD")).toBe(1);
  // Der Server hat die Datei vollständig und unverändert.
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
  // Der erste Abschnitt kommt an, alle weiteren reißen ab.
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
  await expect(page.getByText("No assets yet")).toBeVisible();
  await expect(uploadBar(page)).toBeHidden();

  // Nach dem Neuladen ist die Verbindung wieder da; dieselbe Datei erneut zu wählen setzt den Upload fort.
  await page.unroute("**/api/v1/uploads/*");
  await chooseFiles(page, "Upload files", path);
  await expect(uploadBar(page).getByText("1 file uploaded")).toBeVisible({ timeout: 20_000 });

  // Nur ein Upload angelegt; nach dem Neuladen ab 4 MB statt ab 0.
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
  await expect(page.getByText("No assets yet")).toBeVisible();
  // Der Server bekommt die Datei erst, wenn der Test es erlaubt.
  let gate = Promise.resolve();
  await page.route("**/api/v1/blobs", async (route) => {
    await gate;
    // Wurde die Anfrage inzwischen abgebrochen (Abmelden), gibt es nichts mehr fortzusetzen.
    await route.continue().catch(() => {});
  });
  const signOut = async () => {
    await page.getByRole("button", { name: "User menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
  };
  const dialog = page.getByRole("dialog", { name: "Sign out?" });

  // Mit laufendem Upload fragt „Sign out“ erst nach; der Fokus liegt im Dialog auf der sicheren Wahl.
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

  // Esc schließt die Rückfrage; der Fokus kehrt zum Benutzermenü zurück, nichts ist passiert.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "User menu" })).toBeFocused();
  await expect(page).toHaveURL(/\/p\/moon-base$/);

  // „Stay signed in“ ebenso; der Upload läuft weiter und wird fertig.
  await signOut();
  await dialog.getByRole("button", { name: "Stay signed in" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "User menu" })).toBeFocused();
  release();
  await expect(uploadBar(page).getByText("1 file uploaded")).toBeVisible();
  await expect(card(page, "Spaceship")).toBeVisible();

  // Bestätigen bricht den nächsten Upload ab und meldet ab; die Datei kommt nie an.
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
