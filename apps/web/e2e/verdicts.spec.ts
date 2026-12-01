import type { Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { castRowMenu, expectPhoneFit } from "./helpers.ts";

// Verdicts on the cast row (ADR 0025, section 3): Looks good, Take, None fits, Comment, held back for 5 s. "Looks good"
// always applies to the shown version.

/**
 * "Kestrel" without a pass (everything not judged is new): Rocket with an agent run whose favorite #1 is the current
 * version v2; Sketch without a run at v1.
 */
async function project(page: Page, baseURL: string) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kestrel");
  const rocket = await data.createImage("kestrel", "Rocket");
  const sketch = await data.createImage("kestrel", "Sketch");
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  const { set } = await agent.createCandidateSet("kestrel", "Rocket, run 1", 3, {
    target: "kestrel/rocket",
  });
  await agent.setFavorite(set.id, 1);
  return { data, agent, rocket, sketch, set };
}

const rows = (page: Page) => page.locator("main [data-cast-row]");
const row = (page: Page, name: string) => page.locator(`main [data-cast-row="${name}"]`);
const verdicts = (page: Page, name: string) =>
  row(page, name).getByRole("group", { name: `Verdict on ${name}` });
const notice = (page: Page) => page.locator("[data-slot=held-notice]");
const statusOf = async (data: ReturnType<typeof seed>, assetId: string) =>
  Object.fromEntries((await data.versions(assetId)).map((v) => [v.number, v.status]));

/** The verdicts the browser sends to the server (decisions and status changes). */
function verdictRequests(page: Page) {
  const sent: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url()).pathname;
    if (/\/candidate-sets\/[^/]+\/decision$|\/versions\/\d+\/status$/.test(url)) {
      sent.push(`${request.method()} ${url}`);
    }
  });
  return sent;
}

test("Looks good with a run decides it and confirms the version, Looks good without a run approves; both rows leave “New”", async ({
  page,
  baseURL,
}) => {
  const { data, rocket, sketch, set } = await project(page, baseURL);
  await page.goto("/p/kestrel?state=new");
  await expect(rows(page)).toHaveCount(2);

  await verdicts(page, "Rocket").getByRole("button", { name: "Looks good" }).click();
  await expect(notice(page)).toContainText("Looks good: #1 · Rocket, run 1");
  await expect(row(page, "Rocket")).toHaveCount(0);
  await verdicts(page, "Sketch").getByRole("button", { name: "Looks good" }).click();
  await expect(notice(page).last()).toContainText("Looks good: v1 · Sketch");
  await expect(rows(page)).toHaveCount(0);

  // After 5 s both are sent.
  await expect
    .poll(async () => (await data.candidateSet(set.id)).decision?.kind, { timeout: 15_000 })
    .toBe("picked");
  await expect.poll(() => statusOf(data, rocket.id)).toEqual({ 1: "draft", 2: "approved" });
  await expect.poll(() => statusOf(data, sketch.id)).toEqual({ 1: "approved" });

  await page.goto("/p/kestrel?state=all");
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByRole("navigation", { name: "States" })).toContainText(/New\s*0/);
  await expect(row(page, "Rocket").getByText("Confirmed")).toBeVisible();
  await expect(row(page, "Sketch").getByText("Confirmed")).toBeVisible();
});

test("Take #2 in the expanded row: the current version changes, the agent gets the picked-instead thread", async ({
  page,
  baseURL,
}) => {
  const { data, rocket, set } = await project(page, baseURL);
  await page.goto("/p/kestrel?state=new");
  await castRowMenu(page, "Rocket", "History");
  const details = page.getByRole("region", { name: "History of Rocket" });
  // The pick #1 is current and cannot be taken.
  await expect(details.getByRole("button", { name: "Take candidate 2" })).toBeVisible();
  await expect(details.getByRole("button", { name: "Take candidate 1" })).toHaveCount(0);

  await details.getByRole("button", { name: "Take candidate 2" }).click();
  await expect(notice(page)).toContainText("Taken: #2 · Rocket, run 1");
  await expect(row(page, "Rocket")).toHaveCount(0);

  await expect
    .poll(async () => (await data.versions(rocket.id)).length, { timeout: 15_000 })
    .toBe(3);
  await expect
    .poll(() => statusOf(data, rocket.id))
    .toEqual({
      1: "draft",
      2: "draft",
      3: "approved",
    });
  const threads = await data.commentsOf(set.id);
  // Server-written thread text from packages/core; must follow it if that text is translated.
  expect(threads.some((c) => c.body.startsWith("Picked: #2 instead"))).toBe(true);
});

test("Undo within 5 s: the server saw nothing, the row is back in “New”", async ({
  page,
  baseURL,
}) => {
  const { data, sketch } = await project(page, baseURL);
  const sent = verdictRequests(page);
  await page.goto("/p/kestrel?state=new");
  await verdicts(page, "Sketch").getByRole("button", { name: "Looks good" }).click();
  await expect(row(page, "Sketch")).toHaveCount(0);
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "Sketch")).toBeVisible();
  await page.waitForTimeout(6000);
  expect(sent).toEqual([]);
  expect(await statusOf(data, sketch.id)).toEqual({ 1: "draft" });
});

test("a viewer sees no verdicts, a commenter only “Comment”", async ({ page, baseURL, openAs }) => {
  await project(page, baseURL);
  for (const role of ["viewer", "commenter"] as const) {
    await inviteMember(baseURL, {
      ...ROLE_USERS[role],
      memberships: [{ project: "kestrel", role }],
    });
  }
  const viewer = await openAs(ROLE_USERS.viewer);
  await viewer.goto("/p/kestrel?state=new");
  await expect(row(viewer, "Sketch")).toBeVisible();
  await expect(row(viewer, "Sketch").getByRole("group")).toHaveCount(0);
  await expect(viewer.getByRole("button", { name: "Looks good" })).toHaveCount(0);

  // The commenter has no keys on the row; "Comment" is in the "…" menu.
  const commenter = await openAs(ROLE_USERS.commenter);
  await commenter.goto("/p/kestrel?state=new");
  await expect(row(commenter, "Sketch")).toBeVisible();
  await expect(row(commenter, "Sketch").getByRole("group")).toHaveCount(0);
  await commenter.getByRole("button", { name: "More for Sketch" }).click();
  await expect(commenter.getByRole("menu").getByRole("menuitem")).toHaveText(["Comment"]);
  await commenter.keyboard.press("Escape");
  await castRowMenu(commenter, "Rocket", "History");
  await expect(
    commenter.getByRole("region", { name: "History of Rocket" }).getByRole("button", {
      name: /^Take candidate/,
    }),
  ).toHaveCount(0);
});

test("if the agent uploads a new version between loading and “Looks good”, the shown version is approved and the new one is not", async ({
  page,
  baseURL,
}) => {
  const { data, agent, rocket, sketch, set } = await project(page, baseURL);
  await page.goto("/p/kestrel?state=new");
  await expect(rows(page)).toHaveCount(2);

  // The page shows Rocket v2 (from the run) and Sketch v1; now the agent delivers a new version of each.
  await agent.addImageVersion(rocket.id, "rocket-new.png", "touched up");
  await agent.addImageVersion(sketch.id, "sketch-new.png", "touched up");

  await verdicts(page, "Rocket").getByRole("button", { name: "Looks good" }).click();
  await verdicts(page, "Sketch").getByRole("button", { name: "Looks good" }).click();
  await expect
    .poll(async () => (await data.candidateSet(set.id)).decision?.kind, { timeout: 15_000 })
    .toBe("picked");
  await expect
    .poll(() => statusOf(data, sketch.id), { timeout: 15_000 })
    .toEqual({ 1: "approved", 2: "draft" });
  expect(await statusOf(data, rocket.id)).toEqual({ 1: "draft", 2: "approved", 3: "draft" });

  // The new versions are new again afterwards.
  await page.goto("/p/kestrel?state=new");
  await expect(rows(page)).toHaveCount(2);
});

test("raw set: if the agent has meanwhile linked the candidate to another version, “Looks good” writes nothing and says so", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kestrel");
  const target = await data.createImage("kestrel", "Target");
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  const { set } = await agent.createRawCandidateSet("kestrel", "Target, raw", 2, "kestrel/target");
  await page.goto("/p/kestrel?state=new");
  await expect(row(page, "Target")).toBeVisible();

  // The agent rebuilds from #1 and links the candidate to v2.
  await agent.addImageVersion(target.id, "target-new.png", "rebuilt");
  await agent.setBuilt(set.id, 1, { version: 2 });

  await verdicts(page, "Target").getByRole("button", { name: "Looks good" }).click();
  const failed = page.locator("[data-slot=held-notice][data-state=failed]");
  await expect(failed).toContainText("The agent has delivered a different version", {
    timeout: 15_000,
  });
  await expect(failed.getByRole("button", { name: "Try again" })).toHaveCount(0);
  expect((await data.candidateSet(set.id)).decision).toBeNull();
  expect(await statusOf(data, target.id)).toEqual({ 1: "draft", 2: "draft" });
  // The row is back (the list was reloaded).
  await expect(row(page, "Target")).toBeVisible();
});

test("comment on the row: the comment is on the current version, the row is no longer new afterwards", async ({
  page,
  baseURL,
}) => {
  const { data, sketch } = await project(page, baseURL);
  await page.goto("/p/kestrel?state=new");
  await castRowMenu(page, "Sketch", "Comment");
  const dialog = page.getByRole("dialog", { name: "Comment on Sketch v1" });
  await dialog.getByRole("combobox", { name: "New comment" }).fill("A bit lighter, please");
  await dialog.getByRole("button", { name: "Comment" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, "Sketch")).toHaveCount(0);
  const comments = await data.commentsOf(sketch.id);
  expect(comments.map((c) => [c.body, c.version])).toEqual([["A bit lighter, please", 1]]);
});

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the verdicts fit the phone, on the row and on the candidates", async ({
    page,
    baseURL,
  }) => {
    await project(page, baseURL);
    await page.goto("/p/kestrel?state=new");
    await expect(verdicts(page, "Sketch")).toBeVisible();
    await expectPhoneFit(page, "cast with verdicts");

    await castRowMenu(page, "Rocket", "History");
    await expect(
      page.getByRole("region", { name: "History of Rocket" }).getByRole("button", {
        name: "Take candidate 2",
      }),
    ).toBeVisible();
    await expectPhoneFit(page, "cast with candidates to take");
  });
});
