import { COMMENT_MAX_LENGTH, COMMENTS_MAX_PAGE_SIZE } from "@kiste/core";
import type { UserRef } from "@quirkfish/kiste-api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { COMMENT_COUNTER_FROM } from "@/components/comments/comment-editor";
import { asRole } from "./test-roles";
import {
  type Call,
  CONFLICT_MESSAGE,
  comment,
  type FakeState,
  fakeServer,
  hit,
  project,
  refetchOnce,
  renderApp,
  version,
} from "./test-utils";

const SPACE = project("moonbase", { name: "Moonbase" });
const HULL = hit("moonbase", "Hull", { currentVersion: 2, openComments: 2 });
const V1 = version(HULL.id, 1, { note: "first sketch" });
const V2 = version(HULL.id, 2, { note: "with texture" });

const ROBIN = { id: "u1", handle: "robin", name: "Robin", kind: "human" } as const;
const ANNA = { id: "u3", handle: "anna", name: "Anna Smith", kind: "human" } as const;
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;
const USERS: UserRef[] = [ANNA, COMFY, ROBIN];

const BODY_1 = "The hull is **too dark**, @robin please check.";
// Version 1: an open thread with an agent's reply, plus a resolved one that version 2 fixes.
const C1 = comment(HULL.id, "c1", {
  version: 1,
  author: ANNA,
  body: BODY_1,
  mentions: ["robin"],
  createdAt: "2026-01-03T10:00:00.000Z",
});
const C2 = comment(HULL.id, "c2", {
  version: 1,
  parentId: "c1",
  author: COMFY,
  body: "Re-rendered, more light.",
  createdAt: "2026-01-03T11:00:00.000Z",
});
const C5 = comment(HULL.id, "c5", {
  version: 1,
  author: ANNA,
  body: "Logo missing",
  state: "resolved",
  resolvedBy: null,
  resolvedAt: "2026-01-04T09:00:00.000Z",
  resolvedInVersion: 2,
  createdAt: "2026-01-03T12:00:00.000Z",
});
// Version 2: an own open comment and a resolved one by the admin token.
const C3 = comment(HULL.id, "c3", {
  version: 2,
  author: ROBIN,
  body: "Texture looks good.",
  createdAt: "2026-01-04T10:00:00.000Z",
});
const C4 = comment(HULL.id, "c4", {
  version: 2,
  author: null,
  body: "Left edge frayed",
  state: "resolved",
  resolvedBy: ANNA,
  resolvedAt: "2026-01-04T11:00:00.000Z",
  createdAt: "2026-01-04T10:30:00.000Z",
});
const COMMENTS = [C1, C2, C5, C3, C4];

afterEach(cleanup);

const server = (extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL],
    versions: { [HULL.id]: [V1, V2] },
    comments: COMMENTS,
    users: USERS,
    ...extra,
  });

const main = async () => within(await screen.findByRole("main"));
/** Opens the detail page and waits until the “Comments” panel has loaded. */
async function open(path = "/p/moonbase/a/hull", extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(path);
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  const comments = within(await page.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status", { name: "Loading …" })).toBeNull());
  return { calls, router, page, comments };
}
/** The thread containing this text (or element), also that of a reply. */
function thread(text: string | RegExp | HTMLElement) {
  const element = text instanceof HTMLElement ? text : screen.getByText(text);
  const item = element.closest("li");
  const root =
    item?.parentElement?.getAttribute("aria-label") === "Replies"
      ? item.parentElement.closest("li")
      : item;
  return within(root as HTMLElement);
}
const calls = (all: Call[], route: string) => all.filter((c) => c.route === route);
const field = (name = "New comment") =>
  screen.getByRole("textbox", { name }) as HTMLTextAreaElement;
const write = (value: string, name?: string) =>
  fireEvent.change(field(name), { target: { value } });
const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
/** The Delete button of the confirmation (next to it are the comments' own “Delete” buttons). */
const confirmDelete = (t: ReturnType<typeof within>) =>
  within(t.getByText(/Delete this comment/).parentElement as HTMLElement).getByRole("button", {
    name: "Delete",
  });
const asset = `/assets/${HULL.id}/comments`;
const writeButton = (comments: ReturnType<typeof within>) =>
  comments.getByRole("button", { name: /Write a comment/ });

// The file's first test loads the route chunks cold; on a slow CI runner (all files in parallel) that takes several
// seconds. Hence a generous timeout; the default 5 s stay for all the others.
test("shows the threads of the displayed version; resolved ones are collapsed, other versions only a notice", async () => {
  const { comments } = await open();

  const openList = comments.getByRole("list", { name: "Open threads and status changes" });
  expect(within(openList).getAllByRole("listitem")).toHaveLength(1);
  expect(await comments.findByText("Texture looks good.")).toBeTruthy();
  // Author with kind (for screen readers), time and version reference.
  const mine = thread("Texture looks good.");
  expect(mine.getByText("Robin")).toBeTruthy();
  expect(mine.getByText("(Person)")).toBeTruthy();
  expect(mine.getByText("Version 2")).toBeTruthy();
  expect(mine.getByText(/2026/).tagName).toBe("TIME");
  // Version 1's threads are not shown, but the notice about them is.
  expect(comments.queryByText(/Rumpf/)).toBeNull();
  expect(comments.getByText("1 open thread on other versions.")).toBeTruthy();

  // Resolved threads stay collapsed until expanded.
  const toggle = comments.getByRole("button", { name: "1 resolved thread" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(comments.queryByText("Left edge frayed")).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const resolved = thread(await comments.findByText("Left edge frayed"));
  // Without a user the comment came from the admin token; Anna resolved it.
  expect(resolved.getAllByText("Admin token")).toHaveLength(1);
  expect(resolved.getByText("Resolved by")).toBeTruthy();
  expect(resolved.getByText("Anna Smith")).toBeTruthy();
  expect(resolved.getByRole("button", { name: "Reopen" })).toBeTruthy();
  expect(resolved.queryByRole("button", { name: "Reply" })).toBeNull();
  fireEvent.click(toggle);
  expect(comments.queryByText("Left edge frayed")).toBeNull();
}, 30_000);

test("version 1 via the URL: thread with reply, human and agent, mention as text", async () => {
  const { comments } = await open("/p/moonbase/a/hull?v=1");

  const t = thread(await comments.findByText("too dark"));
  expect(t.getByText("too dark").tagName).toBe("STRONG");
  // The human with name (handle in the title), the agent with its kind.
  expect(t.getByText("Anna Smith").parentElement?.getAttribute("title")).toBe("@anna");
  expect(t.getByText("Anna Smith").nextElementSibling?.textContent).toBe("(Person)");
  const replies = t.getByRole("list", { name: "Replies" });
  expect(within(replies).getByText("ComfyUI Bot")).toBeTruthy();
  expect(within(replies).getByText("(Agent)")).toBeTruthy();
  expect(within(replies).getByText("ComfyUI Bot").parentElement?.getAttribute("title")).toBe(
    "@comfy-bot",
  );
  // @robin is highlighted but neither a link nor an input.
  const mention = t.getByText("@robin");
  expect(mention.tagName).toBe("SPAN");
  expect(mention.className).toContain("mention");
  expect(mention.closest("a")).toBeNull();
  // The displayed version is text, the fixing version 2 is a link to it.
  expect(t.getByText("Version 1").closest("a")).toBeNull();
  fireEvent.click(comments.getByRole("button", { name: "1 resolved thread" }));
  const done = thread(await comments.findByText("Logo missing"));
  expect(done.getByText("fixed in")).toBeTruthy();
  expect(done.getByRole("link", { name: "Version 2" }).getAttribute("href")).toBe(
    // The link stays in the comments (tab, ADR 0029).
    "/p/moonbase/a/hull?v=2&tab=comments",
  );
  expect(done.getByText("Admin token")).toBeTruthy(); // resolved without a user
});

test("“All versions” shows the threads of all versions with a link to each version", async () => {
  const { comments } = await open();
  await comments.findByText("Texture looks good.");

  fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
  const old = thread(await comments.findByText("too dark"));
  expect(comments.getByText("Texture looks good.")).toBeTruthy();
  expect(old.getByRole("link", { name: "Version 1" }).getAttribute("href")).toBe(
    "/p/moonbase/a/hull?v=1&tab=comments",
  );
  expect(thread("Texture looks good.").getByText("Version 2").closest("a")).toBeNull();
  // The notice about other versions disappears; resolved threads of all versions are in the collapsible.
  expect(comments.queryByText(/other versions/)).toBeNull();
  expect(comments.getByRole("button", { name: "2 resolved threads" })).toBeTruthy();

  fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
  expect(comments.queryByText("too dark")).toBeNull();
});

test("without comments a notice shows; with the all-versions toggle a different one", async () => {
  const { comments } = await open("/p/moonbase/a/hull", { comments: [] });
  expect(await comments.findByText("No comments on version 2 yet.")).toBeTruthy();
  expect(comments.queryByRole("list", { name: "Open threads and status changes" })).toBeNull();
  fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
  expect(comments.getByText("No comments yet.")).toBeTruthy();
});

test("commenting: editor with focus, comment on the displayed version, closed afterwards", async () => {
  const { comments, calls: all } = await open();
  const before = calls(all, "GET /assets/by-ref").length;

  const button = writeButton(comments);
  expect(button.getAttribute("aria-keyshortcuts")).toBe("c");
  fireEvent.click(button);
  await waitFor(() => expect(document.activeElement).toBe(field()));
  expect(comments.getByText(/Comment on version 2\./)).toBeTruthy();
  expect(comments.queryByRole("button", { name: /Write a comment/ })).toBeNull();
  // Nothing can be sent while empty.
  const submit = comments.getByRole("button", { name: "Comment" }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  write("   ");
  expect(submit.disabled).toBe(true);

  write("  Nice edges.  ");
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);

  const added = thread(await comments.findByText("Nice edges.", { selector: "p" }));
  expect(calls(all, `POST ${asset}`).map((c) => c.body)).toEqual([
    { body: "Nice edges.", version: 2 },
  ]);
  expect(added.getByText("Robin")).toBeTruthy();
  // The editor is closed, focus returns to the button.
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull());
  expect(document.activeElement).toBe(writeButton(comments));
  // Comments and asset (counter for the list) are reloaded.
  expect(calls(all, `GET ${asset}`).length).toBeGreaterThanOrEqual(2);
  expect(calls(all, "GET /assets/by-ref").length).toBeGreaterThan(before);
});

test("Cancel discards the draft and returns focus; an error keeps the text", async () => {
  const { comments } = await open("/p/moonbase/a/hull", {
    failing: [`POST ${asset}`],
  });

  fireEvent.click(writeButton(comments));
  write("Entwurf");
  fireEvent.click(comments.getByRole("button", { name: "Comment" }));
  // The server answers 500: message in the form, the text stays.
  expect((await comments.findByRole("alert")).textContent).toBe("Internal server error");
  expect(field().value).toBe("Entwurf");
  expect((comments.getByRole("button", { name: "Comment" }) as HTMLButtonElement).disabled).toBe(
    false,
  );

  fireEvent.click(comments.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
  expect(document.activeElement).toBe(writeButton(comments));
  // A new editor starts empty and without the old message.
  fireEvent.click(writeButton(comments));
  expect(field().value).toBe("");
  expect(comments.queryByRole("alert")).toBeNull();
});

test("replying: reply to the root comment, without its own version", async () => {
  const { comments, calls: all } = await open();
  await comments.findByText("Texture looks good.");

  const t = thread("Texture looks good.");
  fireEvent.click(t.getByRole("button", { name: "Reply" }));
  await waitFor(() => expect(document.activeElement).toBe(field("Reply")));
  write("Danke!", "Reply");
  fireEvent.click(t.getByRole("button", { name: "Reply" }));

  const replies = within(await t.findByRole("list", { name: "Replies" }));
  expect(replies.getByText("Danke!")).toBeTruthy();
  expect(calls(all, `POST ${asset}`).map((c) => c.body)).toEqual([
    { body: "Danke!", parentId: "c3" },
  ]);
  expect(replies.getByText("Robin")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull());
  expect(document.activeElement).toBe(t.getByRole("button", { name: "Reply" }));
});

test("editing own comments: change, “edited” mark, Cancel and Esc", async () => {
  const { comments, calls: all } = await open("/p/moonbase/a/hull", asRole("editor", "moonbase"));
  const t = thread(await comments.findByText("Texture looks good."));

  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  await waitFor(() => expect(document.activeElement).toBe(field("Edit comment")));
  expect(field("Edit comment").value).toBe("Texture looks good.");
  expect(field("Edit comment").selectionStart).toBe("Texture looks good.".length);
  // Unchanged, Esc closes; with a change it does not (the draft would otherwise be lost without asking).
  press(field("Edit comment"), { key: "Escape" });
  expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(t.getByRole("button", { name: "Edit" })));

  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  write("Texture looks very good.", "Edit comment");
  press(field("Edit comment"), { key: "Escape" });
  expect(field("Edit comment").value).toBe("Texture looks very good.");
  fireEvent.click(t.getByRole("button", { name: "Cancel" }));
  expect(t.getByText("Texture looks good.")).toBeTruthy();
  expect(calls(all, "PATCH /comments/c3")).toHaveLength(0);

  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  write("Texture looks very good.", "Edit comment");
  fireEvent.click(t.getByRole("button", { name: "Save" }));
  expect(await t.findByText("Texture looks very good.", { selector: "p" })).toBeTruthy();
  expect(calls(all, "PATCH /comments/c3").map((c) => c.body)).toEqual([
    { body: "Texture looks very good." },
  ]);
  expect(t.getByText("edited")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(t.getByRole("button", { name: "Edit" })));
});

test("saving without a change sends nothing to the server (also with a trailing line break)", async () => {
  const mine = comment(HULL.id, "c6", { version: 2, author: ROBIN, body: "Just one sentence.\n" });
  const { comments, calls: all } = await open("/p/moonbase/a/hull", { comments: [mine] });
  const t = thread(await comments.findByText("Just one sentence."));

  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  fireEvent.click(t.getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
  expect(calls(all, "PATCH /comments/c6")).toHaveLength(0);
  expect(t.queryByText("edited")).toBeNull();
});

test("only admins change others' comments; everyone may resolve and reply", async () => {
  const { comments } = await open("/p/moonbase/a/hull?v=1", asRole("editor", "moonbase"));
  const foreign = thread(await comments.findByText("too dark"));
  expect(foreign.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(foreign.queryByRole("button", { name: "Delete" })).toBeNull();
  expect(foreign.getByRole("button", { name: "Reply" })).toBeTruthy();
  expect(foreign.getByRole("button", { name: "Resolve" })).toBeTruthy();
  cleanup();

  const admin = await open("/p/moonbase/a/hull?v=1");
  const t = thread(await admin.comments.findByText("too dark"));
  // The admin changes both comments of the thread: root and reply.
  expect(t.getAllByRole("button", { name: "Edit" })).toHaveLength(2);
  expect(t.getAllByRole("button", { name: "Delete" })).toHaveLength(2);
});

test("“edited by”: edits by others with a name, own and authorless edits only “edited”, unedited nothing", async () => {
  const EDITED = "2026-01-05T09:00:00.000Z";
  const items = [
    comment(HULL.id, "e1", {
      version: 2,
      author: ANNA,
      body: "Moderated",
      editedAt: EDITED,
      editedBy: ROBIN,
      createdAt: "2026-01-04T10:00:00.000Z",
    }),
    comment(HULL.id, "e2", {
      version: 2,
      author: ANNA,
      body: "Edited by herself",
      editedAt: EDITED,
      editedBy: ANNA,
      createdAt: "2026-01-04T10:10:00.000Z",
    }),
    comment(HULL.id, "e3", {
      version: 2,
      author: ANNA,
      body: "Edited without an author",
      editedAt: EDITED,
      editedBy: null,
      createdAt: "2026-01-04T10:20:00.000Z",
    }),
    comment(HULL.id, "e4", {
      version: 2,
      author: ANNA,
      body: "Unedited",
      createdAt: "2026-01-04T10:30:00.000Z",
    }),
    // A reply an admin changed: the same label.
    comment(HULL.id, "e5", {
      version: 2,
      parentId: "e4",
      author: COMFY,
      body: "Reply, moderated",
      editedAt: EDITED,
      editedBy: ROBIN,
      createdAt: "2026-01-04T10:40:00.000Z",
    }),
  ];
  const { comments } = await open("/p/moonbase/a/hull", { comments: items });
  const meta = (text: string) =>
    within(
      (comments.getByText(text).closest("div.grid") as HTMLElement).querySelector(
        "p",
      ) as HTMLElement,
    );
  await comments.findByText("Moderated");
  const moderated = meta("Moderated").getByText("edited by Robin");
  expect(moderated.getAttribute("title")).toMatch(/2026/);
  expect(meta("Edited by herself").getByText("edited")).toBeTruthy();
  expect(meta("Edited by herself").queryByText(/edited by/)).toBeNull();
  expect(meta("Edited without an author").getByText("edited")).toBeTruthy();
  expect(meta("Edited without an author").queryByText(/edited by/)).toBeNull();
  expect(meta("Unedited").queryByText(/edited/)).toBeNull();
  expect(meta("Reply, moderated").getByText("edited by Robin")).toBeTruthy();
  cleanup();

  // German strings from de.json.
  await i18n.changeLanguage("de");
  try {
    server({ comments: items });
    renderApp("/p/moonbase/a/hull");
    const page = await main();
    const de = within(await page.findByRole("region", { name: "Kommentare" }));
    await de.findByText("Moderated");
    expect(de.getAllByText("bearbeitet von Robin")).toHaveLength(2);
    expect(de.getAllByText("bearbeitet")).toHaveLength(2);
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("when an admin edits someone else's comment, “edited by” with their name shows afterwards", async () => {
  const { comments } = await open("/p/moonbase/a/hull?v=1");
  const t = thread(await comments.findByText("too dark"));
  fireEvent.click(t.getAllByRole("button", { name: "Edit" })[0] as HTMLElement);
  write("The hull is a bit dark.", "Edit comment");
  fireEvent.click(t.getByRole("button", { name: "Save" }));
  expect(await t.findByText("edited by Robin")).toBeTruthy();
});

test("deleting asks first; Cancel keeps the comment, confirming deletes it with its replies", async () => {
  const { comments, calls: all } = await open("/p/moonbase/a/hull?v=1");
  const t = thread(await comments.findByText("too dark"));

  fireEvent.click(t.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
  // On opening, focus is on “Cancel”, and the question names the replies that go with it.
  expect(t.getByText("Delete this comment with 1 reply?")).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(t.getByRole("button", { name: "Cancel" })),
  );
  fireEvent.click(t.getByRole("button", { name: "Cancel" }));
  expect(t.queryByText(/Delete this comment/)).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(t.getAllByRole("button", { name: "Delete" })[0]),
  );
  expect(calls(all, "DELETE /comments/c1")).toHaveLength(0);

  fireEvent.click(t.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
  fireEvent.click(confirmDelete(t));
  await waitFor(() => expect(comments.queryByText("too dark")).toBeNull());
  expect(calls(all, "DELETE /comments/c1")).toHaveLength(1);
  expect(comments.queryByText("Re-rendered, more light.")).toBeNull();
  // The deleted thread takes focus with it; it moves to the new-comment button.
  await waitFor(() => expect(document.activeElement).toBe(writeButton(comments)));
});

test("deleting with replies from others: 409 from the server, the translated message shows in the thread, the comment stays", async () => {
  const own = comment(HULL.id, "c6", { version: 2, author: ROBIN, body: "My root comment" });
  const reply = comment(HULL.id, "c7", {
    version: 2,
    parentId: "c6",
    author: ANNA,
    body: "Reply from Anna",
  });
  const { comments, calls: all } = await open("/p/moonbase/a/hull", {
    ...asRole("editor", "moonbase"),
    comments: [own, reply],
  });
  const t = thread(await comments.findByText("My root comment"));

  fireEvent.click(t.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
  fireEvent.click(confirmDelete(t));

  // Not the server's text and not the generic conflict text, but a specific one, in both languages (German from de.json).
  const alert = await t.findByRole("alert");
  expect(alert.textContent).toBe(
    "This comment has replies from others; only an admin can delete it.",
  );
  expect(alert.textContent).not.toBe(CONFLICT_MESSAGE);
  try {
    await act(() => i18n.changeLanguage("de"));
    expect(t.getByRole("alert").textContent).toBe(
      "Dieser Kommentar hat Antworten anderer; nur ein Admin kann ihn löschen.",
    );
  } finally {
    await act(() => i18n.changeLanguage("en"));
  }
  expect(calls(all, "DELETE /comments/c6")).toHaveLength(1);
  // Nothing is deleted, the confirmation is closed, and focus is back on “Delete”.
  expect(t.getByText("My root comment")).toBeTruthy();
  expect(t.getByText("Reply from Anna")).toBeTruthy();
  expect(t.queryByText(/Delete this comment/)).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(t.getAllByRole("button", { name: "Delete" })[0]),
  );
});

test("resolving without a later version takes one click; reopening brings the thread back", async () => {
  const { comments, calls: all } = await open();
  const t = thread(await comments.findByText("Texture looks good."));

  fireEvent.click(t.getByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(comments.queryByText("Texture looks good.")).toBeNull());
  expect(calls(all, "POST /comments/c3/resolve").map((c) => c.body)).toEqual([{}]);
  await waitFor(() => expect(document.activeElement).toBe(writeButton(comments)));
  expect(comments.queryByRole("list", { name: "Open threads and status changes" })).toBeNull();

  // Now under “resolved”, with who and when; reopening brings it back.
  fireEvent.click(comments.getByRole("button", { name: "2 resolved threads" }));
  const resolved = thread(await comments.findByText("Texture looks good."));
  expect(resolved.getByText("Resolved by")).toBeTruthy();
  fireEvent.click(resolved.getByRole("button", { name: "Reopen" }));
  await waitFor(() =>
    expect(
      within(comments.getByRole("list", { name: "Open threads and status changes" })).getByText(
        "Texture looks good.",
      ),
    ).toBeTruthy(),
  );
  expect(calls(all, "POST /comments/c3/reopen")).toHaveLength(1);
  expect(comments.getByRole("button", { name: "1 resolved thread" })).toBeTruthy();
});

test("resolving with later versions: optionally the version that fixes it", async () => {
  const { comments, calls: all } = await open("/p/moonbase/a/hull?v=1");
  const t = thread(await comments.findByText("too dark"));

  fireEvent.click(t.getAllByRole("button", { name: "Resolve" })[0] as HTMLElement);
  // There is a later version: first the choice, nothing sent yet.
  const select = t.getByLabelText("Fixed in") as HTMLSelectElement;
  expect([...select.options].map((o) => o.textContent)).toEqual(["Not specified", "Version 2"]);
  expect(calls(all, "POST /comments/c1/resolve")).toHaveLength(0);
  fireEvent.change(select, { target: { value: "2" } });
  fireEvent.click(t.getByRole("button", { name: "Resolve" }));

  await waitFor(() => expect(comments.queryByText("too dark")).toBeNull());
  expect(calls(all, "POST /comments/c1/resolve").map((c) => c.body)).toEqual([{ version: 2 }]);
  fireEvent.click(comments.getByRole("button", { name: "2 resolved threads" }));
  const resolved = thread(await comments.findByText("too dark"));
  expect(resolved.getByRole("link", { name: "Version 2" })).toBeTruthy();
  expect(resolved.getByText("Robin")).toBeTruthy(); // the fake resolves as the signed-in user
});

test("Resolve without a choice leaves the version open; Cancel closes the choice", async () => {
  const { comments, calls: all } = await open("/p/moonbase/a/hull?v=1");
  const t = thread(await comments.findByText("too dark"));

  fireEvent.click(t.getAllByRole("button", { name: "Resolve" })[0] as HTMLElement);
  fireEvent.click(t.getByRole("button", { name: "Cancel" }));
  expect(t.queryByLabelText("Fixed in")).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(t.getAllByRole("button", { name: "Resolve" })[0]),
  );

  fireEvent.click(t.getAllByRole("button", { name: "Resolve" })[0] as HTMLElement);
  fireEvent.click(t.getByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(comments.queryByText("too dark")).toBeNull());
  expect(calls(all, "POST /comments/c1/resolve").map((c) => c.body)).toEqual([{}]);
});

test("an error while resolving shows in the thread; the thread stays open", async () => {
  const { comments } = await open("/p/moonbase/a/hull", {
    failing: ["POST /comments/c3/resolve"],
  });
  const t = thread(await comments.findByText("Texture looks good."));
  fireEvent.click(t.getByRole("button", { name: "Resolve" }));
  expect((await t.findByRole("alert")).textContent).toBe("Internal server error");
  expect(t.getByRole("button", { name: "Resolve" })).toBeTruthy();
});

test("@ completion: arrows choose, Enter inserts, the cursor is placed after it", async () => {
  const { comments, calls: all } = await open();
  fireEvent.click(writeButton(comments));
  const input = field();

  // A native textbox (`role="combobox"` is not allowed on a textarea) with list autocomplete; the list is referenced only
  // while it is visible.
  expect(input.tagName).toBe("TEXTAREA");
  expect(input.getAttribute("role")).toBeNull();
  expect(input.getAttribute("aria-autocomplete")).toBe("list");
  expect(input.getAttribute("aria-controls")).toBeNull();
  expect(screen.queryByRole("listbox")).toBeNull();

  write("Hello @");
  const options = await screen.findAllByRole("option");
  expect(options.map((o) => o.textContent)).toEqual([
    "Anna Smith@anna(Person)",
    "ComfyUI Bot@comfy-bot(Agent)",
    "Robin@robin(Person)",
  ]);
  const listbox = document.getElementById(input.getAttribute("aria-controls") ?? "") as HTMLElement;
  expect(listbox.getAttribute("role")).toBe("listbox");
  expect(listbox.hidden).toBe(false);
  expect(screen.getByText("3 suggestions").getAttribute("role")).toBe("status");
  // The first option is preselected; `aria-activedescendant` points to the selected one.
  expect(options.map((o) => o.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
  expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);

  press(input, { key: "ArrowDown" });
  expect(options.map((o) => o.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
  expect(input.getAttribute("aria-activedescendant")).toBe(options[1]?.id);
  // Not every screen reader follows `aria-activedescendant` on a textbox: the live region names the selection too.
  expect(screen.getByText("ComfyUI Bot (@comfy-bot), 2 of 3").getAttribute("role")).toBe("status");
  press(input, { key: "ArrowUp" });
  press(input, { key: "ArrowUp" }); // at the start it wraps to the end
  expect(input.getAttribute("aria-activedescendant")).toBe(options[2]?.id);
  press(input, { key: "ArrowDown" }); // and from the end back to the start
  expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);

  expect(press(input, { key: "ArrowDown" })).toBe(false); // the arrows belong to the list, not the cursor
  expect(press(input, { key: "Enter" })).toBe(false);
  expect(input.value).toBe("Hello @comfy-bot ");
  await waitFor(() => expect(input.selectionStart).toBe("Hello @comfy-bot ".length));
  expect(input.getAttribute("aria-controls")).toBeNull();
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  expect(document.activeElement).toBe(input);
  expect(calls(all, "GET /users").length).toBeGreaterThan(0);
});

test("@ completion: typing narrows (handle or name), Tab inserts, Enter without a list makes a new line", async () => {
  const { comments } = await open();
  fireEvent.click(writeButton(comments));
  const input = field();

  write("See @ru");
  // Nothing matches: no list, and Enter stays with the text field.
  await waitFor(() => expect(input.getAttribute("aria-controls")).toBeNull());
  expect(press(input, { key: "Enter" })).toBe(true);

  write("See @comfyui");
  // “comfyui” is the start of the name, not of the handle (`comfy-bot`).
  expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
    "ComfyUI Bot@comfy-bot(Agent)",
  ]);
  press(input, { key: "Tab" });
  expect(input.value).toBe("See @comfy-bot ");

  // In the middle of the text: what follows the cursor stays.
  write("Hello @an and more");
  input.setSelectionRange(9, 9);
  fireEvent.select(input);
  await screen.findByRole("option", { name: /Anna Smith/ });
  press(input, { key: "Enter" });
  expect(input.value).toBe("Hello @anna and more");
  await waitFor(() => expect(input.selectionStart).toBe("Hello @anna ".length));
});

test("@ completion: Esc closes only the list; click inserts; an email address triggers nothing", async () => {
  const { comments } = await open();
  fireEvent.click(writeButton(comments));
  const input = field();

  write("@r");
  await screen.findByRole("option", { name: /Robin/ });
  expect(press(input, { key: "Escape" })).toBe(false);
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  // The editor stays, so does the text, and the same mention does not reopen the list …
  expect(field().value).toBe("@r");
  write("@ra");
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  // … a new one does.
  write("@ra @a");
  const option = await screen.findByRole("option", { name: /Anna Smith/ });
  // A click selects without the field losing focus.
  expect(fireEvent.mouseDown(option)).toBe(false);
  fireEvent.click(option);
  expect(input.value).toBe("@ra @anna ");
  expect(document.activeElement).toBe(input);

  write("mail to a@b");
  expect(input.getAttribute("aria-controls")).toBeNull();
});

test("@ completion: requests follow typing with a delay, not every keystroke", async () => {
  const { comments, calls: all } = await open();
  fireEvent.click(writeButton(comments));

  for (const value of ["@c", "@co", "@com", "@comf"]) write(value);
  await waitFor(() =>
    expect(calls(all, "GET /users").some((c) => c.query.get("prefix") === "comf")).toBe(true),
  );
  const prefixes = calls(all, "GET /users").map((c) => c.query.get("prefix"));
  // The intermediate states (“c”, “co”, “com”) never reached the server.
  expect(prefixes.filter((p) => p && p !== "comf")).toEqual([]);
  expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
    "ComfyUI Bot@comfy-bot(Agent)",
  ]);
});

test("preview: Markdown with a highlighted mention, HTML as text; back to the text with focus", async () => {
  const { comments } = await open();
  fireEvent.click(writeButton(comments));
  const text = "Hello @robin, **bold** <script>window.__pwned = 1</script>";
  write(text);

  const toggle = comments.getByRole("button", { name: "Preview" });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
  const preview = within(await comments.findByRole("group", { name: "Comment preview" }));
  expect((await preview.findByText("@robin")).className).toContain("mention");
  expect(preview.getByText("bold").tagName).toBe("STRONG");
  expect(preview.getByText(/<script>window\.__pwned = 1<\/script>/)).toBeTruthy();
  expect(document.querySelector(".markdown script")).toBeNull();
  // Sending works from the preview too.
  expect((comments.getByRole("button", { name: "Comment" }) as HTMLButtonElement).disabled).toBe(
    false,
  );

  fireEvent.click(toggle);
  await waitFor(() => expect(document.activeElement).toBe(field()));
  expect(field().value).toBe(text);

  // Empty, there is nothing to show.
  write("");
  fireEvent.click(toggle);
  expect(await comments.findByText("Nothing to preview")).toBeTruthy();
});

test("@ completion: Ctrl+Enter with the list open sends the text instead of inserting a suggestion", async () => {
  const { comments, calls: all } = await open();
  fireEvent.click(writeButton(comments));
  write("Ask @an");
  await screen.findByRole("option", { name: /Anna Smith/ });
  expect(press(field(), { key: "Enter", ctrlKey: true })).toBe(false);
  await comments.findByText("Ask @an", { selector: "p" });
  expect(calls(all, `POST ${asset}`)).toHaveLength(1);
});

test("@ completion: if the suggestions cannot be loaded, the field says so instead of showing nothing", async () => {
  const { comments } = await open("/p/moonbase/a/hull", { failing: ["GET /users"] });
  fireEvent.click(writeButton(comments));
  write("Hello @an");
  // After the one retry of a server error.
  await screen.findByText(
    "Suggestions could not be loaded.",
    { selector: "p[aria-hidden]" },
    { timeout: 3000 },
  );
  expect(
    screen.getByText("Suggestions could not be loaded.", { selector: "[role=status]" }),
  ).toBeTruthy();
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  // Typing goes on; Enter stays a new line.
  expect(press(field(), { key: "Enter" })).toBe(true);
});

test("the comment field never cuts text: near the limit a counter, above it a message and no sending", async () => {
  const { comments, calls: all } = await open();
  fireEvent.click(writeButton(comments));
  write("x".repeat(COMMENT_COUNTER_FROM - 1));
  expect(comments.queryByText(/characters/)).toBeNull();
  expect(field().hasAttribute("maxlength")).toBe(false);

  write("x".repeat(COMMENT_MAX_LENGTH));
  const counter = comments.getByText("20,000 of 20,000 characters");
  expect(field().getAttribute("aria-describedby")?.split(" ")).toContain(counter.id);
  expect(field().getAttribute("aria-invalid")).toBeNull();

  // Pasting more keeps everything and says by how much it is too long.
  write("x".repeat(COMMENT_MAX_LENGTH + 3));
  expect(field().value).toHaveLength(COMMENT_MAX_LENGTH + 3);
  expect(
    comments.getByText("3 characters too many: a comment has at most 20,000 characters."),
  ).toBeTruthy();
  expect(field().getAttribute("aria-invalid")).toBe("true");
  const send = comments.getByRole("button", { name: "Comment" }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  press(field(), { key: "Enter", ctrlKey: true });
  expect(calls(all, `POST ${asset}`)).toHaveLength(0);
});

test("the shortcut key in the “Write a comment” button is not part of its name", async () => {
  const { comments } = await open();
  const button = writeButton(comments);
  expect(button.getAttribute("aria-keyshortcuts")).toBe("c");
  expect(button.querySelector("kbd")?.getAttribute("aria-hidden")).toBe("true");
});

test("Ctrl+Enter sends the comment", async () => {
  const { comments, calls: all } = await open();
  fireEvent.click(writeButton(comments));
  write("By keyboard");
  press(field(), { key: "Enter", ctrlKey: true });
  await comments.findByText("By keyboard", { selector: "p" });
  expect(calls(all, `POST ${asset}`)).toHaveLength(1);
});

const EVIL = `# Title

<script>window.__pwned = 1</script>

<img src="x" onerror="window.__pwned = 2"> <iframe src="https://evil.example"></iframe>

[a](javascript:window.__pwned=3) [b](https://example.com/docs) ![Pixel](https://tracker.example/pixel.png)

<a href="javascript:window.__pwned=4" onclick="window.__pwned=5">html link</a> @robin`;

test("Markdown with HTML executes nothing: no script, no image, no handler, only safe links", async () => {
  const evil = comment(HULL.id, "c8", {
    version: 2,
    author: ANNA,
    body: EVIL,
    mentions: ["robin"],
  });
  const { comments } = await open("/p/moonbase/a/hull", { comments: [evil] });
  const t = thread(await comments.findByText(/<script>window\.__pwned = 1<\/script>/));

  const region = screen.getByRole("region", { name: "Comments" });
  expect(region.querySelector("script, img, iframe, object, embed, style, form")).toBeNull();
  expect(region.querySelector("[onerror], [onclick], [onload]")).toBeNull();
  expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  // The HTML shows as text, and the heading does not structure the page (only the asset title is an h1).
  expect(t.getByText(/<img src="x" onerror="window\.__pwned = 2">/)).toBeTruthy();
  expect(t.getByText("Title").tagName).toBe("P");
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  // Links: only https with rel/target; `javascript:` stays text, an image appears as a link without loading.
  expect(t.queryByRole("link", { name: "a" })).toBeNull();
  const link = t.getByRole("link", { name: "b" });
  expect(link.getAttribute("href")).toBe("https://example.com/docs");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
  expect(t.getByRole("link", { name: "Pixel" }).getAttribute("href")).toBe(
    "https://tracker.example/pixel.png",
  );
  expect(t.getByText("@robin").className).toContain("mention");
});

test("mentions: only the handles the server recognized are highlighted", async () => {
  const mixed = comment(HULL.id, "c9", {
    version: 2,
    author: ANNA,
    body: "@robin and @nobody, `@robin` in code",
    mentions: ["robin"],
  });
  const { comments } = await open("/p/moonbase/a/hull", { comments: [mixed] });
  const t = thread(await comments.findByText(/and @nobody/));
  const marked = [...document.querySelectorAll(".mention")].map((el) => el.textContent);
  expect(marked).toEqual(["@robin"]);
  expect(t.getByText("@robin", { selector: "code" })).toBeTruthy();
});

test("shortcut c opens the editor without typing a c; a second c brings focus back", async () => {
  const { comments } = await open();
  await comments.findByText("Texture looks good.");

  expect(press(document.body, { key: "c" })).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(field()));
  expect(field().value).toBe("");
  // Focus is elsewhere (a button): c brings it back into the already open editor.
  comments.getAllByRole("button", { name: "Reply" })[0]?.focus();
  press(document.body, { key: "c" });
  expect(document.activeElement).toBe(field());
  expect(screen.getAllByRole("textbox", { name: "New comment" })).toHaveLength(1);
  // Esc in the empty editor closes it and returns focus.
  press(field(), { key: "Escape" });
  expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(writeButton(comments)));
});

test("in input fields, the tag field and the viewer stage, c opens nothing", async () => {
  const { page, comments } = await open();
  await comments.findByText("Texture looks good.");

  press(page.getByLabelText("Add tag"), { key: "c" });
  // The image viewer's stage handles keys itself.
  press(await page.findByRole("application", { name: "Image view: Hull" }), { key: "c" });
  expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();

  // Counter-check: from the page, c opens the editor; in its field nothing further happens.
  press(document.body, { key: "c" });
  const draft = field();
  write("cc");
  press(draft, { key: "c" });
  expect(draft.value).toBe("cc");
  expect(screen.getAllByRole("textbox", { name: "New comment" })).toHaveLength(1);
});

test("? shows this page's shortcuts", async () => {
  const { page, comments } = await open();
  await comments.findByText("Texture looks good.");

  press(page.getByLabelText("Add tag"), { key: "?", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();

  press(document.body, { key: "?", shiftKey: true });
  const dialog = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(dialog.getByText("Write a comment")).toBeTruthy();
  expect(dialog.getByText("Show this overview")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // The hint in the panel explains how to get there.
  expect(comments.getByText("Show keyboard shortcuts")).toBeTruthy();
});

test("on pages without shortcuts ? does nothing", async () => {
  server();
  renderApp("/");
  await screen.findByRole("heading", { name: "Start", level: 1 });
  press(document.body, { key: "?", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("if loading the comments fails, the panel shows the error, the rest of the page stays", async () => {
  const all = server({ failing: [`GET ${asset}`] });
  renderApp("/p/moonbase/a/hull");
  const page = await main();
  const comments = within(await page.findByRole("region", { name: "Comments" }));

  const alert = await comments.findByRole("alert");
  expect(alert.textContent).toContain("Internal server error");
  expect(page.getByRole("region", { name: "Versions" })).toBeTruthy();
  expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeTruthy();
  // Writing still works; “Try again” asks once more.
  expect(writeButton(comments)).toBeTruthy();
  const before = calls(all, `GET ${asset}`).length;
  fireEvent.click(comments.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(calls(all, `GET ${asset}`).length).toBeGreaterThan(before));
}, 30_000);

test("many comments: the panel fetches all pages, including the thread on the last", async () => {
  const resolved = Array.from({ length: COMMENTS_MAX_PAGE_SIZE }, (_, i) =>
    comment(HULL.id, `r${i}`, { version: 2, state: "resolved", body: `Erledigt ${i}` }),
  );
  const last = comment(HULL.id, "last", { version: 2, body: "At the very end" });
  const { comments, calls: all } = await open("/p/moonbase/a/hull", {
    comments: [...resolved, last],
  });
  expect(await comments.findByText("At the very end")).toBeTruthy();
  expect(
    comments.getByRole("button", { name: `${COMMENTS_MAX_PAGE_SIZE} resolved threads` }),
  ).toBeTruthy();
  expect(calls(all, `GET ${asset}`).map((c) => c.query.get("cursor"))).toEqual([
    null,
    String(COMMENTS_MAX_PAGE_SIZE),
  ]);
});

/** Changes comments as if someone else did: directly on the fake server, bypassing the UI. */
async function elsewhere(method: string, path: string) {
  await fetch(new URL(`/api/v1${path}`, window.location.origin), {
    method,
    headers: { "Content-Type": "application/json" },
    body: method === "POST" ? "{}" : undefined,
  });
}

test("an edit draft survives resolving and reopening the thread", async () => {
  const { comments } = await open();
  const t = thread(await comments.findByText("Texture looks good."));
  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  write("Texture looks even better.", "Edit comment");

  // Resolving moves the thread to the “resolved” list: the draft goes along, and the list expands for it.
  fireEvent.click(t.getByRole("button", { name: "Resolve" }));
  await waitFor(() =>
    expect(comments.queryByRole("list", { name: "Open threads and status changes" })).toBeNull(),
  );
  expect(field("Edit comment").value).toBe("Texture looks even better.");
  expect(
    comments.getByRole("button", { name: "2 resolved threads" }).getAttribute("aria-expanded"),
  ).toBe("true");
  // “Resolve” had focus; it moves to the editor's button, not into nowhere.
  await waitFor(() => expect(document.activeElement).toBe(writeButton(comments)));

  fireEvent.click(thread(field("Edit comment")).getByRole("button", { name: "Reopen" }));
  await waitFor(() =>
    expect(comments.getByRole("list", { name: "Open threads and status changes" })).toBeTruthy(),
  );
  expect(field("Edit comment").value).toBe("Texture looks even better.");
  // Saving closes the editor and forgets the draft.
  fireEvent.click(thread(field("Edit comment")).getByRole("button", { name: "Save" }));
  expect(await comments.findByText("Texture looks even better.", { selector: "p" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
});

test("if someone else resolves the thread, the started reply and its focus stay", async () => {
  const { comments, router } = await open();
  const t = thread(await comments.findByText("Texture looks good."));
  fireEvent.click(t.getByRole("button", { name: "Reply" }));
  write("Half-finished reply", "Reply");
  await waitFor(() => expect(document.activeElement).toBe(field("Reply")));

  await elsewhere("POST", "/comments/c3/resolve");
  await refetchOnce(router.options.context.queryClient);

  // The thread is now under “resolved”; the list is open because it has a draft.
  await waitFor(() =>
    expect(comments.queryByRole("list", { name: "Open threads and status changes" })).toBeNull(),
  );
  expect(thread(field("Reply")).getByText("Resolved by")).toBeTruthy();
  expect(field("Reply").value).toBe("Half-finished reply");
  await waitFor(() => expect(document.activeElement).toBe(field("Reply")));
});

/** The toggle of the “resolved” list and whether it is open. */
const resolvedToggle = (comments: ReturnType<typeof within>, count: number) =>
  comments.getByRole("button", { name: `${count} resolved threads` });

test("after resolving with an open edit and saving, the toggle collapses the list again", async () => {
  const { comments } = await open();
  const t = thread(await comments.findByText("Texture looks good."));
  fireEvent.click(t.getByRole("button", { name: "Edit" }));
  write("Texture is fine.", "Edit comment");
  fireEvent.click(t.getByRole("button", { name: "Resolve" }));
  await waitFor(() =>
    expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("true"),
  );

  fireEvent.click(thread(field("Edit comment")).getByRole("button", { name: "Save" }));
  expect(await comments.findByText("Texture is fine.", { selector: "p" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull());

  fireEvent.click(resolvedToggle(comments, 2));
  expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("false");
  expect(comments.queryByText("Texture is fine.")).toBeNull();
  fireEvent.click(resolvedToggle(comments, 2));
  expect(await comments.findByText("Texture is fine.", { selector: "p" })).toBeTruthy();
});

test("if someone else resolves during a reply: after sending, the toggle collapses", async () => {
  const { comments, router } = await open();
  const t = thread(await comments.findByText("Texture looks good."));
  fireEvent.click(t.getByRole("button", { name: "Reply" }));
  write("Erledigt, danke", "Reply");
  await elsewhere("POST", "/comments/c3/resolve");
  await refetchOnce(router.options.context.queryClient);
  await waitFor(() =>
    expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("true"),
  );

  fireEvent.click(thread(field("Reply")).getByRole("button", { name: "Reply" }));
  expect(await comments.findByText("Erledigt, danke", { selector: "p" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull());
  fireEvent.click(resolvedToggle(comments, 2));
  expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("false");
  expect(comments.queryByText("Erledigt, danke")).toBeNull();
});

test("the “resolved” list can be collapsed with an open editor too; the draft stays", async () => {
  const { comments, router } = await open();
  const t = thread(await comments.findByText("Texture looks good."));
  fireEvent.click(t.getByRole("button", { name: "Reply" }));
  write("Not done yet", "Reply");
  await elsewhere("POST", "/comments/c3/resolve");
  await refetchOnce(router.options.context.queryClient);
  await waitFor(() =>
    expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("true"),
  );

  // Collapsed stays collapsed even if the list reloads; expanding shows the draft again.
  fireEvent.click(resolvedToggle(comments, 2));
  expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
  await refetchOnce(router.options.context.queryClient);
  expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(resolvedToggle(comments, 2));
  expect(field("Reply").value).toBe("Not done yet");
  // Cancel closes the editor; the list stays as the person set it.
  fireEvent.click(thread(field("Reply")).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
  fireEvent.click(resolvedToggle(comments, 2));
  expect(resolvedToggle(comments, 2).getAttribute("aria-expanded")).toBe("false");
});

test("a thread without focus takes it from no one after moving", async () => {
  const { comments, router } = await open();
  const t = thread(await comments.findByText("Texture looks good."));
  fireEvent.click(t.getByRole("button", { name: "Reply" }));
  write("Reply for later", "Reply");
  // Now the person writes a new comment; the reply stays open.
  fireEvent.click(writeButton(comments));
  write("Neuer Gedanke");
  await waitFor(() => expect(document.activeElement).toBe(field()));

  await elsewhere("POST", "/comments/c3/resolve");
  await refetchOnce(router.options.context.queryClient);
  await waitFor(() => expect(thread(field("Reply")).getByText("Resolved by")).toBeTruthy());
  expect(field("Reply").value).toBe("Reply for later");
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe("Neuer Gedanke");
});

test("deleted threads: the new comment keeps focus, also after deleting one's own", async () => {
  const { comments, router } = await open();
  await comments.findByText("Texture looks good.");
  fireEvent.click(writeButton(comments));
  write("Draft stays");

  // Someone else deletes the thread.
  await elsewhere("DELETE", "/comments/c3");
  await refetchOnce(router.options.context.queryClient);
  await waitFor(() => expect(comments.queryByText("Texture looks good.")).toBeNull());
  expect(field().value).toBe("Draft stays");
  expect(document.activeElement).toBe(field());

  // An own thread is deleted while the new comment is open: focus goes into its field.
  fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
  fireEvent.click(comments.getByRole("button", { name: "2 resolved threads" }));
  const t = thread(await comments.findByText("Logo missing"));
  fireEvent.click(t.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
  fireEvent.click(confirmDelete(t));
  await waitFor(() => expect(comments.queryByText("Logo missing")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(field()));
  expect(field().value).toBe("Draft stays");
});

test("new comment on an older version: it belongs to the displayed one", async () => {
  const { comments, calls: all } = await open("/p/moonbase/a/hull?v=1");
  await comments.findByText("too dark");
  fireEvent.click(writeButton(comments));
  expect(comments.getByText(/Comment on version 1\./)).toBeTruthy();
  write("Here too");
  fireEvent.click(comments.getByRole("button", { name: "Comment" }));
  await comments.findByText("Here too", { selector: "p" });
  expect(calls(all, `POST ${asset}`).map((c) => c.body)).toEqual([
    { body: "Here too", version: 1 },
  ]);
});
