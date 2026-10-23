// Kamera, Bodengitter und Tastenbedienung des 3D-Viewers als reine Rechnung (ohne three.js, damit testbar).
import type { SurfaceAnchor } from "@/lib/pins";

export type Vec3 = [number, number, number];
/** Achsenparallele Bounding Box in Metern (glTF-Einheit), Y zeigt nach oben. */
export type Bounds = { min: Vec3; max: Vec3 };

/** Licht-Presets des Viewers; `model-lighting` baut sie. */
export const LIGHT_PRESETS = ["studio", "outdoor", "neutral"] as const;
export type LightPreset = (typeof LIGHT_PRESETS)[number];

/** Öffnungswinkel der Kamera (senkrecht) in Grad. */
export const FOV = 45;
/** Luft um das Modell in der Startansicht. */
const MARGIN = 1.15;
/** Blickrichtung der Startansicht: schräg von vorn rechts und etwas von oben. */
const VIEW_DIRECTION: Vec3 = (() => {
  const [x, y, z] = [0.6, 0.45, 1];
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
})();

/** Ersatz für ein leeres Modell: ein Würfel von 1 m auf dem Boden. */
const FALLBACK: [Vec3, Vec3] = [
  [-0.5, 0, -0.5],
  [0.5, 1, 0.5],
];

/** Startansicht der Kamera und Grenzen für Zoom und Bodengitter. */
export type Framing = {
  target: Vec3;
  position: Vec3;
  near: number;
  far: number;
  minDistance: number;
  maxDistance: number;
  /** Höhe des Bodengitters: die Unterkante des Modells. */
  floor: number;
  /** Radius der umschließenden Kugel. */
  radius: number;
};

/**
 * Die Startansicht: Das Modell steht mittig und füllt das Bild (bei Hochformat nach der schmaleren Seite), das Gitter
 * liegt unter ihm. Ein leeres Modell (oder eine ungültige Box) bekommt einen Würfel von 1 m als Ersatz.
 */
export function frameBounds(bounds: Bounds | undefined, aspect: number, fov = FOV): Framing {
  // Leer ist eine Box, deren Minimum über dem Maximum liegt (three.js: ±Infinity); NaN gilt auch als ungültig.
  const valid = bounds?.min.every((v, i) => v <= (bounds.max[i] ?? Number.NaN));
  const [min, max]: [Vec3, Vec3] = bounds && valid ? [bounds.min, bounds.max] : FALLBACK;
  const target: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  // Winzige Modelle (ein Punkt, eine Fläche) brauchen trotzdem einen Abstand.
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
 * Teilung des Bodengitters in Metern: Hauptlinien im Meter-Raster, bei kleinen Modellen dazwischen Linien alle
 * 10 cm. Bei großen entfallen die feinen Linien; sie würden auf dem Bildschirm zu einer Fläche verschwimmen. Sehr kleine
 * Modelle (etwa eine Miniatur aus einem OBJ in Millimetern) bekommen Hauptlinien alle 10 cm und Linien alle 1 cm, unter
 * 5 cm Radius alle 1 cm und 1 mm: Sonst wäre eine Zelle größer als das ganze Modell.
 */
export function gridSpacing(radius: number): { cell: number; section: number } {
  if (radius <= 0.05) return { cell: 0.001, section: 0.01 };
  if (radius <= 0.5) return { cell: 0.01, section: 0.1 };
  return { cell: radius <= 5 ? 0.1 : 1, section: 1 };
}

/** Eine Ansicht: wo die Kamera steht und worauf sie blickt, in Metern (glTF-Achsen, Y oben). */
export type Look = { position: Vec3; target: Vec3 };

/** Ein Punkt der Leinwand in Pixeln, von links oben. */
export type Pixel = { x: number; y: number };

/**
 * Was die Szene dem Rest des Viewers anbietet: das Werkzeug „Punkt setzen“ und die Marker über der Szene kommen ohne
 * three.js aus und sprechen nur mit ihr. Die Szene gibt es erst, wenn das Modell geladen ist.
 */
export type ModelStage = {
  /** Wirft einen Strahl durch den Punkt der Leinwand und macht aus dem Treffer den Anker; `undefined`, wenn er das Modell verfehlt. */
  cast(at: Pixel): SurfaceAnchor | undefined;
  /** Wo ein Punkt des Modells auf der Leinwand steht und ob er im Bild ist (nicht hinter der Kamera oder weit daneben). */
  project(position: Vec3): Pixel & { inView: boolean };
  /** Verdeckt das Modell den Punkt, von der Kamera aus gesehen? */
  occluded(position: Vec3): boolean;
  /** Fährt die Kamera zu einer gespeicherten Ansicht; `instant` springt, ohne zu fahren (reduzierte Bewegung). */
  restore(look: Look, instant: boolean): void;
};

/** Dauer der Fahrt zu einer gespeicherten Ansicht in Millisekunden. */
export const FLIGHT_MS = 450;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Die Ansicht zwischen `from` und `to` (`t` von 0 bis 1): Das Ziel gleitet geradlinig, die Kamera kreist um das Ziel
 * (Abstand linear, Drehung auf dem kürzeren Weg), statt in gerader Linie durch das Modell zu fahren. Wie bei den
 * OrbitControls ist die Blickrichtung ein Kugelpunkt: `theta` um die Y-Achse (von +Z aus), `phi` von oben.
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

/** Eine Fahrt von einer Ansicht zur anderen, die zur Zeit `start` (ms) beginnt und `ms` dauert. */
export type Flight = { from: Look; to: Look; start: number; ms: number };

/** Anfang und Ende langsam, dazwischen schnell. */
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/** Wo die Kamera zur Zeit `now` (ms) steht; am Ende genau bei der Zielansicht. Ohne Dauer ist sie sofort da. */
export function flightAt({ from, to, start, ms }: Flight, now: number) {
  const t = ms > 0 ? Math.min(1, Math.max(0, (now - start) / ms)) : 1;
  return { look: poseAt(from, to, ease(t)), done: t >= 1 };
}

/** Was die Tasten mit der Kamera tun; die Steuerung (OrbitControls) bietet genau das. */
export type KeyControls = {
  getAzimuthalAngle(): number;
  setAzimuthalAngle(angle: number): void;
  getPolarAngle(): number;
  setPolarAngle(angle: number): void;
  /** Wie beim Mausrad der OrbitControls: Ein Faktor unter 1 bringt die Kamera näher bzw. weiter weg. */
  dollyIn(scale: number): void;
  dollyOut(scale: number): void;
  reset(): void;
};

/** Drehschritt der Pfeiltasten (15°) und Zoomfaktor von `+`/`-` (je 20 %). */
const ROTATE_STEP = Math.PI / 12;
const DOLLY_SCALE = 0.8;

/** Tasten der 3D-Ansicht (wie beim Bild-Viewer): Pfeile drehen, `+`/`-` zoomen, `0` setzt zurück. */
export const VIEW_KEYS = "ArrowLeft ArrowRight ArrowUp ArrowDown + - 0";

/** Führt die Taste aus; `true`, wenn sie zur Ansicht gehört (dann soll sie die Seite nicht scrollen). */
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
