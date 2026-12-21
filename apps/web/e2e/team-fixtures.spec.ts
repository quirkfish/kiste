import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { apiAs, inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, guardCsp, test } from "./fixtures.ts";

// Self-test of the fixtures for several contexts: `openAs`, `visitor`, the CSP guard in additional contexts,
// `inviteMember` and `apiAs` with the `Origin` header against the CSRF protection.

/** Inserts an inline script; the app shell's `script-src 'self'` (`APP_SHELL_CSP`, ADR 0007) blocks it. */
async function violateCsp(page: Page) {
  const res = await page.goto("/login");
  // First on the real header: without `script-src 'self'` it would not be a violation.
  expect(res?.headers()["content-security-policy"]).toContain("script-src 'self'");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = "window.__inline = true";
    document.head.append(script);
  });
}

test("openAs and visitor have the test server as baseURL and locale en-US", async ({
  page,
  baseURL,
  openAs,
  visitor,
}) => {
  await setupAdmin(page);
  const viewer = ROLE_USERS.viewer;
  await inviteMember(baseURL, viewer);

  const member = await openAs(viewer);
  // Relative address: only reaches the test server with `baseURL`; the English text only with `locale`.
  await member.goto("/");
  await expect(member.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  expect(await member.evaluate(() => navigator.language)).toBe("en-US");
  expect(new URL(member.url()).origin).toBe(new URL(baseURL).origin);

  await visitor.goto("/");
  await expect(visitor.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(await visitor.evaluate(() => navigator.language)).toBe("en-US");
  expect(new URL(visitor.url()).origin).toBe(new URL(baseURL).origin);
});

// The guard on contexts opened by the test itself (not on the fixtures, whose teardown would otherwise fail): it
// collects the violation of a second, signed-in context and of an anonymous one.
test("the CSP guard records a violation in a second and in an anonymous context", async ({
  page,
  browser,
  baseURL,
  locale,
}) => {
  await setupAdmin(page);
  const viewer = ROLE_USERS.viewer;
  await inviteMember(baseURL, viewer);

  for (const signedIn of [true, false]) {
    const context = await browser.newContext({ baseURL, locale });
    try {
      const guard = await guardCsp(context);
      if (signedIn) {
        const login = await context.request.post("/api/v1/auth/login", { data: viewer });
        expect(login.status()).toBe(200);
      }
      await violateCsp(await context.newPage());
      await expect
        .poll(() => guard.violations, { message: signedIn ? "angemeldet" : "anonym" })
        .toContainEqual(expect.stringContaining("script-src"));
      await expect(guard.assertNone()).rejects.toThrow();
    } finally {
      await context.close();
    }
  }
});

// The same violations in the fixtures themselves: their teardown makes the test fail (`test.fail` expects exactly that).
test.describe("a CSP violation fails the test", () => {
  test.fail();

  test("in a context from openAs", async ({ page, baseURL, openAs }) => {
    await setupAdmin(page);
    const viewer = ROLE_USERS.viewer;
    await inviteMember(baseURL, viewer);
    await violateCsp(await openAs(viewer));
  });

  test("in the visitor context", async ({ visitor }) => {
    await violateCsp(visitor);
  });
});

test("inviteMember creates a member who sees exactly their project; apiAs passes the CSRF check, without Origin it is 403", async ({
  page,
  baseURL,
  openAs,
}) => {
  await setupAdmin(page);
  const admin = seed(baseURL);
  await admin.createProject("Space Crew");
  await admin.createProject("Moon Base");
  const editor = ROLE_USERS.editor;
  const user = await inviteMember(baseURL, {
    ...editor,
    memberships: [{ project: "space-crew", role: "editor" }],
  });
  expect(user).toMatchObject({ handle: editor.handle, name: editor.name });

  const context = (await openAs(editor)).context();
  const projects = await apiAs(context, "GET", "/api/v1/projects");
  expect(projects.status()).toBe(200);
  expect(
    ((await projects.json()).items as { slug: string; role: string }[]).map(
      (p) => `${p.slug} ${p.role}`,
    ),
  ).toEqual(["space-crew editor"]);

  const renamed = await apiAs(context, "PATCH", "/api/v1/auth/me", { name: "Renamed Editor" });
  expect(renamed.status(), await renamed.text()).toBe(200);
  expect((await renamed.json()).name).toBe("Renamed Editor");

  const withoutOrigin = await context.request.patch("/api/v1/auth/me", {
    data: { name: "Blocked" },
  });
  expect(withoutOrigin.status()).toBe(403);
  expect((await withoutOrigin.json()).error.code).toBe("forbidden");
});
