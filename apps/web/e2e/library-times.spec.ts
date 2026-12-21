import type { Locator, Page } from "@playwright/test";
import { seed, setTimes, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, expectPhoneFit, hitRow } from "./helpers.ts";

// Monday, 21 December 2026, 16:00 in Berlin; the browser's clock stands still there.
const NOW = new Date("2026-12-21T16:00:00+01:00");
const local = (time: string) => new Date(`2026-12-${time.replace(" ", "T")}:00+01:00`);
test.use({ timezoneId: "Europe/Berlin", locale: "de-DE" });

/** The heading of a group with its bar. */
const group = (page: Page, name: string) =>
  page.locator("main [data-time-group]").filter({ has: page.getByRole("heading", { name }) });
const groupNames = (page: Page) => page.locator("main [data-time-group] h2").allInnerTexts();

/** `n` images "Hull 01" … created every 20 minutes backwards from `from`; two pages of the library from 49 on. */
async function seedHulls(url: string, dataDir: string, n: number, from: Date) {
  const data = seed(url);
  await data.createProject("Moonbase");
  const assets = [];
  for (let i = 1; i <= n; i++) {
    assets.push(await data.createImage("moonbase", `Hull ${String(i).padStart(2, "0")}`));
  }
  setTimes(
    dataDir,
    assets.map((asset, i) => ({
      id: asset.id,
      created: new Date(from.getTime() - i * 20 * 60_000),
    })),
  );
  return assets;
}

/** Nothing of the text is cut off, neither by its own box nor by the tile. */
async function expectWhole(time: Locator, tile: Locator) {
  await expect(time).toBeVisible();
  expect(await time.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  const [inner, outer] = [await box(time), await box(tile)];
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
}

/** The focused hit lies completely between the sticky heading and the lower edge. */
async function expectClear(page: Page, name: string) {
  const hit = hitRow(page, name);
  await expect(hit.locator("a[data-hit-name]")).toBeFocused();
  await expect
    .poll(() =>
      hit.evaluate((el) => {
        const { top, bottom } = el.getBoundingClientRect();
        // The heading that covers the top edge of the hit, if one does.
        const covered = [...document.querySelectorAll("main [data-time-group]")].some((heading) => {
          const bar = heading.getBoundingClientRect();
          return bar.top <= top && bar.bottom > top + 1;
        });
        return !covered && bottom <= window.innerHeight;
      }),
    )
    .toBe(true);
}

test("tiles show when they were uploaded, in groups with sticky headings; j and k cross a group and a page", async ({
  page,
  server,
}) => {
  test.slow();
  await setupAdmin(page);
  // 60 images from today 15:00 back to yesterday 19:20.
  await seedHulls(server.url, server.dataDir, 60, local("21 15:00"));
  await page.clock.setFixedTime(NOW);
  await page.goto("/library");

  await expect(hitRow(page, "Hull 01").locator("time")).toHaveText("Angelegt: heute 15:00");
  await expect(hitRow(page, "Hull 01").locator("time")).toHaveAttribute("title", /21\.12\.2026/);
  await expectWhole(hitRow(page, "Hull 01").locator("time"), hitRow(page, "Hull 01"));
  // 15:00 to 12:00 are 10 images, until 5:00 another 21.
  await expect(group(page, "Heute Nachmittag")).toContainText("10 Treffer");
  await expect(group(page, "Heute Vormittag")).toContainText("21 Treffer");

  // From the last tile of a group to the first of the next one and back; focus and view follow.
  await hitRow(page, "Hull 10").locator("a[data-hit-name]").focus();
  await page.keyboard.press("j");
  await expectClear(page, "Hull 11");
  await expect(hitRow(page, "Hull 11")).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("k");
  await expectClear(page, "Hull 10");

  // Down across the page boundary (48 per page), then up again: the heading never covers the focused tile.
  for (let i = 11; i <= 60; i++) {
    await page.keyboard.press("j");
    await expect(hitRow(page, `Hull ${i}`).locator("a[data-hit-name]")).toBeFocused();
  }
  await expectClear(page, "Hull 60");
  // All pages are there: the last group has its number too (yesterday evening from 23:40 to 19:20).
  expect(await groupNames(page)).toEqual([
    "Heute Nachmittag",
    "Heute Vormittag",
    "Heute früh vor 5 Uhr",
    "Gestern Abend",
  ]);
  await expect(group(page, "Gestern Abend")).toContainText("14 Treffer");
  for (let i = 59; i >= 30; i--) {
    await page.keyboard.press("k");
    if (i % 5 === 0) await expectClear(page, `Hull ${i}`);
  }

  // The heading of the group in view sticks to the top of the surface.
  const heading = await box(group(page, "Heute Vormittag"));
  const surface = await box(page.locator("main"));
  expect(Math.abs(heading.y - surface.y)).toBeLessThanOrEqual(2);

  // Selection and preview work on the hit under the cursor, whatever group it is in.
  await page.keyboard.press("x");
  await expect(page.getByRole("region", { name: "Auswahl" })).toContainText("Hull 30");
  await page.keyboard.press("Space");
  await expect(page.locator("[data-quick-look]")).toContainText("Hull 30");
});

test("the last group has no number while more pages follow", async ({ page, server }) => {
  test.slow();
  await setupAdmin(page);
  // One group across the page boundary: 50 images within the afternoon.
  const assets = await seedHulls(server.url, server.dataDir, 50, local("21 15:00"));
  setTimes(
    server.dataDir,
    assets.map(({ id }, i) => ({
      id,
      created: new Date(local("21 15:00").getTime() - i * 60_000),
    })),
  );
  await page.clock.setFixedTime(NOW);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/v1\/search\?.*cursor=/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/library");
  await expect(hitRow(page, "Hull 48")).toBeAttached();
  await expect(group(page, "Heute Nachmittag")).not.toContainText("Treffer");
  await page.locator("main").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  release();
  await expect(hitRow(page, "Hull 50")).toBeAttached();
  await expect(group(page, "Heute Nachmittag")).toContainText("50 Treffer");
});

test("the time follows the sort order, in tiles, list and sets; other orders have no groups", async ({
  page,
  server,
}) => {
  const data = seed(server.url);
  await data.createProject("Moonbase");
  const old = await data.createImage("moonbase", "Old");
  const fresh = await data.createImage("moonbase", "Fresh");
  const { set } = await data.createCandidateSet("moonbase", "Run", 2);
  setTimes(server.dataDir, [
    {
      id: old.id,
      created: local("03 10:00"),
      version: local("21 09:05"),
      updated: local("20 08:00"),
    },
    { id: fresh.id, created: local("19 18:03"), updated: local("21 01:30") },
    {
      id: set.id,
      created: local("18 11:00"),
      version: local("20 13:00"),
      updated: local("20 21:00"),
    },
  ]);
  await setupAdmin(page);
  await page.clock.setFixedTime(NOW);
  const times = async () => {
    const texts = await page.locator("main [data-hit-id] time").allInnerTexts();
    return texts.map((text) => text.replace(/\s+/g, " "));
  };

  await page.goto("/library");
  await expect(hitRow(page, "Fresh")).toBeVisible();
  expect(await times()).toEqual([
    "Angelegt: Samstag 18:03",
    "Angelegt: Freitag 11:00",
    "Angelegt: 3. Dez., 10:00",
  ]);
  expect(await groupNames(page)).toEqual([
    "Samstag, 19. Dezember",
    "Freitag, 18. Dezember",
    "Donnerstag, 3. Dezember",
  ]);

  await page.goto("/library?sort=version");
  await expect
    .poll(times)
    .toEqual([
      "Aktuelle Version: heute 09:05",
      "Neuester Kandidat: gestern 13:00",
      "Aktuelle Version: Samstag 18:03",
    ]);

  await page.goto("/library?sort=updated&view=list");
  await expect
    .poll(times)
    .toEqual([
      "Letzte Aktivität: heute 01:30",
      "Letzte Aktivität: gestern 21:00",
      "Letzte Aktivität: gestern 08:00",
    ]);
  await expect(page.getByRole("columnheader", { name: "Letzte Aktivität" })).toBeVisible();
  expect(await groupNames(page)).toEqual([
    "Heute früh vor 5 Uhr",
    "Gestern Abend",
    "Gestern Vormittag",
  ]);

  await page.goto("/library?sort=name");
  await expect(hitRow(page, "Fresh").locator("time")).toHaveText("Angelegt: Samstag 18:03");
  expect(await groupNames(page)).toEqual([]);
});

test("phone: times stay whole in tiles and in the cast, headings and selection bar keep apart", async ({
  page,
  server,
}) => {
  await setupAdmin(page);
  await page.setViewportSize({ width: 360, height: 740 });
  const hulls = await seedHulls(server.url, server.dataDir, 14, local("21 15:00"));
  // The longest form: a date with its year.
  setTimes(server.dataDir, [
    { id: hulls[13]?.id ?? "", created: new Date("2025-09-23T22:38:00+02:00") },
  ]);
  await page.clock.setFixedTime(NOW);
  await page.goto("/library");
  const last = hitRow(page, "Hull 14");
  await expect(last.locator("time")).toHaveText("Angelegt: 23. Sept. 2025, 22:38");
  await expectWhole(last.locator("time"), last);
  await expectPhoneFit(page, "library with groups");

  await hitRow(page, "Hull 01").getByRole("checkbox").check();
  await page.locator("main").evaluate((el) => el.scrollTo(0, 500));
  const stuck = await box(group(page, "Heute Nachmittag"));
  const surface = await box(page.locator("main"));
  expect(Math.abs(stuck.y - surface.y)).toBeLessThanOrEqual(2);
  // Where a heading and the bar meet, the bar is on top.
  const bar = page.getByRole("region", { name: "Auswahl" });
  const next = group(page, "Heute Vormittag");
  await page.locator("main").evaluate((el) => el.scrollTo(0, 0));
  const { y } = await box(next);
  const barBox = await box(bar);
  await page.locator("main").evaluate((el, by) => el.scrollBy(0, by), y - barBox.y - 10);
  const onTop = await page.evaluate(
    ([x, at]) => document.elementFromPoint(x ?? 0, at ?? 0)?.closest("section")?.ariaLabel,
    [30, barBox.y + 20],
  );
  expect(onTop).toBe("Auswahl");

  await page.goto("/p/moonbase");
  const tile = page.locator('main [data-cast-row="Hull 14"]');
  await expect(tile.locator("time")).toContainText("23. Sept. 2025, 22:38");
  await expectWhole(tile.locator("time"), tile);
});
