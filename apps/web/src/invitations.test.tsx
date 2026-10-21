// Einladen und Reset-Links aus der Verwaltung (#204, F-71, ADR 0017): der Einladungsdialog mit Projektzeilen, die einmalige
// Anzeige des Links samt Warnungen, die Liste der Einladungen mit Widerrufen und der Reset-Link an der Kontokarte.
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
const SPACE = project("space-boys", { name: "Space Boys" });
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
/** Ein Klick neben den Dialog; Radix hört darauf erst nach dem ersten Takt. */
async function clickOutside() {
  await new Promise((resolve) => setTimeout(resolve, 10));
  fireEvent.pointerDown(document.body);
  fireEvent.pointerUp(document.body);
  fireEvent.click(document.body);
  await new Promise((resolve) => setTimeout(resolve, 20));
}

/** Die Caches des Query-Clients als Text: Schlüssel und Daten der Queries, Schlüssel und Zustand der Mutationen. */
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

/** Öffnet die Benutzerseite als Admin. */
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

/** Öffnet den Einladungsdialog und wartet, bis die Projekte geladen sind. */
async function openInvite() {
  fireEvent.click(await screen.findByRole("button", { name: "Invite person" }));
  await screen.findByRole("dialog", { name: "Invite person" });
  await waitFor(() =>
    expect(
      (dialog().getByRole("button", { name: "Create link" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
}

/** Stellt eine Einladung ohne Angaben aus und wartet auf die Anzeige. */
async function issueInvite() {
  await openInvite();
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  await screen.findByRole("dialog", { name: "Invitation created" });
}

test("Dialog: ohne Zeile der Hinweis, Projekte höchstens einmal, keine archivierten, Rollen mit Namen; kein Admin-Recht", async () => {
  const { calls } = await openUsers();
  await openInvite();

  expect(dialog().getByText(/Without a project, the person sees nothing/)).toBeTruthy();
  // Kein Schalter und kein Feld für Admin-Recht.
  expect(dialog().queryByRole("checkbox")).toBeNull();
  expect(dialog().queryByLabelText(/admin/i)).toBeNull();
  expect(options(select("Valid for"))).toEqual(["1 day", "7 days", "30 days"]);
  expect((select("Valid for") as HTMLSelectElement).value).toBe("7");

  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  expect(dialog().queryByText(/Without a project/)).toBeNull();
  const role = select("Role in Moon Base") as HTMLSelectElement;
  expect(options(role)).toEqual(["Viewer", "Commenter", "Editor", "Project admin"]);
  expect(role.value).toBe("viewer");
  expect(options(projectSelects()[0] as HTMLElement)).toEqual(["Moon Base", "Space Boys"]);

  // Die zweite Zeile nimmt das freie Projekt; jede Zeile bietet nur ihr eigenes und keins der anderen an.
  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  const [first, second] = projectSelects();
  expect(options(first as HTMLElement)).toEqual(["Moon Base"]);
  expect(options(second as HTMLElement)).toEqual(["Space Boys"]);
  expect(dialog().queryByRole("button", { name: "Add project" })).toBeNull();
  expect(dialog().getByText("All active projects are chosen.")).toBeTruthy();
  expect(dialog().queryByText("Old Stuff")).toBeNull();

  // Entfernen gibt das Projekt wieder frei.
  fireEvent.click(dialog().getByRole("button", { name: "Remove Moon Base" }));
  expect(options(projectSelects()[0] as HTMLElement)).toEqual(["Moon Base", "Space Boys"]);
  expect(dialog().getByRole("button", { name: "Add project" })).toBeTruthy();
  expect(count(calls, "POST /invitations")).toBe(0);
});

test("Dialog: sendet genau Notiz, Namensvorschlag, Gültigkeit und die Mitgliedschaften, nie isAdmin", async () => {
  const { calls } = await openUsers();
  await openInvite();

  type("Suggested name", "  Anna Neu ");
  type("Note", "Für das Mondprojekt");
  fireEvent.change(select("Valid for"), { target: { value: "30" } });
  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  // Die erste Zeile wechselt das Projekt nicht (Space ist vergeben); die zweite bekommt eine andere Rolle.
  fireEvent.change(select("Role in Space Boys"), { target: { value: "editor" } });
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  await screen.findByRole("dialog", { name: "Invitation created" });

  const posts = calls.filter((c) => c.route === "POST /invitations");
  expect(posts).toHaveLength(1);
  expect(posts[0]?.body).toEqual({
    note: "Für das Mondprojekt",
    suggestedName: "Anna Neu",
    expiresInDays: 30,
    memberships: [
      { project: MOON.id, role: "viewer" },
      { project: SPACE.id, role: "editor" },
    ],
  });
});

test("Dialog: ohne Angaben gehen nur Gültigkeit und leere Mitgliedschaften", async () => {
  const { calls } = await openUsers();
  await issueInvite();
  expect(calls.find((c) => c.route === "POST /invitations")?.body).toEqual({
    expiresInDays: 7,
    memberships: [],
  });
});

test("Dialog: Wechsel des Projekts in einer Zeile behält die Rolle", async () => {
  const { calls } = await openUsers();
  await openInvite();
  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  fireEvent.change(select("Role in Moon Base"), { target: { value: "commenter" } });
  fireEvent.change(projectSelects()[0] as HTMLElement, { target: { value: SPACE.id } });
  expect((select("Role in Space Boys") as HTMLSelectElement).value).toBe("commenter");
  fireEvent.click(dialog().getByRole("button", { name: "Create link" }));
  await screen.findByRole("dialog", { name: "Invitation created" });
  expect(calls.find((c) => c.route === "POST /invitations")?.body?.memberships).toEqual([
    { project: SPACE.id, role: "commenter" },
  ]);
});

test("einmalig: Link mit Kopieren, in keinem Cache; Klick daneben schließt nicht; nach „Done“ ist er nirgends mehr", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const { router } = await openUsers();
  const { queryClient } = router.options.context;
  const url = `https://kiste.example/einladung#t=${INVITE_TOKEN}`;

  await issueInvite();
  expect(dialog().getByText(url).tagName).toBe("CODE");
  expect(dialog().getByText(/Only visible now/)).toBeTruthy();
  expect(dialog().getByText(/Valid until/)).toBeTruthy();
  expect(cacheDump(queryClient)).not.toContain(INVITE_TOKEN);
  // Der Fokus liegt auf der Überschrift (deren Hülle), damit der Screenreader sie vorliest.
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
  // Die Liste lädt neu und zeigt die Einladung, ohne Link.
  expect(await screen.findByText("Open")).toBeTruthy();
  expect(document.body.textContent).not.toContain(INVITE_TOKEN);

  // Ein neuer Dialog beginnt mit dem Formular.
  fireEvent.click(screen.getByRole("button", { name: "Invite person" }));
  await screen.findByRole("dialog", { name: "Invite person" });
  expect(document.body.textContent).not.toContain(INVITE_TOKEN);
});

test("Anfrage läuft: Esc, Klick daneben und Abbrechen schließen den Dialog nicht; danach erscheint der Link", async () => {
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
])("Warnungen bei %s", async (publicUrl, expected) => {
  await openUsers({ publicUrl });
  await issueInvite();
  const notes = dialog().queryAllByRole("note");
  expect(notes).toHaveLength(expected.length);
  expected.forEach((text, i) => {
    expect(notes[i]?.textContent).toMatch(text);
  });
});

test("Warnungen: http und localhost sind verschiedene Texte", async () => {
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

test("Liste: Status, Frist bzw. Konto und Projekte; Widerrufen nur bei offenen, nach Rückfrage, lädt neu", async () => {
  const { calls, state } = await openUsers({
    invitations: [
      invitation("i1", {
        note: "Für Anna",
        suggestedName: "Anna Neu",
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
      invitation("i3", { note: "Alt", status: "revoked", revokedAt: "2026-01-02T00:00:00.000Z" }),
      invitation("i4", {
        note: "Vergessen",
        status: "expired",
        expiresAt: "2026-01-03T00:00:00.000Z",
      }),
    ],
  });
  const list = within(await screen.findByRole("list", { name: "Invitations" }));
  const item = (title: string) =>
    within(list.getByRole("heading", { name: title, level: 3 }).closest("li") as HTMLElement);

  expect(list.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
    "Für Anna",
    "Ben",
    "Alt",
    "Vergessen",
  ]);
  const anna = item("Für Anna");
  expect(anna.getByText("Open")).toBeTruthy();
  expect(anna.getByText(/valid until/)).toBeTruthy();
  expect(anna.getByText("Suggested name: Anna Neu")).toBeTruthy();
  expect(anna.getByText("Moon Base · Viewer")).toBeTruthy();
  expect(anna.getByText("Space Boys · Editor")).toBeTruthy();
  expect(item("Ben").getByText("Used")).toBeTruthy();
  expect(item("Ben").getByText("used by @ben")).toBeTruthy();
  expect(item("Ben").getByText("No projects")).toBeTruthy();
  expect(item("Alt").getByText("Revoked")).toBeTruthy();
  expect(item("Vergessen").getByText("Expired")).toBeTruthy();
  for (const title of ["Ben", "Alt", "Vergessen"]) {
    expect(item(title).queryByRole("button", { name: /Revoke/ })).toBeNull();
  }

  // Abbrechen ändert nichts.
  const loads = count(calls, "GET /invitations");
  fireEvent.click(anna.getByRole("button", { name: "Revoke invitation Für Anna" }));
  await screen.findByRole("dialog", { name: "Revoke invitation “Für Anna”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
  expect(count(calls, "POST /invitations/i1/revoke")).toBe(0);

  fireEvent.click(anna.getByRole("button", { name: "Revoke invitation Für Anna" }));
  await screen.findByRole("dialog", { name: "Revoke invitation “Für Anna”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Revoke invitation" }));
  await closed();
  expect(count(calls, "POST /invitations/i1/revoke")).toBe(1);
  expect(state.invitations?.[0]?.status).toBe("revoked");
  await waitFor(() => expect(item("Für Anna").getByText("Revoked")).toBeTruthy());
  expect(count(calls, "GET /invitations")).toBeGreaterThan(loads);
  expect(item("Für Anna").queryByRole("button", { name: /Revoke/ })).toBeNull();
});

test("Liste: Leerzustand", async () => {
  await openUsers();
  expect(await screen.findByText("No invitations yet")).toBeTruthy();
});

test("Liste: eine angenommene Einladung steht danach als benutzt da", async () => {
  const { state, router } = await openUsers();
  await issueInvite();
  fireEvent.click(dialog().getByRole("button", { name: "Done" }));
  await closed();
  // Die Person nimmt die Einladung an (im Fake über den Link, den das Ausstellen angelegt hat).
  const link = state.links?.[INVITE_TOKEN];
  expect(link?.kind).toBe("invite");
  const response = await fetch(`${window.location.origin}/api/v1/account-links/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token: INVITE_TOKEN,
      handle: "neu",
      name: "Neu",
      password: "neues-passwort-1234",
    }),
  });
  expect(response.status).toBe(201);
  // Wieder als Admin (das Einlösen meldete den Fake als neue Person an).
  state.me = {};
  await router.options.context.queryClient.invalidateQueries({ queryKey: ["invitations"] });
  expect(await screen.findByText("used by @neu")).toBeTruthy();
});

test("Reset: Standard ohne Tokens und 24 Stunden; die Anzeige ersetzt den offenen Link, die Karte zeigt die Frist", async () => {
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
  expect(dialog().getByText(`https://kiste.example/einladung#t=${RESET_TOKEN}`).tagName).toBe(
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

  // Ein zweiter Link: Der Dialog nennt den offenen, der ersetzt wird.
  fireEvent.click(anna.getByRole("button", { name: "Issue reset link for Anna Berg" }));
  await screen.findByRole("dialog", { name: "Reset link for Anna Berg" });
  expect(dialog().getByText(/The open link \(valid until .+\) will be replaced/)).toBeTruthy();
});

test("Reset: mit „Revoke tokens“ und 7 Tagen; die Anzeige nennt die Zahl widerrufener Tokens", async () => {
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

test("Reset: bei deaktivierten Konten und der eigenen Karte nicht angeboten; `account_disabled` hat einen Text", async () => {
  const { state } = await openUsers({ accounts: [SELF, ANNA, OLGA] });
  const card = async (name: string) =>
    within((await screen.findByRole("heading", { name, level: 2 })).closest("li") as HTMLElement);
  expect((await card("Olga Alt")).queryByRole("button", { name: /reset link/i })).toBeNull();
  expect((await card("Rainer")).queryByRole("button", { name: /reset link/i })).toBeNull();

  // Ein anderer Admin hat Anna inzwischen deaktiviert: Der Server lehnt ab, der Dialog erklärt es.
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
