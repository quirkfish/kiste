import type { StatusChange } from "@quirkfish/kiste-api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import {
  type Call,
  comment,
  type FakeState,
  fakeServer,
  hit,
  hitNames,
  hitRow,
  ME,
  project,
  renderApp,
  statusChange,
  version,
} from "./test-utils";

const SPACE = project("moonbase", { name: "Moonbase" });
const HULL = hit("moonbase", "Hull", { currentVersion: 2 });
const V1 = version(HULL.id, 1, { note: "first sketch" });
const V2 = version(HULL.id, 2, { note: "with texture" });

/** The logged-in user of the fake server. */
const SELF = { id: ME.id, handle: ME.handle, name: ME.name, kind: "human" } as const;
const ANNA = { id: "u3", handle: "anna", name: "Anna Schmidt", kind: "human" } as const;
const COMFY = { id: "u2", handle: "comfy-bot", name: "ComfyUI Bot", kind: "agent" } as const;

const statusRoute = (n: number) => `POST /assets/${HULL.id}/versions/${n}/status`;
const historyRoute = `GET /assets/${HULL.id}/status-history`;

// Version 1 was rejected (Anna, with a reason) and then sent to review (without); version 2 was approved (the logged-in user).
const S1 = statusChange(HULL.id, "s1", {
  version: 1,
  from: "draft",
  to: "rejected",
  reason: "Too dark,\nplease brighten",
  actor: ANNA,
  createdAt: "2026-01-03T10:30:00.000Z",
});
const S2 = statusChange(HULL.id, "s2", {
  version: 1,
  from: "rejected",
  to: "review",
  reason: null,
  actor: COMFY,
  createdAt: "2026-01-03T11:30:00.000Z",
});
const S3 = statusChange(HULL.id, "s3", {
  version: 2,
  from: "draft",
  to: "approved",
  reason: "Looks right",
  actor: SELF,
  createdAt: "2026-01-04T10:15:00.000Z",
});
const S4 = statusChange(HULL.id, "s4", {
  version: 2,
  from: "approved",
  to: "review",
  reason: "Check again after all",
  actor: null,
  createdAt: "2026-01-04T12:00:00.000Z",
});
const CHANGES: StatusChange[] = [S1, S2, S3, S4];

// Comments as fixed points of the timeline: version 2 has two open threads with S3 between them.
const C1 = comment(HULL.id, "c1", {
  version: 1,
  author: ANNA,
  body: "First impression",
  createdAt: "2026-01-03T10:00:00.000Z",
});
const C3 = comment(HULL.id, "c3", {
  version: 2,
  author: SELF,
  body: "Texture looks fine.",
  createdAt: "2026-01-04T10:00:00.000Z",
});
const C6 = comment(HULL.id, "c6", {
  version: 2,
  author: ANNA,
  body: "Check the left edge",
  createdAt: "2026-01-04T10:30:00.000Z",
});

afterEach(cleanup);

const server = (extra: Partial<FakeState> = {}) =>
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL],
    versions: { [HULL.id]: [V1, V2] },
    users: [ANNA, COMFY, SELF],
    ...extra,
  });

const main = async () => within(await screen.findByRole("main"));
/** Opens the detail page and waits until versions and comments are loaded. */
async function open(path = "/p/moonbase/a/hull", extra: Partial<FakeState> = {}) {
  const calls = server(extra);
  const router = renderApp(path);
  const page = await main();
  await page.findByRole("heading", { name: "Hull", level: 1 });
  const versions = within(await page.findByRole("region", { name: "Versions" }));
  const comments = within(await page.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status", { name: "Loading …" })).toBeNull());
  return { calls, router, page, versions, comments };
}
const group = (page: ReturnType<typeof within>, number = 2) =>
  within(page.getByRole("group", { name: `Status of version ${number}` }));
const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
const calls = (all: Call[], route: string) => all.filter((c) => c.route === route);
const posted = (all: Call[]) => calls(all, statusRoute(2)).map((c) => c.body);
/** The version list in the versions panel: the entry (`li`) for this version number. */
const versionItem = (versions: ReturnType<typeof within>, number: number) =>
  within(
    versions
      .getByRole("link", { name: `Version ${number}`, exact: true })
      .closest("li") as HTMLElement,
  );
/** Label without the key (`<kbd>`) shown next to it on desktop. */
const label = (button: HTMLElement) => {
  const copy = button.cloneNode(true) as HTMLElement;
  copy.querySelector("kbd")?.remove();
  return copy.textContent;
};
const buttonNames = (scope: ReturnType<typeof within>) => scope.getAllByRole("button").map(label);

// The file's first test loads the route chunks cold; on a slow runner (all files in parallel) that takes several
// seconds. Hence a generous timeout; the default 5 s stay for all other tests.
test("actions in the header: all except the one that would set the current status", async () => {
  const { page } = await open();
  expect(buttonNames(group(page))).toEqual(["To review", "Approve", "Reject"]);
  // The buttons announce their shortcuts; the key itself is not part of the name.
  expect(
    group(page).getByRole("button", { name: "Approve" }).getAttribute("aria-keyshortcuts"),
  ).toBe("a");
  expect(
    group(page).getByRole("button", { name: "Reject" }).getAttribute("aria-keyshortcuts"),
  ).toBe("r");
  expect(
    group(page).getByRole("button", { name: "To review" }).getAttribute("aria-keyshortcuts"),
  ).toBeNull();
}, 30_000);

test("actions apply to the shown version: version 1 via the URL", async () => {
  const { page, calls: all } = await open("/p/moonbase/a/hull?v=1");
  expect(page.queryByRole("group", { name: "Status of version 2" })).toBeNull();
  fireEvent.click(group(page, 1).getByRole("button", { name: "To review" }));
  await waitFor(() => expect(calls(all, statusRoute(1))).toHaveLength(1));
  expect(calls(all, statusRoute(1))[0]?.body).toEqual({ status: "review" });
  expect(calls(all, statusRoute(2))).toHaveLength(0);
});

test("Approve takes effect at once: status, buttons, history and list follow without a reload", async () => {
  const { page, versions, calls: all, router } = await open();
  const approve = group(page).getByRole("button", { name: "Approve" });
  approve.focus();
  fireEvent.click(approve);

  // No dialog, no reason; the button for the new status disappears.
  await waitFor(() => expect(group(page).queryByRole("button", { name: "Approve" })).toBeNull());
  expect(calls(all, statusRoute(2))[0]?.body).toEqual({ status: "approved" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(buttonNames(group(page))).toEqual(["To review", "Reject"]);
  // The version's status badge in the list and the history are up to date.
  await waitFor(() =>
    expect(
      within(
        versionItem(versions, 2)
          .getByText("Status history (1 change)")
          .closest("details") as HTMLElement,
      ).getByText("Draft"),
    ).toBeTruthy(),
  );
  expect(
    within(
      versionItem(versions, 2)
        .getByText("Status history (1 change)")
        .closest("details") as HTMLElement,
    ).getByText("Approved"),
  ).toBeTruthy();
  // The history was refetched (once on load, once afterwards), not per panel.
  await waitFor(() => expect(calls(all, historyRoute).length).toBe(2));

  // Focus was on the button that disappeared: it moves to the group, and a status text announces it.
  await waitFor(() =>
    expect(document.activeElement).toBe(page.getByRole("group", { name: "Status of version 2" })),
  );
  expect(page.getByText("Version 2 is now: Approved.").getAttribute("aria-live")).toBe("polite");

  // In the library the asset shows the new status.
  router.history.push("/library?project=moonbase");
  await waitFor(() => expect(hitNames()).toEqual(["Hull"]));
  expect(hitRow("Hull").getByText("Approved")).toBeTruthy();
});

test("to review and back: every action stays available, the same status is not offered", async () => {
  const { page, calls: all } = await open();
  fireEvent.click(group(page).getByRole("button", { name: "To review" }));
  await waitFor(() => expect(group(page).queryByRole("button", { name: "To review" })).toBeNull());
  expect(buttonNames(group(page))).toEqual(["Approve", "Reject"]);
  fireEvent.click(group(page).getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(group(page).queryByRole("button", { name: "Approve" })).toBeNull());
  expect(buttonNames(group(page))).toEqual(["To review", "Reject"]);
  expect(calls(all, statusRoute(2)).map((c) => c.body)).toEqual([
    { status: "review" },
    { status: "approved" },
  ]);
});

test("Reject: dialog with a reason; afterwards it shows as an entry in the timeline and in the history", async () => {
  const { page, versions, comments, calls: all } = await open();
  fireEvent.click(group(page).getByRole("button", { name: "Reject" }));

  const dialog = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  const reason = dialog.getByLabelText("Reason (optional)") as HTMLTextAreaElement;
  expect(reason.maxLength).toBe(2000);
  expect(dialog.getByText("At most 2000 characters.")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(reason));
  fireEvent.change(reason, { target: { value: "  Too dark\nand too angular  " } });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, statusRoute(2))[0]?.body).toEqual({
    status: "rejected",
    reason: "Too dark\nand too angular",
  });
  // Its own entry in the comments timeline: author, new status, time, reason; not a comment.
  const entry = within((await comments.findByText(/Too dark/)).closest("li") as HTMLElement);
  expect(entry.getByText(ME.name)).toBeTruthy();
  expect(entry.getByText("set the status to")).toBeTruthy();
  expect(entry.getByText("Rejected")).toBeTruthy();
  expect(entry.getByText(/2026/).tagName).toBe("TIME");
  expect(entry.queryAllByRole("button")).toHaveLength(0);
  expect(comments.getByText(/No comments on version 2 yet/)).toBeTruthy();
  // The version's history shows the same change.
  const history = versionItem(versions, 2);
  fireEvent.click(history.getByText("Status history (1 change)"));
  expect(history.getByText(/Too dark/)).toBeTruthy();
  expect(history.getByText("Draft")).toBeTruthy();
  expect(
    within(history.getByText(/Too dark/).closest("details") as HTMLElement).getByText("Rejected"),
  ).toBeTruthy();
});

test("Reject without a reason: no `reason` field, no timeline entry, but in the history", async () => {
  const { page, versions, comments, calls: all } = await open();
  fireEvent.click(group(page).getByRole("button", { name: "Reject" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Reason (optional)"), { target: { value: "   " } });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  expect(calls(all, statusRoute(2))[0]?.body).toEqual({ status: "rejected" });
  await versionItem(versions, 2).findByText("Status history (1 change)");
  expect(comments.queryByText("set the status to")).toBeNull();
  // After closing, focus moves to the group (the Reject button is gone).
  await waitFor(() =>
    expect(document.activeElement).toBe(page.getByRole("group", { name: "Status of version 2" })),
  );
});

test("Cancel and Esc close the dialog without sending anything; focus returns to the button", async () => {
  const { page, calls: all } = await open();
  const reject = group(page).getByRole("button", { name: "Reject" });
  reject.focus();
  fireEvent.click(reject);
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Reason (optional)"), { target: { value: "halb" } });
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(reject));

  // On the next open the field is empty; Esc closes it too.
  fireEvent.click(reject);
  const again = within(await screen.findByRole("dialog"));
  expect((again.getByLabelText("Reason (optional)") as HTMLTextAreaElement).value).toBe("");
  press(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, statusRoute(2))).toHaveLength(0);
});

test("if the change fails, the message shows by the button or in the dialog and nothing changes", async () => {
  const { page } = await open("/p/moonbase/a/hull", { failing: [statusRoute(2)] });
  fireEvent.click(group(page).getByRole("button", { name: "Approve" }));
  expect((await page.findByRole("alert")).textContent).toBe("Internal server error");
  expect(buttonNames(group(page))).toEqual(["To review", "Approve", "Reject"]);

  fireEvent.click(group(page).getByRole("button", { name: "Reject" }));
  const dialog = within(await screen.findByRole("dialog"));
  // A new attempt starts without the previous message.
  expect(dialog.queryByRole("alert")).toBeNull();
  fireEvent.change(dialog.getByLabelText("Reason (optional)"), { target: { value: "Grund" } });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));
  expect((await dialog.findByRole("alert")).textContent).toBe("Internal server error");
  // The dialog stays open with the text; the message is not shown a second time behind it.
  expect((dialog.getByLabelText("Reason (optional)") as HTMLTextAreaElement).value).toBe("Grund");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  // Cancel leaves no message behind.
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed change belongs to its version: after j to version 1 the message is gone, back on version 2 it is there", async () => {
  const { router, page } = await open("/p/moonbase/a/hull", { failing: [statusRoute(2)] });
  fireEvent.click(group(page).getByRole("button", { name: "Approve" }));
  expect((await page.findByRole("alert")).textContent).toBe("Internal server error");

  press(document.body, { key: "j" });
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1 }));
  await page.findByRole("group", { name: "Status of version 1" });
  expect(page.queryByRole("alert")).toBeNull();

  press(document.body, { key: "k" });
  await page.findByRole("group", { name: "Status of version 2" });
  expect((await page.findByRole("alert")).textContent).toBe("Internal server error");
});

test("Ctrl+Enter or Cmd+Enter in the reason rejects; Enter alone is a new line", async () => {
  const { page, calls: all } = await open();
  fireEvent.click(group(page).getByRole("button", { name: "Reject" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  const reason = dialog.getByLabelText("Reason (optional)") as HTMLTextAreaElement;
  expect(reason.getAttribute("aria-keyshortcuts")).toBe("Control+Enter Meta+Enter");
  fireEvent.change(reason, { target: { value: "Too dark" } });
  expect(press(reason, { key: "Enter" })).toBe(true);
  expect(calls(all, statusRoute(2))).toHaveLength(0);

  expect(press(reason, { key: "Enter", metaKey: true })).toBe(false);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, statusRoute(2)).map((c) => c.body)).toEqual([
    { status: "rejected", reason: "Too dark" },
  ]);
});

test("the group that takes focus after a change shows a focus ring", async () => {
  const { page } = await open();
  const status = page.getByRole("group", { name: "Status of version 2" });
  expect(status.getAttribute("tabindex")).toBe("-1");
  expect(status.className).toContain("focus-visible:ring-3");
});

// Two people have version 2 open in review; Anna rejects first, so the test's view is stale.
const IN_REVIEW = { ...HULL, status: "review" as const };
const V2_REVIEW = { ...V2, status: "review" as const };
type Elsewhere = NonNullable<FakeState["decidedElsewhere"]>[string];
const elsewhere = (change: Partial<Elsewhere> = {}): Partial<FakeState> => ({
  assets: [IN_REVIEW],
  versions: { [HULL.id]: [V1, V2_REVIEW] },
  decidedElsewhere: {
    [`${HULL.id}/2`]: {
      to: "rejected",
      reason: "Too dark,\nplease brighten",
      actor: ANNA,
      ...change,
    },
  },
});
const ALREADY = "This version has already been rejected. Your text was not saved.";
const lines = (alert: HTMLElement) => Array.from(alert.querySelectorAll("p"), (p) => p.textContent);

/** Rejects version 2 via the dialog in the page header with this reason and returns the dialog. */
async function rejectWith(page: ReturnType<typeof within>, reason: string) {
  fireEvent.click(group(page).getByRole("button", { name: "Reject" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  fireEvent.change(dialog.getByLabelText("Reason (optional)"), { target: { value: reason } });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));
  return dialog;
}

test("already rejected (409 already_rejected): sentence and existing reason with its author in the dialog; then the real state", async () => {
  const { page, calls: all } = await open("/p/moonbase/a/hull", elsewhere());
  const dialog = await rejectWith(page, "Wrong colour");

  const alert = await dialog.findByRole("alert");
  expect(lines(alert)).toEqual([
    ALREADY,
    "Reason given by Anna Schmidt: Too dark,\nplease brighten",
  ]);
  // The time of the existing rejection is the `title`.
  expect(alert.querySelectorAll("p")[1]?.getAttribute("title")).toMatch(/2026/);
  expect(alert.textContent).not.toContain("Unknown error");
  expect(alert.textContent).not.toContain("already set up");
  expect(posted(all)).toEqual([{ status: "rejected", reason: "Wrong colour" }]);

  // The page refreshes, the dialog stays open, and the text is still in the field.
  await waitFor(() => expect(calls(all, historyRoute).length).toBe(2));
  expect(screen.getByRole("dialog", { name: "Reject version 2" })).toBeTruthy();
  expect((dialog.getByLabelText("Reason (optional)") as HTMLTextAreaElement).value).toBe(
    "Wrong colour",
  );
  expect(screen.getAllByRole("alert")).toHaveLength(1);

  // Closed: the version is rejected, 'Reject' is gone, no message remains.
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(buttonNames(group(page))).toEqual(["To review", "Approve"]));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("already rejected without a reason, without or with an unknown shape of `details`: only the first sentence", async () => {
  const cases: Partial<Elsewhere>[] = [
    { reason: null },
    { details: undefined },
    { details: null },
    { details: "Too dark" },
    { details: { reason: 42 } },
    { details: { reason: "Too dark", by: "anna" } },
  ];
  for (const change of cases) {
    const { page } = await open("/p/moonbase/a/hull", elsewhere(change));
    const alert = await (await rejectWith(page, "Wrong colour")).findByRole("alert");
    expect(alert.textContent, JSON.stringify(change)).toBe(ALREADY);
    cleanup();
  }
});

test("already rejected by the admin token with a reason: the admin token is shown as the author", async () => {
  const { page } = await open("/p/moonbase/a/hull", elsewhere({ actor: null }));
  const alert = await (await rejectWith(page, "Wrong colour")).findByRole("alert");
  expect(lines(alert)[1]).toBe("Reason given by Admin token: Too dark,\nplease brighten");
});

test("already rejected with the same reason: no error, the dialog closes (safe retry)", async () => {
  const { page } = await open("/p/moonbase/a/hull", elsewhere({ reason: "Too dark" }));
  await rejectWith(page, "  Too dark ");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
  await waitFor(() => expect(buttonNames(group(page))).toEqual(["To review", "Approve"]));
});

test("German: the notice about the existing rejection is translated", async () => {
  await i18n.changeLanguage("de");
  try {
    server(elsewhere());
    renderApp("/p/moonbase/a/hull");
    const page = await main();
    await page.findByRole("heading", { name: "Hull", level: 1 });
    const actions = within(await page.findByRole("group", { name: "Status von Version 2" }));
    fireEvent.click(actions.getByRole("button", { name: "Verwerfen" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Version 2 verwerfen" }));
    fireEvent.change(dialog.getByLabelText("Begründung (optional)"), {
      target: { value: "Wrong colour" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Verwerfen" }));
    expect(lines(await dialog.findByRole("alert"))).toEqual([
      "Diese Version wurde schon verworfen. Dein Text wurde nicht gespeichert.",
      "Begründung von Anna Schmidt: Too dark,\nplease brighten",
    ]);
  } finally {
    await i18n.changeLanguage("en");
  }
});

test("history in the versions panel: collapsed per version, with actor, time, change and reason", async () => {
  const { versions, calls: all } = await open("/p/moonbase/a/hull", { statusChanges: CHANGES });

  const one = versionItem(versions, 1);
  const summary = one.getByText("Status history (2 changes)");
  const details = summary.closest("details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  fireEvent.click(summary);
  expect(details.open).toBe(true);
  const [first, second] = within(details).getAllByRole("listitem");
  // Change to 'rejected' with a reason (line break kept), actor with kind for screen readers, time.
  expect(within(first as HTMLElement).getByText("Draft")).toBeTruthy();
  expect(within(first as HTMLElement).getByText("to")).toBeTruthy(); // screen readers only
  expect(within(first as HTMLElement).getByText("Rejected")).toBeTruthy();
  expect(within(first as HTMLElement).getByText("Anna Schmidt")).toBeTruthy();
  expect(within(first as HTMLElement).getByText("(Person)")).toBeTruthy();
  expect(within(first as HTMLElement).getByText(/2026/).tagName).toBe("TIME");
  expect(within(first as HTMLElement).getByText(/Too dark/).textContent).toBe(
    "Too dark,\nplease brighten",
  );
  // An agent's change without a reason.
  expect(within(second as HTMLElement).getByText("ComfyUI Bot")).toBeTruthy();
  expect(within(second as HTMLElement).getByText("(Agent)")).toBeTruthy();
  expect(within(second as HTMLElement).getByText("In review")).toBeTruthy();
  expect(second?.querySelectorAll("p")).toHaveLength(2);

  // Version 2: two changes, the last one by the admin token.
  const two = versionItem(versions, 2);
  const detailsTwo = two.getByText("Status history (2 changes)").closest("details") as HTMLElement;
  expect(within(detailsTwo).getByText("Admin token")).toBeTruthy();
  // One request for panel and timeline together.
  expect(calls(all, historyRoute)).toHaveLength(1);
});

test("versions without status changes show no history", async () => {
  const { versions } = await open("/p/moonbase/a/hull", { statusChanges: [S3] });
  expect(versionItem(versions, 1).queryByText(/Status history/)).toBeNull();
  expect(versionItem(versions, 2).getByText("Status history (1 change)")).toBeTruthy();
});

test("timeline: changes with a reason sit between the threads by time, read-only, changes without a reason are left out", async () => {
  const { comments } = await open("/p/moonbase/a/hull", {
    statusChanges: CHANGES,
    comments: [C1, C3, C6],
  });
  const list = await comments.findByRole("list", { name: "Open threads and status changes" });
  const texts = Array.from(list.children).map((li) => li.textContent ?? "");
  // C3 (10:00), then S3 (10:15), then C6 (10:30), then S4 (12:00); S1/S2 belong to version 1.
  expect(texts).toHaveLength(4);
  expect(texts[0]).toContain("Texture looks fine.");
  expect(texts[1]).toContain("Looks right");
  expect(texts[2]).toContain("Check the left edge");
  expect(texts[3]).toContain("Check again after all");

  const approved = within(list.children[1] as HTMLElement);
  expect(approved.getByText(ME.name)).toBeTruthy();
  expect(approved.getByText("Approved")).toBeTruthy();
  expect(approved.queryAllByRole("button")).toHaveLength(0);
  // The admin token as author; the entry has no version reference while a single version is shown.
  const review = within(list.children[3] as HTMLElement);
  expect(review.getByText("Admin token")).toBeTruthy();
  expect(review.getByText("In review")).toBeTruthy();
  expect(review.queryByText("Version 2")).toBeNull();
  // A timeline entry is not a comment: it has neither Reply nor Resolve.
  expect(comments.getAllByRole("button", { name: "Resolve" })).toHaveLength(2);
  expect(comments.getAllByRole("button", { name: "Reply" })).toHaveLength(2);
});

test("timeline: version 1 shows its change with a reason, 'All versions' shows all with a version reference", async () => {
  const { comments } = await open("/p/moonbase/a/hull?v=1", {
    statusChanges: CHANGES,
    comments: [C1, C3, C6],
  });
  const list = await comments.findByRole("list", { name: "Open threads and status changes" });
  expect(Array.from(list.children).map((li) => li.textContent)).toEqual([
    expect.stringContaining("First impression"),
    expect.stringContaining("Too dark,"), // change S1 at 10:30; S2 has no reason
  ]);

  fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
  await comments.findByText("Texture looks fine.");
  const all = within(comments.getByRole("list", { name: "Open threads and status changes" }));
  const order = Array.from(all.getAllByRole("listitem", { hidden: false }))
    .filter(
      (li) => li.parentElement?.getAttribute("aria-label") === "Open threads and status changes",
    )
    .map((li) => li.textContent ?? "");
  expect(
    order.map((t) =>
      [
        "First impression",
        "Too dark",
        "Texture",
        "Looks right",
        "left edge",
        "Check again",
      ].findIndex((s) => t.includes(s)),
    ),
  ).toEqual([0, 1, 2, 3, 4, 5]);
  // With a version reference: version 2 is a link to it, the shown version 1 is plain text.
  const entry = within(all.getByText(/Looks right/).closest("li") as HTMLElement);
  expect(entry.getByRole("link", { name: "Version 2" }).getAttribute("href")).toBe(
    "/p/moonbase/a/hull?v=2&tab=comments",
  );
  const own = within(all.getByText(/Too dark,/).closest("li") as HTMLElement);
  expect(own.getByText("Version 1").closest("a")).toBeNull();
});

test("shortcut a approves, r opens the dialog; when the status is already the one the key sets, it does nothing", async () => {
  const { page, calls: all } = await open();
  expect(press(document.body, { key: "a" })).toBe(false);
  await waitFor(() => expect(group(page).queryByRole("button", { name: "Approve" })).toBeNull());
  expect(calls(all, statusRoute(2))[0]?.body).toEqual({ status: "approved" });

  // Approved: a is no longer bound, the key is not consumed.
  expect(press(document.body, { key: "a" })).toBe(true);
  expect(calls(all, statusRoute(2))).toHaveLength(1);

  // r opens the dialog; inside it r is a letter.
  expect(press(document.body, { key: "r" })).toBe(false);
  const dialog = within(await screen.findByRole("dialog", { name: "Reject version 2" }));
  const reason = dialog.getByLabelText("Reason (optional)") as HTMLTextAreaElement;
  press(reason, { key: "a" });
  press(reason, { key: "r" });
  expect(calls(all, statusRoute(2))).toHaveLength(1);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  fireEvent.change(reason, { target: { value: "r" } });
  fireEvent.click(dialog.getByRole("button", { name: "Reject" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls(all, statusRoute(2))[1]?.body).toEqual({ status: "rejected", reason: "r" });

  // Rejected: r is no longer bound.
  expect(press(document.body, { key: "r" })).toBe(true);
});

test("a and r are inactive in input fields and on the viewer stage", async () => {
  const { page, calls: all } = await open();
  for (const key of ["a", "r"]) {
    press(page.getByLabelText("Add tag"), { key });
    press(await page.findByRole("application", { name: "Image view: Hull" }), { key });
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls(all, statusRoute(2))).toHaveLength(0);
  // Ctrl+A (select all) belongs to the browser too.
  expect(press(document.body, { key: "a", ctrlKey: true })).toBe(true);
  expect(calls(all, statusRoute(2))).toHaveLength(0);
});

test("shortcuts j and k show the previous and next version, at the edge they do nothing", async () => {
  const { router, page } = await open();
  expect(press(document.body, { key: "k" })).toBe(false); // already the newest: nothing to show
  expect(router.state.location.search).toEqual({});

  press(document.body, { key: "j" });
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1 }));
  await page.findByText("Showing version 1");
  expect(page.getByRole("group", { name: "Status of version 1" })).toBeTruthy();
  press(document.body, { key: "j" }); // version 1 is the first
  press(document.body, { key: "k" });
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 2 }));
  await page.findByText("Showing version 2 (current)");
});

test("j and k are inactive in input fields and on the viewer stage", async () => {
  const { router, page } = await open();
  for (const key of ["j", "k"]) {
    press(page.getByLabelText("Add tag"), { key });
    press(await page.findByRole("application", { name: "Image view: Hull" }), { key });
  }
  expect(router.state.location.search).toEqual({});
});

test("? lists the shortcuts for Approve, Reject and the versions", async () => {
  const { page } = await open();
  press(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.getByText("Approve the shown version")).toBeTruthy();
  expect(help.getByText("Reject the shown version (asks for a reason)")).toBeTruthy();
  expect(help.getByText("Show the previous version")).toBeTruthy();
  expect(help.getByText("Show the next version")).toBeTruthy();
  expect(help.getByText("Write a comment")).toBeTruthy();
  const keys = help.getAllByText(/^(a|r|j|k|c|\?)$/).map((k) => k.textContent);
  expect(keys.sort()).toEqual(["?", "a", "c", "j", "k", "r"]);
  fireEvent.click(help.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(page.getByRole("group", { name: "Status of version 2" })).toBeTruthy();
});

test("German: actions, dialog and history are translated", async () => {
  await i18n.changeLanguage("de");
  try {
    server({ statusChanges: [S3] });
    renderApp("/p/moonbase/a/hull");
    const page = await main();
    await page.findByRole("heading", { name: "Hull", level: 1 });
    const versions = within(await page.findByRole("region", { name: "Versionen" }));
    const actions = within(await page.findByRole("group", { name: "Status von Version 2" }));
    expect(buttonNames(actions)).toEqual(["Zur Prüfung", "Freigeben", "Verwerfen"]);
    expect(await versions.findByText("Statusverlauf (1 Änderung)")).toBeTruthy();
    fireEvent.click(actions.getByRole("button", { name: "Verwerfen" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Version 2 verwerfen" }));
    expect(dialog.getByLabelText("Begründung (optional)")).toBeTruthy();
    expect(dialog.getByText("Höchstens 2000 Zeichen.")).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Abbrechen" })).toBeTruthy();
    // The UI calls the status 'Verworfen' throughout.
    expect(i18n.t("assets.status.rejected")).toBe("Verworfen");
  } finally {
    await i18n.changeLanguage("en");
  }
});
