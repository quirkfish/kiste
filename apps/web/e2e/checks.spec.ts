import { unwrap } from "@quirkfish/kiste-api";
import { COMFY_PNG, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetTab, expectPhoneFit } from "./helpers.ts";

// Self-check: an asset with two versions, both with `metadata.checks`. The current one shows the panel with the
// comparison to the previous version; v1 (still a draft) is listed as “superseded by v2” in the version list.

async function seedChecks(baseURL: string) {
  const data = seed(baseURL);
  await data.createProject("Prototype");
  const { client } = data;
  const blob = await client.uploadBlob(new Blob([COMFY_PNG], { type: "image/png" }));
  const files = [{ path: "turret.png", sha256: blob.sha256, role: "main" as const }];
  const asset = unwrap(
    await client.api.POST("/assets", {
      body: {
        project: "prototype",
        name: "Turret",
        version: {
          files,
          note: "first draft",
          metadata: {
            checks: [
              { name: "triangles", pass: true, value: 2400 },
              { name: "scale", pass: false, value: "0.8 m" },
              { name: "legacy", pass: true },
            ],
          },
        },
      },
    }),
  );
  unwrap(
    await client.api.POST("/assets/{id}/versions", {
      params: { path: { id: asset.id } },
      body: {
        files,
        note: "Fix round 1",
        metadata: {
          checks: [
            { name: "triangles", pass: false, value: 2600, detail: "Over the budget of 2000" },
            { name: "scale", pass: true, value: "1.0 m", rendition: "thumb-256" },
            { name: "uv", pass: true },
          ],
        },
      },
    }),
  );
  return asset;
}

test("self-check panel with the comparison to the previous version; v1 is superseded", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const asset = await seedChecks(baseURL as string);
  await page.goto(`/p/prototype/a/${asset.slug}`);
  await expect(page.getByRole("heading", { name: "Turret", level: 1 })).toBeVisible();

  const panel = page.getByRole("region", { name: "Self-check" });
  await expect(panel.getByText("2 of 3 passed")).toBeVisible();
  await expect(
    panel.getByText("Compared with version 1: 1 newly passed · 1 newly failed · 1 new · 1 dropped"),
  ).toBeVisible();
  await expect(panel.getByText("Over the budget of 2000")).toBeVisible();
  // The evidence arrives with the thumbnail the server generates.
  await expect(panel.getByRole("link", { name: "Evidence: thumb-256" })).toBeVisible({
    timeout: 15_000,
  });

  await assetTab(page, "Versions");
  const versions = page.getByRole("region", { name: "Versions" });
  const v1 = versions.getByRole("listitem").filter({ hasText: "Version 1" });
  const v2 = versions.getByRole("listitem").filter({ hasText: "Version 2" });
  await expect(v1.getByText("superseded by v2")).toBeVisible();
  await expect(v2.getByText("superseded by v2")).toHaveCount(0);
  await expect(v1.getByText("Self-check: 2 of 3 passed")).toBeAttached();
  await expect(v2.getByText("Self-check: 2 of 3 passed")).toBeAttached();

  // v1 shown: header with “superseded”, the panel without a comparison (no previous version).
  await v1.getByRole("link", { name: "Version 1" }).click();
  // The header of the detail page (a `header` inside `main`, hence no “banner” landmark).
  const header = page.locator("header").filter({
    has: page.getByRole("heading", { name: "Turret", level: 1 }),
  });
  await expect(header.getByText("superseded by v2")).toBeVisible();
  await assetTab(page, "Details");
  await expect(panel.getByText("2 of 3 passed")).toBeVisible();
  await expect(panel.getByText(/Compared with/)).toHaveCount(0);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("asset page with self-checks fits the phone", async ({ page, baseURL }) => {
    await setupAdmin(page);
    const asset = await seedChecks(baseURL as string);
    await page.goto(`/p/prototype/a/${asset.slug}`);
    const panel = page.getByRole("region", { name: "Self-check" });
    await expect(panel.getByText("2 of 3 passed")).toBeVisible();
    await expect(panel.getByRole("link", { name: "Evidence: thumb-256" })).toBeVisible({
      timeout: 15_000,
    });
    await panel.scrollIntoViewIfNeeded();
    await expectPhoneFit(page, "asset page with self-checks");
  });
});
