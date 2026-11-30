// Die Ansicht eines Sets je Rolle (#191, F-72, ADR 0016, ADR 0020): Nehmen, + Behalten, Passt und Keiner passt sind
// Entscheidungen (`write`); ohne fehlen sie samt Kürzel, die Marken und das Band einer Entscheidung bleiben. Die Erwartung
// je Rolle steht als Tabelle von Hand hier, nicht aus `can` berechnet.
import type { ProjectRole } from "@kiste/api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { heldActions } from "./components/sets/held";
import { roleLoaded } from "./test-roles";
import { candidate, type FakeState, fakeServer, hit, project, renderApp } from "./test-utils";

const SET = hit("space-boys", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 6,
});
const TARGET = hit("space-boys", "Anchor", { id: "a-anchor" });
const PATH = "/p/space-boys/sets/anchor-run";

/** Sechs Kandidaten; #3 ist der Favorit des Agenten und die Wahl, #5 ist behalten. */
const CANDIDATES = Array.from({ length: 6 }, (_, i) =>
  candidate("set1", i + 1, {
    targetVersion: i + 1 === 3 ? { version: 1, url: "x" } : null,
    promoted:
      i + 1 === 5
        ? {
            versionId: "v",
            assetId: "a-x",
            ref: "space-boys/anchor-5",
            version: 1,
            by: null,
            at: "2026-01-01T00:00:00.000Z",
          }
        : null,
  }),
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
    assets: [SET, TARGET],
    versions: { set1: CANDIDATES },
    choices: {
      set1: {
        favorite: 3,
        pick: 3,
        targetId: TARGET.id,
        decision: {
          kind: "none",
          pick: { number: 3, ref: TARGET.ref, version: 1, url: "x" },
          favorite: 3,
          reasons: ["style"],
          note: "Alles zu bunt",
          by: null,
          at: "2026-01-01T00:00:00.000Z",
        },
      },
    },
    ...stateOf(who),
  });
  renderApp(path);
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  await roleLoaded("Space Boys");
  return calls;
}

const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
const bar = () => screen.queryByRole("region", { name: "Decision" });
const band = () => within(screen.getByRole("region", { name: "Decided" }));
const key = (name: string) =>
  fireEvent.keyDown(document.body, { key: name, bubbles: true, cancelable: true });
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));

/** Was das Raster zeigt, je mit der Abfrage, die es findet. */
const GRID = {
  take: () => within(tile(1)).queryByRole("button", { name: "Take candidate 1" }),
  keep: () => within(tile(1)).queryByRole("button", { name: "Keep candidate 1" }),
  pass: () => screen.queryByRole("button", { name: /^Looks good/ }),
  none: () => screen.queryByRole("button", { name: /^None fits/ }),
} as const;
type GridControl = keyof typeof GRID;
const GRID_ALL = Object.keys(GRID) as GridControl[];

/** Was jede Rolle sieht (Tabelle im Issue #191, von Hand): Ohne `write` nur die Marken. */
const GRID_VISIBLE: Record<Who, readonly GridControl[]> = {
  viewer: [],
  commenter: [],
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
  "Raster als %s: Aktionen nur mit `write`; Marken und das Band der Entscheidung für alle",
  async (who) => {
    await open(who);
    await screen.findByRole("list", { name: "Candidates" });
    await waitFor(() =>
      expect(GRID_ALL.filter((control) => GRID[control]() !== null)).toEqual(GRID_VISIBLE[who]),
    );
    expect(bar() !== null).toBe(GRID_VISIBLE[who].length > 0);
    // Marken und Band sehen alle.
    expect(within(tile(3)).getByText("Agent's favorite")).toBeTruthy();
    expect(within(tile(3)).getByText("Rejected")).toBeTruthy();
    // Nach „Keiner passt“ sitzt der Link auf die Version der Wahl an „Rejected“, nicht mehr am Favoriten.
    expect(within(tile(3)).queryByRole("link", { name: /^Agent's favorite:/ })).toBeNull();
    expect(
      within(tile(3))
        .getByRole("link", { name: "Picked: version 1 of space-boys/anchor" })
        .getAttribute("href"),
    ).toBe("/p/space-boys/a/anchor?v=1");
    expect(within(tile(5)).getByText("Kept")).toBeTruthy();
    expect(band().getByText("Decided: none fits")).toBeTruthy();
    expect(band().getByText("Alles zu bunt")).toBeTruthy();
    const notice = NOTICE[who];
    if (notice) expect(screen.getByText(notice)).toBeTruthy();
    else expect(screen.queryByText(/In this project you can/)).toBeNull();
  },
);

test.each(["viewer", "commenter"] as const)(
  "Raster als %s: n, b, p und x bewirken nichts (nichts zurückgehalten, kein Dialog)",
  async (who) => {
    await open(who);
    await screen.findByRole("list", { name: "Candidates" });
    for (const name of ["n", "b", "p", "x"]) key(name);
    await settled();
    expect(heldActions.getSnapshot()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test.each(["editor", "admin"] as const)(
  "Gegenprobe als %s: b behält, x öffnet Keiner passt",
  async (who) => {
    await open(who);
    await screen.findByRole("list", { name: "Candidates" });
    await waitFor(() => expect(GRID.keep()).not.toBeNull());
    key("b");
    await waitFor(() =>
      expect(heldActions.getSnapshot().map((a) => [a.kind, a.number])).toEqual([["keep", 1]]),
    );
    key("x");
    expect(await screen.findByRole("dialog", { name: "None fits" })).toBeTruthy();
  },
);

test.each(WHO)("Einzelansicht als %s", async (who) => {
  await open(who, `${PATH}?c=2`);
  await screen.findByRole("heading", { name: "Candidate 2 of 6", level: 2 });
  const visible = GRID_VISIBLE[who].length > 0;
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Take candidate 2" }) !== null).toBe(visible),
  );
  expect(screen.queryByRole("button", { name: "Keep candidate 2" }) !== null).toBe(visible);
  // Der Filmstreifen wählt für alle.
  const film = within(screen.getByRole("group", { name: "Filmstrip of the candidates" }));
  expect(film.getByRole("button", { name: "Candidate 4", pressed: false })).toBeTruthy();
  key("n");
  await settled();
  expect(heldActions.getSnapshot().map((a) => a.kind)).toEqual(visible ? ["take"] : []);
});
