// Status von Versionen in der Oberfläche: welche Aktionen es gibt, Nachbarversionen, die Zeitleiste aus
// Threads und Statuswechseln und die bestehende Verwerfung nach einem 409 `already_rejected`.
import { KisteApiError, type StatusChange, type UserRef, type Version } from "@kiste/api";
import type { VersionStatus } from "@kiste/core";
import type { Thread } from "@/lib/comments";

/**
 * Die Ziele der Aktionen am Kopf der Seite („Zur Prüfung“, „Freigeben“, „Verwerfen“) in dieser Reihenfolge.
 * Die API lässt jeden Wechsel zu, auch zurück zu `draft`; die Oberfläche bietet diesen nicht an.
 */
export const STATUS_TARGETS = [
  "review",
  "approved",
  "rejected",
] as const satisfies readonly VersionStatus[];
export type StatusTarget = (typeof STATUS_TARGETS)[number];

/**
 * Die Aktionen einer Version mit diesem Status: alle Ziele außer dem Status selbst (der wäre keine Änderung). Ohne
 * Schreibrecht im Projekt (`mayWrite`, ab Bearbeiter) keine: Den Status setzen ist Inhalt ändern (ADR 0016, E1). Der
 * Parameter hat keine Vorgabe, damit kein Aufrufer ihn still vergisst.
 */
export const statusTargets = (current: VersionStatus, mayWrite: boolean): StatusTarget[] =>
  mayWrite ? STATUS_TARGETS.filter((target) => target !== current) : [];

/** Nummer der Version vor (`-1`) oder nach (`1`) `shown`; `undefined`, wenn es keine gibt. */
export function neighbour(
  versions: readonly Pick<Version, "number">[],
  shown: number,
  step: -1 | 1,
): number | undefined {
  const candidates = versions
    .map((version) => version.number)
    .filter((number) => (step === 1 ? number > shown : number < shown));
  if (candidates.length === 0) return undefined;
  return step === 1 ? Math.min(...candidates) : Math.max(...candidates);
}

export type TimelineEntry =
  | { kind: "thread"; thread: Thread; at: string }
  | { kind: "status"; change: StatusChange; at: string };

/**
 * Die Zeitleiste der Kommentare: die Threads und die Statuswechsel mit Begründung, nach Zeit geordnet (die ältesten
 * zuerst, ein Thread nach seinem Wurzelkommentar). Wechsel ohne Begründung stehen nur im Verlauf der Version.
 */
export function timeline(
  threads: readonly Thread[],
  changes: readonly StatusChange[],
): TimelineEntry[] {
  const entries: TimelineEntry[] = [
    ...threads.map((thread) => ({ kind: "thread" as const, thread, at: thread.root.createdAt })),
    ...changes
      .filter((change) => change.reason !== null)
      .map((change) => ({ kind: "status" as const, change, at: change.createdAt })),
  ];
  // Zeitstempel sind UTC im selben ISO-Format, also ordnet der Textvergleich richtig; `sort` ist stabil.
  return entries.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** Die bestehende Verwerfung, die der Server bei 409 `already_rejected` in `error.details` mitschickt. */
export type ExistingRejection = {
  /** Begründung der bestehenden Verwerfung; `null`, wenn sie keine hat. */
  reason: string | null;
  /** Wer verworfen hat; `null` beim Admin-Token (oder ohne Verlaufszeile). */
  by: UserRef | null;
  /** Zeitpunkt (ISO); `null` ohne Verlaufszeile. */
  at: string | null;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const stringOrNull = (value: unknown): value is string | null | undefined =>
  value === undefined || value === null || typeof value === "string";
const isUserRef = (value: unknown): value is UserRef =>
  isObject(value) &&
  typeof value.id === "string" &&
  typeof value.handle === "string" &&
  typeof value.name === "string" &&
  (value.kind === "human" || value.kind === "agent");

/**
 * Die bestehende Verwerfung aus einem Fehler der Statusänderung: nur bei 409 `already_rejected` mit `details` der
 * erwarteten Form (`reason`, `by`, `at`, jeweils auch `null`); sonst (anderer Fehler, fehlende oder unbekannte Form)
 * `undefined`. Eine leere Begründung gilt als keine.
 */
export function alreadyRejectedOf(error: Error | null | undefined): ExistingRejection | undefined {
  if (!(error instanceof KisteApiError) || error.code !== "already_rejected") return undefined;
  const details = error.details;
  if (!isObject(details)) return undefined;
  const { reason, by, at } = details;
  if (!stringOrNull(reason) || !stringOrNull(at)) return undefined;
  if (!(by === undefined || by === null || isUserRef(by))) return undefined;
  return { reason: reason?.trim() ? reason : null, by: by ?? null, at: at ?? null };
}
