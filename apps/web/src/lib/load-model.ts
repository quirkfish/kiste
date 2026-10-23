// Laden, Umschalten und Freigeben eines Modells (glTF, OBJ, STL) für den 3D-Viewer. Zieht three.js nach: nur aus dem
// Chunk des Viewers importieren, nie aus dem Haupt-Bundle.
import { isHiddenByEngine } from "@kiste/core";
import { MODEL_UNIT_METERS, type ModelOrientation } from "@kiste/core/model-orientation";
import {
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

/** Farbe des Drahtgitters: unbeleuchtet und einheitlich, auf hellem wie dunklem Grund zu sehen. */
const WIREFRAME_COLOR = "#3b82f6";
/** Farbe der eingeblendeten Kollisions- und Hilfsformen: unbeleuchtet, halbtransparent, deutlich anders als das Drahtgitter. */
const HIDDEN_COLOR = "#f97316";
/** Farbe eines OBJ/STL ohne Material: ein neutrales Grau wie Ton oder Druckharz. */
const NEUTRAL_COLOR = "#b4b4b4";

/**
 * Markiert in `userData` einen Knoten, den eine Game-Engine nicht zeichnet (`isHiddenByEngine`). Der Strahl für Punkte am
 * Modell (`model-anchor`) übergeht ihn samt Kindern, auch wenn er eingeblendet ist.
 */
export const HIDDEN_BY_ENGINE = "kisteHiddenByEngine";

export type LoadedModel = {
  /** Die Szene, bereit für `<primitive>`; gehört dem Viewer, der sie mit `disposeModel` wieder freigibt. */
  scene: Object3D;
  /** Bounding Box der Szene in Metern, Y oben; `undefined`, wenn sie nichts Sichtbares enthält. */
  bounds: Bounds | undefined;
  /** Die Meshes mit ihren eigenen Materialien, für das Drahtgitter und zum Freigeben. */
  meshes: { mesh: Mesh; material: Material | Material[] }[];
  /** Material des Drahtgitters, für alle Meshes gemeinsam. */
  wireframe: MeshBasicMaterial;
  /**
   * Knoten, die eine Game-Engine nicht zeichnet (Kollision, Occluder, Navmesh; `isHiddenByEngine`), samt Kindern
   * ausgeblendet. `roots` sind die Knoten mit dem Namen, `meshes` alle Meshes darunter mit ihren eigenen Materialien (zum
   * Freigeben); gezeichnet werden sie, wenn eingeblendet, einheitlich mit `material`. Nicht in `bounds`, nicht im Drahtgitter.
   */
  hidden: {
    roots: Object3D[];
    meshes: { mesh: Mesh; material: Material | Material[] }[];
    material: MeshBasicMaterial;
  };
  /**
   * Nur bei OBJ und STL: die Gruppe, die das Modell nach `metadata.model` dreht (Z oben → Y oben) und in Meter skaliert
   * (`orientModel`). glTF hat Einheit und Achsen festgelegt.
   */
  orientation?: Object3D;
};

/** Wie weit das Laden ist: geladene und gesamte Bytes (0, wenn der Server keine Größe nennt). */
export type LoadProgress = { loaded: number; total: number };

export type LoadOptions = {
  /** Fortschritt beim Laden der Hauptdatei; danach (beim Aufbereiten) `loaded === total`. */
  onProgress?: (progress: LoadProgress) => void;
  /** Bricht das Laden ab (laufende Anfragen enden); `loadModel` scheitert dann. */
  signal?: AbortSignal;
};

/** Neutrales, beleuchtetes Material für OBJ/STL ohne eigenes. */
const neutralMaterial = (vertexColors = false) =>
  new MeshStandardMaterial({ color: NEUTRAL_COLOR, roughness: 0.75, metalness: 0, vertexColors });

/** Lässt den Browser einmal zeichnen (etwa die Anzeige „wird aufbereitet“), bevor ein langer synchroner Schritt beginnt. */
const yieldToBrowser = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Die erste `mtllib` eines OBJ, ohne reguläre Ausdrücke über den ganzen Text: Zeile für Zeile bis zur ersten Fläche
 * (danach kommt in der Praxis keine mehr). Der OBJLoader liest sie zwar auch, aber erst beim Parsen, und die Materialien
 * braucht er vorher.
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
 * Ein glTF. Jede weitere Adresse (Buffer, Texturen) prüft `allowedUrl` über den `manager`: Fremde Hosts und andere Pfade
 * der API lädt der Viewer nicht. Ein gesperrter Buffer lässt das Laden scheitern, eine gesperrte Textur fehlt nur.
 * Komprimierte Geometrie (Draco, Meshopt) und KTX2-Texturen bringen keinen Decoder mit; die Decoder kämen sonst von einem
 * CDN (N-5). Solche Modelle scheitern, und der Viewer fällt auf die Dateiinfo zurück.
 */
async function loadGltf(source: ModelSource, manager: LoadingManager, progress: Progress) {
  const gltf = await new GLTFLoader(manager).loadAsync(source.url, progress);
  // Ein glTF ohne Szene ist gültig, zeigt aber nichts.
  return gltf.scene ?? new Group();
}

/**
 * Ein OBJ mit der ersten `.mtl`, die es nennt, und deren Texturen; alles aus derselben Version (`allowedUrl`). Fehlt die
 * `.mtl` oder ist sie gesperrt, erscheint das Modell im neutralen Material; eine gesperrte oder fehlende Textur fehlt nur
 * (das Material bleibt ohne sie neutral). Objekte (`o`/`g`) heißen in `userData.name` wie in der Datei, wie beim glTF.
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
      // Vorab anlegen: Eine gesperrte Textur wirft schon beim Anlegen, und dann soll nur dieses Material neutral sein.
      for (const name of Object.keys(materials.materialsInfo)) {
        try {
          materials.create(name);
        } catch {
          materials.materials[name] = neutralMaterial();
        }
      }
      loader.setMaterials(materials);
    } catch {
      // ponytail: ohne `.mtl` zeigt das Modell das neutrale Material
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
      // Der OBJLoader legt ohne `.mtl` glänzende Phong-Materialien an; neutral und matt liest sich ein Modell besser.
      const vertexColors = [mesh.material].flat().some((m) => m.vertexColors);
      [mesh.material].flat().forEach((m) => {
        m.dispose();
      });
      mesh.material = neutralMaterial(vertexColors);
    }
  });
  return group;
}

/** Ein STL (binär oder ASCII) im neutralen Material, mit Farben je Fläche, wenn die Datei welche hat. */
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
 * Lädt das Modell. Jede Adresse prüft `allowedUrl`: Fremde Hosts und andere Pfade der API lädt der Viewer nicht (siehe
 * `loadGltf`, `loadObj`). OBJ und STL hängen in einer Gruppe (`LoadedModel.orientation`), die `orientModel` nach
 * `metadata.model` dreht und skaliert; ohne Aufruf gilt Y oben, Meter.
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
    else content = await loadGltf(source, manager, progress);
    signal?.throwIfAborted();
    if (!source.format) return prepare(content);
    const orientation = new Group();
    orientation.add(content);
    const scene = new Group();
    scene.add(orientation);
    return { ...prepare(scene), orientation };
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

/** Ausgeblendete Knoten, Meshes und Bounding Box der geladenen Szene. */
function prepare(scene: Object3D): LoadedModel {
  const hidden: LoadedModel["hidden"] = {
    roots: [],
    meshes: [],
    material: new MeshBasicMaterial({
      color: HIDDEN_COLOR,
      transparent: true,
      opacity: 0.35,
      // Von beiden Seiten: Kollisionsformen sind oft nicht sauber nach außen ausgerichtet, und man sieht auch ihr Inneres.
      side: DoubleSide,
      depthWrite: false,
      toneMapped: false,
    }),
  };
  const meshes: LoadedModel["meshes"] = [];
  // Ohne Rekursion und jedes Objekt einmal: Der Graph stammt aus einer hochgeladenen Datei.
  const seen = new Set<Object3D>();
  const stack: [Object3D, boolean][] = [[scene, false]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [object, inHidden] = next;
    if (seen.has(object)) continue;
    seen.add(object);
    // GLTFLoader legt den Namen des Knotens unverändert in `userData.name` (`name` macht three.js eindeutig).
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
    // Rückwärts auf den Stapel: So kommen die Kinder in ihrer Reihenfolge dran, wie bei `traverse`.
    for (const child of [...object.children].reverse()) stack.push([child, inHidden || root]);
  }
  return {
    scene,
    bounds: measure(scene, hidden.roots),
    meshes,
    wireframe: new MeshBasicMaterial({
      color: WIREFRAME_COLOR,
      wireframe: true,
      toneMapped: false,
    }),
    hidden,
  };
}

/** Die Bounding Box der Szene ohne die ausgeblendeten Knoten (`roots`), in Weltkoordinaten. */
function measure(scene: Object3D, roots: Object3D[]): Bounds | undefined {
  scene.updateMatrixWorld(true);
  // `Box3.setFromObject` sieht `visible` nicht: Die ausgeblendeten Knoten hängen dafür kurz nicht in der Szene.
  const parents = roots.map((root) => root.parent);
  for (const root of roots) root.removeFromParent();
  const box = new Box3().setFromObject(scene);
  for (const [i, root] of roots.entries()) parents[i]?.add(root);
  return box.isEmpty()
    ? undefined
    : { min: box.min.toArray() as Vec3, max: box.max.toArray() as Vec3 };
}

/**
 * Dreht und skaliert ein OBJ/STL nach Ausrichtung und Einheit (`metadata.model`, mit Standardwerten): Z oben wird zu Y oben
 * (−90° um X, wie der glTF-Export von Blender), die Einheit zu Metern. Gibt das Modell mit neuer `bounds` zurück (ein neues
 * Objekt, damit die Szene Kamera und Gitter neu ausrichtet); ein glTF bleibt, wie es ist.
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

/** Blendet die Knoten, die eine Game-Engine nicht zeichnet (`LoadedModel.hidden`), ein oder wieder aus. */
export function setHiddenShown(model: LoadedModel, shown: boolean) {
  for (const root of model.hidden.roots) root.visible = shown;
}

/**
 * Drahtgitter an oder aus. Statt `material.wireframe` bekommen die Meshes ein eigenes, unbeleuchtetes Material:
 * Beleuchtete Linien wären je nach Licht und Normalen (oder ohne Normalen) fast schwarz.
 */
export function setWireframe(model: LoadedModel, on: boolean) {
  for (const { mesh, material } of model.meshes) mesh.material = on ? model.wireframe : material;
}

/**
 * Gibt Geometrien, Materialien und Texturen auf der Grafikkarte frei. Bilder, die der Loader als `ImageBitmap`
 * dekodiert hat, räumt der Browser nicht selbst ab; sie werden geschlossen.
 */
export function disposeModel(model: LoadedModel) {
  model.scene.traverse((object) => {
    const { geometry, skeleton, material } = object as Partial<Mesh & SkinnedMesh>;
    geometry?.dispose();
    skeleton?.dispose();
    // Linien und Punkte; die Materialien der Meshes folgen unten, auch wenn gerade das Drahtgitter (oder bei den
    // ausgeblendeten Knoten das einheitliche Material) hängt.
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
