// Verortete Kommentare je Rolle (#190, F-72, ADR 0016): Marker, Geisterpunkte und die Wahl eines Threads sind Lesen und
// bleiben für alle; nur das Setzen (Werkzeug „Punkt setzen“, `P`, Zeilen wählen) braucht die Rolle Kommentator.
import type { ProjectRole } from "@kiste/api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { roleLoaded } from "./test-roles";
import { comment, fakeServer, hit, project, renderApp, version } from "./test-utils";

const HULL = hit("space-boys", "Hull", { currentVersion: 2 });
/** 1000 × 500 Pixel, eingepasst in den Rahmen von 800 × 600. */
const SIZE = { auto: { image: { width: 1000, height: 500, format: "png" } } };
const POINT = comment(HULL.id, "p1", {
  version: 2,
  body: "Rost zu orange",
  anchor: { kind: "point", x: 0.61, y: 0.56 },
  anchorPx: { x: 610, y: 280 },
});
const GHOST = comment(HULL.id, "g1", {
  version: 1,
  body: "Zu dunkel am Rumpf",
  anchor: { kind: "point", x: 0.2, y: 0.3 },
  anchorPx: { x: 200, y: 150 },
});

beforeEach(() => {
  // Der Rahmen des Viewers hat in jsdom keine Größe; hier misst er 800 × 600.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  Element.prototype.setPointerCapture = vi.fn(); // jsdom kennt es nicht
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
  projects: [project("space-boys", { name: "Space Boys", role })],
});

/** Öffnet das Bild (Version 2, ein Punkt, ein Geisterpunkt aus Version 1) und wartet, bis die Rolle bekannt ist. */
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
  renderApp("/p/space-boys/a/hull");
  const stageElement = await screen.findByRole("application", { name: "Image view: Hull" });
  const stage = within(stageElement);
  await stage.findByRole("button", { name: "Point 1: Rost zu orange" });
  await roleLoaded("Space Boys");
  return { stage, stageElement };
}

test("Betrachter: Marker, Geisterpunkte und die Wahl eines Threads bleiben; Werkzeug, P und Kürzelhilfe fehlen", async () => {
  const { stage, stageElement } = await openImage("viewer");
  expect(screen.queryByRole("button", { name: "Place a point" })).toBeNull();
  expect(stageElement.getAttribute("aria-keyshortcuts")).not.toContain("P");

  // P auf der Bühne setzt nichts in Gang: kein Fadenkreuz, kein Hinweis zum Werkzeug.
  fireEvent.keyDown(stageElement, { key: "p" });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(stageElement.className).not.toContain("cursor-crosshair");
  expect(screen.queryByText(/Click or tap the image to place a point/)).toBeNull();

  // Der Geisterpunkt ist da und lässt sich aufklappen; der Schalter für Geisterpunkte auch.
  const ghost = stage.getByRole("button", { name: /^Point 1 from v1/ });
  fireEvent.click(ghost);
  expect(ghost.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: "Points from earlier versions" })).toBeTruthy();

  // Ein Klick auf den Marker wählt den Thread im Panel.
  const marker = stage.getByRole("button", { name: "Point 1: Rost zu orange" });
  fireEvent.click(marker);
  const thread = screen.getByText("Rost zu orange", { selector: "p, p *" }).closest("li");
  await waitFor(() => expect(thread?.getAttribute("aria-current")).toBe("true"));
  expect(marker.getAttribute("aria-pressed")).toBe("true");

  // In der Hilfe steht P nicht.
  fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.queryByText(/In the image view: place a point/)).toBeNull();
});

test("Gegenprobe als Kommentator: Werkzeug da, P auf der Bühne startet es, die Hilfe führt es auf", async () => {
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

// Der Text-Viewer lädt seinen Chunk beim ersten Mal kalt; auf dem NAS-Runner dauert das einige Sekunden.
describe("Zeilen im Text", { timeout: 30_000 }, () => {
  const NOTES = hit("space-boys", "Notes", { type: "text", currentVersion: 1 });
  const TEXT = ["extends Node", "", "func _ready():", "\tprint(1)"].join("\n");
  const RANGE = comment(NOTES.id, "t1", {
    version: 1,
    body: "Diese Funktion ist zu lang",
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
    renderApp("/p/space-boys/a/notes");
    const code = await screen.findByRole(
      "region",
      { name: "Content of notes.txt" },
      { timeout: 15_000 },
    );
    await roleLoaded("Space Boys");
    const line = (n: number) => code.querySelector(`.code-line[data-line="${n}"]`) as HTMLElement;
    return { code, line };
  }

  test("Betrachter: der Marker der Zeilen bleibt und wählt den Thread; Zeilen wählen lässt sich nicht", async () => {
    const { code, line } = await openText("viewer");
    const marker = await within(line(3)).findByRole("button", {
      name: "Lines 3–4: Diese Funktion ist zu lang",
    });
    expect(screen.queryByRole("button", { name: "Comment on lines" })).toBeNull();
    expect(code.querySelector(".code-lines")?.hasAttribute("data-commentable")).toBe(false);

    fireEvent.click(line(1).querySelector(".line-no") as HTMLElement);
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();

    fireEvent.click(marker);
    const thread = screen
      .getByText("Diese Funktion ist zu lang", { selector: "p, p *" })
      .closest("li");
    await waitFor(() => expect(thread?.getAttribute("aria-current")).toBe("true"));
  });

  test("Gegenprobe als Kommentator: Zeilen lassen sich wählen", async () => {
    const { line } = await openText("commenter");
    expect(screen.getByRole("button", { name: "Comment on lines" })).toBeTruthy();
    fireEvent.click(line(1).querySelector(".line-no") as HTMLElement);
    expect(screen.getByRole("group", { name: "Selected lines" })).toBeTruthy();
  });
});
