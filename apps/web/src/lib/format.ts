const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** Human-readable file size, base 1024: `1.5 MB`. */
export function formatBytes(bytes: number, locale?: string): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit === 0 ? 0 : 1;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${UNITS[unit]}`;
}

/**
 * Playing time as a clock: `m:ss`, from an hour on `h:mm:ss`. Under 10 seconds with tenths (`0:01.5`), so a short sound
 * effect does not read as `0:01` or `0:00`.
 */
export function formatDuration(seconds: number, locale?: string): string {
  const short = seconds < 10;
  const total = short ? Math.round(seconds * 10) / 10 : Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = new Intl.NumberFormat(locale, {
    minimumIntegerDigits: 2,
    minimumFractionDigits: short ? 1 : 0,
    maximumFractionDigits: short ? 1 : 0,
    useGrouping: false,
  }).format(total % 60);
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** A point in time from an ISO string in the person's time zone and language. */
export function formatDateTime(iso: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(iso),
  );
}

/** Date without time in the person's time zone and language. */
export function formatDate(iso: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso));
}

const RELATIVE_UNITS = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
] as const;

/**
 * A point in time relative to `now` in the person's language: "3 days ago", "yesterday", "this minute". Rounds toward
 * the smaller unit; under a minute counts as "this minute" because the sources (e.g. a token's last use) are only
 * accurate to the minute.
 */
export function formatRelative(iso: string, locale?: string, now = Date.now()): string {
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const seconds = Math.round((Date.parse(iso) - now) / 1000);
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size) return formatter.format(Math.trunc(seconds / size), unit);
  }
  return formatter.format(0, "minute");
}

/** `Intl.DateTimeFormat` is slow to construct, and a list formats hundreds of times: one per locale and options. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function dateFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions) {
  const key = `${locale} ${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}

/** What the clock and calendar on the person's wall show. `day` counts calendar days, so two of them can be subtracted. */
export type WallClock = { year: number; day: number; hour: number };

/**
 * The wall clock at `at` in `timeZone` (default: the person's). Days are counted from the calendar date and not from
 * elapsed hours: a day with a daylight saving change has 23 or 25 of them.
 */
export function wallClock(at: number, timeZone?: string): WallClock {
  const parts = dateFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(at);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  const year = value("year");
  return {
    year,
    day: Math.round(Date.UTC(year, value("month") - 1, value("day")) / 86_400_000),
    hour: value("hour"),
  };
}

/**
 * A point in time by the calendar, always with the time of day: "today 14:32", "yesterday 09:15", "Friday 18:03" (up to
 * six days back, so a weekday is never ambiguous), then "Dec 3, 14:32", with the year if it is not the current one. The
 * clock (12 or 24 hours) follows the language. For lists in which many entries lie close together; where only the
 * distance matters (a token's last use), `formatRelative` fits.
 */
export function formatMoment(
  iso: string,
  locale?: string,
  now = Date.now(),
  timeZone?: string,
): string {
  const at = Date.parse(iso);
  const then = wallClock(at, timeZone);
  const today = wallClock(now, timeZone);
  const daysAgo = today.day - then.day;
  if (daysAgo >= 0 && daysAgo < 7) {
    const day =
      daysAgo < 2
        ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-daysAgo, "day")
        : dateFormat(locale, { timeZone, weekday: "long" }).format(at);
    return `${day} ${dateFormat(locale, { timeZone, timeStyle: "short" }).format(at)}`;
  }
  return dateFormat(locale, {
    timeZone,
    year: then.year === today.year ? undefined : "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

/** A calendar day as a heading: "Friday, December 18", with the year if it is not the current one. */
export function formatDay(
  iso: string,
  locale?: string,
  now = Date.now(),
  timeZone?: string,
): string {
  const at = Date.parse(iso);
  const sameYear = wallClock(at, timeZone).year === wallClock(now, timeZone).year;
  return dateFormat(locale, {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: sameYear ? undefined : "numeric",
  }).format(at);
}
