// Abschnitt „Verbraucher“ der Projekteinstellungen (ADR 0026, Nr. 6, #374): Liste mit Name, Dateien im Spiel und seit wann,
// „Abmelden“ mit Rückfrage für Projekt-Admins, der Hinweis ohne Verbraucher. Der Fake-Server (`test-usage.ts`) hält die
// Regeln des echten Servers (#372).
import type { ProjectRole } from "@kiste/api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { asRole, roleLoaded } from "./test-roles";
import { type Call, consumer, fakeServer, ME, member, project, renderApp } from "./test-utils";

afterEach(cleanup);

const PATH = "/p/space-boys/settings";
const CONSUMERS = "/projects/space-boys/consumers";
const LIST = [
  consumer("kritzel-spiel", { files: 3, since: "2026-11-20T10:00:00.000Z" }),
  consumer("space-boys", { files: 1 }),
];

/** Öffnet die Einstellungen mit diesen Verbrauchern; ohne `role` als globaler Admin. */
async function open(role?: ProjectRole, consumers = LIST) {
  const state = {
    loggedIn: true,
    ...(role ? asRole(role) : { projects: [project("space-boys", { name: "Space Boys" })] }),
    members: { "space-boys": [member({ ...ME, kind: "human" as const }, "project_admin")] },
    consumers: { "space-boys": consumers },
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

test("Liste: Name, Zahl der Dateien im Spiel und seit wann, nach Name", async () => {
  const { section } = await open();
  await section.findByRole("list", { name: "Consumers" });
  expect(rows(section)).toEqual(["kritzel-spiel", "space-boys"]);
  const first = within(section.getAllByRole("listitem")[0] as HTMLElement);
  expect(first.getByText(/^3 files in the game · since /)).toBeTruthy();
  const second = within(section.getAllByRole("listitem")[1] as HTMLElement);
  expect(second.getByText(/^1 file in the game · since /)).toBeTruthy();
});

test("`default` ist erklärt: eine `kiste.json` ohne Namen (#379)", async () => {
  const { section } = await open(undefined, [consumer("default", { files: 2 }), ...LIST]);
  await section.findByRole("list", { name: "Consumers" });
  expect(rows(section)).toEqual(["default", "kritzel-spiel", "space-boys"]);
  const first = within(section.getAllByRole("listitem")[0] as HTMLElement);
  expect(first.getByText(/kiste\.json without a name/)).toBeTruthy();
  const second = within(section.getAllByRole("listitem")[1] as HTMLElement);
  expect(second.queryByText(/without a name/)).toBeNull();
});

test("Abmelden fragt zuerst und sagt, was geschieht; danach ist der Verbraucher weg", async () => {
  const { calls, section } = await open("project_admin");
  await section.findByRole("list", { name: "Consumers" });
  fireEvent.click(section.getByRole("button", { name: "Sign off kritzel-spiel" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Sign off kritzel-spiel?" }));
  expect(
    dialog.getByText(
      "The assets of kritzel-spiel no longer count as in the game, unless another consumer uses them. If the repository still exists, its next kiste sync reports it again.",
    ),
  ).toBeTruthy();
  expect(deletes(calls)).toEqual([]);

  fireEvent.click(dialog.getByRole("button", { name: "Sign off" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(rows(section)).toEqual(["space-boys"]));
  expect(deletes(calls).map((c) => c.route)).toEqual([`DELETE ${CONSUMERS}/kritzel-spiel`]);
});

test("Abmelden scheitert: die Meldung steht im Dialog, der Verbraucher bleibt", async () => {
  const { state, section } = await open();
  await section.findByRole("list", { name: "Consumers" });
  // Inzwischen hat ihn jemand anderes abgemeldet.
  state.consumers["space-boys"] = [];
  fireEvent.click(section.getByRole("button", { name: "Sign off space-boys" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Sign off space-boys?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Sign off" }));
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "This consumer has no files in the game anymore.",
  );
});

test.each(["viewer", "commenter", "editor"] as const)(
  "%s: sieht die Liste und den Reiter, aber kein „Abmelden“ und keine Mitglieder",
  async (role) => {
    const { calls, section, router } = await open(role);
    await section.findByRole("list", { name: "Consumers" });
    expect(rows(section)).toEqual(["kritzel-spiel", "space-boys"]);
    expect(section.queryByRole("button", { name: /Sign off/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Members" })).toBeNull();
    expect(calls.some((c) => c.route.startsWith("GET /projects/id-space-boys/members"))).toBe(
      false,
    );

    await router.navigate({ to: "/p/$project", params: { project: "space-boys" } });
    await roleLoaded("space-boys");
    const tabs = within(await screen.findByRole("navigation", { name: "Project views" }));
    expect(tabs.getByRole("link", { name: "Settings" })).toBeTruthy();
  },
);

test("ohne Verbraucher: der Hinweis auf kiste init und kiste sync", async () => {
  const { section } = await open(undefined, []);
  const hint = await section.findByRole("note");
  expect(hint.textContent).toContain("kiste init");
  expect(hint.textContent).toContain("kiste sync");
  expect(section.queryByRole("list", { name: "Consumers" })).toBeNull();
});
