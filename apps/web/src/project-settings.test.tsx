// Abschnitt „Projekt“ der Projekteinstellungen (#392, ADR 0029): Name, Beschreibung und Farbe ändern (die Adresse nur zur
// Information, ADR 0016), archivieren mit Rückfrage und wiederherstellen, Fehler dabei; wer ihn sieht; die Beschreibung im
// Projektkopf als Markdown.
import type { Project } from "@kiste/api";
import { PROJECT_COLORS } from "@kiste/core";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { ROLES } from "./test-roles";
import { type FakeState, fakeServer, project, renderApp, type } from "./test-utils";

afterEach(cleanup);

const PATH = "/p/space-boys/settings";

/** Öffnet die Einstellungen von „Space Boys“; ohne `role` als globaler Admin, sonst ohne Admin-Rechte mit dieser Rolle. */
async function open({ role, ...fields }: Partial<Project> = {}) {
  const state: FakeState = {
    loggedIn: true,
    projects: [
      project("space-boys", {
        name: "Space Boys",
        description: "Raumschiffe",
        ...(role && { role }),
        ...fields,
      }),
    ],
    members: { "space-boys": [] },
    ...(role && { me: { isAdmin: false } }),
  };
  const calls = fakeServer(state);
  const router = renderApp(PATH);
  // „Verbraucher“ erscheint, sobald die Rolle bekannt ist, zusammen mit „Projekt“ (auch bei einem archivierten Projekt,
  // das in der Seitenleiste fehlt).
  await screen.findByRole("region", { name: "Consumers" });
  return { calls, router, state };
}

const section = () => within(screen.getByRole("region", { name: "Project" }));
const colors = () => within(section().getByRole("radiogroup", { name: "Color" }));
const patchBody = (calls: { route: string; body?: unknown }[]) =>
  calls.find((c) => c.route === "PATCH /projects/id-space-boys")?.body;

test("ein globaler Admin ändert Name, Beschreibung und Farbe", async () => {
  const { calls } = await open();
  await screen.findByRole("region", { name: "Project" });
  expect((section().getByLabelText("Name") as HTMLInputElement).value).toBe("Space Boys");

  type("Name", "Star Boys");
  type("Description", "**Sterne**");
  fireEvent.click(colors().getByRole("radio", { name: "Violet" }));
  expect(colors().getByRole("radio", { name: "Violet" }).getAttribute("aria-checked")).toBe("true");
  expect(section().getByText("Violet", { selector: "[data-slot=color-name]" })).toBeTruthy();
  fireEvent.click(section().getByRole("button", { name: "Save" }));

  expect(await section().findByText("Saved")).toBeTruthy();
  expect(patchBody(calls)).toEqual({
    name: "Star Boys",
    description: "**Sterne**",
    color: "violet",
  });
  expect(await screen.findByRole("heading", { name: "Star Boys", level: 1 })).toBeTruthy();
  // Eine neue Eingabe nimmt „Gespeichert“ zurück.
  type("Name", "Star Boys 2");
  expect(section().queryByText("Saved")).toBeNull();
});

test("die Farbwahl: zehn Kisten mit Namen als Radiogruppe, die gespeicherte ist gewählt", async () => {
  await open({ color: "moss" });
  await screen.findByRole("region", { name: "Project" });
  const radios = colors().getAllByRole("radio");
  expect(radios.map((radio) => radio.textContent)).toEqual([
    "Amber",
    "Teal",
    "Violet",
    "Cobalt",
    "Rose",
    "Sky",
    "Orchid",
    "Moss",
    "Olive",
    "Brick",
  ]);
  expect(radios).toHaveLength(PROJECT_COLORS.length);
  expect(colors().getByRole("radio", { name: "Moss" }).getAttribute("aria-checked")).toBe("true");
  // Ein Tab-Halt: nur die gewählte Kiste.
  expect(radios.filter((radio) => radio.tabIndex === 0).map((r) => r.textContent)).toEqual([
    "Moss",
  ]);
});

test.each([
  ["globaler Admin", undefined],
  ["Projekt-Admin", "project_admin"],
] as const)(
  "als %s steht die Adresse nur als Information da, ohne Feld für den Slug, und wird nie geschickt",
  async (_who, role) => {
    const { calls } = await open(role ? { role } : {});
    await screen.findByRole("region", { name: "Project" });
    expect(section().queryByLabelText("Slug")).toBeNull();
    expect(section().queryByRole("textbox", { name: /slug|address/i })).toBeNull();
    const address = section().getByText("/p/space-boys");
    expect(address.tagName).toBe("DD");
    expect(section().getByText("Address", { selector: "dt" })).toBeTruthy();
    expect(section().getByText(/The address is fixed/)).toBeTruthy();

    type("Description", "Neu");
    fireEvent.click(section().getByRole("button", { name: "Save" }));
    await section().findByText("Saved");
    expect(patchBody(calls)).toEqual({ description: "Neu" });
  },
);

test.each(ROLES.filter((role) => role !== "project_admin"))(
  "als %s gibt es den Abschnitt „Projekt“ nicht",
  async (role) => {
    await open({ role });
    await screen.findByRole("region", { name: "Consumers" });
    expect(screen.queryByRole("region", { name: "Project" })).toBeNull();
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive Space Boys" })).toBeNull();
  },
);

test("archivieren mit Rückfrage, danach wiederherstellen", async () => {
  const { calls } = await open();
  fireEvent.click(await section().findByRole("button", { name: "Archive Space Boys" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Archive “Space Boys”?" }));
  expect(calls.some((c) => c.route === "POST /projects/id-space-boys/archive")).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Archive" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls.map((c) => c.route)).toContain("POST /projects/id-space-boys/archive");
  expect(await screen.findByText(/This project is archived/)).toBeTruthy();
  fireEvent.click(section().getByRole("button", { name: "Restore Space Boys" }));

  await section().findByRole("button", { name: "Archive Space Boys" });
  expect(calls.map((c) => c.route)).toContain("POST /projects/id-space-boys/unarchive");
});

test("die Rückfrage zum Archivieren lässt sich abbrechen", async () => {
  const { calls } = await open();
  fireEvent.click(await section().findByRole("button", { name: "Archive Space Boys" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls.some((c) => c.route.endsWith("/archive"))).toBe(false);
});

test("der Projektkopf rendert die Beschreibung als Markdown, ohne rohes HTML", async () => {
  await open({
    description: "**Drohnenmine** mit [Wiki](https://example.com) <img src=x onerror=alert(1)>",
  });
  const strong = await screen.findByText("Drohnenmine", { selector: "strong" });
  const description = strong.closest("[data-slot=project-description]") as HTMLElement;
  expect(description.textContent).not.toContain("**");
  expect(within(description).getByRole("link", { name: "Wiki" }).getAttribute("href")).toBe(
    "https://example.com",
  );
  expect(description.querySelector("img")).toBeNull();
});

test("„Speichern“ steht in der gespeicherten Projektfarbe", async () => {
  await open({ color: "rose" });
  const save = (await section().findByRole("button", { name: "Save" })) as HTMLElement;
  expect(save.className).toContain("bg-[var(--crate");
  expect(save.closest("section")?.getAttribute("data-crate")).toBe("rose");
});

test("scheitert das Speichern, steht der Fehler da, die Eingaben bleiben, eine neue Eingabe nimmt ihn zurück", async () => {
  const { state } = await open();
  state.failing = ["PATCH /projects/id-space-boys"];
  await screen.findByRole("region", { name: "Project" });
  type("Name", "Star Boys");
  fireEvent.click(colors().getByRole("radio", { name: "Cobalt" }));
  fireEvent.click(section().getByRole("button", { name: "Save" }));

  expect((await section().findByRole("alert")).textContent).toBe("Internal server error");
  expect(section().queryByText("Saved")).toBeNull();
  expect((section().getByLabelText("Name") as HTMLInputElement).value).toBe("Star Boys");
  expect(colors().getByRole("radio", { name: "Cobalt" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("heading", { name: "Space Boys", level: 1 })).toBeTruthy();

  type("Name", "Star Boys 2");
  expect(section().queryByRole("alert")).toBeNull();
});

test("scheitert das Archivieren, bleibt die Rückfrage mit dem Fehler offen und das Projekt aktiv", async () => {
  const { state } = await open();
  state.failing = ["POST /projects/id-space-boys/archive"];
  fireEvent.click(await section().findByRole("button", { name: "Archive Space Boys" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Archive" }));

  expect((await dialog.findByRole("alert")).textContent).toBe("Internal server error");
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(section().getByRole("button", { name: "Archive Space Boys" })).toBeTruthy();
  expect(screen.queryByText("Archived")).toBeNull();
});

test("scheitert das Wiederherstellen, steht der Fehler unter dem Knopf und das Projekt bleibt archiviert", async () => {
  const { state } = await open({ archivedAt: "2026-01-02T00:00:00.000Z" });
  state.failing = ["POST /projects/id-space-boys/unarchive"];
  fireEvent.click(await section().findByRole("button", { name: "Restore Space Boys" }));

  expect((await section().findByRole("alert")).textContent).toBe("Internal server error");
  expect(section().getByRole("button", { name: "Restore Space Boys" })).toBeTruthy();
  expect(section().getByText(/This project is archived/)).toBeTruthy();
});
