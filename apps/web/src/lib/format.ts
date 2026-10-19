const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** Dateigröße lesbar, zur Basis 1024: `1,5 MB`. */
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

/** Zeitpunkt aus einem ISO-String in der Zeitzone und Sprache der Person. */
export function formatDateTime(iso: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(iso),
  );
}

/** Datum ohne Uhrzeit in der Zeitzone und Sprache der Person. */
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
 * Zeitpunkt relativ zu `now` in der Sprache der Person: „vor 3 Tagen“, „gestern“, „in dieser Minute“. Gerundet wird
 * zur kleineren Einheit hin; unter einer Minute gilt „diese Minute“, weil die Quellen (z. B. die letzte Nutzung eines
 * Tokens) nur auf die Minute genau sind.
 */
export function formatRelative(iso: string, locale?: string, now = Date.now()): string {
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const seconds = Math.round((Date.parse(iso) - now) / 1000);
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size) return formatter.format(Math.trunc(seconds / size), unit);
  }
  return formatter.format(0, "minute");
}
