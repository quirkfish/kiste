import type { Version } from "@kiste/api";
import { QueryClient } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { inboxCountsQuery, inboxQuery } from "@/api";
import type { InboxEntry } from "@/lib/inbox";
import {
  comment,
  fakeServer,
  hit,
  inboxEntry,
  project,
  renderApp,
  statusChange,
  version,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const MOON = project("moon-base", { name: "Moon Base" });
const COMFY = { id: "u-comfy", handle: "comfy-bot", name: "ComfyUI", kind: "agent" } as const;
const BLENDER = { id: "u-blender", handle: "blender-bot", name: "Blender", kind: "agent" } as const;

/** Heute ist der 20. Oktober 2026, mittags nach Ortszeit (in jeder Zeitzone derselbe Kalendertag). */
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 9, day, hour, minute).toISOString();

/**
 * Ein Eintrag mit seinem Asset und den Versionen 1 bis `number`, wie der Server es dazu liefert; `versionFields` ändert
 * einzelne Versionen (nach Nummer).
 */
function delivered(
  projectSlug: string,
  name: string,
  number: number,
  fields: Partial<InboxEntry> = {},
  versionFields: Record<number, Partial<Version>> = {},
) {
  const entry = inboxEntry(projectSlug, name, {
    currentVersion: number,
    creator: COMFY,
    ...fields,
  });
  const asset = hit(projectSlug, name, { currentVersion: number, status: entry.status ?? "draft" });
  const versions = Array.from({ length: number }, (_, i) =>
    version(asset.id, i + 1, {
      creator: entry.creator,
      status: i + 1 === number ? (entry.status ?? "draft") : "draft",
      ...versionFields[i + 1],
    }),
  );
  return { entry, asset, versions };
}

const ANKER = delivered(
  "space-boys",
  "Anker",
  2,
  { reasons: ["review", "fix_reported"], changedAt: at(20, 11, 48) },
  {
    1: {
      provenance: { prompt: "ein rostiger Anker" },
      metadata: { auto: { image: { width: 512, height: 512, format: "png" } } },
    },
    2: {
      provenance: { prompt: "ein rostiger Anker, blaugrüne Patina" },
      note: "mehr Blau",
      metadata: { auto: { image: { width: 1024, height: 1024, format: "png" } } },
    },
  },
);
const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
/** Rainers Thread an Version 1, den ComfyUI in Version 2 als erledigt gemeldet hat. */
const FEEDBACK = [
  comment(ANKER.asset.id, "c1", {
    version: 1,
    author: RAINER,
    body: "Rost zu orange, bitte mehr Blau.",
    state: "resolved",
    resolvedBy: COMFY,
    resolvedAt: at(20, 11, 40),
    resolvedInVersion: 2,
    createdAt: at(19, 22, 7),
  }),
  comment(ANKER.asset.id, "c2", {
    version: 1,
    parentId: "c1",
    author: COMFY,
    body: "Erledigt in Version 2.",
    createdAt: at(20, 11, 45),
  }),
];
const RUMPF = delivered("space-boys", "Bergeschlepper Rumpf", 3, {
  creator: BLENDER,
  changedAt: at(20, 10, 0),
});
const KABINE = delivered("moon-base", "Kabine", 1, {
  type: "model",
  reasons: ["review", "mentioned"],
  changedAt: at(19, 17, 12),
});
const SCHIFF = inboxEntry("space-boys", "Schiff, Lauf 2", {
  kind: "candidate_set",
  creator: COMFY,
  counts: { none: 24, favorite: 2, rejected: 10, total: 36, promoted: 0 },
  changedAt: at(18, 9, 0),
});
/** Was bei Agenten liegt: ein offener Thread an einer Version von Blender. */
const TOR = delivered("moon-base", "Hangar-Tor", 2, {
  creator: BLENDER,
  reasons: ["open_thread"],
  changedAt: at(20, 9, 30),
});

const DELIVERIES = [ANKER, RUMPF, KABINE, TOR];

function state(
  inbox = { me: [ANKER.entry, RUMPF.entry, KABINE.entry, SCHIFF], agents: [TOR.entry] },
) {
  return {
    loggedIn: true,
    projects: [SPACE, MOON],
    users: [COMFY, BLENDER],
    assets: DELIVERIES.map((d) => d.asset),
    versions: Object.fromEntries(DELIVERIES.map((d) => [d.asset.id, d.versions])),
    comments: FEEDBACK,
    inbox,
  };
}

beforeEach(() => {
  // Nur die Uhr: Timer und Abfragen laufen wirklich.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 9, 20, 12, 0));
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

/** Die Zeilen der Liste in ihrer Reihenfolge. */
const rows = () => within(screen.getByRole("region", { name: "Entries" })).getAllByRole("link");
const row = (name: RegExp | string) =>
  within(screen.getByRole("region", { name: "Entries" })).getByRole("link", { name });
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const detailHeading = (name: string) => screen.findByRole("heading", { name, level: 2 });

test("Eingang: Gruppen nach Tag, Reiter mit den Zählern der API, der erste Eintrag ist gewählt", async () => {
  fakeServer(state());
  renderApp("/");

  await screen.findByRole("heading", { name: "Inbox", level: 1 });
  const tabs = within(screen.getByRole("tablist", { name: "Inbox lists" }));
  expect(
    (await tabs.findByRole("tab", { name: "Waiting for you 4" })).getAttribute("aria-selected"),
  ).toBe("true");
  expect(
    tabs.getByRole("tab", { name: "Waiting for agents 1" }).getAttribute("aria-selected"),
  ).toBe("false");

  // Heute, Gestern, Früher: je eine Überschrift und die Einträge darunter, neueste zuerst.
  const entries = await screen.findByRole("region", { name: "Entries" });
  expect(
    within(entries)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent),
  ).toEqual(["Today", "Yesterday", "Earlier"]);
  await waitFor(() => expect(rows()).toHaveLength(4));
  expect(rows().map((r) => r.getAttribute("href"))).toEqual([
    "/?entry=space-boys%2Fanker",
    "/?entry=space-boys%2Fbergeschlepper-rumpf",
    "/?entry=moon-base%2Fkabine",
    "/?entry=space-boys%2Fschiff-lauf-2",
  ]);

  // Der erste ist gewählt und im Detail zu sehen: „n von m“ und die Tasten sagen, wo man ist.
  expect(row(/^Anker/).getAttribute("aria-current")).toBe("page");
  expect(row(/^Kabine/).getAttribute("aria-current")).toBeNull();
  await detailHeading("Anker");
  expect(screen.getByText("1 of 4")).toBeTruthy();
});

test("Zeilen: Grund, Urheber (Agent als Quadrat, Mensch als Kreis) und Zeit; bei Sets der Stapel und die Zahl ohne Urteil", async () => {
  fakeServer(state());
  renderApp("/");

  // „Behebt dein Feedback“ ersetzt „Neue Version“ (visibleReasons).
  const anker = await waitFor(() => row(/^Anker/));
  expect(anker.textContent).toContain("v2");
  expect(anker.textContent).toContain("Fixes your feedback");
  expect(anker.textContent).not.toContain("New version");
  expect(within(anker).getByRole("img", { name: "Agent" })).toBeTruthy();
  expect(anker.textContent).toContain("12 minutes ago");

  expect(row(/^Bergeschlepper Rumpf/).textContent).toContain("New version");
  // Zwei Gründe, zwei Marken; gestern steht die Uhrzeit, nicht „vor 18 Stunden“.
  const kabine = row(/^Kabine/);
  expect(kabine.textContent).toContain("New version");
  expect(kabine.textContent).toContain("Mentions you");
  expect(kabine.textContent).toMatch(/5:12/);

  const schiff = row(/^Schiff, Lauf 2/);
  expect(schiff.textContent).toContain("Set");
  expect(schiff.textContent).toContain("24 unrated");
  expect(schiff.textContent).toContain("Oct 18");
});

test("J und K wählen den nächsten und vorigen Eintrag, die Adresse folgt; ein Klick wählt auch", async () => {
  fakeServer(state());
  const router = renderApp("/");
  await detailHeading("Anker");

  press("j");
  await detailHeading("Bergeschlepper Rumpf");
  expect(router.state.location.search).toEqual({ entry: "space-boys/bergeschlepper-rumpf" });
  expect(row(/^Bergeschlepper Rumpf/).getAttribute("aria-current")).toBe("page");
  expect(screen.getByText("2 of 4")).toBeTruthy();

  press("k");
  await detailHeading("Anker");
  // Am Anfang bleibt es stehen.
  press("k");
  expect(screen.getByText("1 of 4")).toBeTruthy();

  fireEvent.click(row(/^Kabine/));
  await detailHeading("Kabine");
  expect(router.state.location.search).toEqual({ entry: "moon-base/kabine" });

  // Am Ende auch; das Set hat kein Detail mit Version, aber einen Namen.
  press("j");
  await detailHeading("Schiff, Lauf 2");
  press("j");
  expect(screen.getByText("4 of 4")).toBeTruthy();
});

test("Reiter „Wartet auf Agenten“: eigene Liste, die Adresse und die Seitenleiste folgen", async () => {
  const calls = fakeServer(state());
  const router = renderApp("/");
  await detailHeading("Anker");

  const tabs = within(screen.getByRole("tablist", { name: "Inbox lists" }));
  fireEvent.mouseDown(tabs.getByRole("tab", { name: /Waiting for agents/ }));
  fireEvent.click(tabs.getByRole("tab", { name: /Waiting for agents/ }));

  await detailHeading("Hangar-Tor");
  expect(router.state.location.search).toEqual({ side: "agents", entry: undefined });
  expect(rows().map((r) => r.textContent)).toHaveLength(1);
  expect(row(/^Hangar-Tor/).textContent).toContain("Open thread");
  expect(calls.filter((c) => c.route === "GET /inbox").map((c) => c.query.get("side"))).toContain(
    "agents",
  );
  const main = within(await screen.findByRole("navigation", { name: "Main" }));
  expect(main.getByRole("link", { name: /^Waiting for agents/ }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(main.getByRole("link", { name: /^Inbox/ }).getAttribute("aria-current")).toBeNull();
});

test("Filter: Projekt fragt der Server, Typ filtert die Ansicht", async () => {
  const calls = fakeServer(state());
  const router = renderApp("/");
  await detailHeading("Anker");

  // Die Projekte der Auswahl kommen von der Seitenleiste; erst wenn sie da sind, gibt es die Option.
  await within(screen.getByLabelText("Project")).findByRole("option", { name: "Space Boys" });
  fireEvent.change(screen.getByLabelText("Project"), { target: { value: "space-boys" } });
  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(router.state.location.search).toMatchObject({ project: "space-boys" });
  expect(
    calls
      .filter((c) => c.route === "GET /inbox")
      .at(-1)
      ?.query.get("project"),
  ).toBe("space-boys");

  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "model" } });
  // Das Modell gehört zu Moon Base: In Space Boys bleibt nichts übrig.
  await screen.findByText("No entries match these filters");
  fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
  await waitFor(() => expect(rows()).toHaveLength(4));
  expect(router.state.location.search).toEqual({
    side: undefined,
    project: undefined,
    type: undefined,
    entry: undefined,
  });

  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "model" } });
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(row(/^Kabine/)).toBeTruthy();
});

test("neu: Der Punkt steht, bis der Eintrag gewählt war, und bleibt über das Neuladen weg", async () => {
  fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");

  // Der erste ist angezeigt und damit gesehen; die anderen sind neu.
  await waitFor(() => expect(within(row(/^Anker/)).queryByText("New")).toBeNull());
  expect(within(row(/^Bergeschlepper Rumpf/)).getByText("New")).toBeTruthy();
  expect(within(row(/^Kabine/)).getByText("New")).toBeTruthy();

  press("j");
  await detailHeading("Bergeschlepper Rumpf");
  await waitFor(() => expect(within(row(/^Bergeschlepper Rumpf/)).queryByText("New")).toBeNull());
  expect(Object.keys(JSON.parse(localStorage.getItem("kiste.inbox.seen") ?? "{}")).sort()).toEqual([
    "me:a-space-boys-anker",
    "me:a-space-boys-bergeschlepper-rumpf",
  ]);

  // Ein neuer Browsergang (Seite neu aufgebaut) kennt den Stand aus dem Speicher.
  cleanup();
  fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");
  await waitFor(() => expect(rows()).toHaveLength(4));
  expect(within(row(/^Anker/)).queryByText("New")).toBeNull();
  expect(within(row(/^Bergeschlepper Rumpf/)).queryByText("New")).toBeNull();
  expect(within(row(/^Kabine/)).getByText("New")).toBeTruthy();
});

test("neu: Eine spätere Änderung macht einen gesehenen Eintrag wieder neu", async () => {
  localStorage.setItem(
    "kiste.inbox.seen",
    JSON.stringify({ "me:a-space-boys-bergeschlepper-rumpf": at(20, 8, 0) }),
  );
  fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");

  // Gesehen wurde der Stand von 8 Uhr, der Eintrag hat sich um 10 Uhr geändert.
  expect(within(await waitFor(() => row(/^Bergeschlepper Rumpf/))).getByText("New")).toBeTruthy();
});

test("leerer Eingang: sachlich „All done“; mit Filtern der Hinweis, sie zurückzusetzen", async () => {
  fakeServer(state({ me: [], agents: [TOR.entry] }));
  renderApp("/");

  expect(await screen.findByRole("heading", { name: "All done", level: 2 })).toBeTruthy();
  expect(screen.getByText(/Nothing is waiting for you/)).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Entries" })).toBeNull();
  // Der Reiter zeigt weiter, was bei Agenten liegt.
  expect(screen.getByRole("tab", { name: "Waiting for agents 1" })).toBeTruthy();
});

/** Die Entscheidungsleiste unten: Sie steht erst da, wenn Asset und Versionen geladen sind. */
const decisionBar = () => screen.findByRole("group", { name: "Decision" });
/** Die Posts an die API, nach Route. */
const posted = (calls: { route: string; body?: unknown }[], route: string) =>
  calls.filter((c) => c.route === route).map((c) => c.body);

test("F gibt die Version frei: der Eintrag verschwindet, der nächste ist gewählt, Zähler und Ansage folgen", async () => {
  const calls = fakeServer(state());
  const router = renderApp("/?entry=space-boys%2Fanker");
  await detailHeading("Anker");
  await decisionBar();

  press("f");

  await detailHeading("Bergeschlepper Rumpf");
  expect(posted(calls, "POST /assets/a-space-boys-anker/versions/2/status")).toEqual([
    { status: "approved" },
  ]);
  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(screen.queryByRole("link", { name: /^Anker/ })).toBeNull();
  expect(router.state.location.search).toEqual({ entry: "space-boys/bergeschlepper-rumpf" });
  expect(screen.getByText("1 of 3")).toBeTruthy();

  // Die Zähler stimmen mit der API überein: Reiter und Seitenleiste.
  expect(screen.getByRole("tab", { name: "Waiting for you 3" })).toBeTruthy();
  const main = within(screen.getByRole("navigation", { name: "Main" }));
  expect(main.getByRole("link", { name: "Inbox 3" })).toBeTruthy();
  expect(main.getByRole("link", { name: "Waiting for agents 1" })).toBeTruthy();

  // Entscheidung, Wechsel und Zähler werden angesagt (je eine `aria-live`-Region).
  expect(
    (await screen.findByText("Anker, version 2: Approved.")).closest("[aria-live]"),
  ).toBeTruthy();
  expect(screen.getByText("Bergeschlepper Rumpf, 1 of 3").getAttribute("aria-live")).toBe("polite");
  expect(screen.getByText("Waiting for you: 3. Waiting for agents: 1.")).toBeTruthy();
});

test("nach der Entscheidung bleibt der Fokus nicht verloren: Er geht zur Überschrift des nächsten Eintrags", async () => {
  fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");
  await decisionBar();
  // Der Fokus liegt auf der Zeile, die gleich verschwindet.
  row(/^Anker/).focus();

  press("f");

  const heading = await detailHeading("Bergeschlepper Rumpf");
  await waitFor(() => expect(document.activeElement).toBe(heading));
});

test("der letzte Eintrag: Nach der Entscheidung rückt der vorige nach; sind alle erledigt, steht „All done“ und hat den Fokus", async () => {
  fakeServer(state({ me: [RUMPF.entry, KABINE.entry], agents: [] }));
  const router = renderApp("/?entry=moon-base%2Fkabine");
  await detailHeading("Kabine");
  await decisionBar();

  press("f");
  await detailHeading("Bergeschlepper Rumpf");
  await waitFor(() => expect(rows()).toHaveLength(1));
  // Die Adresse nennt, was gewählt ist.
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ entry: "space-boys/bergeschlepper-rumpf" }),
  );

  press("f");
  const done = await screen.findByRole("heading", { name: "All done", level: 2 });
  await waitFor(() => expect(document.activeElement).toBe(done));
  expect(screen.getByRole("tab", { name: "Waiting for you 0" })).toBeTruthy();
  await waitFor(() => expect(router.state.location.search).toEqual({}));
});

test("ohne Eintrag in der Adresse bleibt sie nach einer Entscheidung ohne: Der nächste ist wieder der erste", async () => {
  fakeServer(state());
  const router = renderApp("/");
  await detailHeading("Anker");
  await decisionBar();

  press("f");

  await detailHeading("Bergeschlepper Rumpf");
  expect(router.state.location.search).toEqual({});
});

test("X fragt nach einem Grund und verwirft die Version", async () => {
  const calls = fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");
  await decisionBar();

  press("x");
  const dialog = await screen.findByRole("dialog", { name: "Reject version 2" });
  fireEvent.change(within(dialog).getByLabelText("Reason (optional)"), {
    target: { value: "Zu dunkel" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Reject" }));

  await detailHeading("Bergeschlepper Rumpf");
  expect(posted(calls, "POST /assets/a-space-boys-anker/versions/2/status")).toEqual([
    { status: "rejected", reason: "Zu dunkel" },
  ]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Anker, version 2: Rejected.")).toBeTruthy();
});

test("die Knöpfe der Leiste tun dasselbe wie die Tasten und nennen sie", async () => {
  const calls = fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");
  const bar = within(await decisionBar());

  expect(bar.getByRole("button", { name: "Reject" }).getAttribute("aria-keyshortcuts")).toBe("x");
  expect(bar.getByRole("button", { name: "Comment" }).getAttribute("aria-keyshortcuts")).toBe("c");
  fireEvent.click(bar.getByRole("button", { name: "Approve" }));
  await detailHeading("Bergeschlepper Rumpf");
  expect(posted(calls, "POST /assets/a-space-boys-anker/versions/2/status")).toEqual([
    { status: "approved" },
  ]);
});

test("scheitert die Freigabe, bleibt der Eintrag stehen und die Leiste meldet es", async () => {
  fakeServer({ ...state(), failing: ["POST /assets/a-space-boys-anker/versions/2/status"] });
  renderApp("/");
  await detailHeading("Anker");
  const bar = within(await decisionBar());

  fireEvent.click(bar.getByRole("button", { name: "Approve" }));

  expect((await bar.findByRole("alert")).textContent).toMatch(/Internal server error|went wrong/i);
  expect(screen.getByRole("heading", { name: "Anker", level: 2 })).toBeTruthy();
  expect(rows()).toHaveLength(4);
});

test("C öffnet den Editor; der Kommentar legt den Ball zum Agenten: Der Eintrag wandert zu „Wartet auf Agenten“", async () => {
  const calls = fakeServer(state());
  renderApp("/?entry=space-boys%2Fbergeschlepper-rumpf");
  await detailHeading("Bergeschlepper Rumpf");
  await decisionBar();

  press("c");
  const editor = await screen.findByRole("combobox", { name: "New comment" });
  await waitFor(() => expect(document.activeElement).toBe(editor));
  fireEvent.change(editor, { target: { value: "Der Rumpf ist zu glatt" } });
  const card = within(screen.getByRole("region", { name: "Your feedback" }));
  fireEvent.click(card.getByRole("button", { name: "Comment" }));

  // Der Eintrag verlässt „Wartet auf dich“, die Ansicht springt weiter.
  await detailHeading("Kabine");
  expect(posted(calls, "POST /assets/a-space-boys-bergeschlepper-rumpf/comments")).toEqual([
    { body: "Der Rumpf ist zu glatt", version: 3 },
  ]);
  await waitFor(() => expect(screen.getByRole("tab", { name: "Waiting for you 3" })).toBeTruthy());
  expect(screen.getByRole("tab", { name: "Waiting for agents 2" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /^Bergeschlepper Rumpf/ })).toBeNull();
  expect(screen.getByText("Comment on Bergeschlepper Rumpf sent.")).toBeTruthy();

  // Dort steht er mit seinem Grund.
  const tabs = within(screen.getByRole("tablist", { name: "Inbox lists" }));
  fireEvent.mouseDown(tabs.getByRole("tab", { name: /Waiting for agents/ }));
  await waitFor(() => expect(row(/^Bergeschlepper Rumpf/).textContent).toContain("Open thread"));
});

test("Esc schließt den Editor, solange darin nichts zu verlieren ist", async () => {
  fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");
  await decisionBar();

  press("c");
  const editor = await screen.findByRole("combobox", { name: "New comment" });
  fireEvent.keyDown(editor, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull());
});

/** Der Rahmen des Viewers hat in jsdom keine Größe; hier misst er 800 × 600 (wie in `version-compare.test.tsx`). */
function mockFrame(width = 800, height = 600) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width,
    height,
    right: width,
    bottom: height,
    toJSON: () => ({}),
  });
}

test("Vorher und Nachher: nebeneinander, mit Schieberegler, nur die neue; die Wahl gilt für den nächsten Eintrag", async () => {
  mockFrame();
  Element.prototype.setPointerCapture = vi.fn();
  try {
    fakeServer(state());
    renderApp("/");
    await detailHeading("Anker");

    const compare = await screen.findByRole("region", { name: "Compare versions" });
    const modes = within(within(compare).getByRole("group", { name: "View" }));
    const pressed = () =>
      modes
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-pressed") === "true")
        .map((b) => b.textContent);
    expect(modes.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Side by side",
      "Slider",
      "Only v2",
    ]);
    expect(pressed()).toEqual(["Side by side"]);
    // Vorher (v1) und Nachher (v2), je mit Viewer.
    const before = within(await within(compare).findByRole("region", { name: "Version 1" }));
    expect(within(compare).getByRole("region", { name: "Version 2" })).toBeTruthy();
    expect(before.getByText("Draft")).toBeTruthy();

    fireEvent.click(modes.getByRole("button", { name: "Slider" }));
    expect(
      await within(compare).findByRole("slider", {
        name: "Comparison slider: version 1 on the left, version 2 on the right",
      }),
    ).toBeTruthy();

    fireEvent.click(modes.getByRole("button", { name: "Only v2" }));
    await waitFor(() =>
      expect(within(compare).queryByRole("region", { name: "Version 1" })).toBeNull(),
    );
    expect(within(compare).getByRole("region", { name: "Version 2" })).toBeTruthy();
    expect(within(compare).queryByRole("slider")).toBeNull();

    // Die Ansicht gehört der Person, nicht dem Eintrag: Der nächste zeigt auch nur die neue Version.
    press("j");
    await detailHeading("Bergeschlepper Rumpf");
    const next = within(await screen.findByRole("region", { name: "Compare versions" }));
    expect(
      within(next.getByRole("group", { name: "View" }))
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-pressed") === "true")
        .map((b) => b.textContent),
    ).toEqual(["Only v3"]);
    expect(await next.findByRole("region", { name: "Version 3" })).toBeTruthy();
    expect(next.queryByRole("region", { name: "Version 2" })).toBeNull();
  } finally {
    Reflect.deleteProperty(Element.prototype, "setPointerCapture");
    vi.restoreAllMocks();
  }
});

test("die erste Version hat nichts, womit man sie vergleicht: nur sie, ohne Umschalter und ohne „Was geändert wurde“", async () => {
  fakeServer(state());
  renderApp("/?entry=moon-base%2Fkabine");
  await detailHeading("Kabine");

  const compare = await screen.findByRole("region", { name: "Compare versions" });
  expect(await within(compare).findByRole("region", { name: "Version 1" })).toBeTruthy();
  expect(within(compare).queryByRole("group", { name: "View" })).toBeNull();
  expect(screen.queryByRole("region", { name: /^What .* changed$/ })).toBeNull();
});

test("Karte „Was ComfyUI geändert hat“: Prompt, Notiz der Version, v1 → v2", async () => {
  fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");

  const card = within(await screen.findByRole("region", { name: "What ComfyUI changed" }));
  expect(card.getByText("v1 → v2")).toBeTruthy();
  expect(card.getByText("ein rostiger Anker")).toBeTruthy();
  expect(card.getByText("ein rostiger Anker, blaugrüne Patina")).toBeTruthy();
  expect(card.getByText("Note on the version:")).toBeTruthy();
  expect(card.getByText("mehr Blau")).toBeTruthy();
});

test("Karte „Dein Feedback“: der Thread, den der Agent erledigt hat, mit seiner Antwort und „Reopen“", async () => {
  const calls = fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");

  const card = within(await screen.findByRole("region", { name: "Your feedback · 1 thread" }));
  expect(await card.findByText("Rost zu orange, bitte mehr Blau.")).toBeTruthy();
  expect(card.getByText("Erledigt in Version 2.")).toBeTruthy();
  // Der Agent hat in Version 2 erledigt: „fixed in Version 2“ steht am Thread, bestätigt wird nichts.
  expect(card.getByText("fixed in")).toBeTruthy();
  expect(card.queryByRole("button", { name: /confirm/i })).toBeNull();

  fireEvent.click(card.getByRole("button", { name: "Reopen" }));
  await waitFor(() => expect(posted(calls, "POST /comments/c1/reopen")).toEqual([undefined]));
  // Offen, also mit „Reply“ und „Resolve“.
  expect(await card.findByRole("button", { name: "Resolve" })).toBeTruthy();
  // Der Fokus ist nicht verloren: Die Karte nimmt ihn.
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Your feedback · 1 thread" }),
    ),
  );
});

test("ohne Feedback zum Eintrag gibt es die Karte nicht, bis man kommentiert", async () => {
  fakeServer(state());
  renderApp("/?entry=space-boys%2Fbergeschlepper-rumpf");
  await detailHeading("Bergeschlepper Rumpf");
  await decisionBar();

  expect(screen.queryByRole("region", { name: /^Your feedback/ })).toBeNull();
  press("c");
  expect(await screen.findByRole("region", { name: "Your feedback" })).toBeTruthy();
  expect(screen.getByText(/^Comment on version 3\./)).toBeTruthy();
});

test("Set: Zähler und der Knopf „Open contact sheet“, keine Entscheidungsleiste", async () => {
  fakeServer(state());
  renderApp("/?entry=space-boys%2Fschiff-lauf-2");
  await detailHeading("Schiff, Lauf 2");

  expect(await screen.findByText("36 candidates")).toBeTruthy();
  expect(screen.getByText("24 open · 2 favorited · 10 rejected")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open contact sheet" }).getAttribute("href")).toMatch(
    /^\/p\/space-boys\/sets\/schiff-lauf-2/,
  );
  expect(
    screen.getByText("ComfyUI delivered a set: 24 of 36 candidates are still unrated."),
  ).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Decision" })).toBeNull();
  // Es gibt ein Set, aber keine Version, die man vergleicht oder freigibt.
  expect(screen.queryByRole("region", { name: "Compare versions" })).toBeNull();
});

test("„Du bist dran“ nennt jeden Grund des Eintrags", async () => {
  fakeServer(state());
  renderApp("/?entry=moon-base%2Fkabine");
  await detailHeading("Kabine");

  expect(screen.getByText("Your turn")).toBeTruthy();
  expect(screen.getByText("ComfyUI delivered version 1 for review.")).toBeTruthy();
  expect(screen.getByText("You were mentioned in an open thread.")).toBeTruthy();
  expect(screen.getByText(/^since /)).toBeTruthy();

  press("k");
  await detailHeading("Bergeschlepper Rumpf");
  expect(screen.getByText("Blender delivered version 3 for review.")).toBeTruthy();
});

test("Wartet auf Agenten: kein Freigeben und Verwerfen, dafür worauf der Agent wartet und „Follow up“", async () => {
  const calls = fakeServer({
    ...state(),
    comments: [
      ...FEEDBACK,
      comment(TOR.asset.id, "c9", { version: 2, author: RAINER, body: "Das Tor klemmt." }),
    ],
  });
  renderApp("/?side=agents");
  await detailHeading("Hangar-Tor");

  expect(screen.getByText("Blender's turn")).toBeTruthy();
  expect(screen.getByText("Your open threads are waiting for Blender.")).toBeTruthy();
  const card = within(await screen.findByRole("region", { name: "Your feedback · 1 thread" }));
  expect(await card.findByText("Das Tor klemmt.")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Decision" })).toBeNull();
  // Die Tasten F und X tun hier nichts.
  press("f");
  press("x");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls.some((c) => c.route.startsWith("POST") && c.route.endsWith("/status"))).toBe(false);

  // Nachfassen per Kommentar: Knopf und Taste.
  press("c");
  const editor = await screen.findByRole("combobox", { name: "New comment" });
  fireEvent.change(editor, { target: { value: "Gibt es schon eine neue Version?" } });
  fireEvent.click(card.getByRole("button", { name: "Comment" }));
  await waitFor(() =>
    expect(posted(calls, "POST /assets/a-moon-base-hangar-tor/comments")).toEqual([
      { body: "Gibt es schon eine neue Version?", version: 2 },
    ]),
  );
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull());
  expect(card.getByRole("button", { name: /Follow up/ })).toBeTruthy();
});

test("Wartet auf Agenten: die Verwerfung mit ihrem Grund", async () => {
  const RUDER = delivered("moon-base", "Ruder", 1, {
    creator: BLENDER,
    status: "rejected",
    reasons: ["rejected"],
    changedAt: at(20, 8, 0),
  });
  fakeServer({
    ...state({ me: [], agents: [RUDER.entry] }),
    assets: [RUDER.asset],
    versions: { [RUDER.asset.id]: RUDER.versions },
    statusChanges: [
      statusChange(RUDER.asset.id, "s1", {
        version: 1,
        from: "review",
        to: "rejected",
        reason: "Zu dunkel",
        actor: RAINER,
      }),
    ],
  });
  renderApp("/?side=agents");
  await detailHeading("Ruder");

  expect(
    screen.getByText("You rejected version 1. Blender has not delivered a new one yet."),
  ).toBeTruthy();
  expect(await screen.findByText("Your reason: Zu dunkel")).toBeTruthy();
  expect(screen.getByRole("link", { name: /^Ruder/ }).textContent).toContain("Rejected");
});

test("die Zähler halten den Eingang frisch: Ändern sie sich (ein Agent hat geliefert), sind die Listen veraltet", async () => {
  const counts = { me: 1, agents: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(counts)),
  );
  try {
    const queryClient = new QueryClient();
    const list = inboxQuery("me").queryKey;
    queryClient.setQueryData(list, { pages: [], pageParams: [] });
    const refresh = () => queryClient.fetchQuery({ ...inboxCountsQuery, staleTime: 0 });
    const stale = () => queryClient.getQueryState(list)?.isInvalidated;

    await refresh();
    // Der erste Stand ist nichts Neues; derselbe Stand auch nicht.
    await refresh();
    expect(stale()).toBe(false);

    counts.me = 2;
    await refresh();
    expect(stale()).toBe(true);
    // Der Eingang fragt von selbst nach, solange die Seite offen ist (jede Minute).
    expect(inboxCountsQuery.refetchInterval).toBe(60_000);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("während die Freigabe läuft und die Liste lädt, bleibt die Leiste, wie sie ist; erst danach springt die Ansicht", async () => {
  const st: Parameters<typeof fakeServer>[0] = state();
  const calls = fakeServer(st);
  const statusPosts = () => calls.filter((c) => c.route.endsWith("/versions/2/status")).length;
  renderApp("/");
  await detailHeading("Anker");
  const bar = within(await decisionBar());
  await waitFor(() => expect(rows()).toHaveLength(4));

  // Die Antwort der Liste hält der Test zurück: Der Wechsel ist beim Server durch, die Ansicht weiß es noch nicht.
  let release = () => {};
  st.blocked = { "GET /inbox": new Promise<void>((resolve) => (release = resolve)) };
  press("f");

  await waitFor(() =>
    expect((bar.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(true),
  );
  expect(screen.getByRole("heading", { name: "Anker", level: 2 })).toBeTruthy();
  // Auch wenn das Asset schon „freigegeben“ meldet, verschwindet der Knopf nicht vor dem Sprung.
  expect(bar.getByRole("button", { name: "Approve" })).toBeTruthy();
  // Währenddessen entscheidet nichts ein zweites Mal: weder X noch ein zweites F.
  press("x");
  press("f");
  expect(screen.queryByRole("dialog")).toBeNull();

  st.blocked = {};
  release();
  await detailHeading("Bergeschlepper Rumpf");
  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(statusPosts()).toEqual(1);
});

/** 60 Einträge, mehr als eine Seite der Liste (50), alle heute. */
const MANY = Array.from({ length: 60 }, (_, i) =>
  delivered("space-boys", `Entry ${String(i + 1).padStart(2, "0")}`, 1, {
    changedAt: at(20, 11),
  }),
);
const many = () => ({
  ...state({ me: MANY.map((d) => d.entry), agents: [] }),
  assets: MANY.map((d) => d.asset),
  versions: Object.fromEntries(MANY.map((d) => [d.asset.id, d.versions])),
});
/** Die Anfragen an die Liste, die eine weitere Seite wollten. */
const nextPages = (calls: { route: string; query: URLSearchParams }[]) =>
  calls
    .filter((c) => c.route === "GET /inbox" && c.query.get("cursor"))
    .map((c) => c.query.get("cursor"));

test("mehr als eine Seite: „Load more“ holt die nächste", async () => {
  const calls = fakeServer(many());
  renderApp("/");
  await waitFor(() => expect(rows()).toHaveLength(50));

  fireEvent.click(screen.getByRole("button", { name: "Load more" }));

  await waitFor(() => expect(rows()).toHaveLength(60));
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  expect(nextPages(calls)).toEqual(["50"]);
});

test("J am Ende der geladenen Einträge holt die nächste Seite; mit dem nächsten J geht es weiter", async () => {
  fakeServer(many());
  renderApp("/?entry=space-boys%2Fentry-50");
  await detailHeading("Entry 50");
  await waitFor(() => expect(rows()).toHaveLength(50));

  press("j");
  await waitFor(() => expect(rows()).toHaveLength(60));
  // Die Auswahl hat sich nicht bewegt, nur die Liste ist länger.
  expect(screen.getByRole("heading", { name: "Entry 50", level: 2 })).toBeTruthy();
  press("j");
  await detailHeading("Entry 51");
});

test("nennt die Adresse einen Eintrag auf einer späteren Seite, lädt die Ansicht weiter, bis er da ist", async () => {
  fakeServer(many());
  const router = renderApp("/?entry=space-boys%2Fentry-55");

  await detailHeading("Entry 55");
  expect(rows()).toHaveLength(60);
  expect(router.state.location.search).toEqual({ entry: "space-boys/entry-55" });
});

test("ein Eintrag in der Adresse, den es nirgends gibt: Die Ansicht sucht ihn auf allen Seiten und nimmt dann den ersten", async () => {
  fakeServer(many());
  const router = renderApp("/?entry=space-boys%2Fgibt-es-nicht");

  await detailHeading("Entry 01");
  await waitFor(() => expect(rows()).toHaveLength(60));
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ entry: "space-boys/entry-01" }),
  );
});

test("nach einer Entscheidung lädt die Ansicht keine weitere Seite nach, nur weil der gewählte Eintrag weg ist", async () => {
  const calls = fakeServer(many());
  const router = renderApp("/?entry=space-boys%2Fentry-03");
  await detailHeading("Entry 03");
  await decisionBar();

  press("f");

  await detailHeading("Entry 04");
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ entry: "space-boys/entry-04" }),
  );
  expect(nextPages(calls)).toEqual([]);
});
