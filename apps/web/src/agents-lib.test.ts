import { expect, test } from "vitest";
import { ACTIVE_WITHIN_MS, isRecentlyActive } from "@/lib/agents";

const NOW = Date.parse("2026-10-20T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

test("isRecentlyActive: aktiv ist, wer sein Token in den letzten Minuten benutzt hat", () => {
  expect(isRecentlyActive(ago(0), NOW)).toBe(true);
  expect(isRecentlyActive(ago(ACTIVE_WITHIN_MS - 1), NOW)).toBe(true);
  expect(isRecentlyActive(ago(ACTIVE_WITHIN_MS), NOW)).toBe(false);
  expect(isRecentlyActive(ago(2 * 60 * 60_000), NOW)).toBe(false);
  // Ein Agent ohne Nutzung ist nie aktiv gewesen.
  expect(isRecentlyActive(null, NOW)).toBe(false);
  expect(isRecentlyActive(undefined, NOW)).toBe(false);
});
