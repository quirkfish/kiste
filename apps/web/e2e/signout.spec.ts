import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { ADMIN, seed, setupAdmin } from "./data.ts";
import { inviteMember, OUTSIDER } from "./data-team.ts";
import { ADMIN_TOKEN, expect, test } from "./fixtures.ts";

// Signing out on a shared browser: what one person leaves behind, the next one neither sees nor continues. The server
// discards started uploads while the session is still valid; "Recently viewed" belongs to one user each.

const MB = 1024 * 1024;
const uploadBar = (page: Page) => page.getByRole("region", { name: "Uploads" });

async function signOut(page: Page) {
  await page.getByRole("button", { name: "User menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
}

async function signIn(page: Page, who: { handle: string; password: string }) {
  await page.getByLabel("Handle").fill(who.handle);
  await page.getByLabel("Password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
}

/** Keys in the page's localStorage. */
const storageKeys = (page: Page) => page.evaluate(() => Object.keys(localStorage));

test("sign out: a failed resumable upload is discarded on the server before the session ends", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Moon Base");
  await page.goto("/p/moon-base");
  await expect(page.getByText("No assets in this project yet")).toBeVisible();

  // What the browser sends, in order; the upload's address from `Location`.
  const requests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/v1/uploads") || path === "/api/v1/auth/logout") {
      requests.push(`${request.method()} ${path}`);
    }
  });
  let location: string | undefined;
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (response.request().method() === "POST" && path === "/api/v1/uploads") {
      location = response.headers().location;
    }
  });
  // The second chunk is rejected (403, not an abort: aborts would be retried for a minute).
  let patches = 0;
  await page.route("**/api/v1/uploads/*", (route) =>
    route.request().method() === "PATCH" && ++patches === 2
      ? route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "forbidden", message: "Not allowed" } }),
        })
      : route.continue(),
  );

  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Upload files", exact: true }).click(),
  ]);
  await chooser.setFiles({
    name: "big.bin",
    mimeType: "application/octet-stream",
    buffer: randomBytes(9 * MB),
  });
  await expect(uploadBar(page).getByRole("button", { name: "Try again: big.bin" })).toBeVisible({
    timeout: 20_000,
  });
  expect(location).toMatch(/^\/api\/v1\/uploads\/[^/]+$/);
  expect((await storageKeys(page)).filter((key) => key.includes(".upload."))).toHaveLength(1);

  // A failed upload is no longer running: signing out does not ask.
  await signOut(page);

  // The server no longer knows the upload, and the discard came before the sign-out (with a session).
  const head = await page.request.head(location ?? "", {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "Tus-Resumable": "1.0.0" },
  });
  expect(head.status()).toBe(404);
  const order = requests.filter((r) => r.startsWith("DELETE") || r.endsWith("/auth/logout"));
  expect(order).toEqual([`DELETE ${location}`, "POST /api/v1/auth/logout"]);
  expect((await storageKeys(page)).filter((key) => key.includes(".upload."))).toEqual([]);
});

test("sign out: two people at one browser do not see each other's recently viewed assets", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createImage("moon-base", "Spaceship");
  await inviteMember(baseURL, OUTSIDER);
  const recent = page.getByRole("region", { name: "Recently viewed" });

  // A opens the asset; the library shows it under "Recently viewed".
  await page.goto("/p/moon-base/a/spaceship");
  await expect(page.getByRole("heading", { name: "Spaceship", level: 1 })).toBeVisible();
  await page.goto("/bibliothek");
  await expect(recent.getByRole("link", { name: "Spaceship" })).toBeVisible();

  // After signing out: A's resume keys are gone (there were none), A's row stays for A.
  await signOut(page);
  const keys = await storageKeys(page);
  expect(keys.filter((key) => key.includes(".upload."))).toEqual([]);
  expect(keys.filter((key) => key.endsWith(".recent"))).toHaveLength(1);

  // B on the same browser sees none of it.
  await signIn(page, OUTSIDER);
  await page.goto("/bibliothek");
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  await expect(recent).toBeHidden();
  await signOut(page);

  // A sees the row again after signing in again.
  await signIn(page, ADMIN);
  await page.goto("/bibliothek");
  await expect(recent.getByRole("link", { name: "Spaceship" })).toBeVisible();
});
