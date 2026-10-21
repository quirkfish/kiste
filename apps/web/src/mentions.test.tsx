import { mentionedHandles } from "@kiste/core/mentions";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { userSuggestionsQuery } from "@/api";
import MarkdownView from "@/components/asset-detail/markdown-view";
import { MENTION_CASES } from "../../../packages/core/test/mention-cases.ts";
import { insertMention, mentionTrigger } from "./lib/mentions";
import {
  type Call,
  candidate,
  comment,
  fakeServer,
  hit,
  inboxEntry,
  project,
  renderApp,
  version,
} from "./test-utils";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Welche Stellen Erwähnungen sind, prüft `@kiste/core/mentions` (`mentions.test.ts`); hier, dass die Web-UI dieselben
// nimmt.
test.each(MENTION_CASES)("hebt dieselben Erwähnungen hervor wie der Server: %j", (body) => {
  const { container } = render(<MarkdownView compact text={body} />);
  const marked = [...container.querySelectorAll(".mention")].map((el) =>
    (el.textContent ?? "").slice(1).toLowerCase(),
  );
  expect([...new Set(marked)]).toEqual(mentionedHandles(body));
});

test("die Vervollständigung kommt aus demselben Parser: nicht in Code und Adressen", () => {
  expect(mentionTrigger("Hallo @ra", 9)).toEqual({ start: 6, prefix: "ra" });
  expect(mentionTrigger("`@ra`", 4)).toBeNull();
  expect(mentionTrigger("https://example.com/@ra", 23)).toBeNull();
});

test("Einfügen ersetzt @präfix durch @handle und ein Leerzeichen; der Cursor steht dahinter", () => {
  const text = "Hallo @ra";
  const trigger = mentionTrigger(text, 9);
  if (!trigger) throw new Error("keine Erwähnung");
  expect(insertMention(text, trigger, 9, "rainer")).toEqual({
    text: "Hallo @rainer ",
    caret: 14,
  });
  // Mitten im Text: Was dahinter steht, bleibt; steht schon ein Leerzeichen da, kommt kein zweites.
  const middle = "Hallo @ra und mehr";
  const inMiddle = mentionTrigger(middle, 9);
  if (!inMiddle) throw new Error("keine Erwähnung");
  expect(insertMention(middle, inMiddle, 9, "rainer")).toEqual({
    text: "Hallo @rainer und mehr",
    caret: 14,
  });
  // Ohne Leerzeichen dahinter bekommt es eins.
  const glued = "Hallo @ra!";
  const gluedTrigger = mentionTrigger(glued, 9);
  if (!gluedTrigger) throw new Error("keine Erwähnung");
  expect(insertMention(glued, gluedTrigger, 9, "rainer").text).toBe("Hallo @rainer !");
});

// Die @-Vorschläge fragen `GET /users` mit dem Projekt des Assets (ADR 0016, #184): Sonst schlügen sie Menschen aus
// anderen gemeinsamen Projekten vor, die das Asset nicht sehen, und die Erwähnung ginge ins Leere.

test("userSuggestionsQuery: das Projekt steht im Schlüssel, ein anderes Projekt ist ein anderer Eintrag", () => {
  expect(userSuggestionsQuery("an", "space-boys").queryKey).toEqual(["users", "space-boys", "an"]);
  expect(userSuggestionsQuery("an", "moon-base").queryKey).not.toEqual(
    userSuggestionsQuery("an", "space-boys").queryKey,
  );
  expect(userSuggestionsQuery("an").queryKey).toEqual(["users", "", "an"]);
});

const SPACE = project("space-boys", { name: "Space Boys" });
const ANNA = { id: "u3", handle: "anna", name: "Anna Schmidt", kind: "human" } as const;
const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;

/**
 * Tippt `@<prefix>` in das Feld `name` und wartet auf die Anfrage der Vorschläge zu diesem Präfix; gibt die
 * `project`-Parameter aller Anfragen der Vorschläge seitdem zurück. Jeder Editor bekommt ein eigenes Präfix: Ein schon
 * geladenes läge im Cache und fragte nicht neu.
 */
async function suggest(calls: Call[], name: string | RegExp, prefix: string) {
  calls.length = 0;
  const field = await screen.findByRole("combobox", { name });
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: `@${prefix}` } });
  // Nur die Anfragen der Vorschläge; die Agenten der Seitenleiste fragen ohne Projekt nach den ersten 100.
  const requests = () =>
    calls.filter((c) => c.route === "GET /users" && c.query.get("limit") !== "100");
  await waitFor(() => expect(requests().some((c) => c.query.get("prefix") === prefix)).toBe(true));
  await screen.findByRole("option", { name: /Anna Schmidt/ });
  return [...new Set(requests().map((c) => c.query.get("project")))];
}

test("Kommentar, Antwort und Ändern am Asset fragen die Vorschläge mit dem Projekt des Assets", async () => {
  const hull = hit("space-boys", "Hull", { currentVersion: 1, openComments: 1 });
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [hull],
    versions: { [hull.id]: [version(hull.id, 1)] },
    comments: [comment(hull.id, "c1", { version: 1, author: RAINER, body: "Mein Kommentar" })],
    users: [ANNA, RAINER],
  });
  renderApp("/p/space-boys/a/hull");
  const panel = within(await screen.findByRole("region", { name: "Comments" }));
  await panel.findByText("Mein Kommentar");
  // Jedes Mal neu gesucht: Der Thread baut sich beim Öffnen eines Editors neu auf.
  const item = () => within(panel.getByText("Mein Kommentar").closest("li") as HTMLElement);

  fireEvent.click(panel.getByRole("button", { name: /Write a comment/ }));
  expect(await suggest(calls, "New comment", "a")).toEqual(["space-boys"]);
  fireEvent.click(item().getByRole("button", { name: "Reply" }));
  expect(await suggest(calls, "Reply", "an")).toEqual(["space-boys"]);
  fireEvent.click(item().getByRole("button", { name: "Edit" }));
  expect(await suggest(calls, "Edit comment", "ann")).toEqual(["space-boys"]);
});

test("der Editor im Eingang fragt die Vorschläge mit dem Projekt des Eintrags", async () => {
  const entry = inboxEntry("space-boys", "Anker");
  const anker = hit("space-boys", "Anker", { currentVersion: 1, status: "review" });
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [anker],
    versions: { [anker.id]: [version(anker.id, 1, { status: "review" })] },
    comments: [],
    users: [ANNA, RAINER],
    inbox: { me: [entry], agents: [] },
  });
  renderApp("/?entry=space-boys%2Fanker");
  await screen.findByRole("heading", { name: "Anker", level: 2 });
  await screen.findByRole("group", { name: "Decision" });
  fireEvent.keyDown(document.body, { key: "c" });
  expect(await suggest(calls, "New comment", "an")).toEqual(["space-boys"]);
});

test("der Editor eines Punkts im Finale fragt die Vorschläge mit dem Projekt des Sets", async () => {
  // Der Rahmen jeder Bühne hat in jsdom keine Größe; hier misst er 800 × 600 (wie in `finale.test.tsx`).
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  Element.prototype.setPointerCapture = vi.fn();
  try {
    const set = hit("space-boys", "Schiff", {
      id: "set1",
      kind: "candidate_set",
      currentVersion: 2,
    });
    const image = { auto: { image: { width: 4000, height: 3000 } } };
    const calls = fakeServer({
      loggedIn: true,
      projects: [SPACE],
      assets: [set],
      versions: {
        set1: [1, 2].map((n) => candidate("set1", n, { metadata: image, mark: "favorite" })),
      },
      users: [ANNA, RAINER],
    });
    renderApp("/p/space-boys/sets/schiff/finale?c=1,2");
    await screen.findByRole("heading", { name: "Finale", level: 1 });
    await waitFor(() => expect(screen.queryAllByRole("application")).toHaveLength(2));
    const card = within(screen.getByRole("article", { name: "Candidate 1" }));
    fireEvent.click(card.getByRole("radio", { name: "Best" }));
    fireEvent.keyDown(document.body, { key: "p" });
    const stage = screen.getByRole("application", { name: "Image view: Candidate 1" });
    fireEvent.keyDown(stage, { key: "Enter" });
    expect(await suggest(calls, /^Text of point/, "an")).toEqual(["space-boys"]);
  } finally {
    Reflect.deleteProperty(Element.prototype, "setPointerCapture");
  }
});
