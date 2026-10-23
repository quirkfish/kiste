import type { RenditionList, Version } from "@kiste/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ModelSceneProps } from "@/components/asset-detail/model-scene";
import { Viewer } from "@/components/asset-detail/viewer";
import ModelViewer from "@/components/asset-detail/viewers/model-viewer";
import type { LoadedModel } from "@/lib/load-model";
import type { KeyControls } from "@/lib/model-view";
import { type FakeState, fakeServer, hit, version } from "./test-utils";

// Ohne WebGL: Die Szene ist ein Stellvertreter, der zeigt, was die Werkzeugleiste ihr übergibt, und der
// Werkzeugleiste eine Kamerasteuerung zum Nachzählen gibt. Das Laden ist steuerbar.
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
  /** Das `onContext` der Szene: So meldet der Test, dass der Browser den WebGL-Kontext entzieht oder zurückgibt. */
  onContext: undefined as ModelSceneProps["onContext"] | undefined,
}));
vi.mock("@/components/asset-detail/model-scene", () => ({
  ModelScene: ({
    model,
    wireframe,
    hiddenShown,
    turntable,
    lighting,
    controls,
    onDrawn,
    onContext,
  }: ModelSceneProps) => {
    (controls as { current: KeyControls | null }).current = fake.controls;
    fake.onContext = onContext;
    useEffect(() => onDrawn(), [onDrawn]); // „das erste Bild steht“
    return (
      <div
        data-testid="scene"
        data-model={(model as unknown as { id: string }).id}
        data-wireframe={wireframe}
        data-hidden-shown={hiddenShown}
        data-turntable={turntable}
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
 * Ein geladenes Modell als Stellvertreter; die Szene oben liest nur seine Kennung, die Werkzeugleiste, ob es Knoten gibt,
 * die eine Game-Engine nicht zeichnet (`hidden`, Kollision u. a.).
 */
const loaded = (id: string, hidden = 0) =>
  ({ id, hidden: { roots: Array.from({ length: hidden }, () => ({})) } }) as unknown as LoadedModel;
/** Ein Laden, das erst auf Zuruf fertig wird. */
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

const ASSET = hit("space-boys", "Hull", { type: "model" });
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

describe("welches Modell der Viewer lädt", () => {
  test("ein .glb als Hauptdatei direkt, ohne auf die Renditions zu warten", async () => {
    const { calls } = show(glb);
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

  test(".blend mit Rendition preview-glb: die Vorschau, mit Hinweis auf die Hauptdatei", async () => {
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
    // Ältere Versionen haben noch keine Kennzahlen aus der Vorschau (die kommen mit „Renditions neu erzeugen“).
    expect(screen.queryByText(/triangles/)).toBeNull();
    expect(screen.queryByText("from the preview")).toBeNull();
  });

  test(".blend: Polycount und Maße aus der Vorschau tragen einen Hinweis auf die Quelle, auch auf Deutsch", async () => {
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

  test(".blend ohne Vorschau: Dateiinfo mit Download, three.js wird gar nicht erst geladen", async () => {
    show(blend, { status: "none", items: [] });
    expect(await screen.findByRole("link", { name: "Download" })).toBeTruthy();
    expect(screen.getByText("No preview for this file type yet.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "3D viewer" })).toBeNull();
    expect(fake.loadModel).not.toHaveBeenCalled();
  });

  test(".blend: scheitert die Abfrage der Renditions, steht die Fehlermeldung da statt „keine Vorschau“; Erneut versuchen holt sie", async () => {
    const state = { failing: [`GET /assets/${ASSET.id}/versions/2/renditions`] };
    show(blend, withPreview, ModelViewer, state);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Internal server error");
    // Ein Fehler ist keine fehlende Vorschau: weder der Hinweis dazu noch ein Download-Rückfall.
    expect(screen.queryByText("No preview for this file type yet.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Download" })).toBeNull();
    expect(fake.loadModel).not.toHaveBeenCalled();

    state.failing.length = 0; // der Server antwortet wieder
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

  test("scheitert das Laden, erscheint statt des Viewers die Dateiinfo", async () => {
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

describe("Werkzeugleiste", () => {
  test("während des Ladens: Hinweis, noch keine Szene; danach die Szene mit den Startwerten", async () => {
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

  test("Turntable und Drahtgitter schalten um; ein Licht-Preset ist immer gewählt", async () => {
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
    fireEvent.click(button("Outdoor")); // nochmal: bleibt gewählt
    expect(pressed("Outdoor")).toBe("true");
    fireEvent.click(button("Neutral"));
    expect(scene().dataset.lighting).toBe("neutral");

    fireEvent.click(button("Turntable (rotate automatically)"));
    fireEvent.click(button("Wireframe"));
    expect(scene().dataset).toMatchObject({ turntable: "false", wireframe: "false" });
    expect(screen.getByRole("group", { name: "Lighting" })).toBeTruthy();
  });

  test("„Kollision und Hilfsformen zeigen“ gibt es nur mit solchen Knoten; der Schalter blendet sie ein und aus", async () => {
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

  test("Kamera zurücksetzen per Knopf und per Taste; Pfeile drehen, andere Tasten bleiben bei der Seite", async () => {
    show(glb);
    await screen.findByTestId("scene");
    fireEvent.click(button("Reset camera"));
    expect(fake.controls.reset).toHaveBeenCalledOnce();

    expect(stage().getAttribute("aria-keyshortcuts")).toBe(
      "ArrowLeft ArrowRight ArrowUp ArrowDown + - 0",
    );
    expect(fireEvent.keyDown(stage(), { key: "ArrowLeft" })).toBe(false); // verarbeitet: kein Scrollen
    expect(fake.controls.setAzimuthalAngle).toHaveBeenCalledWith(1 - Math.PI / 12);
    fireEvent.keyDown(stage(), { key: "+" });
    expect(fake.controls.dollyIn).toHaveBeenCalledOnce();
    fireEvent.keyDown(stage(), { key: "0" });
    expect(fake.controls.reset).toHaveBeenCalledTimes(2);
    expect(fireEvent.keyDown(stage(), { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(stage(), { key: "0", ctrlKey: true })).toBe(true);
    expect(fake.controls.reset).toHaveBeenCalledTimes(2);
  });

  test("Polycount und Bounding Box in Metern aus den Metadaten, je nach Sprache formatiert", async () => {
    const big = version(ASSET.id, 1, {
      files: glb.files,
      metadata: {
        auto: { model: { triangles: 12345, boundingBox: { size: [2, 1, 0.5] } } },
      },
    });
    show(big);
    await screen.findByTestId("scene");
    expect(screen.getByText("12,345 triangles")).toBeTruthy();
    // Aus dem glTF der Hauptdatei selbst: kein Hinweis auf eine Vorschau.
    expect(screen.queryByText("from the preview")).toBeNull();
    const size = screen.getByText("2 × 1 × 0.5 m");
    expect(size.getAttribute("title")).toBe("Bounding box");

    await act(() => i18n.changeLanguage("de"));
    expect(screen.getByText("12.345 Dreiecke")).toBeTruthy();
    expect(screen.getByText("2 × 1 × 0,5 m")).toBeTruthy();
  });

  test("ein einzelnes Dreieck steht im Singular; ohne Metadaten keine Kennzahlen", async () => {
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

describe("WebGL-Kontext", () => {
  const notice = () => screen.queryByRole("alert");

  test("entzieht der Browser den Kontext, steht ein Hinweis da; mit seiner Rückkehr verschwindet er", async () => {
    show(glb);
    const first = await screen.findByTestId("scene");
    expect(notice()).toBeNull();

    act(() => fake.onContext?.("lost"));
    expect(notice()?.textContent).toContain("The graphics driver interrupted the 3D view.");
    expect(button("Rebuild view")).toBeTruthy();

    act(() => fake.onContext?.("restored"));
    expect(notice()).toBeNull();
    // Dieselbe Szene, dasselbe Modell: Der Browser hat den Kontext zurückgegeben, three.js baut seinen Zustand selbst neu.
    expect(scene()).toBe(first);
    expect(fake.loadModel).toHaveBeenCalledOnce();
  });

  test("kehrt er nicht zurück, baut „Rebuild view“ die Szene neu auf (neuer Kontext), ohne das Modell neu zu laden", async () => {
    show(glb);
    const first = await screen.findByTestId("scene");
    fireEvent.click(button("Wireframe"));

    act(() => fake.onContext?.("lost"));
    fireEvent.click(button("Rebuild view"));
    expect(notice()).toBeNull();
    // Eine neue Szene (neue Leinwand, neuer Kontext) mit den Einstellungen der Werkzeugleiste.
    expect(scene()).not.toBe(first);
    expect(scene().dataset).toMatchObject({ model: "box", wireframe: "true" });
    expect(fake.loadModel).toHaveBeenCalledOnce();
    expect(fake.disposeModel).not.toHaveBeenCalled();
    expect(stage().getAttribute("aria-busy")).toBe("false"); // das erste Bild der neuen Szene steht
  });
});

describe("Freigeben", () => {
  test("beim Verlassen wird das Modell freigegeben", async () => {
    const model = loaded("box");
    fake.loadModel.mockResolvedValueOnce(model);
    const { unmount } = show(glb);
    await screen.findByTestId("scene");
    expect(fake.disposeModel).not.toHaveBeenCalled();
    unmount();
    expect(fake.disposeModel).toHaveBeenCalledExactlyOnceWith(model);
  });

  test("kommt das Modell erst nach dem Verlassen an, wird es sofort freigegeben", async () => {
    const load = deferred();
    const { unmount } = show(glb);
    await screen.findByRole("status");
    unmount();
    const late = loaded("late");
    await act(async () => load.resolve(late));
    await waitFor(() => expect(fake.disposeModel).toHaveBeenCalledExactlyOnceWith(late));
  });
});
