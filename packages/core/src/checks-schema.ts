// Das Zod-Schema der Selbstprüfung (`metadata.checks`) und die Prüfung beim Speichern; nur für Server und Kern, nicht
// für die Weboberfläche (siehe `checks.ts`).
import { z } from "zod";
import {
  CHECK_DETAIL_MAX,
  CHECK_NAME_MAX,
  CHECK_VALUE_MAX,
  CHECKS_MAX,
  type Check,
  RENDITION_KIND_PATTERN,
} from "./checks.ts";
import { DomainError } from "./index.ts";

const nameMessage = `name muss ein Text mit 1 bis ${CHECK_NAME_MAX} Zeichen sein`;
const valueMessage = `value muss eine Zahl oder ein Text mit höchstens ${CHECK_VALUE_MAX} Zeichen sein`;
const detailMessage = `detail muss ein Text mit höchstens ${CHECK_DETAIL_MAX} Zeichen sein`;
const renditionMessage =
  'rendition muss die Art einer Rendition sein (Kleinbuchstaben, Ziffern und "-", z. B. "preview-glb")';

/** Ein Check in `metadata.checks` (Form der API); `isCheck` prüft dasselbe ohne Zod. */
export const CheckSchema = z
  .object({
    name: z
      .string({ error: nameMessage })
      .min(1, nameMessage)
      .max(CHECK_NAME_MAX, nameMessage)
      .describe("Name des Checks, je Version eindeutig"),
    pass: z.boolean({ error: "pass muss true oder false sein" }).describe("Bestanden?"),
    value: z
      .union([z.number(), z.string().max(CHECK_VALUE_MAX, valueMessage)], { error: valueMessage })
      .optional()
      .describe('Gemessener Wert, z. B. 1840 (Dreiecke) oder "0.8 m"'),
    detail: z
      .string({ error: detailMessage })
      .max(CHECK_DETAIL_MAX, detailMessage)
      .optional()
      .describe("Erläuterung"),
    rendition: z
      .string({ error: renditionMessage })
      .regex(RENDITION_KIND_PATTERN, renditionMessage)
      .optional()
      .describe('Art einer Rendition derselben Version als Beleg, z. B. "preview-glb"'),
  })
  .strict();

/** Die Liste in `metadata.checks`: höchstens `CHECKS_MAX`, Namen eindeutig; `isCheckList` prüft dasselbe ohne Zod. */
export const ChecksSchema = z
  .array(CheckSchema, { error: "muss eine Liste sein" })
  .max(CHECKS_MAX, `höchstens ${CHECKS_MAX} Checks`)
  .superRefine((checks, ctx) => {
    const seen = new Set<string>();
    checks.forEach((check, i) => {
      if (seen.has(check.name)) {
        ctx.addIssue({
          code: "custom",
          message: `name „${check.name}“ kommt mehrfach vor`,
          path: [i, "name"],
        });
      }
      seen.add(check.name);
    });
  });

type Issue = { code: string; path: PropertyKey[]; message: string; keys?: string[] };

/** Die Meldung zu den Fehlern von `ChecksSchema`, für Menschen und Agenten; mit der Stelle, z. B. `[2]`. */
export function checksMessage(issues: readonly Issue[]): string {
  const parts = issues.map(({ code, path, message, keys }) => {
    const at = typeof path[0] === "number" ? `[${path[0]}] ` : "";
    return `${at}${code === "unrecognized_keys" ? `kennt ${keys?.join(", ")} nicht` : message}`;
  });
  return `Ungültiges metadata.checks: ${parts.join("; ")}`;
}

/** Prüft eine Liste von Checks (z. B. aus einer Anfrage); `invalid` mit einer Meldung, was nicht stimmt. */
export function parseChecks(value: unknown): Check[] {
  const result = ChecksSchema.safeParse(value);
  if (result.success) return result.data;
  throw new DomainError("invalid", checksMessage(result.error.issues));
}

/**
 * Prüft die Nutzer-Metadaten einer Version beim Speichern: Steht `checks` darin, muss es eine gültige Liste sein (sonst
 * `invalid`).
 */
export function checkChecks(metadata: Record<string, unknown> | undefined) {
  if (metadata && metadata.checks !== undefined) parseChecks(metadata.checks);
}
