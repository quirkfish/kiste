// Which time a hit shows and how a list sorted by time falls into groups (issue #89).
import type { SearchSort } from "@kiste/core";
import type { SearchHit } from "@quirkfish/kiste-api";
import { wallClock } from "@/lib/format";

/** The times of a hit: creation, upload of the current version (sets: of the newest candidate), last activity. */
export type TimeKind = "created" | "version" | "updated";

const TIME_SORTS: readonly SearchSort[] = ["created", "version", "updated"] satisfies TimeKind[];

/** Does the sort order run along a time? Only then groups by time make sense. */
export const isTimeSort = (sort: SearchSort): sort is TimeKind => TIME_SORTS.includes(sort);

/** The time a list shows: the one it is sorted by; for name, relevance and "approved first" the creation. */
export const timeKindOf = (sort: SearchSort): TimeKind => (isTimeSort(sort) ? sort : "created");

type HitTimes = Pick<SearchHit, "createdAt" | "updatedAt" | "currentVersionCreatedAt">;

/**
 * The time of a hit for `kind`, and which one it really is: without a version `version` falls back to the creation, as
 * the server sorts it.
 */
export function hitTime(hit: HitTimes, kind: TimeKind): { kind: TimeKind; iso: string } {
  if (kind === "updated") return { kind, iso: hit.updatedAt };
  if (kind === "version" && hit.currentVersionCreatedAt) {
    return { kind, iso: hit.currentVersionCreatedAt };
  }
  return { kind: "created", iso: hit.createdAt };
}

export type DayPart = "night" | "morning" | "afternoon" | "evening";

/**
 * The part of the day of an hour (0–23): night 0–4, morning 5–11, afternoon 12–17, evening 18–23. The night belongs to
 * the calendar day that has just begun, like the date next to the time; work past midnight thus starts a new group.
 */
export function dayPart(hour: number): DayPart {
  if (hour < 5) return "night";
  if (hour < 12) return "morning";
  return hour < 18 ? "afternoon" : "evening";
}

export type TimeGroup = {
  /** Unique within the list; stays the same when more hits load. */
  key: string;
  /** Today and yesterday by part of the day, everything else by calendar day. */
  label: { day: "today" | "yesterday"; part: DayPart } | { day: "date" };
  /** The time of the first hit, for the date in the heading. */
  iso: string;
  hits: SearchHit[];
  /** How many hits the group has; `undefined` while it may continue on the next page. */
  count: number | undefined;
};

/**
 * Splits hits sorted by the time `kind` into runs of the same part of the day (today, yesterday) or the same day, in
 * the list's order: the groups one after another are exactly `hits`. With `more` (further pages) the last group has no
 * count.
 */
export function groupByTime(
  hits: readonly SearchHit[],
  kind: TimeKind,
  { now = Date.now(), more, timeZone }: { now?: number; more: boolean; timeZone?: string },
): TimeGroup[] {
  const today = wallClock(now, timeZone).day;
  const groups: TimeGroup[] = [];
  const seen = new Map<string, number>();
  let last: string | undefined;
  for (const hit of hits) {
    const { iso } = hitTime(hit, kind);
    const { day, hour } = wallClock(Date.parse(iso), timeZone);
    const near = day === today ? "today" : day === today - 1 ? "yesterday" : undefined;
    const label: TimeGroup["label"] = near ? { day: near, part: dayPart(hour) } : { day: "date" };
    const id = "part" in label ? `${day}-${label.part}` : String(day);
    if (id !== last) {
      // Pages load one after another: a hit that changed in between can be out of order, and its group comes again.
      const repeat = seen.get(id) ?? 0;
      seen.set(id, repeat + 1);
      groups.push({ key: repeat ? `${id}#${repeat}` : id, label, iso, hits: [], count: 0 });
      last = id;
    }
    groups.at(-1)?.hits.push(hit);
  }
  for (const [i, group] of groups.entries()) {
    group.count = more && i === groups.length - 1 ? undefined : group.hits.length;
  }
  return groups;
}
