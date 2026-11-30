import { createKisteClient, unwrap } from "@kiste/api";
import type { Locator, Page } from "@playwright/test";
import { ADMIN, seed, setupAdmin } from "./data.ts";
import { inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";

const TOKEN = /^kiste_[A-Za-z0-9_-]{43}$/;
const card = (page: Page, name: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name, level: 2, exact: true }) });
const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

/** Statuscode eines Requests mit dem Token, ohne Cookies: Er gilt nur, was das Token selbst darf. */
async function status(baseURL: string, token: string, path = "/auth/me", method = "GET") {
  const res = await fetch(`${baseURL}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.status;
}

/** Legt im offenen Dialog das Token an und liefert seinen Klartext aus der einmaligen Anzeige. */
async function readToken(dialog: Locator) {
  await expect(dialog).toContainText("Token created");
  const token = (await dialog.getByText(TOKEN).textContent()) ?? "";
  expect(token).toMatch(TOKEN);
  return token;
}

/**
 * Der Weg aus dem Ticket: Admin legt einen Agenten an, erzeugt ein Token mit Scopes und Projekt, das Token funktioniert
 * gegen die API (nur mit seinen Rechten und seinem Projekt), nach dem Schließen ist es nirgends mehr zu sehen, die Liste
 * zeigt Präfix und letzte Nutzung; widerrufen mit Rückfrage, danach antwortet die API mit 401.
 */
test("agent → token → the token works against the API → revoke → 401", async ({
  page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
  await setupAdmin(page);
  const data = seed(baseURL);
  const moon = await data.createProject("Moon Base");
  await data.createProject("Space Boys");

  await page.goto("/");
  await page.getByRole("button", { name: "User menu" }).click();
  await page.getByRole("menuitem", { name: "Administration" }).click();
  await expect(page).toHaveURL(/\/admin\/users$/);
  await page
    .getByRole("navigation", { name: "Administration" })
    .getByRole("link", { name: "Agents" })
    .click();
  await expect(page).toHaveURL(/\/admin\/agents$/);
  await expect(page.getByText("No agents yet")).toBeVisible();

  // Agent anlegen: Der Handle folgt dem Namen.
  await page.getByRole("button", { name: "New agent" }).click();
  const agentDialog = page.getByRole("dialog", { name: "New agent" });
  await agentDialog.getByLabel("Name").fill("Comfy Bot");
  await expect(agentDialog.getByLabel("Handle")).toHaveValue("comfy-bot");
  await agentDialog.getByRole("button", { name: "Save" }).click();
  await expect(agentDialog).toBeHidden();
  const comfy = card(page, "Comfy Bot");
  await expect(comfy.getByText("@comfy-bot")).toBeVisible();
  await expect(comfy.getByText("never active")).toBeVisible();

  // Token ohne „Comment“ (vorbelegt sind alle drei Scopes) und nur für Moon Base.
  await comfy.getByRole("button", { name: "Tokens of Comfy Bot" }).click();
  await expect(comfy.getByText("No tokens yet")).toBeVisible();
  await comfy.getByRole("button", { name: "New token" }).click();
  const dialog = page.getByRole("dialog", { name: "New token for Comfy Bot" });
  await expect(dialog.getByLabel("Name")).toHaveValue(/^Comfy Bot \d{4}-\d{2}-\d{2}$/);
  await dialog.getByLabel("Name").fill("Workstation");
  await expect(dialog.getByRole("checkbox", { name: /^Write/ })).toBeChecked();
  await dialog.getByRole("checkbox", { name: /^Comment/ }).uncheck();
  await dialog.getByRole("checkbox", { name: "Moon Base" }).check();
  await dialog.getByRole("button", { name: "Create token" }).click();

  // Einmalige Anzeige: Token, drei Schnipsel mit der Adresse dieser Kiste, Kopieren in die echte Zwischenablage.
  const shown = page.getByRole("dialog", { name: "Token created" });
  const token = await readToken(shown);
  await expect(shown.getByText(`kiste login ${baseURL}`, { exact: true })).toBeVisible();
  await expect(
    shown.getByText(`KISTE_SERVER=${baseURL} KISTE_TOKEN=${token}`, { exact: true }),
  ).toBeVisible();
  await expect(
    shown.getByText(
      `claude mcp add --transport http kiste ${baseURL}/mcp --header "Authorization: Bearer ${token}"`,
      { exact: true },
    ),
  ).toBeVisible();
  await shown.getByRole("button", { name: "Copy token" }).click();
  await expect(shown.getByText("Copied").first()).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token);
  await shown.getByRole("button", { name: "Copy the MCP command" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    `claude mcp add --transport http kiste ${baseURL}/mcp --header "Authorization: Bearer ${token}"`,
  );

  // Das Token funktioniert, mit genau seinen Rechten: als Agent, nie Admin, nur Moon Base, lesen und schreiben.
  const agentClient = createKisteClient({ baseUrl: baseURL, token });
  const me = unwrap(await agentClient.api.GET("/auth/me"));
  expect(me).toMatchObject({
    auth: "token",
    user: { handle: "comfy-bot", kind: "agent", isAdmin: false },
    isAdmin: false,
    scopes: ["read", "write"],
    allProjects: false,
    projects: [{ id: moon.id, slug: "moon-base", role: "editor" }],
    token: { name: "Workstation" },
  });
  expect(unwrap(await agentClient.api.GET("/projects")).items.map((p) => p.slug)).toEqual([
    "moon-base",
  ]);
  const blob = await agentClient.uploadBlob(new Blob(["Notiz"], { type: "text/plain" }));
  const file = { path: "notiz.txt", sha256: blob.sha256, role: "main" as const };
  const created = await agentClient.api.POST("/assets", {
    body: { project: "moon-base", name: "Note", version: { files: [file] } },
  });
  expect(created.response.status).toBe(201);
  const foreign = await agentClient.api.POST("/assets", {
    body: { project: "space-boys", name: "Note", version: { files: [file] } },
  });
  expect(foreign.response.status).toBe(404);
  // Ohne „comment“ kein Kommentar, und ein Token verwaltet keine Agenten.
  expect(await status(baseURL, token, `/assets/${created.data?.id}/comments`, "POST")).toBe(403);
  expect(await status(baseURL, token, "/agents")).toBe(403);

  // Schließen: Das Token ist nirgends mehr, auch nicht nach dem Neuladen; die Liste hat nur das Präfix.
  await shown.getByRole("button", { name: "Done" }).click();
  await expect(shown).toBeHidden();
  await expect(page.getByText(token)).toHaveCount(0);
  await page.reload();
  await card(page, "Comfy Bot").getByRole("button", { name: "Tokens of Comfy Bot" }).click();
  await expect(page.getByText(token)).toHaveCount(0);
  expect(await page.content()).not.toContain(token);
  const workstation = comfy.getByRole("listitem").filter({ hasText: "Workstation" });
  await expect(workstation.getByText(`kiste_${token.slice(6, 14)}…`)).toBeVisible();
  await expect(workstation).toContainText("Moon Base");
  await expect(workstation).toContainText("ReadWrite");
  await expect(workstation).toContainText(/Last used\s*(this minute|1 minute ago)/);
  // Die letzte Aktivität des Agenten sehen globale Admins hier (ADR 0029; früher in der Seitenleiste).
  await expect(comfy.getByText(/^last active (this minute|1 minute ago)$/)).toBeVisible();

  // Widerrufen fragt nach, danach gilt das Token sofort nicht mehr.
  await workstation.getByRole("button", { name: "Revoke token Workstation" }).click();
  const confirm = page.getByRole("dialog", { name: "Revoke token “Workstation”?" });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  expect(await status(baseURL, token)).toBe(200);
  await workstation.getByRole("button", { name: "Revoke token Workstation" }).click();
  await confirm.getByRole("button", { name: "Revoke token" }).click();
  await expect(confirm).toBeHidden();
  await expect(workstation.getByText("Revoked").first()).toBeVisible();
  await expect(workstation.getByRole("button")).toHaveCount(0);
  await expect(workstation).toBeFocused();
  expect(await status(baseURL, token)).toBe(401);
  expect(await status(baseURL, token, "/projects")).toBe(401);

  // Deaktivieren: Der Agent ist weg aus der Liste der Benutzer, ein neues Token gibt es nicht.
  await comfy.getByRole("button", { name: "Disable Comfy Bot" }).click();
  await page
    .getByRole("dialog", { name: "Disable Comfy Bot?" })
    .getByRole("button", { name: "Disable agent" })
    .click();
  await expect(comfy.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(comfy.getByRole("button", { name: "New token" })).toHaveCount(0);
});

/** Meine Tokens: jeder Mensch; auch das Token eines Admins ist nie Admin und verwaltet keine Agenten. */
test("my tokens: an admin's personal token is never an admin", async ({ page, baseURL }) => {
  await setupAdmin(page);
  await page.goto("/");
  await page.getByRole("button", { name: "User menu" }).click();
  await page.getByRole("menuitem", { name: "My tokens" }).click();
  await expect(page).toHaveURL(/\/tokens$/);
  await expect(page.getByText("No tokens yet")).toBeVisible();

  await page.getByRole("button", { name: "New token" }).click();
  const dialog = page.getByRole("dialog", { name: "New token" });
  await dialog.getByLabel("Name").fill("Laptop CLI");
  await dialog.getByRole("checkbox", { name: /^Write/ }).check();
  await dialog.getByRole("checkbox", { name: /^Comment/ }).check();
  await dialog.getByLabel("Expires").selectOption("never");
  await dialog.getByRole("button", { name: "Create token" }).click();
  const shown = page.getByRole("dialog", { name: "Token created" });
  const token = await readToken(shown);
  // Esc schließt wie „Done“; der Klick daneben nicht.
  await page.mouse.click(5, 5);
  await expect(shown).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(shown).toBeHidden();

  const client = createKisteClient({ baseUrl: baseURL, token });
  expect(unwrap(await client.api.GET("/auth/me"))).toMatchObject({
    auth: "token",
    user: { handle: ADMIN.handle, kind: "human", isAdmin: true },
    isAdmin: false,
    scopes: ["read", "write", "comment"],
    // Das Token eines globalen Admins erreicht alle Projekte, wirkt aber höchstens als Bearbeiter.
    allProjects: true,
    token: { name: "Laptop CLI", expiresAt: null },
  });
  expect(await status(baseURL, token, "/agents")).toBe(403);
  expect(await status(baseURL, token, "/tokens")).toBe(403);

  const item = page.getByRole("listitem").filter({ hasText: "Laptop CLI" });
  await expect(item).toContainText("All projects");
  await expect(item).toContainText(/Expires\s*Never/);
  await item.getByRole("button", { name: "Revoke token Laptop CLI" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke token" }).click();
  await expect(item.getByText("Revoked").first()).toBeVisible();
  expect(await status(baseURL, token)).toBe(401);
});

/** Ein Mensch ohne Admin-Rechte sieht den Admin-Bereich weder im Menü noch unter seiner Adresse; der Server sperrt ihn auch. */
test("a non-admin sees no admin area, neither in the menu nor at its address", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  // Mit einer Mitgliedschaft als Bearbeiter: Ohne Projekt ließe das Token-Formular keinen Scope zu (#191).
  await seed(baseURL).createProject("Moon Base");
  const editor = ROLE_USERS.editor;
  await inviteMember(baseURL, {
    ...editor,
    memberships: [{ project: "moon-base", role: "editor" }],
  });
  await page.context().clearCookies();

  await page.goto("/login");
  await page.getByLabel("Handle").fill(editor.handle);
  await page.getByLabel("Password").fill(editor.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();

  await page.getByRole("button", { name: "User menu" }).click();
  await expect(page.getByRole("menuitem", { name: "My tokens" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Administration" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.goto("/admin/agents");
  await expect(page.getByRole("heading", { name: "Page not found", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Agents" })).toHaveCount(0);

  // Der Server sperrt unabhängig von der Oberfläche: mit der Session des Menschen 403 `admin_required`.
  const res = await page.request.get("/api/v1/agents");
  expect(res.status()).toBe(403);
  expect(await res.json()).toMatchObject({ error: { code: "admin_required" } });

  // Eigene Tokens gehen.
  await page.goto("/tokens");
  await page.getByRole("button", { name: "New token" }).click();
  const dialog = page.getByRole("dialog", { name: "New token" });
  // Ohne Eingabe: Name und alle drei Scopes sind vorbelegt.
  await expect(dialog.getByLabel("Name")).toHaveValue(/^Command line \d{4}-\d{2}-\d{2}$/);
  await dialog.getByRole("button", { name: "Create token" }).click();
  const token = await readToken(page.getByRole("dialog", { name: "Token created" }));
  const client = createKisteClient({ baseUrl: baseURL, token });
  expect(unwrap(await client.api.GET("/auth/me"))).toMatchObject({
    scopes: ["read", "write", "comment"],
    token: { name: expect.stringMatching(/^Command line \d{4}-\d{2}-\d{2}$/) },
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("agents and tokens fit the screen, including the one-time token", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    await seed(baseURL).createProject("Moon Base");

    await page.goto("/admin/agents");
    await page.getByRole("button", { name: "New agent" }).tap();
    const agentDialog = page.getByRole("dialog", { name: "New agent" });
    await agentDialog.getByLabel("Name").fill("A very long agent name for a tiny phone screen");
    await agentDialog.getByRole("button", { name: "Save" }).tap();
    await expect(agentDialog).toBeHidden();
    const bot = card(page, "A very long agent name for a tiny phone screen");
    await bot.getByRole("button", { name: /^Tokens of/ }).tap();
    await bot.getByRole("button", { name: "New token" }).tap();

    const dialog = page.getByRole("dialog", { name: /^New token for/ });
    await dialog.getByLabel("Name").fill("Workstation with a long name for the phone");
    await dialog.getByRole("checkbox", { name: "Moon Base" }).check();
    await dialog.getByRole("button", { name: "Create token" }).tap();
    const shown = page.getByRole("dialog", { name: "Token created" });
    await readToken(shown);

    // Weder die Seite noch der Dialog scrollt seitwärts; die langen Schnipsel scrollen in ihrem Kasten.
    expect(await noOverflow(page)).toBe(true);
    expect(await shown.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const box = await shown.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 375).toBe(true);
    await shown.getByRole("button", { name: "Done" }).tap();
    await expect(shown).toBeHidden();
    expect(await noOverflow(page)).toBe(true);
  });
});
