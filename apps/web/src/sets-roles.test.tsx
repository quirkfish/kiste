// Der Kontaktabzug je Rolle (#191, F-72, ADR 0016): Markieren, Auswählen, Übernehmen und der Ausgang eines Laufs sind
// Entscheidungen (`write`); ohne fehlen sie samt Kürzel, der Vergleich der Favoriten und der Text des Ausgangs bleiben. Die
// Erwartung je Rolle steht als Tabelle von Hand hier, nicht aus `can` berechnet.
import type { CandidateSet, ProjectRole } from "@kiste/api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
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

const SET = hit("space-boys", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 6,
});
const PATH = "/p/space-boys/sets/anchor-run";
const PATCH = "PATCH /candidate-sets/set1/candidates";
const OUTCOME: NonNullable<CandidateSet["outcome"]> = {
  kind: "none",
  reasons: ["style"],
  note: "Alles zu bunt",
  basis: [],
  by: null,
  at: "2026-01-01T00:00:00.000Z",
};

/** Sechs Kandidaten, 3 und 5 sind Favoriten (so gibt es den Vergleich). */
const CANDIDATES = Array.from({ length: 6 }, (_, i) =>
  candidate("set1", i + 1, { mark: i + 1 === 3 || i + 1 === 5 ? "favorite" : "none" }),
);

afterEach(cleanup);

type Who = ProjectRole | "admin";
const WHO: readonly Who[] = ["viewer", "commenter", "editor", "project_admin", "admin"];

/** Der Teil von `FakeState` für die Person: `role` im Projekt des Sets; der globale Admin ist dort Betrachter. */
const stateOf = (who: Who): Partial<FakeState> =>
  who === "admin"
    ? {
        me: { isAdmin: true },
        projects: [project("space-boys", { name: "Space Boys", role: "viewer" })],
      }
    : {
        me: { isAdmin: false },
        projects: [project("space-boys", { name: "Space Boys", role: who })],
      };

async function open(who: Who, path = PATH) {
  const calls = fakeServer({
    loggedIn: true,
    assets: [SET],
    versions: { set1: CANDIDATES },
    outcomes: { set1: OUTCOME },
    ...stateOf(who),
  });
  renderApp(path);
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  await roleLoaded("Space Boys");
  return calls;
}

const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
const bar = () => within(screen.getByRole("region", { name: "Decision" }));
const band = () => within(screen.getByRole("region", { name: "Decision on this run" }));
const key = (name: string) =>
  fireEvent.keyDown(document.body, { key: name, bubbles: true, cancelable: true });
const count = (calls: Call[], route: string) => calls.filter((c) => c.route === route).length;
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));

/** Was das Raster zeigt, je mit der Abfrage, die es findet. */
const GRID = {
  select: () => within(tile(1)).queryByRole("checkbox", { name: "Select candidate 1" }),
  newRun: () => bar().queryByRole("button", { name: "New run …" }),
  none: () => bar().queryByRole("button", { name: "None fits …" }),
  promote: () => bar().queryByRole("button", { name: /^Promote/ }),
  compare: () => bar().queryByRole("link", { name: /^Compare favorites · 2/ }),
  withdraw: () => band().queryByRole("button", { name: "Withdraw" }),
} as const;
type GridControl = keyof typeof GRID;
const GRID_ALL = Object.keys(GRID) as GridControl[];

/** Was jede Rolle im Raster sieht (Tabelle im Issue #191, von Hand). */
const GRID_VISIBLE: Record<Who, readonly GridControl[]> = {
  viewer: ["compare"],
  commenter: ["compare"],
  editor: GRID_ALL,
  project_admin: GRID_ALL,
  admin: GRID_ALL,
};
const NOTICE: Record<Who, string | null> = {
  viewer: "In this project you can only view.",
  commenter: "In this project you can view and comment.",
  editor: null,
  project_admin: null,
  admin: null,
};

test.each(WHO)(
  "Raster als %s: nur, was die Rolle darf; der Ausgang steht für alle da",
  async (who) => {
    await open(who);
    await screen.findByRole("list", { name: "Candidates" });
    await waitFor(() =>
      expect(GRID_ALL.filter((control) => GRID[control]() !== null)).toEqual(GRID_VISIBLE[who]),
    );
    // Den Text des Ausgangs (Art, Gründe, Notiz) sehen alle.
    expect(band().getByText("None fits")).toBeTruthy();
    expect(band().getByText("Alles zu bunt")).toBeTruthy();
    const notice = NOTICE[who];
    if (notice) expect(screen.getByText(notice)).toBeTruthy();
    else expect(screen.queryByText(/In this project you can/)).toBeNull();
  },
);

test.each(["viewer", "commenter"] as const)(
  "Raster als %s: f, x, Leertaste und p bewirken nichts (kein PATCH, kein Dialog)",
  async (who) => {
    const calls = await open(who);
    await screen.findByRole("list", { name: "Candidates" });
    for (const name of ["f", "x", " ", "p"]) key(name);
    await settled();
    expect(count(calls, PATCH)).toBe(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test.each(["editor", "admin"] as const)(
  "Gegenprobe als %s: f markiert, Leertaste wählt aus, p öffnet Übernehmen",
  async (who) => {
    const calls = await open(who);
    await screen.findByRole("list", { name: "Candidates" });
    await waitFor(() => expect(GRID.select()).not.toBeNull());
    key("f");
    await waitFor(() => expect(count(calls, PATCH)).toBe(1));
    key(" ");
    await waitFor(() => expect(bar().getByText(/1 selected/)).toBeTruthy());
    key("p");
    expect(await screen.findByRole("dialog", { name: /Promote/ })).toBeTruthy();
  },
);

test("Bearbeiter: Keiner passt öffnet den Dialog zum Ausgang, Zurücknehmen nimmt ihn weg", async () => {
  const calls = await open("editor");
  await screen.findByRole("list", { name: "Candidates" });
  fireEvent.click(bar().getByRole("button", { name: "None fits …" }));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(band().getByRole("button", { name: "Withdraw" }));
  await waitFor(() => expect(count(calls, "DELETE /candidate-sets/set1/outcome")).toBe(1));
});

/** Was die Einzelansicht zeigt. */
const SINGLE = {
  favorite: () => screen.queryByRole("button", { name: /^Favorite/ }),
  reject: () => screen.queryByRole("button", { name: /^Reject/ }),
  select: () => screen.queryByRole("checkbox", { name: "Select for promotion" }),
} as const;
type SingleControl = keyof typeof SINGLE;
const SINGLE_ALL = Object.keys(SINGLE) as SingleControl[];
const SINGLE_VISIBLE: Record<Who, readonly SingleControl[]> = {
  viewer: [],
  commenter: [],
  editor: SINGLE_ALL,
  project_admin: SINGLE_ALL,
  admin: SINGLE_ALL,
};

test.each(WHO)("Einzelansicht als %s", async (who) => {
  const calls = await open(who, `${PATH}?c=2`);
  await screen.findByRole("heading", { name: "Candidate 2 of 6", level: 2 });
  await waitFor(() =>
    expect(SINGLE_ALL.filter((control) => SINGLE[control]() !== null)).toEqual(SINGLE_VISIBLE[who]),
  );
  key("x");
  await settled();
  expect(count(calls, PATCH)).toBe(SINGLE_VISIBLE[who].length > 0 ? 1 : 0);
  // Blättern bleibt für alle.
  expect(screen.getByRole("link", { name: "Next candidate" })).toBeTruthy();
});
