import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { fakeServer, project, renderApp } from "./test-utils";

// Someone who is not a member of any project (F-72, ADR 0016) sees empty lists everywhere. Then the start page, the
// sidebar and the library say "not a member of any project" instead of "create the first one" or "no assets yet".
// Global admins without projects keep the usual texts: they can create one.

afterEach(cleanup);

const NOBODY = {
  loggedIn: true,
  me: { isAdmin: false },
  projects: [],
  inbox: { me: [], agents: [] },
};
const ADMIN = { loggedIn: true, projects: [], inbox: { me: [], agents: [] } };

const main = async () => within(await screen.findByRole("main"));
const sidebar = async () => within(await screen.findByRole("navigation", { name: "Projects" }));

test('start page and sidebar: "not a member of any project", no "New project"', async () => {
  fakeServer(NOBODY);
  renderApp("/");

  const page = await main();
  expect(await page.findByText("You are not a member of any project yet")).toBeTruthy();
  expect(page.getByText("Ask an admin to add you to a project.")).toBeTruthy();
  expect(page.queryByText("No projects yet")).toBeNull();
  expect(page.queryByText(/Create the first one/)).toBeNull();
  expect(page.queryByRole("button", { name: "New project" })).toBeNull();
  expect(await (await sidebar()).findByText("Not a member of any project")).toBeTruthy();
  expect((await sidebar()).queryByText("No active projects")).toBeNull();
});

test('library without project filter: "not a member of any project" instead of "No assets yet"', async () => {
  fakeServer({ ...NOBODY, assets: [] });
  renderApp("/bibliothek");

  const page = await main();
  expect(await page.findByText("You are not a member of any project yet")).toBeTruthy();
  expect(page.getByText("Assets appear here once an admin adds you to a project.")).toBeTruthy();
  expect(page.queryByText("No assets yet")).toBeNull();
});

test("global admins without projects keep the usual texts in all three places", async () => {
  fakeServer({ ...ADMIN, assets: [] });
  renderApp("/");
  const page = await main();
  expect(await page.findByText("No projects yet")).toBeTruthy();
  expect(page.getByText(/Create the first one with “New project”/)).toBeTruthy();
  expect(page.getByRole("button", { name: "New project" })).toBeTruthy();
  expect(await (await sidebar()).findByText("No active projects")).toBeTruthy();
  cleanup();

  fakeServer({ ...ADMIN, assets: [] });
  renderApp("/bibliothek");
  expect(await (await main()).findByText("No assets yet")).toBeTruthy();
});

test("someone only in an archived project is a member: the usual texts", async () => {
  fakeServer({
    ...NOBODY,
    projects: [
      project("old", { name: "Old", role: "viewer", archivedAt: "2026-01-02T00:00:00.000Z" }),
    ],
  });
  renderApp("/");
  const page = await main();
  expect(await page.findByText("No active projects")).toBeTruthy();
  await waitFor(async () => expect((await sidebar()).getByText("No active projects")).toBeTruthy());
  expect(page.queryByText("You are not a member of any project yet")).toBeNull();
});
