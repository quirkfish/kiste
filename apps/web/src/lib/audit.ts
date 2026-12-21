// Audit log filters (F-75, ADR 0018) in the URL, the groups of the action filter from the catalog, and the links from an
// entry to the pages of project, asset and version.

import { AUDIT_ACTIONS, AUDIT_TARGET_TYPES, actionsWithPrefix } from "@kiste/core";
import type { AuditEvent } from "@quirkfish/kiste-api";

/** Selectable time ranges; without one, everything the log still has applies. */
export const AUDIT_RANGES = ["1h", "24h", "7d", "30d"] as const;
export type AuditRange = (typeof AUDIT_RANGES)[number];

const RANGE_MS: Record<AuditRange, number> = {
  "1h": 3600_000,
  "24h": 24 * 3600_000,
  "7d": 7 * 24 * 3600_000,
  "30d": 30 * 24 * 3600_000,
};

export type AuditSearch = {
  /** Project slug. */
  project?: string;
  /** An action from the catalog (`asset.archived`) or a prefix `object.` (`asset.`). */
  action?: string;
  /** Handle of the actor, without `@`. */
  actor?: string;
  range?: AuditRange;
  /** Target as `type:id`. */
  target?: string;
};

/** The filters "Reset filters" clears: all of them. */
export const NO_AUDIT_FILTERS: AuditSearch = {
  project: undefined,
  action: undefined,
  actor: undefined,
  range: undefined,
  target: undefined,
};

/** Lengths as on the server (`GET /audit`): what it would reject with 400 is dropped here already. */
const MAX = { project: 100, actor: 100, target: 200 };

function text(value: unknown, max: number) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s && s.length <= max ? s : undefined;
}

/** An action from the catalog or a prefix `object.` that matches at least one; otherwise `undefined`. */
function action(value: unknown) {
  if (typeof value !== "string") return undefined;
  if ((AUDIT_ACTIONS as readonly string[]).includes(value)) return value;
  return /^[a-z_]+\.$/.test(value) && actionsWithPrefix(value).length > 0 ? value : undefined;
}

/** `type:id` with a type from `AUDIT_TARGET_TYPES`; otherwise `undefined`. */
function target(value: unknown) {
  const s = text(value, MAX.target);
  if (!s) return undefined;
  const at = s.indexOf(":");
  const type = s.slice(0, at);
  return at > 0 && at < s.length - 1 && (AUDIT_TARGET_TYPES as readonly string[]).includes(type)
    ? s
    : undefined;
}

/**
 * Filters from the URL; unknown and invalid values are dropped instead of breaking the page. Every key is present in the
 * result, even as `undefined`, so the router overwrites an invalid raw value with it (like `parseAssetSearch`).
 */
export function parseAuditSearch(raw: Record<string, unknown>): AuditSearch {
  const actor = text(raw.actor, MAX.actor + 1)?.replace(/^@/, "");
  return {
    project: text(raw.project, MAX.project),
    action: action(raw.action),
    actor: actor && actor.length <= MAX.actor ? actor : undefined,
    range: AUDIT_RANGES.find((r) => r === raw.range),
    target: target(raw.target),
  };
}

/** The new state after a change; invalid and empty values remove the value. */
export const changeAuditSearch = (current: AuditSearch, patch: Record<string, unknown>) =>
  parseAuditSearch({ ...current, ...patch });

/** Is any filter set? */
export const hasAuditFilters = (search: AuditSearch) =>
  Object.values(search).some((value) => value !== undefined);

/** Start of the time range as an ISO timestamp, counted from `now`; `undefined` without a range. */
export const rangeStart = (range: AuditRange | undefined, now: number) =>
  range ? new Date(now - RANGE_MS[range]).toISOString() : undefined;

/** Query parameters for `GET /audit` (without `cursor` and `limit`). */
export const auditParams = (search: AuditSearch, from: string | undefined) => ({
  project: search.project,
  action: search.action,
  actor: search.actor,
  target: search.target,
  from,
});

/** The groups of the action filter: the catalog's object prefixes in its order, each with its actions. */
export function auditGroups(): { prefix: string; actions: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const a of AUDIT_ACTIONS) {
    const prefix = a.slice(0, a.indexOf("."));
    groups.set(prefix, [...(groups.get(prefix) ?? []), a]);
  }
  return [...groups].map(([prefix, actions]) => ({ prefix, actions }));
}

/** The filter value `type:id` for an entry's target. */
export const targetFilter = (t: NonNullable<AuditEvent["target"]>) => `${t.type}:${t.id}`;

export type TargetPage =
  | { to: "/p/$project"; params: { project: string } }
  | {
      to: "/p/$project/a/$asset";
      params: { project: string; asset: string };
      search: { v: number | undefined };
    };

/**
 * The page for the target, if there is one and the slug is known: project, asset and version with the project's current
 * slug; the asset slug and version number come from the reference at that time (`project/asset@3`). If the asset has
 * been renamed since, the link leads to the 404 page; the log only records what was true back then.
 */
export function targetPage(event: Pick<AuditEvent, "project" | "target">): TargetPage | undefined {
  const project = event.project?.slug;
  const { target } = event;
  if (!project || !target) return undefined;
  if (target.type === "project") return { to: "/p/$project", params: { project } };
  if (target.type !== "asset" && target.type !== "version") return undefined;
  const match = /^[^/]+\/([^/@]+)(?:@(\d+))?$/.exec(target.ref ?? "");
  if (!match?.[1]) return undefined;
  const v = target.type === "version" && match[2] ? Number(match[2]) : undefined;
  return { to: "/p/$project/a/$asset", params: { project, asset: match[1] }, search: { v } };
}
