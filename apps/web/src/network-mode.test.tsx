// Wann Mutationen offline pausieren (#173, `lib/mutation-mode.ts`): Entscheidungen scheitern sofort mit Meldung und werden
// nach der Verbindung nicht nachgeholt; das gilt auch für die zurückgehaltenen Aktionen an Sets (ADR 0020).
import type { Candidate } from "@kiste/api";
import { onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { heldActions } from "./components/sets/held";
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
const DECISION = "PUT /candidate-sets/set1/decision";

const candidates = (fields: Record<number, Partial<Candidate>> = {}) =>
  Array.from({ length: 12 }, (_, i) => candidate("set1", i + 1, fields[i + 1]));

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

test("Aktionen an Sets (Nehmen) scheitern offline sofort mit Hinweis; nach der Verbindung wird nichts nachgeholt", async () => {
  const calls = await openSet({ offline: [DECISION] });
  onlineManager.setOnline(false);
  fireEvent.click(within(tile(1)).getByRole("button", { name: "Take candidate 1" }));
  // Die 5 s Rückhalt überspringt der Test: So geht es auch beim Verlassen der Seite raus.
  await act(() => heldActions.flush());
  const notice = document.querySelector("[data-slot=held-notice]") as HTMLElement;
  expect(notice.dataset.state).toBe("failed");
  expect(within(notice).getByText(OFFLINE)).toBeTruthy();
  expect(within(notice).getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(count(calls, DECISION)).toBe(1);

  await nothingResumes(calls, DECISION);
});
