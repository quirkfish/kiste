// Selbstprüfung: Agenten geben mit, was sie an einer Version geprüft haben. Konvention: Der Uploader gibt
// `metadata.checks = [{ name, pass, value?, detail?, rendition? }, …]` mit; `name` ist je Version eindeutig, `rendition`
// nennt die Art einer Rendition derselben Version als Beleg (z. B. "preview-glb"). Kiste führt keine Checks aus, es
// zeigt sie nur an.
//
// Browserfest und ohne Zod (`@kiste/core/checks`), wie `spritesheet.ts`: Ein Zod-Objektschema meldet die
// Content-Security-Policy der Weboberfläche als Verstoß. Das Schema für die Prüfung beim Speichern steht in
// `checks-schema.ts`.

/** Höchstzahl der Checks einer Version. */
export const CHECKS_MAX = 100;
/** Höchstlänge des Namens eines Checks. */
export const CHECK_NAME_MAX = 200;
/** Höchstlänge eines Werts als Text. */
export const CHECK_VALUE_MAX = 200;
/** Höchstlänge der Erläuterung eines Checks. */
export const CHECK_DETAIL_MAX = 2000;
/** Form der Art einer Rendition (wie beim Hochladen von Renditions). */
export const RENDITION_KIND_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Ein Check, wie er in `metadata.checks` steht (Form: `CheckSchema`). */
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

/** Ist `value` ein gültiger Check (dieselben Regeln wie `CheckSchema`)? */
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
 * Ist `value` eine gültige Liste von Checks (dieselben Regeln wie `ChecksSchema`: höchstens `CHECKS_MAX`, Namen
 * eindeutig)? Der Test hält beide Prüfungen gleich.
 */
export function isCheckList(value: unknown): value is Check[] {
  if (!Array.isArray(value) || value.length > CHECKS_MAX || !value.every(isCheck)) return false;
  return new Set(value.map((check) => check.name)).size === value.length;
}

/** Die Checks aus den Metadaten einer Version; `undefined`, wenn sie keine (gültige, nicht leere) Liste hat. */
export function checksOf(
  metadata: Record<string, unknown> | null | undefined,
): Check[] | undefined {
  const value = metadata?.checks;
  return isCheckList(value) && value.length > 0 ? value : undefined;
}

/** Wie viele Checks bestanden sind, von wie vielen. */
export type ChecksSummary = { passed: number; total: number };

export function checksSummary(checks: readonly Check[]): ChecksSummary {
  return { passed: checks.filter((check) => check.pass).length, total: checks.length };
}

/**
 * Wie sich ein Check gegenüber der Vorversion verhält: `fixed` (war gescheitert, jetzt bestanden), `broken` (war
 * bestanden, jetzt gescheitert), `added` (neu), `removed` (entfallen, steht nur in der Vorversion), `same` (Ergebnis
 * gleich).
 */
export type CheckChange = "fixed" | "broken" | "added" | "removed" | "same";

export type CheckComparison = {
  name: string;
  change: CheckChange;
  /** Der Check in dieser Version; fehlt bei `removed`. */
  check?: Check;
  /** Der Check in der Vorversion; fehlt bei `added`. */
  before?: Check;
};

/**
 * Vergleicht die Checks einer Version mit denen der Vorversion, über den Namen: zuerst die Checks dieser Version in
 * ihrer Reihenfolge, danach die entfallenen in der Reihenfolge der Vorversion.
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
