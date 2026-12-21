import { expect, test } from "vitest";
import { formatDate, formatDay, formatMoment, formatRelative, wallClock } from "./lib/format";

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

const BERLIN = "Europe/Berlin";
/** `Intl` puts narrow no-break spaces before AM/PM; the tests write normal ones. */
const plain = (text: string) => text.replace(/\s/g, " ");
const moment = (iso: string, now: string, locale = "de", timeZone = BERLIN) =>
  plain(formatMoment(iso, locale, Date.parse(now), timeZone));

test("a moment by the calendar: today, yesterday, weekday, date, with the year only if it is another one", () => {
  const now = "2026-12-21T15:00:00.000Z"; // Monday, 16:00 in Berlin
  expect(moment("2026-12-21T13:32:00.000Z", now)).toBe("heute 14:32");
  expect(moment("2026-12-20T08:15:00.000Z", now)).toBe("gestern 09:15");
  expect(moment("2026-12-19T17:03:00.000Z", now)).toBe("Samstag 18:03");
  // Six days back is still a weekday; seven days back would be "Monday" again, so it is a date.
  expect(moment("2026-12-15T09:00:00.000Z", now)).toBe("Dienstag 10:00");
  expect(moment("2026-12-14T09:00:00.000Z", now)).toBe("14. Dez., 10:00");
  expect(moment("2025-12-20T09:00:00.000Z", now)).toBe("20. Dez. 2025, 10:00");

  expect(moment("2026-12-21T13:32:00.000Z", now, "en")).toBe("today 2:32 PM");
  expect(moment("2026-12-20T08:15:00.000Z", now, "en")).toBe("yesterday 9:15 AM");
  expect(moment("2026-12-19T17:03:00.000Z", now, "en")).toBe("Saturday 6:03 PM");
  expect(moment("2026-12-14T09:00:00.000Z", now, "en")).toBe("Dec 14, 10:00 AM");
  // A clock running fast: tomorrow is a date, not a negative weekday.
  expect(moment("2026-12-22T09:00:00.000Z", now)).toBe("22. Dez., 10:00");
});

test("a moment around midnight: the calendar day counts, not 24 hours, and in the person's time zone", () => {
  // 00:10 in Berlin; 20 minutes ago was yesterday.
  const now = "2026-12-20T23:10:00.000Z";
  expect(moment("2026-12-20T23:00:00.000Z", now)).toBe("heute 00:00");
  expect(moment("2026-12-20T22:59:59.999Z", now)).toBe("gestern 23:59");
  // The start of yesterday is almost 48 hours back later in the day and still yesterday.
  expect(moment("2026-12-19T23:05:00.000Z", "2026-12-21T22:50:00.000Z")).toBe("gestern 00:05");
  // The same moments in New York and Tokyo.
  expect(moment("2026-12-20T22:59:59.999Z", now, "de", "America/New_York")).toBe("heute 17:59");
  expect(moment("2026-12-20T14:59:00.000Z", now, "de", "Asia/Tokyo")).toBe("gestern 23:59");
  // The year turns at local midnight too.
  expect(moment("2026-12-20T09:00:00.000Z", "2026-12-31T22:30:00.000Z")).toBe("20. Dez., 10:00");
  expect(moment("2026-12-20T09:00:00.000Z", "2026-12-31T23:30:00.000Z")).toBe(
    "20. Dez. 2026, 10:00",
  );
});

test("a moment across daylight saving changes: days of 23 and 25 hours stay one day", () => {
  // Spring: on 29 March 2026 Berlin jumps from 02:00 to 03:00. 00:30 on the 30th minus 23.5 h is still the 29th.
  expect(moment("2026-03-28T23:05:00.000Z", "2026-03-29T22:30:00.000Z")).toBe("gestern 00:05");
  expect(moment("2026-03-28T22:55:00.000Z", "2026-03-29T22:30:00.000Z")).toBe("Samstag 23:55");
  // Autumn: 25 October 2026 has 25 hours; 24.5 hours ago is still today.
  expect(moment("2026-10-24T22:10:00.000Z", "2026-10-25T22:40:00.000Z")).toBe("heute 00:10");
  // The hour that comes twice, before and after the change.
  expect(moment("2026-10-25T00:30:00.000Z", "2026-10-25T12:00:00.000Z")).toBe("heute 02:30");
  expect(moment("2026-10-25T01:30:00.000Z", "2026-10-25T12:00:00.000Z")).toBe("heute 02:30");
  expect(
    wallClock(Date.parse("2026-10-25T12:00:00.000Z"), BERLIN).day -
      wallClock(Date.parse("2026-03-29T12:00:00.000Z"), BERLIN).day,
  ).toBe(210);
});

test("a day as a heading, with the year only if it is another one", () => {
  const now = Date.parse("2026-12-21T15:00:00.000Z");
  expect(formatDay("2026-12-17T23:30:00.000Z", "en", now, BERLIN)).toBe("Friday, December 18");
  expect(formatDay("2026-12-17T23:30:00.000Z", "de", now, BERLIN)).toBe("Freitag, 18. Dezember");
  expect(formatDay("2025-12-18T12:00:00.000Z", "en", now, BERLIN)).toBe(
    "Thursday, December 18, 2025",
  );
});
