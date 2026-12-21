import type { Page } from "@playwright/test";
import { unwrap } from "@quirkfish/kiste-api";
import { reportFix, seed, seedAsAgent, seedAsHuman, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit, heldNotice, mainNav, projectNav } from "./helpers.ts";
import { png, type Rgba } from "./png.ts";

// The start page (ADR 0029, section 2) instead of the inbox: the questions are links, decisions happen on the asset or
// set page. For every reason of `GET /inbox` a test walks start → link → target page → action, after which the entry
// is gone from the start page. Plus the project wall, "Empty", "Archived", redirects and the phone.

const RED: Rgba = [200, 30, 30, 255];
const BLUE: Rgba = [30, 60, 200, 255];
const image = (color: Rgba) => new Blob([png(64, 48, () => color)], { type: "image/png" });

const questions = (page: Page) => page.getByRole("region", { name: /^Questions for you/ });
const withAgents = (page: Page) => page.getByRole("region", { name: /^With agents/ });
const entry = (region: ReturnType<typeof questions>, name: string) =>
  region.getByRole("link", { name: new RegExp(`^${name}`) });
const startHeading = (page: Page) => page.getByRole("heading", { name: "Start", level: 1 });
/** Back to the start page through the sidebar, without reloading: the query cache must already know the action. */
async function backToStart(page: Page) {
  await mainNav(page)
    .getByRole("link", { name: /^Start/ })
    .click();
  await expect(startHeading(page)).toBeVisible();
}
/** Longer than the 5 s an action on a set is held back, also on a slow runner. */
const SENT = { timeout: 20_000 };

test("fix reported: Start → asset page → A approves; the entry leaves the start, the counter follows", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  const human = await seedAsHuman(page, baseURL);
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const gate = await comfy.createFile("space-crew", "Hangar Gate", {
    path: "gate.png",
    data: image(RED),
  });
  await reportFix(human, comfy, gate.id, 1);
  const anchor = await comfy.createFile("space-crew", "Anchor", {
    path: "anchor.png",
    data: image(RED),
  });
  await comfy.client.uploadVersion(anchor.id, [{ path: "anchor-v2.png", data: image(BLUE) }]);
  await reportFix(human, comfy, anchor.id, 2, { on: 1 });

  await page.goto("/");
  await expect(startHeading(page)).toBeVisible();
  // Grouped by project, with the reason; the count on the title and on Start in the sidebar.
  const space = questions(page).getByRole("region", { name: "Space Crew" });
  await expect(space.getByRole("link")).toHaveText([
    "AnchorFixes your feedback",
    "Hangar GateFixes your feedback",
  ]);
  await expect(questions(page).getByRole("heading", { name: "Questions for you 2" })).toBeVisible();
  await expect(mainNav(page).getByRole("link", { name: "Start 2" })).toBeVisible();

  // The link leads to the asset's page (into the comments because of the reported fix); there A approves the current
  // version.
  await entry(questions(page), "Anchor").click();
  await expect(page).toHaveURL(/\/p\/space-crew\/a\/anchor\?tab=comments$/);
  await expect(page.getByRole("heading", { name: "Anchor", level: 1 })).toBeVisible();
  await page.locator("h1").click();
  await page.keyboard.press("a");
  await expect(
    page
      .getByRole("group", { name: "Status of version 2" })
      .getByRole("button", { name: "Approve" }),
  ).toHaveCount(0);
  const approved = unwrap(
    await data.client.api.GET("/assets/{id}", { params: { path: { id: anchor.id } } }),
  );
  expect(approved).toMatchObject({ status: "approved", currentVersion: 2 });

  await backToStart(page);
  await expect(entry(questions(page), "Anchor")).toHaveCount(0);
  await expect(entry(questions(page), "Hangar Gate")).toBeVisible();
  await expect(mainNav(page).getByRole("link", { name: "Start 1" })).toBeVisible();
});

test("fix reported, then commented: the entry moves to “With agents” (open thread); resolving that thread ends the wait there", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  const human = await seedAsHuman(page, baseURL);
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const anchor = await comfy.createFile("space-crew", "Anchor", {
    path: "anchor.png",
    data: image(RED),
  });
  await reportFix(human, comfy, anchor.id, 1, { body: "The anchor is too small." });

  await page.goto("/");
  await entry(questions(page), "Anchor").click();
  await expect(page.getByRole("heading", { name: "Anchor", level: 1 })).toBeVisible();
  // Commenting (c) hands the ball back to the agent.
  await page.locator("h1").click();
  await page.keyboard.press("c");
  const comments = page.getByRole("region", { name: "Comments" });
  const editor = comments.getByRole("combobox", { name: "New comment" });
  await expect(editor).toBeFocused();
  await editor.fill("The rust is too orange, please use more blue.");
  const posted = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(`/assets/${anchor.id}/comments`),
  );
  await comments.getByRole("button", { name: "Comment", exact: true }).click();
  expect((await posted).status()).toBe(201);
  const inbox = await page.request.get("/api/v1/inbox/counts");
  expect(await inbox.json()).toEqual({ me: 0, agents: 1 });

  await backToStart(page);
  await expect(questions(page).getByText("Nothing is waiting for you.")).toBeVisible();
  await expect(mainNav(page).getByRole("link", { name: "Start", exact: true })).toBeVisible();
  const waiting = entry(withAgents(page), "Anchor");
  await expect(waiting).toContainText("Space Crew · Open thread");

  // With agents → the asset's page: the open thread; "Resolve" ends the wait.
  await waiting.click();
  await expect(page).toHaveURL(/\/p\/space-crew\/a\/anchor\?tab=comments$/);
  await comments
    .getByRole("listitem")
    .filter({ hasText: "The rust is too orange" })
    .getByRole("button", { name: "Resolve" })
    .click();
  await expect(comments.getByText("The rust is too orange")).toBeHidden();
  await backToStart(page);
  await expect(withAgents(page).getByText("Nothing is waiting for an agent.")).toBeVisible();
  // Without an own open thread the reported fix applies again: the question is back.
  await expect(entry(questions(page), "Anchor")).toHaveText("AnchorFixes your feedback");
});

test("mentioned: Start → asset page → reply in the thread and resolve it; the entry leaves", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const hull = await comfy.createFile("space-crew", "Hull", {
    path: "hull.png",
    data: image(BLUE),
  });
  await comfy.createComment(hull.id, "@e2e-admin is the blue right?");

  await page.goto("/");
  await expect(entry(questions(page), "Hull")).toHaveText("HullMentions you");
  await entry(questions(page), "Hull").click();
  await expect(page).toHaveURL(/\/p\/space-crew\/a\/hull\?tab=comments$/);
  const comments = page.getByRole("region", { name: "Comments" });
  const thread = comments.getByRole("listitem").filter({ hasText: "is the blue right?" });
  await thread.getByRole("button", { name: "Reply", exact: true }).click();
  await comments.getByRole("combobox", { name: "Reply" }).fill("Yes, keep it.");
  await thread.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(thread.getByRole("list", { name: "Replies" })).toContainText("Yes, keep it.");
  // The reply alone keeps the thread open; only "Resolve" ends the question.
  await thread.getByRole("button", { name: "Resolve" }).click();
  await expect(comments.getByText("is the blue right?")).toBeHidden();

  await backToStart(page);
  await expect(questions(page).getByText("Nothing is waiting for you.")).toBeVisible();
});

test("candidates: Start → set page → Take; None fits with a reason → “With agents” (outcome) → set page → Take", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set: ship } = await comfy.createCandidateSet("space-crew", "Ship run 2", 3);
  // With a favorite the favorite applies: this set waits for nobody.
  const { set: wing } = await comfy.createCandidateSet("space-crew", "Wing run 1", 2);
  await comfy.setFavorite(wing.id, 1);
  const { set: hull } = await comfy.createCandidateSet("space-crew", "Hull run 1", 2);

  await page.goto("/");
  await expect(entry(questions(page), "Ship run 2")).toHaveText("Ship run 23 candidates");
  await expect(entry(questions(page), "Hull run 1")).toBeVisible();
  await expect(entry(questions(page), "Wing run 1")).toHaveCount(0);

  // Take on the set's page; after 5 s it is decided, and the start page no longer lists it.
  await entry(questions(page), "Ship run 2").click();
  await expect(page).toHaveURL(/\/p\/space-crew\/sets\/ship-run-2$/);
  const candidates = page.getByRole("list", { name: "Candidates" });
  await candidates.getByRole("button", { name: "Take candidate 1" }).click();
  await expect(heldNotice(page).filter({ hasText: "Taken: #1" })).toHaveAttribute(
    "data-state",
    "done",
    SENT,
  );
  expect((await data.candidateSet(ship.id)).decision).toMatchObject({ kind: "picked" });
  await backToStart(page);
  await expect(entry(questions(page), "Ship run 2")).toHaveCount(0);

  // None fits with a reason: the set goes to "With agents" (outcome, no follow-up set yet).
  await entry(questions(page), "Hull run 1").click();
  await expect(page.getByRole("region", { name: "Decision" })).toContainText("No pick yet");
  await page.keyboard.press("x");
  const dialog = page.getByRole("dialog", { name: "None fits" });
  await dialog.getByRole("button", { name: "Style" }).click();
  await dialog.getByRole("textbox", { name: /^Note for ComfyUI/ }).fill("Too much rust");
  await dialog.getByRole("button", { name: /^None fits/ }).click();
  await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SENT);
  await backToStart(page);
  await expect(questions(page).getByText("Nothing is waiting for you.")).toBeVisible();
  const outcome = entry(withAgents(page), "Hull run 1");
  await expect(outcome).toContainText("Space Crew · None fits");

  // With agents → the set's page: the decision is shown; Take replaces it, the wait ends.
  await outcome.click();
  await expect(page).toHaveURL(/\/p\/space-crew\/sets\/hull-run-1$/);
  await expect(page.getByRole("region", { name: "Decided" })).toContainText("Too much rust");
  await page
    .getByRole("list", { name: "Candidates" })
    .getByRole("button", { name: "Take candidate 2" })
    .click();
  await expect(heldNotice(page).filter({ hasText: "Taken: #2" })).toHaveAttribute(
    "data-state",
    "done",
    SENT,
  );
  await backToStart(page);
  await expect(withAgents(page).getByText("Nothing is waiting for an agent.")).toBeVisible();
  expect((await data.candidateSet(hull.id)).decision).toMatchObject({ kind: "picked" });
});

test("rejected: “With agents” → asset page → Approve ends the wait", async ({ page, baseURL }) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  const human = await seedAsHuman(page, baseURL);
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const door = await comfy.createFile("space-crew", "Door", { path: "door.png", data: image(RED) });
  unwrap(
    await human.client.api.POST("/assets/{id}/versions/{n}/status", {
      params: { path: { id: door.id, n: 1 } },
      body: { status: "rejected", reason: "Too red" },
    }),
  );

  await page.goto("/");
  const waiting = entry(withAgents(page), "Door");
  await expect(waiting).toContainText("Space Crew · Rejected");
  await waiting.click();
  await expect(page).toHaveURL(/\/p\/space-crew\/a\/door$/);
  await page
    .getByRole("group", { name: "Status of version 1" })
    .getByRole("button", { name: "Approve" })
    .click();
  await expect(
    page
      .getByRole("group", { name: "Status of version 1" })
      .getByRole("button", { name: "Approve" }),
  ).toHaveCount(0);
  await backToStart(page);
  await expect(withAgents(page).getByText("Nothing is waiting for an agent.")).toBeVisible();
});

test("wall: tiles with strip, legend and “Start pass”; empty projects as chips; New project; archived projects come back", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  const space = await data.createProject("Space Crew");
  await data.createProject("Moon Base");
  const old = await data.createProject("Old Stuff");
  unwrap(
    await data.client.api.POST("/projects/{project}/archive", {
      params: { path: { project: old.id } },
    }),
  );
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  for (const name of ["Hull", "Anchor"]) {
    await comfy.createFile("space-crew", name, {
      path: `${name.toLowerCase()}.png`,
      data: image(BLUE),
    });
  }

  await page.goto("/");
  await expect(page.getByText(/2 new in 1 project$/)).toBeVisible();
  const wall = page.getByRole("list", { name: "Projects" });
  const tile = wall
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "Space Crew" }) });
  await expect(tile).toHaveAttribute("data-crate", space.color);
  await expect(tile.locator("[data-slot=inventory-strip] [data-tone=new]")).toHaveCount(2);
  await expect(tile.locator("[data-slot=inventory-legend]")).toHaveText("2 Newno game sync");
  const pass = tile.getByRole("link", { name: /^Start pass/ });
  await expect(pass).toHaveAttribute("href", "/p/space-crew/pass");
  const empty = page.getByRole("list", { name: "Empty" });
  await expect(empty.getByRole("link")).toHaveText(["Moon Base"]);

  // New project (global admin): afterwards it is under "Empty" and counted among the empty ones in the sidebar.
  await page.getByRole("button", { name: "New project" }).click();
  const create = page.getByRole("dialog", { name: "New project" });
  await create.getByLabel("Name").fill("Asteroids");
  await create.getByRole("button", { name: "Save" }).click();
  await expect(create).toBeHidden();
  await expect(empty.getByRole("link", { name: "Asteroids" })).toBeVisible();
  await expect(projectNav(page).getByRole("link", { name: "2 empty projects" })).toBeVisible();

  // Archived (1): collapsed; Restore brings the project back.
  await page.getByText("Archived (1)").click();
  await page.getByRole("button", { name: "Restore Old Stuff" }).click();
  await expect(page.getByText(/^Archived/)).toHaveCount(0);
  await expect(empty.getByRole("link", { name: "Old Stuff" })).toBeVisible();
  await expect(projectNav(page).getByRole("link", { name: "3 empty projects" })).toBeVisible();

  // A click on the tile opens the project.
  await tile.getByRole("link", { name: "Space Crew" }).click();
  await expect(page).toHaveURL(/\/p\/space-crew$/);
});

test("the search field jumps to the library with ↵", async ({ page, baseURL }) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Crew");
  await page.goto("/");
  await page.getByRole("searchbox", { name: "Search the library" }).fill("anchor");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/library\?q=anchor$/);
});

test("redirects: /projekte and /?side=… to the start, /?entry=<project>/<asset> to the asset page", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  await data.createFile("space-crew", "Anchor", { path: "anchor.png", data: image(RED) });

  await page.goto("/projekte");
  await expect(startHeading(page)).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/?side=agents&project=space-crew");
  await expect(startHeading(page)).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/?entry=space-crew%2Fanchor");
  await expect(page).toHaveURL(/\/p\/space-crew\/a\/anchor$/);
  await expect(page.getByRole("heading", { name: "Anchor", level: 1 })).toBeVisible();
});

/** There is no assignment or due date anywhere: neither the start page nor the `GET /inbox` API knows them. */
test("nothing is assigned and nothing is due", async ({ page, baseURL }) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  const human = await seedAsHuman(page, baseURL);
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const asset = await comfy.createFile("space-crew", "Anchor", {
    path: "anchor.png",
    data: image(RED),
  });
  await reportFix(human, comfy, asset.id, 1);

  await page.goto("/");
  await expect(entry(questions(page), "Anchor")).toBeVisible();
  const text = (await page.locator("main").innerText()).toLowerCase();
  expect(text).not.toMatch(/assign|due date|deadline|overdue/);

  const response = await page.request.get("/api/v1/inbox?side=me");
  expect(response.status()).toBe(200);
  const [item] = (await response.json()).items as Record<string, unknown>[];
  expect(Object.keys(item ?? {}).filter((key) => /assign|due|deadline/i.test(key))).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("start: one column with 0 projects, with empty projects and with more than 50 questions; nothing sticks out", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await setupAdmin(page);
    await page.goto("/");
    await expect(page.getByText("No projects yet")).toBeVisible();
    await expect(questions(page).getByText("Nothing is waiting for you.")).toBeVisible();
    await expectPhoneFit(page, "start, no projects");

    const data = seed(baseURL);
    await data.createProject("A project with a very long name that does not fit on one line");
    await data.createProject("Moon Base");
    await page.reload();
    await expect(page.getByRole("list", { name: "Empty" }).getByRole("link")).toHaveCount(2);
    await expectPhoneFit(page, "start, empty projects");

    // 55 questions: 55 assets with a mention; the second page loads at the end of the card.
    const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
    for (let i = 0; i < 55; i++) {
      const asset = await comfy.createFile("moon-base", `Crater ${i}`, {
        path: `crater-${i}.png`,
        data: image(BLUE),
      });
      await comfy.createComment(asset.id, "@e2e-admin look");
    }
    await page.reload();
    await expect(
      questions(page).getByRole("heading", { name: "Questions for you 55" }),
    ).toBeVisible();
    const links = questions(page).getByRole("link");
    await expect(links).toHaveCount(50);
    await links.last().scrollIntoViewIfNeeded();
    await expect(links).toHaveCount(55);
    await expectPhoneFit(page, "start, 55 questions");

    // One column: the wall before the side column, both as wide as the screen.
    const wall = await page.getByRole("list", { name: "Projects" }).boundingBox();
    const side = await questions(page).boundingBox();
    expect(wall && side && wall.y < side.y && side.x >= 0 && side.x + side.width <= 390).toBe(true);
  });
});
