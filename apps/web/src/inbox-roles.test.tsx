// Der Eingang je Rolle (#191, F-72, ADR 0016): Freigeben und Verwerfen brauchen `write`, Kommentieren (Leiste, `c`,
// „Nachfassen“) `comment`; ohne beides gibt es keine Leiste. Die Aktionen an einem Set (ADR 0020) brauchen `write`. Die
// Erwartung je Rolle steht als Tabelle von Hand hier, nicht aus `can` berechnet.
import type { ProjectRole } from "@kiste/api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { roleLoaded } from "./test-roles";
import {
  type Call,
  candidate,
  comment,
  type FakeState,
  fakeServer,
  hit,
  inboxEntry,
  project,
  renderApp,
  version,
} from "./test-utils";

const COMFY = { id: "u-comfy", handle: "comfy-bot", name: "ComfyUI", kind: "agent" } as const;
const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
const ANNA = { id: "u3", handle: "anna", name: "Anna", kind: "human" } as const;

/** Ein Bild mit zwei Versionen, die zweite in Prüfung; im Eingang nur, weil Anna die Person erwähnt hat. */
const ENTRY = inboxEntry("space-boys", "Anker", {
  currentVersion: 2,
  status: "review",
  creator: COMFY,
  reasons: ["mentioned"],
});
const ASSET = hit("space-boys", "Anker", { currentVersion: 2, status: "review" });
const VERSIONS = [
  version(ASSET.id, 1, { creator: COMFY }),
  version(ASSET.id, 2, { creator: COMFY, status: "review" }),
];
const MENTION = comment(ASSET.id, "c1", {
  version: 2,
  author: ANNA,
  body: "@rainer schau mal",
  mentions: ["rainer"],
});

afterEach(cleanup);

type Who = ProjectRole | "admin";
const WHO: readonly Who[] = ["viewer", "commenter", "editor", "project_admin", "admin"];

/** Der Teil von `FakeState` für die Person: `role` im Projekt; der globale Admin ist dort Betrachter. */
const stateOf = (who: Who): Partial<FakeState> => ({
  me: { isAdmin: who === "admin" },
  projects: [project("space-boys", { name: "Space Boys", role: who === "admin" ? "viewer" : who })],
});

async function open(who: Who, extra: Partial<FakeState>, path: string) {
  const calls = fakeServer({
    loggedIn: true,
    users: [COMFY, ANNA],
    assets: [ASSET],
    versions: { [ASSET.id]: VERSIONS },
    ...stateOf(who),
    ...extra,
  });
  renderApp(path);
  await roleLoaded("Space Boys");
  return calls;
}

const press = (key: string) =>
  fireEvent.keyDown(document.body, { key, bubbles: true, cancelable: true });
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));
const statusPosts = (calls: Call[]) =>
  calls.filter((c) => c.route.startsWith("POST") && c.route.endsWith("/status"));
const bar = () => screen.queryByRole("group", { name: "Decision" });

/** Was die Leiste je Rolle zeigt (Tabelle im Issue #191, von Hand): Knöpfe und Titel; `null` heißt keine Leiste. */
const BAR: Record<Who, { buttons: string[]; title: string } | null> = {
  viewer: null,
  commenter: { buttons: ["Comment"], title: "Comment on version 2" },
  editor: { buttons: ["Reject", "Comment", "Approve"], title: "Decision for version 2" },
  project_admin: { buttons: ["Reject", "Comment", "Approve"], title: "Decision for version 2" },
  admin: { buttons: ["Reject", "Comment", "Approve"], title: "Decision for version 2" },
};

test.each(WHO)("Eintrag nur mit „Erwähnt dich“ als %s: die Leiste nach Rolle", async (who) => {
  await open(who, { comments: [MENTION], inbox: { me: [ENTRY], agents: [] } }, "/");
  await screen.findByRole("heading", { name: "Anker", level: 2 });
  await screen.findByText(/schau mal/);
  const expected = BAR[who];
  if (!expected) {
    // Kurz warten: Die Leiste hängt erst mit Asset und Versionen ein, sie darf auch danach nicht kommen.
    await settled();
    expect(bar()).toBeNull();
    return;
  }
  const group = within(await screen.findByRole("group", { name: "Decision" }));
  await waitFor(() =>
    // Der Text der Knöpfe ohne die Taste (`kbd`, nur am Rechner sichtbar).
    expect(
      group
        .getAllByRole("button")
        .map((button) =>
          button.textContent?.replace(button.querySelector("kbd")?.textContent ?? "", ""),
        ),
    ).toEqual(expected.buttons),
  );
  expect(group.getByText(expected.title)).toBeTruthy();
  // Der Hinweis zu Freigeben und Verwerfen steht nur, wo es sie gibt.
  expect(group.queryByText(/Approve sets the status/) !== null).toBe(expected.buttons.length > 1);
});

test.each(["viewer", "commenter"] as const)("als %s lösen f und x nichts aus", async (who) => {
  const calls = await open(who, { comments: [MENTION], inbox: { me: [ENTRY], agents: [] } }, "/");
  await screen.findByText(/schau mal/);
  press("f");
  press("x");
  await settled();
  expect(statusPosts(calls)).toEqual([]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("als Betrachter öffnet c keinen Editor, als Kommentator schon", async () => {
  await open("viewer", { comments: [MENTION], inbox: { me: [ENTRY], agents: [] } }, "/");
  await screen.findByText(/schau mal/);
  press("c");
  await settled();
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
  cleanup();

  await open("commenter", { comments: [MENTION], inbox: { me: [ENTRY], agents: [] } }, "/");
  await screen.findByRole("group", { name: "Decision" });
  press("c");
  expect(await screen.findByRole("combobox", { name: "New comment" })).toBeTruthy();
});

test("Gegenprobe als Bearbeiter: f gibt frei", async () => {
  const calls = await open(
    "editor",
    { comments: [MENTION], inbox: { me: [ENTRY], agents: [] } },
    "/",
  );
  await screen.findByRole("group", { name: "Decision" });
  await waitFor(() => expect(screen.getByRole("button", { name: /^Approve/ })).toBeTruthy());
  press("f");
  await waitFor(() => expect(statusPosts(calls)).toHaveLength(1));
});

/** „Nachfassen“ bei „Wartet auf Agenten“: Rainers offener Thread an Version 2. */
const WAITING = { ...ENTRY, reasons: ["open_thread" as const] };
const OWN = comment(ASSET.id, "c2", { version: 2, author: RAINER, body: "Das Tor klemmt." });
const FOLLOW_UP: Record<Who, boolean> = {
  viewer: false,
  commenter: true,
  editor: true,
  project_admin: true,
  admin: true,
};

test.each(WHO)("„Nachfassen“ bei „Wartet auf Agenten“ als %s", async (who) => {
  await open(who, { comments: [OWN], inbox: { me: [], agents: [WAITING] } }, "/?side=agents");
  await screen.findByRole("heading", { name: "Anker", level: 2 });
  await screen.findByText("Das Tor klemmt.");
  if (FOLLOW_UP[who]) {
    expect(await screen.findByRole("button", { name: /^Follow up/ })).toBeTruthy();
  } else {
    await settled();
    expect(screen.queryByRole("button", { name: /^Follow up/ })).toBeNull();
    press("c");
    await settled();
    expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
  }
});

/** Ein Set bei „Wartet auf Agenten“: Rainer hat entschieden, dass keiner passt (ADR 0020). */
const SET_ENTRY = inboxEntry("space-boys", "Schiff, Lauf 2", {
  kind: "candidate_set",
  creator: COMFY,
  reasons: ["outcome"],
  counts: { total: 12, kept: 0 },
});
/** Wer am entschiedenen Set noch handeln darf (von Hand, F-72): die Rollen mit `write`. */
const ACTIONS: Record<Who, boolean> = {
  viewer: false,
  commenter: false,
  editor: true,
  project_admin: true,
  admin: true,
};

test.each(WHO)(
  "entschiedenes Set im SetEntry als %s: das Band für alle, die Aktionen nach Rolle",
  async (who) => {
    await open(
      who,
      {
        assets: [
          hit("space-boys", "Schiff, Lauf 2", { id: SET_ENTRY.assetId, kind: "candidate_set" }),
        ],
        versions: {
          [SET_ENTRY.assetId]: [candidate(SET_ENTRY.assetId, 1), candidate(SET_ENTRY.assetId, 2)],
        },
        inbox: { me: [], agents: [SET_ENTRY] },
        choices: {
          [SET_ENTRY.assetId]: {
            decision: {
              kind: "none",
              pick: null,
              favorite: null,
              reasons: ["style"],
              note: "Weniger Rost.",
              by: RAINER,
              at: "2026-01-01T00:00:00.000Z",
            },
          },
        },
      },
      "/?side=agents",
    );
    const band = within(await screen.findByRole("region", { name: "Decided" }));
    expect(band.getByText("Decided: none fits")).toBeTruthy();
    expect(band.getByText("Weniger Rost.")).toBeTruthy();
    // Ein Zurücknehmen gibt es nicht mehr; die Aktionen bleiben, für wen sie gelten.
    expect(band.queryByRole("button")).toBeNull();
    await screen.findByRole("list", { name: "Candidates" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Take candidate 1" }) !== null).toBe(
        ACTIONS[who],
      ),
    );
    expect(screen.queryByRole("button", { name: /^None fits/ }) !== null).toBe(ACTIONS[who]);
    expect(screen.queryByRole("button", { name: "Archive" }) !== null).toBe(ACTIONS[who]);
  },
);
