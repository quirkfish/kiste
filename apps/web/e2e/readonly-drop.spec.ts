import { COMFY_PNG, seed, setupAdmin } from "./data.ts";
import { inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { dropFiles } from "./helpers.ts";

// Die Drop-Zone ohne Recht zum Hochladen (#190): Für Betrachter bleibt sie eingehängt, denn nur sie hält den Browser davon
// ab, eine fallengelassene Datei selbst zu öffnen und die App damit wegzuwerfen. Sie lädt aber nichts hoch, sondern sagt,
// warum. Ein echter Drop aus dem Dateimanager lässt sich nicht nachstellen; darum prüft der Test, dass der synthetische
// Drop abgebrochen war (`defaultPrevented`).

test("a viewer drops a file on the project page: the notice shows, the drop is cancelled and nothing is uploaded", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Boys");
  const viewer = ROLE_USERS.viewer;
  await inviteMember(baseURL, {
    ...viewer,
    memberships: [{ project: "space-boys", role: "viewer" }],
  });
  await page.context().clearCookies();

  await page.goto("/login");
  await page.getByLabel("Handle").fill(viewer.handle);
  await page.getByLabel("Password").fill(viewer.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();

  await page.goto("/p/space-boys");
  await expect(page.getByRole("heading", { name: "Space Boys", level: 1 })).toBeVisible();
  await expect(page.getByText("In this project you can only view.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Upload files" })).toHaveCount(0);

  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && /^\/api\/v1\/(assets|blobs|uploads)/.test(path)) {
      writes.push(`${request.method()} ${path}`);
    }
  });
  const url = page.url();
  const prevented = await dropFiles(page, [
    { name: "Spaceship.png", type: "image/png", bytes: COMFY_PNG },
  ]);

  expect(prevented).toBe(true);
  await expect(page.getByRole("alert")).toContainText(
    "Uploading needs at least the Editor role in this project.",
  );
  expect(page.url()).toBe(url);
  // Ein Upload begänne sofort nach dem Drop; etwas Zeit, in der er (falsch) ankäme.
  await page.waitForTimeout(500);
  await expect(page.getByRole("region", { name: "Uploads" })).toHaveCount(0);
  expect(writes).toEqual([]);
});
