// OBJ und STL im 3D-Viewer (#286): direkt geladen, gedreht und skaliert nach `metadata.model`, Maße in passender Einheit,
// Hinweis ohne Angabe, Nachtragen von Achse und Einheit (live, Speichern nur als Bearbeiter), Fortschritt und Abbrechen.
import type { VersionFile } from "@kiste/api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ModelSceneProps } from "@/components/asset-detail/model-scene";
import type { LoadedModel, LoadOptions } from "@/lib/load-model";
import type { ModelSource } from "@/lib/model-source";
import { fakeServer, hit, project, renderApp, version } from "./test-utils";

// Ohne WebGL: Die Szene zeigt, welches Modell (und in welcher Ausrichtung) sie bekommt; das Laden ist steuerbar.
const fake = vi.hoisted(() => ({
  loadModel: vi.fn(),
  disposeModel: vi.fn(),
  orientModel: vi.fn(),
}));
vi.mock("@/components/asset-detail/model-scene", () => ({
  ModelScene: ({ model, onDrawn }: ModelSceneProps) => {
    useEffect(() => onDrawn(), [onDrawn]);
    const { id, orientation } = model as unknown as { id: string; orientation?: string };
    return <div data-testid="scene" data-model={id} data-orientation={orientation} />;
  },
}));
vi.mock("@/lib/load-model", () => ({
  loadModel: fake.loadModel,
  disposeModel: fake.disposeModel,
  orientModel: fake.orientModel,
}));

const SPACE = project("dnd", { name: "DnD" });
const MINI = hit("dnd", "Nystral", { type: "model" });
const file = (path: string, mime = "application/octet-stream"): VersionFile => ({
  path,
  sha256: "a".repeat(64),
  role: "main",
  size: 57_137_265,
  mime,
});
/** Die Kennzahlen des Servers für die Miniatur: Datei-Einheiten (mm), Z oben. */
const AUTO = {
  model: {
    meshes: 1,
    triangles: 12,
    materials: 1,
    textures: 0,
    animations: 0,
    boundingBox: { min: [-10, -8, 0], max: [10, 8, 41.3], size: [20, 16, 41.3] },
    source: "obj",
    unitAssumed: true,
  },
};
const obj = (metadata: Record<string, unknown> = { auto: AUTO }) =>
  version(MINI.id, 1, { files: [file("nystral_mini.obj")], metadata });

beforeEach(() => {
  fake.loadModel.mockResolvedValue({ id: "mini", hidden: { roots: [] } });
  fake.orientModel.mockImplementation(
    (model: LoadedModel, o: { up: string; unit: string }) =>
      ({ ...model, orientation: `${o.up}/${o.unit}` }) as unknown as LoadedModel,
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function open(shown = obj(), role: "editor" | "commenter" = "editor") {
  const server = fakeServer({
    loggedIn: true,
    projects: [{ ...SPACE, role }],
    ...(role === "editor" ? {} : { me: { isAdmin: false } }),
    assets: [MINI],
    versions: { [MINI.id]: [shown] },
  });
  renderApp("/p/dnd/a/nystral");
  return server;
}
const scene = () => screen.findByTestId("scene");
/** Der 3D-Viewer (die Maße stehen auch in den Metadaten daneben). */
const viewer = () => within(screen.getByRole("region", { name: "3D viewer" }));

describe("OBJ und STL im 3D-Viewer", () => {
  test("ein OBJ lädt direkt (mit der Version als Basis für MTL und Texturen); ohne Angabe Y oben, Meter, mit Hinweis", async () => {
    open();
    expect((await scene()).dataset.orientation).toBe("y/m");
    const [source] = fake.loadModel.mock.calls[0] as [ModelSource];
    expect(source).toEqual({
      url: `/api/v1/assets/${MINI.id}/versions/1/files/nystral_mini.obj`,
      base: `/api/v1/assets/${MINI.id}/versions/1/files/`,
      preview: false,
      format: "obj",
    });
    expect(screen.getByText(/assuming Y up and meters/)).toBeTruthy();
    // Ohne Angabe gelten die Datei-Einheiten als Meter.
    expect(viewer().getByText("20 × 16 × 41.3 m")).toBeTruthy();
  });

  test("mit metadata.model (Z oben, mm): gedreht und skaliert, Maße in mm, kein Hinweis", async () => {
    open(obj({ auto: AUTO, model: { up: "z", unit: "mm" } }));
    expect((await scene()).dataset.orientation).toBe("z/mm");
    expect(viewer().getByText("20 × 41.3 × 16 mm")).toBeTruthy();
    expect(screen.queryByText(/assuming Y up and meters/)).toBeNull();
  });

  test("ein STL lädt direkt, ohne Basis (es lädt nichts nach)", async () => {
    open(version(MINI.id, 1, { files: [file("mini.stl", "model/stl")], metadata: { auto: AUTO } }));
    await scene();
    const [source] = fake.loadModel.mock.calls[0] as [ModelSource];
    expect(source).toEqual({
      url: `/api/v1/assets/${MINI.id}/versions/1/files/mini.stl`,
      preview: false,
      format: "stl",
    });
  });

  test("Nachtragen: Achse und Einheit wirken sofort auf Modell und Maße; Speichern schreibt metadata.model", async () => {
    const server = open();
    await scene();
    fireEvent.click(screen.getByRole("button", { name: "Orientation and unit" }));
    const form = screen.getByRole("form", { name: "Orientation and unit" });
    fireEvent.click(within(form).getByRole("button", { name: "Z" }));
    fireEvent.click(within(form).getByRole("button", { name: "mm" }));
    // Live: Die Szene bekommt die neue Ausrichtung, die Maße stehen in Millimetern, gespeichert ist noch nichts.
    await waitFor(() => expect(screen.getByTestId("scene").dataset.orientation).toBe("z/mm"));
    expect(viewer().getByText("20 × 41.3 × 16 mm")).toBeTruthy();
    expect(server.some((c) => c.route.startsWith("PATCH "))).toBe(false);

    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await screen.findByText("Orientation and unit saved.");
    expect(screen.queryByRole("form", { name: "Orientation and unit" })).toBeNull();
    expect(
      server.filter((c) => c.route === `PATCH /assets/${MINI.id}/versions/1`).map((c) => c.body),
    ).toEqual([{ model: { up: "z", unit: "mm" } }]);
    // Gespeichert gilt die Angabe weiter, und der Hinweis ist weg.
    expect(screen.getByTestId("scene").dataset.orientation).toBe("z/mm");
    expect(screen.queryByText(/assuming Y up and meters/)).toBeNull();
  });

  test("Abbrechen verwirft den Entwurf", async () => {
    open();
    await scene();
    fireEvent.click(screen.getByRole("button", { name: "Orientation and unit" }));
    const form = screen.getByRole("form", { name: "Orientation and unit" });
    fireEvent.click(within(form).getByRole("button", { name: "Z" }));
    await waitFor(() => expect(screen.getByTestId("scene").dataset.orientation).toBe("z/m"));
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByTestId("scene").dataset.orientation).toBe("y/m"));
  });

  test("ohne Bearbeiter-Rolle: ausprobieren ja, speichern nein", async () => {
    open(obj(), "commenter");
    await scene();
    fireEvent.click(await screen.findByRole("button", { name: "Orientation and unit" }));
    const form = screen.getByRole("form", { name: "Orientation and unit" });
    expect(within(form).getByText("You can try it out; editors can save it.")).toBeTruthy();
    expect(within(form).queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("ein glTF hat kein „Ausrichtung und Einheit“ und keinen Hinweis", async () => {
    open(version(MINI.id, 1, { files: [file("hull.glb", "model/gltf-binary")] }));
    await scene();
    expect(screen.queryByRole("button", { name: "Orientation and unit" })).toBeNull();
    expect(screen.queryByText(/assuming Y up and meters/)).toBeNull();
    expect(fake.orientModel).not.toHaveBeenCalled();
  });

  test("großes OBJ: Fortschritt beim Laden, Abbrechen zeigt die Dateiinfo mit Hinweis, „Doch laden“ beginnt neu", async () => {
    let options: LoadOptions = {};
    fake.loadModel.mockImplementationOnce(
      (_: ModelSource, given: LoadOptions) =>
        new Promise(() => {
          options = given;
        }),
    );
    open();
    await waitFor(() => expect(options.onProgress).toBeDefined());
    options.onProgress?.({ loaded: 12 * 1024 * 1024, total: 54 * 1024 * 1024 });
    expect(await screen.findByText("Loading model … 12 MB of 54 MB (22%)")).toBeTruthy();
    options.onProgress?.({ loaded: 54 * 1024 * 1024, total: 54 * 1024 * 1024 });
    expect(await screen.findByText("Preparing model …")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel loading" }));
    expect(await screen.findByText("Loading cancelled; the file info is below.")).toBeTruthy();
    expect(options.signal?.aborted).toBe(true);
    expect(screen.getAllByText("nystral_mini.obj").length).toBeGreaterThan(0);
    expect(screen.queryByRole("region", { name: "3D viewer" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Load anyway" }));
    expect(await scene()).toBeTruthy();
    expect(fake.loadModel).toHaveBeenCalledTimes(2);
  });
});
