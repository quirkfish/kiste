// Invitations and reset links from administration (F-71, ADR 0017): the invitation dialog with project rows, the one-time
// display of the link with warnings, the list of invitations with revoking, and the reset link on the account card.
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  account,
  type Call,
  type FakeState,
  fakeServer,
  invitation,
  ME,
  project,
  renderApp,
  type,
} from "./test-utils";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SELF = account(ME.handle, { id: ME.id, name: ME.name, isAdmin: true });
const ANNA = account("anna", { name: "Anna Berg", tokenCount: 2 });
const OLGA = account("olga", { name: "Olga Alt", disabledAt: "2026-01-02T00:00:00.000Z" });
const MOON = project("moon-base", { name: "Moon Base" });
const SPACE = project("star-port", { name: "Star Port" });
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });
const INVITE_TOKEN = "inv_Fake0001";
const RESET_TOKEN = "rst_Fake0001";

const dialog = () => within(screen.getByRole("dialog"));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const count = (calls: Call[], route: string) => calls.filter((c) => c.route === route).length;
const options = (select: HTMLElement) =>
  [...(select as HTMLSelectElement).options].map((option) => option.textContent);
const select = (name: string | RegExp) => dialog().getByRole("combobox", { name });
const projectSelects = () => dialog().getAllByRole("combobox", { name: "Project" });
/** A click outside the dialog; Radix only listens for it after the first tick. */
async function clickOutside() {
  await new Promise((resolve) => setTimeout(resolve, 10));
  fireEvent.pointerDown(document.body);
  fireEvent.pointerUp(document.body);
  fireEvent.click(document.body);
  await new Promise((resolve) => setTimeout(resolve, 20));
}

/** The query client caches as text: keys and data of the queries, keys and state of the mutations. */
function cacheDump(queryClient: ReturnType<typeof renderApp>["options"]["context"]["queryClient"]) {
  return JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map((query) => [query.queryKey, query.state]),
    queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => [mutation.options.mutationKey, mutation.state]),
  ]);
}

/** Opens the users page as admin. */
async function openUsers(extra: Partial<FakeState> = {}) {
  const state: FakeState = {
    loggedIn: true,
    accounts: [SELF, ANNA, OLGA],
    projects: [MOON, SPACE, OLD],
    ...extra,
  };
  const calls = fakeServer(state);
  const router = renderApp("/admin/users");
  await screen.findByRole("heading", { name: "Users", level: 1 });
  return { calls, router, state };
}

/** Opens the invitation dialog and waits until the projects are loaded. */
async function openInvite() {
  fireEvent.click(await screen.findByRole("button", { name: "Invite person" }));
  await screen.findByRole("dialog", { name: "Invite person" });
  await waitFor(() =>
    expect(
      (dialog().getByRole("button", { name: "Create link" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
}

/** Issues an invitation without details and waits for the display. */
async function issueInvite() {
  await openInvite();
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  await screen.findByRole("dialog", { name: "Invitation created" });
}

test("dialog: the hint without rows, projects at most once, no archived ones, roles with names; no admin right", async () => {
  const { calls } = await openUsers();
  await openInvite();

  expect(dialog().getByText(/Without a project, the person sees nothing/)).toBeTruthy();
  // No switch and no field for the admin right.
  expect(dialog().queryByRole("checkbox")).toBeNull();
  expect(dialog().queryByLabelText(/admin/i)).toBeNull();
  expect(options(select("Valid for"))).toEqual(["1 day", "7 days", "30 days"]);
  expect((select("Valid for") as HTMLSelectElement).value).toBe("7");

  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  expect(dialog().queryByText(/Without a project/)).toBeNull();
  const role = select("Role in Moon Base") as HTMLSelectElement;
  expect(options(role)).toEqual(["Viewer", "Commenter", "Editor", "Project admin"]);
  expect(role.value).toBe("viewer");
  expect(options(projectSelects()[0] as HTMLElement)).toEqual(["Moon Base", "Star Port"]);

  // The second row takes the free project; each row offers only its own and none of the others.
  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  const [first, second] = projectSelects();
  expect(options(first as HTMLElement)).toEqual(["Moon Base"]);
  expect(options(second as HTMLElement)).toEqual(["Star Port"]);
  expect(dialog().queryByRole("button", { name: "Add project" })).toBeNull();
  expect(dialog().getByText("All active projects are chosen.")).toBeTruthy();
  expect(dialog().queryByText("Old Stuff")).toBeNull();

  // Removing frees the project again.
  fireEvent.click(dialog().getByRole("button", { name: "Remove Moon Base" }));
  expect(options(projectSelects()[0] as HTMLElement)).toEqual(["Moon Base", "Star Port"]);
  expect(dialog().getByRole("button", { name: "Add project" })).toBeTruthy();
  expect(count(calls, "POST /invitations")).toBe(0);
});

test("dialog: sends exactly note, suggested name, validity and the memberships, never isAdmin", async () => {
  const { calls } = await openUsers();
  await openInvite();

  type("Suggested name", "  Anna New ");
  type("Note", "For the moon project");
  fireEvent.change(select("Valid for"), { target: { value: "30" } });
  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  // The first row does not switch projects (Star Port is taken); the second gets a different role.
  fireEvent.change(select("Role in Star Port"), { target: { value: "editor" } });
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  await screen.findByRole("dialog", { name: "Invitation created" });

  const posts = calls.filter((c) => c.route === "POST /invitations");
  expect(posts).toHaveLength(1);
  expect(posts[0]?.body).toEqual({
    note: "For the moon project",
    suggestedName: "Anna New",
    expiresInDays: 30,
    memberships: [
      { project: MOON.id, role: "viewer" },
      { project: SPACE.id, role: "editor" },
    ],
  });
});

test("dialog: without details only validity and empty memberships are sent", async () => {
  const { calls } = await openUsers();
  await issueInvite();
  expect(calls.find((c) => c.route === "POST /invitations")?.body).toEqual({
    expiresInDays: 7,
    memberships: [],
  });
});

test("dialog: switching the project in a row keeps the role", async () => {
  const { calls } = await openUsers();
  await openInvite();
  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  fireEvent.change(select("Role in Moon Base"), { target: { value: "commenter" } });
  fireEvent.change(projectSelects()[0] as HTMLElement, { target: { value: SPACE.id } });
  expect((select("Role in Star Port") as HTMLSelectElement).value).toBe("commenter");
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  await screen.findByRole("dialog", { name: "Invitation created" });
  expect(calls.find((c) => c.route === "POST /invitations")?.body?.memberships).toEqual([
    { project: SPACE.id, role: "commenter" },
  ]);
});

test('shown once: link with copy, in no cache; clicking outside does not close; after "Done" it is gone everywhere', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const { router } = await openUsers();
  const { queryClient } = router.options.context;
  const url = `https://kiste.example/invitation#t=${INVITE_TOKEN}`;

  await issueInvite();
  expect(dialog().getByText(url).tagName).toBe("CODE");
  expect(dialog().getByText(/Only visible now/)).toBeTruthy();
  expect(dialog().getByText(/Valid until/)).toBeTruthy();
  expect(cacheDump(queryClient)).not.toContain(INVITE_TOKEN);
  // Focus is on the heading (its wrapper) so that the screen reader reads it out.
  expect(
    document.activeElement?.contains(dialog().getByRole("heading", { name: "Invitation created" })),
  ).toBe(true);

  fireEvent.click(dialog().getByRole("button", { name: "Copy link" }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(url));

  await clickOutside();
  expect(screen.getByRole("dialog", { name: "Invitation created" })).toBeTruthy();

  fireEvent.click(dialog().getByRole("button", { name: "Done" }));
  await closed();
  expect(document.body.textContent).not.toContain(INVITE_TOKEN);
  expect(cacheDump(queryClient)).not.toContain(INVITE_TOKEN);
  expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(INVITE_TOKEN);
  // The list reloads and shows the invitation, without the link.
  expect(await screen.findByText("Open")).toBeTruthy();
  expect(document.body.textContent).not.toContain(INVITE_TOKEN);

  // A new dialog starts with the form.
  fireEvent.click(screen.getByRole("button", { name: "Invite person" }));
  await screen.findByRole("dialog", { name: "Invite person" });
  expect(document.body.textContent).not.toContain(INVITE_TOKEN);
});

test("request pending: Esc, clicking outside and Cancel do not close the dialog; then the link appears", async () => {
  let respond = () => {};
  const blocked = new Promise<void>((resolve) => {
    respond = resolve;
  });
  const { calls } = await openUsers({ blocked: { "POST /invitations": blocked } });
  await openInvite();
  await new Promise((resolve) => setTimeout(resolve, 10));
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));

  const submit = (await dialog().findByRole("button", { name: "Creating …" })) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  expect((dialog().getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await clickOutside();
  expect(screen.getByRole("dialog", { name: "Invite person" })).toBeTruthy();

  respond();
  await screen.findByRole("dialog", { name: "Invitation created" });
  expect(count(calls, "POST /invitations")).toBe(1);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await closed();
  expect(document.body.textContent).not.toContain(INVITE_TOKEN);
});

test.each([
  ["https://kiste.example", []],
  ["http://kiste.example", [/is not encrypted \(http\)/]],
  ["http://localhost:3000", [/points to localhost/]],
])("warnings for %s", async (publicUrl, expected) => {
  await openUsers({ publicUrl });
  await issueInvite();
  const notes = dialog().queryAllByRole("note");
  expect(notes).toHaveLength(expected.length);
  expected.forEach((text, i) => {
    expect(notes[i]?.textContent).toMatch(text);
  });
});

test("warnings: http and localhost are different texts", async () => {
  await openUsers({ publicUrl: "http://kiste.example" });
  await issueInvite();
  const http = dialog().getByRole("note").textContent;
  fireEvent.click(dialog().getByRole("button", { name: "Done" }));
  await closed();
  cleanup();
  await openUsers({ publicUrl: "http://127.0.0.1:3000" });
  await issueInvite();
  const local = dialog().getByRole("note").textContent;
  expect(http).toBeTruthy();
  expect(local).toBeTruthy();
  expect(local).not.toBe(http);
});

test("list: status, deadline or account, and projects; revoking only open ones, after confirmation, reloads", async () => {
  const { calls, state } = await openUsers({
    invitations: [
      invitation("i1", {
        note: "For Anna",
        suggestedName: "Anna New",
        memberships: [
          { project: { id: MOON.id, slug: MOON.slug, name: MOON.name }, role: "viewer" },
          { project: { id: SPACE.id, slug: SPACE.slug, name: SPACE.name }, role: "editor" },
        ],
      }),
      invitation("i2", {
        suggestedName: "Ben",
        status: "used",
        usedBy: { id: "u-ben", handle: "ben", name: "Ben", kind: "human" },
        usedAt: "2026-01-02T00:00:00.000Z",
      }),
      invitation("i3", { note: "Old", status: "revoked", revokedAt: "2026-01-02T00:00:00.000Z" }),
      invitation("i4", {
        note: "Forgotten",
        status: "expired",
        expiresAt: "2026-01-03T00:00:00.000Z",
      }),
    ],
  });
  const list = within(await screen.findByRole("list", { name: "Invitations" }));
  const item = (title: string) =>
    within(list.getByRole("heading", { name: title, level: 3 }).closest("li") as HTMLElement);

  expect(list.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
    "For Anna",
    "Ben",
    "Old",
    "Forgotten",
  ]);
  const anna = item("For Anna");
  expect(anna.getByText("Open")).toBeTruthy();
  expect(anna.getByText(/valid until/)).toBeTruthy();
  expect(anna.getByText("Suggested name: Anna New")).toBeTruthy();
  expect(anna.getByText("Moon Base · Viewer")).toBeTruthy();
  expect(anna.getByText("Star Port · Editor")).toBeTruthy();
  expect(item("Ben").getByText("Used")).toBeTruthy();
  expect(item("Ben").getByText("used by @ben")).toBeTruthy();
  expect(item("Ben").getByText("No projects")).toBeTruthy();
  expect(item("Old").getByText("Revoked")).toBeTruthy();
  expect(item("Forgotten").getByText("Expired")).toBeTruthy();
  for (const title of ["Ben", "Old", "Forgotten"]) {
    expect(item(title).queryByRole("button", { name: /Revoke/ })).toBeNull();
  }

  // Cancel changes nothing.
  const loads = count(calls, "GET /invitations");
  fireEvent.click(anna.getByRole("button", { name: "Revoke invitation For Anna" }));
  await screen.findByRole("dialog", { name: "Revoke invitation “For Anna”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
  expect(count(calls, "POST /invitations/i1/revoke")).toBe(0);

  fireEvent.click(anna.getByRole("button", { name: "Revoke invitation For Anna" }));
  await screen.findByRole("dialog", { name: "Revoke invitation “For Anna”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Revoke invitation" }));
  await closed();
  expect(count(calls, "POST /invitations/i1/revoke")).toBe(1);
  expect(state.invitations?.[0]?.status).toBe("revoked");
  await waitFor(() => expect(item("For Anna").getByText("Revoked")).toBeTruthy());
  expect(count(calls, "GET /invitations")).toBeGreaterThan(loads);
  expect(item("For Anna").queryByRole("button", { name: /Revoke/ })).toBeNull();
});

test("list: empty state", async () => {
  await openUsers();
  expect(await screen.findByText("No invitations yet")).toBeTruthy();
});

test("list: an accepted invitation then shows as used", async () => {
  const { state, router } = await openUsers();
  await issueInvite();
  fireEvent.click(dialog().getByRole("button", { name: "Done" }));
  await closed();
  // The person accepts the invitation (in the fake via the link that issuing created).
  const link = state.links?.[INVITE_TOKEN];
  expect(link?.kind).toBe("invite");
  const response = await fetch(`${window.location.origin}/api/v1/account-links/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token: INVITE_TOKEN,
      handle: "newbie",
      name: "Newbie",
      password: "new-password-1234",
    }),
  });
  expect(response.status).toBe(201);
  // Back as admin (redeeming signed the fake in as the new person).
  state.me = {};
  await router.options.context.queryClient.invalidateQueries({ queryKey: ["invitations"] });
  expect(await screen.findByText("used by @newbie")).toBeTruthy();
});

test("reset: default without tokens and 24 hours; the display replaces the open link, the card shows the deadline", async () => {
  const { calls, router } = await openUsers();
  const { queryClient } = router.options.context;
  const anna = within(
    (await screen.findByRole("heading", { name: "Anna Berg", level: 2 })).closest(
      "li",
    ) as HTMLElement,
  );
  expect(anna.queryByText(/Reset link open until/)).toBeNull();

  fireEvent.click(anna.getByRole("button", { name: "Issue reset link for Anna Berg" }));
  await screen.findByRole("dialog", { name: "Reset link for Anna Berg" });
  const revoke = dialog().getByRole("checkbox", { name: /Revoke tokens/ }) as HTMLInputElement;
  expect(revoke.checked).toBe(false);
  expect(dialog().getByText(/personal tokens stop working immediately/)).toBeTruthy();
  expect(options(select("Valid for"))).toEqual(["1 hour", "24 hours", "7 days"]);
  expect((select("Valid for") as HTMLSelectElement).value).toBe("24");
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));

  await screen.findByRole("dialog", { name: "Reset link created" });
  expect(calls.find((c) => c.route === "POST /accounts/u-anna/password-reset")?.body).toEqual({
    revokeTokens: false,
    expiresInHours: 24,
  });
  expect(dialog().getByText(`https://kiste.example/invitation#t=${RESET_TOKEN}`).tagName).toBe(
    "CODE",
  );
  expect(dialog().getByText(/an earlier reset link for the account no longer does/)).toBeTruthy();
  expect(dialog().queryByText(/tokens? revoked/)).toBeNull();
  expect(cacheDump(queryClient)).not.toContain(RESET_TOKEN);
  await clickOutside();
  expect(screen.getByRole("dialog", { name: "Reset link created" })).toBeTruthy();

  fireEvent.click(dialog().getByRole("button", { name: "Done" }));
  await closed();
  expect(document.body.textContent).not.toContain(RESET_TOKEN);
  expect(cacheDump(queryClient)).not.toContain(RESET_TOKEN);
  expect(await anna.findByText(/Reset link open until/)).toBeTruthy();

  // A second link: the dialog names the open one that gets replaced.
  fireEvent.click(anna.getByRole("button", { name: "Issue reset link for Anna Berg" }));
  await screen.findByRole("dialog", { name: "Reset link for Anna Berg" });
  expect(dialog().getByText(/The open link \(valid until .+\) will be replaced/)).toBeTruthy();
});

test('reset: with "Revoke tokens" and 7 days; the display names the number of revoked tokens', async () => {
  const { calls } = await openUsers();
  fireEvent.click(await screen.findByRole("button", { name: "Issue reset link for Anna Berg" }));
  await screen.findByRole("dialog", { name: "Reset link for Anna Berg" });
  fireEvent.click(dialog().getByRole("checkbox", { name: /Revoke tokens/ }));
  fireEvent.change(select("Valid for"), { target: { value: "168" } });
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));

  await screen.findByRole("dialog", { name: "Reset link created" });
  expect(calls.find((c) => c.route === "POST /accounts/u-anna/password-reset")?.body).toEqual({
    revokeTokens: true,
    expiresInHours: 168,
  });
  expect(dialog().getByText("2 tokens revoked.")).toBeTruthy();
});

test("reset: not offered for disabled accounts and on one's own card; `account_disabled` has a text", async () => {
  const { state } = await openUsers({ accounts: [SELF, ANNA, OLGA] });
  const card = async (name: string) =>
    within((await screen.findByRole("heading", { name, level: 2 })).closest("li") as HTMLElement);
  expect((await card("Olga Alt")).queryByRole("button", { name: /reset link/i })).toBeNull();
  expect((await card(ME.name)).queryByRole("button", { name: /reset link/i })).toBeNull();

  // Another admin has disabled Anna meanwhile: the server refuses, the dialog explains it.
  fireEvent.click(
    (await card("Anna Berg")).getByRole("button", { name: "Issue reset link for Anna Berg" }),
  );
  await screen.findByRole("dialog", { name: "Reset link for Anna Berg" });
  const anna = state.accounts?.find((a) => a.id === ANNA.id);
  if (anna) anna.disabledAt = "2026-01-05T00:00:00.000Z";
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  expect((await dialog().findByRole("alert")).textContent).toBe(
    "This account is disabled. Enable it first, then issue a reset link.",
  );
  expect(screen.getByRole("dialog", { name: "Reset link for Anna Berg" })).toBeTruthy();
});
