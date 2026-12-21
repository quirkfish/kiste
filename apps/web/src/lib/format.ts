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
