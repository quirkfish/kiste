import { type Comment, KisteApiError, type StatusChange } from "@quirkfish/kiste-api";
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

test("actions: all targets except the current status, in a fixed order; `draft` is not a target", () => {
  expect(STATUS_TARGETS).toEqual(["review", "approved", "rejected"]);
  expect(statusTargets("draft", true)).toEqual(["review", "approved", "rejected"]);
  expect(statusTargets("review", true)).toEqual(["approved", "rejected"]);
  expect(statusTargets("approved", true)).toEqual(["review", "rejected"]);
  expect(statusTargets("rejected", true)).toEqual(["review", "approved"]);
});

test("actions without write access (below editor): none, for every status", () => {
  for (const status of ["draft", "review", "approved", "rejected"] as const) {
    expect(statusTargets(status, false)).toEqual([]);
  }
});

test("neighbouring versions: the next lower and next higher number, also across gaps; nothing at the edge", () => {
  const versions = [1, 2, 4, 7].map((number) => ({ number }));
  expect(neighbour(versions, 4, -1)).toBe(2);
  expect(neighbour(versions, 4, 1)).toBe(7);
  expect(neighbour(versions, 3, -1)).toBe(2); // 3 does not exist; its position in between counts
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
  statusChange("a", id, { createdAt, reason: "Reason", ...fields });

test("timeline: threads and changes with a reason by time; a change without a reason is dropped", () => {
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

test("timeline: at the same time the thread comes before the change; with nothing it stays empty", () => {
  const at = "2026-01-03T10:00:00.000Z";
  const entries = timeline([thread("c1", at)], [change("s1", at)]);
  expect(entries.map((e) => e.kind)).toEqual(["thread", "status"]);
  expect(timeline([], [])).toEqual([]);
  expect(timeline([], [change("s1", at, { reason: null })])).toEqual([]);
});

const ANNA = { id: "u3", handle: "anna", name: "Anna Schmidt", kind: "human" } as const;
const conflict = (details?: unknown, code = "already_rejected") =>
  new KisteApiError(409, { error: { code, message: "already rejected", details } });

test("alreadyRejectedOf: reads the existing rejection from the `details` of a 409 `already_rejected`", () => {
  expect(
    alreadyRejectedOf(conflict({ reason: "Too dark", by: ANNA, at: "2026-01-03T10:30:00.000Z" })),
  ).toEqual({ reason: "Too dark", by: ANNA, at: "2026-01-03T10:30:00.000Z" });
  // Without a reason, from the admin token, without a history entry: the fields are `null`; a blank reason counts as none.
  expect(alreadyRejectedOf(conflict({ reason: null, by: null, at: null }))).toEqual({
    reason: null,
    by: null,
    at: null,
  });
  expect(alreadyRejectedOf(conflict({ reason: "  ", by: null, at: null }))?.reason).toBeNull();
  expect(alreadyRejectedOf(conflict({}))).toEqual({ reason: null, by: null, at: null });
});

test("alreadyRejectedOf: another error, a missing or unknown shape give undefined, without crashing", () => {
  expect(alreadyRejectedOf(null)).toBeUndefined();
  expect(alreadyRejectedOf(new Error("already_rejected"))).toBeUndefined();
  expect(alreadyRejectedOf(conflict({ reason: "Too dark" }, "conflict"))).toBeUndefined();
  for (const details of [
    undefined,
    null,
    "Too dark",
    ["Too dark"],
    { reason: 42 },
    { reason: "Too dark", by: "anna" },
    { reason: "Too dark", by: { name: "Anna" } },
    { reason: "Too dark", at: 1735900200000 },
  ]) {
    expect(alreadyRejectedOf(conflict(details)), JSON.stringify(details)).toBeUndefined();
  }
});
