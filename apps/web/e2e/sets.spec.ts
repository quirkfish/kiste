// The single view of a candidate set (ADR 0020, ADR 0021) against the real server: Take, + Keep, Looks good and None
// fits, each action held back for 5 s; Undo, reload and a late failure; Looks good and Take on a pushed-aside pick;
// Take in a raw set; superseded sets; the runs on an asset page; the set page.
import type { Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { heldNotice, hitRow } from "./helpers.ts";

const tile = (page: Page, n: number) => page.locator(`li[data-number="${n}"]`);
const label = (page: Page, n: number) => tile(page, n).getByRole("link").first();
/** The tile the keys act on. */
const highlighted = (page: Page) => page.locator('li[aria-current="true"]');
const grid = (page: Page) => page.getByRole("list", { name: "Candidates" });
/** The bar at the bottom with Looks good and None fits. */
const bar = (page: Page) => page.getByRole("region", { name: "Decision" });
/** Longer than the 5 s hold, also on the slow runner. */
const SENT = { timeout: 20_000 };

/** Presses `key` `times` times in a row. */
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
  // From 7 tiles on there is a tile size switch; without a favorite there is no pick and no Looks good yet.
  await expect(page.getByRole("radiogroup", { name: "Tile size" })).toBeVisible();
  await expect(bar(page).getByText("No pick yet")).toBeVisible();
  await expect(bar(page).getByRole("button", { name: /^Looks good/ })).toHaveCount(0);
  await expect(tile(page, 2).getByText("anchor-run_2.png")).toBeVisible();
  await expect(highlighted(page)).toHaveAttribute("data-number", "1");

  // + Keep with `b` on #2: you stay in the set, the tile waits, after 5 s #2 is an asset of its own.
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

  // Take with `n` on #3: you stay on the set page (ADR 0021); the server sees nothing for 5 s.
  await keys(page, "ArrowRight");
  await keys(page, "n");
  const taken = heldNotice(page).filter({ hasText: "Taken: #3" });
  await expect(taken).toHaveAttribute("data-state", "held");
  expect((await data.candidateSet(set.id)).decision).toBeNull();
  await expect(taken).toHaveAttribute("data-state", "done", SENT);
  const decided = await data.candidateSet(set.id);
  expect(decided).toMatchObject({ pick: 3, decision: { kind: "picked", pick: { number: 3 } } });
  // The target was created with the pick (named after the set); #3 is its current version and approved (ADR 0025).
  const target = decided.target;
  expect(target).toMatchObject({ name: "Anchor Run", version: 1 });
  await expect(taken.getByRole("link", { name: "Open asset" })).toHaveAttribute(
    "href",
    `/p/${target?.ref.replace("/", "/a/")}?v=1`,
  );
  const [version] = await data.versions(target?.id ?? "");
  expect(version).toMatchObject({ status: "approved", provenance: { candidate: { number: 3 } } });

  // Still on the page: the slim band; “Picked” leads to the version in the target; the actions remain.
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

  // `?` shows the view's shortcuts; they act on the highlighted tile. After Take it is still on the pick #3, which has
  // neither Take nor Keep: back to #1.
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
  // Undo leads back to the set; even after the 5 s nothing is decided on the server.
  await heldNotice(page).getByRole("button", { name: "Undo" }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing$/);
  await expect(heldNotice(page)).toHaveCount(0);
  await page.waitForTimeout(6000);
  expect((await data.candidateSet(set.id)).decision).toBeNull();

  // Take and reload right away: the request goes out when the page is left.
  await tile(page, 3).getByRole("button", { name: "Take candidate 3" }).click();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "held");
  await page.reload();
  await expect
    .poll(async () => (await data.candidateSet(set.id)).decision?.kind, { timeout: 5000 })
    .toBe("picked");
  const after = await data.candidateSet(set.id);
  expect(after.pick).toBe(3);
  // Differs from the favorite: the agent finds an open thread on candidate 3 of the set (ADR 0021), not on the target.
  const threads = await data.commentsOf(set.id);
  expect(threads.map((c) => [c.body, c.state, c.version])).toEqual([
    ["Picked: #3 instead of your favorite #2.", "open", 3],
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
  // The favorite #2 is v1 of the target; then the agent uploads v2, which becomes the current one.
  const target = (await data.candidateSet(set.id)).target;
  expect(target).toMatchObject({ version: 1, currentVersion: 1 });
  await comfy.addImageVersion(target?.id ?? "", "wing-cut.png", "Cropped");
  expect((await data.candidateSet(set.id)).target).toMatchObject({
    version: 1,
    currentVersion: 2,
  });

  // The pushed-aside pick has Take, but no “Picked” before a decision (ADR 0021); Looks good only confirms it.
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

  // You stay on the page, the band shows the decision. Take on the pick brings v1 back without creating a copy.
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
  // The favorite is the pick: no thread for the agent.
  expect(await data.commentsOf(set.id)).toEqual([]);

  // Now the pick is current again: it no longer has Take.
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

  // The test answers the first request with 409, as if someone else had decided in the meantime.
  const sent: string[] = [];
  await page.route(`**/api/v1/candidate-sets/${set.id}/decision`, async (route) => {
    sent.push(route.request().headers()["idempotency-key"] ?? "");
    if (sent.length > 1) return route.continue();
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "set_decided", message: "Already decided" } }),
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
  // The notice stays.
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
  // From an agent: only then is a set without a favorite a question. On a set page a decision still does not lead
  // there (ADR 0021).
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createWideCandidateSet("moon-base", "Wing", 3);
  await comfy.setFavorite(set.id, 2);
  await comfy.createCandidateSet("moon-base", "Hull", 7);

  // Up to 6 tiles fill the width; there is no size switch.
  await page.goto("/p/moon-base/sets/wing");
  await expect(grid(page).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("radiogroup", { name: "Tile size" })).toBeHidden();
  const [first, third] = await Promise.all([
    tile(page, 1).boundingBox(),
    tile(page, 3).boundingBox(),
  ]);
  expect(third?.y).toBe(first?.y);
  expect(first?.width).toBeGreaterThan(256);

  // The wide image is fully visible: it sits inside the tile's frame and is fitted, not cropped.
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

  // The agent's favorite is the pick, but it is only called “Picked” after a decision; its badge leads to its version
  // in the target. Looks good is one click, and you stay on the page.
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
  // The agent built the asset “Thirst” (v1) from recording #1, reports it with set_built and makes #1 the favorite.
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
  // The built favorite is the current version: it has no Take, #2 does.
  await expect(tile(page, 1).getByRole("button", { name: "Take candidate 1" })).toHaveCount(0);
  await tile(page, 2).getByRole("button", { name: "Take candidate 2" }).click();
  const taken = heldNotice(page).filter({ hasText: "Taken: #2" });
  await expect(taken).toHaveAttribute("data-state", "done", SENT);
  await expect(taken).toContainText(
    "The asset stays as it is until the agent has built a new version from it.",
  );
  await expect(taken.getByRole("link", { name: "Open asset" })).toHaveCount(0);

  // On the server: #2 is the pick but not built; the target still has only v1, and it is the current one.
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
  // The agent finds an open thread on #2 asking it to build from it.
  const threads = await data.commentsOf(set.id);
  expect(threads.map((c) => [c.body, c.state, c.version])).toEqual([
    ["Picked: #2 instead of your favorite #1. Build a new version from it.", "open", 2],
  ]);

  // Still on the page: the band says the same. The unbuilt pick has no Take, the built favorite has it again (its
  // version would become the current one again).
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
  // Run 1 names a target but has no favorite, which makes it a question for you. With a favorite it would not be
  // listed there at all (ADR 0021), and the test would not show that run 2 supersedes it.
  const target = await data.createImage("moon-base", "Wing");
  const { set: first } = await comfy.createCandidateSet("moon-base", "Wing, run 1", 2, {
    target: target.id,
  });
  const entries = page.getByRole("region", { name: /^Questions for you/ });
  await page.goto("/");
  await expect(entries.getByRole("link", { name: /^Wing, run 1/ })).toBeVisible();

  // Run 2 with the same target, also without a favorite: it is the question, run 1 no longer is.
  await comfy.createCandidateSet("moon-base", "Wing, run 2", 1, { target: target.id });
  await page.reload();
  await expect(entries.getByRole("link", { name: /^Wing, run 2/ })).toBeVisible();
  await expect(entries.getByRole("link", { name: /^Wing, run 1/ })).toHaveCount(0);

  // The older run stays reachable through its page; a decision there makes its pick the current version.
  await page.goto("/p/moon-base/sets/wing-run-1");
  await expect(label(page, 1)).toHaveAttribute("aria-label", "Candidate 1");
  await tile(page, 2).getByRole("button", { name: "Take candidate 2" }).click();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SENT);
  const decided = await data.candidateSet(first.id);
  expect(decided).toMatchObject({ pick: 2, target: { ref: "moon-base/wing", version: 2 } });

  // You stay on the page of run 1 although run 2 waits as a question (ADR 0021). Another candidate can still be kept,
  // as an asset of its own next to the target.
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
  // Two runs with the same target, both with a favorite: the favorite of run 2 came last and is the current version.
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

  // The asset page: run 2 comes first as “From set”, run 1 below it; before a decision there is no “Picked” anywhere.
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

  // Re-deciding in two clicks: the link to run 1, then Take on #2. You stay on run 1 (ADR 0021).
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

  // Back on the asset page: run 1 comes first, its pick #2 is the current version.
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

  // In the cast (ADR 0025) a set without a target only has a row while it waits for a decision; the row leads to its
  // page.
  await page.goto("/p/moon-base?state=all");
  await expect(page.locator('main [data-cast-row="Hull"]')).toBeVisible();
  await expect(
    page.locator('main [data-cast-row="Wing"]').getByRole("link", { name: "Wing", exact: true }),
  ).toHaveAttribute("href", "/p/moon-base/sets/wing");
  // The old list of sets is gone; its address leads to the project page (ADR 0025).
  await page.goto("/p/moon-base/sets");
  await expect(page).toHaveURL(/\/p\/moon-base$/);
  await expect(page.getByRole("link", { name: "Candidate sets" })).toHaveCount(0);
  await page
    .locator('main [data-cast-row="Wing"]')
    .getByRole("link", { name: "Wing", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "Wing", level: 1 })).toBeVisible();

  // Single view by click, + Keep there: you stay on the candidate.
  await label(page, 3).click();
  await expect(page.getByRole("heading", { name: "Candidate 3 of 5" })).toBeVisible();
  await page.getByRole("button", { name: "Keep candidate 3" }).click();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SENT);
  await expect(page.getByRole("heading", { name: "Candidate 3 of 5" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Kept as moon-base/wing-3" })).toBeVisible();
  await heldNotice(page).getByRole("link", { name: "Open asset" }).click();
  await expect(page.getByRole("heading", { name: "wing_3", level: 1 })).toBeVisible();

  // The cast lists the new asset (the set only because it still waits for a pick); the library shows both.
  await page.goto("/p/moon-base?state=all");
  await expect(page.locator('main [data-cast-row="wing_3"]')).toBeVisible();
  await page.goto("/library?q=wing");
  await expect(hitRow(page, "wing_3")).toBeVisible();
  await expect(hitRow(page, "Wing").getByText("Candidate set")).toBeVisible();
  await expect(hitRow(page, "Wing").getByText(/favorited|open ·/)).toHaveCount(0);

  // The set's detail page redirects to the set page, and so does the finale.
  await page.goto("/p/moon-base/a/wing?v=2");
  await expect(page.getByRole("heading", { name: "Candidate 2 of 5" })).toBeVisible();
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing\?c=2$/);
  await page.goto("/p/moon-base/sets/wing/finale?c=1,2");
  await expect(page).toHaveURL(/\/p\/moon-base\/sets\/wing$/);
  await expect(grid(page).getByRole("listitem")).toHaveCount(5);
});

test("set page on the stage: contact sheet and large view on the stage; the filmstrip picks the candidate, Before compares with a slider, the decision works as before", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createCandidateSet("moon-base", "Wing", 4);
  // The first favorite creates the target: its version 1 is #2, which “Before” shows.
  await comfy.setFavorite(set.id, 2);

  // The contact sheet is on the stage.
  await page.goto("/p/moon-base/sets/wing");
  await expect(grid(page).getByRole("listitem")).toHaveCount(4);
  await expect(page.locator("[data-slot=stage]").filter({ has: grid(page) })).toHaveCount(1);

  // The large view: the viewer on the stage, below it in the bar the filmstrip and the verdict keys.
  await label(page, 3).click();
  await expect(page.getByRole("heading", { name: "Candidate 3 of 4" })).toBeVisible();
  const film = bar(page).getByRole("group", { name: "Filmstrip of the candidates" });
  await expect(film.getByRole("button", { name: "Candidate 3", pressed: true })).toBeVisible();
  const favorite = film.getByRole("button", { name: "Candidate 2, Agent's favorite" });
  await expect(favorite.locator("[data-slot=filmstrip-favorite]")).toBeVisible();
  await expect(
    page.getByRole("application", { name: "Image view: Candidate 3 of Wing" }),
  ).toBeVisible();

  // The filmstrip selects the candidate without a new history entry; so does the digit key.
  await film.getByRole("button", { name: "Candidate 4" }).click();
  await expect(page.getByRole("heading", { name: "Candidate 4 of 4" })).toBeVisible();
  await expect(page).toHaveURL(/\?c=4$/);
  await page.keyboard.press("3");
  await expect(page.getByRole("heading", { name: "Candidate 3 of 4" })).toBeVisible();

  // Before: the target's current version against the candidate, as a slider on the stage.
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

  // The decision below the stage: Take (n) as before, held back for 5 s, then #3 is the pick.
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

test("set page on the stage: in the large view the stage takes the window height beside a compact header; the bar is in the window and does not cover it, also with the band Decided and the raw-material hint, a long name, file name and description", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  // An open set with a pick (all four keys) and the longest header: raw badge and hint, plus the “Decided” band after
  // “Looks good”.
  const { set } = await comfy.createCandidateSet("moon-base", "Wing", 4);
  await comfy.setFavorite(set.id, 2);
  const target = await comfy.createImage("moon-base", "Thirst");
  await comfy.createRawCandidateSet("moon-base", "Thirst, recordings", 3, target.id);
  await page.goto("/p/moon-base/sets/thirst-recordings");
  await expect(grid(page).getByRole("listitem")).toHaveCount(3);
  await page.keyboard.press("p");
  await expect(page.getByRole("region", { name: "Decided" })).toBeVisible(SENT);
  // A long name (hence long file names) and a long description, decided: the header stays on one line, the band sits
  // above the description.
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

  // Minimum stage height for the open set; with band and hint at most 40 px less.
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
      // A long name and file name cost no height (truncated to one line): the full targets.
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
        // The band is still on the page, just no longer above the stage: on load in the visible part of the column.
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
      // Neither the window nor the main area scrolls (also no invisible text sticking out of the column).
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
      // Measures the part of the stage the bar leaves free, not just its height.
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

test("set page with a model set: at 1440 × 900 and 1280 × 720 the bar of the large view is in the window and the 3D stage keeps its minimum height", async ({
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

test("set page on the stage: Before on a model set shows the target without the candidate's points and without Place a point", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createModelCandidateSet("moon-base", "Hull Run", 3);
  // The favorite creates the target; its version 1 is “Before”.
  await comfy.setFavorite(set.id, 1);
  await data.createComment(set.id, "Edge too sharp", {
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
