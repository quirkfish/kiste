// Audit-Log im Verwaltungsbereich (#210, F-75, ADR 0018): Zeilen mit Zeit, Akteur, Aktion und Ziel, Filter in der Adresse,
// Cursor-Seiten, Zustände und das Tor für Nicht-Admins.
import { AUDIT_ACTIONS } from "@kiste/core";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import en from "./locales/en.json";
import {
  auditEvent,
  type Call,
  type FakeState,
  fakeServer,
  project,
  renderApp,
  type,
} from "./test-utils";

afterEach(cleanup);

const HOUR = 3600_000;
const MOON = project("moon-base", { name: "Moon Base" });
const SPACE = project("space-boys", { name: "Space Boys" });

const auditCalls = (calls: Call[]) => calls.filter((c) => c.route === "GET /audit");
const lastQuery = (calls: Call[]) => Object.fromEntries(auditCalls(calls).at(-1)?.query ?? []);
const table = () => within(screen.getByRole("table", { name: "Events" }));
/** Zeilen ohne die Kopfzeile. */
const rows = () =>
  table()
    .getAllByRole("row")
    .filter((row) => row.hasAttribute("data-audit-id"));
const rowOf = (id: string) => {
  const row = rows().find((r) => r.getAttribute("data-audit-id") === id);
  if (!row) throw new Error(`Keine Zeile ${id}`);
  return within(row);
};
const filters = () => within(screen.getByRole("search", { name: "Filter the audit log" }));

/** Öffnet das Audit-Log als Admin und wartet auf die erste Antwort. */
async function openAudit(extra: Partial<FakeState> = {}, path = "/admin/audit") {
  const state: FakeState = { loggedIn: true, projects: [MOON, SPACE], ...extra };
  const calls = fakeServer(state);
  const router = renderApp(path);
  await screen.findByRole("heading", { name: "Audit log", level: 1 });
  await waitFor(() => expect(auditCalls(calls).length).toBe(1));
  return { calls, router, state };
}

const ARCHIVED = auditEvent("asset.archived", {
  id: "e-archived",
  project: { id: MOON.id, slug: MOON.slug },
  target: { type: "asset", id: "a-hull", ref: "moon-base/hull" },
});
const BY_TOKEN = auditEvent("project.created", {
  id: "e-admin",
  actor: { auth: "admin", id: null, handle: null, kind: null, disabled: false },
  project: { id: SPACE.id, slug: SPACE.slug },
  target: { type: "project", id: SPACE.id, ref: "space-boys" },
  details: { name: "Space Boys", slug: "space-boys" },
  requestId: "req-42",
});
const PRUNED = auditEvent("audit.pruned", {
  id: "e-system",
  actor: { auth: "system", id: null, handle: null, kind: null, disabled: false },
});
const BY_OLGA = auditEvent("password.changed", {
  id: "e-olga",
  actor: { auth: "session", id: "u-olga", handle: "olga", kind: "human", disabled: true },
  target: { type: "user", id: "u-olga", ref: "@olga" },
});
const PRESIGNED = auditEvent("file.downloaded", {
  id: "e-presigned",
  actor: { auth: "token", id: "agent-comfy", handle: "comfy-bot", kind: "agent", disabled: false },
  via: "presigned",
  project: { id: MOON.id, slug: MOON.slug },
  target: { type: "version", id: "v-hull-3", ref: "moon-base/hull@3" },
  count: 7,
  lastAt: new Date(Date.now() - HOUR).toISOString(),
});
const SAMPLE = [ARCHIVED, BY_TOKEN, PRUNED, BY_OLGA, PRESIGNED];

test("Zeilen mit Zeit, Akteur, Aktion und Ziel; Admin-Token, System, deaktiviert, vorsigniert und ×n", async () => {
  await openAudit({ audit: SAMPLE });
  await waitFor(() => expect(rows()).toHaveLength(5));
  expect(
    table()
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Time", "Who", "What", "Target"]);

  const archived = rowOf("e-archived");
  expect(archived.getByText("this minute").getAttribute("title")).toMatch(/\d/);
  expect(archived.getByText("@rainer")).toBeTruthy();
  expect(archived.getByRole("img", { name: "Person" })).toBeTruthy();
  expect(archived.getByText("archived the asset")).toBeTruthy();
  expect(archived.getByRole("button", { name: "Filter by moon-base/hull" })).toBeTruthy();
  expect(archived.getByRole("link", { name: "Open moon-base/hull" }).getAttribute("href")).toBe(
    "/p/moon-base/a/hull",
  );

  const admin = rowOf("e-admin");
  expect(admin.getByText("Admin token")).toBeTruthy();
  expect(admin.queryByRole("img")).toBeNull();
  expect(admin.getByRole("link", { name: "Open space-boys" }).getAttribute("href")).toBe(
    "/p/space-boys",
  );
  // Details: aufklappbar, mit den `details` als JSON und der Request-ID.
  const summary = admin.getByText("Details");
  expect(summary.tagName).toBe("SUMMARY");
  expect(summary.closest("details")?.textContent).toContain('"slug": "space-boys"');
  expect(summary.closest("details")?.textContent).toContain("Request ID: req-42");

  expect(rowOf("e-system").getByText("System")).toBeTruthy();
  expect(rowOf("e-system").getByText("deleted old log entries")).toBeTruthy();
  expect(rowOf("e-system").queryByText("Details")).toBeNull();

  const olga = rowOf("e-olga");
  // Einmal als Akteur, einmal als Ziel.
  expect(olga.getAllByText("@olga")).toHaveLength(2);
  expect(olga.getByText("disabled")).toBeTruthy();
  // Benutzer sind kein Ziel mit eigener Seite: nur der Filter.
  expect(olga.queryByRole("link")).toBeNull();

  const presigned = rowOf("e-presigned");
  expect(presigned.getByRole("img", { name: "Agent" })).toBeTruthy();
  expect(presigned.getByText("presigned")).toBeTruthy();
  expect(presigned.getByText("×7").getAttribute("title")).toMatch(/^7 accesses, last /);
  expect(presigned.getByRole("link", { name: "Open moon-base/hull@3" }).getAttribute("href")).toBe(
    "/p/moon-base/a/hull?v=3",
  );
});

test("auf Deutsch: Aktionen, Admin-Token, System, deaktiviert, vorsigniert", async () => {
  try {
    await i18n.changeLanguage("de");
    fakeServer({ loggedIn: true, projects: [MOON], audit: SAMPLE });
    renderApp("/admin/audit");
    await screen.findByRole("heading", { name: "Audit-Log", level: 1 });
    const grid = within(await screen.findByRole("table", { name: "Ereignisse" }));
    expect(grid.getByText("hat das Asset archiviert")).toBeTruthy();
    expect(grid.getByText("Admin-Token")).toBeTruthy();
    expect(grid.getByText("System")).toBeTruthy();
    expect(grid.getByText("deaktiviert")).toBeTruthy();
    expect(grid.getByText("vorsigniert")).toBeTruthy();
    expect(grid.getByText("×7")).toBeTruthy();
    expect(grid.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Zeit",
      "Wer",
      "Was",
      "Ziel",
    ]);
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("jede Aktion des Katalogs zeigt ihren Text, eine unbekannte ihren Code", async () => {
  const events = [
    ...AUDIT_ACTIONS.map((action) => auditEvent(action, { id: `e-${action}` })),
    auditEvent("board.created", { id: "e-unknown" }),
  ];
  await openAudit({ audit: events });
  // Der Katalog ist länger als eine Seite (50): weiterblättern, bis alle Zeilen da sind.
  for (let shown = 0; shown < events.length; ) {
    await waitFor(() => expect(rows().length).toBeGreaterThan(shown));
    shown = rows().length;
    if (shown < events.length) fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  }
  expect(rows()).toHaveLength(AUDIT_ACTIONS.length + 1);
  const texts = en.audit.action as Record<string, Record<string, string>>;
  for (const action of AUDIT_ACTIONS) {
    const [object = "", verb = ""] = action.split(".");
    expect(rowOf(`e-${action}`).getByText(String(texts[object]?.[verb]))).toBeTruthy();
  }
  expect(rowOf("e-unknown").getByText("board.created")).toBeTruthy();
});

test("jeder Filter steht in der Adresse und löst genau eine Abfrage aus; die Zurück-Taste stellt ihn wieder her", async () => {
  const { calls, router } = await openAudit({ audit: SAMPLE });
  expect(lastQuery(calls)).toEqual({ limit: "50" });
  const search = () => router.state.location.search as Record<string, unknown>;

  fireEvent.change(filters().getByLabelText("Project"), { target: { value: "moon-base" } });
  await waitFor(() => expect(auditCalls(calls)).toHaveLength(2));
  expect(search().project).toBe("moon-base");
  expect(lastQuery(calls)).toEqual({ limit: "50", project: "moon-base" });
  await waitFor(() => expect(rows()).toHaveLength(2));

  const action = filters().getByLabelText("Action") as HTMLSelectElement;
  const group = [...action.querySelectorAll("optgroup")].find((g) => g.label === "Assets");
  expect(group?.querySelector("option")?.textContent).toBe("All: Assets");
  fireEvent.change(action, { target: { value: "asset." } });
  await waitFor(() => expect(auditCalls(calls)).toHaveLength(3));
  expect(search().action).toBe("asset.");
  expect(lastQuery(calls)).toEqual({ limit: "50", project: "moon-base", action: "asset." });
  await waitFor(() => expect(rows()).toHaveLength(1));

  const before = Date.now();
  fireEvent.change(filters().getByLabelText("Time range"), { target: { value: "24h" } });
  await waitFor(() => expect(auditCalls(calls)).toHaveLength(4));
  expect(search().range).toBe("24h");
  const from = Date.parse(lastQuery(calls).from ?? "");
  expect(from).toBeGreaterThanOrEqual(before - 24 * HOUR);
  expect(from).toBeLessThanOrEqual(Date.now() - 24 * HOUR);

  // Wer: entprellt, eine Abfrage für das ganze Wort.
  type("Who (handle)", "o");
  type("Who (handle)", "ol");
  type("Who (handle)", "@olga");
  await waitFor(() => expect(search().actor).toBe("olga"));
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  expect(auditCalls(calls)).toHaveLength(5);
  expect(lastQuery(calls)).toMatchObject({ actor: "olga", action: "asset." });

  // Zurück: der Zustand vor „Wer“, ohne neue Rechnung des Zeitraums außer der einen Abfrage.
  act(() => router.history.back());
  await waitFor(() => expect(search().actor).toBeUndefined());
  expect((filters().getByLabelText("Who (handle)") as HTMLInputElement).value).toBe("");
  act(() => router.history.back());
  await waitFor(() => expect(search().range).toBeUndefined());
  expect((filters().getByLabelText("Time range") as HTMLSelectElement).value).toBe("");
  await waitFor(() =>
    expect(lastQuery(calls)).toEqual({ limit: "50", project: "moon-base", action: "asset." }),
  );

  fireEvent.click(filters().getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(search().project).toBeUndefined());
  expect(search().action).toBeUndefined();
  await waitFor(() => expect(rows()).toHaveLength(5));
});

test("ungültige Werte in der Adresse fallen weg, gültige bleiben", async () => {
  const { calls, router } = await openAudit(
    { audit: SAMPLE },
    "/admin/audit?action=nope&range=2y&target=foo&project=moon-base&actor=%40olga",
  );
  expect(lastQuery(calls)).toEqual({ limit: "50", project: "moon-base", actor: "olga" });
  const search = router.state.location.search as Record<string, unknown>;
  expect(search.action).toBeUndefined();
  expect(search.range).toBeUndefined();
  expect(search.target).toBeUndefined();
  expect(auditCalls(calls)).toHaveLength(1);
});

test("„Mehr laden“ hängt Seiten an, ist beim Laden deaktiviert und verschwindet auf der letzten", async () => {
  const events = Array.from({ length: 120 }, (_, i) =>
    auditEvent("project.updated", { id: `e-${i}` }),
  );
  const { calls, state } = await openAudit({ audit: events });
  await waitFor(() => expect(rows()).toHaveLength(50));

  let release = () => {};
  state.blocked = { "GET /audit": new Promise<void>((resolve) => (release = resolve)) };
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  const loading = await screen.findByRole("button", { name: "Loading …" });
  expect((loading as HTMLButtonElement).disabled).toBe(true);
  expect(lastQuery(calls)).toMatchObject({ cursor: "50" });
  release();
  await waitFor(() => expect(rows()).toHaveLength(100));

  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  await waitFor(() => expect(rows()).toHaveLength(120));
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  expect(auditCalls(calls)).toHaveLength(3);
});

test("ein Klick auf das Ziel setzt den Filter, der Chip nimmt ihn wieder weg", async () => {
  const { calls, router } = await openAudit({ audit: SAMPLE });
  fireEvent.click(rowOf("e-archived").getByRole("button", { name: "Filter by moon-base/hull" }));
  await waitFor(() => expect(lastQuery(calls)).toEqual({ limit: "50", target: "asset:a-hull" }));
  expect((router.state.location.search as Record<string, unknown>).target).toBe("asset:a-hull");
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(filters().getByText("Target: asset:a-hull")).toBeTruthy();

  fireEvent.click(filters().getByRole("button", { name: "Remove target filter asset:a-hull" }));
  await waitFor(() => expect(lastQuery(calls)).toEqual({ limit: "50" }));
  expect((router.state.location.search as Record<string, unknown>).target).toBeUndefined();
  await waitFor(() => expect(rows()).toHaveLength(5));
});

test("der Reiter „Audit log“ steht in der Verwaltung", async () => {
  await openAudit({ audit: SAMPLE });
  const tabs = within(screen.getByRole("navigation", { name: "Administration" }));
  const tab = tabs.getByRole("link", { name: "Audit log" });
  expect(tab.getAttribute("href")).toBe("/admin/audit");
  expect(tab.getAttribute("aria-current")).toBe("page");
});

test("Nicht-Admin: 404-Seite, keine Anfrage an /audit, kein Eintrag im Menü", async () => {
  const calls = fakeServer({ loggedIn: true, me: { isAdmin: false }, audit: SAMPLE });
  renderApp("/admin/audit");
  await screen.findByRole("heading", { name: "Page not found", level: 1 });
  expect(screen.queryByRole("navigation", { name: "Administration" })).toBeNull();
  fireEvent.keyDown(await screen.findByRole("button", { name: "User menu" }), { key: "Enter" });
  expect(await screen.findByRole("menuitem", { name: "Account" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Administration" })).toBeNull();
  expect(auditCalls(calls)).toHaveLength(0);
});

test("leer: Hinweis auf den Zeitraum, wenn einer gewählt ist", async () => {
  await openAudit({ audit: [] });
  expect(await screen.findByText("No events for these filters")).toBeTruthy();
  expect(screen.getByText(/^Change the filters or reset them/)).toBeTruthy();
  cleanup();

  await openAudit({ audit: [] }, "/admin/audit?range=1h");
  expect(await screen.findByText("No events for these filters")).toBeTruthy();
  expect(screen.getByText(/^Nothing happened in the chosen time range/)).toBeTruthy();
});

test("Laden und Fehler mit „Erneut versuchen“", async () => {
  let release = () => {};
  const state: FakeState = {
    loggedIn: true,
    audit: SAMPLE,
    failing: ["GET /audit"],
    blocked: { "GET /audit": new Promise<void>((resolve) => (release = resolve)) },
  };
  const calls = fakeServer(state);
  renderApp("/admin/audit");
  expect(await screen.findByRole("status", { name: "Loading …" })).toBeTruthy();
  release();
  const alert = await screen.findByRole("alert", {}, { timeout: 3000 });
  expect(within(alert).getByText("Internal server error")).toBeTruthy();

  state.failing = [];
  const before = auditCalls(calls).length;
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(rows()).toHaveLength(5));
  expect(auditCalls(calls).length).toBe(before + 1);
});
