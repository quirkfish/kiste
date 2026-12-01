// The Zod schema of self-checks (`metadata.checks`) and the check on save; only for server and core, not for the web
// UI (see `checks.ts`).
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

const nameMessage = `name must be a text of 1 to ${CHECK_NAME_MAX} characters`;
const valueMessage = `value must be a number or a text of at most ${CHECK_VALUE_MAX} characters`;
const detailMessage = `detail must be a text of at most ${CHECK_DETAIL_MAX} characters`;
const renditionMessage =
  'rendition must be the kind of a rendition (lowercase letters, digits and "-", e.g. "preview-glb")';

/** A check in `metadata.checks` (API shape); `isCheck` checks the same without Zod. */
export const CheckSchema = z
  .object({
    name: z
      .string({ error: nameMessage })
      .min(1, nameMessage)
      .max(CHECK_NAME_MAX, nameMessage)
      .describe("Name of the check, unique per version"),
    pass: z.boolean({ error: "pass must be true or false" }).describe("Passed?"),
    value: z
      .union([z.number(), z.string().max(CHECK_VALUE_MAX, valueMessage)], { error: valueMessage })
      .optional()
      .describe('Measured value, e.g. 1840 (triangles) or "0.8 m"'),
    detail: z
      .string({ error: detailMessage })
      .max(CHECK_DETAIL_MAX, detailMessage)
      .optional()
      .describe("Explanation"),
    rendition: z
      .string({ error: renditionMessage })
      .regex(RENDITION_KIND_PATTERN, renditionMessage)
      .optional()
      .describe('Kind of a rendition of the same version as evidence, e.g. "preview-glb"'),
  })
  .strict();

/** The list in `metadata.checks`: at most `CHECKS_MAX`, unique names; `isCheckList` checks the same without Zod. */
export const ChecksSchema = z
  .array(CheckSchema, { error: "must be a list" })
  .max(CHECKS_MAX, `at most ${CHECKS_MAX} checks`)
  .superRefine((checks, ctx) => {
    const seen = new Set<string>();
    checks.forEach((check, i) => {
      if (seen.has(check.name)) {
        ctx.addIssue({
          code: "custom",
          message: `name "${check.name}" occurs more than once`,
          path: [i, "name"],
        });
      }
      seen.add(check.name);
    });
  });

type Issue = { code: string; path: PropertyKey[]; message: string; keys?: string[] };

/** The message for errors of `ChecksSchema`, for humans and agents; with the position, e.g. `[2]`. */
export function checksMessage(issues: readonly Issue[]): string {
  const parts = issues.map(({ code, path, message, keys }) => {
    const at = typeof path[0] === "number" ? `[${path[0]}] ` : "";
    return `${at}${code === "unrecognized_keys" ? `does not know ${keys?.join(", ")}` : message}`;
  });
  return `Invalid metadata.checks: ${parts.join("; ")}`;
}

/** Checks a list of checks (e.g. from a request); `invalid` with a message saying what is wrong. */
export function parseChecks(value: unknown): Check[] {
  const result = ChecksSchema.safeParse(value);
  if (result.success) return result.data;
  throw new DomainError("invalid", checksMessage(result.error.issues));
}

/**
 * Checks a version's user metadata on save: if it contains `checks`, it must be a valid list (otherwise
 * `invalid`).
 */
export function checkChecks(metadata: Record<string, unknown> | undefined) {
  if (metadata && metadata.checks !== undefined) parseChecks(metadata.checks);
}
