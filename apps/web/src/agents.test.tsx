import { onlineManager } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { agent, apiToken, fakeServer, project, renderApp, secretOf, type } from "./test-utils";

// Mittags nach Ortszeit, damit „1. Januar“ in jeder Zeitzone stimmt.
const COMFY = agent("comfy-bot", {
  name: "Comfy Bot",
  createdAt: new Date(2026, 0, 1, 12).toISOString(),
});
const OLD = agent("old-bot", { name: "Old Bot", disabledAt: "2026-01-02T00:00:00.000Z" });
const MOON = project("moon-base", { name: "Moon Base" });

afterEach(cleanup);

const dialog = () => within(screen.getByRole("dialog"));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const openUserMenu = async () =>
  fireEvent.keyDown(await screen.findByRole("button", { name: "User menu" }), { key: "Enter" });
const card = async (name: string) => {
  const heading = await screen.findByRole("heading", { name, level: 2 });
  return within(heading.closest("li") as HTMLElement);
};

test("Admin: Benutzermenü führt über „Administration“ zu den Agenten und zu „My tokens“", async () => {
  fakeServer({ loggedIn: true, agents: [COMFY] });
  const router = renderApp("/");
  await openUserMenu();

  expect(await screen.findByRole("menuitem", { name: "My tokens" })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitem", { name: "Administration" }));
  await screen.findByRole("heading", { name: "Users", level: 1 });
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Administration" })).getByRole("link", {
      name: "Agents",
    }),
  );
  await screen.findByRole("heading", { name: "Agents", level: 1 });
  expect(router.state.location.pathname).toBe("/admin/agents");
  await card("Comfy Bot");

  await openUserMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name: "My tokens" }));
  await screen.findByRole("heading", { name: "My tokens", level: 1 });
  expect(router.state.location.pathname).toBe("/tokens");
});

test("Nicht-Admin: kein Menüeintrag für die Verwaltung, aber für die eigenen Tokens", async () => {
  fakeServer({ loggedIn: true, me: { isAdmin: false } });
  renderApp("/");
  await openUserMenu();

  expect(await screen.findByRole("menuitem", { name: "My tokens" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Account" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Administration" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Agents" })).toBeNull();
  expect(screen.queryByText("Administration")).toBeNull();
});

test("Nicht-Admin: /admin/agents zeigt die 404-Seite und fragt keine Agenten ab; eigene Tokens gehen", async () => {
  const calls = fakeServer({
    loggedIn: true,
    me: { isAdmin: false },
    agents: [COMFY],
    tokens: [apiToken("t1", { name: "Laptop" })],
  });
  const router = renderApp("/admin/agents");

  await screen.findByRole("heading", { name: "Page not found", level: 1 });
  // Die Überschrift der Seite fehlt; der Abschnitt „Agents“ der Seitenleiste ist eine h2 und gehört zum Rahmen.
  expect(screen.queryByRole("heading", { name: "Agents", level: 1 })).toBeNull();
  expect(screen.queryByText("Comfy Bot")).toBeNull();
  // Die Seite steckt im App-Rahmen (Seitenleiste, Menü), der Link zurück führt zu den Projekten.
  expect(screen.getByRole("button", { name: "User menu" })).toBeTruthy();
  expect(calls.some((c) => c.route.startsWith("GET /agents"))).toBe(false);

  await router.navigate({ to: "/tokens" });
  expect(await screen.findByText("Laptop")).toBeTruthy();
});

test("Agentenliste lässt sich nicht laden: Meldung mit „Try again“", async () => {
  const state = { loggedIn: true, agents: [COMFY], failing: ["GET /agents"] };
  fakeServer(state);
  renderApp("/admin/agents");

  // Erst nach dem Wiederholen der Abfrage (1 s Pause) gibt sie auf.
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Internal server errorTry again");
  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await card("Comfy Bot");
}, 15_000);

test("Admin: Agenten mit Handle, Datum und letzter Aktivität, nach Handle sortiert, deaktivierte gekennzeichnet", async () => {
  // Die letzte Aktivität stand bis ADR 0029 in der Seitenleiste; jetzt sehen globale Admins sie hier.
  const active = { ...COMFY, lastActiveAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString() };
  fakeServer({ loggedIn: true, agents: [OLD, active] });
  renderApp("/admin/agents");

  const comfy = await card("Comfy Bot");
  expect(comfy.getByText("@comfy-bot")).toBeTruthy();
  expect(comfy.getByText("Created Jan 1, 2026")).toBeTruthy();
  expect(comfy.getByText("last active 2 hours ago")).toBeTruthy();
  expect(comfy.queryByText("Disabled")).toBeNull();
  expect(comfy.getByRole("button", { name: "Disable Comfy Bot" })).toBeTruthy();
  const old = await card("Old Bot");
  expect(old.getByText("Disabled")).toBeTruthy();
  expect(old.getByText("never active")).toBeTruthy();
  expect(old.getByRole("button", { name: "Enable Old Bot" })).toBeTruthy();
  // Nach Handle sortiert.
  const list = within(screen.getByRole("list", { name: "Agents" }));
  expect(list.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
    "Comfy Bot",
    "Old Bot",
  ]);
});

test("keine Agenten: Hinweis statt Liste", async () => {
  fakeServer({ loggedIn: true });
  renderApp("/admin/agents");
  expect(await screen.findByText("No agents yet")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Agents" })).toBeNull();
});

test("Agent anlegen: Handle folgt dem Namen, bis er von Hand geändert wird; das Muster wird geprüft", async () => {
  const calls = fakeServer({ loggedIn: true, agents: [] });
  renderApp("/admin/agents");

  fireEvent.click(await screen.findByRole("button", { name: "New agent" }));
  await screen.findByRole("dialog", { name: "New agent" });
  const handle = () => screen.getByLabelText("Handle") as HTMLInputElement;
  type("Name", "Comfy Bot");
  expect(handle().value).toBe("comfy-bot");
  expect(handle().validity.valid).toBe(true);

  type("Handle", "Bad Handle");
  expect(handle().validity.patternMismatch).toBe(true);
  expect(handle().maxLength).toBe(32);
  type("Handle", "comfy");
  expect(handle().validity.valid).toBe(true);
  type("Name", "Comfy Bot 2");
  expect(handle().value).toBe("comfy");

  fireEvent.click(dialog().getByRole("button", { name: "Save" }));
  await closed();
  expect(calls.find((c) => c.route === "POST /agents")?.body).toEqual({
    handle: "comfy",
    name: "Comfy Bot 2",
  });
  const created = await card("Comfy Bot 2");
  expect(created.getByText("@comfy")).toBeTruthy();
});

test("Agent anlegen mit vergebenem Handle: Meldung, der Dialog bleibt mit den Eingaben offen", async () => {
  fakeServer({ loggedIn: true, agents: [COMFY] });
  renderApp("/admin/agents");

  fireEvent.click(await screen.findByRole("button", { name: "New agent" }));
  await screen.findByRole("dialog");
  type("Name", "Comfy Bot");
  fireEvent.click(dialog().getByRole("button", { name: "Save" }));

  // Der Text aus `agents.errors.handle_taken`, nicht der allgemeine aus `errors.handle_taken`.
  expect((await dialog().findByRole("alert")).textContent).toBe(
    "This handle is already taken, also by people.",
  );
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Comfy Bot");
  expect((screen.getByLabelText("Handle") as HTMLInputElement).value).toBe("comfy-bot");
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
});

test("Umbenennen ändert nur den Namen; der Handle bleibt und wird erklärt", async () => {
  const calls = fakeServer({ loggedIn: true, agents: [COMFY] });
  renderApp("/admin/agents");

  fireEvent.click(await screen.findByRole("button", { name: "Rename Comfy Bot" }));
  await screen.findByRole("dialog", { name: "Rename agent" });
  expect(screen.queryByLabelText("Handle")).toBeNull();
  expect(
    dialog().getByText(
      "Only the name changes. The handle “@comfy-bot” stays, because @mentions, history and the creator search use it.",
    ),
  ).toBeTruthy();
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Comfy Bot");
  type("Name", "ComfyUI");
  fireEvent.click(dialog().getByRole("button", { name: "Save" }));

  await closed();
  expect(calls.find((c) => c.route === "PATCH /agents/agent-comfy-bot")?.body).toEqual({
    name: "ComfyUI",
  });
  const renamed = await card("ComfyUI");
  expect(renamed.getByText("@comfy-bot")).toBeTruthy();
});

test("Deaktivieren und Aktivieren fragen nach; ein deaktivierter Agent bekommt keine neuen Tokens", async () => {
  const calls = fakeServer({
    loggedIn: true,
    agents: [COMFY],
    agentTokens: { [COMFY.id]: [apiToken("t1", { name: "Workstation" })] },
  });
  renderApp("/admin/agents");
  const comfy = await card("Comfy Bot");
  fireEvent.click(comfy.getByRole("button", { name: "Tokens of Comfy Bot" }));
  expect(await comfy.findByRole("button", { name: "New token" })).toBeTruthy();

  fireEvent.click(comfy.getByRole("button", { name: "Disable Comfy Bot" }));
  await screen.findByRole("dialog", { name: "Disable Comfy Bot?" });
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
  expect(calls.some((c) => c.route.endsWith("/disable"))).toBe(false);
  await waitFor(() =>
    expect(document.activeElement).toBe(comfy.getByRole("button", { name: "Disable Comfy Bot" })),
  );

  fireEvent.click(comfy.getByRole("button", { name: "Disable Comfy Bot" }));
  await screen.findByRole("dialog", { name: "Disable Comfy Bot?" });
  fireEvent.click(dialog().getByRole("button", { name: "Disable agent" }));
  await closed();
  expect(calls.filter((c) => c.route.endsWith("/disable")).map((c) => c.route)).toEqual([
    "POST /agents/agent-comfy-bot/disable",
  ]);
  expect(await comfy.findByText("Disabled")).toBeTruthy();
  expect(comfy.queryByRole("button", { name: "New token" })).toBeNull();
  expect(comfy.getByText(/^A disabled agent gets no new tokens/)).toBeTruthy();
  // Die vorhandenen Tokens bleiben sichtbar und widerrufbar.
  expect(comfy.getByRole("button", { name: "Revoke token Workstation" })).toBeTruthy();

  fireEvent.click(comfy.getByRole("button", { name: "Enable Comfy Bot" }));
  await screen.findByRole("dialog", { name: "Enable Comfy Bot?" });
  fireEvent.click(dialog().getByRole("button", { name: "Enable agent" }));
  await closed();
  expect(calls.filter((c) => c.route.endsWith("/enable")).length).toBe(1);
  await waitFor(() => expect(comfy.queryByText("Disabled")).toBeNull());
  expect(comfy.getByRole("button", { name: "New token" })).toBeTruthy();
});

test("offline: Anlegen und Deaktivieren scheitern sofort mit Meldung; nach Abbrechen und Verbindung wird nichts nachgeholt", async () => {
  const calls = fakeServer({
    loggedIn: true,
    agents: [COMFY],
    offline: ["POST /agents", "POST /agents/agent-comfy-bot/disable"],
  });
  renderApp("/admin/agents");
  const comfy = await card("Comfy Bot");
  const offline = "No connection to the server. Check your connection and try again.";

  try {
    onlineManager.setOnline(false);
    fireEvent.click(screen.getByRole("button", { name: "New agent" }));
    await screen.findByRole("dialog", { name: "New agent" });
    type("Name", "Other Bot");
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    expect((await dialog().findByRole("alert")).textContent).toBe(offline);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await closed();

    fireEvent.click(comfy.getByRole("button", { name: "Disable Comfy Bot" }));
    await screen.findByRole("dialog", { name: "Disable Comfy Bot?" });
    fireEvent.click(dialog().getByRole("button", { name: "Disable agent" }));
    expect((await dialog().findByRole("alert")).textContent).toBe(offline);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    await closed();

    onlineManager.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls.filter((c) => c.route === "POST /agents").length).toBe(1);
    expect(calls.filter((c) => c.route.endsWith("/disable")).length).toBe(1);
    expect(comfy.queryByText("Disabled")).toBeNull();
    expect(screen.queryByText("Other Bot")).toBeNull();
  } finally {
    onlineManager.setOnline(true);
  }
});

test("Tokens eines Agenten: aufklappen, anlegen (einmalige Anzeige), widerrufen", async () => {
  const calls = fakeServer({
    loggedIn: true,
    projects: [MOON],
    agents: [COMFY, OLD],
    agentTokens: { [COMFY.id]: [apiToken("t0", { name: "Earlier", scopes: ["read", "comment"] })] },
  });
  renderApp("/admin/agents");
  const comfy = await card("Comfy Bot");

  // Zugeklappt fragt niemand Tokens ab.
  expect(calls.some((c) => c.route.includes("/tokens"))).toBe(false);
  const toggle = comfy.getByRole("button", { name: "Tokens of Comfy Bot" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(await comfy.findByText("Earlier")).toBeTruthy();
  expect(calls.filter((c) => c.route === "GET /agents/agent-comfy-bot/tokens").length).toBe(1);
  expect(calls.some((c) => c.route.includes("agent-old-bot"))).toBe(false);

  fireEvent.click(comfy.getByRole("button", { name: "New token" }));
  await screen.findByRole("dialog", { name: "New token for Comfy Bot" });
  await dialog().findByRole("checkbox", { name: "Moon Base" });
  // Vorbelegt: Name des Agenten mit Datum, alle drei Scopes.
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toMatch(
    /^Comfy Bot \d{4}-\d{2}-\d{2}$/,
  );
  type("Name", "Workstation");
  fireEvent.click(dialog().getByRole("checkbox", { name: /^Comment/ }));
  fireEvent.click(dialog().getByRole("checkbox", { name: "Moon Base" }));
  fireEvent.click(dialog().getByRole("button", { name: "Create token" }));

  await screen.findByRole("dialog", { name: "Token created" });
  expect(calls.find((c) => c.route === "POST /agents/agent-comfy-bot/tokens")?.body).toMatchObject({
    name: "Workstation",
    scopes: ["read", "write"],
    projects: [MOON.id],
  });
  expect(calls.some((c) => c.route === "POST /tokens")).toBe(false);
  expect(dialog().getByText(secretOf(1))).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Done" }));
  await closed();
  expect(document.body.textContent).not.toContain(secretOf(1));

  const workstation = within((await comfy.findByText("Workstation")).closest("li") as HTMLElement);
  expect(workstation.getByText("kiste_Fake0001…")).toBeTruthy();
  await waitFor(() => expect(workstation.getByText("Moon Base")).toBeTruthy());

  fireEvent.click(workstation.getByRole("button", { name: "Revoke token Workstation" }));
  await screen.findByRole("dialog", { name: "Revoke token “Workstation”?" });
  fireEvent.click(dialog().getByRole("button", { name: "Revoke token" }));
  await closed();
  expect(calls.filter((c) => c.route.endsWith("/revoke")).map((c) => c.route)).toEqual([
    "POST /agents/agent-comfy-bot/tokens/t1/revoke",
  ]);
  await waitFor(() => expect(workstation.getAllByText("Revoked").length).toBe(2));
  expect(workstation.queryByRole("button")).toBeNull();
});

test("auf Deutsch: Agenten, Rückfrage und Erklärung zum Handle", async () => {
  fakeServer({ loggedIn: true, agents: [COMFY] });
  try {
    await i18n.changeLanguage("de");
    renderApp("/admin/agents");
    await screen.findByRole("heading", { name: "Agenten", level: 1 });
    expect(await screen.findByText("Angelegt am 01.01.2026")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Comfy Bot umbenennen" }));
    expect(
      await screen.findByText(/^Nur der Name ändert sich\. Der Handle „@comfy-bot“ bleibt/),
    ).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});
