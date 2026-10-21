// Rollenfehler (#189): eigene Texte statt des CSRF-Textes, und ein 403 `insufficient_role` oder `admin_required` frischt
// Projektliste und `me` auf (`router.ts`); ein 403 `forbidden` (CSRF) tut das nicht.
import { KisteApiError } from "@kiste/api";
import { focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { FormError } from "@/components/form";
import { asRole, roleLoaded } from "./test-roles";
import {
  type Call,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  version,
} from "./test-utils";

const HULL = hit("space-boys", "Hull", { currentVersion: 1 });
const ARCHIVE = `POST /assets/${HULL.id}/archive`;

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanup();
});

const count = (calls: Call[], route: string) => calls.filter((c) => c.route === route).length;
const openUserMenu = async () =>
  fireEvent.keyDown(await screen.findByRole("button", { name: "User menu" }), { key: "Enter" });

/** Öffnet die Asset-Seite als Bearbeiter und wartet, bis die Rolle geladen ist. */
async function openAsset(extra: Partial<FakeState> = {}) {
  const state: FakeState = {
    loggedIn: true,
    ...asRole("editor"),
    assets: [HULL],
    versions: { [HULL.id]: [version(HULL.id, 1)] },
    ...extra,
  };
  const calls = fakeServer(state);
  renderApp("/p/space-boys/a/hull");
  const page = within(await screen.findByRole("main"));
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await roleLoaded("space-boys");
  return { calls, page, state };
}

test("403 insufficient_role: eigener Text, Projektliste und me laden neu", async () => {
  const { calls, page, state } = await openAsset({ denied: { [ARCHIVE]: "insufficient_role" } });
  const projectsBefore = count(calls, "GET /projects");
  const meBefore = count(calls, "GET /auth/me");

  // Ein Admin hat die Person inzwischen zur Betrachterin gemacht; der Knopf ist veraltet noch da.
  state.projects = [project("space-boys", { role: "viewer" })];
  fireEvent.click(page.getByRole("button", { name: "Archive" }));

  expect((await page.findByRole("alert")).textContent).toBe(
    "Your role in this project does not allow this.",
  );
  await waitFor(() => expect(count(calls, "GET /projects")).toBe(projectsBefore + 1));
  await waitFor(() => expect(count(calls, "GET /auth/me")).toBe(meBefore + 1));
});

test("403 forbidden (CSRF): CSRF-Text, weder Projektliste noch me laden neu", async () => {
  const { calls, page } = await openAsset({ denied: { [ARCHIVE]: "forbidden" } });
  const projectsBefore = count(calls, "GET /projects");
  const meBefore = count(calls, "GET /auth/me");

  fireEvent.click(page.getByRole("button", { name: "Archive" }));
  expect((await page.findByRole("alert")).textContent).toBe(
    "Request rejected: the address does not match KISTE_PUBLIC_URL",
  );
  // Etwas Zeit, in der ein (falsches) Nachladen ankäme.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(count(calls, "GET /projects")).toBe(projectsBefore);
  expect(count(calls, "GET /auth/me")).toBe(meBefore);
});

test("403 admin_required: ein herabgestufter Admin verliert den Menüeintrag „Agents“ ohne Neuladen", async () => {
  const state: FakeState = { loggedIn: true, me: { isAdmin: true }, agents: [] };
  const calls = fakeServer(state);
  renderApp("/admin/agents");
  await screen.findByRole("heading", { name: "Agents", level: 1 });
  await openUserMenu();
  expect(await screen.findByRole("menuitem", { name: "Agents" })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  // Ein anderer Admin nimmt die Admin-Rechte; `me` (staleTime unendlich) weiß davon nichts, die Agentenliste lädt beim
  // Fokus neu und bekommt 403 `admin_required`.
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
  expect(screen.queryByRole("menuitem", { name: "Agents" })).toBeNull();
});

const apiError = (code: string, status = 403) =>
  new KisteApiError(status, { error: { code, message: "Text des Servers" } });

test.each([
  ["en", "insufficient_role", "Your role in this project does not allow this."],
  ["en", "last_project_admin", "A project needs at least one project admin."],
  ["de", "insufficient_role", "Dafür reicht deine Rolle in diesem Projekt nicht."],
  ["de", "last_project_admin", "Ein Projekt braucht mindestens einen Projekt-Admin."],
])("FormError (%s) zeigt %s mit eigenem Text", async (language, code, text) => {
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

test.each(["en", "de"])("Anzeigenamen der Rollen (%s)", async (language) => {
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
