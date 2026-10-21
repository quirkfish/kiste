// Filter des Audit-Logs (F-75, ADR 0018) in der Adresse, die Gruppen des Aktionsfilters aus dem Katalog und die Verweise
// eines Eintrags auf die Seiten von Projekt, Asset und Version.
import type { AuditEvent } from "@kiste/api";
import { AUDIT_ACTIONS, AUDIT_TARGET_TYPES, actionsWithPrefix } from "@kiste/core";

/** Zeiträume der Auswahl; ohne Angabe gilt alles, was das Protokoll noch hat. */
export const AUDIT_RANGES = ["1h", "24h", "7d", "30d"] as const;
export type AuditRange = (typeof AUDIT_RANGES)[number];

const RANGE_MS: Record<AuditRange, number> = {
  "1h": 3600_000,
  "24h": 24 * 3600_000,
  "7d": 7 * 24 * 3600_000,
  "30d": 30 * 24 * 3600_000,
};

export type AuditSearch = {
  /** Slug des Projekts. */
  project?: string;
  /** Eine Aktion des Katalogs (`asset.archived`) oder ein Präfix `objekt.` (`asset.`). */
  action?: string;
  /** Handle des Handelnden, ohne `@`. */
  actor?: string;
  range?: AuditRange;
  /** Ziel als `typ:id`. */
  target?: string;
};

/** Die Filter, die „Filter zurücksetzen“ leert: alle. */
export const NO_AUDIT_FILTERS: AuditSearch = {
  project: undefined,
  action: undefined,
  actor: undefined,
  range: undefined,
  target: undefined,
};

/** Längen wie beim Server (`GET /audit`): Was er mit 400 ablehnen würde, fällt hier schon weg. */
const MAX = { project: 100, actor: 100, target: 200 };

function text(value: unknown, max: number) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s && s.length <= max ? s : undefined;
}

/** Eine Aktion des Katalogs oder ein Präfix `objekt.`, das mindestens eine trifft; sonst `undefined`. */
function action(value: unknown) {
  if (typeof value !== "string") return undefined;
  if ((AUDIT_ACTIONS as readonly string[]).includes(value)) return value;
  return /^[a-z_]+\.$/.test(value) && actionsWithPrefix(value).length > 0 ? value : undefined;
}

/** `typ:id` mit einem Typ aus `AUDIT_TARGET_TYPES`; sonst `undefined`. */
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
 * Filter aus der Adresse; Unbekanntes und Ungültiges fällt weg, statt die Seite zu brechen. Jeder Schlüssel steht im
 * Ergebnis, auch als `undefined`, damit der Router einen ungültigen Rohwert damit überschreibt (wie `parseAssetSearch`).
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

/** Neuer Zustand nach einer Änderung; ungültige und leere Werte entfernen den Wert. */
export const changeAuditSearch = (current: AuditSearch, patch: Record<string, unknown>) =>
  parseAuditSearch({ ...current, ...patch });

/** Ist irgendein Filter gesetzt? */
export const hasAuditFilters = (search: AuditSearch) =>
  Object.values(search).some((value) => value !== undefined);

/** Beginn des Zeitraums als ISO-Zeitpunkt, gerechnet ab `now`; ohne Zeitraum `undefined`. */
export const rangeStart = (range: AuditRange | undefined, now: number) =>
  range ? new Date(now - RANGE_MS[range]).toISOString() : undefined;

/** Query-Parameter für `GET /audit` (ohne `cursor` und `limit`). */
export const auditParams = (search: AuditSearch, from: string | undefined) => ({
  project: search.project,
  action: search.action,
  actor: search.actor,
  target: search.target,
  from,
});

/** Die Gruppen des Aktionsfilters: die Objekt-Präfixe des Katalogs in seiner Reihenfolge, je mit ihren Aktionen. */
export function auditGroups(): { prefix: string; actions: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const a of AUDIT_ACTIONS) {
    const prefix = a.slice(0, a.indexOf("."));
    groups.set(prefix, [...(groups.get(prefix) ?? []), a]);
  }
  return [...groups].map(([prefix, actions]) => ({ prefix, actions }));
}

/** Der Filterwert `typ:id` zum Ziel eines Eintrags. */
export const targetFilter = (t: NonNullable<AuditEvent["target"]>) => `${t.type}:${t.id}`;

export type TargetPage =
  | { to: "/p/$project"; params: { project: string } }
  | {
      to: "/p/$project/a/$asset";
      params: { project: string; asset: string };
      search: { v: number | undefined };
    };

/**
 * Die Seite zum Ziel, wenn es eine gibt und der Slug bekannt ist: Projekt, Asset und Version mit dem heutigen Slug des
 * Projekts; den Slug des Assets und die Versionsnummer liest es aus der Referenz zum Zeitpunkt (`projekt/asset@3`). Wurde
 * das Asset seitdem umbenannt, führt der Verweis auf die 404-Seite; das Protokoll hält nur fest, was damals galt.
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
