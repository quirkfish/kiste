// Self-checks: agents supply what they checked on a version. Convention: the uploader supplies
// `metadata.checks = [{ name, pass, value?, detail?, rendition? }, …]`; `name` is unique per version, `rendition`
// names the kind of a rendition of the same version as evidence (e.g. "preview-glb"). Kiste runs no checks, it only
// shows them.
//
// Browser-safe and without Zod (`@kiste/core/checks`), like `spritesheet.ts`: a Zod object schema is reported as a
// violation by the web UI's Content Security Policy. The schema for the check on save is in `checks-schema.ts`.

/** Maximum number of checks of a version. */
export const CHECKS_MAX = 100;
/** Maximum length of a check's name. */
export const CHECK_NAME_MAX = 200;
/** Maximum length of a value as text. */
export const CHECK_VALUE_MAX = 200;
/** Maximum length of a check's explanation. */
export const CHECK_DETAIL_MAX = 2000;
/** Shape of a rendition kind (as when uploading renditions). */
export const RENDITION_KIND_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A check as stored in `metadata.checks` (shape: `CheckSchema`). */
export type Check = {
  name: string;
  pass: boolean;
  value?: number | string;
  detail?: string;
  rendition?: string;
};

const KEYS = new Set(["name", "pass", "value", "detail", "rendition"]);
const textIn = (value: unknown, min: number, max: number) =>
  typeof value === "string" && value.length >= min && value.length <= max;

/** Is `value` a valid check (same rules as `CheckSchema`)? */
export function isCheck(value: unknown): value is Check {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const check = value as Record<string, unknown>;
  if (Object.keys(check).some((key) => !KEYS.has(key))) return false;
  const { name, pass, value: v, detail, rendition } = check;
  if (!textIn(name, 1, CHECK_NAME_MAX) || typeof pass !== "boolean") return false;
  if (
    v !== undefined &&
    !(typeof v === "number" && Number.isFinite(v)) &&
    !textIn(v, 0, CHECK_VALUE_MAX)
  ) {
    return false;
  }
  if (detail !== undefined && !textIn(detail, 0, CHECK_DETAIL_MAX)) return false;
  return (
    rendition === undefined ||
    (typeof rendition === "string" && RENDITION_KIND_PATTERN.test(rendition))
  );
}

/**
 * Is `value` a valid list of checks (same rules as `ChecksSchema`: at most `CHECKS_MAX`, unique names)? The test keeps
 * both checks in line.
 */
export function isCheckList(value: unknown): value is Check[] {
  if (!Array.isArray(value) || value.length > CHECKS_MAX || !value.every(isCheck)) return false;
  return new Set(value.map((check) => check.name)).size === value.length;
}

/** The checks from a version's metadata; `undefined` if it has no (valid, non-empty) list. */
export function checksOf(
  metadata: Record<string, unknown> | null | undefined,
): Check[] | undefined {
  const value = metadata?.checks;
  return isCheckList(value) && value.length > 0 ? value : undefined;
}

/** How many checks passed, out of how many. */
export type ChecksSummary = { passed: number; total: number };

export function checksSummary(checks: readonly Check[]): ChecksSummary {
  return { passed: checks.filter((check) => check.pass).length, total: checks.length };
}

/**
 * How a check compares to the previous version: `fixed` (failed, now passes), `broken` (passed, now fails), `added`
 * (new), `removed` (dropped, only in the previous version), `same` (same result).
 */
export type CheckChange = "fixed" | "broken" | "added" | "removed" | "same";

export type CheckComparison = {
  name: string;
  change: CheckChange;
  /** The check in this version; missing for `removed`. */
  check?: Check;
  /** The check in the previous version; missing for `added`. */
  before?: Check;
};

/**
 * Compares a version's checks with those of the previous version by name: first this version's checks in their order,
 * then the dropped ones in the previous version's order.
 */
export function compareChecks(
  checks: readonly Check[],
  previous: readonly Check[],
): CheckComparison[] {
  const before = new Map(previous.map((check) => [check.name, check]));
  const names = new Set(checks.map((check) => check.name));
  const current = checks.map((check): CheckComparison => {
    const old = before.get(check.name);
    if (!old) return { name: check.name, change: "added", check };
    const change = old.pass === check.pass ? "same" : check.pass ? "fixed" : "broken";
    return { name: check.name, change, check, before: old };
  });
  const removed = previous
    .filter((check) => !names.has(check.name))
    .map((check): CheckComparison => ({ name: check.name, change: "removed", before: check }));
  return [...current, ...removed];
}
