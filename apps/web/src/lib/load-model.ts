// Laden, Umschalten und Freigeben eines glTF-Modells für den 3D-Viewer. Zieht three.js nach: nur aus dem
// Chunk des Viewers importieren, nie aus dem Haupt-Bundle.
import { isHiddenByEngine } from "@kiste/core";
import {
  Box3,
  DoubleSide,
  Group,
  LoadingManager,
  type Material,
  type Mesh,
  MeshBasicMaterial,
  type Object3D,
  type SkinnedMesh,
  type Texture,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { allowedUrl, type ModelSource } from "@/lib/model-source";
import type { Bounds, Vec3 } from "@/lib/model-view";

/** Farbe des Drahtgitters: unbeleuchtet und einheitlich, auf hellem wie dunklem Grund zu sehen. */
const WIREFRAME_COLOR = "#3b82f6";
/** Farbe der eingeblendeten Kollisions- und Hilfsformen: unbeleuchtet, halbtransparent, deutlich anders als das Drahtgitter. */
const HIDDEN_COLOR = "#f97316";

/**
 * Markiert in `userData` einen Knoten, den eine Game-Engine nicht zeichnet (`isHiddenByEngine`). Der Strahl für Punkte am
 * Modell (`model-anchor`) übergeht ihn samt Kindern, auch wenn er eingeblendet ist.
 */
export const HIDDEN_BY_ENGINE = "kisteHiddenByEngine";

export type LoadedModel = {
  /** Die Szene des glTF, bereit für `<primitive>`; gehört dem Viewer, der sie mit `disposeModel` wieder freigibt. */
  scene: Object3D;
  /** Bounding Box der Szene; `undefined`, wenn sie nichts Sichtbares enthält. */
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
};

/**
 * Lädt das glTF. Jede weitere Adresse (Buffer, Texturen) prüft `allowedUrl`: Fremde Hosts und andere Pfade der
 * API lädt der Viewer nicht. Ein gesperrter Buffer lässt das Laden scheitern, eine gesperrte Textur fehlt nur.
 * Komprimierte Geometrie (Draco, Meshopt) und KTX2-Texturen bringen keinen Decoder mit; die Decoder kämen sonst
 * von einem CDN (N-5). Solche Modelle scheitern, und der Viewer fällt auf die Dateiinfo zurück.
 */
export async function loadModel(source: ModelSource): Promise<LoadedModel> {
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    const allowed = allowedUrl(url, source);
    if (!allowed) throw new Error(`Blocked model resource outside its version: ${url}`);
    return allowed;
  });
  const gltf = await new GLTFLoader(manager).loadAsync(source.url);
  // Ein glTF ohne Szene ist gültig, zeigt aber nichts.
  const scene: Object3D = gltf.scene ?? new Group();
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
  // `Box3.setFromObject` sieht `visible` nicht: Die ausgeblendeten Knoten hängen dafür kurz nicht in der Szene.
  const parents = hidden.roots.map((root) => root.parent);
  for (const root of hidden.roots) root.removeFromParent();
  const box = new Box3().setFromObject(scene);
  for (const [i, root] of hidden.roots.entries()) parents[i]?.add(root);
  return {
    scene,
    bounds: box.isEmpty()
      ? undefined
      : { min: box.min.toArray() as Vec3, max: box.max.toArray() as Vec3 },
    meshes,
    wireframe: new MeshBasicMaterial({
      color: WIREFRAME_COLOR,
      wireframe: true,
      toneMapped: false,
    }),
    hidden,
  };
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
