import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { emptyKey } from "@/components/inbox/inbox-list";
import { fakeServer, project, renderApp } from "./test-utils";

// Wer keinem Projekt zugeordnet ist (F-72, ADR 0016), sieht überall leere Listen. Dann steht an allen vier Orten
// „keinem Projekt zugeordnet“ statt „Alles erledigt“ oder „Lege das erste an“. Globale Admins ohne Projekte behalten die
// alten Texte: Sie können eines anlegen.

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

test("Projektliste und Seitenleiste: „keinem Projekt zugeordnet“, kein „Neues Projekt“", async () => {
  fakeServer(NOBODY);
  renderApp("/projekte");

  const page = await main();
  expect(await page.findByText("You are not a member of any project yet")).toBeTruthy();
  expect(page.getByText("Ask an admin to add you to a project.")).toBeTruthy();
  expect(page.queryByText("No projects yet")).toBeNull();
  expect(page.queryByText(/Create the first one/)).toBeNull();
  expect(page.queryByRole("button", { name: "New project" })).toBeNull();
  expect(await (await sidebar()).findByText("Not a member of any project")).toBeTruthy();
  expect((await sidebar()).queryByText("No active projects")).toBeNull();
});

test("Eingang: „keinem Projekt zugeordnet“ statt „Alles erledigt“, auf beiden Seiten", async () => {
  fakeServer(NOBODY);
  renderApp("/");

  expect(
    await screen.findByRole("heading", {
      name: "You are not a member of any project yet",
      level: 2,
    }),
  ).toBeTruthy();
  expect(screen.getByText(/Ask an admin to add you to a project/)).toBeTruthy();
  expect(screen.queryByText("All done")).toBeNull();
  cleanup();

  fakeServer(NOBODY);
  renderApp("/?side=agents");
  expect(
    await screen.findByRole("heading", {
      name: "You are not a member of any project yet",
      level: 2,
    }),
  ).toBeTruthy();
  expect(screen.queryByText("Nothing is waiting for agents")).toBeNull();
});

test("die Ansage des Eingangs nimmt denselben Leerzustand wie die Liste", () => {
  expect(emptyKey("me", false, true)).toBe("inbox.empty.noProjects");
  expect(emptyKey("agents", true, true)).toBe("inbox.empty.noProjects");
  expect(emptyKey("me", false, false)).toBe("inbox.empty.me");
  expect(emptyKey("agents", false, false)).toBe("inbox.empty.agents");
  expect(emptyKey("me", true, false)).toBe("inbox.empty.filtered");
});

test("Bibliothek ohne Projektfilter: „keinem Projekt zugeordnet“ statt „Noch keine Assets“", async () => {
  fakeServer({ ...NOBODY, assets: [] });
  renderApp("/bibliothek");

  const page = await main();
  expect(await page.findByText("You are not a member of any project yet")).toBeTruthy();
  expect(page.getByText("Assets appear here once an admin adds you to a project.")).toBeTruthy();
  expect(page.queryByText("No assets yet")).toBeNull();
});

test("globale Admins ohne Projekte behalten die alten Texte an allen vier Orten", async () => {
  fakeServer({ ...ADMIN, assets: [] });
  renderApp("/projekte");
  const page = await main();
  expect(await page.findByText("No projects yet")).toBeTruthy();
  expect(page.getByText(/Create the first one with “New project”/)).toBeTruthy();
  expect(page.getByRole("button", { name: "New project" })).toBeTruthy();
  expect(await (await sidebar()).findByText("No active projects")).toBeTruthy();
  cleanup();

  fakeServer({ ...ADMIN, assets: [] });
  renderApp("/");
  expect(await screen.findByRole("heading", { name: "All done", level: 2 })).toBeTruthy();
  cleanup();

  fakeServer({ ...ADMIN, assets: [] });
  renderApp("/bibliothek");
  expect(await (await main()).findByText("No assets yet")).toBeTruthy();
});

test("wer nur in einem archivierten Projekt ist, ist zugeordnet: die alten Texte", async () => {
  fakeServer({
    ...NOBODY,
    projects: [
      project("old", { name: "Old", role: "viewer", archivedAt: "2026-01-02T00:00:00.000Z" }),
    ],
  });
  renderApp("/projekte");
  const page = await main();
  expect(await page.findByText("No active projects")).toBeTruthy();
  await waitFor(async () => expect((await sidebar()).getByText("No active projects")).toBeTruthy());
  expect(page.queryByText("You are not a member of any project yet")).toBeNull();
});
