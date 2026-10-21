import { onlineManager } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test, vi } from "vitest";
import { formatDate } from "./lib/format";
import { apiToken, fakeServer, project, renderApp, secretOf, type } from "./test-utils";

const MOON = project("moon-base", { name: "Moon Base" });
const SPACE = project("space-boys", { name: "Space Boys" });
const OLD = project("old-stuff", { name: "Old Stuff", archivedAt: "2026-01-02T00:00:00.000Z" });
const DAY = 24 * 60 * 60 * 1000;
const at = (offset: number) => new Date(Date.now() + offset).toISOString();
/** Heutiges Datum (lokal) wie im vorbelegten Namen. */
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

/** Die Caches des Query-Clients als Text: Daten der Queries und Zustand der Mutationen. */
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

test("Liste: Präfix, Scopes, Projekte mit Namen, Ablauf und letzte Nutzung; widerrufene und abgelaufene ohne Widerrufen", async () => {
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
  await waitFor(() => expect(laptop?.getByText("Moon Base, Space Boys")).toBeTruthy());
  expect(laptop?.getByText(formatDate(expires, "en"))).toBeTruthy();
  expect(laptop?.getByText("3 days ago")).toBeTruthy();
  expect(laptop?.getByRole("button", { name: "Revoke token Laptop" })).toBeTruthy();

  expect(old?.getAllByText("Revoked").length).toBe(2); // Zustand und Zeile „Revoked: yesterday“
  expect(old?.getByText("yesterday")).toBeTruthy();
  expect(old?.queryByRole("button")).toBeNull();
  expect(stale?.getByText("Expired")).toBeTruthy();
  expect(stale?.queryByRole("button")).toBeNull();

  expect(fresh?.getByText("All projects")).toBeTruthy();
  expect(fresh?.getByText("Comment")).toBeTruthy();
  expect(fresh?.getAllByText("Never").length).toBe(2); // läuft nicht ab, nie benutzt
  expect(fresh?.queryByText("Revoked")).toBeNull();
});

test("keine Tokens: Hinweis statt Liste", async () => {
  fakeServer({ loggedIn: true });
  renderApp("/tokens");
  expect(await screen.findByText("No tokens yet")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "API tokens" })).toBeNull();
});

test("Anlegen: Voreinstellung ist Name mit Datum, alle drei Scopes, 90 Tage und alle Projekte; ohne Scope geht es nicht", async () => {
  fakeServer({ loggedIn: true, projects: [MOON, OLD] });
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await screen.findByRole("dialog", { name: "New token" });
  await dialog().findByRole("checkbox", { name: "Moon Base" });

  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(`Command line ${today()}`);
  expect(checkbox(/^Read/).checked).toBe(true);
  expect(checkbox(/^Write/).checked).toBe(true);
  expect(checkbox(/^Comment/).checked).toBe(true);
  expect(checkbox("Moon Base").checked).toBe(false);
  // Archivierte Projekte bietet der Dialog nicht an.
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

  fireEvent.click(checkbox("Moon Base"));
  expect(dialog().getByText(/^Only the selected project\./)).toBeTruthy();
});

test("Anlegen: Name, Scopes, Projekte (als IDs) und Ablauf gehen an den Server", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON, SPACE] });
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await dialog().findByRole("checkbox", { name: "Moon Base" });
  type("Name", "  Laptop CLI ");
  // Abwählen geht: ohne „Write“.
  fireEvent.click(checkbox(/^Write/));
  fireEvent.click(checkbox("Space Boys"));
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

test("Anlegen ohne Eingabe: vorbelegter Name, alle drei Scopes, alle Projekte, 90 Tage", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON] });
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await dialog().findByRole("checkbox", { name: "Moon Base" });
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

test("Anlegen mit „Never“: kein Ablauf; ein Fehler bleibt im Dialog, die Eingaben auch", async () => {
  const state = { loggedIn: true, projects: [MOON], failing: ["POST /tokens"] };
  const calls = fakeServer(state);
  renderApp("/tokens");

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await dialog().findByRole("checkbox", { name: "Moon Base" });
  type("Name", "Laptop");
  fireEvent.change(screen.getByLabelText("Expires"), { target: { value: "never" } });
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));

  expect((await dialog().findByRole("alert")).textContent).toBe("Internal server error");
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Laptop");
  expect(screen.queryByRole("dialog", { name: "Token created" })).toBeNull();
  // Nach dem Fehler ist nichts mehr unterwegs: erneut senden und Abbrechen gehen wieder.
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

test("Anfrage läuft: Esc, Klick daneben und Abbrechen schließen den Dialog nicht; danach erscheint das Token", async () => {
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
  // Radix hört auf Klicks daneben erst nach dem ersten Takt.
  await new Promise((resolve) => setTimeout(resolve, 10));
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));

  // Die Schaltfläche zeigt die laufende Anfrage; Abbrechen ist gesperrt.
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

  // Mit der Antwort erscheint das Token, die Sperre ist weg: Esc schließt jetzt (der Klick daneben bleibt bis „Done“ gesperrt).
  respond();
  await screen.findByRole("dialog", { name: "Token created" });
  expect(screen.getByText(secretOf(1))).toBeTruthy();
  expect(calls.filter((c) => c.route === "POST /tokens").length).toBe(1);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await closed();
  expect(document.body.textContent).not.toContain(secretOf(1));
});

test("offline: Anlegen scheitert sofort mit Meldung, statt zu pausieren; später geht keine Anfrage mehr raus", async () => {
  const calls = fakeServer({ loggedIn: true, offline: ["POST /tokens"] });
  renderApp("/tokens");
  await screen.findByText("No tokens yet");
  await screen.findByText("No active projects");

  try {
    // Der Browser ist offline: TanStack Query würde die Mutation sonst pausieren und nach der Verbindung nachholen.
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

    // Statt „Creating …“ ohne Ende: die Meldung, Schaltflächen wieder frei.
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

    // Der Dialog lässt sich schließen; kommt die Verbindung wieder, holt nichts das Anlegen nach.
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

test("offline: Widerrufen scheitert sofort mit Meldung; nach Abbrechen und Verbindung wird nichts nachgeholt", async () => {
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

test("einmalige Anzeige: Token und Schnipsel mit Adresse, Kopieren; nach „Done“ ist das Token nirgends mehr", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  fakeServer({ loggedIn: true, projects: [MOON] });
  const router = renderApp("/tokens");
  const { queryClient } = router.options.context;
  const secret = secretOf(1);
  const origin = window.location.origin;

  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await dialog().findByRole("checkbox", { name: "Moon Base" });
  type("Name", "Laptop");
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));

  await screen.findByRole("dialog", { name: "Token created" });
  expect(dialog().getByText(secret).tagName).toBe("CODE");
  expect(dialog().getByText(`kiste login ${origin}`)).toBeTruthy();
  expect(dialog().getByText(`KISTE_SERVER=${origin} KISTE_TOKEN=${secret}`)).toBeTruthy();
  expect(
    dialog().getByText(
      `claude mcp add --transport http kiste ${origin}/mcp --header "Authorization: Bearer ${secret}"`,
    ),
  ).toBeTruthy();
  // Das Token steht in keinem Cache, auch nicht im Cache der Mutation, die es geholt hat.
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
      `claude mcp add --transport http kiste ${origin}/mcp --header "Authorization: Bearer ${secret}"`,
    ),
  );

  fireEvent.click(dialog().getByRole("button", { name: "Done" }));
  await closed();

  // Weg aus der Seite, aus den Caches des Query-Clients und aus dem Speicher des Browsers; die Liste hat nur das Präfix.
  expect(document.body.textContent).not.toContain(secret);
  expect(cacheDump(queryClient)).not.toContain(secret);
  expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(secret);
  expect(await screen.findByText("kiste_Fake0001…")).toBeTruthy();

  // Ein neuer Dialog beginnt mit der Vorbelegung; vom Token ist nichts übrig.
  fireEvent.click(screen.getByRole("button", { name: "New token" }));
  await screen.findByRole("dialog", { name: "New token" });
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(`Command line ${today()}`);
  expect(document.body.textContent).not.toContain(secret);
});

test("einmalige Anzeige: Esc schließt und verwirft das Token, ein Klick daneben nicht", async () => {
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

  // Ein Klick neben den Dialog (auf die Seite dahinter) lässt das Token stehen: Es ließe sich nicht zurückholen.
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

test("Widerrufen fragt nach: Abbrechen ändert nichts, Bestätigen widerruft und setzt den Fokus auf das Token", async () => {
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
  // Die Schaltfläche ist weg; der Fokus ging auf das Token statt auf die Seite.
  // Die Listeneinträge der Seitenleiste stehen davor: nur die der Token-Liste zählen.
  await waitFor(async () =>
    expect(document.activeElement).toBe((await items()).getAllByRole("listitem")[0]),
  );
});

test("Widerrufen scheitert: Meldung im Dialog, das Token bleibt aktiv", async () => {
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

test("auf Deutsch: Seite, Dialog und Hinweise", async () => {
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

// Persönliche Tokens wirken höchstens mit der Rolle (#191, F-72, ADR 0016). Die Erwartung je Rolle von Hand.
const NEEDS_COMMENTER = "This needs at least the role: Commenter.";
const NEEDS_EDITOR = "This needs at least the role: Editor.";

/** Öffnet „New token“ als Mensch ohne Admin-Rechte mit den Projekten `projects` (je mit Rolle). */
async function openAs(projects: ReturnType<typeof project>[]) {
  const calls = fakeServer({ loggedIn: true, me: { isAdmin: false }, projects });
  renderApp("/tokens");
  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  await screen.findByRole("dialog", { name: "New token" });
  return calls;
}
/** Welche Scopes angehakt und welche gesperrt sind, in der Reihenfolge der Form. */
const scopeState = () =>
  [/^Read/, /^Write/, /^Comment/].map((name) => {
    const box = checkbox(name);
    return box.disabled ? "locked" : box.checked ? "on" : "off";
  });
const submitButton = () =>
  dialog().getByRole("button", { name: "Create token" }) as HTMLButtonElement;
const sentBody = (calls: { route: string; body?: unknown }[]) =>
  calls.find((c) => c.route === "POST /tokens")?.body as { scopes: string[]; projects: string[] };

test.each([
  ["viewer", ["on", "locked", "locked"], [NEEDS_EDITOR, NEEDS_COMMENTER], ["read"]],
  ["commenter", ["on", "locked", "on"], [NEEDS_EDITOR], ["read", "comment"]],
  ["editor", ["on", "on", "on"], [], ["read", "write", "comment"]],
  ["project_admin", ["on", "on", "on"], [], ["read", "write", "comment"]],
] as const)(
  "Token-Formular als %s: nur die Scopes der Rolle, gesperrte mit Hinweis und nie im Body",
  async (role, state, notes, sent) => {
    const calls = await openAs([project("moon-base", { name: "Moon Base", role })]);
    await dialog().findByRole("checkbox", { name: "Moon Base" });
    await waitFor(() => expect(scopeState()).toEqual(state));
    for (const note of [NEEDS_COMMENTER, NEEDS_EDITOR]) {
      expect(dialog().queryByText(note) !== null).toBe((notes as readonly string[]).includes(note));
    }
    // Für Menschen ohne Admin-Rechte nennt der Hinweis nur die eigenen Projekte.
    expect(
      dialog().getByText(
        "Nothing selected: the token applies to all your projects, including ones you join later.",
      ),
    ).toBeTruthy();
    // Ein Klick auf ein gesperrtes Kästchen ändert nichts.
    if (state[1] === "locked") {
      fireEvent.click(checkbox(/^Write/));
      expect(scopeState()).toEqual(state);
    }
    fireEvent.click(submitButton());
    await screen.findByRole("dialog", { name: "Token created" });
    expect(sentBody(calls).scopes).toEqual(sent);
  },
);

test("Token-Formular: die Vorbelegung folgt der Projektauswahl", async () => {
  const calls = await openAs([
    project("moon-base", { name: "Moon Base", role: "editor" }),
    project("space-boys", { name: "Space Boys", role: "viewer" }),
  ]);
  await dialog().findByRole("checkbox", { name: "Moon Base" });
  // Nichts gewählt: alle Projekte, Moon Base lässt alles zu.
  await waitFor(() => expect(scopeState()).toEqual(["on", "on", "on"]));
  fireEvent.click(checkbox("Moon Base"));
  fireEvent.click(checkbox("Space Boys"));
  expect(scopeState()).toEqual(["on", "on", "on"]);
  // Moon Base abgewählt: In Space Boys ist die Person nur Betrachter, `write` und `comment` entfallen.
  fireEvent.click(checkbox("Moon Base"));
  expect(scopeState()).toEqual(["on", "locked", "locked"]);
  // Wieder gewählt: Der Wunsch gilt wieder.
  fireEvent.click(checkbox("Moon Base"));
  expect(scopeState()).toEqual(["on", "on", "on"]);
  // Was die Person selbst abwählt, bleibt abgewählt.
  fireEvent.click(checkbox(/^Comment/));
  expect(scopeState()).toEqual(["on", "on", "off"]);
  fireEvent.click(checkbox("Moon Base"));
  expect(scopeState()).toEqual(["on", "locked", "locked"]);
  fireEvent.click(submitButton());
  await screen.findByRole("dialog", { name: "Token created" });
  expect(sentBody(calls)).toMatchObject({ scopes: ["read"], projects: ["id-space-boys"] });
});

test("Token-Formular: ohne Auswahl zählen auch archivierte Projekte", async () => {
  await openAs([
    project("space-boys", { name: "Space Boys", role: "viewer" }),
    project("old-stuff", {
      name: "Old Stuff",
      role: "editor",
      archivedAt: "2026-01-02T00:00:00.000Z",
    }),
  ]);
  await dialog().findByRole("checkbox", { name: "Space Boys" });
  await waitFor(() => expect(scopeState()).toEqual(["on", "on", "on"]));
  fireEvent.click(checkbox("Space Boys"));
  expect(scopeState()).toEqual(["on", "locked", "locked"]);
});

test("Token-Formular ohne Projekt: kein Scope erlaubt, „Create token“ gesperrt, ein Hinweis erklärt es", async () => {
  const calls = await openAs([]);
  await waitFor(() => expect(scopeState()).toEqual(["locked", "locked", "locked"]));
  expect(
    dialog().getByText("You are not in any project yet; a token could not reach anything."),
  ).toBeTruthy();
  expect(dialog().getByText("Your role allows no scope without a project.")).toBeTruthy();
  expect(submitButton().disabled).toBe(true);
  fireEvent.submit(submitButton().closest("form") as HTMLFormElement);
  expect(calls.some((c) => c.route === "POST /tokens")).toBe(false);
});
