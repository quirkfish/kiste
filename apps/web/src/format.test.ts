import { expect, test } from "vitest";
import { formatDate, formatRelative } from "./lib/format";

const NOW = Date.parse("2026-06-15T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test("relative time: under a minute is “this minute”, after that the unit grows", () => {
  expect(formatRelative(ago(0), "en", NOW)).toBe("this minute");
  expect(formatRelative(ago(59 * SECOND), "en", NOW)).toBe("this minute");
  expect(formatRelative(ago(MINUTE), "en", NOW)).toBe("1 minute ago");
  expect(formatRelative(ago(59 * MINUTE), "en", NOW)).toBe("59 minutes ago");
  expect(formatRelative(ago(HOUR), "en", NOW)).toBe("1 hour ago");
  expect(formatRelative(ago(23 * HOUR + 59 * MINUTE), "en", NOW)).toBe("23 hours ago");
  expect(formatRelative(ago(DAY), "en", NOW)).toBe("yesterday");
  expect(formatRelative(ago(3 * DAY), "en", NOW)).toBe("3 days ago");
  expect(formatRelative(ago(30 * DAY), "en", NOW)).toBe("last month");
  expect(formatRelative(ago(90 * DAY), "en", NOW)).toBe("3 months ago");
  expect(formatRelative(ago(365 * DAY), "en", NOW)).toBe("last year");
  expect(formatRelative(ago(800 * DAY), "en", NOW)).toBe("2 years ago");
});

test("relative time: future and language", () => {
  expect(formatRelative(ago(-2 * HOUR), "en", NOW)).toBe("in 2 hours");
  // German output of Intl.RelativeTimeFormat, deliberately.
  expect(formatRelative(ago(3 * DAY), "de", NOW)).toBe("vor 3 Tagen");
  expect(formatRelative(ago(DAY), "de", NOW)).toBe("gestern");
});

test("date without time", () => {
  // Noon local time, so the date is right in every time zone.
  const noon = new Date(2026, 5, 15, 12).toISOString();
  expect(formatDate(noon, "en-US")).toBe("Jun 15, 2026");
  expect(formatDate(noon, "de-DE")).toBe("15.06.2026");
});
