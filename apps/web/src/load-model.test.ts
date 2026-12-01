// The real three.js (GLTFLoader) in jsdom; only fetch is replaced. Nothing is drawn here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Mesh,
  type MeshPhongMaterial,
  type MeshStandardMaterial,
  PerspectiveCamera,
} from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  disposeModel,
  firstMaterialLibrary,
  HIDDEN_BY_ENGINE,
  type LoadedModel,
  type LoadProgress,
  loadModel,
  orientModel,
  setHiddenShown,
  setWireframe,
} from "@/lib/load-model";
import { castAnchor } from "@/lib/model-anchor";
import type { ModelSource } from "@/lib/model-source";
import type { Vec3 } from "@/lib/model-view";

// Under jsdom `import.meta.url` is not a file: URL, so the path goes via the directory.
const BOX_GLB = readFileSync(
  join(import.meta.dirname, "../../../packages/core/test/fixtures/box.glb"),
);
/** box.glb plus its collision shape `Rumpf-convcolonly` (10 % larger, no material); the node names come from the fixtures. */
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
 * The loader's fetch: serves `files` (path → content) from the app's own server, everything else is 404. Returns the
 * requested URLs; `data:` is not a network request and goes to the real fetch.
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

/** A triangle (0,0,0)–(1,0,0)–(0,2,0) as a 36-byte buffer. */
const TRIANGLE = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 0]).buffer);

/** A `.gltf` with the triangle in a buffer at `uri`; optionally with a texture at `image`. */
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
  test("box.glb: a scene with the bounding box 2 m × 1 m × 0.5 m", async () => {
    const requested = serve({ [`${FILES}box.glb`]: BOX_GLB });
    const model = await loadModel(fromFiles("box.glb"));
    expect(model.bounds).toEqual({ min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25] });
    expect(model.meshes).toHaveLength(1);
    expect(requested).toEqual([`${ORIGIN}${FILES}box.glb`]);
  });

  test("the preview comes as a blob from the app's own server", async () => {
    serve({ [BLOB]: BOX_GLB });
    const model = await loadModel({ url: BLOB, preview: true });
    expect(model.bounds?.max).toEqual([1, 0.5, 0.25]);
  });

  test(".gltf: relative URIs point to files of the same version, also one level up", async () => {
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

  test("embedded buffers (data:) need no further request", async () => {
    const data = `data:application/octet-stream;base64,${Buffer.from(TRIANGLE).toString("base64")}`;
    const requested = serve({ [`${FILES}hull.gltf`]: gltf(data) });
    expect((await loadModel(fromFiles("hull.gltf"))).bounds?.max).toEqual([1, 2, 0]);
    expect(requested).toEqual([`${ORIGIN}${FILES}hull.gltf`]);
  });

  test.each([
    ["a foreign host", "https://cdn.example.com/hull.bin"],
    ["a foreign host without a scheme", "//cdn.example.com/hull.bin"],
    ["a path outside the version", "../../../../renditions"],
  ])("a buffer via %s is not requested, loading fails", async (_, uri) => {
    const requested = serve({ [`${FILES}models/hull.gltf`]: gltf(uri) });
    await expect(loadModel(fromFiles("models/hull.gltf"))).rejects.toThrow(
      /Blocked model resource/,
    );
    expect(requested).toEqual([`${ORIGIN}${FILES}models/hull.gltf`]);
  });

  test("a path from the root stays within the version and reaches no other server path", async () => {
    const requested = serve({ [`${FILES}models/hull.gltf`]: gltf("/api/v1/auth/me") });
    await expect(loadModel(fromFiles("models/hull.gltf"))).rejects.toThrow(/Failed to load buffer/);
    expect(requested).toEqual([
      `${ORIGIN}${FILES}models/hull.gltf`,
      `${ORIGIN}${FILES}models//api/v1/auth/me`,
    ]);
  });

  test("a preview loads no further files, not even relative ones", async () => {
    const requested = serve({ [BLOB]: gltf("hull.bin"), "/api/v1/blobs/hull.bin": TRIANGLE });
    await expect(loadModel({ url: BLOB, preview: true })).rejects.toThrow(/Blocked/);
    expect(requested).toEqual([`${ORIGIN}${BLOB}`]);
  });

  test("a texture from a foreign host is just missing; the model appears without it", async () => {
    // GLTFLoader reports the missing texture on the console itself.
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

  test("Draco-compressed geometry fails instead of fetching a decoder from a CDN", async () => {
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

describe("nodes a game engine does not draw (collision etc.)", () => {
  async function drone() {
    serve({ [`${FILES}drone.glb`]: COLLISION_GLB });
    return loadModel(fromFiles("drone.glb"));
  }

  test("are invisible after loading, not in `bounds` and not in the wireframe's meshes", async () => {
    const model = await drone();
    expect(model.hidden.roots.map((o) => o.userData.name)).toEqual(["Rumpf-convcolonly"]);
    expect(model.hidden.roots[0]?.visible).toBe(false);
    expect(model.hidden.roots[0]?.parent).toBe(model.scene);
    // Only the box, not the collision shape that is 10 % larger.
    expect(model.bounds).toEqual({ min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25] });
    expect(model.meshes.map(({ mesh }) => mesh.userData.name)).toEqual(["Rumpf"]);
    expect(model.hidden.meshes).toHaveLength(1);
    setWireframe(model, true);
    expect(model.hidden.meshes[0]?.mesh.material).toBe(model.hidden.material);
  });

  test("can be shown semi-transparent and hidden again", async () => {
    const model = await drone();
    const [root] = model.hidden.roots;
    setHiddenShown(model, true);
    expect(root?.visible).toBe(true);
    expect(model.hidden.material.transparent).toBe(true);
    expect(model.hidden.material.opacity).toBeLessThan(1);
    setHiddenShown(model, false);
    expect(root?.visible).toBe(false);
  });

  test("the ray for points does not hit them, even when shown", async () => {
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
    // Without the box only the collision shape would remain to hit: no hit.
    const rumpf = model.meshes[0]?.mesh as Mesh;
    rumpf.visible = false;
    expect(castAnchor(view(), center)).toBeUndefined();
    expect(model.hidden.roots[0]?.userData[HIDDEN_BY_ENGINE]).toBe(true);
  });

  test("a model without such nodes has none", async () => {
    serve({ [`${FILES}box.glb`]: BOX_GLB });
    const model = await loadModel(fromFiles("box.glb"));
    expect(model.hidden.roots).toEqual([]);
    expect(model.hidden.meshes).toEqual([]);
  });

  test("disposeModel also disposes their materials and the shared material", async () => {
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

describe("wireframe and disposing", () => {
  async function box() {
    serve({ [`${FILES}box.glb`]: BOX_GLB });
    return loadModel(fromFiles("box.glb"));
  }
  const firstMesh = (model: LoadedModel) => model.meshes[0]?.mesh as Mesh;

  test("the wireframe replaces the materials and restores them afterwards", async () => {
    const model = await box();
    const mesh = firstMesh(model);
    const own = mesh.material;
    setWireframe(model, true);
    expect(mesh.material).toBe(model.wireframe);
    expect(model.wireframe.wireframe).toBe(true);
    setWireframe(model, false);
    expect(mesh.material).toBe(own);
  });

  test("disposeModel disposes geometry and materials, even while the wireframe is applied", async () => {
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

describe("OBJ and STL", () => {
  const fixture = (name: string) =>
    readFileSync(join(import.meta.dirname, `../../../packages/core/test/fixtures/${name}`));
  const MINI_OBJ = fixture("mini-zup-mm.obj").toString("utf8");
  const mesh = (format: "obj" | "stl", path: string): ModelSource => ({
    url: `${FILES}${path}`,
    ...(format === "obj" ? { base: FILES } : {}),
    preview: false,
    format,
  });
  const close = (actual: number[] | undefined, expected: number[]) => {
    expect(actual).toHaveLength(expected.length);
    expected.forEach((v, i) => {
      // Float32 in the geometries: accurate to within 1e-4.
      expect(actual?.[i]).toBeCloseTo(v, 4);
    });
  };
  /** The URLs three.js gives to images (textures); jsdom does not load them. */
  function images() {
    const srcs: string[] = [];
    vi.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation((value: string) => {
      srcs.push(value);
    });
    return srcs;
  }
  const materialOf = (model: LoadedModel) => model.meshes[0]?.mesh.material as MeshPhongMaterial;

  test("OBJ with MTL and texture of the same version: material with texture, object name as node", async () => {
    const srcs = images();
    const requested = serve({
      [`${FILES}mini.obj`]: MINI_OBJ,
      [`${FILES}mini.mtl`]: fixture("mini.mtl").toString("utf8"),
    });
    const model = await loadModel(mesh("obj", "mini.obj"));
    expect(requested).toEqual([`${ORIGIN}${FILES}mini.obj`, `${ORIGIN}${FILES}mini.mtl`]);
    expect(srcs).toEqual([`${ORIGIN}${FILES}mini-texture.png`]);
    expect(materialOf(model).name).toBe("paint");
    expect(materialOf(model).map).toBeTruthy();
    expect(model.meshes.map(({ mesh }) => mesh.userData.name)).toEqual(["Body"]);
    // Without information: file units as metres, Y up, so the miniature lies flat.
    close(model.bounds?.min, [-10, -8, 0]);
    close(model.bounds?.max, [10, 8, 41.3]);
  });

  test("orientModel: Z up is rotated, millimetres become metres; back to Y up, metres", async () => {
    serve({ [`${FILES}mini.obj`]: MINI_OBJ });
    const model = await loadModel(mesh("obj", "mini.obj"));
    const oriented = orientModel(model, { up: "z", unit: "mm" });
    expect(oriented).not.toBe(model);
    close(oriented.bounds?.min, [-0.01, 0, -0.008]);
    close(oriented.bounds?.max, [0.01, 0.0413, 0.008]);
    const back = orientModel(model, { up: "y", unit: "m" });
    close(back.bounds?.min, [-10, -8, 0]);
    close(back.bounds?.max, [10, 8, 41.3]);
    const inches = orientModel(model, { up: "y", unit: "in" });
    close(inches.bounds?.max, [0.254, 0.2032, 1.04902]);
  });

  test("the ray for points hits the rotated model and names the OBJ object", async () => {
    serve({ [`${FILES}mini.obj`]: MINI_OBJ });
    const model = orientModel(await loadModel(mesh("obj", "mini.obj")), { up: "z", unit: "mm" });
    const camera = new PerspectiveCamera(45, 2, 0.001, 10);
    camera.position.set(0, 0.02, 0.2);
    camera.lookAt(0, 0.02, 0);
    const anchor = castAnchor(
      { model: model.scene, camera, target: [0, 0.02, 0], size: { width: 200, height: 100 } },
      { x: 100, y: 50 },
    );
    expect(anchor?.node).toBe("Body");
    // The miniature's front (at y = −8 mm in the file) is at z = +8 mm after rotating.
    expect(anchor?.position[2]).toBeCloseTo(0.008, 5);
  });

  test("OBJ without MTL: neutral matte material and computed normals", async () => {
    const plain = MINI_OBJ.replace("mtllib mini.mtl\n", "").replace("usemtl paint\n", "");
    serve({ [`${FILES}mini.obj`]: plain });
    const model = await loadModel(mesh("obj", "mini.obj"));
    const material = model.meshes[0]?.mesh.material as MeshStandardMaterial;
    expect(material.isMeshStandardMaterial).toBe(true);
    expect(model.meshes[0]?.mesh.geometry.getAttribute("normal")).toBeTruthy();
  });

  test.each([
    ["an MTL outside the version", "mtllib ../../../a2/versions/1/files/evil.mtl", ""],
    ["an MTL from a foreign host", "mtllib https://cdn.example.com/evil.mtl", ""],
    [
      "a texture from a foreign host",
      "mtllib mini.mtl",
      "newmtl paint\nKd 1 0 0\nmap_Kd https://cdn.example.com/paint.png\n",
    ],
  ])("%s is not loaded; the model appears anyway", async (_, mtllib, mtl) => {
    const srcs = images();
    const requested = serve({
      [`${FILES}mini.obj`]: MINI_OBJ.replace("mtllib mini.mtl", mtllib),
      [`${FILES}mini.mtl`]: mtl,
    });
    const model = await loadModel(mesh("obj", "mini.obj"));
    close(model.bounds?.max, [10, 8, 41.3]);
    expect(srcs).toEqual([]);
    expect(requested.every((url) => url.startsWith(`${ORIGIN}${FILES}`))).toBe(true);
    expect((materialOf(model) as unknown as MeshStandardMaterial).map ?? null).toBeNull();
  });

  test("the hidden-node rules apply to OBJ object names", async () => {
    const withCollision = `${MINI_OBJ}o UCX_Body\nf 1 2 3\n`;
    serve({ [`${FILES}mini.obj`]: withCollision });
    const model = await loadModel(mesh("obj", "mini.obj"));
    expect(model.hidden.roots.map((o) => o.userData.name)).toEqual(["UCX_Body"]);
    expect(model.meshes.map(({ mesh }) => mesh.userData.name)).toEqual(["Body"]);
  });

  test.each(["mini.stl", "mini-ascii.stl"])(
    "STL (%s): neutral material, box in file units",
    async (name) => {
      const requested = serve({ [`${FILES}${name}`]: new Uint8Array(fixture(name)) });
      const model = await loadModel(mesh("stl", name));
      expect(requested).toEqual([`${ORIGIN}${FILES}${name}`]);
      close(model.bounds?.min, [-10, -8, 0]);
      close(model.bounds?.max, [10, 8, 41.3]);
      const material = model.meshes[0]?.mesh.material as MeshStandardMaterial | undefined;
      expect(material?.isMeshStandardMaterial).toBe(true);
      close(orientModel(model, { up: "z", unit: "mm" }).bounds?.max, [0.01, 0.0413, 0.008]);
    },
  );

  test("reports progress and can be cancelled", async () => {
    serve({ [`${FILES}mini.obj`]: MINI_OBJ });
    const progress: LoadProgress[] = [];
    await loadModel(mesh("obj", "mini.obj"), { onProgress: (p) => progress.push(p) });
    expect(progress.at(-1)?.loaded).toBe(MINI_OBJ.length);
    const controller = new AbortController();
    controller.abort();
    await expect(
      loadModel(mesh("obj", "mini.obj"), { signal: controller.signal }),
    ).rejects.toThrow();
  });

  test("a glTF stays as it is with orientModel", async () => {
    serve({ [`${FILES}box.glb`]: BOX_GLB });
    const model = await loadModel(fromFiles("box.glb"));
    expect(orientModel(model, { up: "z", unit: "mm" })).toBe(model);
  });

  test("firstMaterialLibrary: the first mtllib before the first face", () => {
    expect(firstMaterialLibrary("# x\nmtllib  a b.mtl \nv 0 0 0\n")).toBe("a b.mtl");
    expect(firstMaterialLibrary("v 0 0 0\nf 1 1 1\nmtllib late.mtl\n")).toBeUndefined();
    expect(firstMaterialLibrary("mtllibx y\n")).toBeUndefined();
    expect(firstMaterialLibrary("")).toBeUndefined();
  });
});
