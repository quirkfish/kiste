import { type Comment, KisteApiError, type StatusChange } from "@kiste/api";
import { expect, test } from "vitest";
import type { Thread } from "./lib/comments";
import {
  alreadyRejectedOf,
  neighbour,
  STATUS_TARGETS,
  statusTargets,
  timeline,
} from "./lib/status";
import { comment, statusChange } from "./test-utils";

test("Aktionen: alle Ziele außer dem jetzigen Status, in fester Reihenfolge; `draft` ist kein Ziel", () => {
  expect(STATUS_TARGETS).toEqual(["review", "approved", "rejected"]);
  expect(statusTargets("draft", true)).toEqual(["review", "approved", "rejected"]);
  expect(statusTargets("review", true)).toEqual(["approved", "rejected"]);
  expect(statusTargets("approved", true)).toEqual(["review", "rejected"]);
  expect(statusTargets("rejected", true)).toEqual(["review", "approved"]);
});

test("Aktionen ohne Schreibrecht (unter Bearbeiter): keine, bei jedem Status", () => {
  for (const status of ["draft", "review", "approved", "rejected"] as const) {
    expect(statusTargets(status, false)).toEqual([]);
  }
});

test("Nachbarversionen: die nächstkleinere und nächstgrößere Nummer, auch bei Lücken; am Rand nichts", () => {
  const versions = [1, 2, 4, 7].map((number) => ({ number }));
  expect(neighbour(versions, 4, -1)).toBe(2);
  expect(neighbour(versions, 4, 1)).toBe(7);
  expect(neighbour(versions, 3, -1)).toBe(2); // 3 gibt es nicht; es zählt die Lage dazwischen
  expect(neighbour(versions, 3, 1)).toBe(4);
  expect(neighbour(versions, 1, -1)).toBeUndefined();
  expect(neighbour(versions, 7, 1)).toBeUndefined();
  expect(neighbour([], 1, 1)).toBeUndefined();
});

const thread = (id: string, createdAt: string, fields: Partial<Comment> = {}): Thread => ({
  root: comment("a", id, { createdAt, ...fields }),
  replies: [],
});
const change = (id: string, createdAt: string, fields: Partial<StatusChange> = {}) =>
  statusChange("a", id, { createdAt, reason: "Grund", ...fields });

test("Zeitleiste: Threads und Wechsel mit Begründung nach Zeit; ohne Begründung fällt ein Wechsel weg", () => {
  const entries = timeline(
    [thread("c1", "2026-01-03T10:00:00.000Z"), thread("c2", "2026-01-03T12:00:00.000Z")],
    [
      change("s2", "2026-01-03T11:00:00.000Z"),
      change("s1", "2026-01-03T09:00:00.000Z"),
      change("s3", "2026-01-03T11:30:00.000Z", { reason: null }),
    ],
  );
  expect(entries.map((e) => (e.kind === "thread" ? e.thread.root.id : e.change.id))).toEqual([
    "s1",
    "c1",
    "s2",
    "c2",
  ]);
  expect(entries.map((e) => e.kind)).toEqual(["status", "thread", "status", "thread"]);
});

test("Zeitleiste: bei gleicher Zeit steht der Thread vor dem Wechsel; ohne alles bleibt sie leer", () => {
  const at = "2026-01-03T10:00:00.000Z";
  const entries = timeline([thread("c1", at)], [change("s1", at)]);
  expect(entries.map((e) => e.kind)).toEqual(["thread", "status"]);
  expect(timeline([], [])).toEqual([]);
  expect(timeline([], [change("s1", at, { reason: null })])).toEqual([]);
});

const ANNA = { id: "u3", handle: "anna", name: "Anna Schmidt", kind: "human" } as const;
const conflict = (details?: unknown, code = "already_rejected") =>
  new KisteApiError(409, { error: { code, message: "schon verworfen", details } });

test("alreadyRejectedOf: liest die bestehende Verwerfung aus `details` eines 409 `already_rejected`", () => {
  expect(
    alreadyRejectedOf(conflict({ reason: "Zu dunkel", by: ANNA, at: "2026-01-03T10:30:00.000Z" })),
  ).toEqual({ reason: "Zu dunkel", by: ANNA, at: "2026-01-03T10:30:00.000Z" });
  // Ohne Begründung, vom Admin-Token, ohne Verlaufszeile: die Felder sind `null`; eine leere Begründung gilt als keine.
  expect(alreadyRejectedOf(conflict({ reason: null, by: null, at: null }))).toEqual({
    reason: null,
    by: null,
    at: null,
  });
  expect(alreadyRejectedOf(conflict({ reason: "  ", by: null, at: null }))?.reason).toBeNull();
  expect(alreadyRejectedOf(conflict({}))).toEqual({ reason: null, by: null, at: null });
});

test("alreadyRejectedOf: anderer Fehler, fehlende oder unbekannte Form ergeben undefined, ohne Absturz", () => {
  expect(alreadyRejectedOf(null)).toBeUndefined();
  expect(alreadyRejectedOf(new Error("already_rejected"))).toBeUndefined();
  expect(alreadyRejectedOf(conflict({ reason: "Zu dunkel" }, "conflict"))).toBeUndefined();
  for (const details of [
    undefined,
    null,
    "Zu dunkel",
    ["Zu dunkel"],
    { reason: 42 },
    { reason: "Zu dunkel", by: "anna" },
    { reason: "Zu dunkel", by: { name: "Anna" } },
    { reason: "Zu dunkel", at: 1735900200000 },
  ]) {
    expect(alreadyRejectedOf(conflict(details)), JSON.stringify(details)).toBeUndefined();
  }
});
