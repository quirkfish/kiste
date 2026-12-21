import type { RenditionList, Version } from "@quirkfish/kiste-api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ModelSceneProps } from "@/components/asset-detail/model-scene";
import { Viewer } from "@/components/asset-detail/viewer";
import ModelViewer from "@/components/asset-detail/viewers/model-viewer";
import type { LoadedModel } from "@/lib/load-model";
import type { KeyControls, ModelStage } from "@/lib/model-view";
import { type FakeState, fakeServer, hit, version } from "./test-utils";

// Without WebGL: the scene is a stand-in that shows what the toolbar passes to it and gives the toolbar
// camera controls whose calls can be counted. Loading is controllable.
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
  loadModel: vi.fn(),
  disposeModel: vi.fn(),
  /** The scene's `onContext`: how the test reports that the browser takes away or restores the WebGL context. */
  onContext: undefined as ModelSceneProps["onContext"] | undefined,
  /** The stage's still (ADR 0034); the canvas is a stand-in, `canvasBlob` and the upload are faked below. */
  capture: vi.fn(() => ({}) as HTMLCanvasElement),
  attach: vi.fn(async () => true),
}));
vi.mock("@/lib/viewer-thumbnail", async (original) => ({
  ...(await original<typeof import("@/lib/viewer-thumbnail")>()),
  scaled: () => ({}) as HTMLCanvasElement,
  canvasBlob: async () => new Blob(["still"], { type: "image/webp" }),
  attachViewerThumbnails: fake.attach,
}));
vi.mock("@/components/asset-detail/model-scene", () => ({
  ModelScene: ({
    model,
    wireframe,
    hiddenShown,
    turntable,
    animation,
    lighting,
    controls,
    stage,
    onDrawn,
    onContext,
  }: ModelSceneProps) => {
    (controls as { current: KeyControls | null }).current = fake.controls;
    (stage as { current: ModelStage | null }).current = {
      cast: () => undefined,
      project: () => ({ x: 0, y: 0, inView: false }),
      occluded: () => false,
      restore: () => {},
      capture: fake.capture,
    };
    fake.onContext = onContext;
    useEffect(() => onDrawn(), [onDrawn]); // "the first frame is drawn"
    return (
      <div
        data-testid="scene"
        data-model={(model as unknown as { id: string }).id}
        data-wireframe={wireframe}
        data-hidden-shown={hiddenShown}
        data-turntable={turntable}
        data-animation={
          animation
            ? `${animation.clip}:${animation.playing ? "play" : "pause"}:${animation.loop ? "loop" : "once"}`
            : ""
        }
        data-lighting={lighting}
      />
    );
  },
}));
vi.mock("@/lib/load-model", () => ({
  loadModel: fake.loadModel,
  disposeModel: fake.disposeModel,
}));

/**
 * A loaded model as a stand-in; the scene above reads only its id, the toolbar whether there are nodes a game engine
 * does not draw (`hidden`, collision etc.).
 */
const loaded = (id: string, hidden = 0) =>
  ({ id, hidden: { roots: Array.from({ length: hidden }, () => ({})) } }) as unknown as LoadedModel;
/** A load that only finishes when told to. */
function deferred() {
  let resolve: (model: LoadedModel) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<LoadedModel>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  fake.loadModel.mockReturnValueOnce(promise);
  return { resolve, reject };
}

beforeEach(() => {
  fake.loadModel.mockResolvedValue(loaded("box"));
});
afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en");
});

const ASSET = hit("moonbase", "Hull", { type: "model" });
const BOX_META = {
  auto: {
    model: {
      meshes: 1,
      triangles: 12,
      materials: 1,
      textures: 0,
      animations: 0,
      boundingBox: { min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25], size: [2, 1, 0.5] },
    },
  },
};
const glb = version(ASSET.id, 1, {
  files: [
    {
      path: "hull.glb",
      sha256: "a".repeat(64),
      role: "main",
      size: 896,
      mime: "model/gltf-binary",
    },
  ],
  metadata: BOX_META,
});
const blend = version(ASSET.id, 2, {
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

function show(
  shown: Version,
  renditions?: RenditionList,
  viewer = ModelViewer,
  extra: Partial<FakeState> = {},
) {
  const calls = fakeServer({
    loggedIn: true,
    assets: [ASSET],
    versions: { [ASSET.id]: [glb, blend] },
    renditions: renditions && { [`${ASSET.id}/${shown.number}`]: renditions },
    ...extra,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const View = viewer;
  const result = render(
    <QueryClientProvider client={client}>
      <View asset={ASSET} version={shown} />
    </QueryClientProvider>,
  );
  return { calls, ...result };
}

const scene = () => screen.getByTestId("scene");
const button = (name: string) => screen.getByRole("button", { name });
const pressed = (name: string) => button(name).getAttribute("aria-pressed");
const stage = () => screen.getByRole("application", { name: "3D view: Hull" });

describe("which model the viewer loads", () => {
  test("a .glb as the main file directly, without waiting for the renditions", async () => {
    // Someone who only looks: whoever may write also asks for the renditions (thumbnail, ADR 0034).
    const { calls } = show(glb, undefined, ModelViewer, { me: { isAdmin: false } });
    expect(await screen.findByTestId("scene")).toBeTruthy();
    expect(fake.loadModel).toHaveBeenCalledExactlyOnceWith(
      {
        url: `/api/v1/assets/${ASSET.id}/versions/1/files/hull.glb`,
        base: `/api/v1/assets/${ASSET.id}/versions/1/files/`,
        preview: false,
      },
      expect.anything(),
    );
    expect(calls.some((call) => call.route.endsWith("/renditions"))).toBe(false);
    expect(screen.queryByText(/uploaded .glb preview/)).toBeNull();
  });

  test(".blend with a preview-glb rendition: the preview, with a notice about the main file", async () => {
    show(blend, withPreview);
    expect(await screen.findByTestId("scene")).toBeTruthy();
    expect(fake.loadModel).toHaveBeenCalledExactlyOnceWith(
      {
        url: `/api/v1/blobs/${PREVIEW}`,
        preview: true,
      },
      expect.anything(),
    );
    expect(
      screen.getByText("Showing the uploaded .glb preview; the main file is ship.blend."),
    ).toBeTruthy();
    // Older versions have no metrics from the preview yet (they come with “Regenerate renditions”).
    expect(screen.queryByText(/triangles/)).toBeNull();
    expect(screen.queryByText("from the preview")).toBeNull();
  });

  test(".blend: polycount and size from the preview carry a note on their source, in German too", async () => {
    const measured = version(ASSET.id, 2, {
      files: blend.files,
      metadata: {
        auto: {
          model: { ...BOX_META.auto.model, source: "preview-glb" },
        },
      },
    });
    show(measured, withPreview);
    await screen.findByTestId("scene");
    expect(screen.getByText("12 triangles")).toBeTruthy();
    expect(screen.getByText("2 × 1 × 0.5 m")).toBeTruthy();
    expect(screen.getByText("from the preview").getAttribute("title")).toBe(
      "Triangles and size are measured on the uploaded .glb preview, not on the main file ship.blend.",
    );

    await act(() => i18n.changeLanguage("de"));
    expect(screen.getByText("12 Dreiecke")).toBeTruthy();
    expect(screen.getByText("aus der Vorschau").getAttribute("title")).toBe(
      "Dreiecke und Maße stammen aus der mitgelieferten .glb-Vorschau, nicht aus der Hauptdatei ship.blend.",
    );
  });

  test(".blend without a preview: file info with download, three.js is not even loaded", async () => {
    show(blend, { status: "none", items: [] });
    expect(await screen.findByRole("link", { name: "Download" })).toBeTruthy();
    expect(screen.getByText("No preview for this file type yet.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "3D viewer" })).toBeNull();
    expect(fake.loadModel).not.toHaveBeenCalled();
  });

  test(".blend: if fetching the renditions fails, the error shows instead of “no preview”; Try again fetches them", async () => {
    const state = { failing: [`GET /assets/${ASSET.id}/versions/2/renditions`] };
    show(blend, withPreview, ModelViewer, state);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Internal server error");
    // An error is not a missing preview: neither its notice nor a download fallback.
    expect(screen.queryByText("No preview for this file type yet.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Download" })).toBeNull();
    expect(fake.loadModel).not.toHaveBeenCalled();

    state.failing.length = 0; // the server answers again
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("scene")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fake.loadModel).toHaveBeenCalledExactlyOnceWith(
      {
        url: `/api/v1/blobs/${PREVIEW}`,
        preview: true,
      },
      expect.anything(),
    );
  });

  test("if loading fails, the file info appears instead of the viewer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fake.loadModel.mockRejectedValueOnce(
      new Error("THREE.GLTFLoader: No DRACOLoader instance provided."),
    );
    show(glb, undefined, Viewer);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The preview could not be shown",
    );
    expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
      `/api/v1/assets/${ASSET.id}/versions/1/files/hull.glb`,
    );
    expect(log).toHaveBeenCalled();
  });
});

describe("toolbar", () => {
  test("while loading: a notice, no scene yet; then the scene with the initial values", async () => {
    const load = deferred();
    show(glb);
    expect((await screen.findByRole("status")).textContent).toBe("Loading model …");
    expect(stage().getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByTestId("scene")).toBeNull();

    await act(async () => load.resolve(loaded("box")));
    expect(screen.queryByRole("status")).toBeNull();
    expect(stage().getAttribute("aria-busy")).toBe("false");
    expect(scene().dataset).toMatchObject({
      model: "box",
      wireframe: "false",
      turntable: "false",
      lighting: "studio",
    });
    expect(pressed("Turntable (rotate automatically)")).toBe("false");
    expect(pressed("Wireframe")).toBe("false");
    expect(pressed("Studio")).toBe("true");
    expect(pressed("Outdoor")).toBe("false");
    expect(pressed("Neutral")).toBe("false");
  });

  test("turntable and wireframe toggle; one lighting preset is always selected", async () => {
    show(glb);
    await screen.findByTestId("scene");

    fireEvent.click(button("Turntable (rotate automatically)"));
    expect(pressed("Turntable (rotate automatically)")).toBe("true");
    expect(scene().dataset.turntable).toBe("true");
    fireEvent.click(button("Wireframe"));
    expect(pressed("Wireframe")).toBe("true");
    expect(scene().dataset.wireframe).toBe("true");

    fireEvent.click(button("Outdoor"));
    expect(scene().dataset.lighting).toBe("outdoor");
    expect([pressed("Studio"), pressed("Outdoor"), pressed("Neutral")]).toEqual([
      "false",
      "true",
      "false",
    ]);
    fireEvent.click(button("Outdoor")); // again: stays selected
    expect(pressed("Outdoor")).toBe("true");
    fireEvent.click(button("Neutral"));
    expect(scene().dataset.lighting).toBe("neutral");

    fireEvent.click(button("Turntable (rotate automatically)"));
    fireEvent.click(button("Wireframe"));
    expect(scene().dataset).toMatchObject({ turntable: "false", wireframe: "false" });
    expect(screen.getByRole("group", { name: "Lighting" })).toBeTruthy();
  });

  test("“Show collision and helper shapes” exists only with such nodes; the toggle shows and hides them", async () => {
    show(glb);
    await screen.findByTestId("scene");
    expect(screen.queryByRole("button", { name: "Show collision and helper shapes" })).toBeNull();
    expect(scene().dataset.hiddenShown).toBe("false");
    cleanup();

    fake.loadModel.mockResolvedValue(loaded("drone", 18));
    show(glb);
    await screen.findByTestId("scene");
    const toggle = "Show collision and helper shapes";
    expect(pressed(toggle)).toBe("false");
    expect(scene().dataset).toMatchObject({ model: "drone", hiddenShown: "false" });
    fireEvent.click(button(toggle));
    expect(pressed(toggle)).toBe("true");
    expect(scene().dataset.hiddenShown).toBe("true");
    fireEvent.click(button(toggle));
    expect(scene().dataset.hiddenShown).toBe("false");

    await act(() => i18n.changeLanguage("de"));
    expect(button("Kollision und Hilfsformen zeigen")).toBeTruthy();
  });

  test("reset camera by button and by key; arrows rotate, other keys stay with the page", async () => {
    show(glb);
    await screen.findByTestId("scene");
    fireEvent.click(button("Reset camera"));
    expect(fake.controls.reset).toHaveBeenCalledOnce();

    expect(stage().getAttribute("aria-keyshortcuts")).toBe(
      "ArrowLeft ArrowRight ArrowUp ArrowDown + - 0",
    );
    expect(fireEvent.keyDown(stage(), { key: "ArrowLeft" })).toBe(false); // handled: no scrolling
    expect(fake.controls.setAzimuthalAngle).toHaveBeenCalledWith(1 - Math.PI / 12);
    fireEvent.keyDown(stage(), { key: "+" });
    expect(fake.controls.dollyIn).toHaveBeenCalledOnce();
    fireEvent.keyDown(stage(), { key: "0" });
    expect(fake.controls.reset).toHaveBeenCalledTimes(2);
    expect(fireEvent.keyDown(stage(), { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(stage(), { key: "0", ctrlKey: true })).toBe(true);
    expect(fake.controls.reset).toHaveBeenCalledTimes(2);
  });

  test("polycount and bounding box in metres from the metadata, formatted per language", async () => {
    const big = version(ASSET.id, 1, {
      files: glb.files,
      metadata: {
        auto: { model: { triangles: 12345, boundingBox: { size: [2, 1, 0.5] } } },
      },
    });
    show(big);
    await screen.findByTestId("scene");
    expect(screen.getByText("12,345 triangles")).toBeTruthy();
    // From the main file's glTF itself: no note about a preview.
    expect(screen.queryByText("from the preview")).toBeNull();
    const size = screen.getByText("2 × 1 × 0.5 m");
    expect(size.getAttribute("title")).toBe("Bounding box");

    await act(() => i18n.changeLanguage("de"));
    expect(screen.getByText("12.345 Dreiecke")).toBeTruthy();
    expect(screen.getByText("2 × 1 × 0,5 m")).toBeTruthy();
  });

  test("a single triangle is in the singular; no metrics without metadata", async () => {
    const one = version(ASSET.id, 1, {
      files: glb.files,
      metadata: { auto: { model: { triangles: 1 } } },
    });
    show(one);
    await screen.findByTestId("scene");
    expect(screen.getByText("1 triangle")).toBeTruthy();
    expect(screen.queryByText(/ m$/)).toBeNull();
  });
});

describe("WebGL context", () => {
  const notice = () => screen.queryByRole("alert");

  test("when the browser takes away the context a notice appears; it disappears when the context returns", async () => {
    show(glb);
    const first = await screen.findByTestId("scene");
    expect(notice()).toBeNull();

    act(() => fake.onContext?.("lost"));
    expect(notice()?.textContent).toContain("The graphics driver interrupted the 3D view.");
    expect(button("Rebuild view")).toBeTruthy();

    act(() => fake.onContext?.("restored"));
    expect(notice()).toBeNull();
    // Same scene, same model: the browser restored the context, three.js rebuilds its state itself.
    expect(scene()).toBe(first);
    expect(fake.loadModel).toHaveBeenCalledOnce();
  });

  test("if it does not return, “Rebuild view” rebuilds the scene (new context) without reloading the model", async () => {
    show(glb);
    const first = await screen.findByTestId("scene");
    fireEvent.click(button("Wireframe"));

    act(() => fake.onContext?.("lost"));
    fireEvent.click(button("Rebuild view"));
    expect(notice()).toBeNull();
    // A new scene (new canvas, new context) with the toolbar's settings.
    expect(scene()).not.toBe(first);
    expect(scene().dataset).toMatchObject({ model: "box", wireframe: "true" });
    expect(fake.loadModel).toHaveBeenCalledOnce();
    expect(fake.disposeModel).not.toHaveBeenCalled();
    expect(stage().getAttribute("aria-busy")).toBe("false"); // the new scene's first frame is drawn
  });
});

describe("disposing", () => {
  test("leaving disposes the model", async () => {
    const model = loaded("box");
    fake.loadModel.mockResolvedValueOnce(model);
    const { unmount } = show(glb);
    await screen.findByTestId("scene");
    expect(fake.disposeModel).not.toHaveBeenCalled();
    unmount();
    expect(fake.disposeModel).toHaveBeenCalledExactlyOnceWith(model);
  });

  test("a model that arrives only after leaving is disposed at once", async () => {
    const load = deferred();
    const { unmount } = show(glb);
    await screen.findByRole("status");
    unmount();
    const late = loaded("late");
    await act(async () => load.resolve(late));
    await waitFor(() => expect(fake.disposeModel).toHaveBeenCalledExactlyOnceWith(late));
  });
});

describe("thumbnail from the viewer (ADR 0034)", () => {
  beforeEach(() => {
    fake.capture.mockClear();
    fake.attach.mockClear();
  });

  test("an editor's view of a model without thumb-256 attaches a still of the initial view, once", async () => {
    const asset = { ...ASSET, id: "thumbs-1" };
    const shown = { ...glb, assetId: asset.id };
    fakeServer({ loggedIn: true, assets: [asset], versions: { [asset.id]: [shown] } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <ModelViewer asset={asset} version={shown} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(fake.attach).toHaveBeenCalledTimes(1));
    expect(fake.capture).toHaveBeenCalledExactlyOnceWith("initial", 1024);
    expect(fake.attach).toHaveBeenCalledWith(
      expect.anything(),
      { assetId: asset.id, version: 1 },
      [
        { size: 1024, blob: expect.any(Blob) },
        { size: 256, blob: expect.any(Blob) },
      ],
      false,
    );
    // Opening it again on the same page load tries no second time.
    view.unmount();
    render(
      <QueryClientProvider client={client}>
        <ModelViewer asset={asset} version={shown} />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("scene")).toBeTruthy();
    expect(fake.attach).toHaveBeenCalledTimes(1);
  });

  test("with a thumb-256 nothing is attached; the button replaces it with the current view", async () => {
    const asset = { ...ASSET, id: "thumbs-2" };
    const shown = { ...glb, assetId: asset.id };
    fakeServer({
      loggedIn: true,
      assets: [asset],
      versions: { [asset.id]: [shown] },
      renditions: {
        [`${asset.id}/1`]: {
          status: "done",
          items: [
            {
              kind: "thumb-256",
              sha256: "a".repeat(64),
              source: "uploaded",
              size: 9,
              mime: "image/webp",
            },
          ],
        },
      },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ModelViewer asset={asset} version={shown} />
      </QueryClientProvider>,
    );
    const use = await screen.findByRole("button", { name: "Use this view as thumbnail" });
    expect(fake.attach).not.toHaveBeenCalled();
    fireEvent.click(use);
    expect(await screen.findByText("Thumbnail updated from this view.")).toBeTruthy();
    expect(fake.capture).toHaveBeenCalledExactlyOnceWith("current", 1024);
    expect(fake.attach).toHaveBeenCalledWith(
      expect.anything(),
      { assetId: asset.id, version: 1 },
      expect.any(Array),
      true,
    );
  });

  test("someone who may not write, and Quick Look, neither attach nor offer the button", async () => {
    const asset = { ...ASSET, id: "thumbs-3" };
    const shown = { ...glb, assetId: asset.id };
    fakeServer({
      loggedIn: true,
      me: { isAdmin: false },
      assets: [asset],
      versions: { [asset.id]: [shown] },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ModelViewer asset={asset} version={shown} />
        <ModelViewer asset={{ ...asset, id: "thumbs-4" }} version={shown} compact />
      </QueryClientProvider>,
    );
    expect(await screen.findAllByTestId("scene")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Use this view as thumbnail" })).toBeNull();
    expect(fake.capture).not.toHaveBeenCalled();
  });
});

describe("animation clips", () => {
  test("a model with clips: static pose first, a picked clip plays, pause, loop and back to the static pose", async () => {
    fake.loadModel.mockResolvedValue({
      ...loaded("dwarf"),
      animations: [{ name: "idle" }, { name: "animation_1" }, { name: "walk" }],
    } as unknown as LoadedModel);
    show(glb, undefined, ModelViewer, { me: { isAdmin: false } });
    const clip = await screen.findByRole("combobox", { name: "Animation clip" });
    expect(
      within(clip)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Static pose", "idle", "Clip 2", "walk"]);
    // Nothing plays by itself.
    expect(scene().dataset.animation).toBe("");
    expect(button("Play animation").getAttribute("aria-disabled")).toBe("true");

    fireEvent.change(clip, { target: { value: "2" } });
    expect(scene().dataset.animation).toBe("2:play:loop");
    fireEvent.click(button("Pause animation"));
    expect(scene().dataset.animation).toBe("2:pause:loop");
    fireEvent.click(button("Loop"));
    expect(scene().dataset.animation).toBe("2:pause:once");
    fireEvent.click(button("Play animation"));
    expect(scene().dataset.animation).toBe("2:play:once");

    fireEvent.change(clip, { target: { value: "-1" } });
    expect(scene().dataset.animation).toBe("");
  });

  test("with reduced motion a picked clip waits for Play; a model without clips has no controls", async () => {
    const original = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({ matches: query.includes("reduce") })) as never;
    try {
      fake.loadModel.mockResolvedValue({
        ...loaded("dwarf"),
        animations: [{ name: "idle" }],
      } as unknown as LoadedModel);
      show(glb, undefined, ModelViewer, { me: { isAdmin: false } });
      fireEvent.change(await screen.findByRole("combobox", { name: "Animation clip" }), {
        target: { value: "0" },
      });
      expect(scene().dataset.animation).toBe("0:pause:loop");
    } finally {
      globalThis.matchMedia = original;
    }
    cleanup();
    fake.loadModel.mockResolvedValue(loaded("box"));
    show(glb, undefined, ModelViewer, { me: { isAdmin: false } });
    expect(await screen.findByTestId("scene")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Animation clip" })).toBeNull();
  });
});
