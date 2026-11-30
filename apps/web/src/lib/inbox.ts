// Die Listen von `GET /inbox` (F-115, ADR 0029): „Fragen an dich“ (`me`) und „Bei Claude“ (`agents`) auf dem Start. Die
// Darstellung steht unter `components/start/`.
import type { components } from "@kiste/api";
import { formatRelative } from "@/lib/format";

export type InboxEntry = components["schemas"]["InboxEntry"];
export type InboxCounts = components["schemas"]["InboxCounts"];

export type DayGroup = "today" | "yesterday" | "earlier";

/**
 * Heute, gestern oder früher, nach Kalendertagen in der Zeitzone der Person. Was in der Zukunft liegt (eine Uhr, die
 * vorgeht), zählt als heute: Der Eintrag soll nicht verschwinden.
 */
export function dayGroup(iso: string, now: Date): DayGroup {
  const at = Date.parse(iso);
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  if (at >= new Date(year, month, day).getTime()) return "today";
  return at >= new Date(year, month, day - 1).getTime() ? "yesterday" : "earlier";
}

/** Wann sich ein Eintrag geändert hat: heute relativ („vor 12 Minuten“), gestern die Uhrzeit, früher der Tag. */
export function entryTime(iso: string, locale?: string, now = new Date()): string {
  const group = dayGroup(iso, now);
  if (group === "today") return formatRelative(iso, locale, now.getTime());
  const options: Intl.DateTimeFormatOptions =
    group === "yesterday" ? { timeStyle: "short" } : { day: "numeric", month: "short" };
  return new Intl.DateTimeFormat(locale, options).format(new Date(iso));
}
