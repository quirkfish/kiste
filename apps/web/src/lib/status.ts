// Version status in the UI: which actions exist, neighbouring versions, the timeline of threads and status changes, and
// the existing rejection after a 409 `already_rejected`.

import type { VersionStatus } from "@kiste/core";
import { KisteApiError, type StatusChange, type UserRef, type Version } from "@quirkfish/kiste-api";
import type { Thread } from "@/lib/comments";

/**
 * The targets of the actions in the page header ("To review", "Approve", "Reject") in this order. The API allows every
 * change, also back to `draft`; the UI does not offer that one.
 */
export const STATUS_TARGETS = [
  "review",
  "approved",
  "rejected",
] as const satisfies readonly VersionStatus[];
export type StatusTarget = (typeof STATUS_TARGETS)[number];

/**
 * The actions for a version with this status: all targets except the status itself (that would be no change). Without
 * write permission in the project (`mayWrite`, from editor up) none: setting the status is changing content (ADR 0016).
 * The parameter has no default so no caller forgets it silently.
 */
export const statusTargets = (current: VersionStatus, mayWrite: boolean): StatusTarget[] =>
  mayWrite ? STATUS_TARGETS.filter((target) => target !== current) : [];

/** Number of the version before (`-1`) or after (`1`) `shown`; `undefined` if there is none. */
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
 * The comment timeline: the threads and the status changes with a reason, ordered by time (oldest first, a thread by its
 * root comment). Changes without a reason only appear in the version's history.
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
  // Timestamps are UTC in the same ISO format, so string comparison orders correctly; `sort` is stable.
  return entries.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** The existing rejection the server sends in `error.details` with 409 `already_rejected`. */
export type ExistingRejection = {
  /** Reason of the existing rejection; `null` if it has none. */
  reason: string | null;
  /** Who rejected; `null` for the admin token (or without a history row). */
  by: UserRef | null;
  /** Point in time (ISO); `null` without a history row. */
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
 * The existing rejection from a status change error: only for 409 `already_rejected` with `details` of the expected shape
 * (`reason`, `by`, `at`, each possibly `null`); otherwise (another error, missing or unknown shape) `undefined`. An empty
 * reason counts as none.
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
