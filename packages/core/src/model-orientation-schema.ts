// The Zod schema of orientation and unit (`metadata.model`) and the check on save; only for server and core, not for
// the web UI (see `model-orientation.ts`).
import { z } from "zod";
import { DomainError } from "./index.ts";
import {
  MODEL_UNITS,
  MODEL_UP_AXES,
  type ModelOrientation,
  type ModelUnit,
} from "./model-orientation.ts";

const upMessage = `up must be ${MODEL_UP_AXES.map((axis) => `"${axis}"`).join(" or ")}`;
const unitMessage = `unit must be ${MODEL_UNITS.slice(0, -1)
  .map((unit) => `"${unit}"`)
  .join(", ")} or "${MODEL_UNITS.at(-1)}"`;

/** Orientation and unit as stored in `metadata.model` (API shape); `isModelOrientation` checks the same without Zod. */
export const ModelOrientationSchema = z
  .object({
    up: z
      .enum(MODEL_UP_AXES, { error: upMessage })
      .optional()
      .describe("Axis that points up in the file; y if omitted"),
    unit: z
      .enum(MODEL_UNITS as [ModelUnit, ...ModelUnit[]], { error: unitMessage })
      .optional()
      .describe("Unit of the coordinates in the file; m if omitted"),
  })
  .strict();

type Issue = { code: string; path: PropertyKey[]; message: string; keys?: string[] };

/** The message for errors of `ModelOrientationSchema`, for humans and agents. */
export function modelOrientationMessage(issues: readonly Issue[]): string {
  const parts = issues.map(({ code, message, keys }) =>
    code === "unrecognized_keys"
      ? `does not know ${keys?.join(", ")}`
      : code === "invalid_type" && message.startsWith("Invalid input")
        ? "must be an object"
        : message,
  );
  return `Invalid metadata.model: ${parts.join("; ")}`;
}

/** Checks a value (e.g. from a request); `invalid` with a message saying what is wrong. */
export function parseModelOrientation(value: unknown): ModelOrientation {
  const result = ModelOrientationSchema.safeParse(value);
  if (result.success) return result.data;
  throw new DomainError("invalid", modelOrientationMessage(result.error.issues));
}

/**
 * Checks a version's user metadata on save: if it contains `model`, that must be a valid value (otherwise
 * `invalid`).
 */
export function checkModelOrientation(metadata: Record<string, unknown> | undefined) {
  if (metadata && metadata.model !== undefined) parseModelOrientation(metadata.model);
}
