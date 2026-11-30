// Die eine Ansicht eines Kandidaten-Sets (ADR 0020, #294, ADR 0021) gegen den echten Server: Nehmen, + Behalten, Passt
// und Keiner passt, jede Aktion 5 s zurückgehalten; Rückgängig, Neuladen und ein später Fehler; Passt und Nehmen an einer
// verdrängten Wahl; Nehmen in einem Rohmaterial-Set; überholte Sets; die Läufe auf der Seite eines Assets; die Seite des
// Sets.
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
  await expect(page.getByRole("radiogroup", { name: "Tile size" })).toBeVisible();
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

  // Nehmen mit `n` auf #3: Man bleibt auf der Seite des Sets (ADR 0021); der Server sieht 5 s nichts.
  await keys(page, "ArrowRight");
  await keys(page, "n");
  const taken = heldNotice(page).filter({ hasText: "Taken: #3" });
  await expect(taken).toHaveAttribute("data-state", "held");
  expect((await data.candidateSet(set.id)).decision).toBeNull();
  await expect(taken).toHaveAttribute("data-state", "done", SENT);
  const decided = await data.candidateSet(set.id);
  expect(decided).toMatchObject({ pick: 3, decision: { kind: "picked", pick: { number: 3 } } });
  // Das Ziel entstand mit der Wahl (Name des Sets); #3 ist seine aktuelle Version und freigegeben (ADR 0025).
  const target = decided.target;
  expect(target).toMatchObject({ name: "Anchor Run", version: 1 });
  await expect(taken.getByRole("link", { name: "Open asset" })).toHaveAttribute(
    "href",
    `/p/${target?.ref.replace("/", "/a/")}?v=1`,
  );
  const [version] = await data.versions(target?.id ?? "");
  expect(version).toMatchObject({ status: "approved", provenance: { candidate: { number: 3 } } });

  // Noch auf der Seite: das schlanke Band, „Picked“ führt zur Version im Ziel; die Aktionen bleiben.
  await expect(page).toHaveURL(/\/sets\/anchor-run$/);
  await expect(page.getByRole("region", { name: "Decided" })).toContainText(
    "Decided: #3 picked · E2E Admin",
  );
  await expect(label(page, 3)).toHaveAttribute("aria-label", "Candidate 3, Picked");
  await expect(tile(page, 3).getByRole("link", { name: /^Picked: version 1 of/ })).toHaveAttribute(
    "href",
    `/p/${target?.ref.replace("/", "/a/")}?v=1`,
  );
  await expect(tile(page, 1).getByRole("button", { name: "Take candidate 1" })).toBeVisible();
  await expect(bar(page).getByRole("button", { name: /^Looks good/ })).toBeVisible();

  // `?` zeigt die Kürzel der Ansicht; sie gelten der hervorgehobenen Kachel. Nach Nehmen steht sie noch auf der Wahl #3,
  // an der es weder Nehmen noch Behalten gibt: zurück auf #1.
  await keys(page, "ArrowLeft", 2);
  await expect(highlighted(page)).toHaveAttribute("data-number", "1");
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
  // Abweichend vom Favoriten: Der Agent findet einen offenen Thread an Kandidat 3 des Sets (ADR 0021), nicht am Ziel.
  const threads = await data.commentsOf(set.id);
  expect(threads.map((c) => [c.body, c.state, c.version])).toEqual([
    ["Gewählt: #3 statt deines Favoriten #2.", "open", 3],
  ]);
  expect(await data.commentsOf(after.target?.id ?? "")).toEqual([]);
});

test("set page: after a newer upload to the target, Looks good keeps it current; Take on the pushed-aside pick makes the pick current again", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createCandidateSet("moon-base", "Wing", 3);
  await comfy.setFavorite(set.id, 2);
  // Der Favorit #2 ist v1 des Ziels; danach lädt der Agent v2 hoch, die damit die aktuelle ist.
  const target = (await data.candidateSet(set.id)).target;
  expect(target).toMatchObject({ version: 1, currentVersion: 1 });
  await comfy.addImageVersion(target?.id ?? "", "wing-cut.png", "Zugeschnitten");
  expect((await data.candidateSet(set.id)).target).toMatchObject({
    version: 1,
    currentVersion: 2,
  });

  // Die verdrängte Wahl trägt Nehmen, vor einer Entscheidung aber nicht „Picked“ (ADR 0021); Passt bestätigt sie nur.
  await page.goto("/p/moon-base/sets/wing");
  await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Agent's favorite");
  await expect(tile(page, 2).getByRole("button", { name: "Take candidate 2" })).toBeVisible();
  await expect(tile(page, 2).getByRole("button", { name: "Keep candidate 2" })).toHaveCount(0);
  await bar(page)
    .getByRole("button", { name: /^Looks good/ })
    .click();
  await expect(heldNotice(page).filter({ hasText: "Looks good: #2" })).toHaveAttribute(
    "data-state",
    "done",
    SENT,
  );
  const passed = await data.candidateSet(set.id);
  expect(passed).toMatchObject({
    pick: 2,
    decision: { kind: "picked", pick: { number: 2, version: 1 } },
    target: { version: 1, currentVersion: 2 },
  });

  // Man bleibt auf der Seite, das Band zeigt die Entscheidung. Nehmen an der Wahl holt v1 zurück, ohne eine Kopie
  // anzulegen.
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing$/);
  await expect(page.getByRole("region", { name: "Decided" })).toContainText("Decided: #2 picked");
  await expect(label(page, 2)).toHaveAttribute(
    "aria-label",
    "Candidate 2, Agent's favorite, Picked",
  );
  await tile(page, 2).getByRole("button", { name: "Take candidate 2" }).click();
  await expect(heldNotice(page).filter({ hasText: "Taken: #2" })).toHaveAttribute(
    "data-state",
    "done",
    SENT,
  );
  expect((await data.candidateSet(set.id)).target).toMatchObject({
    version: 1,
    currentVersion: 1,
  });
  expect((await data.versions(target?.id ?? "")).map((v) => v.number)).toEqual([1, 2]);
  // Der Favorit ist die Wahl: kein Thread für den Agenten.
  expect(await data.commentsOf(set.id)).toEqual([]);

  // Jetzt ist die Wahl wieder aktuell: An ihr gibt es kein Nehmen mehr.
  await page.goto("/p/moon-base/sets/wing");
  await expect(label(page, 2)).toHaveAttribute(
    "aria-label",
    "Candidate 2, Agent's favorite, Picked",
  );
  await expect(tile(page, 1).getByRole("button", { name: "Take candidate 1" })).toBeVisible();
  await expect(tile(page, 2).getByRole("button")).toHaveCount(0);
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

test("set page: few candidates share the window with file names; Looks good on the agent's favorite stays on the set page", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  // Von einem Agenten: Nur dann ist ein Set ohne Favorit eine Frage. Auf der Seite eines Sets führt eine Entscheidung
  // trotzdem nicht dorthin (ADR 0021).
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createWideCandidateSet("moon-base", "Wing", 3);
  await comfy.setFavorite(set.id, 2);
  await comfy.createCandidateSet("moon-base", "Hull", 7);

  // Bis 6 Kacheln füllen sie die Breite; die Wahl der Größe entfällt.
  await page.goto("/p/moon-base/sets/wing");
  await expect(grid(page).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("radiogroup", { name: "Tile size" })).toBeHidden();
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

  // Der Favorit des Agenten ist die Wahl, „Picked“ heißt er erst nach einer Entscheidung; sein Abzeichen führt zu seiner
  // Version im Ziel. Passt ist ein Klick, und man bleibt auf der Seite.
  await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Agent's favorite");
  await expect(
    tile(page, 2).getByRole("link", { name: /^Agent's favorite: version 1 of/ }),
  ).toBeVisible();
  await expect(tile(page, 2).getByText("wing_2.png")).toBeVisible();
  await expect(tile(page, 2).getByRole("button")).toHaveCount(0);
  await expect(bar(page).getByText("Pick: #2")).toBeVisible();
  await bar(page)
    .getByRole("button", { name: /^Looks good/ })
    .click();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SENT);
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing$/);
  await expect(page.getByRole("region", { name: "Decided" })).toContainText("Decided: #2 picked");
  await expect(label(page, 2)).toHaveAttribute(
    "aria-label",
    "Candidate 2, Agent's favorite, Picked",
  );
  await expect(tile(page, 2).getByRole("link", { name: /^Picked: version 1 of/ })).toBeVisible();
  expect((await data.candidateSet(set.id)).decision).toMatchObject({
    kind: "picked",
    pick: { number: 2 },
    favorite: 2,
  });
});

test("raw-material set: the header says so; Take on an unbuilt candidate leaves the target as it is, says so, and asks the agent to build it", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  // Der Agent hat aus Aufnahme #1 das Asset „Thirst“ gebaut (v1), meldet es mit set_built und macht #1 zum Favoriten.
  const target = await comfy.createImage("moon-base", "Thirst");
  const { set } = await comfy.createRawCandidateSet(
    "moon-base",
    "Thirst, recordings",
    3,
    target.id,
  );
  expect(await data.candidateSet(set.id)).toMatchObject({
    raw: true,
    favorite: 1,
    pick: 1,
    target: { ref: "moon-base/thirst", version: 1, currentVersion: 1 },
  });

  await page.goto("/p/moon-base/sets/thirst-recordings");
  const header = page
    .locator("header")
    .filter({ has: page.getByRole("heading", { name: "Thirst, recordings", level: 1 }) });
  await expect(header.getByText("Raw material", { exact: true })).toBeVisible();
  await expect(
    header.getByText(
      "The agent builds the asset from the picked candidate. Kiste never copies a candidate into the asset.",
    ),
  ).toBeVisible();
  // Der gebaute Favorit ist die aktuelle Version: An ihm gibt es kein Nehmen, an #2 schon.
  await expect(tile(page, 1).getByRole("button", { name: "Take candidate 1" })).toHaveCount(0);
  await tile(page, 2).getByRole("button", { name: "Take candidate 2" }).click();
  const taken = heldNotice(page).filter({ hasText: "Taken: #2" });
  await expect(taken).toHaveAttribute("data-state", "done", SENT);
  await expect(taken).toContainText(
    "The asset stays as it is until the agent has built a new version from it.",
  );
  await expect(taken.getByRole("link", { name: "Open asset" })).toHaveCount(0);

  // Am Server: #2 ist die Wahl, aber nicht gebaut; das Ziel hat weiter nur v1, und die ist die aktuelle.
  const decided = await data.candidateSet(set.id);
  expect(decided).toMatchObject({
    pick: 2,
    target: { version: null, currentVersion: 1 },
    decision: {
      kind: "picked",
      pick: { number: 2, ref: "moon-base/thirst", version: null, url: null },
    },
  });
  expect((await data.versions(target.id)).map((v) => v.number)).toEqual([1]);
  // Der Agent findet an #2 einen offenen Thread, der ihn bittet, daraus zu bauen.
  const threads = await data.commentsOf(set.id);
  expect(threads.map((c) => [c.body, c.state, c.version])).toEqual([
    ["Gewählt: #2 statt deines Favoriten #1. Bau daraus eine neue Version.", "open", 2],
  ]);

  // Noch auf der Seite: Das Band sagt dasselbe. An der nicht gebauten Wahl gibt es kein Nehmen, am gebauten Favoriten
  // wieder (seine Version würde wieder die aktuelle).
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/thirst-recordings$/);
  const band = page.getByRole("region", { name: "Decided" });
  await expect(band).toContainText("Decided: #2 picked");
  await expect(band).toContainText(
    "The asset stays as it is until the agent has built a new version from it.",
  );
  await expect(label(page, 2)).toHaveAttribute("aria-label", "Candidate 2, Picked");
  await expect(tile(page, 2).getByRole("button", { name: "Take candidate 2" })).toHaveCount(0);
  await expect(tile(page, 1).getByRole("button", { name: "Take candidate 1" })).toBeVisible();
});

test("superseded: a newer run with the same target replaces the older one in “Questions for you”; the older stays reachable and decidable", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  // Lauf 1 nennt ein Ziel, hat aber keinen Favoriten: So ist er eine Frage an dich. Mit Favorit stünde er dort gar nicht
  // (ADR 0021), und der Test zeigte nicht, dass Lauf 2 ihn überholt.
  const target = await data.createImage("moon-base", "Wing");
  const { set: first } = await comfy.createCandidateSet("moon-base", "Wing, run 1", 2, {
    target: target.id,
  });
  const entries = page.getByRole("region", { name: /^Questions for you/ });
  await page.goto("/");
  await expect(entries.getByRole("link", { name: /^Wing, run 1/ })).toBeVisible();

  // Lauf 2 mit demselben Ziel, auch ohne Favorit: Er ist die Frage, Lauf 1 nicht mehr.
  await comfy.createCandidateSet("moon-base", "Wing, run 2", 1, { target: target.id });
  await page.reload();
  await expect(entries.getByRole("link", { name: /^Wing, run 2/ })).toBeVisible();
  await expect(entries.getByRole("link", { name: /^Wing, run 1/ })).toHaveCount(0);

  // Über seine Seite bleibt der ältere Lauf erreichbar; eine Entscheidung dort macht seine Wahl zur aktuellen Version.
  await page.goto("/p/moon-base/sets/wing-run-1");
  await expect(label(page, 1)).toHaveAttribute("aria-label", "Candidate 1");
  await tile(page, 2).getByRole("button", { name: "Take candidate 2" }).click();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SENT);
  const decided = await data.candidateSet(first.id);
  expect(decided).toMatchObject({ pick: 2, target: { ref: "moon-base/wing", version: 2 } });

  // Man bleibt auf der Seite von Lauf 1, obwohl Lauf 2 als Frage wartet (ADR 0021). Ein anderer Kandidat lässt sich
  // trotzdem behalten, als eigenes Asset neben dem Ziel.
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing-run-1$/);
  await expect(page.getByRole("region", { name: "Decided" })).toContainText("Decided: #2 picked");
  await tile(page, 1).getByRole("button", { name: "Keep candidate 1" }).click();
  await expect(heldNotice(page).filter({ hasText: "Kept: #1" })).toHaveAttribute(
    "data-state",
    "done",
    SENT,
  );
  const [kept] = (await data.candidateSet(first.id)).candidates;
  expect(kept?.targetVersion).toBeNull();
  expect(kept?.promoted?.ref).toMatch(/^moon-base\//);
  expect(kept?.promoted?.ref).not.toBe("moon-base/wing");
});

test("asset page: lists its runs, the run of its current version first; re-deciding an older run takes two clicks and stays on that run", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  // Zwei Läufe mit demselben Ziel, beide mit Favorit: Der Favorit von Lauf 2 kam zuletzt und ist die aktuelle Version.
  const target = await comfy.createImage("moon-base", "Wing");
  const { set: first } = await comfy.createCandidateSet("moon-base", "Wing, run 1", 2, {
    target: target.id,
  });
  await comfy.setFavorite(first.id, 1);
  const { set: second } = await comfy.createCandidateSet("moon-base", "Wing, run 2", 2, {
    target: target.id,
  });
  await comfy.setFavorite(second.id, 2);
  expect((await data.candidateSet(second.id)).target).toMatchObject({
    version: 3,
    currentVersion: 3,
  });

  // Die Seite des Assets: Lauf 2 steht als „From set“ vorn, Lauf 1 darunter; vor einer Entscheidung nirgends „Picked“.
  await page.goto("/p/moon-base/a/wing");
  const runs = page.getByRole("region", { name: "Runs" });
  const rows = runs.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("From set Wing, run 2 · 1 more candidate");
  await expect(rows.nth(0)).toContainText("Agent's favorite: #2");
  await expect(rows.nth(1)).toContainText("Wing, run 1");
  await expect(rows.nth(1)).toContainText("2 candidates");
  await expect(rows.nth(1)).toContainText("Agent's favorite: #1");
  await expect(rows.nth(1)).not.toContainText("From set");
  await expect(runs.getByText(/Picked/)).toHaveCount(0);

  // Umentscheiden in zwei Klicks: der Link auf Lauf 1, dann Nehmen an #2. Man bleibt auf Lauf 1 (ADR 0021).
  await runs.getByRole("link", { name: "Wing, run 1" }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing-run-1$/);
  await tile(page, 2).getByRole("button", { name: "Take candidate 2" }).click();
  await expect(heldNotice(page).filter({ hasText: "Taken: #2" })).toHaveAttribute(
    "data-state",
    "done",
    SENT,
  );
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing-run-1$/);
  await expect(page.getByRole("region", { name: "Decided" })).toContainText("Decided: #2 picked");
  expect(await data.candidateSet(first.id)).toMatchObject({
    pick: 2,
    target: { ref: "moon-base/wing", version: 4, currentVersion: 4 },
  });

  // Zurück auf der Seite des Assets: Lauf 1 steht vorn, seine Wahl #2 ist die aktuelle Version.
  await page.goBack();
  await expect(page).toHaveURL(/\/p\/moon-base\/a\/wing$/);
  await expect(page.getByText("Showing version 4 (current)")).toBeVisible();
  await expect(rows.nth(0)).toContainText("From set Wing, run 1 · 1 more candidate");
  await expect(rows.nth(0)).toContainText("Picked: #2 · Agent's favorite: #1");
  await expect(rows.nth(1)).toContainText("Wing, run 2");
  await expect(rows.nth(1)).toContainText("Agent's favorite: #2");
});

test("set page: Keep makes a new asset on the project page; the library shows both, the old Finale URL leads to the set", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createImage("moon-base", "Hull");
  await data.createCandidateSet("moon-base", "Wing", 5);

  // In der Besetzung (ADR 0025) hat ein Set ohne Ziel nur eine Zeile, solange es auf eine Entscheidung wartet; sie führt zu
  // seiner Seite.
  await page.goto("/p/moon-base?state=all");
  await expect(page.locator('main [data-cast-row="Hull"]')).toBeVisible();
  await expect(
    page.locator('main [data-cast-row="Wing"]').getByRole("link", { name: "Wing", exact: true }),
  ).toHaveAttribute("href", "/p/moon-base/sets/wing");
  // Die alte Liste der Sets gibt es nicht mehr; ihre Adresse führt zur Projektseite (ADR 0025).
  await page.goto("/p/moon-base/sets");
  await expect(page).toHaveURL(/\/p\/moon-base$/);
  await expect(page.getByRole("link", { name: "Candidate sets" })).toHaveCount(0);
  await page
    .locator('main [data-cast-row="Wing"]')
    .getByRole("link", { name: "Wing", exact: true })
    .click();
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

  // In der Besetzung steht das neue Asset (das Set nur, weil es noch auf eine Wahl wartet); die Bibliothek zeigt beide.
  await page.goto("/p/moon-base?state=all");
  await expect(page.locator('main [data-cast-row="wing_3"]')).toBeVisible();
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

test("set page on the stage (#401): contact sheet and large view on the stage; the filmstrip picks the candidate, Before compares with a slider, the decision works as before", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createCandidateSet("moon-base", "Wing", 4);
  // Mit dem ersten Favoriten entsteht das Ziel: Seine Version 1 ist #2, die „Bisher“ zeigt.
  await comfy.setFavorite(set.id, 2);

  // Der Kontaktabzug steht auf der Bühne.
  await page.goto("/p/moon-base/sets/wing");
  await expect(grid(page).getByRole("listitem")).toHaveCount(4);
  await expect(page.locator("[data-slot=stage]").filter({ has: grid(page) })).toHaveCount(1);

  // Die große Ansicht: der Viewer auf der Bühne, darunter in der Leiste der Filmstreifen und die Urteilstasten.
  await label(page, 3).click();
  await expect(page.getByRole("heading", { name: "Candidate 3 of 4" })).toBeVisible();
  const film = bar(page).getByRole("group", { name: "Filmstrip of the candidates" });
  await expect(film.getByRole("button", { name: "Candidate 3", pressed: true })).toBeVisible();
  const favorite = film.getByRole("button", { name: "Candidate 2, Agent's favorite" });
  await expect(favorite.locator("[data-slot=filmstrip-favorite]")).toBeVisible();
  await expect(page.getByRole("application", { name: "Image view: Wing" })).toBeVisible();

  // Der Filmstreifen wählt den Kandidaten, ohne neuen Schritt im Verlauf; die Ziffer ebenso.
  await film.getByRole("button", { name: "Candidate 4" }).click();
  await expect(page.getByRole("heading", { name: "Candidate 4 of 4" })).toBeVisible();
  await expect(page).toHaveURL(/\?c=4$/);
  await page.keyboard.press("3");
  await expect(page.getByRole("heading", { name: "Candidate 3 of 4" })).toBeVisible();

  // Bisher: die aktuelle Version des Ziels gegen den Kandidaten, als Schieberegler auf der Bühne.
  const before = film.getByRole("button", { name: "Before · v1, the current version of Wing" });
  await before.click();
  await expect(before).toHaveAttribute("aria-pressed", "true");
  const slider = page.getByRole("slider", {
    name: "Comparison slider: Before · v1 on the left, #3 on the right",
  });
  await expect(slider).toBeVisible();
  await expect(page.locator("[data-slot=stage]").filter({ has: slider })).toHaveCount(1);
  await page.keyboard.press("v");
  await expect(slider).toBeHidden();
  await expect(film.getByRole("button", { name: "Candidate 3", pressed: true })).toBeVisible();

  // Die Entscheidung unter der Bühne: Nehmen (n) wie zuvor, 5 s zurückgehalten, dann ist #3 die Wahl.
  await expect(bar(page).getByRole("button", { name: /^Looks good/ })).toBeVisible();
  await page.keyboard.press("n");
  await expect(heldNotice(page)).toContainText("Taken: #3 · Wing");
  await expect(page.getByRole("region", { name: "Decided" })).toContainText(
    "Decided: #3 picked",
    SENT,
  );
  await expect(
    film.getByRole("button", { name: "Candidate 3, Picked", pressed: true }),
  ).toBeVisible();
});

test("set page on the stage (#401, #419, #427): in the large view the stage takes the window height beside a compact header; the bar is in the window and does not cover it, also with the band Decided and the raw-material hint, a long name, file name and description", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  // Ein offenes Set mit Wahl (alle vier Tasten) und der längste Kopf: Rohmaterial-Marke und -Hinweis, dazu nach „Passt“
  // das Band „Entschieden“.
  const { set } = await comfy.createCandidateSet("moon-base", "Wing", 4);
  await comfy.setFavorite(set.id, 2);
  const target = await comfy.createImage("moon-base", "Thirst");
  await comfy.createRawCandidateSet("moon-base", "Thirst, recordings", 3, target.id);
  await page.goto("/p/moon-base/sets/thirst-recordings");
  await expect(grid(page).getByRole("listitem")).toHaveCount(3);
  await page.keyboard.press("p");
  await expect(page.getByRole("region", { name: "Decided" })).toBeVisible(SENT);
  // Ein langer Name (daraus lange Dateinamen) und eine lange Beschreibung, entschieden: Der Kopf bleibt einzeilig, das
  // Band steht über der Beschreibung.
  const long = await comfy.createCandidateSet(
    "moon-base",
    "Hangar door final candidates for the north wall including weathering passes and decal layout options v3",
    3,
  );
  await comfy.setFavorite(long.set.id, 1);
  await data.client.api.PATCH("/assets/{id}", {
    params: { path: { id: long.set.id } },
    body: {
      description: "This set collects the hangar door candidates for the north wall. ".repeat(10),
    },
  });
  await page.goto(`/p/moon-base/sets/${long.set.slug}`);
  await expect(grid(page).getByRole("listitem")).toHaveCount(3);
  await page.keyboard.press("p");
  await expect(page.getByRole("region", { name: "Decided" })).toBeVisible(SENT);

  // Mindesthöhe der Bühne beim offenen Set (#427); mit Band und Hinweis höchstens 40 px weniger.
  const sizes = [
    { width: 1440, height: 900, stage: 400 },
    { width: 1440, height: 800, stage: 320 },
    { width: 1280, height: 720, stage: 240 },
  ];
  const sets = [
    {
      url: "/p/moon-base/sets/wing?c=3",
      heading: "Candidate 3 of 4",
      take: 3,
      less: 0,
      decided: false,
    },
    {
      url: "/p/moon-base/sets/thirst-recordings?c=2",
      heading: "Candidate 2 of 3",
      take: 2,
      less: 40,
      decided: true,
    },
    {
      url: `/p/moon-base/sets/${long.set.slug}?c=2`,
      heading: "Candidate 2 of 3",
      take: 2,
      // Langer Name und Dateiname kosten keine Höhe (einzeilig gekürzt): die vollen Ziele.
      less: 0,
      decided: true,
    },
  ];
  for (const size of sizes) {
    await page.setViewportSize(size);
    for (const shown of sets) {
      const at = `${shown.url} at ${size.width} × ${size.height}`;
      await page.goto(shown.url);
      await expect(page.getByRole("heading", { name: shown.heading })).toBeVisible();
      const stage = page.getByRole("application", { name: /^Image view/ });
      await expect(stage).toBeVisible();
      if (shown.decided) {
        // Das Band steht weiter auf der Seite, nur nicht mehr über der Bühne: beim Laden im sichtbaren Teil der Spalte.
        const band = page.getByRole("region", { name: "About this set" }).getByRole("region", {
          name: "Decided",
        });
        await expect(band).toBeInViewport();
        const column = await band.evaluate((el) => {
          let box = el.parentElement;
          while (box && getComputedStyle(box).overflowY !== "auto") box = box.parentElement;
          return box?.getBoundingClientRect().bottom ?? 0;
        });
        const bandBox = await band.boundingBox();
        expect((bandBox?.y ?? 0) + (bandBox?.height ?? 0), at).toBeLessThanOrEqual(column);
      }
      if (shown.url.includes("thirst")) {
        await expect(page.getByText("Raw material", { exact: true })).toBeVisible();
        await expect(
          page.getByRole("region", { name: "About this set" }).getByText(/^The agent builds/),
        ).toBeVisible();
      }
      // Weder das Fenster noch die Fläche scrollt (auch kein unsichtbarer Text, der aus der Spalte ragt).
      expect(
        await page.evaluate(() => {
          const main = document.querySelector("main");
          const root = document.scrollingElement;
          return [
            (root?.scrollHeight ?? 0) - (root?.clientHeight ?? 0),
            (main?.scrollHeight ?? 0) - (main?.clientHeight ?? 0),
          ];
        }),
        at,
      ).toEqual([0, 0]);
      const keys = [
        bar(page).getByRole("button", { name: /^Looks good/ }),
        bar(page).getByRole("button", { name: `Take candidate ${shown.take}` }),
        bar(page).getByRole("button", { name: `Keep candidate ${shown.take}` }),
        bar(page).getByRole("button", { name: /^None fits/ }),
        bar(page).getByRole("group", { name: "Filmstrip of the candidates" }),
      ];
      for (const key of keys) {
        const box = await key.boundingBox();
        expect(box, at).not.toBeNull();
        if (!box) continue;
        expect(box.y, at).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height, at).toBeLessThanOrEqual(size.height);
      }
      // Gemessen wird der Teil der Bühne, den die Leiste frei lässt (#427), nicht nur ihre Höhe.
      const stageBox = await stage.boundingBox();
      const barBox = await bar(page).boundingBox();
      expect(stageBox, at).not.toBeNull();
      expect(barBox, at).not.toBeNull();
      if (!stageBox || !barBox) continue;
      const stageBottom = stageBox.y + stageBox.height;
      expect(stageBottom, `${at}: the bar does not cover the stage`).toBeLessThanOrEqual(barBox.y);
      const free = Math.min(stageBottom, barBox.y, size.height) - Math.max(stageBox.y, 0);
      expect(free, at).toBeGreaterThanOrEqual(size.stage - shown.less);
    }
  }
});

test("set page with a model set (#419): at 1440 × 900 and 1280 × 720 the bar of the large view is in the window and the 3D stage keeps its minimum height", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createModelCandidateSet("moon-base", "Hull Run", 3);
  await comfy.setFavorite(set.id, 1);
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize(size);
    await page.goto("/p/moon-base/sets/hull-run?c=2");
    await expect(page.getByRole("heading", { name: "Candidate 2 of 3" })).toBeVisible();
    const stage = page.getByRole("application", { name: /^3D view/ });
    await expect(stage.locator("canvas")).toBeVisible({ timeout: 20_000 });
    for (const key of [
      bar(page).getByRole("button", { name: /^Looks good/ }),
      bar(page).getByRole("button", { name: /^None fits/ }),
      bar(page).getByRole("group", { name: "Filmstrip of the candidates" }),
    ]) {
      const rect = await key.boundingBox();
      expect(rect, `${size.width} × ${size.height}`).not.toBeNull();
      if (!rect) continue;
      expect(rect.y, `${size.width} × ${size.height}`).toBeGreaterThanOrEqual(0);
      expect(rect.y + rect.height, `${size.width} × ${size.height}`).toBeLessThanOrEqual(
        size.height,
      );
    }
    expect((await stage.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(160);
  }
});

test("set page on the stage (#401): Before on a model set shows the target without the candidate's points and without Place a point", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createModelCandidateSet("moon-base", "Hull Run", 3);
  // Mit dem Favoriten entsteht das Ziel; seine Version 1 ist „Bisher“.
  await comfy.setFavorite(set.id, 1);
  await data.createComment(set.id, "Kante zu hart", {
    version: 2,
    anchor: {
      kind: "surface",
      position: [0, 0, 0.25],
      camera: { position: [3, 2, 4], target: [0, 0, 0], fov: 45 },
    },
  });

  await page.goto("/p/moon-base/sets/hull-run?c=2");
  await expect(page.getByRole("heading", { name: "Candidate 2 of 3" })).toBeVisible();
  const place = page.getByRole("button", { name: /^Place a point/ });
  const marker = page.getByRole("button", { name: /^Point 1: / });
  await expect(place).toBeVisible({ timeout: 20_000 });
  await expect(marker).toHaveCount(1);

  await page.keyboard.press("v");
  await expect(page.locator("[data-slot=set-before]")).toBeVisible();
  await expect(page.getByRole("application", { name: /^3D view/ })).toBeVisible({
    timeout: 20_000,
  });
  await expect(place).toHaveCount(0);
  await expect(marker).toHaveCount(0);
});
