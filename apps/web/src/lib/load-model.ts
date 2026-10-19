// Laden, Umschalten und Freigeben eines glTF-Modells für den 3D-Viewer. Zieht three.js nach: nur aus dem
// Chunk des Viewers importieren, nie aus dem Haupt-Bundle.
import {
  Box3,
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

export type LoadedModel = {
  /** Die Szene des glTF, bereit für `<primitive>`; gehört dem Viewer, der sie mit `disposeModel` wieder freigibt. */
  scene: Object3D;
  /** Bounding Box der Szene; `undefined`, wenn sie nichts Sichtbares enthält. */
  bounds: Bounds | undefined;
  /** Die Meshes mit ihren eigenen Materialien, für das Drahtgitter und zum Freigeben. */
  meshes: { mesh: Mesh; material: Material | Material[] }[];
  /** Material des Drahtgitters, für alle Meshes gemeinsam. */
  wireframe: MeshBasicMaterial;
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
  const box = new Box3().setFromObject(scene);
  const meshes: LoadedModel["meshes"] = [];
  scene.traverse((object) => {
    const mesh = object as Mesh;
    if (mesh.isMesh) meshes.push({ mesh, material: mesh.material });
  });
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
  };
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
    // Linien und Punkte; die Materialien der Meshes folgen unten, auch wenn gerade das Drahtgitter hängt.
    if (!(object as Mesh).isMesh && material) [material].flat().forEach(disposeMaterial);
  });
  for (const { material } of model.meshes) [material].flat().forEach(disposeMaterial);
  model.wireframe.dispose();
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
