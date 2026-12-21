import { AnchorSchema } from "@kiste/core/anchors";
import type { RenditionList } from "@quirkfish/kiste-api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ModelSceneProps } from "@/components/asset-detail/model-scene";
import type { LoadedModel } from "@/lib/load-model";
import type { KeyControls, ModelStage } from "@/lib/model-view";
import type { Anchor, SurfaceAnchor } from "@/lib/pins";
import { candidate } from "./test-candidates";
import { comment } from "./test-comments";
import { type FakeState, fakeServer, hit, project, renderApp, version } from "./test-utils";

// Anchored comments on the 3D model (F-53): markers over the scene, the “Place a point” tool, restoring the camera. The
// maths (ray, projection, camera move) is in `model-anchor.test.ts`; here the page runs against the fake server and a
// scene without WebGL that provides its stage (`stage`) and reports `onFrame` like the real one does after each frame.

const fake = vi.hoisted(() => ({
  controls: {
    getAzimuthalAngle: () => 1,
    setAzimuthalAngle: vi.fn(),
    getPolarAngle: () => 1,
    setPolarAngle: vi.fn(),
    dollyIn: vi.fn(),
    dollyOut: vi.fn(),
    reset: vi.fn(),
  },
  stage: { cast: vi.fn(), project: vi.fn(), occluded: vi.fn(), restore: vi.fn() },
  onFrame: undefined as (() => void) | undefined,
  loadModel: vi.fn(),
  disposeModel: vi.fn(),
}));
vi.mock("@/components/asset-detail/model-scene", () => ({
  ModelScene: ({ turntable, controls, stage, onDrawn, onFrame }: ModelSceneProps) => {
    (controls as { current: KeyControls | null }).current = fake.controls;
    (stage as { current: ModelStage | null }).current = fake.stage;
    fake.onFrame = onFrame;
    useEffect(() => {
      onDrawn();
      onFrame();
    }, [onDrawn, onFrame]);
    return <div data-testid="scene" data-turntable={turntable} />;
  },
}));
vi.mock("@/lib/load-model", () => ({
  loadModel: fake.loadModel,
  disposeModel: fake.disposeModel,
}));

const camera = (position: number[], target = [0, 0, 0]) => ({ position, target, fov: 45 });
const spot = (
  position: number[],
  node: string | undefined,
  at = camera([3, 2, 4]),
  extra: Partial<SurfaceAnchor> = {},
): SurfaceAnchor => ({
  kind: "surface",
  position,
  normal: [0, 0, 1],
  ...(node !== undefined && { node }),
  camera: at,
  ...extra,
});

const SPACE = project("moonbase", { name: "Moonbase" });
const SHIP = hit("moonbase", "Ship", { type: "model", currentVersion: 2, openComments: 2 });
const glb = (assetId: string, number: number) =>
  version(assetId, number, {
    files: [
      {
        path: "ship.glb",
        sha256: `${number}`.repeat(64),
        role: "main",
        size: 896,
        mime: "model/gltf-binary",
      },
    ],
  });
const V1 = glb(SHIP.id, 1);
const V2 = glb(SHIP.id, 2);

const ONE = comment(SHIP.id, "p1", {
  version: 2,
  body: "Stern hull too narrow",
  anchor: spot([1.24, 0.31, -0.4], "Hull_Aft", camera([3, 2, 4])),
  createdAt: "2026-01-04T10:00:00.000Z",
});
const TWO = comment(SHIP.id, "p2", {
  version: 2,
  body: "Cabin too big",
  anchor: spot([0.18, 0.52, 0.02], "Cabin", camera([-3, 1, 2], [0.2, 0, 0])),
  state: "resolved",
  resolvedInVersion: null,
  createdAt: "2026-01-04T11:00:00.000Z",
});
const OLD = comment(SHIP.id, "p0", {
  version: 1,
  body: "Old point",
  anchor: spot([0, 0, 0.5], "Hull_Aft"),
  createdAt: "2026-01-03T10:00:00.000Z",
});
const PLAIN = comment(SHIP.id, "c3", {
  version: 2,
  body: "I like the texture.",
  createdAt: "2026-01-04T12:00:00.000Z",
});

/** What a click on the cube would yield: a spot on the +X side. */
const HIT = spot([1, 0.5, 0.25], "Hull_Aft", camera([3, 2, 4]));

/** The time the markers measure: a test advances it instead of waiting. */
let now = 1000;

beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  // The stage's frame has no size in jsdom; here it measures 800 × 600.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  Element.prototype.setPointerCapture = vi.fn(); // missing in jsdom
  Element.prototype.scrollIntoView = vi.fn();
  fake.loadModel.mockResolvedValue({ id: "ship", hidden: { roots: [] } } as unknown as LoadedModel);
  // A point (x | y | z) sits at (400 + 100 x | 300 − 100 y) on the stage.
  fake.stage.project.mockImplementation(([x = 0, y = 0]: number[]) => ({
    x: 400 + x * 100,
    y: 300 - y * 100,
    inView: true,
  }));
  fake.stage.occluded.mockReturnValue(false);
  fake.stage.cast.mockReturnValue(undefined);
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  await i18n.changeLanguage("en");
});

const PREVIEW = "e".repeat(64);
const withPreview: RenditionList = {
  status: "done",
  items: [
    {
      kind: "preview-glb",
      sha256: PREVIEW,
      source: "uploaded",
      size: 896,
      mime: "model/gltf-binary",
    },
  ],
};

/** Opens the detail page (version 2) and waits for the scene and the comments. */
async function open(extra: Partial<FakeState> = {}, path = "/p/moonbase/a/ship") {
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [SHIP],
    versions: { [SHIP.id]: [V1, V2] },
    comments: [OLD, ONE, TWO, PLAIN],
    ...extra,
  });
  renderApp(path);
  const stageElement = await screen.findByRole("application", { name: "3D view: Ship" });
  await screen.findByTestId("scene");
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status", { name: "Loading …" })).toBeNull());
  return { calls, stage: within(stageElement), stageElement, comments };
}
const threadOf = (text: string) => screen.getByText(text).closest("li") as HTMLElement;
const toolButton = () => screen.getByRole("button", { name: "Place a point" });
const editorField = () =>
  screen.getByRole("textbox", { name: "New comment" }) as HTMLTextAreaElement;
const posted = (calls: { route: string; body?: Record<string, unknown> }[]) =>
  calls.filter((call) => call.route === `POST /assets/${SHIP.id}/comments`);
/** A marker's moving element: it carries the spot on the stage and `data-view`. */
const spotOf = (marker: HTMLElement) => marker.parentElement as HTMLElement;
/** A mouse click on a spot of the stage: press and release without moving. */
function tap(element: HTMLElement, x: number, y: number) {
  const init = {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    isPrimary: true,
    clientX: x,
    clientY: y,
  };
  fireEvent.pointerDown(element, init);
  fireEvent.pointerUp(element, init);
}
const key = (element: HTMLElement, name: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(element, { key: name, ...init });
/** A frame of the scene has been drawn: the markers follow the camera. */
const frame = () => act(() => fake.onFrame?.());

describe("markers and header", () => {
  test("a thread with a point on the model shows node and metres in mono and “Camera saved”, but no snippet", async () => {
    await open();
    const pinned = within(threadOf("Stern hull too narrow"));
    const place = pinned.getByText("Hull_Aft · x 1.24 y 0.31 z −0.40 m");
    expect(place.className).toContain("mono");
    expect(pinned.getByText("Camera saved")).toBeTruthy();
    expect(pinned.getByRole("button", { name: "Show Point 1 on the model" })).toBeTruthy();
    // No snapshot: neither a snippet nor a placeholder for one.
    expect(threadOf("Stern hull too narrow").querySelector("[data-slot=pin-snippet]")).toBeNull();
    // The thread without a place stays as it was.
    expect(within(threadOf("I like the texture.")).queryByText("Camera saved")).toBeNull();
  }, 30_000); // the first test loads the route chunks cold

  test("an anchor without node and normal (set by an agent) has a marker; the place names only the metres", async () => {
    const bare = comment(SHIP.id, "ag", {
      version: 2,
      body: "An edge is missing here",
      anchor: spot([0.5, 0, 0], undefined, camera([2, 1, 3]), { normal: undefined }),
    });
    const { stage } = await open({ comments: [bare] });
    const marker = await stage.findByRole("button", { name: "Point 1: An edge is missing here" });
    expect(spotOf(marker).style.transform).toBe("translate(450px, 300px)");
    expect(
      within(threadOf("An edge is missing here")).getByText("x 0.50 y 0.00 z 0.00 m"),
    ).toBeTruthy();
    fireEvent.click(marker);
    expect(fake.stage.restore).toHaveBeenLastCalledWith(
      { position: [2, 1, 3], target: [0, 0, 0] },
      false,
    );
  });

  test("in German too", async () => {
    // The German expectations match de.json.
    await open();
    await act(() => i18n.changeLanguage("de"));
    const pinned = within(threadOf("Stern hull too narrow"));
    expect(pinned.getByText("Hull_Aft · x 1,24 y 0,31 z −0,40 m")).toBeTruthy();
    expect(pinned.getByText("Kamera gespeichert")).toBeTruthy();
    expect(pinned.getByRole("button", { name: "Punkt 1 am Modell zeigen" })).toBeTruthy();
  });

  test("every anchored thread of the displayed version has a marker: a named button at the projected spot", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: "Point 1: Stern hull too narrow" });
    expect(marker.textContent).toBe("1");
    expect(marker.getAttribute("aria-pressed")).toBe("false");
    // (1.24 | 0.31 | −0.40) is at (524 | 269) on the stage, and the marker is in view.
    expect(spotOf(marker).style.transform).toBe("translate(524px, 269px)");
    expect(spotOf(marker).dataset.view).toBe("front");
    expect(fake.stage.project).toHaveBeenCalledWith([1.24, 0.31, -0.4]);
    // A resolved point says so in its name and shows a check mark.
    const done = stage.getByRole("button", { name: "Point 2 (resolved): Cabin too big" });
    expect(spotOf(done).style.transform).toBe("translate(418px, 248px)");
    expect(done.querySelector("svg")).toBeTruthy();
    // The thread without a place and the one from version 1 have none.
    expect(stage.getAllByRole("button", { name: /^Point \d/ })).toHaveLength(2);
  });

  test("a marker is dimmed when the model hides it, and invisible but reachable when it is out of view", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    expect(spotOf(marker).dataset.view).toBe("front");

    fake.stage.occluded.mockReturnValue(true);
    now += 1000;
    frame();
    expect(spotOf(marker).dataset.view).toBe("behind");
    // Dimmed means it stays usable (people also want to select a point on the back).
    expect(marker.getAttribute("aria-label")).toContain("Point 1");

    fake.stage.project.mockReturnValue({ x: 0, y: 0, inView: false });
    frame();
    expect(spotOf(marker).dataset.view).toBe("out");
    expect(spotOf(marker).style.transform).toBe("translate(0px, 0px)");
    // Not removed from the DOM: Tab and the thread's header still reach it.
    expect(stage.getByRole("button", { name: /^Point 1:/ })).toBe(marker);
    fireEvent.click(
      within(threadOf("Stern hull too narrow")).getByRole("button", {
        name: "Show Point 1 on the model",
      }),
    );
    await waitFor(() => expect(document.activeElement).toBe(marker));
  });

  test("tabbing to a marker out of view moves the camera to it (otherwise its focus would be invisible); not for a visible one", async () => {
    const { stage } = await open();
    const [first, second] = [
      await stage.findByRole("button", { name: /^Point 1:/ }),
      stage.getByRole("button", { name: /^Point 2/ }),
    ];
    // Point 1 is in view, point 2 behind the camera.
    fake.stage.project.mockImplementation(([x = 0]: number[]) => ({ x: 0, y: 0, inView: x > 1 }));
    frame();
    expect(spotOf(first).dataset.view).toBe("front");
    expect(spotOf(second).dataset.view).toBe("out");

    fireEvent.focus(first);
    expect(fake.stage.restore).not.toHaveBeenCalled();
    fireEvent.focus(second);
    expect(fake.stage.restore).toHaveBeenCalledExactlyOnceWith(
      { position: [-3, 1, 2], target: [0.2, 0, 0] },
      false,
    );
    expect(second.getAttribute("aria-pressed")).toBe("true");
    // Already selected (e.g. via the thread's header, which takes the focus): not a second time.
    fireEvent.blur(second);
    fireEvent.focus(second);
    expect(fake.stage.restore).toHaveBeenCalledOnce();
  });

  test("occlusion is computed throttled: at most every 200 ms and once at the end of a movement", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.occluded.mockClear();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fake.stage.occluded.mockReturnValue(true);
    // Five frames in 50 ms: the markers follow the camera, occlusion is not checked every time.
    for (let i = 0; i < 5; i++) {
      now += 10;
      frame();
    }
    expect(fake.stage.occluded).not.toHaveBeenCalled();
    expect(spotOf(marker).dataset.view).toBe("front");
    // At the end of the movement the check runs once more (for both markers).
    act(() => vi.advanceTimersByTime(250));
    expect(fake.stage.occluded).toHaveBeenCalledTimes(2);
    expect(spotOf(marker).dataset.view).toBe("behind");
  });

  test("a marker follows the camera: with every frame it sits at the new spot", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.project.mockReturnValue({ x: 100.004, y: 50.5, inView: true });
    frame();
    // Rounded to hundredths: `100.00400000000002px` does not belong in the stylesheet.
    expect(spotOf(marker).style.transform).toBe("translate(100px, 50.5px)");
  });
});

describe("older versions and other files", () => {
  test("points of older versions do not appear: no marker, no ghost point, no toggle for them", async () => {
    const { stage } = await open({ comments: [OLD] });
    expect(stage.queryByRole("button", { name: /^Point/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Points from earlier versions" })).toBeNull();
    // The thread stays with its version and in the panel of version 1 with its place.
    expect(fake.stage.project).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Version 1" }));
    const pinned = await screen.findByText("Old point");
    expect(
      within(pinned.closest("li") as HTMLElement).getByText(/^Hull_Aft · x 0.00/),
    ).toBeTruthy();
    // On version 1 itself the point is then on the model (the stage is rebuilt for it).
    await screen.findByRole("button", { name: "Point 1: Old point" });
  });

  test("if the viewer shows the main file, an anchor on the preview does not belong to it; with the preview it does", async () => {
    const onPreview = comment(SHIP.id, "pv", {
      version: 2,
      body: "On the preview",
      anchor: spot([0, 0, 0.5], "Hull_Aft", camera([3, 2, 4]), { on: "preview-glb" }),
      createdAt: "2026-01-04T13:00:00.000Z",
    });
    const elsewhere = comment(SHIP.id, "ot", {
      version: 2,
      body: "On another file",
      anchor: spot([0, 0, 0.5], "Hull_Aft", camera([3, 2, 4]), { on: "lod-glb" }),
      createdAt: "2026-01-04T14:00:00.000Z",
    });
    const { stage } = await open({ comments: [ONE, onPreview, elsewhere] });
    await stage.findByRole("button", { name: /^Point 1: Stern/ });
    expect(stage.queryByRole("button", { name: /On the preview/ })).toBeNull();
    expect(stage.queryByRole("button", { name: /On another file/ })).toBeNull();
    cleanup();

    // A .blend shows the preview: anchors without `on` (default) and with `preview-glb` belong to it, others do not.
    const blend = version(SHIP.id, 2, {
      files: [
        {
          path: "ship.blend",
          sha256: "d".repeat(64),
          role: "main",
          size: 9000,
          mime: "application/x-blender",
        },
      ],
    });
    const again = await open({
      versions: { [SHIP.id]: [V1, blend] },
      renditions: { [`${SHIP.id}/2`]: withPreview },
      comments: [ONE, onPreview, elsewhere],
    });
    await again.stage.findByRole("button", { name: /Stern hull/ });
    expect(again.stage.getByRole("button", { name: /On the preview/ })).toBeTruthy();
    expect(again.stage.queryByRole("button", { name: /On another file/ })).toBeNull();
  });
});

describe("placing a point with the mouse", () => {
  test("the click casts the ray; the editor opens with the place, sending creates the comment with the anchor", async () => {
    const { calls, stage, stageElement } = await open();
    await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.cast.mockReturnValue(HIT);
    const tool = toolButton();
    expect(tool.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(tool);
    expect(tool.getAttribute("aria-pressed")).toBe("true");
    expect(stageElement.className).toContain("cursor-crosshair");
    expect(screen.getByText(/Click or tap the model to place a point/)).toBeTruthy();

    tap(stageElement, 300, 200);
    expect(fake.stage.cast).toHaveBeenCalledWith({ x: 300, y: 200 });
    // The tool is idle afterwards; the provisional point sits at the spot, the editor is open and names the place.
    expect(tool.getAttribute("aria-pressed")).toBe("false");
    const draft = stage.getByRole("img", { name: "New Point 3" });
    expect(spotOf(draft).style.transform).toBe("translate(500px, 250px)");
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(screen.getByText(/\(Hull_Aft · x 1\.00 y 0\.50 z 0\.25 m\)\./)).toBeTruthy();

    fireEvent.change(editorField(), { target: { value: "Too pointed here" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    const body = posted(calls)[0]?.body;
    expect(body).toEqual({ body: "Too pointed here", version: 2, anchor: HIT });
    // The server checks the same anchor with its schema.
    expect(AnchorSchema.safeParse(body?.anchor).success).toBe(true);
    // The provisional point becomes the new thread's marker, number 3.
    await stage.findByRole("button", { name: "Point 3: Too pointed here" });
    expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();
  });

  test("for a .blend the anchor names the preview (`on: preview-glb`)", async () => {
    const blend = version(SHIP.id, 2, {
      files: [
        {
          path: "ship.blend",
          sha256: "d".repeat(64),
          role: "main",
          size: 9000,
          mime: "application/x-blender",
        },
      ],
    });
    const { calls, stageElement } = await open({
      versions: { [SHIP.id]: [V1, blend] },
      renditions: { [`${SHIP.id}/2`]: withPreview },
    });
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    tap(stageElement, 300, 200);
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    fireEvent.change(editorField(), { target: { value: "On the preview" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    const anchor = posted(calls)[0]?.body?.anchor as Anchor;
    expect(anchor).toEqual({ ...HIT, on: "preview-glb" });
    expect(AnchorSchema.safeParse(anchor).success).toBe(true);
  });

  test("beside the model the click places nothing; the tool stays active and says so", async () => {
    const { stageElement } = await open();
    fireEvent.click(toolButton());
    tap(stageElement, 10, 10);
    expect(fake.stage.cast).toHaveBeenCalledWith({ x: 10, y: 10 });
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Nothing hit: aim at the model.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
    // The next click hits.
    fake.stage.cast.mockReturnValue(HIT);
    tap(stageElement, 300, 200);
    expect(await screen.findByRole("textbox", { name: "New comment" })).toBeTruthy();
  });

  test("a drag is not a click: rotating the model places no point", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    fake.stage.cast.mockClear(); // the button via keyboard (detail 0) already aims at the centre once
    const init = { pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true };
    fireEvent.pointerDown(stageElement, { ...init, clientX: 300, clientY: 200 });
    fireEvent.pointerUp(stageElement, { ...init, clientX: 340, clientY: 200 });
    expect(fake.stage.cast).not.toHaveBeenCalled();
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
  });

  test("a pointer path that returns to its starting point is a drag, not a click", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    fake.stage.cast.mockClear();
    const init = { pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true };
    fireEvent.pointerDown(stageElement, { ...init, clientX: 300, clientY: 200 });
    fireEvent.pointerMove(stageElement, { ...init, clientX: 420, clientY: 200 });
    fireEvent.pointerMove(stageElement, { ...init, clientX: 301, clientY: 200 });
    fireEvent.pointerUp(stageElement, { ...init, clientX: 301, clientY: 200 });
    expect(fake.stage.cast).not.toHaveBeenCalled();
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
  });

  test("if a drag ends outside the stage (the pointerup does not reach it, the controls listen on the document), the next click counts", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    fake.stage.cast.mockClear();
    const init = { pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true };
    fireEvent.pointerDown(stageElement, { ...init, clientX: 300, clientY: 200 });
    fireEvent.pointerMove(stageElement, { ...init, clientX: 500, clientY: 200 });
    // Released beside the stage: it sees no pointerup.
    tap(stageElement, 320, 220);
    expect(fake.stage.cast).toHaveBeenCalledExactlyOnceWith({ x: 320, y: 220 });
  });

  test("a second finger turns the tap into a gesture (zoom, rotate): no point", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    fake.stage.cast.mockClear();
    const finger = (id: number, primary: boolean) => ({
      pointerId: id,
      pointerType: "touch",
      button: 0,
      isPrimary: primary,
      clientX: 300,
      clientY: 200,
    });
    fireEvent.pointerDown(stageElement, finger(1, true));
    fireEvent.pointerDown(stageElement, finger(2, false));
    fireEvent.pointerUp(stageElement, finger(2, false));
    fireEvent.pointerUp(stageElement, finger(1, true));
    expect(fake.stage.cast).not.toHaveBeenCalled();
    // Afterwards a single tap is a click again.
    fireEvent.pointerDown(stageElement, finger(3, true));
    fireEvent.pointerUp(stageElement, finger(3, true));
    expect(fake.stage.cast).toHaveBeenCalledExactlyOnceWith({ x: 300, y: 200 });
  });

  test("a tap without the tool deselects", async () => {
    const { stage, stageElement } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fireEvent.click(marker);
    expect(marker.getAttribute("aria-pressed")).toBe("true");
    tap(stageElement, 10, 10);
    expect(marker.getAttribute("aria-pressed")).toBe("false");
  });

  test("a click on a marker selects its thread and places no point, even with the tool open", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    fake.stage.cast.mockClear();
    const init = {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      clientX: 524,
      clientY: 269,
    };
    fireEvent.pointerDown(marker, init);
    fireEvent.pointerUp(marker, init);
    fireEvent.click(marker);
    expect(fake.stage.cast).not.toHaveBeenCalled();
    expect(marker.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
  });
});

describe("placing a point by keyboard", () => {
  test("P opens the tool, arrows move the crosshair (Shift: bigger steps), Enter casts the ray; the arrows do not rotate the model", async () => {
    const { calls, stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    stageElement.focus();
    expect(stageElement.getAttribute("aria-keyshortcuts")).toContain("P");
    expect(key(stageElement, "p")).toBe(false); // handled: the key stays with the stage
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    // The crosshair starts in the middle of the stage and announces what it aims at.
    expect(fake.stage.cast).toHaveBeenLastCalledWith({ x: 400, y: 300 });
    expect(screen.getByText("Crosshair at Hull_Aft · x 1.00 y 0.50 z 0.25 m")).toBeTruthy();

    key(stageElement, "ArrowRight", { shiftKey: true }); // 32 px
    key(stageElement, "ArrowDown"); // 4 px
    key(stageElement, "ArrowDown");
    expect(fake.stage.cast).toHaveBeenLastCalledWith({ x: 432, y: 308 });
    expect(fake.controls.setAzimuthalAngle).not.toHaveBeenCalled();
    expect(fake.controls.setPolarAngle).not.toHaveBeenCalled();

    fake.stage.cast.mockClear();
    key(stageElement, "Enter");
    expect(fake.stage.cast).toHaveBeenCalledExactlyOnceWith({ x: 432, y: 308 });
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(screen.getByText(/\(Hull_Aft · x 1\.00 y 0\.50 z 0\.25 m\)\./)).toBeTruthy();

    fireEvent.change(editorField(), { target: { value: "Here" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    expect(posted(calls)[0]?.body?.anchor).toEqual(HIT);
  });

  test("if the crosshair aims beside the model, it says so; Enter places nothing there", async () => {
    const { stageElement } = await open();
    stageElement.focus();
    key(stageElement, "p");
    expect(screen.getByText("Crosshair beside the model")).toBeTruthy();
    key(stageElement, "Enter");
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Nothing hit: aim at the model.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();
  });

  test("a held Enter key places no point: whoever opens the tool with Enter on the button still holds it when the focus moves to the stage", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    stageElement.focus();
    key(stageElement, "p");
    fake.stage.cast.mockClear();
    expect(key(stageElement, "Enter", { repeat: true })).toBe(false); // handled, but without effect
    expect(fake.stage.cast).not.toHaveBeenCalled();
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    key(stageElement, "Enter");
    expect(fake.stage.cast).toHaveBeenCalledOnce();
  });

  test("Esc cancels the tool, P switches it off again; without the tool the arrows rotate the model", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    stageElement.focus();

    key(stageElement, "p");
    key(stageElement, "ArrowLeft"); // moves the crosshair, not the model
    expect(fake.controls.setAzimuthalAngle).not.toHaveBeenCalled();
    expect(key(stageElement, "Escape")).toBe(false);
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("textbox", { name: "New comment" })).toBeNull();

    key(stageElement, "p");
    key(stageElement, "P", { shiftKey: true });
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");

    key(stageElement, "ArrowLeft");
    expect(fake.controls.setAzimuthalAngle).toHaveBeenCalledOnce();
  });

  test("Enter on a marker belongs to the marker, not the crosshair; Esc without the tool clears the selection", async () => {
    const { stage, stageElement } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.cast.mockReturnValue(HIT);
    stageElement.focus();
    key(stageElement, "p");
    fake.stage.cast.mockClear();
    marker.focus();
    fireEvent.keyDown(marker, { key: "Enter" });
    expect(fake.stage.cast).not.toHaveBeenCalled();

    key(stageElement, "Escape"); // tool off
    fireEvent.click(marker);
    expect(marker.getAttribute("aria-pressed")).toBe("true");
    key(stageElement, "Escape");
    expect(marker.getAttribute("aria-pressed")).toBe("false");
  });

  test("the keyboard help lists P; outside the stage it does nothing", async () => {
    await open();
    fireEvent.keyDown(document.body, { key: "p" });
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");

    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
    const entry = help.getByText("p").closest("div") as HTMLElement;
    expect(
      within(entry).getByText(
        "In the 3D view: place a point (arrow keys move the crosshair, Enter casts the ray, Esc cancels)",
      ),
    ).toBeTruthy();
    expect(help.getByText("Write a comment")).toBeTruthy();
  });
});

describe("restoring the saved camera", () => {
  const A = { position: [3, 2, 4], target: [0, 0, 0] };

  test("clicking the marker moves the camera to the saved view and selects the thread; a second click moves it again", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    expect(fake.stage.restore).not.toHaveBeenCalled();

    fireEvent.click(marker);
    expect(fake.stage.restore).toHaveBeenLastCalledWith(A, false);
    await waitFor(() => expect(document.activeElement).toBe(threadOf("Stern hull too narrow")));
    // The person rotates the model away and clicks again: the camera comes back.
    fireEvent.click(marker);
    expect(fake.stage.restore).toHaveBeenCalledTimes(2);
  });

  test("another marker moves to its own view (position and target)", async () => {
    const { stage } = await open();
    fireEvent.click(await stage.findByRole("button", { name: /^Point 2/ }));
    expect(fake.stage.restore).toHaveBeenLastCalledWith(
      { position: [-3, 1, 2], target: [0.2, 0, 0] },
      false,
    );
  });

  test("the thread's header and its focus also bring the camera", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    const reply = within(threadOf("Stern hull too narrow")).getByRole("button", {
      name: "Reply",
    });
    fireEvent.focus(reply);
    expect(fake.stage.restore).toHaveBeenCalledTimes(1);
    expect(marker.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(
      within(threadOf("Stern hull too narrow")).getByRole("button", {
        name: "Show Point 1 on the model",
      }),
    );
    expect(fake.stage.restore).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.activeElement).toBe(marker));
  });

  test("with reduced motion the camera jumps instead of moving", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: query.includes("prefers-reduced-motion") })),
    );
    const { stage } = await open();
    fireEvent.click(await stage.findByRole("button", { name: /^Point 1:/ }));
    expect(fake.stage.restore).toHaveBeenLastCalledWith(A, true);
  });

  test("a thread of another version (“All versions” toggle) does not move the camera", async () => {
    const { comments } = await open();
    fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
    const old = await screen.findByText("Old point");
    fireEvent.focus(
      within(old.closest("li") as HTMLElement).getByRole("button", { name: "Reply" }),
    );
    expect(fake.stage.restore).not.toHaveBeenCalled();
  });
});

describe("the turntable rests while placing a point or while one is selected", () => {
  const turntable = () => screen.getByRole("button", { name: "Turntable (rotate automatically)" });
  const spins = () => screen.getByTestId("scene").dataset.turntable;

  test("while placing, with the provisional point and with a selected point the model stands still; afterwards it turns again", async () => {
    const { stage, stageElement } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(turntable());
    expect(spins()).toBe("true");

    // The tool is open: the model stands still so it can be hit.
    fireEvent.click(toolButton());
    expect(spins()).toBe("false");
    fireEvent.click(toolButton());
    expect(spins()).toBe("true");

    // Placed but not sent yet: the point stays where it is.
    fireEvent.click(toolButton());
    tap(stageElement, 300, 200);
    await screen.findByRole("textbox", { name: "New comment" });
    expect(spins()).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(spins()).toBe("true");

    // A selected point holds the restored view until the selection goes away.
    fireEvent.click(marker);
    expect(spins()).toBe("false");
    stageElement.focus();
    key(stageElement, "Escape");
    expect(spins()).toBe("true");
    // The toggle itself stayed on the whole time.
    expect(turntable().getAttribute("aria-pressed")).toBe("true");
  });
});

describe("candidate single view", () => {
  const SET = hit("moonbase", "Ship Run", {
    id: "set3d",
    kind: "candidate_set",
    currentVersion: 2,
  });
  const model = (n: number) =>
    candidate("set3d", n, {
      files: [
        {
          path: `${n}.glb`,
          sha256: String(n).padStart(64, "0"),
          role: "main",
          size: 896,
          mime: "model/gltf-binary",
        },
      ],
    });
  const ON_FIRST = comment(SET.id, "k1", {
    version: 1,
    body: "Stern too narrow",
    anchor: spot([1, 0, 0], "Hull_Aft"),
  });

  async function openCandidate(n: number) {
    const calls = fakeServer({
      loggedIn: true,
      projects: [SPACE],
      assets: [SET],
      versions: { set3d: [model(1), model(2)] },
      comments: [ON_FIRST],
    });
    renderApp(`/p/moonbase/sets/ship-run?c=${n}`);
    await screen.findByRole("heading", { name: `Candidate ${n} of 2`, level: 2 });
    const stageElement = await screen.findByRole("application", {
      name: `3D view: Candidate ${n} of Ship Run`,
    });
    await screen.findByTestId("scene");
    return { calls, stageElement, stage: within(stageElement) };
  }

  test("the marker is on the candidate itself; not on another one (candidates are not versions, there are no ghosts)", async () => {
    const first = await openCandidate(1);
    expect(
      await first.stage.findByRole("button", { name: "Point 1: Stern too narrow" }),
    ).toBeTruthy();
    cleanup();

    const second = await openCandidate(2);
    await screen.findByRole("button", { name: "Place a point" });
    expect(second.stage.queryByRole("button", { name: /^Point/ })).toBeNull();
  }, 30_000);

  test("a point on the model belongs to this candidate", async () => {
    const { calls, stage, stageElement } = await openCandidate(2);
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(await screen.findByRole("button", { name: "Place a point" }));
    tap(stageElement, 300, 200);
    await stage.findByRole("img", { name: "New Point 1" });
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    fireEvent.change(editorField(), { target: { value: "Here too" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.route === "POST /assets/set3d/comments")).toHaveLength(1),
    );
    expect(calls.find((call) => call.route === "POST /assets/set3d/comments")?.body).toEqual({
      body: "Here too",
      version: 2,
      anchor: HIT,
    });
    await stage.findByRole("button", { name: "Point 1: Here too" });
  });
});
