// Orientation and unit of OBJ and STL models. Neither format knows a unit or a fixed up axis; without them a miniature
// from a CAD program (millimeters, Z up) would lie on its side and be 41 m tall. Convention: the uploader supplies
// `metadata.model = { up?, unit? }`, or someone adds it in the viewer. Without it the glTF convention applies: Y up,
// meters. glTF itself fixes both; `metadata.model` does not apply there.
//
// Browser-safe and without Zod (`@kiste/core/model-orientation`), like `spritesheet.ts`: a Zod object schema is reported
// as a violation by the web UI's Content Security Policy. The schema for the API and the check on save is in
// `model-orientation-schema.ts`.

/** Possible up axes of the file. */
export const MODEL_UP_AXES = ["y", "z"] as const;
export type ModelUpAxis = (typeof MODEL_UP_AXES)[number];

/** Possible units of the file and their length in meters. */
export const MODEL_UNIT_METERS = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254 } as const;
export type ModelUnit = keyof typeof MODEL_UNIT_METERS;
export const MODEL_UNITS = Object.keys(MODEL_UNIT_METERS) as ModelUnit[];

/** Without a value: like glTF. */
export const MODEL_DEFAULT_UP: ModelUpAxis = "y";
export const MODEL_DEFAULT_UNIT: ModelUnit = "m";

/** Orientation and unit as stored in `metadata.model` (shape: `ModelOrientationSchema`). */
export type ModelOrientation = { up?: ModelUpAxis; unit?: ModelUnit };

/** With resolved defaults; `given`: was something (valid) in the metadata? */
export type ResolvedModelOrientation = Required<ModelOrientation> & { given: boolean };

const KEYS = new Set(["up", "unit"]);

/** Is `value` a valid value (same rules as `ModelOrientationSchema`)? The test keeps both in line. */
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

/** Orientation and unit from a version's metadata, with defaults (Y up, meters) if nothing valid is there. */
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
 * Edge lengths of a bounding box of the file (file units, file axes) in meters and in Y-up axes, as the viewer shows
 * the model: width × height × depth. With Z up, Y and Z are swapped.
 */
export function sizeInMeters(
  size: readonly [number, number, number],
  orientation: Required<ModelOrientation>,
): [number, number, number] {
  const scale = MODEL_UNIT_METERS[orientation.unit];
  const [x, y, z] = size.map((value) => value * scale) as [number, number, number];
  return orientation.up === "z" ? [x, z, y] : [x, y, z];
}
