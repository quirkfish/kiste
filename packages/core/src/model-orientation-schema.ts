// Das Zod-Schema von Ausrichtung und Einheit (`metadata.model`) und die Prüfung beim Speichern; nur für Server und Kern,
// nicht für die Weboberfläche (siehe `model-orientation.ts`).
import { z } from "zod";
import { DomainError } from "./index.ts";
import {
  MODEL_UNITS,
  MODEL_UP_AXES,
  type ModelOrientation,
  type ModelUnit,
} from "./model-orientation.ts";

const upMessage = `up muss ${MODEL_UP_AXES.map((axis) => `"${axis}"`).join(" oder ")} sein`;
const unitMessage = `unit muss ${MODEL_UNITS.slice(0, -1)
  .map((unit) => `"${unit}"`)
  .join(", ")} oder "${MODEL_UNITS.at(-1)}" sein`;

/** Ausrichtung und Einheit, wie sie in `metadata.model` stehen (Form der API); `isModelOrientation` prüft dasselbe ohne Zod. */
export const ModelOrientationSchema = z
  .object({
    up: z
      .enum(MODEL_UP_AXES, { error: upMessage })
      .optional()
      .describe("Achse, die in der Datei nach oben zeigt; ohne Angabe y"),
    unit: z
      .enum(MODEL_UNITS as [ModelUnit, ...ModelUnit[]], { error: unitMessage })
      .optional()
      .describe("Einheit der Koordinaten in der Datei; ohne Angabe m"),
  })
  .strict();

type Issue = { code: string; path: PropertyKey[]; message: string; keys?: string[] };

/** Die Meldung zu den Fehlern von `ModelOrientationSchema`, für Menschen und Agenten. */
export function modelOrientationMessage(issues: readonly Issue[]): string {
  const parts = issues.map(({ code, message, keys }) =>
    code === "unrecognized_keys"
      ? `kennt ${keys?.join(", ")} nicht`
      : code === "invalid_type" && message.startsWith("Invalid input")
        ? "muss ein Objekt sein"
        : message,
  );
  return `Ungültiges metadata.model: ${parts.join("; ")}`;
}

/** Prüft eine Angabe (z. B. aus einer Anfrage); `invalid` mit einer Meldung, was nicht stimmt. */
export function parseModelOrientation(value: unknown): ModelOrientation {
  const result = ModelOrientationSchema.safeParse(value);
  if (result.success) return result.data;
  throw new DomainError("invalid", modelOrientationMessage(result.error.issues));
}

/**
 * Prüft die Nutzer-Metadaten einer Version beim Speichern: Steht `model` darin, muss es eine gültige Angabe sein (sonst
 * `invalid`).
 */
export function checkModelOrientation(metadata: Record<string, unknown> | undefined) {
  if (metadata && metadata.model !== undefined) parseModelOrientation(metadata.model);
}
