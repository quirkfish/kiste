// Das echte three.js (GLTFLoader) in jsdom; nur fetch ist ersetzt. Gezeichnet wird hier nichts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Mesh, PerspectiveCamera } from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  disposeModel,
  HIDDEN_BY_ENGINE,
  type LoadedModel,
  loadModel,
  setHiddenShown,
  setWireframe,
} from "@/lib/load-model";
import { castAnchor } from "@/lib/model-anchor";
import type { ModelSource } from "@/lib/model-source";
import type { Vec3 } from "@/lib/model-view";

// Unter jsdom ist `import.meta.url` keine file:-Adresse; der Pfad geht deshalb über das Verzeichnis.
const BOX_GLB = readFileSync(
  join(import.meta.dirname, "../../../packages/core/test/fixtures/box.glb"),
);
/** box.glb und darüber seine Kollisionsform `Rumpf-convcolonly` (um 10 % größer, ohne Material). */
const COLLISION_GLB = readFileSync(
  join(import.meta.dirname, "../../../packages/core/test/fixtures/collision.glb"),
);
const ORIGIN = window.location.origin;
const FILES = "/api/v1/assets/a1/versions/2/files/";
const BLOB = `/api/v1/blobs/${"b".repeat(64)}`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const realFetch = globalThis.fetch;

/**
 * fetch des Loaders: liefert `files` (Pfad → Inhalt) vom eigenen Server, alles andere ist 404. Gibt die Adressen
 * der Anfragen zurück; `data:` ist keine Anfrage ans Netz und geht an das echte fetch.
 */
function serve(files: Record<string, Uint8Array | string>) {
  const requested: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      if (request.url.startsWith("data:")) return realFetch(request.url);
      const url = new URL(request.url);
      requested.push(url.href);
      const body = url.origin === ORIGIN ? files[url.pathname] : undefined;
      return body === undefined
        ? new Response("not found", { status: 404 })
        : new Response(typeof body === "string" ? body : new Uint8Array(body));
    }),
  );
  return requested;
}

/** Ein Dreieck (0,0,0)–(1,0,0)–(0,2,0) als 36 Byte großer Buffer. */
const TRIANGLE = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 0]).buffer);

/** Ein `.gltf` mit dem Dreieck in einem Buffer unter `uri`; auf Wunsch mit einer Textur unter `image`. */
function gltf(uri: string, image?: string) {
  return JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: image ? 0 : undefined }] }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 2, 0],
      },
    ],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ uri, byteLength: 36 }],
    ...(image && {
      images: [{ uri: image }],
      textures: [{ source: 0 }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    }),
  });
}

const fromFiles = (path: string): ModelSource => ({
  url: `${FILES}${path}`,
  base: FILES,
  preview: false,
});

describe("loadModel", () => {
  test("box.glb: eine Szene mit der Bounding Box 2 m × 1 m × 0,5 m", async () => {
    const requested = serve({ [`${FILES}box.glb`]: BOX_GLB });
    const model = await loadModel(fromFiles("box.glb"));
    expect(model.bounds).toEqual({ min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25] });
    expect(model.meshes).toHaveLength(1);
    expect(requested).toEqual([`${ORIGIN}${FILES}box.glb`]);
  });

  test("die Vorschau kommt als Blob vom eigenen Server", async () => {
    serve({ [BLOB]: BOX_GLB });
    const model = await loadModel({ url: BLOB, preview: true });
    expect(model.bounds?.max).toEqual([1, 0.5, 0.25]);
  });

  test(".gltf: relative URIs zeigen auf Dateien derselben Version, auch eine Ebene höher", async () => {
    const requested = serve({
      [`${FILES}models/hull.gltf`]: gltf("buffers/hull%20mesh.bin"),
      [`${FILES}models/buffers/hull%20mesh.bin`]: TRIANGLE,
      [`${FILES}shared.gltf`]: gltf("models/../shared/hull.bin"),
      [`${FILES}shared/hull.bin`]: TRIANGLE,
    });
    const nested = await loadModel(fromFiles("models/hull.gltf"));
    expect(nested.bounds).toEqual({ min: [0, 0, 0], max: [1, 2, 0] });
    await loadModel(fromFiles("shared.gltf"));
    expect(requested).toEqual([
      `${ORIGIN}${FILES}models/hull.gltf`,
      `${ORIGIN}${FILES}models/buffers/hull%20mesh.bin`,
      `${ORIGIN}${FILES}shared.gltf`,
      `${ORIGIN}${FILES}shared/hull.bin`,
    ]);
  });

  test("eingebettete Buffer (data:) brauchen keine weitere Anfrage", async () => {
    const data = `data:application/octet-stream;base64,${Buffer.from(TRIANGLE).toString("base64")}`;
    const requested = serve({ [`${FILES}hull.gltf`]: gltf(data) });
    expect((await loadModel(fromFiles("hull.gltf"))).bounds?.max).toEqual([1, 2, 0]);
    expect(requested).toEqual([`${ORIGIN}${FILES}hull.gltf`]);
  });

  test.each([
    ["einen fremden Host", "https://cdn.example.com/hull.bin"],
    ["einen fremden Host ohne Schema", "//cdn.example.com/hull.bin"],
    ["einen Pfad außerhalb der Version", "../../../../renditions"],
  ])("ein Buffer über %s wird nicht angefragt, das Laden scheitert", async (_, uri) => {
    const requested = serve({ [`${FILES}models/hull.gltf`]: gltf(uri) });
    await expect(loadModel(fromFiles("models/hull.gltf"))).rejects.toThrow(
      /Blocked model resource/,
    );
    expect(requested).toEqual([`${ORIGIN}${FILES}models/hull.gltf`]);
  });

  test("ein Pfad ab der Wurzel bleibt in der Version und erreicht keinen anderen Pfad des Servers", async () => {
    const requested = serve({ [`${FILES}models/hull.gltf`]: gltf("/api/v1/auth/me") });
    await expect(loadModel(fromFiles("models/hull.gltf"))).rejects.toThrow(/Failed to load buffer/);
    expect(requested).toEqual([
      `${ORIGIN}${FILES}models/hull.gltf`,
      `${ORIGIN}${FILES}models//api/v1/auth/me`,
    ]);
  });

  test("eine Vorschau lädt keine Dateien nach, auch keine relativen", async () => {
    const requested = serve({ [BLOB]: gltf("hull.bin"), "/api/v1/blobs/hull.bin": TRIANGLE });
    await expect(loadModel({ url: BLOB, preview: true })).rejects.toThrow(/Blocked/);
    expect(requested).toEqual([`${ORIGIN}${BLOB}`]);
  });

  test("eine Textur von einem fremden Host fehlt nur; das Modell erscheint ohne sie", async () => {
    // GLTFLoader meldet die fehlende Textur selbst auf der Konsole.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const data = `data:application/octet-stream;base64,${Buffer.from(TRIANGLE).toString("base64")}`;
    const requested = serve({
      [`${FILES}hull.gltf`]: gltf(data, "https://cdn.example.com/paint.png"),
    });
    const model = await loadModel(fromFiles("hull.gltf"));
    expect(model.bounds?.max).toEqual([1, 2, 0]);
    expect(requested).toEqual([`${ORIGIN}${FILES}hull.gltf`]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't load texture"),
      "https://cdn.example.com/paint.png",
    );
  });

  test("Draco-komprimierte Geometrie scheitert, statt einen Decoder von einem CDN zu holen", async () => {
    const requested = serve({
      [`${FILES}hull.gltf`]: JSON.stringify({
        ...JSON.parse(gltf("hull.bin")),
        extensionsUsed: ["KHR_draco_mesh_compression"],
        extensionsRequired: ["KHR_draco_mesh_compression"],
      }),
    });
    await expect(loadModel(fromFiles("hull.gltf"))).rejects.toThrow(/DRACOLoader/);
    expect(requested).toEqual([`${ORIGIN}${FILES}hull.gltf`]);
  });
});

describe("Knoten, die eine Game-Engine nicht zeichnet (Kollision u. a.)", () => {
  async function drone() {
    serve({ [`${FILES}drohne.glb`]: COLLISION_GLB });
    return loadModel(fromFiles("drohne.glb"));
  }

  test("sind nach dem Laden unsichtbar, nicht in `bounds` und nicht in den Meshes des Drahtgitters", async () => {
    const model = await drone();
    expect(model.hidden.roots.map((o) => o.userData.name)).toEqual(["Rumpf-convcolonly"]);
    expect(model.hidden.roots[0]?.visible).toBe(false);
    expect(model.hidden.roots[0]?.parent).toBe(model.scene);
    // Nur der Quader, nicht die um 10 % größere Kollisionsform.
    expect(model.bounds).toEqual({ min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25] });
    expect(model.meshes.map(({ mesh }) => mesh.userData.name)).toEqual(["Rumpf"]);
    expect(model.hidden.meshes).toHaveLength(1);
    setWireframe(model, true);
    expect(model.hidden.meshes[0]?.mesh.material).toBe(model.hidden.material);
  });

  test("lassen sich halbtransparent einblenden und wieder ausblenden", async () => {
    const model = await drone();
    const [root] = model.hidden.roots;
    setHiddenShown(model, true);
    expect(root?.visible).toBe(true);
    expect(model.hidden.material.transparent).toBe(true);
    expect(model.hidden.material.opacity).toBeLessThan(1);
    setHiddenShown(model, false);
    expect(root?.visible).toBe(false);
  });

  test("der Strahl für Punkte trifft sie nicht, auch eingeblendet", async () => {
    const model = await drone();
    const camera = new PerspectiveCamera(45, 2, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    const view = () => {
      model.scene.updateMatrixWorld(true);
      return {
        model: model.scene,
        camera,
        target: [0, 0, 0] as Vec3,
        size: { width: 200, height: 100 },
      };
    };
    const center = { x: 100, y: 50 };
    setHiddenShown(model, true);
    expect(castAnchor(view(), center)?.node).toBe("Rumpf");
    // Ohne den Quader bliebe nur die Kollisionsform zu treffen: kein Treffer.
    const rumpf = model.meshes[0]?.mesh as Mesh;
    rumpf.visible = false;
    expect(castAnchor(view(), center)).toBeUndefined();
    expect(model.hidden.roots[0]?.userData[HIDDEN_BY_ENGINE]).toBe(true);
  });

  test("ein Modell ohne solche Knoten hat keine", async () => {
    serve({ [`${FILES}box.glb`]: BOX_GLB });
    const model = await loadModel(fromFiles("box.glb"));
    expect(model.hidden.roots).toEqual([]);
    expect(model.hidden.meshes).toEqual([]);
  });

  test("disposeModel gibt auch ihre Materialien und das einheitliche Material frei", async () => {
    const model = await drone();
    const disposed: string[] = [];
    for (const { material } of model.hidden.meshes) {
      [material]
        .flat()
        .forEach((m) => void m.addEventListener("dispose", () => disposed.push("own")));
    }
    model.hidden.material.addEventListener("dispose", () => disposed.push("shared"));
    disposeModel(model);
    expect(disposed.sort()).toEqual(["own", "shared"]);
  });
});

describe("Drahtgitter und Freigeben", () => {
  async function box() {
    serve({ [`${FILES}box.glb`]: BOX_GLB });
    return loadModel(fromFiles("box.glb"));
  }
  const firstMesh = (model: LoadedModel) => model.meshes[0]?.mesh as Mesh;

  test("das Drahtgitter ersetzt die Materialien und gibt sie danach zurück", async () => {
    const model = await box();
    const mesh = firstMesh(model);
    const own = mesh.material;
    setWireframe(model, true);
    expect(mesh.material).toBe(model.wireframe);
    expect(model.wireframe.wireframe).toBe(true);
    setWireframe(model, false);
    expect(mesh.material).toBe(own);
  });

  test("disposeModel gibt Geometrie und Materialien frei, auch während das Drahtgitter hängt", async () => {
    const model = await box();
    const mesh = firstMesh(model);
    const disposed: string[] = [];
    mesh.geometry.addEventListener("dispose", () => disposed.push("geometry"));
    [mesh.material]
      .flat()
      .forEach((m) => void m.addEventListener("dispose", () => disposed.push("material")));
    model.wireframe.addEventListener("dispose", () => disposed.push("wireframe"));
    setWireframe(model, true);

    disposeModel(model);
    expect(disposed.sort()).toEqual(["geometry", "material", "wireframe"]);
  });
});
