import { readFileSync } from "node:fs";
import type { Page, Response } from "@playwright/test";
import { unwrap } from "@quirkfish/kiste-api";
import {
  COMFY_PNG,
  createGuestLink,
  expireGuestLink,
  revokeGuestLink,
  seed,
  setupAdmin,
} from "./data.ts";
import { expect, test } from "./fixtures.ts";

// The guest page `/s/<token>` (F-76, ADR 0019): a guest without an account (the anonymous context `visitor` with the
// CSP guard) sees the shared version, and the page only requests the guest routes. The link is created with the admin's
// session (`page`), the way a human creates it on the asset.

const INVALID = "This link is not valid (anymore)";
/** The text viewer loads a file up to here (`TEXT_LIMIT` in `src/lib/text-source.ts`), not the rest. */
const TEXT_LIMIT = 1024 * 1024;

/** All requests and responses of `page`'s context, to check at the end where the page asked. */
function recordTraffic(page: Page) {
  const urls: string[] = [];
  const responses: Response[] = [];
  page.context().on("request", (request) => urls.push(request.url()));
  page.context().on("response", (response) => responses.push(response));
  return { urls, responses };
}

/**
 * Every request stayed with the own server, and every API request went to this link's guest routes: never `/auth/me`,
 * `/setup`, `/projects`, `/assets/…` or `/blobs/…`.
 */
function expectOnlyGuestApi(urls: string[], baseURL: string, token: string) {
  const own = new URL(baseURL).origin;
  const foreign = urls.filter((url) => !/^(data|blob):/.test(url) && new URL(url).origin !== own);
  expect(foreign, "requests to foreign origins").toEqual([]);
  const api = urls
    .filter((url) => !/^(data|blob):/.test(url))
    .map((url) => new URL(url).pathname)
    .filter((path) => path.startsWith("/api/"));
  expect(api.length).toBeGreaterThan(0);
  expect(api.filter((path) => !path.startsWith(`/api/v1/shared/${token}`))).toEqual([]);
}

/** The token is neither in the page's text nor in browser storage, and the guest has no cookies. */
async function expectTokenHidden(visitor: Page, token: string) {
  const { text, stored } = await visitor.evaluate(() => ({
    text: document.body.innerText,
    stored: [window.localStorage, window.sessionStorage]
      .flatMap((storage) => Object.keys(storage).map((key) => `${key}=${storage.getItem(key)}`))
      .join("\n"),
  }));
  expect(text).not.toContain(token);
  expect(stored).not.toContain(token);
  expect(await visitor.context().cookies()).toEqual([]);
}

/** Waits until an image's thumbnails have been generated (background job). */
async function thumbnailReady(data: ReturnType<typeof seed>, assetId: string) {
  await expect
    .poll(async () =>
      unwrap(
        await data.client.api.GET("/assets/{id}/versions/{n}/renditions", {
          params: { path: { id: assetId, n: 1 } },
        }),
      ).items.some((rendition) => rendition.kind === "thumb-1024"),
    )
    .toBe(true);
}

test("guest: an image shows without an account, from the guest routes only, and downloads the same bytes", async ({
  page,
  visitor,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Ships");
  const asset = await data.createImage("ships", "Hull");
  await thumbnailReady(data, asset.id);
  const link = await createGuestLink(page.context(), asset.id, { label: "Acme" });
  const traffic = recordTraffic(visitor);

  await visitor.goto(link.url);
  await expect(visitor.getByRole("heading", { name: "Hull", level: 1 })).toBeVisible();
  await expect(visitor.getByText("As of v1")).toBeVisible();
  await expect(visitor.getByText(/^Valid until /)).toBeVisible();
  await expect(visitor).toHaveTitle("Hull – Kiste");
  await expect(visitor).toHaveURL(link.url);
  // No app shell, no sign-in, no label of the link.
  await expect(visitor.locator("#sidebar")).toHaveCount(0);
  await expect(visitor.getByRole("navigation")).toHaveCount(0);
  await expect(visitor.getByText("Acme")).toHaveCount(0);

  const original = visitor.locator(`img[src="/api/v1/shared/${link.token}/files/hull.png"]`);
  await expect(original).toBeVisible();
  await expect
    .poll(() => original.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBeGreaterThan(0);
  expect(traffic.urls.map((url) => new URL(url).pathname)).toContain(
    `/api/v1/shared/${link.token}/renditions/thumb-1024`,
  );

  const download = visitor.getByRole("link", { name: "Download" });
  await expect(download).toHaveAttribute("download", "");
  await expect(download).toHaveAttribute("href", `/api/v1/shared/${link.token}/files/hull.png`);
  const [file] = await Promise.all([visitor.waitForEvent("download"), download.click()]);
  const path = await file.path();
  expect(readFileSync(path).equals(COMFY_PNG)).toBe(true);

  // The guest response headers as the browser sees them.
  const documentResponse = traffic.responses.find(
    (r) => new URL(r.url()).pathname === `/s/${link.token}`,
  );
  expect(documentResponse?.headers()["x-robots-tag"]).toMatch(/noindex/);
  const fileResponse = traffic.responses.find(
    (r) => new URL(r.url()).pathname === `/api/v1/shared/${link.token}/files/hull.png`,
  );
  expect(fileResponse?.headers()["cache-control"]).toBe("private, no-cache");

  expectOnlyGuestApi(traffic.urls, baseURL, link.token);
  await expectTokenHidden(visitor, link.token);
});

test("guest: a .glb renders in the 3D viewer through the file route", async ({
  page,
  visitor,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const hull = await data.createHull("models", "Hull");
  const link = await createGuestLink(page.context(), hull.id);
  const traffic = recordTraffic(visitor);

  await visitor.goto(link.url);
  const stage = visitor.getByRole("application", { name: "3D view: Hull" });
  // The first 3D view of a run loads three.js and compiles shaders; with software WebGL on CI that exceeds 5 s.
  await expect(stage).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
  await expect(stage.locator("canvas")).toBeVisible();
  expect(traffic.urls.map((url) => new URL(url).pathname)).toContain(
    `/api/v1/shared/${link.token}/files/hull.glb`,
  );
  expectOnlyGuestApi(traffic.urls, baseURL, link.token);
  await expectTokenHidden(visitor, link.token);
});

test("guest: text loads its beginning by range, Markdown renders, a binary file and a zip show the file info", async ({
  page,
  visitor,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Docs");
  const big = await data.createFile("docs", "Log", {
    path: "log.txt",
    data: new Blob([`first line\n${"x".repeat(TEXT_LIMIT)}\n`], { type: "text/plain" }),
  });
  const readme = await data.createFile("docs", "Readme", {
    path: "README.md",
    data: new Blob(["# Welcome\n\nText with **emphasis**.\n"], { type: "text/markdown" }),
  });
  const binary = await data.createFile("docs", "Data", {
    path: "data.txt",
    data: new Blob([new Uint8Array([0x61, 0x00, 0x62, 0x0a])], { type: "text/plain" }),
  });
  const zip = await data.createFile("docs", "Package", {
    path: "package.zip",
    data: new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])], {
      type: "application/zip",
    }),
  });
  const traffic = recordTraffic(visitor);

  const log = await createGuestLink(page.context(), big.id);
  await visitor.goto(log.url);
  await expect(visitor.getByText("first line")).toBeVisible();
  await expect(visitor.getByText(/Only the first 1 MB of this/)).toBeVisible();
  const ranged = traffic.responses.find(
    (r) => new URL(r.url()).pathname === `/api/v1/shared/${log.token}/files/log.txt`,
  );
  expect(ranged?.status()).toBe(206);
  expect(ranged?.request().headers().range).toBe(`bytes=0-${TEXT_LIMIT - 1}`);
  expectOnlyGuestApi(traffic.urls, baseURL, log.token);

  const md = await createGuestLink(page.context(), readme.id);
  traffic.urls.length = 0;
  await visitor.goto(md.url);
  await expect(visitor.getByRole("heading", { name: "Welcome", level: 1 })).toBeVisible();
  expectOnlyGuestApi(traffic.urls, baseURL, md.token);

  for (const [asset, path] of [
    [binary, "data.txt"],
    [zip, "package.zip"],
  ] as const) {
    const link = await createGuestLink(page.context(), asset.id);
    traffic.urls.length = 0;
    await visitor.goto(link.url);
    await expect(visitor.getByRole("heading", { name: asset.name, level: 1 })).toBeVisible();
    await expect(visitor.getByText(path, { exact: true })).toBeVisible();
    const downloads = visitor.getByRole("link", { name: "Download" });
    await expect(downloads.first()).toBeVisible();
    for (const href of await downloads.evaluateAll((links) =>
      links.map((a) => a.getAttribute("href")),
    )) {
      expect(href).toBe(`/api/v1/shared/${link.token}/files/${path}`);
    }
    await expect(visitor.getByText(/comment|status/i)).toHaveCount(0);
    expectOnlyGuestApi(traffic.urls, baseURL, link.token);
    await expectTokenHidden(visitor, link.token);
  }
});

test("guest: a revoked, an expired and a made-up link show the same error page", async ({
  page,
  visitor,
  baseURL,
  server,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Ships");
  const asset = await data.createImage("ships", "Hull");
  const revoked = await createGuestLink(page.context(), asset.id);
  const expired = await createGuestLink(page.context(), asset.id);

  /** The error page: a title, a hint, no button, no link except the source code, no reason. */
  const errorPage = async () => {
    await expect(visitor.getByRole("heading", { name: INVALID, level: 1 })).toBeVisible();
    await expect(visitor.getByRole("button")).toHaveCount(0);
    await expect(visitor.getByRole("link")).toHaveText(["Source code"]);
    return visitor.locator("main").innerText();
  };

  // After revoking, the open page shows the error page on reload.
  await visitor.goto(revoked.url);
  await expect(visitor.getByRole("heading", { name: "Hull", level: 1 })).toBeVisible();
  await revokeGuestLink(page.context(), revoked.id);
  await visitor.reload();
  const afterRevoke = await errorPage();

  await visitor.goto(expired.url);
  await expect(visitor.getByRole("heading", { name: "Hull", level: 1 })).toBeVisible();
  expireGuestLink(server.dataDir, expired.id);
  await visitor.reload();
  expect(await errorPage()).toBe(afterRevoke);

  await visitor.goto("/s/not-a-valid-token");
  expect(await errorPage()).toBe(afterRevoke);
  expect(afterRevoke).not.toMatch(/revoked by|expired on|unknown/i);
  expect(await visitor.context().cookies()).toEqual([]);
});

test("guest: a signed-in person sees the same page, without frame, sidebar or redirect", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Ships");
  const asset = await data.createImage("ships", "Hull");
  const link = await createGuestLink(page.context(), asset.id);

  await page.goto(link.url);
  await expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeVisible();
  await expect(page.getByText("As of v1")).toBeVisible();
  await expect(page).toHaveURL(link.url);
  await expect(page.locator("#sidebar")).toHaveCount(0);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /menu|account/i })).toHaveCount(0);
});
