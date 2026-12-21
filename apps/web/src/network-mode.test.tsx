// When mutations pause offline (`lib/mutation-mode.ts`): decisions fail at once with a message and are not replayed
// once the connection is back; the same holds for the held actions on sets (ADR 0020).
import type { Candidate } from "@quirkfish/kiste-api";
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

const SPACE = project("moonbase", { name: "Moonbase" });
const HULL = hit("moonbase", "Hull", { currentVersion: 1 });
const SET = hit("moonbase", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 12,
});
const SET_PATH = "/p/moonbase/sets/anchor-run";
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

/** Opens the set's contact sheet and waits until the grid is there. */
async function openSet(extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  renderApp(SET_PATH);
  await screen.findByRole("list", { name: "Candidates" });
  return calls;
}

const count = (all: Call[], route: string) => all.filter((c) => c.route === route).length;
const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
/** Lets pending requests and timers run for a while: anything that would be replayed would be on its way by then. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

/** When the connection returns, no further request goes out on this route (the one failed request stays the only one). */
async function nothingResumes(all: Call[], route: string) {
  onlineManager.setOnline(true);
  await settle();
  expect(count(all, route)).toBe(1);
}

test("the query client leaves the mutations' network mode at the TanStack Query default (`online`)", () => {
  const { queryClient } = createAppRouter();
  expect(queryClient.getDefaultOptions().mutations?.networkMode).toBeUndefined();
});

test("decision: approving (`useSetStatus`) fails offline at once with a message; nothing is replayed once connected", async () => {
  const calls = server({ offline: [STATUS] });
  renderApp("/p/moonbase/a/hull");
  const group = within(await screen.findByRole("group", { name: "Status of version 1" }));

  onlineManager.setOnline(false);
  fireEvent.click(group.getByRole("button", { name: "Approve" }));
  expect((await screen.findByRole("alert")).textContent).toBe(OFFLINE);
  expect(count(calls, STATUS)).toBe(1);
  // The button is enabled again, the status unchanged.
  expect(group.getByRole("button", { name: "Approve" })).toBeTruthy();

  await nothingResumes(calls, STATUS);
});

test("actions on sets (take) fail offline at once with a notice; nothing is replayed once connected", async () => {
  const calls = await openSet({ offline: [DECISION] });
  onlineManager.setOnline(false);
  fireEvent.click(within(tile(1)).getByRole("button", { name: "Take candidate 1" }));
  // The test skips the 5 s hold: this is also how it goes out when leaving the page.
  await act(() => heldActions.flush());
  const notice = document.querySelector("[data-slot=held-notice]") as HTMLElement;
  expect(notice.dataset.state).toBe("failed");
  expect(within(notice).getByText(OFFLINE)).toBeTruthy();
  expect(within(notice).getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(count(calls, DECISION)).toBe(1);

  await nothingResumes(calls, DECISION);
});
