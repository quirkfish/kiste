// Anchored comments per role (F-72, ADR 0016): markers, ghost points and selecting a thread are reading and stay
// available to everyone; only placing (the “Place a point” tool, `P`, selecting lines) needs the commenter role.
import type { ProjectRole } from "@quirkfish/kiste-api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { roleLoaded } from "./test-roles";
import { comment, fakeServer, hit, project, renderApp, version } from "./test-utils";

const HULL = hit("moonbase", "Hull", { currentVersion: 2 });
/** 1000 × 500 pixels, fitted into the 800 × 600 frame. */
const SIZE = { auto: { image: { width: 1000, height: 500, format: "png" } } };
const POINT = comment(HULL.id, "p1", {
  version: 2,
  body: "Rust too orange",
  anchor: { kind: "point", x: 0.61, y: 0.56 },
  anchorPx: { x: 610, y: 280 },
});
const GHOST = comment(HULL.id, "g1", {
  version: 1,
  body: "Too dark on the hull",
  anchor: { kind: "point", x: 0.2, y: 0.3 },
  anchorPx: { x: 200, y: 150 },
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

const asRoleIn = (role: ProjectRole) => ({
  me: { isAdmin: false },
  projects: [project("moonbase", { name: "Moonbase", role })],
});

/** Opens the image (version 2, one point, one ghost point from version 1) and waits until the role is known. */
async function openImage(role: ProjectRole) {
  fakeServer({
    loggedIn: true,
    ...asRoleIn(role),
    assets: [HULL],
    versions: {
      [HULL.id]: [version(HULL.id, 1, { metadata: SIZE }), version(HULL.id, 2, { metadata: SIZE })],
    },
    comments: [GHOST, POINT],
  });
  renderApp("/p/moonbase/a/hull");
  const stageElement = await screen.findByRole("application", { name: "Image view: Hull" });
  const stage = within(stageElement);
  await stage.findByRole("button", { name: "Point 1: Rust too orange" });
  await roleLoaded("Moonbase");
  return { stage, stageElement };
}

test("viewer: markers, ghost points and selecting a thread remain; tool, P and the shortcut help entry are missing", async () => {
  const { stage, stageElement } = await openImage("viewer");
  expect(screen.queryByRole("button", { name: "Place a point" })).toBeNull();
  expect(stageElement.getAttribute("aria-keyshortcuts")).not.toContain("P");

  // P on the stage does nothing: no crosshair, no tool hint.
  fireEvent.keyDown(stageElement, { key: "p" });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(stageElement.className).not.toContain("cursor-crosshair");
  expect(screen.queryByText(/Click or tap the image to place a point/)).toBeNull();

  // The ghost point is there and can be expanded; so is the ghost-point toggle.
  const ghost = stage.getByRole("button", { name: /^Point 1 from v1/ });
  fireEvent.click(ghost);
  expect(ghost.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: "Points from earlier versions" })).toBeTruthy();

  // Clicking the marker selects the thread in the panel.
  const marker = stage.getByRole("button", { name: "Point 1: Rust too orange" });
  fireEvent.click(marker);
  const thread = screen.getByText("Rust too orange", { selector: "p, p *" }).closest("li");
  await waitFor(() => expect(thread?.getAttribute("aria-current")).toBe("true"));
  expect(marker.getAttribute("aria-pressed")).toBe("true");

  // The help does not list P.
  fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.queryByText(/In the image view: place a point/)).toBeNull();
});

test("counter-check as commenter: tool present, P on the stage starts it, the help lists it", async () => {
  const { stageElement } = await openImage("commenter");
  const tool = screen.getByRole("button", { name: "Place a point" });
  expect(stageElement.getAttribute("aria-keyshortcuts")).toContain("P");

  fireEvent.keyDown(stageElement, { key: "p" });
  await waitFor(() => expect(tool.getAttribute("aria-pressed")).toBe("true"));
  expect(stageElement.className).toContain("cursor-crosshair");

  fireEvent.keyDown(stageElement, { key: "Escape" });
  fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.getByText(/In the image view: place a point/)).toBeTruthy();
});

// The text viewer loads its chunk cold the first time; on a slow runner that takes a few seconds.
describe("lines in text", { timeout: 30_000 }, () => {
  const NOTES = hit("moonbase", "Notes", { type: "text", currentVersion: 1 });
  const TEXT = ["extends Node", "", "func _ready():", "\tprint(1)"].join("\n");
  const RANGE = comment(NOTES.id, "t1", {
    version: 1,
    body: "This function is too long",
    anchor: { kind: "lines", from: 3, to: 4, quote: "func _ready():" },
  });

  async function openText(role: ProjectRole) {
    fakeServer({
      loggedIn: true,
      ...asRoleIn(role),
      assets: [NOTES],
      versions: {
        [NOTES.id]: [
          version(NOTES.id, 1, {
            files: [
              {
                path: "notes.txt",
                sha256: "a".repeat(64),
                role: "main",
                size: 50,
                mime: "text/plain",
              },
            ],
          }),
        ],
      },
      comments: [RANGE],
    });
    const fake = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const address = input instanceof Request ? input.url : String(input);
        return /\/versions\/\d+\/files\//.test(address) ? new Response(TEXT) : fake(input, init);
      }),
    );
    renderApp("/p/moonbase/a/notes");
    const code = await screen.findByRole(
      "region",
      { name: "Content of notes.txt" },
      { timeout: 15_000 },
    );
    await roleLoaded("Moonbase");
    const line = (n: number) => code.querySelector(`.code-line[data-line="${n}"]`) as HTMLElement;
    return { code, line };
  }

  test("viewer: the lines marker remains and selects the thread; lines cannot be selected", async () => {
    const { code, line } = await openText("viewer");
    const marker = await within(line(3)).findByRole("button", {
      name: "Lines 3–4: This function is too long",
    });
    expect(screen.queryByRole("button", { name: "Comment on lines" })).toBeNull();
    expect(code.querySelector(".code-lines")?.hasAttribute("data-commentable")).toBe(false);

    fireEvent.click(line(1).querySelector(".line-no") as HTMLElement);
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();

    fireEvent.click(marker);
    const thread = screen
      .getByText("This function is too long", { selector: "p, p *" })
      .closest("li");
    await waitFor(() => expect(thread?.getAttribute("aria-current")).toBe("true"));
  });

  test("counter-check as commenter: lines can be selected", async () => {
    const { line } = await openText("commenter");
    expect(screen.getByRole("button", { name: "Comment on lines" })).toBeTruthy();
    fireEvent.click(line(1).querySelector(".line-no") as HTMLElement);
    expect(screen.getByRole("group", { name: "Selected lines" })).toBeTruthy();
  });
});
