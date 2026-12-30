import type { Page } from "@playwright/test";
import { expect, PLAIN_HTTP, setupCommand, test } from "./fixtures.ts";

test.use(PLAIN_HTTP);

// Credentials only for this test's throwaway server.
const PASSWORD = "e2e-password-1234";

/** What Ctrl+V inserts. `navigator.clipboard` does not exist here, so the test pastes into a field like a human. */
async function pasted(page: Page): Promise<string> {
  const sink = await page.context().newPage();
  await sink.setContent('<textarea aria-label="Paste"></textarea>');
  await sink.getByLabel("Paste").press("ControlOrMeta+v");
  const text = await sink.getByLabel("Paste").inputValue();
  await sink.close();
  return text;
}

/** Creates the first account through the link the setup command prints. */
async function openSetupLink(page: Page, server: { url: string; dataDir: string }) {
  const link = (await setupCommand(server, "--url", server.url)).match(/http\S+/)?.[0] ?? "";
  expect(link).toMatch(/^http:\/\/kiste\.test:\d+\/setup#[0-9A-Z-]{14}$/);
  // Many open the address first and paste the link into the same tab: only the fragment changes, nothing reloads.
  await page.goto("/");
  await expect(page.getByLabel("Setup code")).toBeVisible();
  await page.goto(link);
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel("Name", { exact: true }).fill("Robin Müller");
  await expect(page.getByLabel("Username")).toHaveValue("robin-mueller");
  await expect(page.getByLabel("Setup code")).toBeHidden();
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Repeat password").fill(PASSWORD);
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(page.getByText("@robin-mueller")).toBeVisible();
}

const connectHeading = (page: Page) => page.getByRole("heading", { name: "Connect your agent" });

test("out of the box over plain http: setup link, then connect an agent with one copied text", async ({
  page,
  server,
}) => {
  await openSetupLink(page, server);
  expect(await page.evaluate(() => isSecureContext)).toBe(false);

  await expect(connectHeading(page)).toBeVisible();
  await page.getByRole("button", { name: "Connect agent" }).click();
  await page.getByRole("button", { name: "Next" }).click();
  const dialog = page.getByRole("dialog", { name: "Give this text to Claude Code" });
  await expect(dialog.getByText("Waiting for Claude Code to get in touch …")).toBeVisible();
  await dialog.getByRole("button", { name: "Copy text" }).click();
  const text = await pasted(page);
  const [, url, token] =
    text.match(/^claude mcp add .* kiste (\S+) --header "Authorization: Bearer (\S+)"$/m) ?? [];
  expect(url).toBe(`${server.url}/mcp`);

  // The agent follows the text; the server does not know the name `kiste.test`, only this browser does.
  const res = await fetch(`http://127.0.0.1:${new URL(server.url).port}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  expect(res.status).toBe(200);
  await expect(dialog.getByText("Claude Code is connected")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("No projects yet")).toBeVisible();
  await expect(connectHeading(page)).toBeHidden();
});

test("an agent that set Kiste up is connected already: the start page asks for nothing", async ({
  page,
  server,
}) => {
  const token = await setupCommand(server, "token", "Claude Code");
  expect(token).toMatch(/^kiste_[\w-]{43}$/);
  // docs/agent-setup.md has every agent use its token once, before the person creates the account.
  const res = await fetch(`http://127.0.0.1:${new URL(server.url).port}/api/v1/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status).toBe(200);
  await openSetupLink(page, server);
  await expect(page.getByText("No projects yet")).toBeVisible();
  await expect(connectHeading(page)).toBeHidden();
});

test("an outdated setup link on a phone: the message is on the screen, at the code it asks for", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto("/setup#AAAA-AAAA-AAAA");
  await page.getByLabel("Name", { exact: true }).fill("Robin");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Repeat password").fill(PASSWORD);
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(page.getByRole("alert")).toContainText("This setup code is not right");
  await expect(page.getByLabel("Setup code")).toBeFocused();
  await expect(page.getByRole("alert")).toBeInViewport();
});

test("over plain http a token is copied out of the dialog", async ({ page, server }) => {
  await openSetupLink(page, server);
  await page.goto("/tokens");
  await page.getByRole("button", { name: "New token" }).click();
  await page.getByRole("button", { name: "Create token" }).click();
  const dialog = page.getByRole("dialog", { name: "Token created" });
  const token = await dialog.locator("code").first().innerText();
  expect(token).toMatch(/^kiste_/);
  await dialog.getByRole("button", { name: "Copy token" }).click();
  await expect(dialog.getByText("Copied").first()).toBeVisible();
  expect(await pasted(page)).toBe(token);
  await dialog.getByRole("button", { name: "Copy the MCP command" }).click();
  expect(await pasted(page)).toContain(`/mcp --header "Authorization: Bearer ${token}"`);
});
