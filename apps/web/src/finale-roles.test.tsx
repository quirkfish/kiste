// Das Finale je Rolle (#191, F-72, ADR 0016): „Bester“, die Punkte und die Entscheidung brauchen `write`; ohne bleibt der
// Vergleich der Favoriten. Die Erwartung je Rolle steht als Tabelle von Hand hier, nicht aus `can` berechnet.
import type { ProjectRole } from "@kiste/api";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { roleLoaded } from "./test-roles";
import {
  type Call,
  candidate,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
} from "./test-utils";

const SET = hit("space-boys", "Schiff, Lauf 2", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 6,
});
const FINALE = "/p/space-boys/sets/schiff-lauf-2/finale?c=3,5";
const IMAGE = { auto: { image: { width: 4000, height: 3000 } } };
const CANDIDATES = Array.from({ length: 6 }, (_, i) =>
  candidate("set1", i + 1, {
    metadata: IMAGE,
    mark: i + 1 === 3 || i + 1 === 5 ? "favorite" : "none",
  }),
);

/** Der Rahmen jeder Bühne hat in jsdom keine Größe; hier misst er 800 × 600. */
beforeEach(() => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  Element.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
});

type Who = ProjectRole | "admin";
const WHO: readonly Who[] = ["viewer", "commenter", "editor", "project_admin", "admin"];

/** Der Teil von `FakeState` für die Person: `role` im Projekt des Sets; der globale Admin ist dort Betrachter. */
const stateOf = (who: Who): Partial<FakeState> => ({
  me: { isAdmin: who === "admin" },
  projects: [project("space-boys", { name: "Space Boys", role: who === "admin" ? "viewer" : who })],
});

async function open(who: Who) {
  const calls = fakeServer({
    loggedIn: true,
    assets: [SET],
    versions: { set1: CANDIDATES },
    ...stateOf(who),
  });
  renderApp(FINALE);
  await screen.findByRole("heading", { name: "Finale", level: 1 });
  await roleLoaded("Space Boys");
  // Die Bühnen erscheinen erst, wenn die Renditions der Kandidaten da sind.
  await waitFor(() => expect(screen.queryAllByRole("application")).toHaveLength(2));
  return calls;
}

const keyDown = (init: KeyboardEventInit) =>
  fireEvent.keyDown(document.body, { bubbles: true, cancelable: true, ...init });
const writes = (calls: Call[]) => calls.filter((c) => c.route.split(" ")[0] !== "GET");

/** Was das Finale zeigt, je mit der Abfrage, die es findet. */
const CONTROLS = {
  decide: () => screen.queryByRole("button", { name: "Decide" }),
  panel: () => screen.queryByRole("complementary", { name: "Decision" }),
  best: () => screen.queryAllByRole("radio", { name: "Best" })[0] ?? null,
  points: () => screen.queryByText("Choose the best candidate first. Points are set on it."),
} as const;
type Control = keyof typeof CONTROLS;
const ALL = Object.keys(CONTROLS) as Control[];

/** Was jede Rolle sieht (Tabelle im Issue #191, von Hand). */
const VISIBLE: Record<Who, readonly Control[]> = {
  viewer: [],
  commenter: [],
  editor: ALL,
  project_admin: ALL,
  admin: ALL,
};

test.each(WHO)("Finale als %s", async (who) => {
  const calls = await open(who);
  await waitFor(() =>
    expect(ALL.filter((control) => CONTROLS[control]() !== null)).toEqual(VISIBLE[who]),
  );
  // Der Vergleich bleibt für alle: beide Karten und die Kopplung.
  expect(screen.getAllByRole("article")).toHaveLength(2);
  expect(screen.getByRole("checkbox", { name: "Couple views" })).toBeTruthy();
  if (who === "viewer" || who === "commenter") {
    expect(screen.getByText(/^In this project you can/)).toBeTruthy();
    // `p`, `1` bis `4` und `⌘↵` bewirken nichts: kein Werkzeug, keine Anfrage, kein Panel.
    for (const name of ["p", "1", "2", "3", "4"]) keyDown({ key: name });
    keyDown({ key: "Enter", metaKey: true });
    keyDown({ key: "Enter", ctrlKey: true });
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(writes(calls)).toEqual([]);
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByRole("combobox", { name: /^Text of point/ })).toBeNull();
  } else {
    expect(screen.queryByText(/^In this project you can/)).toBeNull();
  }
});

test.each(["editor", "admin"] as const)(
  "Gegenprobe als %s: Bester wählen, dann P setzt einen Punkt",
  async (who) => {
    await open(who);
    const [first] = await screen.findAllByRole("radio", { name: "Best" });
    if (!first) throw new Error("keine Wahl „Bester“");
    fireEvent.click(first);
    keyDown({ key: "p" });
    const stage = screen.getByRole("application", { name: "Image view: Candidate 3" });
    fireEvent.keyDown(stage, { key: "Enter", bubbles: true, cancelable: true });
    expect(await screen.findByRole("combobox", { name: /^Text of point/ })).toBeTruthy();
  },
);
