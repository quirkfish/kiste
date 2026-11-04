// Die eine Ansicht eines Kandidaten-Sets (ADR 0020, #294) gegen den echten Server: Nehmen, + Behalten, Passt und Keiner
// passt, jede Aktion 5 s zurückgehalten; Rückgängig, Neuladen und ein später Fehler; überholte Sets; die Seite des Sets.
import type { Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { heldNotice, hitRow } from "./helpers.ts";

const tile = (page: Page, n: number) => page.locator(`li[data-number="${n}"]`);
const label = (page: Page, n: number) => tile(page, n).getByRole("link").first();
/** Die Kachel, auf die die Tasten wirken. */
const highlighted = (page: Page) => page.locator('li[aria-current="true"]');
const grid = (page: Page) => page.getByRole("list", { name: "Candidates" });
/** Die Leiste unten mit Passt und Keiner passt. */
const bar = (page: Page) => page.getByRole("region", { name: "Decision" });
/** Karte eines Sets im Reiter „Candidate sets“ der Projektseite. */
const setCard = (page: Page, name: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name, level: 2, exact: true }) });
/** Länger als die 5 s Rückhalt, auch auf dem langsamen Runner. */
const SENT = { timeout: 20_000 };

/** Drückt `key` `times` Mal nacheinander. */
async function keys(page: Page, key: string, times = 1) {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
}

test("set page: keep #2 and take #3 with the keyboard; both wait 5 s with Undo, then the pick is a version of the target", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const { set } = await data.createCandidateSet("moon-base", "Anchor Run", 12);

  await page.goto("/p/moon-base/sets/anchor-run");
  await expect(page.getByRole("heading", { name: "Anchor Run", level: 1 })).toBeVisible();
  await expect(grid(page).getByRole("listitem")).toHaveCount(12);
  // Ab 7 Kacheln gibt es die Kachelgröße; ohne Favorit gibt es noch keine Wahl und kein Passt.
  await expect(page.getByRole("group", { name: "Tile size" })).toBeVisible();
  await expect(bar(page).getByText("No pick yet")).toBeVisible();
  await expect(bar(page).getByRole("button", { name: /^Looks good/ })).toHaveCount(0);
  await expect(tile(page, 2).getByText("anchor-run_2.png")).toBeVisible();
  await expect(highlighted(page)).toHaveAttribute("data-number", "1");

  // + Behalten mit `b` auf #2: Man bleibt im Set, die Kachel wartet, nach 5 s ist #2 ein eigenes Asset.
  await keys(page, "ArrowRight");
  await keys(page, "b");
  await expect(heldNotice(page)).toContainText("Kept: #2 · Anchor Run");
  await expect(heldNotice(page).getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Keeping …");
  await expect(page).toHaveURL(/\/sets\/anchor-run$/);
  await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SENT);
  await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Kept");
  await expect(
    tile(page, 2).getByRole("link", { name: "Kept as moon-base/anchor-run-2" }),
  ).toBeVisible();
  const kept = (await data.candidateSet(set.id)).candidates[1]?.promoted;
  expect(kept?.ref).toBe("moon-base/anchor-run-2");

  // Nehmen mit `n` auf #3: Es geht gleich weiter (hier in den Eingang, kein anderes Set wartet); der Server sieht 5 s nichts.
  await keys(page, "ArrowRight");
  await keys(page, "n");
  await expect(page).toHaveURL(/\/(\?.*)?$/);
  const taken = heldNotice(page).filter({ hasText: "Taken: #3" });
  await expect(taken).toHaveAttribute("data-state", "held");
  expect((await data.candidateSet(set.id)).decision).toBeNull();
  await expect(taken).toHaveAttribute("data-state", "done", SENT);
  const decided = await data.candidateSet(set.id);
  expect(decided).toMatchObject({ pick: 3, decision: { kind: "picked", pick: { number: 3 } } });
  // Das Ziel entstand mit der Wahl (Name des Sets); #3 ist seine aktuelle Version, ein Entwurf.
  const target = decided.target;
  expect(target).toMatchObject({ name: "Anchor Run", version: 1 });
  await expect(taken.getByRole("link", { name: "Open asset" })).toHaveAttribute(
    "href",
    `/p/${target?.ref.replace("/", "/a/")}?v=1`,
  );
  const [version] = await data.versions(target?.id ?? "");
  expect(version).toMatchObject({ status: "draft", provenance: { candidate: { number: 3 } } });

  // Zurück auf der Seite: das schlanke Band, „Picked“ führt zur Version im Ziel; die Aktionen bleiben.
  await page.goto("/p/moon-base/sets/anchor-run");
  await expect(page.getByRole("region", { name: "Decided" })).toContainText(
    "Decided: #3 picked · E2E Admin",
  );
  await expect(tile(page, 3).getByRole("link", { name: /^Picked: version 1 of/ })).toHaveAttribute(
    "href",
    `/p/${target?.ref.replace("/", "/a/")}?v=1`,
  );
  await expect(tile(page, 1).getByRole("button", { name: "Take candidate 1" })).toBeVisible();
  await expect(bar(page).getByRole("button", { name: /^Looks good/ })).toBeVisible();

  // `?` zeigt die Kürzel der Ansicht.
  await page.keyboard.press("Shift+?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.getByText("Take the candidate")).toBeVisible();
  await expect(help.getByText("Keep the candidate as its own asset")).toBeVisible();
  await expect(help.getByText("None fits …")).toBeVisible();
});

test("set page: Undo within 5 s leaves nothing on the server; a reload within 5 s sends the action", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createCandidateSet("moon-base", "Wing", 3);
  await comfy.setFavorite(set.id, 2);

  await page.goto("/p/moon-base/sets/wing");
  await bar(page)
    .getByRole("button", { name: /^Looks good/ })
    .click();
  await expect(heldNotice(page)).toContainText("Looks good: #2 · Wing");
  // Rückgängig führt zurück zum Set; auch nach den 5 s ist am Server nichts entschieden.
  await heldNotice(page).getByRole("button", { name: "Undo" }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing$/);
  await expect(heldNotice(page)).toHaveCount(0);
  await page.waitForTimeout(6000);
  expect((await data.candidateSet(set.id)).decision).toBeNull();

  // Nehmen und gleich neu laden: Die Anfrage geht beim Verlassen der Seite raus.
  await tile(page, 3).getByRole("button", { name: "Take candidate 3" }).click();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "held");
  await page.reload();
  await expect
    .poll(async () => (await data.candidateSet(set.id)).decision?.kind, { timeout: 5000 })
    .toBe("picked");
  const after = await data.candidateSet(set.id);
  expect(after.pick).toBe(3);
  // Abweichend vom Favoriten: Der Agent findet einen offenen Thread an der neuen Version.
  const threads = await data.commentsOf(after.target?.id ?? "");
  expect(threads.map((c) => [c.body, c.state])).toEqual([
    ["Gewählt: #3 statt deines Favoriten #2.", "open"],
  ]);
});

test("set page: a late failure (409 set_decided) stays with To the set and Try again with the same key", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createCandidateSet("moon-base", "Wing", 3);

  // Die erste Anfrage beantwortet der Test mit 409, als hätte jemand anderes inzwischen entschieden.
  const sent: string[] = [];
  await page.route(`**/api/v1/candidate-sets/${set.id}/decision`, async (route) => {
    sent.push(route.request().headers()["idempotency-key"] ?? "");
    if (sent.length > 1) return route.continue();
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "set_decided", message: "Schon entschieden" } }),
    });
  });
  await page.goto("/p/moon-base/sets/wing");
  await tile(page, 1).getByRole("button", { name: "Take candidate 1" }).click();
  const notice = heldNotice(page);
  await expect(notice).toHaveAttribute("data-state", "failed", SENT);
  await expect(notice).toContainText("Not saved: Taken: #1 · Wing");
  await expect(notice).toContainText("Someone else decided this set in the meantime.");
  await expect(notice.getByRole("link", { name: "To the set" })).toHaveAttribute(
    "href",
    "/p/moon-base/sets/wing",
  );
  // Der Hinweis bleibt stehen.
  await page.waitForTimeout(7000);
  await expect(notice).toHaveAttribute("data-state", "failed");

  await notice.getByRole("button", { name: "Try again" }).click();
  await expect(notice).toHaveAttribute("data-state", "done");
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  expect((await data.candidateSet(set.id)).decision).toMatchObject({ kind: "picked" });
});

test("set page: few candidates share the window with file names; Looks good on the agent's favorite goes to the next waiting set", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  // Von einem Agenten: Nur dann warten die Sets im Eingang, und der Sprung hat ein Ziel.
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createWideCandidateSet("moon-base", "Wing", 3);
  await comfy.setFavorite(set.id, 2);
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

  // Der Favorit des Agenten ist die Wahl; Passt ist ein Klick und führt zum nächsten wartenden Set.
  await expect(label(page, 2)).toHaveAttribute(
    "aria-label",
    "Candidate 2, Agent's favorite, Picked",
  );
  await expect(tile(page, 2).getByText("wing_2.png")).toBeVisible();
  await expect(tile(page, 2).getByRole("button")).toHaveCount(0);
  await expect(bar(page).getByText("Pick: #2")).toBeVisible();
  await bar(page)
    .getByRole("button", { name: /^Looks good/ })
    .click();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/hull$/);
  await expect(grid(page).getByRole("listitem")).toHaveCount(7);
  await expect(page.getByRole("group", { name: "Tile size" })).toBeVisible();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SENT);
  expect((await data.candidateSet(set.id)).decision).toMatchObject({
    kind: "picked",
    pick: { number: 2 },
    favorite: 2,
  });
});

test("superseded: a newer run with the same target replaces the older one in the inbox; the older stays reachable and decidable", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set: first } = await comfy.createCandidateSet("moon-base", "Wing, run 1", 2);
  const { target } = await comfy.setFavorite(first.id, 1);
  const created = await comfy.client.api.POST("/projects/{project}/candidate-sets", {
    params: { path: { project: "moon-base" } },
    body: { name: "Wing, run 2", target: target?.ref },
  });
  expect(created.response.status).toBe(201);
  await comfy.client.api.POST("/candidate-sets/{id}/candidates", {
    params: { path: { id: created.data?.id ?? "" } },
    body: {
      candidates: [
        {
          files: [
            {
              path: "wing.png",
              sha256: (await data.candidateSet(first.id)).candidates[0]?.files[0]?.sha256 ?? "",
              role: "main",
            },
          ],
        },
      ],
    },
  });

  await page.goto("/");
  const entries = page.getByRole("region", { name: "Entries" });
  await expect(entries.getByRole("link", { name: /^Wing, run 2/ })).toBeVisible();
  await expect(entries.getByRole("link", { name: /^Wing, run 1/ })).toHaveCount(0);

  // Über seine Seite bleibt der ältere Lauf erreichbar; eine Entscheidung dort macht seine Wahl zur aktuellen Version.
  await page.goto("/p/moon-base/sets/wing-run-1");
  await expect(label(page, 1)).toHaveAttribute(
    "aria-label",
    "Candidate 1, Agent's favorite, Picked",
  );
  await tile(page, 2).getByRole("button", { name: "Take candidate 2" }).click();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SENT);
  const decided = await data.candidateSet(first.id);
  expect(decided).toMatchObject({ pick: 2, target: { ref: target?.ref, version: 2 } });

  // Der verdrängte Favorit #1 liegt schon als Version 1 im Ziel; behalten lässt er sich trotzdem, als eigenes Asset.
  // (Nehmen führte schon zum nächsten wartenden Set, Lauf 2.)
  await page.goto("/p/moon-base/sets/wing-run-1");
  await expect(label(page, 1)).toHaveAttribute("aria-label", "Candidate 1, Agent's favorite");
  await tile(page, 1).getByRole("button", { name: "Keep candidate 1" }).click();
  await expect(heldNotice(page).filter({ hasText: "Kept: #1" })).toHaveAttribute(
    "data-state",
    "done",
    SENT,
  );
  const [displaced] = (await data.candidateSet(first.id)).candidates;
  expect(displaced?.targetVersion?.version).toBe(1);
  expect(displaced?.promoted?.ref).toMatch(/^moon-base\//);
  expect(displaced?.promoted?.ref).not.toBe(target?.ref);
});

test("set page: Keep makes a new asset in the asset list, the set is not; the library shows both, the old Finale URL leads to the set", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createImage("moon-base", "Hull");
  await data.createCandidateSet("moon-base", "Wing", 5);

  // Die Asset-Liste zeigt keine Sets; der Reiter „Candidate sets“ schon.
  await page.goto("/p/moon-base");
  await expect(hitRow(page, "Hull")).toBeVisible();
  await expect(hitRow(page, "Wing")).toBeHidden();
  const tabs = page.getByRole("navigation", { name: "Project views" });
  await tabs.getByRole("link", { name: "Candidate sets" }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets$/);
  const wing = setCard(page, "Wing");
  await expect(wing.getByText("5 candidates")).toBeVisible();
  await expect
    .poll(() =>
      wing
        .locator("img")
        .first()
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  await wing.getByRole("link", { name: "Wing", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Wing", level: 1 })).toBeVisible();

  // Einzelansicht per Klick, dort + Behalten: Man bleibt beim Kandidaten.
  await label(page, 3).click();
  await expect(page.getByRole("heading", { name: "Candidate 3 of 5" })).toBeVisible();
  await page.getByRole("button", { name: "Keep candidate 3" }).click();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SENT);
  await expect(page.getByRole("heading", { name: "Candidate 3 of 5" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Kept as moon-base/wing-3" })).toBeVisible();
  await heldNotice(page).getByRole("link", { name: "Open asset" }).click();
  await expect(page.getByRole("heading", { name: "wing_3", level: 1 })).toBeVisible();

  // In der Liste steht das neue Asset, das Set nicht; die Bibliothek zeigt beide.
  await page.goto("/p/moon-base");
  await expect(hitRow(page, "wing_3")).toBeVisible();
  await expect(hitRow(page, "Wing")).toBeHidden();
  await page.goto("/bibliothek?q=wing");
  await expect(hitRow(page, "wing_3")).toBeVisible();
  await expect(hitRow(page, "Wing").getByText("Candidate set")).toBeVisible();
  await expect(hitRow(page, "Wing").getByText(/favorited|open ·/)).toHaveCount(0);

  // Die Detailseite des Sets leitet zur Seite des Sets, das Finale auch.
  await page.goto("/p/moon-base/a/wing?v=2");
  await expect(page.getByRole("heading", { name: "Candidate 2 of 5" })).toBeVisible();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing\?c=2$/);
  await page.goto("/p/moon-base/sets/wing/finale?c=1,2");
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing$/);
  await expect(grid(page).getByRole("listitem")).toHaveCount(5);
});
