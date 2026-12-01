// Catalog of the audit log (ADR 0018) and the time helpers via UUIDv7, without a database.
import { describe, expect, test } from "vitest";
import {
  AUDIT_ACCESS_ACTIONS,
  AUDIT_ACTIONS,
  AUDIT_CATALOG,
  AUDIT_CLASSES,
  AUDIT_TARGET_TYPES,
  actionsWithPrefix,
  auditClassOf,
  idBoundary,
  idTimestamp,
  newId,
} from "./index.ts";

describe("Catalog", () => {
  test("every action has a class and a target type from AUDIT_TARGET_TYPES (only audit.pruned has none)", () => {
    expect(AUDIT_ACTIONS.length).toBeGreaterThan(40);
    for (const action of AUDIT_ACTIONS) {
      const entry = AUDIT_CATALOG[action];
      expect(AUDIT_CLASSES).toContain(entry.class);
      expect(auditClassOf(action)).toBe(entry.class);
      expect(action).toMatch(/^[a-z_]+\.[a-z_]+$/);
      if (action === "audit.pruned") expect(entry.target).toBeNull();
      else expect(AUDIT_TARGET_TYPES).toContain(entry.target);
    }
  });

  test("accesses are exactly the three condensed actions", () => {
    expect([...AUDIT_ACCESS_ACTIONS].sort()).toEqual([
      "download_url.issued",
      "file.downloaded",
      "login.locked",
    ]);
  });

  test("actionsWithPrefix names exactly the actions with the prefix, nothing without a match", () => {
    expect(actionsWithPrefix("asset.")).toEqual([
      "asset.created",
      "asset.updated",
      "asset.archived",
      "asset.unarchived",
      "asset.trashed",
      "asset.restored",
      "asset.purged",
      "asset.deletion_suggested",
      "asset.deletion_suggestion_cleared",
      "asset.moved",
      "asset.tags_changed",
      "asset.needed_set",
      "asset.needed_cleared",
    ]);
    expect(actionsWithPrefix("asset.")).toEqual(
      AUDIT_ACTIONS.filter((a) => a.startsWith("asset.")),
    );
    expect(actionsWithPrefix("candidates.")).toEqual(["candidates.added", "candidates.promoted"]);
    expect(actionsWithPrefix("nothing.")).toEqual([]);
    expect(actionsWithPrefix("share_link.")).toEqual(["share_link.created", "share_link.revoked"]);
  });
});

describe("Time via UUIDv7", () => {
  test("idTimestamp reads the timestamp of a new ID", () => {
    const before = Date.now();
    const id = newId();
    // newId keeps timestamps monotonic per process, so it may run slightly ahead, never back.
    expect(idTimestamp(id)).toBeGreaterThanOrEqual(before);
    expect(idTimestamp(idBoundary(1_760_000_000_123))).toBe(1_760_000_000_123);
  });

  test("idBoundary is the smallest ID of the millisecond", () => {
    const ms = 1_760_000_000_123;
    const boundary = idBoundary(ms);
    expect(boundary).toBe("0199c82c-c07b-0000-0000-000000000000");
    expect(boundary < `${boundary.slice(0, 14)}7000-8000-000000000000`).toBe(true);
    expect(idBoundary(ms + 1) > `${boundary.slice(0, 14)}7fff-bfff-ffffffffffff`).toBe(true);
    expect(idBoundary(0)).toBe("00000000-0000-0000-0000-000000000000");
    expect(() => idBoundary(-1)).toThrow();
    expect(() => idBoundary(2 ** 48)).toThrow();
    expect(() => idTimestamp("not-a-uuid")).toThrow();
  });
});
