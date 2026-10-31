import type { Locator, Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { decisionFlash, hitRow } from "./helpers.ts";

const tile = (page: Page, n: number) => page.locator(`li[data-number="${n}"]`);
const label = (page: Page, n: number) => tile(page, n).getByRole("link");
/** Die Kachel, auf die die Tasten wirken. */
const highlighted = (page: Page) => page.locator('li[aria-current="true"]');
const grid = (page: Page) => page.getByRole("list", { name: "Candidates" });
/** Die Entscheidungsleiste unten; die Marke „n selected“ steht nur da, solange etwas gewählt ist. */
const decisionBar = (page: Page) => page.getByRole("region", { name: "Decision" });
/** Karte eines Sets im Reiter „Candidate sets“ der Projektseite. */
const setCard = (page: Page, name: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name, level: 2, exact: true }) });
/** Zeile eines Assets (oder Sets) in der Liste der Projektseite und der Bibliothek. */
const card = hitRow;
/** Die Schaltfläche tippen (auf dem Handy) oder anklicken. */
const press = (button: Locator, phone: boolean) => (phone ? button.tap() : button.click());

/** Drückt `key` `times` Mal nacheinander. */
async function keys(page: Page, key: string, times = 1) {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
}

test("contact sheet: review 41 candidates with the keyboard only, promote 3, marks survive a reload", async ({
  page,
  baseURL,
}) => {
  // 41 Bilder anlegen, ihre Thumbnails abwarten und über 150 Tasten drücken: auf dem NAS-Runner deutlich länger als hier.
  test.setTimeout(120_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const { set } = await data.createCandidateSet("moon-base", "Anchor Run", 41);

  await page.goto("/p/moon-base/sets/anchor-run");
  await expect(page.getByRole("heading", { name: "Anchor Run", level: 1 })).toBeVisible();
  await expect(grid(page).getByRole("listitem")).toHaveCount(41);
  await expect(page.getByText("41 open · 0 favorited · 0 rejected")).toBeVisible();
  await expect(highlighted(page)).toHaveAttribute("data-number", "1");
  // Die Thumbnails entstehen per Job; die Ansicht fragt nach, bis sie da sind (ohne Neuladen).
  await expect
    .poll(() =>
      tile(page, 41)
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);

  // Sichten: von der ersten bis zur letzten Kachel. Nichts wird mit der Maus angefasst; die Tasten gehen an die Seite.
  await keys(page, "ArrowRight"); // 2
  await keys(page, "f");
  await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Favorite");
  await keys(page, "ArrowRight", 11); // 13
  await keys(page, "f");
  await keys(page, "ArrowRight"); // 14
  await keys(page, "x");
  await expect(label(page, 14)).toHaveAttribute("aria-label", "Candidate 14, Rejected");
  await keys(page, "x"); // noch einmal: zurück
  await expect(label(page, 14)).toHaveAttribute("aria-label", "Candidate 14");
  await keys(page, "x");
  await keys(page, "ArrowRight", 27); // 41
  await keys(page, "f");
  await expect(highlighted(page)).toHaveAttribute("data-number", "41");
  await expect(page.getByText("37 open · 3 favorited · 1 rejected")).toBeVisible();

  // Enter öffnet die Einzelansicht mit Seed, Prompt und Kommentaren; die Bühne bekommt nicht von selbst den Fokus.
  await keys(page, "Enter");
  await expect(page.getByRole("heading", { name: "Candidate 41 of 41" })).toBeVisible();
  // Der Fokus liegt auf der Überschrift: Die Kachel, auf der er lag, ist mit dem Raster verschwunden.
  await expect(page.getByRole("heading", { name: "Candidate 41 of 41" })).toBeFocused();
  await expect(page).toHaveURL(/\?c=41$/);
  await expect(page.getByText("1041", { exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Metadata" })
      .getByText("Anchor Run variante 41", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Comments" })).toBeVisible();
  const stage = page.getByRole("application", { name: "Image view: Anchor Run" });
  await expect(stage).toBeVisible();
  await expect(stage).not.toBeFocused();
  await expect(page.getByRole("button", { name: "Favorite", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Blättern in der Einzelansicht, dann Esc zurück ins Raster auf die Kachel, die zuletzt zu sehen war.
  await keys(page, "ArrowLeft");
  await expect(page.getByRole("heading", { name: "Candidate 40 of 41" })).toBeVisible();
  await keys(page, "ArrowRight");
  await expect(page.getByRole("heading", { name: "Candidate 41 of 41" })).toBeVisible();
  await keys(page, "Escape");
  await expect(grid(page)).toBeVisible();
  await expect(highlighted(page)).toHaveAttribute("data-number", "41");
  await expect(label(page, 41)).toBeFocused();
  await expect(page).toHaveURL(/\/sets\/anchor-run$/);

  // Drei Favoriten auswählen (Leertaste), die Reihenfolge der Auswahl wird die der Versionen: 41, 13, 2.
  await keys(page, "Space");
  await keys(page, "ArrowLeft", 28); // 13
  await keys(page, "Space");
  await keys(page, "ArrowLeft", 11); // 2
  await keys(page, "Space");
  await expect(decisionBar(page).getByText("3 selected · #41 · #13 · #2")).toBeVisible();

  // Übernehmen: `p` öffnet den Dialog; der Name ist der des Sets (ohne Kandidatennummer) und hat gleich den Fokus, Enter schickt ab.
  await keys(page, "p");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Promote 3 candidates" })).toBeVisible();
  await expect(dialog.getByLabel("Name of the new asset")).toHaveValue("Anchor Run");
  await expect(dialog.getByLabel("Name of the new asset")).toBeFocused();
  await keys(page, "ControlOrMeta+a");
  await page.keyboard.type("Anchor Final");
  await keys(page, "Enter");
  await expect(dialog).toBeHidden();
  // Kein anderes Set wartet: Es geht in den Eingang; der Hinweis führt zum neuen Asset und zurück zum Set.
  await expect(page).toHaveURL(/\/(\?.*)?$/);
  const flash = decisionFlash(page);
  await expect(flash).toContainText("Promoted 3 candidates");
  await expect(flash.getByRole("link", { name: "Open asset" })).toHaveAttribute(
    "href",
    "/p/moon-base/a/anchor-final",
  );
  await flash.getByRole("link", { name: "Back to the set" }).click();
  await expect(grid(page).getByRole("listitem")).toHaveCount(41);
  for (const n of [2, 13, 41]) {
    await expect(label(page, n)).toHaveAttribute(
      "aria-label",
      `Candidate ${n}, Favorite, Promoted`,
    );
  }
  await expect(decisionBar(page).getByText(/ selected/)).toBeHidden();

  // Die Markierungen sind am Server: Nach dem Neuladen stehen sie wieder da.
  await expect
    .poll(async () => (await data.candidateSet(set.id, "favorite")).candidates.length)
    .toBe(3);
  await page.reload();
  await expect(grid(page).getByRole("listitem")).toHaveCount(41);
  await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Favorite, Promoted");
  await expect(label(page, 14)).toHaveAttribute("aria-label", "Candidate 14, Rejected");
  await expect(label(page, 13)).toHaveAttribute("aria-label", "Candidate 13, Favorite, Promoted");
  await expect(label(page, 3)).toHaveAttribute("aria-label", "Candidate 3");
  await expect(page.getByText("37 open · 3 favorited · 1 rejected · 3 promoted")).toBeVisible();

  // Das Ergebnis: ein Asset mit drei Versionen in der Reihenfolge der Auswahl; sie verweisen auf ihre Kandidaten.
  const [promoted] = await data.search({ project: "moon-base" });
  expect(promoted?.name).toBe("Anchor Final");
  const versions = await data.versions(promoted?.id ?? "");
  expect(
    versions.map((v) => (v.provenance.candidate as { number: number } | undefined)?.number),
  ).toEqual([41, 13, 2]);

  // `?` zeigt die Kürzel der Ansicht.
  await page.keyboard.press("Shift+?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.getByText("Mark as favorite (again: remove the mark)")).toBeVisible();
  await expect(help.getByText("Space", { exact: true })).toBeVisible();
});

test("contact sheet: marking the focused tile out of the Open filter moves the focus to the next tile", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createCandidateSet("moon-base", "Anchor Run", 6);

  await page.goto("/p/moon-base/sets/anchor-run?mark=none");
  await expect(grid(page).getByRole("listitem")).toHaveCount(6);
  await label(page, 1).focus();
  await keys(page, "f"); // 1 fällt aus dem Filter
  await expect(tile(page, 1)).toBeHidden();
  await expect(label(page, 2)).toBeFocused();
  await expect(highlighted(page)).toHaveAttribute("data-number", "2");
  await keys(page, "x");
  await expect(tile(page, 2)).toBeHidden();
  await expect(label(page, 3)).toBeFocused();
  // Die Tastatur macht dort weiter, wo der Fokus liegt.
  await keys(page, "ArrowRight");
  await expect(label(page, 4)).toBeFocused();
});

test("contact sheet: few candidates share the window, wide images stay whole, star and ✕ sit on the tile, a decision leads to the next set", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  // Von einem Agenten: Nur dann warten die Sets im Eingang, und der Sprung hat ein Ziel.
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createWideCandidateSet("moon-base", "Wing", 3);
  await comfy.createCandidateSet("moon-base", "Hull", 7);

  // Bis 6 Kacheln füllen sie die Breite; die Wahl der Größe entfällt.
  await page.goto("/p/moon-base/sets/wing");
  await expect(grid(page).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("group", { name: "Tile size" })).toBeHidden();
  const [first, third] = await Promise.all([
    tile(page, 1).boundingBox(),
    tile(page, 3).boundingBox(),
  ]);
  expect(third?.y).toBe(first?.y);
  expect(first?.width).toBeGreaterThan(256);

  // Das breite Bild ist ganz zu sehen: Es liegt im Rahmen der Kachel und wird eingepasst, nicht beschnitten.
  const image = tile(page, 1).locator("img");
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  expect(
    await image.evaluate((img) => {
      const own = img.getBoundingClientRect();
      const box = (img.parentElement as HTMLElement).getBoundingClientRect();
      return {
        fit: getComputedStyle(img).objectFit,
        inside: own.width <= box.width && own.height <= box.height,
      };
    }),
  ).toEqual({ fit: "contain", inside: true });

  // Stern und ✕ brauchen einen Klick; die Einzelansicht bleibt zu.
  const star = tile(page, 2).getByRole("button", { name: "Mark candidate 2 as favorite" });
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Favorite");
  await expect(page).toHaveURL(/\/sets\/wing$/);
  await tile(page, 3).getByRole("button", { name: "Reject candidate 3" }).click();
  await expect(label(page, 3)).toHaveAttribute("aria-label", "Candidate 3, Rejected");
  await expect
    .poll(async () => (await data.candidateSet(set.id, "favorite")).candidates.map((c) => c.number))
    .toEqual([2]);

  // Nach dem Übernehmen geht es zum nächsten offenen Set; ab 7 Kacheln gibt es die Wahl der Größe wieder.
  await tile(page, 2).getByRole("checkbox").check();
  await decisionBar(page).getByRole("button", { name: "Promote", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Promote", exact: true }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/hull$/);
  await expect(grid(page).getByRole("listitem")).toHaveCount(7);
  await expect(page.getByRole("group", { name: "Tile size" })).toBeVisible();
  const flash = decisionFlash(page);
  await expect(flash).toContainText("Promoted 1 candidate");
  await expect(flash.getByRole("link", { name: "Open asset" })).toHaveAttribute(
    "href",
    /\/p\/moon-base\/a\/wing/,
  );

  // Der Hinweis führt zurück zum Set, das die Übernahme zeigt.
  await flash.getByRole("link", { name: "Back to the set" }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing$/);
  await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Favorite, Promoted");
});

test("contact sheet: API set, favorite, promote — the new asset is in the asset list, the set is not", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createImage("moon-base", "Hull");
  await data.createCandidateSet("moon-base", "Wing", 5);

  // Die Asset-Liste zeigt keine Sets; der Reiter „Candidate sets“ schon.
  await page.goto("/p/moon-base");
  await expect(card(page, "Hull")).toBeVisible();
  await expect(card(page, "Wing")).toBeHidden();
  const tabs = page.getByRole("navigation", { name: "Project views" });
  await expect(tabs.getByRole("link", { name: "Assets" })).toHaveAttribute("aria-current", "page");
  // Auch mit Filtern in der Adresse bleibt der Reiter „Assets“ der aktive.
  await page.goto("/p/moon-base?q=hull&sort=name");
  await expect(card(page, "Hull")).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Assets" })).toHaveAttribute("aria-current", "page");
  await expect(tabs.getByRole("link", { name: "Candidate sets" })).not.toHaveAttribute(
    "aria-current",
    "page",
  );
  await tabs.getByRole("link", { name: "Candidate sets" }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets$/);
  const wing = setCard(page, "Wing");
  await expect(wing.getByText("5 candidates")).toBeVisible();
  // Die Vorschau zeigt die ersten Kandidaten, sobald ihre Thumbnails da sind (die Liste fragt nach).
  await expect
    .poll(() =>
      wing
        .locator("img")
        .first()
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect(wing.getByText("5 open · 0 favorited · 0 rejected")).toBeVisible();
  await wing.getByRole("link", { name: "Wing", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Wing", level: 1 })).toBeVisible();

  // Einzelansicht per Klick, Favorit per Schaltfläche, auswählen, übernehmen.
  await label(page, 3).click();
  await expect(page.getByRole("heading", { name: "Candidate 3 of 5" })).toBeVisible();
  await page.getByRole("button", { name: "Favorite", exact: true }).click();
  await expect(page.getByRole("button", { name: "Favorite", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByLabel("Select for promotion").check();
  await decisionBar(page).getByRole("button", { name: "Promote", exact: true }).click();
  await page.getByLabel("Name of the new asset").fill("Wing final");
  await page.getByRole("dialog").getByRole("button", { name: "Promote", exact: true }).click();
  await decisionFlash(page).getByRole("link", { name: "Open asset" }).click();
  await expect(page.getByRole("heading", { name: "Wing final", level: 1 })).toBeVisible();
  await expect(page.getByText("Version 1", { exact: true }).first()).toBeVisible();

  // In der Liste steht das neue Asset (ein Bild, dessen Thumbnail aus dem Kandidaten stammt), das Set nicht.
  await page.goto("/p/moon-base");
  await expect(card(page, "Wing final")).toBeVisible();
  await expect(card(page, "Hull")).toBeVisible();
  await expect(card(page, "Wing")).toBeHidden();
  // Die Bibliothek zeigt Assets und Sets in einer Liste; die Facette „Kind“ grenzt auf die Sets ein.
  await page.goto("/bibliothek?q=wing");
  await expect(card(page, "Wing final")).toBeVisible();
  await expect(card(page, "Wing")).toBeVisible();
  await expect(card(page, "Wing").getByText("Candidate set")).toBeVisible();
  // Der Fortschritt kommt vom Set (Kandidat 3 ist Favorit und übernommen).
  await expect(
    card(page, "Wing").getByText("4 open · 1 favorited · 0 rejected · 1 promoted"),
  ).toBeVisible();
  await page.getByLabel("Kind").selectOption("candidate_set");
  await expect(page).toHaveURL(/kind=candidate_set/);
  await expect(card(page, "Wing final")).toBeHidden();
  await expect(card(page, "Wing")).toBeVisible();
  await card(page, "Wing").getByRole("link", { name: "Wing", exact: true }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing$/);
  await expect(label(page, 3)).toHaveAttribute("aria-label", "Candidate 3, Favorite, Promoted");
  // Die Detailseite des Sets leitet zum Kontaktabzug.
  await page.goto("/p/moon-base/a/wing?v=2");
  await expect(page.getByRole("heading", { name: "Candidate 2 of 5" })).toBeVisible();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing\?c=2$/);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("contact sheet: review and mark with taps at 375 px, two columns, nothing overflows", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Moon Base");
    const { set } = await data.createCandidateSet("moon-base", "Anchor Run", 6);
    const overflows = () =>
      page.evaluate(() => {
        const main = document.querySelector("main");
        return !main || main.scrollWidth > main.clientWidth;
      });

    await page.goto("/p/moon-base/sets/anchor-run");
    await expect(grid(page).getByRole("listitem")).toHaveCount(6);
    expect(await overflows()).toBe(false);
    // Zwei Spalten; die Wahl der Kachelgröße gibt es hier nicht.
    const [first, second, third] = await Promise.all(
      [1, 2, 3].map((n) => tile(page, n).boundingBox()),
    );
    expect(first && second && third).toBeTruthy();
    if (first && second && third) {
      expect(second.y).toBe(first.y);
      expect(second.x).toBeGreaterThan(first.x);
      expect(third.y).toBeGreaterThan(first.y);
      expect(third.x).toBe(first.x);
      expect(second.x + second.width).toBeLessThanOrEqual(375);
    }
    await expect(page.getByRole("group", { name: "Tile size" })).toBeHidden();

    // Antippen öffnet die Einzelansicht; Favorit und Verwerfen sind große Schaltflächen, ohne Scrollen erreichbar.
    await label(page, 2).tap();
    await expect(page.getByRole("heading", { name: "Candidate 2 of 6" })).toBeVisible();
    const favorite = page.getByRole("button", { name: "Favorite", exact: true });
    const reject = page.getByRole("button", { name: "Reject" });
    for (const button of [favorite, reject]) {
      const rect = await button.boundingBox();
      expect(
        rect && rect.height >= 40 && rect.y + rect.height <= 812 && rect.x + rect.width <= 375,
      ).toBe(true);
    }
    expect(await overflows()).toBe(false);
    await favorite.tap();
    await expect(favorite).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () =>
        (await data.candidateSet(set.id, "favorite")).candidates.map((c) => c.number),
      )
      .toEqual([2]);

    // Weiter zum nächsten Kandidaten und verwerfen; das Bild steht über dem Rest.
    await page.getByRole("link", { name: "Next candidate" }).tap();
    await expect(page.getByRole("heading", { name: "Candidate 3 of 6" })).toBeVisible();
    await reject.tap();
    await expect(reject).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () =>
        (await data.candidateSet(set.id, "rejected")).candidates.map((c) => c.number),
      )
      .toEqual([3]);
    const [stage, comments] = await Promise.all([
      page.getByRole("application", { name: "Image view: Anchor Run" }).boundingBox(),
      page.getByRole("region", { name: "Comments" }).boundingBox(),
    ]);
    expect(stage && comments && stage.y < comments.y).toBe(true);
    expect(await overflows()).toBe(false);

    // Zurück ins Raster: Die Markierungen sind zu sehen, auch nach dem Neuladen.
    await page.getByRole("button", { name: "Back to overview" }).tap();
    await expect(grid(page)).toBeVisible();
    await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Favorite");
    await expect(label(page, 3)).toHaveAttribute("aria-label", "Candidate 3, Rejected");
    await page.reload();
    await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Favorite");
    await expect(label(page, 3)).toHaveAttribute("aria-label", "Candidate 3, Rejected");

    // Auswählen per Tipp auf das Kästchen: Die Leiste klebt am unteren Rand, der Dialog passt auf den Bildschirm.
    await tile(page, 2).getByRole("checkbox").tap();
    const bar = decisionBar(page);
    await expect(bar.getByText("1 selected · #2")).toBeVisible();
    const barRect = await bar.boundingBox();
    expect(
      barRect &&
        barRect.y + barRect.height <= 812 &&
        barRect.x >= 0 &&
        barRect.x + barRect.width <= 375,
    ).toBe(true);
    await press(bar.getByRole("button", { name: "Promote", exact: true }), true);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Promote 1 candidate" })).toBeVisible();
    const dialogRect = await dialog.boundingBox();
    expect(dialogRect && dialogRect.x >= 0 && dialogRect.x + dialogRect.width <= 375).toBe(true);
    await dialog.getByRole("button", { name: "Promote", exact: true }).tap();
    // Es geht in den Eingang; der Hinweis passt auf den Bildschirm und führt zurück.
    const flash = decisionFlash(page);
    await expect(flash).toContainText("Promoted 1 candidate");
    expect(await overflows()).toBe(false);
    await flash.getByRole("link", { name: "Back to the set" }).tap();
    await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Favorite, Promoted");
    expect(await overflows()).toBe(false);
  });
});
