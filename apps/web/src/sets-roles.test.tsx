// The candidate set view per role (F-72, ADR 0016, ADR 0020): take, + keep, looks good and none fits are decisions
// (`write`); without it they are missing along with their shortcuts, while the marks and the decision band stay. The
// expectation per role is a hand-written table here, not computed from `can`.
import type { ProjectRole } from "@quirkfish/kiste-api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { heldActions } from "./components/sets/held";
import { roleLoaded } from "./test-roles";
import { candidate, type FakeState, fakeServer, hit, project, renderApp } from "./test-utils";

const SET = hit("moonbase", "Anchor Run", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 6,
});
const TARGET = hit("moonbase", "Anchor", { id: "a-anchor" });
const PATH = "/p/moonbase/sets/anchor-run";

/** Six candidates; #3 is the agent's favorite and the pick, #5 is kept. */
const CANDIDATES = Array.from({ length: 6 }, (_, i) =>
  candidate("set1", i + 1, {
    targetVersion: i + 1 === 3 ? { version: 1, url: "x" } : null,
    promoted:
      i + 1 === 5
        ? {
            versionId: "v",
            assetId: "a-x",
            ref: "moonbase/anchor-5",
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

/** The person's part of `FakeState`: `role` in the set's project; the global admin is a viewer there. */
const stateOf = (who: Who): Partial<FakeState> =>
  who === "admin"
    ? {
        me: { isAdmin: true },
        projects: [project("moonbase", { name: "Moonbase", role: "viewer" })],
      }
    : {
        me: { isAdmin: false },
        projects: [project("moonbase", { name: "Moonbase", role: who })],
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
          note: "Far too colorful",
          by: null,
          at: "2026-01-01T00:00:00.000Z",
        },
      },
    },
    ...stateOf(who),
  });
  renderApp(path);
  await screen.findByRole("heading", { name: "Anchor Run", level: 1 });
  await roleLoaded("Moonbase");
  return calls;
}

const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
const bar = () => screen.queryByRole("region", { name: "Decision" });
const band = () => within(screen.getByRole("region", { name: "Decided" }));
const key = (name: string) =>
  fireEvent.keyDown(document.body, { key: name, bubbles: true, cancelable: true });
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));

/** What the grid shows, each with the query that finds it. */
const GRID = {
  take: () => within(tile(1)).queryByRole("button", { name: "Take candidate 1" }),
  keep: () => within(tile(1)).queryByRole("button", { name: "Keep candidate 1" }),
  pass: () => screen.queryByRole("button", { name: /^Looks good/ }),
  none: () => screen.queryByRole("button", { name: /^None fits/ }),
} as const;
type GridControl = keyof typeof GRID;
const GRID_ALL = Object.keys(GRID) as GridControl[];

/** What each role sees (written by hand): without `write` only the marks. */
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
  "grid as %s: actions only with `write`; marks and the decision band for everyone",
  async (who) => {
    await open(who);
    await screen.findByRole("list", { name: "Candidates" });
    await waitFor(() =>
      expect(GRID_ALL.filter((control) => GRID[control]() !== null)).toEqual(GRID_VISIBLE[who]),
    );
    expect(bar() !== null).toBe(GRID_VISIBLE[who].length > 0);
    // Everyone sees the marks and the band.
    expect(within(tile(3)).getByText("Agent's favorite")).toBeTruthy();
    expect(within(tile(3)).getByText("Rejected")).toBeTruthy();
    // After "none fits" the link to the picked version sits on "Rejected", no longer on the favorite.
    expect(within(tile(3)).queryByRole("link", { name: /^Agent's favorite:/ })).toBeNull();
    expect(
      within(tile(3))
        .getByRole("link", { name: "Picked: version 1 of moonbase/anchor" })
        .getAttribute("href"),
    ).toBe("/p/moonbase/a/anchor?v=1");
    expect(within(tile(5)).getByText("Kept")).toBeTruthy();
    expect(band().getByText("Decided: none fits")).toBeTruthy();
    expect(band().getByText("Far too colorful")).toBeTruthy();
    const notice = NOTICE[who];
    if (notice) expect(screen.getByText(notice)).toBeTruthy();
    else expect(screen.queryByText(/In this project you can/)).toBeNull();
  },
);

test.each(["viewer", "commenter"] as const)(
  "grid as %s: n, b, p and x do nothing (nothing held, no dialog)",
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
  "cross-check as %s: b keeps, x opens none fits",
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

test.each(WHO)("single view as %s", async (who) => {
  await open(who, `${PATH}?c=2`);
  await screen.findByRole("heading", { name: "Candidate 2 of 6", level: 2 });
  const visible = GRID_VISIBLE[who].length > 0;
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Take candidate 2" }) !== null).toBe(visible),
  );
  expect(screen.queryByRole("button", { name: "Keep candidate 2" }) !== null).toBe(visible);
  // The filmstrip selects for everyone.
  const film = within(screen.getByRole("group", { name: "Filmstrip of the candidates" }));
  expect(film.getByRole("button", { name: "Candidate 4", pressed: false })).toBeTruthy();
  key("n");
  await settled();
  expect(heldActions.getSnapshot().map((a) => a.kind)).toEqual(visible ? ["take"] : []);
});
