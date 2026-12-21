// Loading, switching and disposing a model (glTF, OBJ, STL) for the 3D viewer. Pulls in three.js: import only from the
// viewer's chunk, never from the main bundle.
import { isHiddenByEngine } from "@kiste/core";
import { MODEL_UNIT_METERS, type ModelOrientation } from "@kiste/core/model-orientation";
import {
  type AnimationClip,
  Box3,
  type BufferGeometry,
  DoubleSide,
  FileLoader,
  Group,
  LoadingManager,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  type SkinnedMesh,
  type Texture,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { allowedUrl, type ModelSource } from "@/lib/model-source";
import type { Bounds, Vec3 } from "@/lib/model-view";

/** Wireframe colour: unlit and uniform, visible on light and dark backgrounds. */
const WIREFRAME_COLOR = "#3b82f6";
/** Colour of the revealed collision and helper shapes: unlit, semi-transparent, clearly different from the wireframe. */
const HIDDEN_COLOR = "#f97316";
/** Colour of an OBJ/STL without material: a neutral grey like clay or printing resin. */
const NEUTRAL_COLOR = "#b4b4b4";

/**
 * Marks a node in `userData` that a game engine does not draw (`isHiddenByEngine`). The ray for points on the model
 * (`model-anchor`) skips it and its children, even when it is shown.
 */
export const HIDDEN_BY_ENGINE = "kisteHiddenByEngine";

export type LoadedModel = {
  /** The scene, ready for `<primitive>`; owned by the viewer, which releases it with `disposeModel`. */
  scene: Object3D;
  /** Bounding box of the scene in metres, Y up; `undefined` if it contains nothing visible. */
  bounds: Bounds | undefined;
  /** The meshes with their own materials, for the wireframe and for disposal. */
  meshes: { mesh: Mesh; material: Material | Material[] }[];
  /** Wireframe material, shared by all meshes. */
  wireframe: MeshBasicMaterial;
  /**
   * Nodes a game engine does not draw (collision, occluder, navmesh; `isHiddenByEngine`), hidden together with their
   * children. `roots` are the named nodes, `meshes` all meshes below them with their own materials (for disposal); when
   * shown they are drawn uniformly with `material`. Not in `bounds`, not in the wireframe.
   */
  hidden: {
    roots: Object3D[];
    meshes: { mesh: Mesh; material: Material | Material[] }[];
    material: MeshBasicMaterial;
  };
  /** Animation clips of a glTF (empty for OBJ and STL); the viewer plays them on request, never by itself. */
  animations: AnimationClip[];
  /**
   * OBJ and STL only: the group that rotates the model according to `metadata.model` (Z up → Y up) and scales it to
   * metres (`orientModel`). glTF has fixed units and axes.
   */
  orientation?: Object3D;
};

/** Loading progress: loaded and total bytes (0 if the server gives no size). */
export type LoadProgress = { loaded: number; total: number };

export type LoadOptions = {
  /** Progress loading the main file; afterwards (while preparing) `loaded === total`. */
  onProgress?: (progress: LoadProgress) => void;
  /** Aborts loading (running requests end); `loadModel` then fails. */
  signal?: AbortSignal;
};

/** A neutral, lit material for OBJ/STL without one of their own. */
const neutralMaterial = (vertexColors = false) =>
  new MeshStandardMaterial({ color: NEUTRAL_COLOR, roughness: 0.75, metalness: 0, vertexColors });

/** Lets the browser paint once (e.g. the "preparing" display) before a long synchronous step starts. */
const yieldToBrowser = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * The first `mtllib` of an OBJ, without regular expressions over the whole text: line by line up to the first face (in
 * practice none follows after that). OBJLoader reads it too, but only while parsing, and it needs the materials before.
 */
export function firstMaterialLibrary(text: string): string | undefined {
  for (let start = 0; start < text.length; ) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = text.length;
    let s = start;
    while (s < end && (text[s] === " " || text[s] === "\t")) s++;
    if (text.startsWith("mtllib", s) && (text[s + 6] === " " || text[s + 6] === "\t")) {
      const name = text.slice(s + 7, end).trim();
      if (name) return name;
    }
    if (text[s] === "f" && (text[s + 1] === " " || text[s + 1] === "\t")) return undefined;
    start = end + 1;
  }
  return undefined;
}

/**
 * A glTF. Every further URL (buffers, textures) is checked by `allowedUrl` via the `manager`: the viewer does not load
 * other hosts or other API paths. A blocked buffer makes loading fail, a blocked texture is just missing. Compressed
 * geometry (Draco, Meshopt) and KTX2 textures bring no decoder; the decoders would otherwise come from a CDN (N-5). Such
 * models fail, and the viewer falls back to the file info.
 */
async function loadGltf(source: ModelSource, manager: LoadingManager, progress: Progress) {
  const gltf = await new GLTFLoader(manager).loadAsync(source.url, progress);
  // A glTF without a scene is valid but shows nothing.
  return { scene: gltf.scene ?? new Group(), animations: gltf.animations ?? [] };
}

/**
 * An OBJ with the first `.mtl` it names and that file's textures; all from the same version (`allowedUrl`). If the `.mtl`
 * is missing or blocked, the model appears in the neutral material; a blocked or missing texture is just missing (the
 * material stays neutral without it). Objects (`o`/`g`) are named in `userData.name` as in the file, like with glTF.
 */
async function loadObj(source: ModelSource, manager: LoadingManager, progress: Progress) {
  const text = (await new FileLoader(manager).loadAsync(source.url, progress)) as string;
  const loader = new OBJLoader(manager);
  const library = firstMaterialLibrary(text);
  let materials: MTLLoader.MaterialCreator | undefined;
  if (library) {
    try {
      const url = new URL(library, new URL(source.url, window.location.origin)).href;
      const mtl = (await new FileLoader(manager).loadAsync(url)) as string;
      materials = new MTLLoader(manager).parse(mtl, url.slice(0, url.lastIndexOf("/") + 1));
      // Create up front: a blocked texture throws on creation already, and then only this material should be neutral.
      for (const name of Object.keys(materials.materialsInfo)) {
        try {
          materials.create(name);
        } catch {
          materials.materials[name] = neutralMaterial();
        }
      }
      loader.setMaterials(materials);
    } catch {
      // ponytail: without an `.mtl` the model shows the neutral material
      materials = undefined;
    }
  }
  await yieldToBrowser();
  const group = loader.parse(text);
  group.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    mesh.userData.name = mesh.name;
    const geometry = mesh.geometry as BufferGeometry;
    if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
    if (!materials) {
      // Without an `.mtl` OBJLoader creates shiny Phong materials; a model reads better neutral and matte.
      const vertexColors = [mesh.material].flat().some((m) => m.vertexColors);
      [mesh.material].flat().forEach((m) => {
        m.dispose();
      });
      mesh.material = neutralMaterial(vertexColors);
    }
  });
  return group;
}

/** An STL (binary or ASCII) in the neutral material, with per-face colours if the file has any. */
async function loadStl(source: ModelSource, manager: LoadingManager, progress: Progress) {
  const loader = new FileLoader(manager);
  loader.setResponseType("arraybuffer");
  const data = (await loader.loadAsync(source.url, progress)) as ArrayBuffer;
  await yieldToBrowser();
  const geometry = new STLLoader(manager).parse(data);
  const hasColors = (geometry as BufferGeometry & { hasColors?: boolean }).hasColors === true;
  const group = new Group();
  group.add(new Mesh(geometry, neutralMaterial(hasColors)));
  return group;
}

type Progress = (event: ProgressEvent) => void;

/**
 * Loads the model. Every URL is checked by `allowedUrl`: the viewer does not load other hosts or other API paths (see
 * `loadGltf`, `loadObj`). OBJ and STL hang in a group (`LoadedModel.orientation`) that `orientModel` rotates and scales
 * according to `metadata.model`; without that call Y up and metres apply.
 */
export async function loadModel(
  source: ModelSource,
  options: LoadOptions = {},
): Promise<LoadedModel> {
  const { onProgress, signal } = options;
  signal?.throwIfAborted();
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    const allowed = allowedUrl(url, source);
    if (!allowed) throw new Error(`Blocked model resource outside its version: ${url}`);
    return allowed;
  });
  const abort = () => manager.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const progress: Progress = (event) =>
    onProgress?.({ loaded: event.loaded, total: event.lengthComputable ? event.total : 0 });
  try {
    let content: Object3D;
    if (source.format === "obj") content = await loadObj(source, manager, progress);
    else if (source.format === "stl") content = await loadStl(source, manager, progress);
    else {
      const gltf = await loadGltf(source, manager, progress);
      signal?.throwIfAborted();
      return prepare(gltf.scene, gltf.animations);
    }
    signal?.throwIfAborted();
    const orientation = new Group();
    orientation.add(content);
    const scene = new Group();
    scene.add(orientation);
    return { ...prepare(scene), orientation };
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

/** Hidden nodes, meshes and bounding box of the loaded scene. */
function prepare(scene: Object3D, animations: AnimationClip[] = []): LoadedModel {
  const hidden: LoadedModel["hidden"] = {
    roots: [],
    meshes: [],
    material: new MeshBasicMaterial({
      color: HIDDEN_COLOR,
      transparent: true,
      opacity: 0.35,
      // Both sides: collision shapes are often not cleanly oriented outwards, and their inside is visible too.
      side: DoubleSide,
      depthWrite: false,
      toneMapped: false,
    }),
  };
  const meshes: LoadedModel["meshes"] = [];
  // No recursion and every object once: the graph comes from an uploaded file.
  const seen = new Set<Object3D>();
  const stack: [Object3D, boolean][] = [[scene, false]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [object, inHidden] = next;
    if (seen.has(object)) continue;
    seen.add(object);
    // GLTFLoader puts the node's name unchanged into `userData.name` (three.js makes `name` unique).
    const name: unknown = object.userData.name;
    const root = !inHidden && typeof name === "string" && isHiddenByEngine(name);
    if (root) {
      object.visible = false;
      object.userData[HIDDEN_BY_ENGINE] = true;
      hidden.roots.push(object);
    }
    const mesh = object as Mesh;
    if (mesh.isMesh) {
      if (inHidden || root) {
        hidden.meshes.push({ mesh, material: mesh.material });
        mesh.material = hidden.material;
      } else meshes.push({ mesh, material: mesh.material });
    }
    // Push in reverse: this way the children come up in their order, as with `traverse`.
    for (const child of [...object.children].reverse()) stack.push([child, inHidden || root]);
  }
  return {
    scene,
    bounds: measure(scene, hidden.roots),
    animations,
    meshes,
    wireframe: new MeshBasicMaterial({
      color: WIREFRAME_COLOR,
      wireframe: true,
      toneMapped: false,
    }),
    hidden,
  };
}

/** The scene's bounding box without the hidden nodes (`roots`), in world coordinates. */
function measure(scene: Object3D, roots: Object3D[]): Bounds | undefined {
  scene.updateMatrixWorld(true);
  // `Box3.setFromObject` ignores `visible`: the hidden nodes are briefly detached from the scene for it.
  const parents = roots.map((root) => root.parent);
  for (const root of roots) root.removeFromParent();
  const box = new Box3().setFromObject(scene);
  for (const [i, root] of roots.entries()) parents[i]?.add(root);
  return box.isEmpty()
    ? undefined
    : { min: box.min.toArray() as Vec3, max: box.max.toArray() as Vec3 };
}

/**
 * Rotates and scales an OBJ/STL according to orientation and unit (`metadata.model`, with defaults): Z up becomes Y up
 * (−90° around X, like Blender's glTF export), the unit becomes metres. Returns the model with new `bounds` (a new object
 * so the scene re-aligns camera and grid); a glTF stays as it is.
 */
export function orientModel(
  model: LoadedModel,
  orientation: Required<ModelOrientation>,
): LoadedModel {
  const group = model.orientation;
  if (!group) return model;
  group.rotation.set(orientation.up === "z" ? -Math.PI / 2 : 0, 0, 0);
  group.scale.setScalar(MODEL_UNIT_METERS[orientation.unit]);
  return { ...model, bounds: measure(model.scene, model.hidden.roots) };
}

/** Shows or hides again the nodes a game engine does not draw (`LoadedModel.hidden`). */
export function setHiddenShown(model: LoadedModel, shown: boolean) {
  for (const root of model.hidden.roots) root.visible = shown;
}

/**
 * Wireframe on or off. Instead of `material.wireframe` the meshes get their own unlit material: lit lines would be
 * almost black depending on light and normals (or without normals).
 */
export function setWireframe(model: LoadedModel, on: boolean) {
  for (const { mesh, material } of model.meshes) mesh.material = on ? model.wireframe : material;
}

/**
 * Releases geometries, materials and textures on the GPU. The browser does not clean up images the loader decoded as
 * `ImageBitmap` by itself; they are closed.
 */
export function disposeModel(model: LoadedModel) {
  model.scene.traverse((object) => {
    const { geometry, skeleton, material } = object as Partial<Mesh & SkinnedMesh>;
    geometry?.dispose();
    skeleton?.dispose();
    // Lines and points; the meshes' materials follow below, even while the wireframe material (or, for the hidden nodes,
    // the uniform material) is attached.
    if (!(object as Mesh).isMesh && material) [material].flat().forEach(disposeMaterial);
  });
  for (const { material } of [...model.meshes, ...model.hidden.meshes]) {
    [material].flat().forEach(disposeMaterial);
  }
  model.wireframe.dispose();
  model.hidden.material.dispose();
}

function disposeMaterial(material: Material) {
  for (const value of Object.values(material)) {
    if ((value as Partial<Texture> | null)?.isTexture) disposeTexture(value as Texture);
  }
  material.dispose();
}

function disposeTexture(texture: Texture) {
  texture.dispose();
  const image: unknown = texture.source.data;
  if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
}
