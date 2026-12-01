import { mentionedHandles } from "@kiste/core/mentions";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { userSuggestionsQuery } from "@/api";
import MarkdownView from "@/components/asset-detail/markdown-view";
import { MENTION_CASES } from "../../../packages/core/test/mention-cases.ts";
import { insertMention, mentionTrigger } from "./lib/mentions";
import { type Call, comment, fakeServer, hit, project, renderApp, version } from "./test-utils";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Which spots are mentions is tested by `@kiste/core/mentions` (`mentions.test.ts`); here, that the web UI picks the same
// ones.
test.each(MENTION_CASES)("highlights the same mentions as the server: %j", (body) => {
  const { container } = render(<MarkdownView compact text={body} />);
  const marked = [...container.querySelectorAll(".mention")].map((el) =>
    (el.textContent ?? "").slice(1).toLowerCase(),
  );
  expect([...new Set(marked)]).toEqual(mentionedHandles(body));
});

test("autocomplete comes from the same parser: not in code or addresses", () => {
  expect(mentionTrigger("Hello @al", 9)).toEqual({ start: 6, prefix: "al" });
  expect(mentionTrigger("`@al`", 4)).toBeNull();
  expect(mentionTrigger("https://example.com/@al", 23)).toBeNull();
});

test("inserting replaces @prefix with @handle and a space; the caret sits after it", () => {
  const text = "Hello @al";
  const trigger = mentionTrigger(text, 9);
  if (!trigger) throw new Error("no mention");
  expect(insertMention(text, trigger, 9, "alex")).toEqual({
    text: "Hello @alex ",
    caret: 12,
  });
  // In the middle of the text: what follows stays; if a space is already there, no second one is added.
  const middle = "Hello @al and more";
  const inMiddle = mentionTrigger(middle, 9);
  if (!inMiddle) throw new Error("no mention");
  expect(insertMention(middle, inMiddle, 9, "alex")).toEqual({
    text: "Hello @alex and more",
    caret: 12,
  });
  // Without a space after it, one is added.
  const glued = "Hello @al!";
  const gluedTrigger = mentionTrigger(glued, 9);
  if (!gluedTrigger) throw new Error("no mention");
  expect(insertMention(glued, gluedTrigger, 9, "alex").text).toBe("Hello @alex !");
});

// The @ suggestions query `GET /users` with the asset's project (ADR 0016): otherwise they would suggest people from
// other shared projects who cannot see the asset, and the mention would go nowhere.

test("userSuggestionsQuery: the project is part of the key, another project is another entry", () => {
  expect(userSuggestionsQuery("an", "moonbase").queryKey).toEqual(["users", "moonbase", "an"]);
  expect(userSuggestionsQuery("an", "mars-base").queryKey).not.toEqual(
    userSuggestionsQuery("an", "moonbase").queryKey,
  );
  expect(userSuggestionsQuery("an").queryKey).toEqual(["users", "", "an"]);
});

const SPACE = project("moonbase", { name: "Moonbase" });
const ANNA = { id: "u3", handle: "anna", name: "Anna Smith", kind: "human" } as const;
const ALEX = { id: "u1", handle: "alex", name: "Alex", kind: "human" } as const;

/**
 * Types `@<prefix>` into the field `name` and waits for the suggestion request for that prefix; returns the
 * `project` parameters of all suggestion requests since then. Each editor gets its own prefix: one already
 * loaded would be cached and not requested again.
 */
async function suggest(calls: Call[], name: string | RegExp, prefix: string) {
  calls.length = 0;
  const field = await screen.findByRole("combobox", { name });
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: `@${prefix}` } });
  // Only the suggestion requests; the sidebar's agents ask for the first 100 without a project.
  const requests = () =>
    calls.filter((c) => c.route === "GET /users" && c.query.get("limit") !== "100");
  await waitFor(() => expect(requests().some((c) => c.query.get("prefix") === prefix)).toBe(true));
  await screen.findByRole("option", { name: /Anna Smith/ });
  return [...new Set(requests().map((c) => c.query.get("project")))];
}

test("comment, reply and edit on the asset query suggestions with the asset's project", async () => {
  const hull = hit("moonbase", "Hull", { currentVersion: 1, openComments: 1 });
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [hull],
    versions: { [hull.id]: [version(hull.id, 1)] },
    comments: [comment(hull.id, "c1", { version: 1, author: ALEX, body: "My comment" })],
    users: [ANNA, ALEX],
  });
  renderApp("/p/moonbase/a/hull");
  const panel = within(await screen.findByRole("region", { name: "Comments" }));
  await panel.findByText("My comment");
  // Looked up fresh each time: the thread re-renders when an editor opens.
  const item = () => within(panel.getByText("My comment").closest("li") as HTMLElement);

  fireEvent.click(panel.getByRole("button", { name: /Write a comment/ }));
  expect(await suggest(calls, "New comment", "a")).toEqual(["moonbase"]);
  fireEvent.click(item().getByRole("button", { name: "Reply" }));
  expect(await suggest(calls, "Reply", "an")).toEqual(["moonbase"]);
  fireEvent.click(item().getByRole("button", { name: "Edit" }));
  expect(await suggest(calls, "Edit comment", "ann")).toEqual(["moonbase"]);
});
