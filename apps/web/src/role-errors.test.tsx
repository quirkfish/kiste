// Role errors: their own texts instead of the CSRF text, and a 403 `insufficient_role` or `admin_required` refreshes the
// project list and `me` (`router.ts`); a 403 `forbidden` (CSRF) does not.
import { KisteApiError } from "@quirkfish/kiste-api";
import { focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { FormError } from "@/components/form";
import { asRole, roleLoaded } from "./test-roles";
import {
  type Call,
  chooseAssetAction,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  version,
} from "./test-utils";

const HULL = hit("moonbase", "Hull", { currentVersion: 1 });
const ARCHIVE = `POST /assets/${HULL.id}/archive`;

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanup();
});

const count = (calls: Call[], route: string) => calls.filter((c) => c.route === route).length;
const openUserMenu = async () =>
  fireEvent.keyDown(await screen.findByRole("button", { name: "User menu" }), { key: "Enter" });

/** Opens the asset page as editor and waits until the role is loaded. */
async function openAsset(extra: Partial<FakeState> = {}) {
  const state: FakeState = {
    loggedIn: true,
    ...asRole("editor"),
    assets: [HULL],
    versions: { [HULL.id]: [version(HULL.id, 1)] },
    ...extra,
  };
  const calls = fakeServer(state);
  renderApp("/p/moonbase/a/hull");
  const page = within(await screen.findByRole("main"));
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await roleLoaded("moonbase");
  return { calls, page, state };
}

test("403 insufficient_role: own text, project list and me reload", async () => {
  const { calls, page } = await openAsset({ denied: { [ARCHIVE]: "insufficient_role" } });
  const projectsBefore = count(calls, "GET /projects");
  const meBefore = count(calls, "GET /auth/me");

  // The server refuses, but the role stays editor: the menu entry stays, and with it the message.
  await chooseAssetAction("Archive");

  expect((await page.findByRole("alert")).textContent).toBe(
    "Your role in this project does not allow this.",
  );
  await waitFor(() => expect(count(calls, "GET /projects")).toBe(projectsBefore + 1));
  await waitFor(() => expect(count(calls, "GET /auth/me")).toBe(meBefore + 1));
  expect(page.getByRole("alert").textContent).toBe(
    "Your role in this project does not allow this.",
  );
});

test("403 insufficient_role after a role change: the stale button disappears, the role notice appears", async () => {
  const { page, state } = await openAsset({ denied: { [ARCHIVE]: "insufficient_role" } });

  // Meanwhile an admin has made the person a viewer; the stale button is still there.
  state.projects = [project("moonbase", { role: "viewer" })];
  await chooseAssetAction("Archive");

  // The project list reloads and knows the new role: Archive (and the whole menu) is gone, the notice explains why.
  expect(await page.findByText("In this project you can only view.")).toBeTruthy();
  expect(page.queryByRole("button", { name: "More actions" })).toBeNull();
});

test("403 forbidden (CSRF): CSRF text, neither project list nor me reload", async () => {
  const { calls, page } = await openAsset({ denied: { [ARCHIVE]: "forbidden" } });
  const projectsBefore = count(calls, "GET /projects");
  const meBefore = count(calls, "GET /auth/me");

  await chooseAssetAction("Archive");
  expect((await page.findByRole("alert")).textContent).toBe(
    "Kiste does not accept changes at this address. Open it at the address it is set up for, or have KISTE_PUBLIC_URL corrected on the server.",
  );
  // Some time in which a (wrong) reload would arrive.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(count(calls, "GET /projects")).toBe(projectsBefore);
  expect(count(calls, "GET /auth/me")).toBe(meBefore);
});

test("403 admin_required: a demoted admin loses the “Administration” menu entry without reloading", async () => {
  const state: FakeState = { loggedIn: true, me: { isAdmin: true }, agents: [] };
  const calls = fakeServer(state);
  renderApp("/admin/agents");
  await screen.findByRole("heading", { name: "Agents", level: 1 });
  await openUserMenu();
  expect(await screen.findByRole("menuitem", { name: "Administration" })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  // Another admin revokes the admin rights; `me` (infinite staleTime) does not know, the agent list reloads on focus
  // and gets 403 `admin_required`.
  state.me = { isAdmin: false };
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(count(calls, "GET /agents")).toBe(2));

  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "Agents", level: 1 })).toBeNull(),
  );
  await openUserMenu();
  expect(await screen.findByRole("menuitem", { name: "My tokens" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Administration" })).toBeNull();
});

const apiError = (code: string, status = 403) =>
  new KisteApiError(status, { error: { code, message: "Server text" } });

test.each([
  ["en", "insufficient_role", "Your role in this project does not allow this."],
  ["en", "last_project_admin", "A project needs at least one project admin."],
  ["de", "insufficient_role", "Dafür reicht deine Rolle in diesem Projekt nicht."],
  ["de", "last_project_admin", "Ein Projekt braucht mindestens einen Projekt-Admin."],
])("FormError (%s) shows %s with its own text", async (language, code, text) => {
  try {
    await i18n.changeLanguage(language);
    render(
      <FormError
        error={apiError(code, code === "last_project_admin" ? 409 : 403)}
        scope="assetDetail"
      />,
    );
    expect(screen.getByRole("alert").textContent).toBe(text);
  } finally {
    await i18n.changeLanguage("en");
  }
});

test.each(["en", "de"])("display names of the roles (%s)", async (language) => {
  try {
    await i18n.changeLanguage(language);
    const names = ["viewer", "commenter", "editor", "project_admin"].map((r) =>
      i18n.t(`roles.${r}`),
    );
    expect(names).toEqual(
      language === "de"
        ? ["Betrachter", "Kommentator", "Bearbeiter", "Projekt-Admin"]
        : ["Viewer", "Commenter", "Editor", "Project admin"],
    );
  } finally {
    await i18n.changeLanguage("en");
  }
});
