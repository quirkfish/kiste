import { ADMIN, setupAdmin } from "./data.ts";
import {
  acceptInvitation,
  createInvitation,
  createPasswordReset,
  inviteMember,
  type Person,
} from "./data-team.ts";
import { expect, test } from "./fixtures.ts";

// The page for accepting invitations and reset links (F-71, ADR 0017): the invited person opens the link in an
// anonymous browser (`visitor`), the token is only in the fragment and disappears from the address on opening.
// Invitations and accounts are created through the API helpers; only what the test checks goes through the UI.

const ANNA: Person = { handle: "anna", name: "Anna Berg", password: "anna-password-1234" };

test("invitation: the link opens the form without the fragment, creating the account signs in", async ({
  page,
  baseURL,
  visitor,
}) => {
  await setupAdmin(page);
  const { url } = await createInvitation(baseURL, { suggestedName: ANNA.name });
  expect(url.startsWith(`${baseURL}/invitation#t=`)).toBe(true);

  await visitor.goto(url);
  await expect(visitor.getByRole("heading", { name: "Accept invitation" })).toBeVisible();
  // The token has disappeared from the address: no `#` any more.
  await expect(visitor).toHaveURL(`${baseURL}/invitation`);
  expect(visitor.url()).not.toContain("#");
  await expect(visitor.getByLabel("Name", { exact: true })).toHaveValue(ANNA.name);
  await expect(visitor.getByLabel("Username")).toHaveValue("anna-berg");

  await visitor.getByLabel("Username").fill(ANNA.handle);
  await visitor.getByLabel("Password", { exact: true }).fill(ANNA.password);
  await visitor.getByLabel("Repeat password").fill(ANNA.password);
  await visitor.getByRole("button", { name: "Create account" }).click();
  await expect(visitor.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "User menu" })).toContainText(`@${ANNA.handle}`);
});

test("invitation: a used link shows the error state in a fresh browser, no form", async ({
  page,
  baseURL,
  visitor,
}) => {
  await setupAdmin(page);
  const { url, token } = await createInvitation(baseURL);
  await acceptInvitation(baseURL, token, ANNA);

  await visitor.goto(url);
  await expect(visitor.getByRole("heading", { name: "Link not valid" })).toBeVisible();
  await expect(visitor.getByRole("alert")).toHaveText(
    "The link is invalid, has expired or has already been used. Please ask for a new link.",
  );
  await expect(visitor.getByLabel("Password")).toHaveCount(0);
});

test("invitation: a taken and a reserved handle stay at the form, then the same link works", async ({
  page,
  baseURL,
  visitor,
}) => {
  await setupAdmin(page);
  const { url } = await createInvitation(baseURL, { suggestedName: ANNA.name });
  await visitor.goto(url);
  await expect(visitor.getByRole("heading", { name: "Accept invitation" })).toBeVisible();
  await visitor.getByLabel("Password", { exact: true }).fill(ANNA.password);
  await visitor.getByLabel("Repeat password").fill(ANNA.password);
  const create = visitor.getByRole("button", { name: "Create account" });

  await visitor.getByLabel("Username").fill(ADMIN.handle);
  await create.click();
  await expect(visitor.getByRole("alert")).toHaveText("This username is already taken.");

  await visitor.getByLabel("Username").fill("admin");
  await create.click();
  await expect(visitor.getByRole("alert")).toHaveText(
    "This username is reserved, please choose another one.",
  );

  await visitor.getByLabel("Username").fill(ANNA.handle);
  await create.click();
  await expect(visitor.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "User menu" })).toContainText(`@${ANNA.handle}`);
});

test("reset: the link sets a new password; signing in works with the new one, not the old one", async ({
  page,
  baseURL,
  visitor,
  request,
}) => {
  await setupAdmin(page);
  const anna = await inviteMember(baseURL, ANNA);
  const { url } = await createPasswordReset(baseURL, anna.id);
  const fresh = "anna-new-password-5678";

  await visitor.goto(url);
  await expect(visitor.getByRole("heading", { name: "Set new password" })).toBeVisible();
  await expect(visitor.getByText(`@${ANNA.handle}`)).toBeVisible();
  await expect(visitor.getByLabel("Name", { exact: true })).toHaveCount(0);
  await visitor.getByLabel("New password").fill(fresh);
  await visitor.getByLabel("Repeat password").fill(fresh);
  await visitor.getByRole("button", { name: "Set password" }).click();
  await expect(visitor.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "User menu" })).toContainText(`@${ANNA.handle}`);

  // Without a cookie and without `Origin`, like a fresh browser.
  const login = (password: string) =>
    request.post("/api/v1/auth/login", { data: { handle: ANNA.handle, password } });
  expect((await login(ANNA.password)).status()).toBe(401);
  expect((await login(fresh)).status()).toBe(200);
});

test("reloading the page after the fragment is gone shows the error state", async ({
  page,
  baseURL,
  visitor,
}) => {
  await setupAdmin(page);
  const { url } = await createInvitation(baseURL);
  await visitor.goto(url);
  await expect(visitor.getByRole("heading", { name: "Accept invitation" })).toBeVisible();

  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "Link not valid" })).toBeVisible();
  await expect(visitor.getByLabel("Password")).toHaveCount(0);
});
