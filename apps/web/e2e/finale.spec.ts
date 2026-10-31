import { unwrap } from "@kiste/api";
import type { Locator, Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, decisionFlash } from "./helpers.ts";

/** Drückt `key` `times` Mal nacheinander. */
async function keys(page: Page, key: string, times = 1) {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
}

/** Geht mit Tab zum Element (höchstens `max` Mal): So steht fest, dass es sich mit der Tastatur erreichen lässt. */
async function tabTo(page: Page, target: Locator, max = 60) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("Mit Tab nicht zu erreichen");
}

const grid = (page: Page) => page.getByRole("list", { name: "Candidates" });
const card = (page: Page, n: number) => page.getByRole("article", { name: `Candidate ${n}` });
const decision = (page: Page) => page.getByRole("complementary", { name: "Decision" });
/** Wartet, bis das Bild in der Karte geladen ist: erst dann kennt die Bühne seine Größe, und ein Punkt lässt sich setzen. */
const loaded = (page: Page, n: number) =>
  expect
    .poll(() =>
      card(page, n)
        .locator("img")
        .first()
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);

/** Ein Set „Anker, Lauf 1“ mit sechs Kandidaten; 2, 4 und 5 sind Favoriten (mit der Tastatur markiert). */
async function reviewedSet(page: Page, baseURL: string, asAgent = false) {
  await setupAdmin(page);
  await seed(baseURL).createProject("Moon Base");
  // Mit `asAgent` legt ComfyUI das Set an: Nur dann gibt es jemanden, der den Ausgang im Feedback liest.
  const creator = asAgent ? await seedAsAgent(baseURL, "comfy-bot", "ComfyUI") : seed(baseURL);
  const { set } = await creator.createCandidateSet("moon-base", "Anker, Lauf 1", 6);
  await page.goto("/p/moon-base/sets/anker-lauf-1");
  await expect(grid(page).getByRole("listitem")).toHaveCount(6);
  await keys(page, "ArrowRight"); // 2
  await keys(page, "f");
  await keys(page, "ArrowRight", 2); // 4
  await keys(page, "f");
  await keys(page, "ArrowRight"); // 5
  await keys(page, "f");
  await expect(page.getByText("3 open · 3 favorited · 0 rejected")).toBeVisible();
  return { data: seed(baseURL), set, agent: creator.client };
}

test("finale: three favorites, compare, best, point, promote & improve with the keyboard only; the asset has an open thread", async ({
  page,
  baseURL,
}) => {
  // Sechs Bilder anlegen und über 40 Tasten drücken: auf dem NAS-Runner deutlich länger als hier.
  test.slow();
  const { data } = await reviewedSet(page, baseURL as string);

  // V öffnet das Finale mit den Favoriten; der Fokus liegt auf der Überschrift.
  await keys(page, "v");
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/anker-lauf-1\/finale\?c=2(,|%2C)4(,|%2C)5$/);
  const heading = page.getByRole("heading", { name: "Finale", level: 1 });
  await expect(heading).toBeFocused();
  for (const n of [2, 4, 5]) await expect(card(page, n)).toBeVisible();
  await expect(card(page, 4).getByText("seed 1004")).toBeVisible();
  await expect(decision(page).getByRole("button", { name: /Choose how to go on/ })).toBeDisabled();
  await loaded(page, 4);

  // Der Beste: Die Auswahlfelder sind eine Gruppe mit einem Halt für Tab (das erste); der Pfeil wählt das nächste.
  await tabTo(page, card(page, 2).getByRole("radio", { name: "Best" }));
  await keys(page, "ArrowRight");
  await expect(card(page, 4).getByRole("radio", { name: "Best" })).toBeChecked();

  // Ein Punkt: P startet das Werkzeug, Enter setzt ihn in der Mitte, der Editor nimmt den Text.
  await keys(page, "p");
  await keys(page, "Enter");
  const editor = page.getByRole("combobox", { name: "Text of point 1" });
  await expect(editor).toBeFocused();
  await page.keyboard.type("Heck breiter");
  await keys(page, "ControlOrMeta+Enter");
  const points = page.getByRole("region", { name: "Points on #4" });
  await expect(points.getByText("Heck breiter")).toBeVisible();
  await expect(points.getByText("x 0.50 · y 0.50")).toBeVisible();
  // Der Marker steht auf dem Bild des Besten.
  await expect(card(page, 4).getByRole("button", { name: /Point 1/ })).toBeVisible();

  // „Übernehmen & verbessern“ mit der Taste 2: Der Name ist „Anker“ (nicht „Anker, Lauf 1“) und im Feld markiert.
  await keys(page, "2");
  const name = decision(page).getByLabel("Name of the new asset");
  await expect(name).toHaveValue("Anker");
  await expect(name).toBeFocused();
  await expect(
    decision(page).getByRole("button", { name: /Promote & send 1 point/ }),
  ).toBeEnabled();
  await keys(page, "ControlOrMeta+Enter");

  // Kein anderes Set wartet: Es geht in den Eingang, der Hinweis führt zum Asset. Der Punkt hängt als offener Thread an
  // seiner ersten Version.
  await decisionFlash(page).getByRole("link", { name: "Open asset" }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/a\/anker$/);
  await expect(page.getByRole("heading", { name: "Anker", level: 1, exact: true })).toBeVisible();
  const [asset] = await data.search({ project: "moon-base" });
  expect(asset?.name).toBe("Anker");
  const comments = await data.comments(asset?.id ?? "");
  expect(comments).toHaveLength(1);
  expect(comments[0]).toMatchObject({
    body: "Heck breiter",
    version: 1,
    state: "open",
    anchor: { kind: "point", x: 0.5, y: 0.5 },
  });
  await expect(
    page.getByRole("region", { name: "Comments" }).getByText("Heck breiter"),
  ).toBeVisible();
  // Das Set zeigt die Übernahme.
  await page.goto("/p/moon-base/sets/anker-lauf-1");
  await expect(page.locator('li[data-number="4"]').getByRole("link")).toHaveAttribute(
    "aria-label",
    "Candidate 4, Favorite, Promoted",
  );
});

test("finale: a failing comment keeps the promotion, “Try again” repeats only that comment", async ({
  page,
  baseURL,
}) => {
  test.slow();
  const { data } = await reviewedSet(page, baseURL as string);
  await keys(page, "v");
  await loaded(page, 2);
  await card(page, 2).getByRole("radio", { name: "Best" }).check();
  await keys(page, "p");
  await keys(page, "Enter");
  await page.keyboard.type("Heck breiter");
  await keys(page, "ControlOrMeta+Enter");
  await expect(page.getByText("Heck breiter")).toBeVisible();

  // Der erste Kommentar scheitert (der Server antwortet 500), der zweite Anlauf geht durch.
  let failures = 1;
  await page.route("**/api/v1/assets/*/comments", async (route) => {
    if (route.request().method() === "POST" && failures-- > 0) {
      await route.fulfill({
        status: 500,
        json: { error: { code: "internal_error", message: "x" } },
      });
    } else {
      await route.continue();
    }
  });
  await keys(page, "2");
  await keys(page, "ControlOrMeta+Enter");
  const failure = decision(page).getByRole("alert");
  await expect(failure.getByText(/Promoted as moon-base\/anker v1/)).toBeVisible();
  await expect(failure.getByText("1 of 1 points could not be sent.")).toBeVisible();
  await expect(page).toHaveURL(/\/finale/);
  // Die Übernahme steht, der Thread fehlt noch.
  const [asset] = await data.search({ project: "moon-base" });
  expect(asset?.name).toBe("Anker");
  expect(await data.comments(asset?.id ?? "")).toHaveLength(0);

  await failure.getByRole("button", { name: "Try again" }).click();
  await expect(decisionFlash(page).getByRole("link", { name: "Open asset" })).toHaveAttribute(
    "href",
    "/p/moon-base/a/anker",
  );
  expect(await data.comments(asset?.id ?? "")).toHaveLength(1);
  expect(await data.search({ project: "moon-base" })).toHaveLength(1); // nicht zweimal übernommen
});

test("finale: a lost response to the comment does not create the thread twice", async ({
  page,
  baseURL,
}) => {
  test.slow();
  const { data } = await reviewedSet(page, baseURL as string);
  await keys(page, "v");
  await loaded(page, 2);
  await card(page, 2).getByRole("radio", { name: "Best" }).check();
  await keys(page, "p");
  await keys(page, "Enter");
  await page.keyboard.type("Heck breiter");
  await keys(page, "ControlOrMeta+Enter");

  // Der Server bekommt den Kommentar und legt ihn an, aber die Antwort kommt nie an (die Verbindung reißt ab).
  let lost = 1;
  await page.route("**/api/v1/assets/*/comments", async (route) => {
    if (route.request().method() === "POST" && lost-- > 0) {
      await route.fetch();
      await route.abort("connectionreset");
    } else {
      await route.continue();
    }
  });
  await keys(page, "2");
  await keys(page, "ControlOrMeta+Enter");
  const failure = decision(page).getByRole("alert");
  await expect(failure.getByText("1 of 1 points could not be sent.")).toBeVisible();
  const [asset] = await data.search({ project: "moon-base" });
  expect(await data.comments(asset?.id ?? "")).toHaveLength(1);

  await failure.getByRole("button", { name: "Try again" }).click();
  await expect(decisionFlash(page).getByRole("link", { name: "Open asset" })).toHaveAttribute(
    "href",
    "/p/moon-base/a/anker",
  );
  // Nachgesehen statt noch einmal angelegt: Es bleibt ein Thread.
  expect(await data.comments(asset?.id ?? "")).toHaveLength(1);
});

test("finale: none fits rejects every open candidate; reasons and note reach the agent; the set shows the decision and can withdraw it", async ({
  page,
  baseURL,
}) => {
  test.slow();
  const { data, set, agent } = await reviewedSet(page, baseURL as string, true);
  await keys(page, "v");
  await expect(page.getByRole("heading", { name: "Finale", level: 1 })).toBeFocused();

  await keys(page, "4");
  const reject = decision(page).getByRole("checkbox", { name: /Reject all 3 open candidates/ });
  await expect(reject).toBeChecked();
  await decision(page).getByRole("button", { name: "Proportions" }).click();
  await decision(page).getByRole("button", { name: "Level of detail" }).click();
  await decision(page)
    .getByLabel("Note for ComfyUI (optional)")
    .fill("Alle zu rund, weniger Rost.");
  await expect(decision(page).getByRole("region", { name: "ComfyUI reads" })).toContainText(
    "Run decision: none fits, by @e2e-admin",
  );
  // ⌘↵ fragt einmal nach; der Fokus liegt auf der Bestätigung.
  await keys(page, "ControlOrMeta+Enter");
  const confirm = page.getByRole("button", { name: "Yes, none fits" });
  await expect(confirm).toBeFocused();
  await keys(page, "Enter");

  // Der Hinweis führt zurück in den Kontaktabzug: Das Set zeigt den Ausgang, und alle offenen Kandidaten sind verworfen.
  await decisionFlash(page).getByRole("link", { name: "Back to the set" }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/anker-lauf-1$/);
  const band = page.getByRole("region", { name: "Decision on this run" });
  await expect(band.getByText("None fits")).toBeVisible();
  await expect(
    band.getByText("Basis: #2 #4 #5 · Reasons: Proportions, Level of detail"),
  ).toBeVisible();
  await expect(band.getByText("Alle zu rund, weniger Rost.")).toBeVisible();
  await expect(page.getByText("0 open · 3 favorited · 3 rejected")).toBeVisible();
  const detail = await data.candidateSet(set.id);
  expect(detail.candidates.map((c) => c.mark)).toEqual([
    "rejected",
    "favorite",
    "rejected",
    "favorite",
    "favorite",
    "rejected",
  ]);

  // Der Agent liest Gründe und Notiz im offenen Feedback (`kiste feedback`, `list_open_feedback`).
  const feedback = unwrap(await agent.api.GET("/feedback/open", { params: { query: {} } }));
  const group = feedback.items.find((g) => g.ref === "moon-base/anker-lauf-1");
  expect(group?.outcome).toMatchObject({
    kind: "none",
    reasons: ["proportions", "detail"],
    note: "Alle zu rund, weniger Rost.",
    basis: [2, 4, 5],
  });

  // Zurücknehmen: Der Punkt entfällt auch für den Agenten; die Markierungen bleiben.
  await band.getByRole("button", { name: "Withdraw" }).click();
  await expect(page.getByRole("region", { name: "Decision on this run" })).toBeHidden();
  await expect(page.getByText("0 open · 3 favorited · 3 rejected")).toBeVisible();
  expect((await data.candidateSet(set.id)).outcome).toBeNull();
});

test("finale: coupled zoom and crop in the real browser — zooming or dragging one image moves all of them", async ({
  page,
  baseURL,
}) => {
  test.slow();
  await reviewedSet(page, baseURL as string);
  await keys(page, "v");
  for (const n of [2, 4, 5]) await loaded(page, n);

  const stage = (n: number) =>
    page.getByRole("application", { name: `Image view: Candidate ${n}` });
  const image = (n: number) => card(page, n).locator("img").first();
  const widths = async () => Promise.all([2, 4, 5].map(async (n) => (await box(image(n))).width));
  const before = await widths();
  expect(before[0]).toBeGreaterThan(0);

  // Das Mausrad über einer Karte zoomt alle im selben Verhältnis.
  const rect = await box(stage(4));
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.wheel(0, -400);
  await expect
    .poll(async () => (await widths())[1] as number)
    .toBeGreaterThan((before[1] as number) * 1.5);
  const zoomed = await widths();
  const factors = zoomed.map((w, i) => w / (before[i] as number));
  expect(factors[0]).toBeCloseTo(factors[1] as number, 1);
  expect(factors[2]).toBeCloseTo(factors[1] as number, 1);

  // „Fit to window“ über den Karten passt alle wieder ein.
  await page.getByRole("button", { name: "Fit to window" }).click();
  await expect.poll(widths).toEqual(before);

  // Ohne Kopplung zoomt eine Karte nur sich.
  await page.getByRole("checkbox", { name: "Couple views" }).uncheck();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.wheel(0, -400);
  await expect
    .poll(async () => (await widths())[1] as number)
    .toBeGreaterThan((before[1] as number) * 1.5);
  const alone = await widths();
  expect(alone[0]).toBe(before[0]);
  expect(alone[2]).toBe(before[2]);
});
