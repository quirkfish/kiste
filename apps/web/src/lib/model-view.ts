// Camera, ground grid and keyboard control of the 3D viewer as pure math (without three.js, so it is testable).
import type { SurfaceAnchor } from "@/lib/pins";

export type Vec3 = [number, number, number];
/** Axis-aligned bounding box in metres (glTF unit), Y points up. */
export type Bounds = { min: Vec3; max: Vec3 };

/** The viewer's lighting presets; `model-lighting` builds them. */
export const LIGHT_PRESETS = ["studio", "outdoor", "neutral"] as const;
export type LightPreset = (typeof LIGHT_PRESETS)[number];

/**
 * Background of thumbnails the viewer renders (ADR 0034): the dark slate of the cards (`--secondary` of the dark theme),
 * so a model's tile looks like the type icon's it replaces.
 */
export const THUMBNAIL_BACKGROUND = "#26313c";

/** The camera's (vertical) field of view in degrees. */
export const FOV = 45;
/** Margin around the model in the initial view. */
const MARGIN = 1.15;
/** View direction of the initial view: diagonally from the front right and a little from above. */
const VIEW_DIRECTION: Vec3 = (() => {
  const [x, y, z] = [0.6, 0.45, 1];
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
})();

/** Stand-in for an empty model: a 1 m cube on the ground. */
const FALLBACK: [Vec3, Vec3] = [
  [-0.5, 0, -0.5],
  [0.5, 1, 0.5],
];

/** Initial camera view and limits for zoom and ground grid. */
export type Framing = {
  target: Vec3;
  position: Vec3;
  near: number;
  far: number;
  minDistance: number;
  maxDistance: number;
  /** Height of the ground grid: the model's bottom. */
  floor: number;
  /** Radius of the bounding sphere. */
  radius: number;
};

/**
 * The initial view: the model is centred and fills the frame (in portrait by the narrower side), the grid lies beneath
 * it. An empty model (or an invalid box) gets a 1 m cube as a stand-in.
 */
export function frameBounds(bounds: Bounds | undefined, aspect: number, fov = FOV): Framing {
  // A box is empty if its minimum lies above its maximum (three.js: ±Infinity); NaN counts as invalid too.
  const valid = bounds?.min.every((v, i) => v <= (bounds.max[i] ?? Number.NaN));
  const [min, max]: [Vec3, Vec3] = bounds && valid ? [bounds.min, bounds.max] : FALLBACK;
  const target: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  // Tiny models (a point, a single face) still need a distance.
  const radius = Math.max(Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2, 1e-3);
  const vertical = (fov * Math.PI) / 360;
  const horizontal = Math.atan(Math.tan(vertical) * (aspect > 0 ? aspect : 1));
  const distance = (radius / Math.sin(Math.min(vertical, horizontal))) * MARGIN;
  const maxDistance = distance * 10;
  const [dx, dy, dz] = VIEW_DIRECTION;
  return {
    target,
    position: [target[0] + dx * distance, target[1] + dy * distance, target[2] + dz * distance],
    near: radius / 100,
    far: (maxDistance + radius) * 2,
    minDistance: radius / 10,
    maxDistance,
    floor: min[1],
    radius,
  };
}

/**
 * Spacing of the ground grid in metres: major lines on a metre grid, for small models lines every 10 cm in between. For
 * large ones the fine lines are dropped; they would blur into a solid area on screen. Very small models (e.g. a miniature
 * from an OBJ in millimetres) get major lines every 10 cm and lines every 1 cm, under 5 cm radius every 1 cm and 1 mm:
 * otherwise a cell would be larger than the whole model.
 */
export function gridSpacing(radius: number): { cell: number; section: number } {
  if (radius <= 0.05) return { cell: 0.001, section: 0.01 };
  if (radius <= 0.5) return { cell: 0.01, section: 0.1 };
  return { cell: radius <= 5 ? 0.1 : 1, section: 1 };
}

/** A view: where the camera stands and what it looks at, in metres (glTF axes, Y up). */
export type Look = { position: Vec3; target: Vec3 };

/** A point on the canvas in pixels, from the top left. */
export type Pixel = { x: number; y: number };

/**
 * What the scene offers the rest of the viewer: the "Place point" tool and the markers above the scene get by without
 * three.js and only talk to it. The scene exists only once the model has loaded.
 */
export type ModelStage = {
  /** Casts a ray through the canvas point and turns the hit into an anchor; `undefined` if it misses the model. */
  cast(at: Pixel): SurfaceAnchor | undefined;
  /** Where a point of the model sits on the canvas and whether it is in view (not behind the camera or far off). */
  project(position: Vec3): Pixel & { inView: boolean };
  /** Does the model hide the point, seen from the camera? */
  occluded(position: Vec3): boolean;
  /** Flies the camera to a saved view; `instant` jumps without flying (reduced motion). */
  restore(look: Look, instant: boolean): void;
  /**
   * Renders a square still of the model (ADR 0034), `size` pixels wide, without grid, on the thumbnail background:
   * `initial` from the initial view (three-quarter front, the whole model), `current` from where the camera stands now.
   * Offscreen at that size, not a copy of the canvas on screen. Missing in stand-ins (tests).
   */
  capture?(view: "initial" | "current", size: number): HTMLCanvasElement;
};

/** Duration of the flight to a saved view in milliseconds. */
export const FLIGHT_MS = 450;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * The view between `from` and `to` (`t` from 0 to 1): the target glides in a straight line, the camera circles around the
 * target (distance linear, rotation along the shorter way) instead of travelling through the model in a straight line.
 * As with OrbitControls the view direction is a point on a sphere: `theta` around the Y axis (from +Z), `phi` from above.
 */
export function poseAt(from: Look, to: Look, t: number): Look {
  if (t <= 0) return from;
  if (t >= 1) return to;
  const spherical = ({ position, target }: Look) => {
    const [x, y, z] = [position[0] - target[0], position[1] - target[1], position[2] - target[2]];
    const radius = Math.hypot(x, y, z);
    const phi = radius > 0 ? Math.acos(Math.min(1, Math.max(-1, y / radius))) : 0;
    return { radius, phi, theta: Math.atan2(x, z) };
  };
  const [a, b] = [spherical(from), spherical(to)];
  const turn = b.theta - a.theta;
  const theta = a.theta + (turn - 2 * Math.PI * Math.round(turn / (2 * Math.PI))) * t;
  const [radius, phi] = [lerp(a.radius, b.radius, t), lerp(a.phi, b.phi, t)];
  const target: Vec3 = [
    lerp(from.target[0], to.target[0], t),
    lerp(from.target[1], to.target[1], t),
    lerp(from.target[2], to.target[2], t),
  ];
  return {
    target,
    position: [
      target[0] + radius * Math.sin(phi) * Math.sin(theta),
      target[1] + radius * Math.cos(phi),
      target[2] + radius * Math.sin(phi) * Math.cos(theta),
    ],
  };
}

/** A flight from one view to another that starts at time `start` (ms) and lasts `ms`. */
export type Flight = { from: Look; to: Look; start: number; ms: number };

/** Slow at start and end, fast in between. */
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/** Where the camera stands at time `now` (ms); exactly at the target view at the end. Without a duration it is there at once. */
export function flightAt({ from, to, start, ms }: Flight, now: number) {
  const t = ms > 0 ? Math.min(1, Math.max(0, (now - start) / ms)) : 1;
  return { look: poseAt(from, to, ease(t)), done: t >= 1 };
}

/** What the keys do with the camera; the controls (OrbitControls) offer exactly that. */
export type KeyControls = {
  getAzimuthalAngle(): number;
  setAzimuthalAngle(angle: number): void;
  getPolarAngle(): number;
  setPolarAngle(angle: number): void;
  /** As with the OrbitControls mouse wheel: a factor below 1 brings the camera closer or further away. */
  dollyIn(scale: number): void;
  dollyOut(scale: number): void;
  reset(): void;
};

/** Rotation step of the arrow keys (15°) and zoom factor of `+`/`-` (20 % each). */
const ROTATE_STEP = Math.PI / 12;
const DOLLY_SCALE = 0.8;

/** Keys of the 3D view (as in the image viewer): arrows rotate, `+`/`-` zoom, `0` resets. */
export const VIEW_KEYS = "ArrowLeft ArrowRight ArrowUp ArrowDown + - 0";

/** Performs the key; `true` if it belongs to the view (then it should not scroll the page). */
export function applyViewKey(key: string, controls: KeyControls): boolean {
  switch (key) {
    case "ArrowLeft":
      controls.setAzimuthalAngle(controls.getAzimuthalAngle() - ROTATE_STEP);
      return true;
    case "ArrowRight":
      controls.setAzimuthalAngle(controls.getAzimuthalAngle() + ROTATE_STEP);
      return true;
    case "ArrowUp":
      controls.setPolarAngle(controls.getPolarAngle() - ROTATE_STEP);
      return true;
    case "ArrowDown":
      controls.setPolarAngle(controls.getPolarAngle() + ROTATE_STEP);
      return true;
    case "+":
    case "=":
      controls.dollyIn(DOLLY_SCALE);
      return true;
    case "-":
      controls.dollyOut(DOLLY_SCALE);
      return true;
    case "0":
      controls.reset();
      return true;
    default:
      return false;
  }
}
