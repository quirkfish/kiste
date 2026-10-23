// Ausrichtung und Einheit von OBJ- und STL-Modellen (#286). Beide Formate kennen weder Einheit noch feste Oben-Achse;
// ohne Angabe läge eine Miniatur aus einem CAD-Programm (Millimeter, Z oben) auf der Seite und wäre 41 m hoch. Konvention:
// Der Uploader gibt `metadata.model = { up?, unit? }` mit, oder jemand trägt sie im Viewer nach. Ohne Angabe gilt die
// Konvention von glTF: Y oben, Meter. glTF selbst hat beides festgelegt; dort gilt `metadata.model` nicht.
//
// Browserfest und ohne Zod (`@kiste/core/model-orientation`), wie `spritesheet.ts`: Ein Zod-Objektschema meldet die
// Content-Security-Policy der Weboberfläche als Verstoß. Das Schema für API und Prüfung beim Speichern steht in
// `model-orientation-schema.ts`.

/** Mögliche Oben-Achsen der Datei. */
export const MODEL_UP_AXES = ["y", "z"] as const;
export type ModelUpAxis = (typeof MODEL_UP_AXES)[number];

/** Mögliche Einheiten der Datei und ihre Länge in Metern. */
export const MODEL_UNIT_METERS = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254 } as const;
export type ModelUnit = keyof typeof MODEL_UNIT_METERS;
export const MODEL_UNITS = Object.keys(MODEL_UNIT_METERS) as ModelUnit[];

/** Ohne Angabe: wie glTF. */
export const MODEL_DEFAULT_UP: ModelUpAxis = "y";
export const MODEL_DEFAULT_UNIT: ModelUnit = "m";

/** Ausrichtung und Einheit, wie sie in `metadata.model` stehen (Form: `ModelOrientationSchema`). */
export type ModelOrientation = { up?: ModelUpAxis; unit?: ModelUnit };

/** Mit aufgelösten Standardwerten; `given`: Stand etwas (Gültiges) in den Metadaten? */
export type ResolvedModelOrientation = Required<ModelOrientation> & { given: boolean };

const KEYS = new Set(["up", "unit"]);

/** Ist `value` eine gültige Angabe (dieselben Regeln wie `ModelOrientationSchema`)? Der Test hält beide gleich. */
export function isModelOrientation(value: unknown): value is ModelOrientation {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  if (Object.keys(entry).some((key) => !KEYS.has(key))) return false;
  const { up, unit } = entry;
  return (
    (up === undefined || (MODEL_UP_AXES as readonly unknown[]).includes(up)) &&
    (unit === undefined || (typeof unit === "string" && Object.hasOwn(MODEL_UNIT_METERS, unit)))
  );
}

/** Ausrichtung und Einheit aus den Metadaten einer Version, mit Standardwerten (Y oben, Meter), wenn nichts Gültiges dasteht. */
export function modelOrientationOf(
  metadata: Record<string, unknown> | null | undefined,
): ResolvedModelOrientation {
  const value = metadata?.model;
  const given = isModelOrientation(value) && (value.up !== undefined || value.unit !== undefined);
  const entry = given ? value : {};
  return {
    up: entry.up ?? MODEL_DEFAULT_UP,
    unit: entry.unit ?? MODEL_DEFAULT_UNIT,
    given,
  };
}

/**
 * Kantenlängen einer Bounding Box der Datei (Datei-Einheiten, Datei-Achsen) in Metern und in Achsen mit Y oben, wie der
 * Viewer das Modell zeigt: Breite × Höhe × Tiefe. Bei Z oben werden Y und Z getauscht.
 */
export function sizeInMeters(
  size: readonly [number, number, number],
  orientation: Required<ModelOrientation>,
): [number, number, number] {
  const scale = MODEL_UNIT_METERS[orientation.unit];
  const [x, y, z] = size.map((value) => value * scale) as [number, number, number];
  return orientation.up === "z" ? [x, z, y] : [x, y, z];
}
