import type { Page } from "@playwright/test";
import { createGuestLink, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

// Stored files are never a script, a stylesheet or a page of this origin (#21): `script-src 'self'` of the app shell
// would accept a same-origin script, so the file routes refuse such loads and never send a script or style type.

const SCRIPT = "window.__kisteStoredScript = true;";
const STYLE = "html { --kiste-stored-style: loaded; }";
const XSL = `<?xml version="1.0"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
  <xsl:template match="/"><html><body><a href="https://example.com">Sign in</a></body></html></xsl:template>
</xsl:stylesheet>`;

/** Adds `<script src>` and `<link rel=stylesheet>` for the two URLs to the page; resolves when both have settled. */
async function embed(page: Page, script: string, style: string) {
  return page.evaluate(
    async ({ script, style }) => {
      const settle = (el: HTMLScriptElement | HTMLLinkElement) =>
        new Promise<string>((resolve) => {
          el.onload = () => resolve("load");
          el.onerror = () => resolve("error");
        });
      const s = document.createElement("script");
      s.src = script;
      const l = document.createElement("link");
      l.rel = "stylesheet";
      l.href = style;
      const done = Promise.all([settle(s), settle(l)]);
      document.head.append(s, l);
      await done;
      return {
        ran: (window as unknown as Record<string, unknown>).__kisteStoredScript === true,
        styled: getComputedStyle(document.documentElement)
          .getPropertyValue("--kiste-stored-style")
          .trim(),
      };
    },
    { script, style },
  );
}

/** Clicks a link to `url` on the page and expects a download, not a rendered page. */
async function expectDownload(page: Page, url: string) {
  const download = page.waitForEvent("download");
  await page.evaluate((href) => {
    const a = document.createElement("a");
    a.href = href;
    document.body.append(a);
    a.click();
  }, url);
  expect((await download).suggestedFilename()).toMatch(/\.xsl$/);
}

test("an uploaded script or stylesheet does not load on the app shell; XSL downloads", async ({
  page,
  baseURL,
  visitor,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Files");
  const js = await data.createFile("files", "Script", {
    path: "app.js",
    data: new Blob([SCRIPT], { type: "text/javascript" }),
  });
  const css = await data.createFile("files", "Style", {
    path: "app.css",
    data: new Blob([STYLE], { type: "text/css" }),
  });
  const xsl = await data.createFile("files", "Sheet", {
    path: "page.xsl",
    data: new Blob([XSL], { type: "text/xsl" }),
  });

  // Session routes, on the signed-in app shell.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  expect(
    await embed(
      page,
      `/api/v1/assets/${js.id}/versions/1/files/app.js`,
      `/api/v1/assets/${css.id}/versions/1/files/app.css`,
    ),
  ).toEqual({ ran: false, styled: "" });
  await expectDownload(page, `/api/v1/assets/${xsl.id}/versions/1/files/page.xsl`);

  // Guest routes, on the guest page of an anonymous visitor.
  const jsLink = await createGuestLink(page.context(), js.id);
  const cssLink = await createGuestLink(page.context(), css.id);
  const xslLink = await createGuestLink(page.context(), xsl.id);
  await visitor.goto(jsLink.url);
  await expect(visitor.getByRole("heading", { name: "Script", level: 1 })).toBeVisible();
  expect(
    await embed(
      visitor,
      `/api/v1/shared/${jsLink.token}/files/app.js`,
      `/api/v1/shared/${cssLink.token}/files/app.css`,
    ),
  ).toEqual({ ran: false, styled: "" });
  await expectDownload(visitor, `/api/v1/shared/${xslLink.token}/files/page.xsl`);
});
