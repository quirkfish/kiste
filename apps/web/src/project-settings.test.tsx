// The "Project" section of the project settings (ADR 0029): change name, description and color (the address is for
// information only, ADR 0016), archive with confirmation and restore, errors while doing so; who sees it; the
// description in the project header as Markdown.

import { PROJECT_COLORS } from "@kiste/core";
import type { Project } from "@quirkfish/kiste-api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { ROLES } from "./test-roles";
import { type FakeState, fakeServer, project, renderApp, type } from "./test-utils";

afterEach(cleanup);

const PATH = "/p/moonbase/settings";

/** Opens the settings of "Moonbase"; without `role` as a global admin, otherwise without admin rights with this role. */
async function open({ role, ...fields }: Partial<Project> = {}) {
  const state: FakeState = {
    loggedIn: true,
    projects: [
      project("moonbase", {
        name: "Moonbase",
        description: "Spaceships",
        ...(role && { role }),
        ...fields,
      }),
    ],
    members: { moonbase: [] },
    ...(role && { me: { isAdmin: false } }),
  };
  const calls = fakeServer(state);
  const router = renderApp(PATH);
  // "Consumers" appears as soon as the role is known, together with "Project" (also for an archived project, which is
  // missing from the sidebar).
  await screen.findByRole("region", { name: "Consumers" });
  return { calls, router, state };
}

const section = () => within(screen.getByRole("region", { name: "Project" }));
const colors = () => within(section().getByRole("radiogroup", { name: "Color" }));
const patchBody = (calls: { route: string; body?: unknown }[]) =>
  calls.find((c) => c.route === "PATCH /projects/id-moonbase")?.body;

test("a global admin changes name, description and color", async () => {
  const { calls } = await open();
  await screen.findByRole("region", { name: "Project" });
  expect((section().getByLabelText("Name") as HTMLInputElement).value).toBe("Moonbase");

  type("Name", "Star Base");
  type("Description", "**Stars**");
  fireEvent.click(colors().getByRole("radio", { name: "Violet" }));
  expect(colors().getByRole("radio", { name: "Violet" }).getAttribute("aria-checked")).toBe("true");
  expect(section().getByText("Violet", { selector: "[data-slot=color-name]" })).toBeTruthy();
  fireEvent.click(section().getByRole("button", { name: "Save" }));

  expect(await section().findByText("Saved")).toBeTruthy();
  expect(patchBody(calls)).toEqual({
    name: "Star Base",
    description: "**Stars**",
    color: "violet",
  });
  expect(await screen.findByRole("heading", { name: "Star Base", level: 1 })).toBeTruthy();
  // New input takes back "Saved".
  type("Name", "Star Base 2");
  expect(section().queryByText("Saved")).toBeNull();
});

test("the color choice: ten crates with names as a radio group, the stored one is selected", async () => {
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
  // One tab stop: only the selected crate.
  expect(radios.filter((radio) => radio.tabIndex === 0).map((r) => r.textContent)).toEqual([
    "Moss",
  ]);
});

test.each([
  ["global admin", undefined],
  ["project admin", "project_admin"],
] as const)(
  "as %s, the address is shown for information only, with no field for the slug, and is never sent",
  async (_who, role) => {
    const { calls } = await open(role ? { role } : {});
    await screen.findByRole("region", { name: "Project" });
    expect(section().queryByLabelText("Slug")).toBeNull();
    expect(section().queryByRole("textbox", { name: /slug|address/i })).toBeNull();
    const address = section().getByText("/p/moonbase");
    expect(address.tagName).toBe("DD");
    expect(section().getByText("Address", { selector: "dt" })).toBeTruthy();
    expect(section().getByText(/The address is fixed/)).toBeTruthy();

    type("Description", "New");
    fireEvent.click(section().getByRole("button", { name: "Save" }));
    await section().findByText("Saved");
    expect(patchBody(calls)).toEqual({ description: "New" });
  },
);

test.each(ROLES.filter((role) => role !== "project_admin"))(
  "as %s, there is no Project section",
  async (role) => {
    await open({ role });
    await screen.findByRole("region", { name: "Consumers" });
    expect(screen.queryByRole("region", { name: "Project" })).toBeNull();
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive Moonbase" })).toBeNull();
  },
);

test("archive with confirmation, then restore", async () => {
  const { calls } = await open();
  fireEvent.click(await section().findByRole("button", { name: "Archive Moonbase" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Archive “Moonbase”?" }));
  expect(calls.some((c) => c.route === "POST /projects/id-moonbase/archive")).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Archive" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls.map((c) => c.route)).toContain("POST /projects/id-moonbase/archive");
  expect(await screen.findByText(/This project is archived/)).toBeTruthy();
  fireEvent.click(section().getByRole("button", { name: "Restore Moonbase" }));

  await section().findByRole("button", { name: "Archive Moonbase" });
  expect(calls.map((c) => c.route)).toContain("POST /projects/id-moonbase/unarchive");
});

test("the archive confirmation can be cancelled", async () => {
  const { calls } = await open();
  fireEvent.click(await section().findByRole("button", { name: "Archive Moonbase" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls.some((c) => c.route.endsWith("/archive"))).toBe(false);
});

test("the project header renders the description as Markdown, without raw HTML", async () => {
  await open({
    description: "**Starfield** with [Wiki](https://example.com) <img src=x onerror=alert(1)>",
  });
  const strong = await screen.findByText("Starfield", { selector: "strong" });
  const description = strong.closest("[data-slot=project-description]") as HTMLElement;
  expect(description.textContent).not.toContain("**");
  expect(within(description).getByRole("link", { name: "Wiki" }).getAttribute("href")).toBe(
    "https://example.com",
  );
  expect(description.querySelector("img")).toBeNull();
});

test("Save is shown in the stored project color", async () => {
  await open({ color: "rose" });
  const save = (await section().findByRole("button", { name: "Save" })) as HTMLElement;
  expect(save.className).toContain("bg-[var(--crate");
  expect(save.closest("section")?.getAttribute("data-crate")).toBe("rose");
});

test("if saving fails, the error shows, the input stays, and new input takes it back", async () => {
  const { state } = await open();
  state.failing = ["PATCH /projects/id-moonbase"];
  await screen.findByRole("region", { name: "Project" });
  type("Name", "Star Base");
  fireEvent.click(colors().getByRole("radio", { name: "Cobalt" }));
  fireEvent.click(section().getByRole("button", { name: "Save" }));

  expect((await section().findByRole("alert")).textContent).toBe("Internal server error");
  expect(section().queryByText("Saved")).toBeNull();
  expect((section().getByLabelText("Name") as HTMLInputElement).value).toBe("Star Base");
  expect(colors().getByRole("radio", { name: "Cobalt" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("heading", { name: "Moonbase", level: 1 })).toBeTruthy();

  type("Name", "Star Base 2");
  expect(section().queryByRole("alert")).toBeNull();
});

test("if archiving fails, the confirmation stays open with the error and the project stays active", async () => {
  const { state } = await open();
  state.failing = ["POST /projects/id-moonbase/archive"];
  fireEvent.click(await section().findByRole("button", { name: "Archive Moonbase" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Archive" }));

  expect((await dialog.findByRole("alert")).textContent).toBe("Internal server error");
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(section().getByRole("button", { name: "Archive Moonbase" })).toBeTruthy();
  expect(screen.queryByText("Archived")).toBeNull();
});

test("if restoring fails, the error shows below the button and the project stays archived", async () => {
  const { state } = await open({ archivedAt: "2026-01-02T00:00:00.000Z" });
  state.failing = ["POST /projects/id-moonbase/unarchive"];
  fireEvent.click(await section().findByRole("button", { name: "Restore Moonbase" }));

  expect((await section().findByRole("alert")).textContent).toBe("Internal server error");
  expect(section().getByRole("button", { name: "Restore Moonbase" })).toBeTruthy();
  expect(section().getByText(/This project is archived/)).toBeTruthy();
});

test("deleting the archived project: one plain confirmation without typing, then the start page", async () => {
  const { calls, router } = await open({ archivedAt: "2026-01-02T00:00:00.000Z" });
  fireEvent.click(await screen.findByRole("button", { name: "Delete project…" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Delete project “Moonbase”?" }));
  await dialog.findByText(/0 assets/);
  expect(dialog.queryByRole("textbox")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Delete" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  const deleted = calls.find((c) => c.route === "DELETE /projects/id-moonbase");
  expect(deleted?.body).toEqual({ confirm: "moonbase" });
});
