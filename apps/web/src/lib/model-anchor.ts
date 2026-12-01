// Anchored comments on the 3D model (F-53, ADR 0013): a click on the surface becomes a `surface` anchor, and a point of
// the model is projected onto the canvas. Computes with three.js (ray, projection) but not with WebGL; pulls in
// three.js: import only from the viewer's chunk, never from the main bundle.
//
// The model sits unchanged at the origin (`<primitive object={model.scene} />`): world space and model space are the
// same, metres, glTF axes with Y up. That is why the ray's numbers are already the anchor's.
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

/** The vector as a triple, as the pure math (`model-view`) knows it. */
export const vec3 = ({ x, y, z }: Vector3): Vec3 => [x, y, z];

/** What the math needs from the scene: the model (the ray only hits that), the camera and the canvas. */
export type SceneView = {
  model: Object3D;
  camera: PerspectiveCamera;
  /** Target of the orbit controls. */
  target: Vec3;
  size: { width: number; height: number };
};

/** A marker whose centre lies more than this many pixels outside the canvas counts as out of view. */
const MARGIN = 16;

/** Rounded to five places (tenths of a millimetre): the anchor stays short, and there is no −0 (`+ 0`). */
const round = (value: number) => Math.round(value * 1e5) / 1e5 + 0;
const rounded = (values: readonly number[]) => values.map(round);

/**
 * Can the ray hit the object? It and its ancestors must be visible (three.js lets the ray hit invisible objects too), and
 * none of them may be a node a game engine does not draw (collision etc., `HIDDEN_BY_ENGINE`): even when shown, such
 * shapes are not the location of a point.
 */
function pickable(object: Object3D | null): boolean {
  for (let o = object; o; o = o.parent) {
    if (!o.visible || o.userData[HIDDEN_BY_ENGINE]) return false;
  }
  return true;
}

/** The first hit on a visible surface; lines and points do not count (three.js lets them hit up to a metre beside the ray). */
const firstHit = (ray: Raycaster, model: Object3D): Intersection | undefined =>
  ray
    .intersectObject(model, true)
    .find((hit) => (hit.object as Mesh).isMesh && pickable(hit.object));

/**
 * The name of the node hit: the name from the glTF file, which GLTFLoader puts unchanged into `userData.name` (three.js
 * makes `name` itself unique and replaces spaces; "Hull Aft" becomes "Hull_Aft"). A node with several primitives becomes
 * a group whose children are the meshes: then the group counts. Otherwise there is no name: what three.js makes up for a
 * mesh without a named node (`mesh_0`, sanitized, numbered) is not in the file, and a named ancestor is not the node hit.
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
 * Casts a ray through point `at` on the canvas and turns the first visible hit into a `surface` anchor: position and
 * normal on the surface (the normal faces the camera, even for a double-sided surface hit from behind), the node's name
 * and the camera the click came from. `undefined` if the ray misses the model. The caller sets `on` (the rendition the
 * anchor refers to).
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

/** Where a point of the model sits on the canvas (pixels) and whether it is in view (not behind the camera or far off). */
export function projectPoint({ camera, size }: SceneView, position: Vec3) {
  camera.updateMatrixWorld();
  const point = new Vector3(...position);
  // The camera looks along −Z in its own space; three.js projects what lies behind it mirrored.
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
 * Does part of the model hide point `position`, seen from the camera? The point itself lies on the surface; the ray to it
 * therefore ends `tolerance` metres before it, otherwise it would hit itself.
 */
export function isOccluded({ model, camera }: SceneView, position: Vec3, tolerance: number) {
  camera.updateMatrixWorld();
  const origin = camera.getWorldPosition(new Vector3());
  const to = new Vector3(...position);
  const distance = origin.distanceTo(to);
  const ray = new Raycaster(origin, to.sub(origin).normalize(), 0, distance - tolerance);
  return firstHit(ray, model) !== undefined;
}

/** The orbit controls, as far as a view needs them. */
export type Orbit = { target: Vector3; update: () => unknown };

/** The controls, as far as they have trailing momentum (OrbitControls from three-stdlib with damping). */
export type Inertial = Orbit & {
  enableDamping: boolean;
  getAzimuthalAngle(): number;
  setAzimuthalAngle(angle: number): void;
  getPolarAngle(): number;
  setPolarAngle(angle: number): void;
};

/**
 * Stops momentum still running after a swipe, without the camera jumping: otherwise it would push the camera on after
 * the flight and make the flight abort as a foreign movement. `setAzimuthalAngle` and `setPolarAngle` set the momentum
 * on its way to the given angle, so with the current one to zero. A remainder from panning has no such function; it is
 * computed to the end in one frame (a small jump of the target, only after panning with momentum).
 */
export function stopInertia(orbit: Inertial) {
  orbit.setAzimuthalAngle(orbit.getAzimuthalAngle());
  orbit.setPolarAngle(orbit.getPolarAngle());
  const damping = orbit.enableDamping;
  orbit.enableDamping = false;
  orbit.update();
  orbit.enableDamping = damping;
}

/** Sets the camera to the view: position and target; the controls then align it and keep their limits. */
function applyLook(camera: PerspectiveCamera, orbit: Orbit, { position, target }: Look) {
  camera.position.set(...position);
  orbit.target.set(...target);
  orbit.update();
}

/** A camera flight in progress: the plan and the place it last put the camera. */
export type Run = { plan: Flight; last: Vector3 };

/** Starts a flight from the current view to `to` at time `now` (ms); `ms` 0 is a jump. */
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
 * One step of the flight at time `now` (ms): `flying` (another frame follows), `arrived` (the camera is exactly at the
 * target view) or `interrupted`: someone moved the camera since the last step (pointer, wheel, keys, "Reset camera"), it
 * belongs to them again, and the flight no longer touches it. What the controls themselves change about the set view
 * (their limits) is picked up by `last`, because it is recorded after setting.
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
