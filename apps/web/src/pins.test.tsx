import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  candidate,
  comment,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  version,
} from "./test-utils";

// Anchored comments on an image (F-53): markers, link to the panel, placing a point, ghost points. The maths itself is
// in `image-view.test.ts` and `pins-lib.test.ts`; here the page runs against the fake server.

const SPACE = project("moonbase", { name: "Moonbase" });
const HULL = hit("moonbase", "Hull", { currentVersion: 2, openComments: 2 });
/** 1000 × 500 pixels, fitted into the 800 × 600 frame: scale 0.8, 100 px margin at top and bottom. */
const SIZE = { auto: { image: { width: 1000, height: 500, format: "png" } } };
const V1 = version(HULL.id, 1, { metadata: SIZE });
const V2 = version(HULL.id, 2, { metadata: SIZE });

const ONE = comment(HULL.id, "p1", {
  version: 2,
  body: "Rust too orange, more blue please.",
  anchor: { kind: "point", x: 0.61, y: 0.56 },
  anchorPx: { x: 610, y: 280 },
  createdAt: "2026-01-04T10:00:00.000Z",
});
const TWO = comment(HULL.id, "p2", {
  version: 2,
  body: "Left edge frayed",
  anchor: { kind: "point", x: 0.1, y: 0.2 },
  anchorPx: { x: 100, y: 100 },
  state: "resolved",
  resolvedInVersion: null,
  createdAt: "2026-01-04T11:00:00.000Z",
});
const PLAIN = comment(HULL.id, "c3", {
  version: 2,
  body: "Texture looks good.",
  createdAt: "2026-01-04T12:00:00.000Z",
});

beforeEach(() => {
  // The viewer's frame has no size in jsdom; here it measures 800 × 600.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  Element.prototype.setPointerCapture = vi.fn(); // missing in jsdom
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

/** Opens the detail page (version 2) and waits for the image and the comments. */
async function open(extra: Partial<FakeState> = {}, path = "/p/moonbase/a/hull") {
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL],
    versions: { [HULL.id]: [V1, V2] },
    comments: [ONE, TWO, PLAIN],
    ...extra,
  });
  renderApp(path);
  const stage = await screen.findByRole("application", { name: "Image view: Hull" });
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status", { name: "Loading …" })).toBeNull());
  return { calls, stage: within(stage), stageElement: stage, comments };
}
/** The thread containing this text. */
const threadOf = (text: string) => screen.getByText(text).closest("li") as HTMLElement;
/** The image in this thread's snippet (purely decorative, so it has no role). */
const cropOf = (text: string) => threadOf(text).querySelector("[data-slot=pin-snippet] img");

test("a thread with a point shows number, place in mono and a snippet of the spot; a thread without a place stays as it was", async () => {
  await open();

  const pinned = within(threadOf("Rust too orange, more blue please."));
  expect(pinned.getByRole("button", { name: "Show Point 1 in the image" })).toBeTruthy();
  const place = pinned.getByText("x 0.61 · y 0.56");
  expect(place.className).toContain("mono");
  // The snippet: the version's image, shifted so that the spot is in the middle of the 56 px.
  const crop = cropOf("Rust too orange, more blue please.") as HTMLImageElement;
  expect(crop.getAttribute("src")).toBe(`/api/v1/assets/${HULL.id}/versions/2/files/hull.png`);
  expect(crop.style.transform).toBe("translate(calc(28px - 61%), calc(28px - 56%))");
  expect(crop.closest("[data-slot=pin-snippet]")?.getAttribute("aria-hidden")).toBe("true");

  // The second point (resolved, collapsed) has number 2 and the same structure.
  fireEvent.click(screen.getByRole("button", { name: /^1 resolved thread/ }));
  const done = within(threadOf("Left edge frayed"));
  expect(done.getByRole("button", { name: "Show Point 2 in the image" })).toBeTruthy();
  expect(done.getByText("x 0.10 · y 0.20")).toBeTruthy();

  // The thread without a place has neither number nor snippet.
  const plain = within(threadOf("Texture looks good."));
  expect(plain.queryByText(/^x /)).toBeNull();
  expect(cropOf("Texture looks good.")).toBeNull();
  expect(plain.queryByRole("button", { name: /Show Point/ })).toBeNull();
});

test("the snippet comes from the version's thumbnail if there is one", async () => {
  const sha = "2".repeat(64);
  await open({
    renditions: {
      [`${HULL.id}/2`]: {
        status: "done",
        items: [
          { kind: "thumb-256", sha256: sha, source: "generated", size: 900, mime: "image/webp" },
        ],
      },
    },
  });
  const crop = cropOf("Rust too orange, more blue please.") as HTMLImageElement;
  await waitFor(() => expect(crop.getAttribute("src")).toBe(`/api/v1/blobs/${sha}`));
});

test("every anchored thread has a marker over the image: a named button at the spot of its place", async () => {
  const { stage } = await open();

  const marker = await stage.findByRole("button", {
    name: "Point 1: Rust too orange, more blue please.",
  });
  // The image's corner is at (0 | 100), it is 800 × 400: (0.61 | 0.56) is at (488 | 324).
  expect(marker.style.left).toBe("488px");
  expect(marker.style.top).toBe("324px");
  expect(marker.getAttribute("aria-pressed")).toBe("false");
  expect(marker.textContent).toBe("1");
  // A resolved point says so in its name (not only by colour) and shows a check mark.
  const done = stage.getByRole("button", { name: "Point 2 (resolved): Left edge frayed" });
  expect(done.style.left).toBe("80px");
  expect(done.style.top).toBe("180px");
  expect(done.querySelector("svg")).toBeTruthy();
  expect(marker.querySelector("svg")).toBeNull();
  // The thread without a place has none.
  expect(stage.getAllByRole("button", { name: /^Point \d/ })).toHaveLength(2);
});

test("zooming and panning take the markers along: they stay at the same spot of the image", async () => {
  const { stage } = await open();
  const marker = await stage.findByRole("button", { name: /^Point 1:/ });
  fireEvent.click(screen.getByRole("button", { name: "Actual size (1:1)" }));
  // 1:1 around the centre: 1000 × 500 pixels, the image starts at (−100 | 50); (0.61 | 0.56) is at (510 | 330).
  expect(marker.style.left).toBe("510px");
  expect(marker.style.top).toBe("330px");
});

test("clicking the marker selects the thread in the panel; hovering the thread highlights its marker", async () => {
  const { stage } = await open();
  const marker = await stage.findByRole("button", { name: /^Point 1:/ });
  const item = threadOf("Rust too orange, more blue please.");
  const other = stage.getByRole("button", { name: /^Point 2/ });

  expect(item.getAttribute("aria-current")).toBeNull();
  fireEvent.click(marker);
  await waitFor(() => expect(document.activeElement).toBe(item));
  expect(item.getAttribute("aria-current")).toBe("true");
  expect(marker.getAttribute("aria-pressed")).toBe("true");
  expect(item.scrollIntoView).toHaveBeenCalled();

  // The other way round: the pointer over a thread highlights its marker without selecting anything.
  expect(other.dataset.active).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: /^1 resolved thread/ }));
  fireEvent.pointerEnter(threadOf("Left edge frayed"));
  expect(other.dataset.active).toBe("true");
  expect(marker.dataset.active).toBe("true"); // the selected one stays highlighted
  fireEvent.pointerLeave(threadOf("Left edge frayed"));
  expect(other.dataset.active).toBeUndefined();
});

test("focus in a thread selects it: its marker is pressed; a resolved thread expands when its marker is selected", async () => {
  const { stage, comments } = await open();
  const marker = await stage.findByRole("button", { name: /^Point 1:/ });
  fireEvent.focus(
    within(threadOf("Rust too orange, more blue please.")).getByRole("button", { name: "Reply" }),
  );
  expect(marker.getAttribute("aria-pressed")).toBe("true");

  // The resolved thread is collapsed; its marker expands it and moves the focus there.
  expect(comments.queryByText("Left edge frayed")).toBeNull();
  fireEvent.click(stage.getByRole("button", { name: /^Point 2/ }));
  const resolved = await comments.findByText("Left edge frayed");
  await waitFor(() => expect(document.activeElement).toBe(resolved.closest("li")));
  expect(marker.getAttribute("aria-pressed")).toBe("false");
});

test("a thread's header moves the focus to its marker", async () => {
  const { stage } = await open();
  const marker = await stage.findByRole("button", { name: /^Point 1:/ });
  fireEvent.click(
    within(threadOf("Rust too orange, more blue please.")).getByRole("button", {
      name: "Show Point 1 in the image",
    }),
  );
  await waitFor(() => expect(document.activeElement).toBe(marker));
  expect(marker.getAttribute("aria-pressed")).toBe("true");
});

// ---------------------------------------------------------------------------------------------------------------
// Placing a point
// ---------------------------------------------------------------------------------------------------------------

/** A mouse click on a spot of the frame: press and release without moving. */
function tap(element: HTMLElement, x: number, y: number) {
  const init = { pointerId: 1, pointerType: "mouse", button: 0, clientX: x, clientY: y };
  fireEvent.pointerDown(element, init);
  fireEvent.pointerUp(element, init);
}
const toolButton = () => screen.getByRole("button", { name: "Place a point" });
const editorField = () =>
  screen.getByRole("textbox", { name: "New comment" }) as HTMLTextAreaElement;
/** The comments the page created. */
const posted = (calls: { route: string; body?: Record<string, unknown> }[]) =>
  calls.filter((call) => call.route === `POST /assets/${HULL.id}/comments`);

test("a point is placed with the tool: click into the image, editor with the place, sending creates the comment with anchor", async () => {
  const { calls, stage, stageElement } = await open();
  const tool = toolButton();
  expect(tool.getAttribute("aria-pressed")).toBe("false");
  expect(tool.getAttribute("title")).toBe("Place a point (P)");
  expect(stageElement.className).not.toContain("cursor-crosshair");

  fireEvent.click(tool);
  expect(tool.getAttribute("aria-pressed")).toBe("true");
  expect(stageElement.className).toContain("cursor-crosshair");
  expect(screen.getByText(/Click or tap the image to place a point/)).toBeTruthy();

  // (488 | 324) in the frame is (0.61 | 0.56) in the image.
  tap(stageElement, 488, 324);
  const draft = stage.getByRole("img", { name: "New Point 3" });
  expect(draft.style.left).toBe("488px");
  expect(draft.style.top).toBe("324px");
  // The tool is idle again; the editor is open, has the focus and names the place.
  expect(tool.getAttribute("aria-pressed")).toBe("false");
  await waitFor(() => expect(document.activeElement).toBe(editorField()));
  expect(screen.getByText(/\(x 0\.61 · y 0\.56\)\./)).toBeTruthy();

  fireEvent.change(editorField(), { target: { value: "Ring a bit bigger?" } });
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
  await waitFor(() => expect(posted(calls)).toHaveLength(1));
  expect(posted(calls)[0]?.body).toEqual({
    body: "Ring a bit bigger?",
    version: 2,
    anchor: { kind: "point", x: 0.61, y: 0.56 },
  });
  // The provisional point becomes the new thread's marker, number 3.
  await stage.findByRole("button", { name: "Point 3: Ring a bit bigger?" });
  expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
});

test("Cancel removes the point; the editor closes, nothing is sent", async () => {
  const { calls, stage, stageElement } = await open();
  fireEvent.click(toolButton());
  tap(stageElement, 488, 324);
  await stage.findByRole("img", { name: "New Point 3" });

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
  expect(posted(calls)).toHaveLength(0);
});

test("a second point replaces the first, the text already typed stays; a comment without a place gets one", async () => {
  const { calls, stage, stageElement, comments } = await open();
  fireEvent.click(comments.getByRole("button", { name: /Write a comment/ }));
  fireEvent.change(editorField(), { target: { value: "My text" } });
  // Without a point the hint names no place.
  expect(screen.queryByText(/\(x /)).toBeNull();

  fireEvent.click(toolButton());
  tap(stageElement, 488, 324);
  await stage.findByRole("img", { name: "New Point 3" });
  expect(editorField().value).toBe("My text");
  expect(screen.getByText(/\(x 0\.61 · y 0\.56\)\./)).toBeTruthy();

  fireEvent.click(toolButton());
  tap(stageElement, 80, 180);
  expect(stage.getAllByRole("img", { name: "New Point 3" })).toHaveLength(1);
  expect(screen.getByText(/\(x 0\.10 · y 0\.20\)\./)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
  await waitFor(() => expect(posted(calls)).toHaveLength(1));
  expect(posted(calls)[0]?.body).toEqual({
    body: "My text",
    version: 2,
    anchor: { kind: "point", x: 0.1, y: 0.2 },
  });
});

test("a click beside the image places no point; the tool stays active and says so", async () => {
  const { stage, stageElement } = await open();
  fireEvent.click(toolButton());
  tap(stageElement, 400, 50); // the image starts at y = 100
  expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();
  expect(toolButton().getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("The point is outside the image.")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
});

test("dragging pans even with the tool and places no point", async () => {
  const { stage, stageElement } = await open();
  fireEvent.click(screen.getByRole("button", { name: "Actual size (1:1)" }));
  fireEvent.click(toolButton());
  const init = { pointerId: 1, pointerType: "mouse", button: 0 };
  fireEvent.pointerDown(stageElement, { ...init, clientX: 400, clientY: 300 });
  fireEvent.pointerMove(stageElement, { ...init, clientX: 450, clientY: 300 });
  fireEvent.pointerUp(stageElement, { ...init, clientX: 450, clientY: 300 });
  expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();
  expect(toolButton().getAttribute("aria-pressed")).toBe("true");
});

test("the same point lands at the same relative spot at 1×, 3× and 1:1 (tolerance 0.005)", async () => {
  const { calls, stage, stageElement } = await open();
  const marker = await stage.findByRole("button", { name: /^Point 1:/ });
  const zooms = [
    () => {},
    () => {
      for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    },
    () => fireEvent.click(screen.getByRole("button", { name: "Actual size (1:1)" })),
  ];
  for (const zoom of zooms) {
    zoom();
    // The first thread's marker is at (0.61 | 0.56): clicking there means placing the same point.
    const [x, y] = [Number.parseFloat(marker.style.left), Number.parseFloat(marker.style.top)];
    fireEvent.click(toolButton());
    tap(stageElement, x, y);
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    fireEvent.change(editorField(), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull());
  }
  const anchors = posted(calls).map((call) => call.body?.anchor as { x: number; y: number });
  expect(anchors).toHaveLength(3);
  for (const anchor of anchors) {
    expect(Math.abs(anchor.x - 0.61)).toBeLessThanOrEqual(0.005);
    expect(Math.abs(anchor.y - 0.56)).toBeLessThanOrEqual(0.005);
  }
});

test("if a thread's marker is outside the visible area, the header pans the image to it and focuses it", async () => {
  const { stage, stageElement } = await open();
  await stage.findByRole("button", { name: /^Point 1:/ });
  // 1:1 and pushed all the way left (the image moves left): point 2 (0.1 | 0.2) is 100 px left of the frame.
  fireEvent.click(screen.getByRole("button", { name: "Actual size (1:1)" }));
  stageElement.focus();
  for (let i = 0; i < 12; i++) fireEvent.keyDown(stageElement, { key: "ArrowRight" });
  expect(stage.queryByRole("button", { name: /^Point 2/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /^1 resolved thread/ }));
  fireEvent.click(
    within(threadOf("Left edge frayed")).getByRole("button", {
      name: "Show Point 2 in the image",
    }),
  );
  const marker = await stage.findByRole("button", { name: /^Point 2/ });
  await waitFor(() => expect(document.activeElement).toBe(marker));
  // The image moved right as far as it could (up to its left edge): the point is at (100 | 150).
  expect([marker.style.left, marker.style.top]).toEqual(["100px", "150px"]);
});

test("switching the version drops the placed point and its editor", async () => {
  const { stage, stageElement } = await open();
  fireEvent.click(toolButton());
  tap(stageElement, 488, 324);
  await stage.findByRole("img", { name: "New Point 3" });
  expect(editorField()).toBeTruthy();

  fireEvent.click(screen.getByRole("link", { name: "Version 1" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull());
  expect(screen.queryByRole("img", { name: /^New Point/ })).toBeNull();
  // Back on version 2 the point is not there again.
  fireEvent.click(screen.getByRole("link", { name: "Version 2" }));
  await stage.findByRole("button", { name: /^Point 1:/ });
  expect(screen.queryByRole("img", { name: /^New Point/ })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
});

describe("placing a point by keyboard", () => {
  const key = (element: HTMLElement, name: string, init: KeyboardEventInit = {}) =>
    fireEvent.keyDown(element, { key: name, ...init });

  test("P opens the tool, arrows move the crosshair (Shift: bigger steps), Enter places the point", async () => {
    const { calls, stage, stageElement } = await open();
    stageElement.focus();
    expect(stageElement.getAttribute("aria-keyshortcuts")).toContain("P");
    expect(key(stageElement, "p")).toBe(false); // handled: the key stays with the stage
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    // The crosshair starts in the middle of the visible image and is announced.
    expect(screen.getByText("Crosshair at x 0.50 · y 0.50")).toBeTruthy();

    key(stageElement, "ArrowRight", { shiftKey: true }); // 32 px
    key(stageElement, "ArrowDown"); // 4 px
    key(stageElement, "ArrowDown");
    expect(screen.getByText("Crosshair at x 0.54 · y 0.52")).toBeTruthy();
    // The image stays where it is: the arrows now belong to the crosshair.
    expect(stage.getByRole("button", { name: /^Point 1:/ }).style.left).toBe("488px");

    key(stageElement, "Enter");
    const draft = stage.getByRole("img", { name: "New Point 3" });
    expect(draft.style.left).toBe("432px");
    expect(draft.style.top).toBe("308px");
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(screen.getByText(/\(x 0\.54 · y 0\.52\)\./)).toBeTruthy();

    fireEvent.change(editorField(), { target: { value: "Here" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    expect(posted(calls)[0]?.body?.anchor).toEqual({ kind: "point", x: 0.54, y: 0.52 });
  });

  test("Esc cancels the tool, P switches it off again; without the tool the arrows belong to the image", async () => {
    const { stage, stageElement } = await open();
    stageElement.focus();
    fireEvent.click(screen.getByRole("button", { name: "Actual size (1:1)" }));
    const before = stage.getByRole("button", { name: /^Point 1:/ }).style.left;

    key(stageElement, "p");
    key(stageElement, "ArrowLeft"); // moves the crosshair, not the image
    expect(stage.getByRole("button", { name: /^Point 1:/ }).style.left).toBe(before);
    expect(key(stageElement, "Escape")).toBe(false);
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");
    expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();

    key(stageElement, "p");
    key(stageElement, "P", { shiftKey: true });
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");

    // Without the tool an arrow pans the image as before.
    key(stageElement, "ArrowLeft");
    expect(stage.getByRole("button", { name: /^Point 1:/ }).style.left).not.toBe(before);
  });

  test("holding P does not toggle the tool at the key-repeat rate", async () => {
    const { stageElement } = await open();
    stageElement.focus();
    key(stageElement, "p");
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    for (let i = 0; i < 5; i++) key(stageElement, "p", { repeat: true });
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
  });

  test("the crosshair stays within the image; Enter without the tool does nothing", async () => {
    const { stage, stageElement } = await open();
    stageElement.focus();
    key(stageElement, "Enter");
    expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();

    key(stageElement, "p");
    for (let i = 0; i < 40; i++) key(stageElement, "ArrowUp", { shiftKey: true });
    key(stageElement, "Enter");
    // At the top: the image's upper edge (y = 100 in the frame), not above.
    expect(stage.getByRole("img", { name: "New Point 3" }).style.top).toBe("100px");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Ghost points from earlier versions
// ---------------------------------------------------------------------------------------------------------------

const ALEX = { id: "u1", handle: "alex", name: "Alex", kind: "human" } as const;
/** On version 1: an open point, one that version 2 fixes, and one resolved without a version. */
const OPEN_ON_V1 = comment(HULL.id, "g1", {
  version: 1,
  author: ALEX,
  body: "Too dark on the hull",
  anchor: { kind: "point", x: 0.3, y: 0.4 },
  createdAt: "2026-01-03T10:00:00.000Z",
});
const FIXED_IN_V2 = comment(HULL.id, "g2", {
  version: 1,
  body: "Logo missing",
  anchor: { kind: "point", x: 0.7, y: 0.2 },
  state: "resolved",
  resolvedInVersion: 2,
  createdAt: "2026-01-03T11:00:00.000Z",
});
const DONE_ON_V1 = comment(HULL.id, "g3", {
  version: 1,
  body: "Resolved long ago",
  anchor: { kind: "point", x: 0.9, y: 0.9 },
  state: "resolved",
  resolvedInVersion: null,
  createdAt: "2026-01-03T12:00:00.000Z",
});
const WITH_GHOSTS = { comments: [OPEN_ON_V1, FIXED_IN_V2, DONE_ON_V1, ONE, TWO, PLAIN] };

describe("ghost points", () => {
  test("open points of earlier versions, and those resolved only in this version, appear dashed on the new one", async () => {
    const { stage } = await open(WITH_GHOSTS);

    const open1 = await stage.findByRole("button", {
      name: "Point 1 from v1: Too dark on the hull",
    });
    // (0.3 | 0.4) in the image is (240 | 260) in the frame.
    expect([open1.style.left, open1.style.top]).toEqual(["240px", "260px"]);
    expect(open1.className).toContain("border-dashed");
    const fixed = stage.getByRole("button", {
      name: "Point 2 from v1, resolved in this version: Logo missing",
    });
    expect([fixed.style.left, fixed.style.top]).toEqual(["560px", "180px"]);
    expect(fixed.getAttribute("data-state")).toBe("resolved");
    // The small label tells sighted users too: from v1. A point resolved long ago is not a ghost.
    expect(open1.textContent).toContain("v1");
    expect(stage.queryByRole("button", { name: /Resolved long ago/ })).toBeNull();
    // The version's real markers next to them are unchanged, and a ghost is neither pressed nor a thread in the panel.
    expect(stage.getByRole("button", { name: /^Point 1: Rust/ }).className).not.toContain("dashed");
    expect(open1.getAttribute("aria-pressed")).toBeNull();
    expect(screen.queryByText("Too dark on the hull")).toBeNull();
  });

  test("a toggle hides and shows them", async () => {
    const { stage } = await open(WITH_GHOSTS);
    await stage.findByRole("button", { name: /^Point 1 from v1/ });
    const toggle = screen.getByRole("button", { name: "Points from earlier versions" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(stage.queryByRole("button", { name: /from v1/ })).toBeNull();
    // The version's markers stay.
    expect(stage.getByRole("button", { name: /^Point 1: Rust/ })).toBeTruthy();

    fireEvent.click(toggle);
    expect(stage.getAllByRole("button", { name: /from v1/ })).toHaveLength(2);
  });

  test("a ghost is read-only: a click shows the comment with a link to its version, nothing can be changed", async () => {
    const { stage } = await open(WITH_GHOSTS);
    const ghost = await stage.findByRole("button", { name: /^Point 1 from v1/ });
    expect(ghost.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(ghost);
    expect(ghost.getAttribute("aria-expanded")).toBe("true");
    const card = within(ghost.nextElementSibling as HTMLElement);
    expect(card.getByText("Too dark on the hull")).toBeTruthy();
    expect(card.getByText("From version 1, read only.")).toBeTruthy();
    expect(card.getByRole("link", { name: "Version 1" }).getAttribute("href")).toContain("v=1");
    expect(card.queryByRole("button")).toBeNull();

    // Clicking again or tapping the image closes the card.
    fireEvent.click(ghost);
    expect(ghost.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(ghost);
    tap(screen.getByRole("application", { name: "Image view: Hull" }), 700, 500);
    expect(ghost.getAttribute("aria-expanded")).toBe("false");
    expect(stage.queryByText("Too dark on the hull")).toBeNull();
  });

  test("on the version the points come from, they are real markers, and there are no ghosts and no toggle", async () => {
    const { stage } = await open(WITH_GHOSTS, "/p/moonbase/a/hull?v=1");
    expect(
      await stage.findByRole("button", { name: "Point 1: Too dark on the hull" }),
    ).toBeTruthy();
    expect(stage.getAllByRole("button", { name: /^Point \d/ })).toHaveLength(3);
    expect(stage.queryByRole("button", { name: /from v1/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Points from earlier versions" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Text: commenting on lines
// ---------------------------------------------------------------------------------------------------------------

// The text viewer loads its chunk cold the first time; on a slow runner that takes a few seconds.
describe("lines in text", { timeout: 30_000 }, () => {
  const NOTES = hit("moonbase", "Notes", { type: "text", currentVersion: 1, openComments: 2 });
  const file = (path: string, mime = "text/plain") => ({
    path,
    sha256: "a".repeat(64),
    role: "main" as const,
    size: 200,
    mime,
  });
  const SOURCE = [
    "extends Node",
    "",
    "func _ready():",
    "\tprint(1)",
    "\tprint(2)",
    "",
    "func _process(delta):",
    "\tpass",
  ].join("\n");
  const RANGE = comment(NOTES.id, "t1", {
    version: 1,
    body: "This function is too long",
    anchor: { kind: "lines", from: 3, to: 5, quote: "func _ready():" },
    createdAt: "2026-01-03T10:00:00.000Z",
  });
  const ONE_LINE = comment(NOTES.id, "t2", {
    version: 1,
    body: "A type is missing here",
    anchor: { kind: "lines", from: 7 },
    state: "resolved",
    resolvedInVersion: null,
    createdAt: "2026-01-03T11:00:00.000Z",
  });

  /** Opens the asset as a text file; the content comes from the file's URL, everything else from the fake server. */
  async function openText(
    text = SOURCE,
    path = "notes.txt",
    extra: Partial<FakeState> = {},
    rendered = false,
  ) {
    const mime = path.endsWith(".md")
      ? "text/markdown"
      : path.endsWith(".dat")
        ? "application/octet-stream"
        : "text/plain";
    const calls = fakeServer({
      loggedIn: true,
      projects: [SPACE],
      assets: [NOTES],
      versions: { [NOTES.id]: [version(NOTES.id, 1, { files: [file(path, mime)] })] },
      comments: [RANGE, ONE_LINE],
      ...extra,
    });
    const fake = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        // Not via `new Request`: the request's signal comes from jsdom and does not fit Node's `Request`.
        const address = input instanceof Request ? input.url : String(input);
        return /\/versions\/\d+\/files\//.test(address) ? new Response(text) : fake(input, init);
      }),
    );
    renderApp("/p/moonbase/a/notes");
    // Rendered Markdown has no “Content” region (it has no lines).
    await screen.findByRole("region", { name: "Text viewer" }, { timeout: 15_000 });
    const code = rendered
      ? (null as unknown as HTMLElement)
      : await screen.findByRole("region", { name: `Content of ${path}` });
    const comments = within(await screen.findByRole("region", { name: "Comments" }));
    await waitFor(() => expect(comments.queryByRole("status", { name: "Loading …" })).toBeNull());
    return { calls, code, codeQueries: within(code), comments };
  }
  const lineOf = (code: HTMLElement, n: number) =>
    code.querySelector(`.code-line[data-line="${n}"]`) as HTMLElement;
  const numberOf = (code: HTMLElement, n: number) =>
    lineOf(code, n).querySelector(".line-no") as HTMLElement;

  test("clicking a line number selects the line, Shift-click a range; the bar names it", async () => {
    const { code } = await openText();
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();

    fireEvent.click(numberOf(code, 3));
    const bar = within(screen.getByRole("group", { name: "Selected lines" }));
    expect((bar.getByLabelText("From line") as HTMLInputElement).value).toBe("3");
    expect((bar.getByLabelText("To line") as HTMLInputElement).value).toBe("3");
    expect(bar.getByRole("button", { name: "Comment on Line 3" })).toBeTruthy();
    expect(lineOf(code, 3).dataset.tint).toBe("selection");
    expect(lineOf(code, 4).dataset.tint).toBeUndefined();

    fireEvent.click(numberOf(code, 5), { shiftKey: true });
    expect((bar.getByLabelText("To line") as HTMLInputElement).value).toBe("5");
    expect(bar.getByRole("button", { name: "Comment on Lines 3–5" })).toBeTruthy();
    expect([3, 4, 5].map((n) => lineOf(code, n).dataset.tint)).toEqual([
      "selection",
      "selection",
      "selection",
    ]);
    expect(lineOf(code, 6).dataset.tint).toBeUndefined();

    // The same line again (selected alone) clears it; the bar disappears.
    fireEvent.click(numberOf(code, 7));
    fireEvent.click(numberOf(code, 7));
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();
  });

  test("“Comment on lines” opens the editor with the anchor: from, to and the marked text", async () => {
    const { calls, code } = await openText();
    fireEvent.click(numberOf(code, 3));
    fireEvent.click(numberOf(code, 5), { shiftKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Comment on Lines 3–5" }));

    // The editor has the focus and names the lines; they stay marked in the text, the selection bar is closed.
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(screen.getByText(/\(Lines 3–5\)\./)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();
    expect([3, 5, 6].map((n) => lineOf(code, n).dataset.tint)).toEqual([
      "draft",
      "draft",
      undefined,
    ]);

    fireEvent.change(editorField(), { target: { value: "Too long" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    const noteComments = `POST /assets/${NOTES.id}/comments`;
    await waitFor(() =>
      expect(calls.filter((call) => call.route === noteComments)).toHaveLength(1),
    );
    expect(calls.find((call) => call.route === noteComments)?.body).toEqual({
      body: "Too long",
      version: 1,
      anchor: { kind: "lines", from: 3, to: 5, quote: "func _ready():\n\tprint(1)\n\tprint(2)" },
    });
    // Afterwards the marking is gone; a marker sits in the line-number column.
    await within(lineOf(code, 3)).findByRole("button", { name: "Lines 3–5: Too long" });
    expect(lineOf(code, 3).dataset.tint).toBeUndefined();
  });

  test("Cancel removes the marking of the lines", async () => {
    const { code } = await openText();
    fireEvent.click(numberOf(code, 2));
    fireEvent.click(screen.getByRole("button", { name: "Comment on Line 2" }));
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(lineOf(code, 2).dataset.tint).toBe("draft");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(lineOf(code, 2).dataset.tint).toBeUndefined();
  });

  test("by keyboard too: the toolbar button opens the bar, the lines can be typed in", async () => {
    const { calls, code } = await openText();
    fireEvent.click(screen.getByRole("button", { name: "Comment on lines" }));
    const bar = within(screen.getByRole("group", { name: "Selected lines" }));
    fireEvent.change(bar.getByLabelText("From line"), { target: { value: "4" } });
    fireEvent.change(bar.getByLabelText("To line"), { target: { value: "5" } });
    expect(bar.getByRole("button", { name: "Comment on Lines 4–5" })).toBeTruthy();
    expect([4, 5].map((n) => lineOf(code, n).dataset.tint)).toEqual(["selection", "selection"]);
    // Numbers that are too big stop at the last line; an end before the start moves the start.
    fireEvent.change(bar.getByLabelText("To line"), { target: { value: "99" } });
    expect((bar.getByLabelText("To line") as HTMLInputElement).value).toBe("8");
    fireEvent.change(bar.getByLabelText("To line"), { target: { value: "2" } });
    expect((bar.getByLabelText("From line") as HTMLInputElement).value).toBe("2");

    fireEvent.submit(screen.getByRole("group", { name: "Selected lines" }));
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(screen.getByText(/\(Line 2\)\./)).toBeTruthy();
    fireEvent.change(editorField(), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.route === `POST /assets/${NOTES.id}/comments`),
      ).toHaveLength(1),
    );
    // An empty line has no quote (`quote` must not be empty).
    expect(
      calls.find((call) => call.route === `POST /assets/${NOTES.id}/comments`)?.body?.anchor,
    ).toEqual({
      kind: "lines",
      from: 2,
    });
  });

  test("markers sit in the line-number column; a click selects the thread, the thread highlights its lines", async () => {
    const { code, comments } = await openText();
    const marker = within(lineOf(code, 3)).getByRole("button", {
      name: "Lines 3–5: This function is too long",
    });
    expect(marker.textContent).toBe("1");
    // The second thread (resolved) has number 2 and sits at its line.
    const done = within(lineOf(code, 7)).getByRole("button", {
      name: "Line 7 (resolved): A type is missing here",
    });
    expect(done.textContent).toContain("2");

    fireEvent.click(marker);
    const item = (await comments.findByText("This function is too long")).closest(
      "li",
    ) as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(item));
    expect(marker.getAttribute("aria-pressed")).toBe("true");
    expect([3, 4, 5, 6].map((n) => lineOf(code, n).dataset.tint)).toEqual([
      "thread",
      "thread",
      "thread",
      undefined,
    ]);
    // In the panel, instead of a snippet, the start of the marked text is shown.
    expect(within(item).getByText("Lines 3–5")).toBeTruthy();
    expect(within(item).getByText("func _ready():")).toBeTruthy();
    expect(within(item).queryByRole("img", { hidden: true })).toBeNull();

    // The header moves the focus back to the marker.
    fireEvent.click(within(item).getByRole("button", { name: "Show Lines 3–5 in the text" }));
    await waitFor(() => expect(document.activeElement).toBe(marker));
  });

  test("Markdown: only the source view knows lines; the rendered view shows no markers and points there", async () => {
    await openText("# Title\n\nText\n", "notes.md", {}, true);
    expect(document.querySelector(".code-line")).toBeNull();
    expect(screen.queryByRole("button", { name: "Comment on lines" })).toBeNull();
    expect(screen.getByText("Comments on lines are shown in the source view.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    const source = screen.getByRole("region", { name: "Content of notes.md" });
    expect(source.querySelector(".code-line")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Comment on lines" })).toBeTruthy();
    expect(within(lineOf(source, 3)).getByRole("button", { name: /^Lines 3–5:/ })).toBeTruthy();
  });

  test("a number field of the bar can be cleared and retyped; on leaving, the selection applies again", async () => {
    const { code } = await openText();
    fireEvent.click(numberOf(code, 3));
    fireEvent.click(numberOf(code, 5), { shiftKey: true });
    const to = screen.getByLabelText("To line") as HTMLInputElement;
    fireEvent.change(to, { target: { value: "" } });
    expect(to.value).toBe("");
    // While the field is empty the selection stays; the bar still names it.
    expect(screen.getByRole("button", { name: "Comment on Lines 3–5" })).toBeTruthy();
    fireEvent.change(to, { target: { value: "6" } });
    expect(to.value).toBe("6");
    expect(screen.getByRole("button", { name: "Comment on Lines 3–6" })).toBeTruthy();
    fireEvent.change(to, { target: { value: "" } });
    fireEvent.blur(to);
    expect(to.value).toBe("6");
  });

  test("a file the server does not know as text (asset set to “Text”) gets no line comments", async () => {
    // `deriveAssetType` decides from MIME type and extension; a `lines` anchor would not fit otherwise (422 `anchor_invalid`).
    const { code } = await openText(SOURCE, "notes.dat");
    expect(code.querySelectorAll(".code-line").length).toBe(8);
    expect(screen.queryByRole("button", { name: "Comment on lines" })).toBeNull();
    fireEvent.click(numberOf(code, 2));
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();
    expect(within(lineOf(code, 3)).queryByRole("button")).toBeNull();
  });

  test("indented JSON has different lines than the file: there are no line comments for it", async () => {
    const { code } = await openText('{"a":1,"b":[1,2]}', "data.json", { comments: [] });
    expect(code.querySelectorAll(".code-line").length).toBeGreaterThan(1);
    expect(screen.queryByRole("button", { name: "Comment on lines" })).toBeNull();
    fireEvent.click(numberOf(code, 2));
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();
    expect(screen.getByText(/comments on lines are not available/)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Keyboard help
// ---------------------------------------------------------------------------------------------------------------

test("the keyboard help lists P; since it applies only in the image view, it does nothing outside", async () => {
  await open();
  // Outside the stage P belongs to nobody: the tool does not open.
  fireEvent.keyDown(document.body, { key: "p" });
  expect(toolButton().getAttribute("aria-pressed")).toBe("false");

  fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  const entry = help.getByText("p").closest("div") as HTMLElement;
  expect(
    within(entry).getByText(
      "In the image view: place a point (arrow keys move, Enter sets it, Esc cancels)",
    ),
  ).toBeTruthy();
  // The page's other shortcuts are still listed.
  expect(help.getByText("Write a comment")).toBeTruthy();
});

// ---------------------------------------------------------------------------------------------------------------
// Candidate single view
// ---------------------------------------------------------------------------------------------------------------

describe("candidate single view", () => {
  const SET = hit("moonbase", "Anchor Run", {
    id: "set1",
    kind: "candidate_set",
    currentVersion: 3,
  });
  const CANDIDATES = [1, 2, 3].map((n) => candidate("set1", n, { metadata: SIZE }));
  const ON_FIRST = comment(SET.id, "k1", {
    version: 1,
    body: "Too dark on the hull",
    anchor: { kind: "point", x: 0.3, y: 0.4 },
  });

  async function openCandidate(n: number) {
    const calls = fakeServer({
      loggedIn: true,
      projects: [SPACE],
      assets: [SET],
      versions: { set1: CANDIDATES },
      comments: [ON_FIRST],
    });
    renderApp(`/p/moonbase/sets/anchor-run?c=${n}`);
    await screen.findByRole("heading", { name: `Candidate ${n} of 3`, level: 2 });
    const stageElement = await screen.findByRole("application", {
      name: `Image view: Candidate ${n} of Anchor Run`,
    });
    return { calls, stageElement, stage: within(stageElement) };
  }

  test("markers and tool apply in the single view; other candidates' points are not ghosts (they are not versions)", async () => {
    const { stage } = await openCandidate(2);
    await screen.findByRole("button", { name: "Place a point" });
    expect(stage.queryByRole("button", { name: /^Point/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Points from earlier versions" })).toBeNull();
  });

  test("the marker is on the candidate itself, and a new point belongs to this candidate", async () => {
    const first = await openCandidate(1);
    expect(
      await first.stage.findByRole("button", { name: "Point 1: Too dark on the hull" }),
    ).toBeTruthy();
    cleanup();

    const { calls, stage, stageElement } = await openCandidate(2);
    fireEvent.click(await screen.findByRole("button", { name: "Place a point" }));
    tap(stageElement, 488, 324);
    await stage.findByRole("img", { name: "New Point 1" });
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    fireEvent.change(editorField(), { target: { value: "Here too" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.route === "POST /assets/set1/comments")).toHaveLength(1),
    );
    expect(calls.find((call) => call.route === "POST /assets/set1/comments")?.body).toEqual({
      body: "Here too",
      version: 2,
      anchor: { kind: "point", x: 0.61, y: 0.56 },
    });
    await stage.findByRole("button", { name: "Point 1: Here too" });
  });
});
