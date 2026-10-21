// Verortete Kommentare am 3D-Modell (F-53, ADR 0013): aus einem Klick auf die Oberfläche wird der Anker `surface`, und
// ein Punkt des Modells wird auf die Leinwand projiziert. Rechnet mit three.js (Strahl, Projektion), aber nicht mit WebGL;
// zieht three.js nach: nur aus dem Chunk des Viewers importieren, nie aus dem Haupt-Bundle.
//
// Das Modell steht unverändert im Ursprung (`<primitive object={model.scene} />`): Weltraum und Modellraum sind dasselbe,
// Meter, glTF-Achsen mit Y oben. Darum sind die Zahlen des Strahls schon die des Ankers.
import {
  type Intersection,
  Matrix3,
  type Mesh,
  type Object3D,
  type PerspectiveCamera,
  Raycaster,
  Vector2,
  Vector3,
} from "three";
import { type CameraLink, type CameraSeat, settle, syncCamera } from "@/lib/camera-link";
import { HIDDEN_BY_ENGINE } from "@/lib/load-model";
import {
  FLIGHT_MS,
  type Flight,
  flightAt,
  type Look,
  type Pixel,
  type Vec3,
} from "@/lib/model-view";
import type { SurfaceAnchor } from "@/lib/pins";

/** Der Vektor als Tripel, wie die reine Rechnung (`model-view`) ihn kennt. */
export const vec3 = ({ x, y, z }: Vector3): Vec3 => [x, y, z];

/** Was die Rechnung von der Szene braucht: das Modell (nur daran trifft der Strahl), die Kamera und die Leinwand. */
export type SceneView = {
  model: Object3D;
  camera: PerspectiveCamera;
  /** Blickziel der Orbit-Steuerung. */
  target: Vec3;
  size: { width: number; height: number };
};

/** Ein Marker, dessen Mitte weiter als so viele Pixel außerhalb der Leinwand liegt, gilt als nicht im Bild. */
const MARGIN = 16;

/** Auf fünf Stellen gerundet (Zehntelmillimeter): Der Anker bleibt kurz, und es gibt kein −0 (`+ 0`). */
const round = (value: number) => Math.round(value * 1e5) / 1e5 + 0;
const rounded = (values: readonly number[]) => values.map(round);

/**
 * Kann der Strahl das Objekt treffen? Es muss samt seinen Vorfahren sichtbar sein (three.js lässt den Strahl auch
 * unsichtbare Objekte treffen), und keiner davon darf ein Knoten sein, den eine Game-Engine nicht zeichnet (Kollision u. a.,
 * `HIDDEN_BY_ENGINE`): Auch eingeblendet sind solche Formen nicht der Ort eines Punkts.
 */
function pickable(object: Object3D | null): boolean {
  for (let o = object; o; o = o.parent) {
    if (!o.visible || o.userData[HIDDEN_BY_ENGINE]) return false;
  }
  return true;
}

/** Der erste Treffer auf einer sichtbaren Fläche; Linien und Punkte zählen nicht (three.js lässt sie bis einen Meter neben dem Strahl treffen). */
const firstHit = (ray: Raycaster, model: Object3D): Intersection | undefined =>
  ray
    .intersectObject(model, true)
    .find((hit) => (hit.object as Mesh).isMesh && pickable(hit.object));

/**
 * Der Name des getroffenen Knotens: der Name aus der glTF-Datei, den GLTFLoader unverändert in `userData.name` legt
 * (`name` selbst macht three.js eindeutig und ersetzt Leerzeichen; „Hull Aft“ wird „Hull_Aft“). Ein Knoten mit mehreren
 * Primitiven wird zu einer Gruppe, deren Kinder die Meshes sind: Dann zählt die Gruppe. Sonst gibt es keinen Namen: Was
 * three.js einem Mesh ohne benannten Knoten ausdenkt (`mesh_0`, bereinigt, mit Nummer) steht nicht in der Datei, und ein
 * benannter Vorfahre ist nicht der getroffene Knoten.
 */
function nodeName(hit: Object3D, model: Object3D): string | undefined {
  const named = (object: Object3D) => {
    const name: unknown = object.userData.name;
    return typeof name === "string" && name ? name : undefined;
  };
  const { parent } = hit;
  return (
    named(hit) ??
    (parent && parent !== model && parent.type === "Group" ? named(parent) : undefined)
  );
}

/**
 * Wirft einen Strahl durch den Punkt `at` der Leinwand und macht aus dem ersten sichtbaren Treffer den Anker `surface`:
 * Position und Normale auf der Fläche (die Normale zeigt zur Kamera, auch bei einer zweiseitigen Fläche von hinten),
 * der Name des Knotens und die Kamera, aus der geklickt wurde. `undefined`, wenn der Strahl das Modell verfehlt.
 * `on` (die Rendition, auf die sich der Anker bezieht) setzt der Aufrufer.
 */
export function castAnchor(
  { model, camera, target, size }: SceneView,
  at: Pixel,
): SurfaceAnchor | undefined {
  camera.updateMatrixWorld();
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2((at.x / size.width) * 2 - 1, 1 - (at.y / size.height) * 2), camera);
  const hit = firstHit(ray, model);
  if (!hit) return undefined;
  const normal = hit.face?.normal
    .clone()
    .applyNormalMatrix(new Matrix3().getNormalMatrix(hit.object.matrixWorld))
    .normalize();
  if (normal && normal.dot(ray.ray.direction) > 0) normal.negate();
  const node = nodeName(hit.object, model);
  return {
    kind: "surface",
    position: rounded(hit.point.toArray()),
    ...(normal && { normal: rounded(normal.toArray()) }),
    ...(node && { node }),
    camera: {
      position: rounded(camera.position.toArray()),
      target: rounded(target),
      fov: round(camera.fov),
    },
  };
}

/** Wo ein Punkt des Modells auf der Leinwand steht (Pixel) und ob er im Bild ist (nicht hinter der Kamera oder weit daneben). */
export function projectPoint({ camera, size }: SceneView, position: Vec3) {
  camera.updateMatrixWorld();
  const point = new Vector3(...position);
  // Die Kamera blickt in ihrem Raum entlang −Z; was dahinter liegt, projiziert three.js gespiegelt.
  const inFront = point.clone().applyMatrix4(camera.matrixWorldInverse).z < 0;
  point.project(camera);
  const x = ((point.x + 1) / 2) * size.width;
  const y = ((1 - point.y) / 2) * size.height;
  const inView =
    inFront &&
    x >= -MARGIN &&
    x <= size.width + MARGIN &&
    y >= -MARGIN &&
    y <= size.height + MARGIN;
  return { x, y, inView };
}

/**
 * Verdeckt etwas vom Modell den Punkt `position`, von der Kamera aus gesehen? Der Punkt liegt selbst auf der Fläche; der
 * Strahl zu ihm endet darum `tolerance` Meter davor, sonst träfe er sich selbst.
 */
export function isOccluded({ model, camera }: SceneView, position: Vec3, tolerance: number) {
  camera.updateMatrixWorld();
  const origin = camera.getWorldPosition(new Vector3());
  const to = new Vector3(...position);
  const distance = origin.distanceTo(to);
  const ray = new Raycaster(origin, to.sub(origin).normalize(), 0, distance - tolerance);
  return firstHit(ray, model) !== undefined;
}

/** Die Orbit-Steuerung, soweit eine Ansicht sie braucht. */
export type Orbit = { target: Vector3; update: () => unknown };

/** Die Steuerung, soweit sie einen nachlaufenden Schwung kennt (OrbitControls von three-stdlib mit Dämpfung). */
export type Inertial = Orbit & {
  enableDamping: boolean;
  getAzimuthalAngle(): number;
  setAzimuthalAngle(angle: number): void;
  getPolarAngle(): number;
  setPolarAngle(angle: number): void;
};

/**
 * Beendet einen Schwung, der nach dem Wischen noch nachläuft, ohne dass die Kamera springt: Sonst triebe er sie nach der
 * Fahrt wieder fort und ließe die Fahrt als fremde Bewegung abbrechen. `setAzimuthalAngle` und `setPolarAngle` setzen den
 * Schwung auf den Weg zum gegebenen Winkel, mit dem jetzigen also auf null. Ein Rest vom Verschieben hat keine solche
 * Funktion; er wird in einem Bild zu Ende gerechnet (ein kleiner Sprung des Ziels, nur nach dem Verschieben mit Nachlauf).
 */
export function stopInertia(orbit: Inertial) {
  orbit.setAzimuthalAngle(orbit.getAzimuthalAngle());
  orbit.setPolarAngle(orbit.getPolarAngle());
  const damping = orbit.enableDamping;
  orbit.enableDamping = false;
  orbit.update();
  orbit.enableDamping = damping;
}

/** Stellt die Kamera auf die Ansicht: Position und Ziel, die Steuerung richtet sie danach aus und hält ihre Grenzen ein. */
export function applyLook(camera: PerspectiveCamera, orbit: Orbit, { position, target }: Look) {
  camera.position.set(...position);
  orbit.target.set(...target);
  orbit.update();
}

/**
 * Der Abgleich einer Szene mit der gemeinsamen Kamera (Finale), einmal je Bild nach der Steuerung: Hat die Steuerung die Kamera
 * bewegt, geht die Ansicht an alle anderen; hat jemand anderes eine veröffentlicht, stellt diese Szene ihre Kamera darauf
 * (ein Nachlauf der eigenen Steuerung endet vorher) und merkt sich, was ihre Steuerung daraus gemacht hat.
 */
export function coupleCamera(
  link: CameraLink,
  token: string,
  seat: CameraSeat,
  camera: PerspectiveCamera,
  orbit: Inertial,
) {
  const shown = (): Look => ({ position: vec3(camera.position), target: vec3(orbit.target) });
  const next = syncCamera(link, token, seat, shown());
  if (!next) return;
  stopInertia(orbit);
  applyLook(camera, orbit, next);
  settle(seat, shown());
}

/** Eine laufende Fahrt der Kamera: der Plan und die Stelle, an die sie die Kamera zuletzt gestellt hat. */
export type Run = { plan: Flight; last: Vector3 };

/** Beginnt zur Zeit `now` (ms) eine Fahrt von der jetzigen Ansicht zu `to`; `ms` 0 ist ein Sprung. */
export function startFlight(
  camera: PerspectiveCamera,
  orbit: Orbit,
  to: Look,
  now: number,
  ms = FLIGHT_MS,
): Run {
  const from = { position: vec3(camera.position), target: vec3(orbit.target) };
  return { plan: { from, to, start: now, ms }, last: camera.position.clone() };
}

/**
 * Ein Schritt der Fahrt zur Zeit `now` (ms): `flying` (es folgt ein weiteres Bild), `arrived` (die Kamera steht genau bei
 * der Zielansicht) oder `interrupted`: Jemand hat die Kamera seit dem letzten Schritt bewegt (Zeiger, Rad, Tasten,
 * „Kamera zurücksetzen“), sie gehört wieder ihm, und die Fahrt rührt sie nicht mehr an. Was die Steuerung selbst an der
 * gestellten Ansicht ändert (ihre Grenzen), liest `last` mit, denn es wird nach dem Stellen gemerkt.
 */
export function stepFlight(
  run: Run,
  camera: PerspectiveCamera,
  orbit: Orbit,
  now: number,
): "flying" | "arrived" | "interrupted" {
  if (camera.position.distanceToSquared(run.last) > 1e-12) return "interrupted";
  const { look, done } = flightAt(run.plan, now);
  applyLook(camera, orbit, look);
  run.last.copy(camera.position);
  return done ? "arrived" : "flying";
}
