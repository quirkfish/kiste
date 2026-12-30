import { onlineManager } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test, vi } from "vitest";
import { formatDate } from "./lib/format";
import { apiToken, fakeServer, project, renderApp, secretOf, type } from "./test-utils";

const MOON = project("asteroid-belt", { name: "Asteroid Belt" });
const SPACE = project("moonbase", { name: "Moonbase" });
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });
const DAY = 24 * 60 * 60 * 1000;
const at = (offset: number) => new Date(Date.now() + offset).toISOString();
/** Today's date (local) as in the prefilled name. */
const today = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
});

const dialog = () => within(screen.getByRole("dialog"));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const checkbox = (name: string | RegExp) =>
  dialog().getByRole("checkbox", { name }) as HTMLInputElement;
const items = async () => within(await screen.findByRole("list", { name: "API tokens" }));

/** The query client's caches as text: query data and mutation state. */
function cacheDump(queryClient: ReturnType<typeof renderApp>["options"]["context"]["queryClient"]) {
  return JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.state),
    queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
  ]);
}

test("list: prefix, scopes, project names, expiry and last use; revoked and expired ones without revoke", async () => {
  const expires = at(30 * DAY);
  fakeServer({
    loggedIn: true,
    projects: [MOON, SPACE],
    tokens: [
      apiToken("t1", {
        name: "Laptop",
        prefix: "Xk3v9QaB",
        scopes: ["read", "write"],
        projectIds: [MOON.id, SPACE.id],
        expiresAt: expires,
        lastUsedAt: at(-3 * DAY),
      }),
      apiToken("t2", { name: "Old CLI", revokedAt: at(-DAY), lastUsedAt: at(-40 * DAY) }),
      apiToken("t3", { name: "Stale", expiresAt: at(-DAY) }),
      apiToken("t4", { name: "Fresh", scopes: ["comment"] }),
    ],
  });
  renderApp("/tokens");

  await screen.findByRole("heading", { name: "My tokens", level: 1 });
  const [laptop, old, stale, fresh] = (await items())
    .getAllByRole("listitem")
    .map((li) => within(li));
  expect(laptop?.getByText("Laptop")).toBeTruthy();
  expect(laptop?.getByText("kiste_Xk3v9QaB…")).toBeTruthy();
  expect(laptop?.getByText("Read")).toBeTruthy();
  expect(laptop?.getByText("Write")).toBeTruthy();
  expect(laptop?.queryByText("Comment")).toBeNull();
  await waitFor(() => expect(laptop?.getByText("Asteroid Belt, Moonbase")).toBeTruthy());
  expect(laptop?.getByText(formatDate(expires, "en"))).toBeTruthy();
  expect(laptop?.getByText("3 days ago")).toBeTruthy();
  expect(laptop?.getByRole("button", { name: "Revoke token Laptop" })).toBeTruthy();

  expect(old?.getAllByText("Revoked").length).toBe(2); // state and the line "Revoked: yesterday"
  expect(old?.getByText("yesterday")).toBeTruthy();
  expect(old?.queryByRole("button")).toBeNull();
  expect(stale?.getByText("Expired")).toBeTruthy();
  expect(stale?.queryByRole("button")).toBeNull();

  expect(fresh?.getByText("All projects")).toBeTruthy();
  expect(fresh?.getByText("Comment")).toBeTruthy();
  expect(fresh?.getAllByText("Never").length).toBe(2); // never expires, never used
  expect(fresh?.queryByText("Revoked")).toBeNull();
});

test("no tokens: a notice instead of the list", async () => {
  fakeServer({ loggedIn: true });
  renderApp("/tokens");
  expect(await screen.findByText("No tokens yet")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "API tokens" })).toBeNull();
});

test("create: defaults are a dated name, all three scopes, 90 days and all projects; no scope is not allowed", async () => {
  fakeServer({ loggedIn: true, projects: [MOON, OLD] });
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await screen.findByRole("dialog", { name: "New token" });
  await dialog().findByRole("checkbox", { name: "Asteroid Belt" });

  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(`Command line ${today()}`);
  expect(checkbox(/^Read/).checked).toBe(true);
  expect(checkbox(/^Write/).checked).toBe(true);
  expect(checkbox(/^Comment/).checked).toBe(true);
  expect(checkbox("Asteroid Belt").checked).toBe(false);
  // The dialog does not offer archived projects.
  expect(dialog().queryByRole("checkbox", { name: "Old Stuff" })).toBeNull();
  expect((screen.getByLabelText("Expires") as HTMLSelectElement).value).toBe("90");
  expect(
    dialog().getByText(
      "Nothing selected: the token can access all projects, including ones created later.",
    ),
  ).toBeTruthy();

  const submit = dialog().getByRole("button", { name: "Create token" }) as HTMLButtonElement;
  expect(submit.disabled).toBe(false);
  fireEvent.click(checkbox(/^Read/));
  fireEvent.click(checkbox(/^Write/));
  expect(submit.disabled).toBe(false);
  fireEvent.click(checkbox(/^Comment/));
  expect(submit.disabled).toBe(true);
  fireEvent.click(checkbox(/^Comment/));
  expect(submit.disabled).toBe(false);

  fireEvent.click(checkbox("Asteroid Belt"));
  expect(dialog().getByText(/^Only the selected project\./)).toBeTruthy();
});

test("create: name, scopes, projects (as IDs) and expiry are sent to the server", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON, SPACE] });
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await dialog().findByRole("checkbox", { name: "Asteroid Belt" });
  type("Name", "  Laptop CLI ");
  // Unchecking works: without "Write".
  fireEvent.click(checkbox(/^Write/));
  fireEvent.click(checkbox("Moonbase"));
  fireEvent.change(screen.getByLabelText("Expires"), { target: { value: "365" } });
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));

  await screen.findByRole("dialog", { name: "Token created" });
  const body = calls.find((c) => c.route === "POST /tokens")?.body as Record<string, string>;
  expect(body).toMatchObject({
    name: "Laptop CLI",
    scopes: ["read", "comment"],
    projects: [SPACE.id],
  });
  expect(Math.abs(Date.parse(body.expiresAt ?? "") - (Date.now() + 365 * DAY))).toBeLessThan(
    60_000,
  );
});

test("create without input: prefilled name, all three scopes, all projects, 90 days", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON] });
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await dialog().findByRole("checkbox", { name: "Asteroid Belt" });
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));

  await screen.findByRole("dialog", { name: "Token created" });
  const body = calls.find((c) => c.route === "POST /tokens")?.body as Record<string, string>;
  expect(body).toMatchObject({
    name: `Command line ${today()}`,
    scopes: ["read", "write", "comment"],
    projects: [],
  });
  expect(Math.abs(Date.parse(body.expiresAt ?? "") - (Date.now() + 90 * DAY))).toBeLessThan(60_000);
});

test('create with "Never": no expiry; an error stays in the dialog, and so does the input', async () => {
  const state = { loggedIn: true, projects: [MOON], failing: ["POST /tokens"] };
  const calls = fakeServer(state);
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await dialog().findByRole("checkbox", { name: "Asteroid Belt" });
  type("Name", "Laptop");
  fireEvent.change(screen.getByLabelText("Expires"), { target: { value: "never" } });
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));

  expect((await dialog().findByRole("alert")).textContent).toBe("Internal server error");
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Laptop");
  expect(screen.queryByRole("dialog", { name: "Token created" })).toBeNull();
  // After the error nothing is in flight: resubmitting and cancelling work again.
  expect(
    (dialog().getByRole("button", { name: "Create token" }) as HTMLButtonElement).disabled,
  ).toBe(false);
  expect((dialog().getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(
    false,
  );

  state.failing = [];
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));
  await screen.findByRole("dialog", { name: "Token created" });
  const posts = calls.filter((c) => c.route === "POST /tokens");
  expect(posts.length).toBe(2);
  expect(posts[1]?.body).toMatchObject({ name: "Laptop", expiresAt: null });
});

test("request in flight: Esc, an outside click and Cancel do not close the dialog; then the token appears", async () => {
  let respond = () => {};
  const tokensBlocked = new Promise<void>((resolve) => {
    respond = resolve;
  });
  const calls = fakeServer({ loggedIn: true, tokensBlocked });
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await screen.findByRole("dialog", { name: "New token" });
  type("Name", "Laptop");
  await waitFor(() =>
    expect(
      (dialog().getByRole("button", { name: "Create token" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  // Radix listens for outside clicks only after the first tick.
  await new Promise((resolve) => setTimeout(resolve, 10));
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));

  // The button shows the pending request; Cancel is disabled.
  const submit = (await dialog().findByRole("button", {
    name: "Creating …",
  })) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  expect(dialog().queryByRole("button", { name: "Create token" })).toBeNull();
  expect((dialog().getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(screen.getByRole("dialog").querySelector("form[aria-busy=true]")).toBeTruthy();

  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  fireEvent.pointerDown(document.body);
  fireEvent.pointerUp(document.body);
  fireEvent.click(document.body);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.getByRole("dialog", { name: "New token" })).toBeTruthy();
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Laptop");

  // With the response the token appears and the lock is gone: Esc closes now (an outside click stays blocked until "Done").
  respond();
  await screen.findByRole("dialog", { name: "Token created" });
  expect(screen.getByText(secretOf(1))).toBeTruthy();
  expect(calls.filter((c) => c.route === "POST /tokens").length).toBe(1);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await closed();
  expect(document.body.textContent).not.toContain(secretOf(1));
});

test("request in flight: announced; a request that never answers ends after the timeout and unlocks the dialog", async () => {
  // The timeout itself, shortened: a signal that aborts after a moment instead of 30 s.
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), 50);
    return controller.signal;
  });
  const calls = fakeServer({ loggedIn: true, tokensBlocked: new Promise<void>(() => {}) });
  renderApp("/tokens");
  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await screen.findByRole("dialog", { name: "New token" });
  await waitFor(() => expect(submitButton().disabled).toBe(false));
  fireEvent.click(submitButton());

  // A screen reader does not announce the disabled button's new text; a live region does.
  await dialog().findByRole("button", { name: "Creating …" });
  expect(dialog().getByText("Creating …", { selector: "[aria-live=polite]" })).toBeTruthy();

  expect((await dialog().findByRole("alert")).textContent).toBe(
    "The server did not answer in time. If the token appears in the list anyway, revoke it and create a new one.",
  );
  expect(calls.filter((c) => c.route === "POST /tokens")).toHaveLength(1);
  expect(submitButton().disabled).toBe(false);
  expect(dialog().queryByText("Creating …")).toBeNull();
  // The dialog is no longer locked.
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await closed();
  vi.restoreAllMocks();
});

test("after creating, focus is on the one-time display (its heading), not left on the gone button", async () => {
  fakeServer({ loggedIn: true });
  renderApp("/tokens");
  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await screen.findByRole("dialog", { name: "New token" });
  await waitFor(() => expect(submitButton().disabled).toBe(false));
  fireEvent.click(submitButton());
  const created = await screen.findByRole("dialog", { name: "Token created" });
  const heading = within(created).getByRole("heading", { name: "Token created" });
  await waitFor(() => expect(document.activeElement).toBe(heading.closest("[tabindex='-1']")));
  expect(document.activeElement?.textContent).toContain("Token created");
});

test("scope checkboxes are named by the scope alone; the long description is their description", async () => {
  fakeServer({ loggedIn: true, projects: [MOON] });
  renderApp("/tokens");
  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await dialog().findByRole("checkbox", { name: "Asteroid Belt" });
  const write = dialog().getByRole("checkbox", { name: "Write" });
  const described = (write.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent);
  expect(described).toEqual([
    "Create and change assets, upload files, set the status to draft or review, keep candidates",
  ]);
  // A project has no description.
  expect(
    dialog().getByRole("checkbox", { name: "Asteroid Belt" }).hasAttribute("aria-describedby"),
  ).toBe(false);
});

test("only archived projects: the hint says so instead of “no projects yet”", async () => {
  fakeServer({ loggedIn: true, projects: [OLD] });
  renderApp("/tokens");
  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  expect(
    await dialog().findByText(
      "All projects are archived, so there is nothing to choose. The token can access all projects, including ones created later.",
    ),
  ).toBeTruthy();
  expect(dialog().queryByText(/There are no projects yet/)).toBeNull();
});

test("list: while the projects load, a token's projects show as loading, never as raw IDs", async () => {
  let release = () => {};
  const projectsBlocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  fakeServer({
    loggedIn: true,
    projects: [MOON],
    projectsBlocked,
    tokens: [apiToken("t1", { name: "Laptop", projectIds: [MOON.id] })],
  });
  renderApp("/tokens");
  const laptop = within((await items()).getByRole("listitem"));
  expect(laptop.queryByText(MOON.id)).toBeNull();
  expect(laptop.getByText("Loading …")).toBeTruthy();
  release();
  expect(await laptop.findByText("Asteroid Belt")).toBeTruthy();
});

test("offline: create fails at once with a message instead of pausing; no request goes out later", async () => {
  const calls = fakeServer({ loggedIn: true, offline: ["POST /tokens"] });
  renderApp("/tokens");
  await screen.findByText("No tokens yet");
  await screen.findByText("No active projects");

  try {
    // The browser is offline: TanStack Query would otherwise pause the mutation and replay it once reconnected.
    onlineManager.setOnline(false);
    fireEvent.click(screen.getByRole("button", { name: "New token" }));
    await screen.findByRole("dialog", { name: "New token" });
    type("Name", "Laptop");
    await waitFor(() =>
      expect(
        (dialog().getByRole("button", { name: "Create token" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(dialog().getByRole("button", { name: "Create token" }));

    // Instead of an endless "Creating …": the message, buttons enabled again.
    expect((await dialog().findByRole("alert")).textContent).toBe(
      "No connection to the server. Check your connection and try again.",
    );
    expect(dialog().queryByRole("button", { name: "Creating …" })).toBeNull();
    expect(
      (dialog().getByRole("button", { name: "Create token" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect((dialog().getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(calls.filter((c) => c.route === "POST /tokens").length).toBe(1);

    // The dialog can be closed; when the connection returns, nothing replays the creation.
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await closed();
    onlineManager.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls.filter((c) => c.route === "POST /tokens").length).toBe(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    onlineManager.setOnline(true);
  }
});

test("offline: revoke fails at once with a message; after cancel and reconnect nothing is replayed", async () => {
  const calls = fakeServer({
    loggedIn: true,
    tokens: [apiToken("t1", { name: "Laptop" })],
    offline: ["POST /tokens/t1/revoke"],
  });
  renderApp("/tokens");
  const revokeButton = await screen.findByRole("button", { name: "Revoke token Laptop" });

  try {
    onlineManager.setOnline(false);
    fireEvent.click(revokeButton);
    await screen.findByRole("dialog", { name: "Revoke token “Laptop”?" });
    fireEvent.click(dialog().getByRole("button", { name: "Revoke token" }));
    expect((await dialog().findByRole("alert")).textContent).toBe(
      "No connection to the server. Check your connection and try again.",
    );
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await closed();

    onlineManager.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls.filter((c) => c.route.endsWith("/revoke")).length).toBe(1);
    expect(screen.getByRole("button", { name: "Revoke token Laptop" })).toBeTruthy();
  } finally {
    onlineManager.setOnline(true);
  }
});

test('one-time display: token and snippet with the address, copy; after "Done" the token is gone everywhere', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  fakeServer({ loggedIn: true, projects: [MOON] });
  const router = renderApp("/tokens");
  const { queryClient } = router.options.context;
  const secret = secretOf(1);
  const origin = window.location.origin;

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await dialog().findByRole("checkbox", { name: "Asteroid Belt" });
  type("Name", "Laptop");
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));

  await screen.findByRole("dialog", { name: "Token created" });
  expect(dialog().getByText(secret).tagName).toBe("CODE");
  expect(dialog().getByText(`kiste login ${origin}`)).toBeTruthy();
  expect(dialog().getByText(`KISTE_SERVER=${origin} KISTE_TOKEN=${secret}`)).toBeTruthy();
  expect(
    dialog().getByText(
      `claude mcp add --transport http --scope user kiste ${origin}/mcp --header "Authorization: Bearer ${secret}"`,
    ),
  ).toBeTruthy();
  // The token is in no cache, not even in the cache of the mutation that fetched it.
  expect(cacheDump(queryClient)).not.toContain(secret);

  fireEvent.click(dialog().getByRole("button", { name: "Copy token" }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(secret));
  expect((await dialog().findAllByText("Copied")).length).toBeGreaterThan(0);
  fireEvent.click(dialog().getByRole("button", { name: "Copy the sign-in command" }));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(`kiste login ${origin}`));
  fireEvent.click(dialog().getByRole("button", { name: "Copy the environment variables" }));
  await waitFor(() =>
    expect(writeText).toHaveBeenLastCalledWith(`KISTE_SERVER=${origin} KISTE_TOKEN=${secret}`),
  );
  fireEvent.click(dialog().getByRole("button", { name: "Copy the MCP command" }));
  await waitFor(() =>
    expect(writeText).toHaveBeenLastCalledWith(
      `claude mcp add --transport http --scope user kiste ${origin}/mcp --header "Authorization: Bearer ${secret}"`,
    ),
  );

  fireEvent.click(dialog().getByRole("button", { name: "Done" }));
  await closed();

  // Gone from the page, from the query client's caches and from browser storage; the list has only the prefix.
  expect(document.body.textContent).not.toContain(secret);
  expect(cacheDump(queryClient)).not.toContain(secret);
  expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(secret);
  expect(await screen.findByText("kiste_Fake0001…")).toBeTruthy();

  // A new dialog starts with the defaults; nothing of the token is left.
  fireEvent.click(screen.getByRole("button", { name: "New token" }));
  await screen.findByRole("dialog", { name: "New token" });
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(`Command line ${today()}`);
  expect(document.body.textContent).not.toContain(secret);
});

test("one-time display: Esc closes and discards the token, an outside click does not", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/tokens");
  const { queryClient } = router.options.context;
  const secret = secretOf(1);

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await dialog()
    .findByText("No projects yet", { exact: false })
    .catch(() => undefined);
  type("Name", "Laptop");
  await waitFor(() =>
    expect(
      (dialog().getByRole("button", { name: "Create token" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));
  await screen.findByRole("dialog", { name: "Token created" });

  // A click outside the dialog (on the page behind) keeps the token: it could not be retrieved again.
  await new Promise((resolve) => setTimeout(resolve, 10));
  fireEvent.pointerDown(document.body);
  fireEvent.pointerUp(document.body);
  fireEvent.click(document.body);
  expect(screen.getByRole("dialog", { name: "Token created" })).toBeTruthy();
  expect(screen.getByText(secret)).toBeTruthy();

  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await closed();
  expect(document.body.textContent).not.toContain(secret);
  expect(cacheDump(queryClient)).not.toContain(secret);
});

test("revoke asks first: Cancel changes nothing, confirming revokes and moves focus to the token", async () => {
  const calls = fakeServer({
    loggedIn: true,
    tokens: [apiToken("t1", { name: "Laptop" }), apiToken("t2", { name: "Server" })],
  });
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "Revoke token Laptop" }));
  await screen.findByRole("dialog", { name: "Revoke token “Laptop”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
  expect(calls.some((c) => c.route.endsWith("/revoke"))).toBe(false);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Revoke token Laptop" }),
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "Revoke token Laptop" }));
  await screen.findByRole("dialog", { name: "Revoke token “Laptop”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Revoke token" }));
  await closed();

  expect(calls.filter((c) => c.route.endsWith("/revoke")).map((c) => c.route)).toEqual([
    "POST /tokens/t1/revoke",
  ]);
  const [laptop, server] = (await items()).getAllByRole("listitem").map((li) => within(li));
  expect(laptop?.getAllByText("Revoked").length).toBe(2);
  expect(laptop?.queryByRole("button")).toBeNull();
  expect(server?.getByRole("button", { name: "Revoke token Server" })).toBeTruthy();
  // The button is gone; focus moved to the token instead of the page.
  // The sidebar's list items come first: only those of the token list count.
  await waitFor(async () =>
    expect(document.activeElement).toBe((await items()).getAllByRole("listitem")[0]),
  );
});

test("revoke fails: message in the dialog, the token stays active", async () => {
  fakeServer({
    loggedIn: true,
    tokens: [apiToken("t1", { name: "Laptop" })],
    failing: ["POST /tokens/t1/revoke"],
  });
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "Revoke token Laptop" }));
  await screen.findByRole("dialog");
  fireEvent.click(dialog().getByRole("button", { name: "Revoke token" }));
  expect((await dialog().findByRole("alert")).textContent).toBe("Internal server error");
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
  expect(screen.getByRole("button", { name: "Revoke token Laptop" })).toBeTruthy();
});

test("in German: page, dialog and notices", async () => {
  fakeServer({ loggedIn: true, projects: [MOON], tokens: [apiToken("t1", { name: "Laptop" })] });
  try {
    await i18n.changeLanguage("de");
    renderApp("/tokens");
    await screen.findByRole("heading", { name: "Meine Tokens", level: 1 });
    expect(await screen.findByRole("button", { name: "Token Laptop widerrufen" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Neues Token" }));
    await screen.findByRole("dialog", { name: "Neues Token" });
    expect(await dialog().findByText(/^Nichts gewählt: /)).toBeTruthy();
    expect(checkbox(/^Lesen/).checked).toBe(true);
    expect(checkbox(/^Schreiben/).checked).toBe(true);
    expect(checkbox(/^Kommentieren/).checked).toBe(true);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
      `Kommandozeile ${today()}`,
    );
  } finally {
    await i18n.changeLanguage("en");
  }
});

// Personal tokens act at most with the person's role (F-72, ADR 0016). The expectation per role is written by hand.
const NEEDS_COMMENTER = "This needs at least the role: Commenter.";
const NEEDS_EDITOR = "This needs at least the role: Editor.";

/** Opens "New token" as a human without admin rights, with the projects `projects` (each with a role). */
async function openAs(projects: ReturnType<typeof project>[]) {
  const calls = fakeServer({ loggedIn: true, me: { isAdmin: false }, projects });
  renderApp("/tokens");
  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await screen.findByRole("dialog", { name: "New token" });
  return calls;
}
/** Which scopes are checked and which are locked, in form order. */
const scopeState = () =>
  [/^Read/, /^Write/, /^Comment/, /^Verdict/].map((name) => {
    const box = checkbox(name);
    return box.disabled ? "locked" : box.checked ? "on" : "off";
  });
const submitButton = () =>
  dialog().getByRole("button", { name: "Create token" }) as HTMLButtonElement;
const sentBody = (calls: { route: string; body?: unknown }[]) =>
  calls.find((c) => c.route === "POST /tokens")?.body as { scopes: string[]; projects: string[] };

test.each([
  // `verdict` is never prefilled (issue #35): offered from editor, but off.
  ["viewer", ["on", "locked", "locked", "locked"], [NEEDS_EDITOR, NEEDS_COMMENTER], ["read"]],
  ["commenter", ["on", "locked", "on", "locked"], [NEEDS_EDITOR], ["read", "comment"]],
  ["editor", ["on", "on", "on", "off"], [], ["read", "write", "comment"]],
  ["project_admin", ["on", "on", "on", "off"], [], ["read", "write", "comment"]],
] as const)(
  "token form as %s: only the role's scopes, locked ones with a notice and never in the body",
  async (role, state, notes, sent) => {
    const calls = await openAs([project("asteroid-belt", { name: "Asteroid Belt", role })]);
    await dialog().findByRole("checkbox", { name: "Asteroid Belt" });
    await waitFor(() => expect(scopeState()).toEqual(state));
    for (const note of [NEEDS_COMMENTER, NEEDS_EDITOR]) {
      expect(dialog().queryAllByText(note).length > 0).toBe(
        (notes as readonly string[]).includes(note),
      );
    }
    // For humans without admin rights the notice mentions only their own projects.
    expect(
      dialog().getByText(
        "Nothing selected: the token applies to all your projects, including ones you join later.",
      ),
    ).toBeTruthy();
    // Clicking a locked checkbox changes nothing.
    if (state[1] === "locked") {
      fireEvent.click(checkbox(/^Write/));
      expect(scopeState()).toEqual(state);
    }
    fireEvent.click(submitButton());
    await screen.findByRole("dialog", { name: "Token created" });
    expect(sentBody(calls).scopes).toEqual(sent);
  },
);

test("token form: the defaults follow the project selection", async () => {
  const calls = await openAs([
    project("asteroid-belt", { name: "Asteroid Belt", role: "editor" }),
    project("moonbase", { name: "Moonbase", role: "viewer" }),
  ]);
  await dialog().findByRole("checkbox", { name: "Asteroid Belt" });
  // Nothing selected: all projects; Asteroid Belt allows everything.
  await waitFor(() => expect(scopeState()).toEqual(["on", "on", "on", "off"]));
  fireEvent.click(checkbox("Asteroid Belt"));
  fireEvent.click(checkbox("Moonbase"));
  expect(scopeState()).toEqual(["on", "on", "on", "off"]);
  // Asteroid Belt unchecked: in Moonbase the person is only a viewer, so `write` and `comment` drop out.
  fireEvent.click(checkbox("Asteroid Belt"));
  expect(scopeState()).toEqual(["on", "locked", "locked", "locked"]);
  // Checked again: the earlier choice applies again.
  fireEvent.click(checkbox("Asteroid Belt"));
  expect(scopeState()).toEqual(["on", "on", "on", "off"]);
  // What the person unchecks themselves stays unchecked.
  fireEvent.click(checkbox(/^Comment/));
  expect(scopeState()).toEqual(["on", "on", "off", "off"]);
  fireEvent.click(checkbox("Asteroid Belt"));
  expect(scopeState()).toEqual(["on", "locked", "locked", "locked"]);
  fireEvent.click(submitButton());
  await screen.findByRole("dialog", { name: "Token created" });
  expect(sentBody(calls)).toMatchObject({ scopes: ["read"], projects: ["id-moonbase"] });
});

test("token form: without a selection archived projects count too", async () => {
  await openAs([
    project("moonbase", { name: "Moonbase", role: "viewer" }),
    project("old-stuff", {
      name: "Old Stuff",
      role: "editor",
      archivedAt: "2026-01-02T00:00:00.000Z",
    }),
  ]);
  await dialog().findByRole("checkbox", { name: "Moonbase" });
  await waitFor(() => expect(scopeState()).toEqual(["on", "on", "on", "off"]));
  fireEvent.click(checkbox("Moonbase"));
  expect(scopeState()).toEqual(["on", "locked", "locked", "locked"]);
});

test('token form without a project: no scope allowed, "Create token" disabled, a notice explains why', async () => {
  const calls = await openAs([]);
  await waitFor(() => expect(scopeState()).toEqual(["locked", "locked", "locked", "locked"]));
  expect(
    dialog().getByText("You are not in any project yet; a token could not reach anything."),
  ).toBeTruthy();
  expect(dialog().getByText("Your role allows no scope without a project.")).toBeTruthy();
  expect(submitButton().disabled).toBe(true);
  fireEvent.submit(submitButton().closest("form") as HTMLFormElement);
  expect(calls.some((c) => c.route === "POST /tokens")).toBe(false);
});
