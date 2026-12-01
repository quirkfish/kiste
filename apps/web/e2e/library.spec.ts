import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { unwrap } from "@kiste/api";
import type { Locator } from "@playwright/test";
import { seed, seedAsAgent, seedAsHuman, setupAdmin } from "./data.ts";
import { ADMIN_TOKEN, expect, test } from "./fixtures.ts";
import { box, hitRow, libraryFilters } from "./helpers.ts";

const CLI = fileURLToPath(new URL("../../../packages/cli/src/index.ts", import.meta.url));

// The clipboard belongs to the page that copied; the test reads it back.
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const wav = (name: string) => ({
  path: `${name.toLowerCase()}.wav`,
  data: new Blob([`RIFF ${name}`], { type: "audio/wav" }),
});

type Status = "approved" | "review" | "rejected";

/** The shape of a mark as the browser draws it: circle, rounded square or square. */
const shapeOf = (mark: Locator) =>
  mark.evaluate((el) => {
    const { width } = el.getBoundingClientRect();
    const radius = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius);
    if (radius >= width / 2) return "circle";
    return radius > 0 ? "rounded square" : "square";
  });

/**
 * Soundtrack for a game in space, as an agent files it: description and tags carry the search. Two approved (one with
 * two of the three searched words), one in review, one draft, one rejected.
 */
async function seedMusic(baseURL: string) {
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  const make = async (name: string, description: string, tags: string[], status?: Status) => {
    const asset = await data.createFile("space-crew", name, wav(name), tags);
    unwrap(
      await data.client.api.PATCH("/assets/{id}", {
        params: { path: { id: asset.id } },
        body: { description },
      }),
    );
    if (status) {
      unwrap(
        await data.client.api.POST("/assets/{id}/versions/{n}/status", {
          params: { path: { id: asset.id, n: 1 } },
          body: { status },
        }),
      );
    }
    return asset;
  };
  await make(
    "Hangar-Ambience",
    "A calm ambient bed for the hangar, cosmic atmosphere.",
    ["audio/ambient", "calm", "cosmic"],
    "approved",
  );
  await make(
    "Warehouse-Drone",
    "Drone layer for the warehouse, sounds cosmic.",
    ["audio/drone"],
    "approved",
  );
  await make("Cosmic-Drone", "Dark drone layer for suspense scenes.", ["audio/drone"], "review");
  await make("Title-Theme", "Main theme, epic. Soundtrack for the title screen.", []);
  await make(
    "Calm Waves",
    "Calm soundtrack, cosmic, but far too loud.",
    ["audio/ambient"],
    "rejected",
  );
  // Name, description and tags are searchable at once; the search still waits for the server's state.
  await expect
    .poll(async () => (await data.search({ q: "cosmic", match: "any", kind: "any" })).length)
    .toBe(4);
  return data;
}

/** Splits the shown command into words as the shell would: single and double quotes hold together. */
const wordsOf = (command: string) =>
  [...command.matchAll(/"([^"]*)"|'((?:[^']|'\\'')*)'|(\S+)/g)].map(
    (m) => m[1] ?? m[2]?.replaceAll("'\\''", "'") ?? m[3] ?? "",
  );

/** Runs the shown command with the real CLI (`--json`) and returns the names of the hits in their order. */
async function namesFromCli(command: string, server: string) {
  const [kiste, ...args] = wordsOf(command);
  expect(kiste).toBe("kiste");
  const { stdout } = await promisify(execFile)(process.execPath, [CLI, ...args, "--json"], {
    env: { ...process.env, KISTE_SERVER: server, KISTE_TOKEN: ADMIN_TOKEN },
  });
  return (JSON.parse(stdout).items as { name: string }[]).map((hit) => hit.name);
}

test("library: search by need finds assets with only some of the words, approved first; the agent command asks the same", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000); // Starting the real CLI adds to it.
  await setupAdmin(page);
  await seedMusic(baseURL);

  // With a search term relevance applies otherwise; this test checks "Approved first".
  await page.goto("/bibliothek?sort=approved");
  const names = page.locator("main [data-hit-name]");
  await expect(names).toHaveCount(4); // the rejected asset is hidden
  await page.getByRole("searchbox", { name: "Search text" }).fill("soundtrack calm cosmic");
  await expect(page).toHaveURL(/\/bibliothek\?.*q=soundtrack(\+|%20)calm(\+|%20)cosmic/);

  // The asset with two of the three words comes first (approved, more words), then the one with one, then the one in
  // review, then the draft.
  await expect(names).toHaveText([
    "Hangar-Ambience",
    "Warehouse-Drone",
    "Cosmic-Drone",
    "Title-Theme",
  ]);
  const hangar = hitRow(page, "Hangar-Ambience");
  await expect(hangar.locator("mark").first()).toBeVisible();
  await expect(hangar.getByText(/^Matches in .*description/)).toBeVisible();
  await expect(hangar.getByText("Approved")).toBeVisible();
  await expect(hitRow(page, "Title-Theme").getByText("Draft")).toBeVisible();
  // The rejected asset even matches all three words but stays hidden; the notice says so.
  await expect(page.getByText("1 rejected hit hidden")).toBeVisible();
  await expect(page.getByText("2 approved")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sort by: Approved first" })).toBeVisible();

  // The shown command asks the same: the real CLI returns the same hits in the same order with it (the UI only hides
  // the rejected one, which the CLI, like the API, puts at the end).
  const command = await page
    .getByRole("region", { name: "Agent view" })
    .locator("code")
    .innerText();
  expect(command).toBe('kiste search "soundtrack calm cosmic" --any --sort approved --kind any');
  const fromCli = await namesFromCli(command, baseURL);
  expect(fromCli.slice(0, -1)).toEqual(await names.allTextContents());
  expect(fromCli.at(-1)).toBe("Calm Waves");
});

test("library: select hits, copy the references, download one; the brief takes the references", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedMusic(baseURL);
  await page.goto("/bibliothek?q=cosmic");
  await expect(page.locator("main [data-hit-name]")).toHaveCount(3);

  await page.getByRole("checkbox", { name: "Select Hangar-Ambience" }).check();
  const bar = page.getByRole("region", { name: "Selection" });
  await expect(bar.getByText("1 selected")).toBeVisible();
  // One asset: download returns the main file.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    bar.getByRole("link", { name: "Download" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("hangar-ambience.wav");

  await page.getByRole("checkbox", { name: "Select Cosmic-Drone" }).check();
  await expect(bar.getByText("2 selected")).toBeVisible();
  await expect(bar.getByRole("link", { name: "Download" })).toBeHidden();
  await expect(bar.getByRole("button", { name: "Download" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await bar.getByRole("button", { name: "Copy reference" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "space-crew/hangar-ambience\nspace-crew/cosmic-drone",
  );

  // "Nothing suitable?": a brief from search text and references, editable, copyable; Kiste starts nothing.
  const brief = page.getByRole("textbox", { name: "Brief" });
  await expect(brief).toHaveValue(
    [
      "Create a new asset: cosmic",
      "References (for orientation, do not copy): space-crew/hangar-ambience, space-crew/cosmic-drone",
      'Deliver the results as a candidate set in Kiste: kiste set create space-crew "<name>, run 1"',
    ].join("\n"),
  );
  await brief.fill("My version");
  await page.getByRole("button", { name: "Copy brief" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("My version");
  await expect(page.getByText("Nothing is assigned or started.")).toBeVisible();

  await bar.getByRole("button", { name: "Clear selection" }).click();
  await expect(bar).toBeHidden();
});

test("library: usable with the keyboard alone — search, hits, selection, preview with the space bar", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedMusic(baseURL);
  await page.goto("/bibliothek?view=list&sort=approved");
  const names = page.locator("main [data-hit-name]");
  await expect(names).toHaveCount(4);

  // ⌘K/Ctrl+K into the search field, ↓ to the hits.
  await page.keyboard.press("Control+K");
  await page.keyboard.type("cosmic");
  await expect(names).toHaveCount(3);
  await page.keyboard.press("ArrowDown");
  await expect(names.first()).toBeFocused();

  // x selects and announces it; j moves the focus to the next hit.
  await page.keyboard.press("x");
  const bar = page.getByRole("region", { name: "Selection" });
  await expect(bar.getByText("1 selected")).toBeVisible();
  await expect(
    page.locator("[aria-live]", { hasText: "1 selected: Hangar-Ambience" }),
  ).toBeAttached();
  await page.keyboard.press("j");
  await expect(names.nth(1)).toBeFocused();
  await expect(hitRow(page, "Warehouse-Drone")).toHaveAttribute("aria-current", "true");
  await expect(hitRow(page, "Hangar-Ambience")).not.toHaveAttribute("aria-current", "true");

  // The space bar shows the preview of the hit at the cursor, the focus stays in the list; Esc closes it.
  await page.keyboard.press(" ");
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview.getByRole("heading", { name: "Warehouse-Drone" })).toBeVisible();
  await expect(names.nth(1)).toBeFocused();
  await page.keyboard.press("k");
  await expect(preview.getByRole("heading", { name: "Hangar-Ambience" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();

  // The button in the row opens the preview with the focus inside; Esc brings it back to the button.
  const opener = page.getByRole("button", { name: "Preview of Cosmic-Drone" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(preview.getByRole("heading", { name: "Cosmic-Drone" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(opener).toBeFocused();

  // Enter on the link opens the asset.
  await names.first().focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/p\/space-crew\/a\/hangar-ambience$/);
});

test("library: recently viewed shows the assets opened last, only without a search text", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedMusic(baseURL);

  await page.goto("/bibliothek");
  await expect(page.locator("main [data-hit-name]")).toHaveCount(4);
  await expect(page.getByRole("region", { name: "Recently viewed" })).toBeHidden();

  // Open the asset, then go back: the asset page remembered it.
  await hitRow(page, "Title-Theme").getByRole("link", { name: "Title-Theme" }).click();
  await expect(page.getByRole("heading", { name: "Title-Theme", level: 1 })).toBeVisible();
  await page.goBack();
  const recent = page.getByRole("region", { name: "Recently viewed" });
  await expect(recent.getByRole("link", { name: "Title-Theme" })).toHaveAttribute(
    "href",
    "/p/space-crew/a/title-theme",
  );
  await page.getByRole("searchbox", { name: "Search text" }).fill("cosmic");
  await expect(recent).toBeHidden();
});

test("library: a page of sets needs no request per set; the creator shows by shape, the pick comes with the hit", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await setupAdmin(page);
  const admin = seed(baseURL);
  await admin.createProject("Space Crew");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const human = await seedAsHuman(page, baseURL);
  // One asset each from a human, an agent and the admin token (no user); plus an agent set with five candidates, of
  // which it made #3 the favorite (ADR 0020): that is the pick, and its target is one more asset in the list.
  await human.createNote("space-crew", "Human-Note");
  await comfy.createNote("space-crew", "Agent-Note");
  await admin.createNote("space-crew", "Token-Note");
  const { set } = await comfy.createCandidateSet("space-crew", "Wing", 5);
  await comfy.setFavorite(set.id, 3);

  const setRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/v1/candidate-sets/")) setRequests.push(pathname);
  });
  await page.goto("/bibliothek?view=list");
  await expect(page.locator("main [data-hit-name]")).toHaveCount(5);

  // Table: a "Creator" column; the agent is a rounded square, the human a circle, without a user there is no mark.
  await expect(page.getByRole("columnheader", { name: "Creator" })).toBeVisible();
  const agentMark = hitRow(page, "Agent-Note").getByRole("img", { name: "Agent" });
  await expect(hitRow(page, "Agent-Note").getByText("ComfyUI")).toBeVisible();
  expect(await shapeOf(agentMark)).toBe("rounded square");
  const humanMark = hitRow(page, "Human-Note").getByRole("img", { name: "Person" });
  await expect(hitRow(page, "Human-Note").getByText("E2E Admin")).toBeVisible();
  expect(await shapeOf(humanMark)).toBe("circle");
  await expect(hitRow(page, "Token-Note").getByRole("img")).toHaveCount(0);
  // The set carries the creator of its first candidate and the pick; without a decision it is the agent's favorite.
  const wing = hitRow(page, "Wing").filter({ hasText: "Candidate set" });
  await expect(wing.getByRole("img", { name: "Agent" })).toBeVisible();
  await expect(wing.getByText("Agent's favorite: #3")).toBeVisible();
  await expect(wing.getByText(/Picked/)).toHaveCount(0);

  // The grid shows the creator as well.
  await page.getByRole("radio", { name: "Grid" }).click();
  await expect(page).toHaveURL(/\/bibliothek$/);
  const card = hitRow(page, "Agent-Note");
  await expect(card.getByText("ComfyUI")).toBeVisible();
  expect(await shapeOf(card.getByRole("img", { name: "Agent" }))).toBe("rounded square");
  expect(await shapeOf(hitRow(page, "Human-Note").getByRole("img", { name: "Person" }))).toBe(
    "circle",
  );

  // A set's preview comes from the hit, and none of these pages made a request per set.
  await page.getByRole("radio", { name: "List" }).click();
  await wing.getByRole("button", { name: "Preview of Wing" }).click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview.getByText("Agent's favorite: #3")).toBeVisible();
  await expect(preview.getByText("ComfyUI")).toBeVisible();
  expect(setRequests).toEqual([]);
});

test("library: the preview shows an image, text, a 3D model and the number of candidates of a set", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90_000); // Background jobs and WebGL need time on a slow runner.
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  await data.createImage("space-crew", "Hull", ["ship"]);
  await data.createNote("space-crew", "Note");
  await data.createBox("space-crew", "Cube");
  await data.createCandidateSet("space-crew", "Wing", 5);
  // Prompt and thumbnail come from background jobs.
  await expect.poll(async () => (await data.search({ q: "spaceship" })).length).toBe(1);
  await expect
    .poll(async () => (await data.search({ q: "hull" }))[0]?.thumbnailSha256)
    .toBeTruthy();

  await page.goto("/bibliothek?view=list");
  await expect(page.locator("main [data-hit-name]")).toHaveCount(4);
  const preview = page.getByRole("complementary", { name: "Preview" });
  const open = (name: string) => page.getByRole("button", { name: `Preview of ${name}` }).click();

  // Image: the image itself, size and prompt from the extracted metadata, the reference to copy.
  await open("Hull");
  const image = preview.getByRole("img", { name: "Hull" });
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 20_000 })
    .toBeGreaterThan(0);
  // The image stands on the stage (ADR 0029, section 5): dark and neutral, also in the light theme.
  const stage = preview.locator("[data-slot=stage]");
  await expect(stage.getByRole("img", { name: "Hull" })).toBeVisible();
  expect(await stage.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    "rgb(13, 13, 15)",
  );
  await expect(
    preview.getByText("lowpoly spaceship hull, orange paint, studio light"),
  ).toBeVisible();
  await expect(preview.getByText("space-crew/hull")).toBeVisible();
  await preview.getByRole("button", { name: "Copy reference" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("space-crew/hull");

  // Text: the first lines.
  await open("Note");
  await expect(preview.getByRole("heading", { name: "Note" })).toBeVisible();
  await expect(preview.locator("pre")).toHaveText("Note");
  // Text stays a reading area in the shell, without a stage.
  await expect(preview.locator("[data-slot=stage]")).toHaveCount(0);

  // 3D: the existing viewer, small and with the turntable running.
  await open("Cube");
  await expect(preview.getByRole("application")).toBeVisible({ timeout: 20_000 });
  await expect(preview.locator("[data-slot=stage][role=application]")).toBeVisible();
  await expect(preview.getByRole("button", { name: "Turntable" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect((await box(preview.getByRole("application"))).height).toBeLessThanOrEqual(260);

  // Set: the number of candidates (from the hit; no favorite, no pick), the link leads to the set's page.
  await open("Wing");
  await expect(preview.getByText("5 candidates", { exact: true })).toBeVisible();
  await expect(hitRow(page, "Wing").getByText(/Picked/)).toHaveCount(0);
  await preview.getByRole("link", { name: "Open contact sheet" }).click();
  await expect(page).toHaveURL(/\/p\/space-crew\/sets\/wing$/);
});

test("library: grid view, the kind of hits and the facets live in the address", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = await seedMusic(baseURL);
  await data.createCandidateSet("space-crew", "Wing", 3);

  await page.goto("/bibliothek?view=list");
  await expect(page.getByRole("table", { name: "Hits" })).toBeVisible();
  await expect(hitRow(page, "Wing").getByText("Candidate set")).toBeVisible();

  await page.getByRole("radio", { name: "Grid" }).click();
  await expect(page).toHaveURL(/\/bibliothek$/);
  await expect(page.getByRole("table")).toBeHidden();
  await expect(hitRow(page, "Hangar-Ambience").getByText("Approved")).toBeVisible();
  await hitRow(page, "Cosmic-Drone").getByRole("checkbox").check();
  await expect(
    page.getByRole("region", { name: "Selection" }).getByText("1 selected"),
  ).toBeVisible();

  await (await libraryFilters(page))
    .getByRole("radiogroup", { name: "Kind" })
    .getByRole("radio", { name: "Sets", exact: true })
    .click();
  await expect(page).toHaveURL(/\/bibliothek\?kind=candidate_set$/);
  await expect(page.locator("main [data-hit-name]")).toHaveText(["Wing"]);
  await page.reload();
  await expect(page.getByRole("button", { name: "Remove filter Kind: Sets" })).toBeVisible();
  await expect(page.locator("main [data-hit-name]")).toHaveText(["Wing"]);
});

test("library on a phone: a list instead of a table, the preview is a sheet from below, nothing scrolls sideways", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setupAdmin(page);
  await seedMusic(baseURL);
  await page.goto("/bibliothek?q=cosmic&view=list");
  await expect(page.locator("main [data-hit-name]")).toHaveCount(3);
  const overflows = () =>
    page.evaluate(() => document.querySelector("main")?.scrollWidth !== window.innerWidth);
  expect(await overflows()).toBe(false);

  // One column: no header row, name and status are stacked.
  await expect(page.getByRole("columnheader")).toHaveCount(0);
  const hangar = hitRow(page, "Hangar-Ambience");
  const name = await box(hangar.getByRole("link", { name: "Hangar-Ambience" }));
  const status = await box(hangar.getByText("Approved"));
  expect(Math.abs(name.x - status.x)).toBeLessThan(2);
  expect(status.y).toBeGreaterThan(name.y);
  // The targets are at least 44 px on the phone too.
  const checkbox = await box(hangar.getByRole("checkbox").locator(".."));
  expect(checkbox.width).toBeGreaterThanOrEqual(44);
  expect(checkbox.height).toBeGreaterThanOrEqual(44);

  // The preview comes as a sheet from below, across the full width; a tap beside it closes it.
  await page.getByRole("button", { name: "Preview of Hangar-Ambience" }).click();
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview.getByRole("heading", { name: "Hangar-Ambience" })).toBeVisible();
  const sheet = await box(preview);
  expect(sheet.x).toBeLessThan(1);
  expect(sheet.width).toBeGreaterThan(388);
  expect(sheet.y + sheet.height).toBeGreaterThan(843);
  expect(sheet.height).toBeLessThanOrEqual(844 * 0.85 + 1);
  expect(await overflows()).toBe(false);
  await page.mouse.click(195, 30);
  await expect(preview).toBeHidden();
});
