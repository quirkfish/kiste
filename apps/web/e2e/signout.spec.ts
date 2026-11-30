import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { ADMIN, seed, setupAdmin } from "./data.ts";
import { inviteMember, OUTSIDER } from "./data-team.ts";
import { ADMIN_TOKEN, expect, test } from "./fixtures.ts";

// Abmelden am geteilten Browser (#172): Was einer zurücklässt, sieht oder setzt der Nächste nicht fort. Angefangene
// Uploads verwirft der Server, solange die Sitzung noch gilt; „Zuletzt angesehen“ gehört je einem Benutzer.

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

/** Schlüssel im localStorage der Seite. */
const storageKeys = (page: Page) => page.evaluate(() => Object.keys(localStorage));

test("sign out: a failed resumable upload is discarded on the server before the session ends", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Moon Base");
  await page.goto("/p/moon-base");
  await expect(page.getByText("No assets in this project yet")).toBeVisible();

  // Was der Browser schickt, in Reihenfolge; die Adresse des Uploads aus `Location`.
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
  // Der zweite Abschnitt wird abgelehnt (403, kein Abbruch: Abbrüche würden eine Minute lang wiederholt).
  let patches = 0;
  await page.route("**/api/v1/uploads/*", (route) =>
    route.request().method() === "PATCH" && ++patches === 2
      ? route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "forbidden", message: "Nicht erlaubt" } }),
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

  // Ein gescheiterter Upload läuft nicht mehr: Abmelden fragt nicht nach.
  await signOut(page);

  // Der Server kennt den Upload nicht mehr, und das Verwerfen kam vor dem Abmelden (mit Sitzung).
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

  // A öffnet das Asset; die Bibliothek zeigt es unter „Recently viewed“.
  await page.goto("/p/moon-base/a/spaceship");
  await expect(page.getByRole("heading", { name: "Spaceship", level: 1 })).toBeVisible();
  await page.goto("/bibliothek");
  await expect(recent.getByRole("link", { name: "Spaceship" })).toBeVisible();

  // Nach dem Abmelden: Die Resume-Schlüssel von A sind weg (es gab keine), seine Reihe bleibt für ihn.
  await signOut(page);
  const keys = await storageKeys(page);
  expect(keys.filter((key) => key.includes(".upload."))).toEqual([]);
  expect(keys.filter((key) => key.endsWith(".recent"))).toHaveLength(1);

  // B am selben Browser sieht nichts davon.
  await signIn(page, OUTSIDER);
  await page.goto("/bibliothek");
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  await expect(recent).toBeHidden();
  await signOut(page);

  // A sieht seine Reihe nach dem erneuten Anmelden wieder.
  await signIn(page, ADMIN);
  await page.goto("/bibliothek");
  await expect(recent.getByRole("link", { name: "Spaceship" })).toBeVisible();
});
