// Kamera, Bodengitter und Tastenbedienung des 3D-Viewers als reine Rechnung (ohne three.js, damit testbar).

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
 * 10 cm. Bei großen entfallen die feinen Linien; sie würden auf dem Bildschirm zu einer Fläche verschwimmen.
 */
export function gridSpacing(radius: number): { cell: number; section: number } {
  return { cell: radius <= 5 ? 0.1 : 1, section: 1 };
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
