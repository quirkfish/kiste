// The lists from `GET /inbox` (F-115, ADR 0029): "Questions for you" (`me`) and "With agents" (`agents`) on the start
// page. The rendering lives in `components/start/`.
import type { components } from "@quirkfish/kiste-api";
import { formatRelative } from "@/lib/format";

export type InboxEntry = components["schemas"]["InboxEntry"];
export type InboxCounts = components["schemas"]["InboxCounts"];

export type DayGroup = "today" | "yesterday" | "earlier";

/**
 * Today, yesterday or earlier, by calendar days in the person's time zone. Anything in the future (a clock running fast)
 * counts as today: the entry should not disappear.
 */
export function dayGroup(iso: string, now: Date): DayGroup {
  const at = Date.parse(iso);
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  if (at >= new Date(year, month, day).getTime()) return "today";
  return at >= new Date(year, month, day - 1).getTime() ? "yesterday" : "earlier";
}

/** When an entry changed: today relative ("12 minutes ago"), yesterday the time of day, earlier the date. */
export function entryTime(iso: string, locale?: string, now = new Date()): string {
  const group = dayGroup(iso, now);
  if (group === "today") return formatRelative(iso, locale, now.getTime());
  const options: Intl.DateTimeFormatOptions =
    group === "yesterday" ? { timeStyle: "short" } : { day: "numeric", month: "short" };
  return new Intl.DateTimeFormat(locale, options).format(new Date(iso));
}
