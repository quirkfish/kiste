import type { Locator, Page } from "@playwright/test";
import { createGuestLink, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, emulateSafeArea, expectPhoneFit } from "./helpers.ts";

// The guest page on the phone (F-110, ADR 0015): image, text, file info and the error page fit in portrait and
// landscape, with notch and home indicator (`env(safe-area-inset-*)`). Besides `expectPhoneFit`, content and download
// button lie inside the safe area. The link is created with the session; afterwards the same context, without cookies,
// is anonymous and keeps its viewport size and touch.

const PORTRAIT = { top: 47, bottom: 34 };
// In landscape a phone has notches at the sides and a narrow strip at the bottom.
const LANDSCAPE = { left: 47, right: 47, bottom: 21 };

/** The same sizes as `SIZES` in `phone.spec.ts`, plus 390 × 844. */
const SIZES = [
  { width: 390, height: 844, insets: PORTRAIT },
  { width: 360, height: 740, insets: PORTRAIT },
  { width: 430, height: 932, insets: PORTRAIT },
  { width: 844, height: 390, insets: LANDSCAPE },
  { width: 740, height: 360, insets: LANDSCAPE },
];

type Insets = { top?: number; right?: number; bottom?: number; left?: number };

/** `target` lies entirely inside the safe area; scrolls so that it is in view. */
async function expectInside(
  page: Page,
  where: string,
  target: Locator,
  size: { width: number; height: number },
  insets: Insets,
) {
  await target.scrollIntoViewIfNeeded();
  // Scroll to the very bottom in case the element is at the end: without the inset it would sit over the home indicator.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const scrolledBottom = await box(target);
  await page.evaluate(() => window.scrollTo(0, 0));
  const top = await box(target);
  expect.soft(top.x, `${where}: left inset`).toBeGreaterThanOrEqual(insets.left ?? 0);
  expect
    .soft(top.x + top.width, `${where}: right inset`)
    .toBeLessThanOrEqual(size.width - (insets.right ?? 0));
  if (top.y >= 0 && top.y < size.height) {
    expect.soft(top.y, `${where}: top inset`).toBeGreaterThanOrEqual(insets.top ?? 0);
  }
  if (scrolledBottom.y + scrolledBottom.height <= size.height) {
    expect
      .soft(scrolledBottom.y + scrolledBottom.height, `${where}: bottom inset`)
      .toBeLessThanOrEqual(size.height - (insets.bottom ?? 0));
  }
}

for (const { insets, ...size } of SIZES) {
  const where = `${size.width} × ${size.height}`;
  test.describe(`phone, ${where}`, () => {
    test.use({ viewport: size, hasTouch: true, isMobile: true });

    test("guest page with image, text and file info, and the error page fit the phone", async ({
      page,
      baseURL,
    }) => {
      await setupAdmin(page);
      const data = seed(baseURL);
      await data.createProject("Ships");
      const image = await data.createImage("ships", "Hull with a rather long name for a phone");
      const text = await data.createFile("ships", "Notes", {
        path: "notes.md",
        data: new Blob(["# Chapter\n\nA paragraph that is long enough to wrap on a phone.\n"], {
          type: "text/markdown",
        }),
      });
      const zip = await data.createFile("ships", "Package", {
        path: "package.zip",
        data: new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], { type: "application/zip" }),
      });
      const links = await Promise.all(
        [image, text, zip].map((asset) => createGuestLink(page.context(), asset.id)),
      );
      // From here on the same context is a guest.
      await page.context().clearCookies();
      await emulateSafeArea(page, insets);

      const pages = [
        { what: "image", asset: image, link: links[0] },
        { what: "text", asset: text, link: links[1] },
        { what: "file info", asset: zip, link: links[2] },
      ];
      for (const { what, asset, link } of pages) {
        await page.goto(link?.url ?? "");
        const heading = page.getByRole("heading", { name: asset.name, level: 1 });
        await expect(heading).toBeVisible();
        if (what === "image") await expect(page.locator("main img").first()).toBeVisible();
        if (what === "text") {
          await expect(page.getByRole("heading", { name: "Chapter", level: 1 })).toBeVisible();
        }
        if (what === "file info") await expect(page.getByText("package.zip")).toBeVisible();
        await expectPhoneFit(page, `${what}, ${where}`);
        await expectInside(page, `${what} heading, ${where}`, heading, size, insets);
        // The page's download link is the last one on the page (below the viewer).
        const download = page.getByRole("link", { name: "Download" }).last();
        await expectInside(page, `${what} download, ${where}`, download, size, insets);
        await expectInside(
          page,
          `${what} validity, ${where}`,
          page.getByText(/^Valid until /),
          size,
          insets,
        );
      }

      await page.goto("/s/not-a-valid-token");
      const invalid = page.getByRole("heading", { name: "This link is not valid (anymore)" });
      await expect(invalid).toBeVisible();
      await expectPhoneFit(page, `error page, ${where}`);
      await expectInside(page, `error heading, ${where}`, invalid, size, insets);
      await expectInside(
        page,
        `error hint, ${where}`,
        page.getByText(/^It has expired/),
        size,
        insets,
      );
      expect(await page.context().cookies()).toEqual([]);
    });
  });
}
