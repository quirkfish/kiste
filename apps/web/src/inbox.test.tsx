import type { Version } from "@kiste/api";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { inboxCountsQuery, inboxQuery } from "@/api";
import { heldActions } from "@/components/sets/held";
import type { InboxEntry } from "@/lib/inbox";
import { candidate } from "./test-candidates";
import {
  type Call,
  comment,
  fakeServer,
  hit,
  inboxEntry,
  project,
  refetchOnce,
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
  { reasons: ["fix_reported"], changedAt: at(20, 11, 48) },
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
  reasons: ["fix_reported", "mentioned"],
  changedAt: at(19, 17, 12),
});
const SCHIFF = inboxEntry("space-boys", "Schiff, Lauf 2", {
  kind: "candidate_set",
  creator: COMFY,
  counts: { total: 36, kept: 0 },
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
/** Wartet einen Moment, bis Anfragen durch sind. */
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));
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
      .getAllByRole("heading", { level: 2 })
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

test("Zeilen: Grund, Urheber (Agent als Quadrat, Mensch als Kreis) und Zeit; bei Sets der Stapel und die Zahl der Kandidaten", async () => {
  fakeServer(state());
  renderApp("/");

  const anker = await waitFor(() => row(/^Anker/));
  expect(anker.textContent).toContain("v2");
  expect(anker.textContent).toContain("Fixes your feedback");
  expect(within(anker).getByRole("img", { name: "Agent" })).toBeTruthy();
  expect(anker.textContent).toContain("12 minutes ago");

  expect(row(/^Bergeschlepper Rumpf/).textContent).toContain("Fixes your feedback");
  // Zwei Gründe, zwei Marken; gestern steht die Uhrzeit, nicht „vor 18 Stunden“.
  const kabine = row(/^Kabine/);
  expect(kabine.textContent).toContain("Fixes your feedback");
  expect(kabine.textContent).toContain("Mentions you");
  expect(kabine.textContent).toMatch(/5:12/);

  const schiff = row(/^Schiff, Lauf 2/);
  expect(schiff.textContent).toContain("Set");
  expect(schiff.textContent).toContain("36 candidates");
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
  expect(
    Object.keys(JSON.parse(localStorage.getItem("kiste.user.u1.inbox.seen") ?? "{}")).sort(),
  ).toEqual(["me:a-space-boys-anker", "me:a-space-boys-bergeschlepper-rumpf"]);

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
    "kiste.user.u1.inbox.seen",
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
  // Der Hinweis nennt nur noch echte Fragen und verweist auf „Vorgelegt“ statt in die Projektansicht (ADR 0022).
  const hint = screen.getByText(/Nothing is waiting for you/).textContent;
  expect(hint).toContain("sets without the agent's favorite, mentions and reported fixes");
  expect(hint).toContain("under “Submitted”");
  expect(hint).not.toContain("“Status: In review”");
  expect(screen.queryByRole("region", { name: "Entries" })).toBeNull();
  // Die anderen Reiter zeigen weiter, was vorgelegt ist und was bei Agenten liegt.
  expect(screen.getByRole("tab", { name: "Submitted 0" })).toBeTruthy();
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

test("Archivieren nimmt den Eintrag aus dem Eingang, der nächste rückt nach; Rückgängig holt ihn zurück", async () => {
  const calls = fakeServer(state());
  const router = renderApp("/?entry=space-boys%2Fanker");
  await detailHeading("Anker");

  fireEvent.click(screen.getByRole("button", { name: "Archive" }));

  await detailHeading("Bergeschlepper Rumpf");
  expect(posted(calls, "POST /assets/a-space-boys-anker/archive")).toHaveLength(1);
  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(screen.getByText("“Anker” is archived.")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Undo" }));

  await detailHeading("Anker");
  expect(posted(calls, "POST /assets/a-space-boys-anker/unarchive")).toHaveLength(1);
  await waitFor(() => expect(rows()).toHaveLength(4));
  expect(router.state.location.search).toEqual({ entry: "space-boys/anker" });
  expect(screen.queryByText("“Anker” is archived.")).toBeNull();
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
  fakeServer(state({ me: [RUMPF.entry, ANKER.entry], agents: [] }));
  const router = renderApp("/?entry=space-boys%2Fanker");
  await detailHeading("Anker");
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

/** Das Handy: Die Seite ist schmaler als `lg` (64 rem), `matchMedia` meldet „nicht breit“. */
function stubPhone() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

test("am Handy: Version n−1 | Version n | Vergleich, die neue Version beginnt, ohne Kopf der Version; die Karte der Änderungen ist zugeklappt", async () => {
  mockFrame();
  Element.prototype.setPointerCapture = vi.fn();
  stubPhone();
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
      "Version 1",
      "Version 2",
      "Compare",
    ]);
    // Die neue Version beginnt; ihr Kopf (Marken, Urheber, Notiz) entfällt, die Überschrift bleibt für Screenreader.
    expect(pressed()).toEqual(["Version 2"]);
    const now = within(await within(compare).findByRole("region", { name: "Version 2" }));
    expect(within(compare).queryByRole("region", { name: "Version 1" })).toBeNull();
    expect(now.queryByText("Current")).toBeNull();

    fireEvent.click(modes.getByRole("button", { name: "Version 1" }));
    await within(compare).findByRole("region", { name: "Version 1" });
    expect(within(compare).queryByRole("region", { name: "Version 2" })).toBeNull();
    expect(pressed()).toEqual(["Version 1"]);

    // „Vergleich“ ist bei zwei Bildern der Schieberegler; wieder „Version 2“ geht zurück zur neuen.
    fireEvent.click(modes.getByRole("button", { name: "Compare" }));
    expect(
      await within(compare).findByRole("slider", {
        name: "Comparison slider: version 1 on the left, version 2 on the right",
      }),
    ).toBeTruthy();
    expect(pressed()).toEqual(["Compare"]);
    fireEvent.click(modes.getByRole("button", { name: "Version 2" }));
    await waitFor(() => expect(within(compare).queryByRole("slider")).toBeNull());
    expect(pressed()).toEqual(["Version 2"]);

    // Was ComfyUI geändert hat, ist ein zugeklapptes Aufklappfeld; Titel und Zahlen stehen in seiner Zeile.
    const changes = screen
      .getByRole("heading", { name: /^What ComfyUI changed$/ })
      .closest("details");
    expect(changes).toBeTruthy();
    expect(changes?.hasAttribute("open")).toBe(false);
  } finally {
    Reflect.deleteProperty(Element.prototype, "setPointerCapture");
    vi.unstubAllGlobals();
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

/**
 * Das Set steht im Eingang, mit Asset, Ziel und Kandidaten am Server. Es hat keinen Favoriten des Agenten und damit keine
 * Wahl: Nur so wartet es auf dich (ADR 0021).
 */
function withSet() {
  const asset = hit("space-boys", "Schiff, Lauf 2", {
    id: SCHIFF.assetId,
    kind: "candidate_set",
    description: "Fürs Hangar-Level",
  });
  const target = hit("space-boys", "Schiff", { id: "a-schiff" });
  const base = state({ me: [SCHIFF, RUMPF.entry], agents: [] });
  return {
    ...base,
    assets: [...base.assets, asset, target],
    versions: {
      ...base.versions,
      [SCHIFF.assetId]: [1, 2, 3].map((n) => candidate(SCHIFF.assetId, n)),
      [target.id]: [version(target.id, 1)],
    },
    choices: { [SCHIFF.assetId]: { favorite: null, pick: null, targetId: target.id } },
  };
}
const notices = () =>
  [...document.querySelectorAll<HTMLElement>("[data-slot=held-notice]")].map((n) => n.textContent);
const decisions = (calls: Call[]) =>
  calls.filter((c) => c.route === `PUT /candidate-sets/${SCHIFF.assetId}/decision`);

test("Set: Die Kandidaten stehen im Detail, mit Beschreibung, Marken, der Leiste unten und dem Link zur Seite des Sets", async () => {
  fakeServer(withSet());
  renderApp("/");
  await detailHeading("Schiff, Lauf 2");

  const grid = await screen.findByRole("list", { name: "Candidates" });
  expect(within(grid).getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByText("Fürs Hangar-Level")).toBeTruthy();
  // Ohne Favorit gibt es keine Wahl und kein Passt: Nehmen oder Keiner passt.
  expect(within(grid).queryByText("Agent's favorite")).toBeNull();
  const bar = within(screen.getByRole("region", { name: "Decision" }));
  expect(bar.getByText("No pick yet: take a candidate, or say that none fits.")).toBeTruthy();
  expect(bar.queryByRole("button", { name: /^Looks good/ })).toBeNull();
  expect(within(grid).getByRole("button", { name: "Take candidate 2" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open contact sheet" }).getAttribute("href")).toMatch(
    /^\/p\/space-boys\/sets\/schiff-lauf-2/,
  );
  expect(screen.getByText("ComfyUI leaves the choice among 36 candidates to you.")).toBeTruthy();
  // Es gibt ein Set, aber keine Version, die man vergleicht oder freigibt.
  expect(screen.queryByRole("region", { name: "Compare versions" })).toBeNull();
});

test("Set: Ein Rohmaterial-Set trägt Marke und Hinweis; nach Nehmen sagt der Hinweis, dass das Asset bleibt, bis der Agent baut", async () => {
  const base = withSet();
  const calls = fakeServer({
    ...base,
    choices: { [SCHIFF.assetId]: { ...base.choices[SCHIFF.assetId], raw: true } },
  });
  renderApp("/");
  await detailHeading("Schiff, Lauf 2");
  const grid = within(await screen.findByRole("list", { name: "Candidates" }));
  expect(await screen.findByText("Raw material")).toBeTruthy();
  expect(
    screen.getByText(
      "The agent builds the asset from the picked candidate. Kiste never copies a candidate into the asset.",
    ),
  ).toBeTruthy();

  fireEvent.click(grid.getByRole("button", { name: "Take candidate 2" }));
  await detailHeading("Bergeschlepper Rumpf");
  await act(() => heldActions.flush());
  expect(decisions(calls).map((c) => c.body)).toEqual([
    { kind: "picked", number: 2, makeCurrent: true },
  ]);
  const notice = await screen.findByText(
    "The asset stays as it is until the agent has built a new version from it.",
  );
  const held = notice.closest<HTMLElement>("[data-slot=held-notice]") as HTMLElement;
  expect(held.dataset.state).toBe("done");
  expect(within(held).queryByRole("link", { name: "Open asset" })).toBeNull();
  act(() => heldActions.clear());
});

test("Set: Nehmen ist ein Klick; der Eintrag geht sofort, der nächste rückt nach; Rückgängig holt ihn zurück", async () => {
  const calls = fakeServer(withSet());
  const router = renderApp("/");
  await detailHeading("Schiff, Lauf 2");
  const grid = within(await screen.findByRole("list", { name: "Candidates" }));

  fireEvent.click(grid.getByRole("button", { name: "Take candidate 2" }));
  await detailHeading("Bergeschlepper Rumpf");
  expect(screen.queryByRole("link", { name: /^Schiff, Lauf 2/ })).toBeNull();
  expect(screen.getByText("1 of 1")).toBeTruthy();
  expect(notices()).toEqual(["Taken: #2 · Schiff, Lauf 2Undo"]);
  expect(decisions(calls)).toEqual([]);

  // Rückgängig: Der Eintrag ist wieder da und gewählt; der Server erfuhr nichts.
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await detailHeading("Schiff, Lauf 2");
  expect(router.state.location.search).toMatchObject({ entry: "space-boys/schiff-lauf-2" });
  expect(row(/^Schiff, Lauf 2/)).toBeTruthy();
  expect(decisions(calls)).toEqual([]);

  // Noch einmal mit der Taste `n` auf der hervorgehobenen Kachel (#1), diesmal geht es raus (hier ohne die 5 s
  // abzuwarten): Danach wartet das Set auch am Server nicht mehr.
  await screen.findByRole("list", { name: "Candidates" });
  press("n");
  await detailHeading("Bergeschlepper Rumpf");
  await act(() => heldActions.flush());
  expect(decisions(calls).map((c) => c.body)).toEqual([
    { kind: "picked", number: 1, makeCurrent: true },
  ]);
  await waitFor(() =>
    expect(calls.filter((c) => c.route === "GET /inbox").length).toBeGreaterThan(1),
  );
  act(() => heldActions.clear());
  await settled();
  expect(screen.queryByRole("link", { name: /^Schiff, Lauf 2/ })).toBeNull();
});

test("Set: Nehmen an einer Kachel geht zum nächsten Eintrag, + Behalten bleibt im Set", async () => {
  const calls = fakeServer(withSet());
  renderApp("/");
  await detailHeading("Schiff, Lauf 2");
  const grid = within(await screen.findByRole("list", { name: "Candidates" }));

  fireEvent.click(grid.getByRole("button", { name: "Keep candidate 3" }));
  expect(screen.getByRole("heading", { name: "Schiff, Lauf 2", level: 2 })).toBeTruthy();
  await waitFor(() => expect(notices()).toEqual(["Kept: #3 · Schiff, Lauf 2Undo"]));

  fireEvent.click(grid.getByRole("button", { name: "Take candidate 1" }));
  await detailHeading("Bergeschlepper Rumpf");
  expect(notices()).toEqual(["Kept: #3 · Schiff, Lauf 2Undo", "Taken: #1 · Schiff, Lauf 2Undo"]);
  await act(() => heldActions.flush());
  expect(
    calls
      .filter((c) => c.route.startsWith(`POST /candidate-sets/${SCHIFF.assetId}/`))
      .map((c) => c.body),
  ).toEqual([{ ids: [`${SCHIFF.assetId}-v3`], target: { kind: "new-asset", name: "3" } }]);
  expect(decisions(calls).map((c) => c.body)).toEqual([
    { kind: "picked", number: 1, makeCurrent: true },
  ]);
});

test("Set: n und b gelten der hervorgehobenen Kachel, Enter öffnet sie auf der Seite des Sets, J und K wechseln den Eintrag", async () => {
  fakeServer(withSet());
  const router = renderApp("/");
  await detailHeading("Schiff, Lauf 2");
  await screen.findByRole("list", { name: "Candidates" });

  press("b");
  await waitFor(() => expect(notices()).toEqual(["Kept: #1 · Schiff, Lauf 2Undo"]));
  press("j");
  await detailHeading("Bergeschlepper Rumpf");
  press("k");
  await detailHeading("Schiff, Lauf 2");
  await screen.findByRole("list", { name: "Candidates" });

  press("Enter");
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/p/space-boys/sets/schiff-lauf-2"),
  );
  expect(router.state.location.search).toMatchObject({ c: 1 });
});

test("Wartet auf Agenten: Bei „Keiner passt“ stehen die Einzelheiten im Band, ohne Zurücknehmen", async () => {
  const entry = inboxEntry("space-boys", "Schiff, Lauf 2", {
    kind: "candidate_set",
    creator: COMFY,
    reasons: ["outcome"],
    counts: { total: 12, kept: 0 },
  });
  const calls = fakeServer({
    ...state({ me: [], agents: [entry] }),
    assets: [hit("space-boys", "Schiff, Lauf 2", { id: entry.assetId, kind: "candidate_set" })],
    versions: {},
    choices: {
      [entry.assetId]: {
        decision: {
          kind: "none",
          pick: null,
          favorite: null,
          reasons: ["proportions", "style"],
          note: "Mehr wie #3, weniger Rost.",
          by: RAINER,
          at: at(20, 10, 0),
        },
      },
    },
  });
  renderApp("/?side=agents");
  await detailHeading("Schiff, Lauf 2");

  // Das Band sagt es allgemein, die Entscheidung selbst steht darunter.
  expect(
    screen.getByText("You decided that none fits. ComfyUI has not started a new run yet."),
  ).toBeTruthy();
  const band = within(await screen.findByRole("region", { name: "Decided" }));
  expect(band.getByText("Decided: none fits")).toBeTruthy();
  expect(band.getByText(/Rainer · .* · Reasons: Proportions, Style/)).toBeTruthy();
  expect(band.getByText("Mehr wie #3, weniger Rost.")).toBeTruthy();
  expect(band.queryByRole("button")).toBeNull();
  expect(calls.some((c) => c.route === `GET /candidate-sets/${entry.assetId}`)).toBe(true);
});

test("„Du bist dran“ nennt jeden Grund des Eintrags", async () => {
  fakeServer(state());
  renderApp("/?entry=moon-base%2Fkabine");
  await detailHeading("Kabine");

  expect(screen.getByText("Your turn")).toBeTruthy();
  expect(screen.getByText("ComfyUI reports your feedback as fixed in version 1.")).toBeTruthy();
  expect(screen.getByText("You were mentioned in an open thread.")).toBeTruthy();
  expect(screen.getByText(/^since /)).toBeTruthy();

  press("k");
  await detailHeading("Bergeschlepper Rumpf");
  expect(screen.getByText("Blender reports your feedback as fixed in version 3.")).toBeTruthy();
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

test("lädt eine Liste schon, löst eine Änderung der Zähler keinen zweiten Abruf aus", async () => {
  // Eine eigene Änderung macht Liste und Zähler zugleich ungültig; beide laden, und die Liste braucht keinen zweiten Abruf.
  const counts = { me: 1, agents: 0 };
  let listCalls = 0;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(new Request(input, init).url);
      if (pathname.endsWith("/inbox/counts")) return Response.json(counts);
      listCalls += 1;
      await gate;
      return Response.json({ items: [] });
    }),
  );
  try {
    const queryClient = new QueryClient();
    await queryClient.fetchQuery({ ...inboxCountsQuery, staleTime: 0 });
    // Die Seite zeigt die Liste und lädt sie im Hintergrund neu (nur eine beobachtete Liste mit Daten wird beim zweiten
    // `invalidateQueries` abgebrochen und beginnt von vorn).
    queryClient.setQueryData(inboxQuery("me").queryKey, {
      pages: [{ items: [] }],
      pageParams: [undefined],
    });
    const unsubscribe = new InfiniteQueryObserver(queryClient, inboxQuery("me")).subscribe(
      () => {},
    );
    await waitFor(() => expect(listCalls).toBe(1));

    counts.me = 2;
    await queryClient.fetchQuery({ ...inboxCountsQuery, staleTime: 0 });
    expect(listCalls).toBe(1);

    release();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    unsubscribe();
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

// ── Befunde des unabhängigen Reviews ──────────────────────────────────────────────────────────────────────────────────

/** Alles, was die `aria-live`-Regionen der Seite gerade sagen. */
const said = () =>
  [...document.querySelectorAll("[aria-live]")].map((region) => region.textContent).join("|");

test("beim Wechsel des Reiters sagt die Ansicht erst den neuen Eintrag an, kein „All done“ vor dem Laden", async () => {
  const st: Parameters<typeof fakeServer>[0] = state();
  fakeServer(st);
  renderApp("/");
  await detailHeading("Anker");
  await waitFor(() => expect(rows()).toHaveLength(4));

  // Die andere Liste lädt noch.
  let release = () => {};
  st.blocked = { "GET /inbox": new Promise<void>((resolve) => (release = resolve)) };
  const tabs = within(screen.getByRole("tablist", { name: "Inbox lists" }));
  fireEvent.mouseDown(tabs.getByRole("tab", { name: /Waiting for agents/ }));
  await waitFor(() => expect(screen.getByRole("status", { name: "Loading …" })).toBeTruthy());
  expect(said()).not.toMatch(/All done|Nothing is waiting/);

  st.blocked = {};
  release();
  await detailHeading("Hangar-Tor");
  await waitFor(() => expect(said()).toContain("Hangar-Tor, 1 of 1"));
  expect(said()).not.toMatch(/All done|Nothing is waiting/);
});

test("ein Filter ohne Treffer sagt „No entries match“ an, nicht „All done“", async () => {
  fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");
  await waitFor(() => expect(rows()).toHaveLength(4));

  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "audio" } });

  await screen.findByRole("heading", { name: "No entries match these filters", level: 2 });
  await waitFor(() => expect(said()).toContain("No entries match these filters"));
  expect(said()).not.toContain("All done");
});

test("bleibt der entschiedene Eintrag, weil ihn ein anderer Grund hält, springt die Ansicht trotzdem zum nächsten", async () => {
  // Kabine meldet dein Feedback als erledigt und erwähnt dich: Nach dem Freigeben bleibt die Erwähnung.
  fakeServer(state());
  const router = renderApp("/?entry=moon-base%2Fkabine");
  await detailHeading("Kabine");
  await decisionBar();

  press("f");

  await detailHeading("Schiff, Lauf 2");
  expect(router.state.location.search).toEqual({ entry: "space-boys/schiff-lauf-2" });
  // Kabine bleibt in der Liste, mit dem Grund, der übrig ist.
  expect(row(/^Kabine/).textContent).toContain("Mentions you");
  expect(row(/^Kabine/).textContent).not.toContain("Fixes your feedback");
});

test("bleibt der entschiedene Eintrag und gibt es keinen nächsten, verliert die Leiste den Fokus nicht an die Seite", async () => {
  fakeServer(state({ me: [KABINE.entry], agents: [] }));
  renderApp("/");
  const heading = await detailHeading("Kabine");
  await decisionBar();

  press("f");

  // „Freigeben“ ist weg (die Version ist freigegeben), der Eintrag bleibt: Der Fokus geht zur Überschrift.
  await waitFor(() => expect(screen.queryByRole("button", { name: "Approve" })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(heading));
});

test("schließt der Editor (Esc, Abbrechen), kehrt der Fokus zum Knopf zurück, der ihn öffnete", async () => {
  fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");
  const bar = within(await decisionBar());

  press("c");
  const editor = await screen.findByRole("combobox", { name: "New comment" });
  fireEvent.keyDown(editor, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(bar.getByRole("button", { name: "Comment" })),
  );

  // Bei „Wartet auf Agenten“ ist es „Follow up“.
  cleanup();
  fakeServer(state());
  renderApp("/?side=agents");
  await detailHeading("Hangar-Tor");
  const followUp = await screen.findByRole("button", { name: /^Follow up/ });
  press("c");
  const second = await screen.findByRole("combobox", { name: "New comment" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull());
  expect(second.isConnected).toBe(false);
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Follow up/ })),
  );
  expect(followUp).toBeTruthy();
});

test("auf der Bühne eines Viewers ruhen die Tasten; Esc holt den Fokus aus ihr, danach gelten sie wieder", async () => {
  const calls = fakeServer(state());
  renderApp("/");
  const heading = await detailHeading("Anker");
  await decisionBar();
  const stage = (await screen.findAllByRole("application"))[0] as HTMLElement;

  stage.focus();
  press("j");
  press("f");
  expect(screen.getByRole("heading", { name: "Anker", level: 2 })).toBeTruthy();
  expect(posted(calls, "POST /assets/a-space-boys-anker/versions/2/status")).toEqual([]);

  fireEvent.keyDown(stage, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  press("j");
  await detailHeading("Bergeschlepper Rumpf");
});

test("die Hilfe nennt Esc als Weg aus dem Viewer", async () => {
  fakeServer(state());
  renderApp("/");
  await detailHeading("Anker");
  await decisionBar();

  press("?");
  const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  expect(within(dialog).getByText("Leave the image or 3D view")).toBeTruthy();
});

/** 60 Einträge, der 55. ist ein Modell; die Seiten haben je 50. */
const WITH_MODEL = MANY.map((d, i) =>
  i === 54 ? delivered("space-boys", "Entry 55", 1, { type: "model", changedAt: at(20, 11) }) : d,
);
const withModel = () => ({
  ...state({ me: WITH_MODEL.map((d) => d.entry), agents: [] }),
  assets: WITH_MODEL.map((d) => d.asset),
  versions: Object.fromEntries(WITH_MODEL.map((d) => [d.asset.id, d.versions])),
});

test("ein Typfilter ohne Treffer auf der ersten Seite lädt weitere Seiten, bis es einen gibt", async () => {
  const calls = fakeServer(withModel());
  renderApp("/");
  await waitFor(() => expect(rows()).toHaveLength(50));

  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "model" } });

  await waitFor(() => expect(rows()).toHaveLength(1));
  await detailHeading("Entry 55");
  expect(nextPages(calls)).toEqual(["50"]);
  expect(screen.queryByText("No entries match these filters")).toBeNull();
});

test("scheitert „Load more“, bleibt es bei einer Anfrage, die Ansicht nennt den Fehler und „Try again“ lädt", async () => {
  const st: Parameters<typeof fakeServer>[0] = many();
  const calls = fakeServer(st);
  renderApp("/");
  await waitFor(() => expect(rows()).toHaveLength(50));

  st.failing = ["GET /inbox"];
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  const alert = await screen.findByRole("alert", {}, { timeout: 8000 });
  expect(alert.textContent).toMatch(/Internal server error/);
  // Auch nach einer Weile fragt niemand von selbst nach.
  const before = nextPages(calls).length;
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(nextPages(calls)).toHaveLength(before);
  expect(rows()).toHaveLength(50);

  st.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(rows()).toHaveLength(60));
  expect(screen.queryByRole("alert")).toBeNull();
}, 20_000);

test("sucht die Ansicht einen Eintrag der Adresse auf späteren Seiten und eine scheitert, hört sie auf, statt immer wieder zu fragen", async () => {
  const st: Parameters<typeof fakeServer>[0] = many();
  const calls = fakeServer(st);
  // Die erste Seite kommt, die zweite scheitert.
  const real = fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname === "/api/v1/inbox" && url.searchParams.get("cursor")) {
      return Promise.resolve(
        Response.json({ error: { code: "internal_error", message: "x" } }, { status: 500 }),
      );
    }
    return real(input, init);
  });
  renderApp("/?entry=space-boys%2Fentry-55");
  await waitFor(() => expect(rows()).toHaveLength(50));
  await screen.findByRole("alert", {}, { timeout: 8000 });
  const before = calls.filter((c) => c.query.get("cursor")).length;
  await new Promise((resolve) => setTimeout(resolve, 800));
  expect(calls.filter((c) => c.query.get("cursor")).length).toBe(before);
  expect(before).toBeLessThanOrEqual(2);
}, 20_000);

test("scheitert die erste Anfrage der Liste, bleibt die Adresse mit ihrem Eintrag; nach „Try again“ ist er da", async () => {
  const st: Parameters<typeof fakeServer>[0] = { ...state(), failing: ["GET /inbox"] };
  fakeServer(st);
  const router = renderApp("/?entry=moon-base%2Fkabine");
  const alert = await screen.findByRole("alert", {}, { timeout: 8000 });
  expect(router.state.location.search).toEqual({ entry: "moon-base/kabine" });

  st.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await detailHeading("Kabine");
  expect(router.state.location.search).toEqual({ entry: "moon-base/kabine" });
}, 20_000);

test("die Liste der Versionen ist älter als der Eintrag: Die Ansicht lädt sie neu, statt „Version 3 gibt es nicht“ zu zeigen", async () => {
  fakeServer(state());
  // Der Server kennt Version 3, die zuerst geladene Liste noch nicht.
  const real = fetch;
  let first = true;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === `/api/v1/assets/${RUMPF.asset.id}/versions`) {
      const response = await real(input, init);
      const { items } = (await response.json()) as { items: { number: number }[] };
      const old = first;
      first = false;
      return Response.json({ items: old ? items.filter((v) => v.number < 3) : items });
    }
    return real(input, init);
  });
  renderApp("/?entry=space-boys%2Fbergeschlepper-rumpf");
  await detailHeading("Bergeschlepper Rumpf");

  // Version 3 ist da, ohne Fokuswechsel und ohne Neuaufbau.
  await decisionBar();
  expect(screen.queryByText("Version 3 does not exist")).toBeNull();
  expect(screen.getByText("Decision for version 3")).toBeTruthy();
});

test("scheitert die Liste der Kommentare, sagt die Karte es, statt keinen Thread zu zeigen", async () => {
  fakeServer({ ...state(), failing: ["GET /assets/a-space-boys-anker/comments"] });
  renderApp("/");
  await detailHeading("Anker");

  const alert = await screen.findByRole("alert", {}, { timeout: 8000 });
  expect(alert.textContent).toMatch(/Internal server error/);
  expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
}, 20_000);

test("die Kopfzeile zählt alle Einträge der Liste, nicht nur die geladenen, und „weiter“ lädt die nächste Seite", async () => {
  const calls = fakeServer(many());
  renderApp("/?entry=space-boys%2Fentry-50");
  await detailHeading("Entry 50");

  // Die Zähler der API kennen alle 60.
  expect(await screen.findByText("50 of 60")).toBeTruthy();
  const next = screen.getByRole("button", { name: "Next entry" });
  expect(next.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(next);
  await waitFor(() => expect(nextPages(calls)).toEqual(["50"]));
});

test("war die Liste leer und füllt sich wieder, ist der erste Eintrag gewählt, nicht der alte Platz", async () => {
  const st: Parameters<typeof fakeServer>[0] = state({
    me: [ANKER.entry, RUMPF.entry, KABINE.entry],
    agents: [],
  });
  fakeServer(st);
  const router = renderApp("/?entry=moon-base%2Fkabine");
  await detailHeading("Kabine");
  const queryClient = router.options.context.queryClient;

  // Alles ist anderswo entschieden worden.
  (st.inbox as { me: unknown[] }).me = [];
  await refetchOnce(queryClient);
  await screen.findByRole("heading", { name: "All done", level: 2 });

  // Drei neue Einträge: Der erste ist gewählt, nicht der dritte Platz des alten.
  st.inbox = {
    me: [TOR.entry, RUMPF.entry, ANKER.entry].map((entry, i) => ({
      ...entry,
      changedAt: at(20, 11 - i),
    })),
    agents: [],
  };
  await refetchOnce(queryClient);
  await detailHeading("Hangar-Tor");
});
