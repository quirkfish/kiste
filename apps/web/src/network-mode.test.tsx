// Wann Mutationen offline pausieren (#173, `lib/mutation-mode.ts`): Entscheidungen scheitern sofort mit Meldung und werden
// nach der Verbindung nicht nachgeholt; Markierungen pausieren und gehen danach in der gedrückten Reihenfolge raus.
import type { Candidate } from "@kiste/api";
import { onlineManager } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { createAppRouter } from "./router";
import {
  type Call,
  candidate,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  version,
} from "./test-utils";

const SPACE = project("space-boys", { name: "Space Boys" });
const HULL = hit("space-boys", "Hull", { currentVersion: 1 });
const SET = hit("space-boys", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 12,
});
const SET_PATH = "/p/space-boys/sets/anchor-run";
const OFFLINE = "No connection to the server. Check your connection and try again.";

const STATUS = `POST /assets/${HULL.id}/versions/1/status`;
const MARKS = "PATCH /candidate-sets/set1/candidates";
const PROMOTE = "POST /candidate-sets/set1/promote";
const OUTCOME = "PUT /candidate-sets/set1/outcome";
const REVOKE = "DELETE /candidate-sets/set1/outcome";

const candidates = (marks: Record<number, Partial<Candidate>> = {}) =>
  Array.from({ length: 12 }, (_, i) => candidate("set1", i + 1, marks[i + 1]));

afterEach(() => {
  onlineManager.setOnline(true);
  cleanup();
});

const server = (extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL, SET],
    versions: { [HULL.id]: [version(HULL.id, 1)], set1: candidates() },
    ...extra,
  });

/** Öffnet den Kontaktabzug des Sets und wartet, bis das Raster da ist. */
async function openSet(extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  renderApp(SET_PATH);
  await screen.findByRole("list", { name: "Candidates" });
  return calls;
}

const count = (all: Call[], route: string) => all.filter((c) => c.route === route).length;
const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
const label = (n: number) => within(tile(n)).getByRole("link").getAttribute("aria-label");
const key = (name: string) =>
  fireEvent.keyDown(document.body, { key: name, bubbles: true, cancelable: true });
const dialog = () => within(screen.getByRole("dialog"));
/** Lässt laufende Anfragen und Timer eine Weile laufen: Was nachgeholt würde, wäre danach unterwegs. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Kommt die Verbindung zurück, geht keine weitere Anfrage dieser Route raus (die eine gescheiterte bleibt die einzige). */
async function nothingResumes(all: Call[], route: string) {
  onlineManager.setOnline(true);
  await settle();
  expect(count(all, route)).toBe(1);
}

test("der Query-Client lässt den Netzmodus der Mutationen beim Standard von TanStack Query (`online`)", () => {
  const { queryClient } = createAppRouter();
  expect(queryClient.getDefaultOptions().mutations?.networkMode).toBeUndefined();
});

test("Standard: Markierungen pausieren offline, die Ansicht zeigt sie schon; nach der Verbindung gehen sie je einmal und in der gedrückten Reihenfolge raus", async () => {
  const calls = await openSet();

  onlineManager.setOnline(false);
  key("ArrowRight"); // Kandidat 2
  key("f");
  key("ArrowRight"); // Kandidat 3
  key("x");
  // Der Überzug zeigt beide Markierungen, obwohl keine Anfrage rausging.
  await waitFor(() => expect(label(2)).toBe("Candidate 2, Favorite"));
  expect(label(3)).toBe("Candidate 3, Rejected");
  await settle();
  expect(count(calls, MARKS)).toBe(0);
  expect(screen.queryByRole("alert")).toBeNull();

  onlineManager.setOnline(true);
  await waitFor(() => expect(count(calls, MARKS)).toBe(2));
  expect(calls.filter((c) => c.route === MARKS).map((c) => c.body)).toEqual([
    { ids: ["set1-v2"], mark: "favorite" },
    { ids: ["set1-v3"], mark: "rejected" },
  ]);
  await settle();
  expect(count(calls, MARKS)).toBe(2);
  expect(label(2)).toBe("Candidate 2, Favorite");
  expect(label(3)).toBe("Candidate 3, Rejected");
});

test("Entscheidung: Freigeben (`useSetStatus`) scheitert offline sofort mit Meldung; nach der Verbindung wird nichts nachgeholt", async () => {
  const calls = server({ offline: [STATUS] });
  renderApp("/p/space-boys/a/hull");
  const group = within(await screen.findByRole("group", { name: "Status of version 1" }));

  onlineManager.setOnline(false);
  fireEvent.click(group.getByRole("button", { name: "Approve" }));
  expect((await screen.findByRole("alert")).textContent).toBe(OFFLINE);
  expect(count(calls, STATUS)).toBe(1);
  // Die Schaltfläche ist wieder frei, der Status unverändert.
  expect(group.getByRole("button", { name: "Approve" })).toBeTruthy();

  await nothingResumes(calls, STATUS);
});

test("Entscheidung: Übernehmen (`usePromote`) scheitert offline sofort mit Meldung im Dialog; nach der Verbindung wird nichts nachgeholt", async () => {
  const calls = await openSet({ offline: [PROMOTE] });
  key(" "); // Kandidat 1 auswählen
  key("p");
  await screen.findByRole("heading", { name: "Promote 1 candidate" });

  onlineManager.setOnline(false);
  const name = dialog().getByLabelText("Name of the new asset") as HTMLInputElement;
  fireEvent.submit(name.closest("form") as HTMLFormElement);
  expect((await dialog().findByRole("alert")).textContent).toBe(OFFLINE);
  expect(count(calls, PROMOTE)).toBe(1);

  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await nothingResumes(calls, PROMOTE);
});

test("Entscheidung: den Ausgang festhalten (`useSetOutcome`) scheitert offline sofort mit Meldung im Dialog; nach der Verbindung wird nichts nachgeholt", async () => {
  const calls = await openSet({
    offline: [OUTCOME],
    versions: { set1: candidates({ 3: { mark: "favorite" }, 11: { mark: "favorite" } }) },
  });
  fireEvent.click(
    within(screen.getByRole("region", { name: "Decision" })).getByRole("button", {
      name: "New run …",
    }),
  );
  await dialog().findByRole("heading", { name: "New run" });

  onlineManager.setOnline(false);
  fireEvent.click(dialog().getByRole("button", { name: /Request new run/ }));
  expect((await dialog().findByRole("alert")).textContent).toBe(OFFLINE);
  expect(count(calls, OUTCOME)).toBe(1);

  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await nothingResumes(calls, OUTCOME);
  expect(screen.queryByRole("region", { name: "Decision on this run" })).toBeNull();
});

test("Entscheidung: den Ausgang zurücknehmen (`useRevokeOutcome`) scheitert offline sofort mit Meldung; nach der Verbindung wird nichts nachgeholt", async () => {
  const calls = await openSet({
    offline: [REVOKE],
    outcomes: {
      set1: {
        kind: "none",
        reasons: [],
        note: "",
        basis: [],
        by: null,
        at: "2026-01-01T00:00:00.000Z",
      },
    },
  });
  const band = within(await screen.findByRole("region", { name: "Decision on this run" }));

  onlineManager.setOnline(false);
  fireEvent.click(band.getByRole("button", { name: "Withdraw" }));
  expect((await band.findByRole("alert")).textContent).toBe(OFFLINE);
  expect(count(calls, REVOKE)).toBe(1);

  await nothingResumes(calls, REVOKE);
  // Der Ausgang steht noch da.
  expect(screen.getByRole("region", { name: "Decision on this run" })).toBeTruthy();
});
