// "Consumers" section of the project settings (ADR 0026, no. 6): list with name, files in the game and since when,
// "Sign off" with confirmation for project admins, the hint without consumers. The fake server (`test-usage.ts`) keeps
// the rules of the real server.
import type { ProjectRole } from "@quirkfish/kiste-api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { asRole, roleLoaded } from "./test-roles";
import { type Call, consumer, fakeServer, ME, member, project, renderApp } from "./test-utils";

afterEach(cleanup);

const PATH = "/p/moonbase/settings";
const CONSUMERS = "/projects/moonbase/consumers";
const LIST = [
  consumer("desktop-game", { files: 3, since: "2026-11-20T10:00:00.000Z" }),
  consumer("moonbase", { files: 1 }),
];

/** Opens the settings with these consumers; without `role` as a global admin. */
async function open(role?: ProjectRole, consumers = LIST) {
  const state = {
    loggedIn: true,
    ...(role ? asRole(role) : { projects: [project("moonbase", { name: "Moonbase" })] }),
    members: { moonbase: [member({ ...ME, kind: "human" as const }, "project_admin")] },
    consumers: { moonbase: consumers },
  };
  const calls = fakeServer(state);
  const router = renderApp(PATH);
  const section = within(await screen.findByRole("region", { name: "Consumers" }));
  return { state, calls, router, section };
}

const rows = (section: ReturnType<typeof within>) =>
  section
    .getAllByRole("listitem")
    .map((li: HTMLElement) => within(li).getByRole("heading", { level: 3 }).textContent);
const deletes = (calls: Call[]) => calls.filter((c) => c.route.startsWith(`DELETE ${CONSUMERS}`));

test("list: name, number of files in the game and since when, by name", async () => {
  const { section } = await open();
  await section.findByRole("list", { name: "Consumers" });
  expect(rows(section)).toEqual(["desktop-game", "moonbase"]);
  const first = within(section.getAllByRole("listitem")[0] as HTMLElement);
  expect(first.getByText(/^3 files in the game · since /)).toBeTruthy();
  const second = within(section.getAllByRole("listitem")[1] as HTMLElement);
  expect(second.getByText(/^1 file in the game · since /)).toBeTruthy();
});

test("`default` is explained: a `kiste.json` without a name", async () => {
  const { section } = await open(undefined, [consumer("default", { files: 2 }), ...LIST]);
  await section.findByRole("list", { name: "Consumers" });
  expect(rows(section)).toEqual(["default", "desktop-game", "moonbase"]);
  const first = within(section.getAllByRole("listitem")[0] as HTMLElement);
  expect(first.getByText(/kiste\.json without a name/)).toBeTruthy();
  const second = within(section.getAllByRole("listitem")[1] as HTMLElement);
  expect(second.queryByText(/without a name/)).toBeNull();
});

test("sign off asks first and says what happens; afterwards the consumer is gone", async () => {
  const { calls, section } = await open("project_admin");
  await section.findByRole("list", { name: "Consumers" });
  fireEvent.click(section.getByRole("button", { name: "Sign off desktop-game" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Sign off desktop-game?" }));
  expect(
    dialog.getByText(
      "The assets of desktop-game no longer count as in the game, unless another consumer uses them. If the repository still exists, its next kiste sync reports it again.",
    ),
  ).toBeTruthy();
  expect(deletes(calls)).toEqual([]);

  fireEvent.click(dialog.getByRole("button", { name: "Sign off" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(rows(section)).toEqual(["moonbase"]));
  expect(deletes(calls).map((c) => c.route)).toEqual([`DELETE ${CONSUMERS}/desktop-game`]);
});

test("sign off fails: the message is in the dialog, the consumer stays", async () => {
  const { state, section } = await open();
  await section.findByRole("list", { name: "Consumers" });
  // Meanwhile someone else has signed it off.
  state.consumers.moonbase = [];
  fireEvent.click(section.getByRole("button", { name: "Sign off moonbase" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Sign off moonbase?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Sign off" }));
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "This consumer has no files in the game anymore.",
  );
});

test.each(["viewer", "commenter", "editor"] as const)(
  "%s: sees the list and the tab, but no “Sign off” and no members",
  async (role) => {
    const { calls, section, router } = await open(role);
    await section.findByRole("list", { name: "Consumers" });
    expect(rows(section)).toEqual(["desktop-game", "moonbase"]);
    expect(section.queryByRole("button", { name: /Sign off/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Members" })).toBeNull();
    expect(calls.some((c) => c.route.startsWith("GET /projects/id-moonbase/members"))).toBe(false);

    await router.navigate({ to: "/p/$project", params: { project: "moonbase" } });
    await roleLoaded("moonbase");
    const tabs = within(await screen.findByRole("navigation", { name: "Project views" }));
    expect(tabs.getByRole("link", { name: "Settings" })).toBeTruthy();
  },
);

test("without consumers: the hint at kiste init and kiste sync", async () => {
  const { section } = await open(undefined, []);
  const hint = await section.findByRole("note");
  expect(hint.textContent).toContain("kiste init");
  expect(hint.textContent).toContain("kiste sync");
  expect(section.queryByRole("list", { name: "Consumers" })).toBeNull();
});
