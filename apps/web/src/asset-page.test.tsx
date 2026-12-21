// The asset page after ADR 0029: tabs in the address, version strip, “…” menu, shortcuts from every tab and the jump
// to a thread. What the panels show is tested by `asset-detail.test.tsx`.
import type { Version } from "@quirkfish/kiste-api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  assetMenu,
  chooseAssetAction,
  comment,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  version,
} from "./test-utils";

const SPACE = project("moonbase", { name: "Moonbase" });
const MOON = project("mars-base", { name: "Mars Base" });
const HULL = hit("moonbase", "Hull", { status: "approved", currentVersion: 2 });
const ALEX = { id: "u1", handle: "alex", name: "Alex", kind: "human" } as const;
const V1 = version(HULL.id, 1, { creator: ALEX, createdBy: ALEX.id });
const V2 = version(HULL.id, 2, { status: "approved" });

afterEach(cleanup);

async function open(path = "/p/moonbase/a/hull", extra: Partial<FakeState> = {}) {
  const versions: Version[] = [V1, V2];
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE, MOON],
    assets: [HULL],
    versions: { [HULL.id]: versions },
    ...extra,
  });
  const router = renderApp(path);
  const page = within(await screen.findByRole("main"));
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });
  return { calls, router, page };
}

/** The selected tab to the right of the stage (ADR 0029). */
const selectedTab = () =>
  screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")
    ?.textContent;
/** The visible content of the tabs: the panel with `data-state="active"` (the others are only hidden). */
const activePanel = () =>
  within(
    screen
      .getAllByRole("tabpanel")
      .find((panel) => panel.dataset.state === "active") as HTMLElement,
  );
/** Radix selects a tab on `mousedown` (left button). */
const pickTab = (name: string | RegExp) =>
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
const press = (key: string, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, bubbles: true, cancelable: true });

test("tabs: details first, the switch is kept in the address (without a new history entry), old addresses stay valid", async () => {
  const { router } = await open();
  expect(selectedTab()).toBe("Details");
  await waitFor(() =>
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Details",
      "Versions 2",
      "Comments 0",
    ]),
  );
  // The name is the visible label, the count separated from the word.
  expect(screen.getByRole("tab", { name: "Versions 2" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Comments 0" })).toBeTruthy();
  // All contents are in the tree (their shortcuts work from every tab), one is visible.
  expect(screen.getAllByRole("tabpanel")).toHaveLength(3);
  expect(activePanel().getByRole("region", { name: "Files" })).toBeTruthy();

  const before = router.history.length;
  pickTab(/Versions/);
  await waitFor(() => expect(router.state.location.search).toEqual({ tab: "versions" }));
  expect(selectedTab()).toBe("Versions 2");
  expect(activePanel().getByRole("region", { name: "Versions" })).toBeTruthy();
  expect(router.history.length).toBe(before);

  // A link in the list switches the version and stays in the tab.
  fireEvent.click(activePanel().getByRole("link", { name: "Version 1" }));
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1, tab: "versions" }));
  expect(selectedTab()).toBe("Versions 2");

  // Back to details: the default is not in the address.
  pickTab("Details");
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1 }));

  // Invalid values fall back to details; a tab in the address also applies on opening.
  router.history.push("/p/moonbase/a/hull?v=2&tab=nonsense");
  await waitFor(() => expect(selectedTab()).toBe("Details"));
  router.history.push("/p/moonbase/a/hull?tab=comments");
  await waitFor(() => expect(selectedTab()).toMatch(/^Comments/));
});

test("version strip: newest first, the shown one marked; a click switches the version and keeps the tab", async () => {
  const { router } = await open("/p/moonbase/a/hull?tab=comments");
  const strip = () => within(screen.getByRole("navigation", { name: "Version strip" }));
  const links = strip().getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual([
    expect.stringMatching(/^v2Current/),
    expect.stringMatching(/^v1Alex · /),
  ]);
  expect(links[0]?.getAttribute("aria-current")).toBeTruthy();
  expect(links[1]?.getAttribute("aria-current")).toBeNull();
  expect(strip().getByRole("button", { name: "Upload new version" })).toBeTruthy();

  fireEvent.click(links[1] as HTMLElement);
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1, tab: "comments" }));
  expect(selectedTab()).toMatch(/^Comments/);
  await waitFor(() =>
    expect(strip().getAllByRole("link")[1]?.getAttribute("aria-current")).toBeTruthy(),
  );
});

test("“…” menu: the rare actions; “Upload new version” picks a file and asks for the note", async () => {
  await open();
  const input = screen
    .getByRole("button", { name: "More actions" })
    .parentElement?.querySelector("input[type=file]") as HTMLInputElement;
  const menu = await assetMenu();
  expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Upload new version",
    "Guest link",
    "Move",
    "Needed for …",
    "Archive",
    "Move to trash",
  ]);
  // The item clicks the file input next to the menu; the chosen file goes to the dialog with the note, as when dragging.
  const click = vi.spyOn(input, "click");
  fireEvent.click(menu.getByRole("menuitem", { name: "Upload new version" }));
  expect(click).toHaveBeenCalled();
  fireEvent.change(input, {
    target: { files: [new File(["x"], "hull-v3.png", { type: "image/png" })] },
  });
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("button", { name: "Upload" })).toBeTruthy();
});

test("“…” menu: the dialog opens after the menu, Esc returns the focus to the “…” button", async () => {
  await open();
  await chooseAssetAction("Move");
  const dialog = await screen.findByRole("dialog", { name: "Move asset" });
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More actions" })),
  );
});

test("“…” menu: no menu without write access; no move without admin rights; needed: no trash", async () => {
  await open("/p/moonbase/a/hull", {
    me: { isAdmin: false },
    projects: [project("moonbase", { name: "Moonbase", role: "viewer" })],
  });
  await screen.findByText("In this project you can only view.");
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  cleanup();

  await open("/p/moonbase/a/hull", {
    me: { isAdmin: false },
    projects: [project("moonbase", { name: "Moonbase", role: "editor" }), MOON],
    assets: [{ ...HULL, needed: { purpose: "itch", at: "2026-01-01T00:00:00.000Z", by: null } }],
  });
  await waitFor(async () =>
    expect((await assetMenu()).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Upload new version",
      "Guest link",
      "Change purpose",
      "Archive",
    ]),
  );
  // The purpose is shown as a hang tag in the header.
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  expect(await screen.findByText("Needed for itch")).toBeTruthy();
});

test("shortcuts from every tab: c opens “Comments” with the editor; r (in the header) the reject dialog", async () => {
  const { router } = await open("/p/moonbase/a/hull?tab=versions");
  press("c");
  expect(await screen.findByRole("textbox", { name: "New comment" })).toBeTruthy();
  expect(selectedTab()).toMatch(/^Comments/);
  await waitFor(() => expect(router.state.location.search).toEqual({ tab: "comments" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  // Approve and reject are in the header, not in a tab: their shortcuts work everywhere.
  pickTab(/Versions/);
  await waitFor(() => expect(selectedTab()).toBe("Versions 2"));
  press("r");
  expect(await screen.findByRole("dialog", { name: /Reject version 2/ })).toBeTruthy();
});

test("jump to a thread (?thread=): “Comments” open, even for another version and resolved; the thread has the focus", async () => {
  const { router } = await open("/p/moonbase/a/hull?thread=c-old", {
    comments: [
      comment(HULL.id, "c-now", { version: 2, body: "On the current one" }),
      comment(HULL.id, "c-old", { version: 1, body: "On the first one", state: "resolved" }),
    ],
  });
  expect(selectedTab()).toMatch(/^Comments/);
  const item = (await screen.findByText("On the first one")).closest(
    "li[id^=thread-]",
  ) as HTMLElement;
  await waitFor(() => expect(document.activeElement).toBe(item));
  expect(item.dataset.targeted).toBe("true");
  // The thread belongs to version 1: the panel shows all versions, resolved ones expanded.
  expect((screen.getByRole("checkbox", { name: "All versions" }) as HTMLInputElement).checked).toBe(
    true,
  );
  expect(screen.getByText("On the current one")).toBeTruthy();

  // Switching the version (strip or `j`) leaves the jump; “Comments” stays and is kept in the address.
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Version strip" })).getAllByRole(
      "link",
    )[1] as HTMLElement,
  );
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 1, tab: "comments" }));
  expect(selectedTab()).toMatch(/^Comments/);
  press("k");
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 2, tab: "comments" }));
  expect(selectedTab()).toMatch(/^Comments/);

  // Switching the tab leaves the jump.
  pickTab("Details");
  await waitFor(() => expect(router.state.location.search).toEqual({ v: 2 }));
  expect(selectedTab()).toBe("Details");
});
