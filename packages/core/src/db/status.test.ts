import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import { newId, STATUS_REASON_MAX_LENGTH, type UserKind, VERSION_STATUSES } from "../index.ts";
import {
  createAsset,
  createProject,
  createVersion,
  type Db,
  getAsset,
  getVersion,
  listStatusChanges,
  makeVersionCurrent,
  openDb,
  openRejections,
  type RejectionFilter,
  registerBlob,
  type StatusActor,
  schema,
  searchAssets,
  setAssetArchived,
  setProjectArchived,
  setVersionStatus,
  updateVersion,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-status-")), "data"));
});

const ADMIN_TOKEN: StatusActor = { userId: null };
const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];

/** Humans and agents with a capitalized display name ("Anna"), as the expectations read it. */
const addUser = (handle: string, options: { kind?: UserKind; isAdmin?: boolean } = {}) =>
  addHuman(db, handle, { name: handle[0]?.toUpperCase() + handle.slice(1), ...options });

/** Anchor with two versions (version 1 by the agent), Cabin with two; plus a user and an agent. */
function seed() {
  const p = createProject(db, { name: "Moonbase" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const anna = addUser("anna");
  const bot = addUser("comfy-bot", { kind: "agent" });
  const anchor = createAsset(db, { project: p.id, name: "Anchor" });
  const cabin = createAsset(db, { project: p.id, name: "Cabin" });
  createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
  createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
  createVersion(db, { assetId: cabin.id, files, createdBy: bot.id });
  createVersion(db, { assetId: cabin.id, files, createdBy: anna.id });
  return { project: p, anchor, cabin, anna, bot };
}

/** Sets `updated_at` far back, so an activity is surely visible. */
function resetActivity(assetId: string) {
  db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(assetId);
}
const activity = (assetId: string) => getAsset(db, assetId).updatedAt.getTime();
const statusOf = (assetId: string, number: number) => getVersion(db, assetId, number).status;

describe("Setting the status", () => {
  test("change with actor, reason and time in the history; the asset status follows the current version", () => {
    const { anchor, anna } = seed();
    expect(getAsset(db, anchor.id).status).toBe("draft");

    const version = setVersionStatus(db, anna.actor, anchor.id, 2, {
      status: "rejected",
      reason: "  Too dark  ",
    });
    expect(version).toMatchObject({ number: 2, status: "rejected" });
    expect(getAsset(db, anchor.id).status).toBe("rejected");

    const [change, ...rest] = listStatusChanges(db, anchor.id);
    expect(rest).toEqual([]);
    expect(change).toMatchObject({
      assetId: anchor.id,
      versionId: version.id,
      version: 2,
      from: "draft",
      to: "rejected",
      reason: "Too dark",
      actor: { id: anna.id, handle: "anna", name: "Anna", kind: "human" },
    });
    expect(change?.createdAt).toBeInstanceOf(Date);
    expect(change?.id).toBeTruthy();
  });

  test("admin token without an actor; agents appear as agents", () => {
    const { anchor, bot } = seed();
    setVersionStatus(db, bot.actor, anchor.id, 2, { status: "review" });
    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, { status: "approved" });
    expect(listStatusChanges(db, anchor.id).map((c) => c.actor)).toEqual([
      { id: bot.id, handle: "comfy-bot", name: "Comfy-bot", kind: "agent" },
      null,
    ]);
  });

  test("agents set only draft and review; approving and rejecting is reserved for humans", () => {
    const { anchor, anna, bot } = seed();
    expect(setVersionStatus(db, bot.actor, anchor.id, 2, { status: "review" }).status).toBe(
      "review",
    );
    expect(setVersionStatus(db, bot.actor, anchor.id, 2, { status: "draft" }).status).toBe("draft");
    for (const status of ["approved", "rejected"] as const) {
      expect(() => setVersionStatus(db, bot.actor, anchor.id, 2, { status })).toThrow(
        expect.objectContaining({ code: "forbidden", reason: "agent_status_forbidden" }),
      );
    }
    expect(statusOf(anchor.id, 2)).toBe("draft");
    expect(listStatusChanges(db, anchor.id)).toHaveLength(2);

    // Even if nothing would change: an agent does not confirm an approval.
    setVersionStatus(db, anna.actor, anchor.id, 2, { status: "approved" });
    expect(() => setVersionStatus(db, bot.actor, anchor.id, 2, { status: "approved" })).toThrow(
      expect.objectContaining({ reason: "agent_status_forbidden" }),
    );
    // Humans and the admin token may do anything.
    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, { status: "rejected" });
    expect(statusOf(anchor.id, 2)).toBe("rejected");
  });

  test("agents do not undo a human's verdict: 403 on approved and rejected (ADR 0025, addendum)", () => {
    const { anchor, anna, bot } = seed();
    for (const judged of ["approved", "rejected"] as const) {
      setVersionStatus(db, anna.actor, anchor.id, 2, { status: judged });
      const changes = listStatusChanges(db, anchor.id).length;
      for (const status of ["draft", "review"] as const) {
        expect(() => setVersionStatus(db, bot.actor, anchor.id, 2, { status })).toThrow(
          expect.objectContaining({
            code: "forbidden",
            reason: "agent_status_forbidden",
            message: expect.stringContaining("new version"),
          }),
        );
      }
      expect(statusOf(anchor.id, 2)).toBe(judged);
      expect(listStatusChanges(db, anchor.id)).toHaveLength(changes);
    }
    // Other versions stay open; a human may undo the verdict.
    expect(setVersionStatus(db, bot.actor, anchor.id, 1, { status: "review" }).status).toBe(
      "review",
    );
    expect(setVersionStatus(db, anna.actor, anchor.id, 2, { status: "review" }).status).toBe(
      "review",
    );
    expect(setVersionStatus(db, bot.actor, anchor.id, 2, { status: "draft" }).status).toBe("draft");
  });

  test("every change to another status is allowed, also back; without a reason `null`", () => {
    const { anchor } = seed();
    let pairs = 0;
    // All ordered pairs of different statuses, each produced from the starting point.
    for (const from of VERSION_STATUSES) {
      for (const to of VERSION_STATUSES) {
        if (from === to) continue;
        setVersionStatus(db, ADMIN_TOKEN, anchor.id, 1, { status: from });
        setVersionStatus(db, ADMIN_TOKEN, anchor.id, 1, { status: to, reason: "  " });
        expect(statusOf(anchor.id, 1)).toBe(to);
        pairs++;
      }
    }
    expect(pairs).toBe(12);
    const changes = listStatusChanges(db, anchor.id);
    expect(changes.at(-1)).toMatchObject({ reason: null });
    // Every entry connects two different statuses, and from = the state before.
    for (const [i, change] of changes.entries()) {
      expect(change.from).not.toBe(change.to);
      expect(change.from).toBe(changes[i - 1]?.to ?? "draft");
    }
  });

  test("same status: no change, no entry, no activity, even with a different reason", () => {
    const { anchor } = seed();
    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, { status: "approved", reason: "good" });
    resetActivity(anchor.id);

    const again = setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, {
      status: "approved",
      reason: "different after all",
    });
    expect(again).toEqual(getVersion(db, anchor.id, 2));
    expect(listStatusChanges(db, anchor.id)).toHaveLength(1);
    expect(listStatusChanges(db, anchor.id)[0]?.reason).toBe("good");
    expect(activity(anchor.id)).toBe(1000);

    // The initial status `draft` is a status too: draft → draft changes nothing.
    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 1, { status: "draft" });
    expect(listStatusChanges(db, anchor.id)).toHaveLength(1);
  });

  test("reason: at most 2,000 characters, otherwise `invalid` without any change", () => {
    const { anchor } = seed();
    const ok = "ä".repeat(STATUS_REASON_MAX_LENGTH); // non-ASCII: the limit counts characters, not bytes
    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, { status: "rejected", reason: ok });
    expect(listStatusChanges(db, anchor.id)[0]?.reason).toBe(ok);

    resetActivity(anchor.id);
    expect(() =>
      setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, {
        status: "approved",
        reason: "x".repeat(STATUS_REASON_MAX_LENGTH + 1),
      }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(statusOf(anchor.id, 2)).toBe("rejected");
    expect(listStatusChanges(db, anchor.id)).toHaveLength(1);
    expect(activity(anchor.id)).toBe(1000);
  });

  test("unknown asset or unknown version: `not_found`, nothing written", () => {
    const { anchor } = seed();
    expect(() => setVersionStatus(db, ADMIN_TOKEN, anchor.id, 9, { status: "approved" })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() =>
      setVersionStatus(db, ADMIN_TOKEN, "does-not-exist", 1, { status: "approved" }),
    ).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(db.select().from(schema.statusChanges).all()).toEqual([]);
  });

  test("every change counts as activity, also for a version that is not the current one", () => {
    const { anchor, cabin } = seed();
    resetActivity(anchor.id);
    resetActivity(cabin.id);

    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 1, { status: "review" }); // version 1 is not current
    expect(activity(anchor.id)).toBeGreaterThan(1000);
    expect(getAsset(db, anchor.id).status).toBe("draft"); // the asset status follows the current version 2
    expect(activity(cabin.id)).toBe(1000);
  });

  test("the search by status finds the asset after the change", () => {
    const { anchor } = seed();
    const names = (status: "draft" | "approved") =>
      searchAssets(db, { status }).items.map((a) => a.name);
    expect(names("approved")).toEqual([]);
    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, { status: "approved" });
    expect(names("approved")).toEqual(["Anchor"]);
    expect(names("draft")).toEqual(["Cabin"]);
  });

  test("updateVersion no longer changes the status: one path, with history", () => {
    const { anchor } = seed();
    // @ts-expect-error `status` is no longer one of the changeable fields.
    const updated = updateVersion(db, anchor.id, 2, { status: "approved", note: "neu" });
    expect(updated).toMatchObject({ status: "draft", note: "neu" });
    expect(listStatusChanges(db, anchor.id)).toEqual([]);
  });
});

describe("History", () => {
  test("oldest first, per asset or per version; an unknown version is `not_found`", () => {
    const { anchor, cabin, anna } = seed();
    setVersionStatus(db, anna.actor, anchor.id, 2, { status: "review" });
    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 1, { status: "rejected", reason: "old" });
    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, { status: "approved" });
    setVersionStatus(db, ADMIN_TOKEN, cabin.id, 2, { status: "approved" });

    const all = listStatusChanges(db, anchor.id);
    expect(all.map((c) => [c.version, c.from, c.to])).toEqual([
      [2, "draft", "review"],
      [1, "draft", "rejected"],
      [2, "review", "approved"],
    ]);
    expect(listStatusChanges(db, anchor.id, { version: 2 }).map((c) => c.to)).toEqual([
      "review",
      "approved",
    ]);
    expect(listStatusChanges(db, anchor.id, { version: 1 }).map((c) => c.reason)).toEqual(["old"]);
    expect(listStatusChanges(db, cabin.id)).toHaveLength(1);

    expect(() => listStatusChanges(db, anchor.id, { version: 9 })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => listStatusChanges(db, "does-not-exist")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("changes in the same millisecond keep their order", () => {
    const { anchor } = seed();
    const order = ["review", "rejected", "approved", "draft", "review"] as const;
    for (const status of order) setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, { status });
    db.$client.prepare("UPDATE status_changes SET created_at = 5000").run();
    expect(listStatusChanges(db, anchor.id).map((c) => c.to)).toEqual([...order]);
  });
});

describe("open rejections", () => {
  const rejectCurrent = (assetId: string, actor: StatusActor, reason?: string) =>
    setVersionStatus(db, actor, assetId, getAsset(db, assetId).currentVersion ?? 0, {
      status: "rejected",
      reason,
    });
  const open = (filter?: RejectionFilter) =>
    openRejections(db, filter).map((r) => `${r.asset.ref}#${r.version}`);

  test("a rejected current version is open, with reason, author, time and creator", () => {
    const { anchor, anna, bot } = seed();
    expect(open()).toEqual([]);
    rejectCurrent(anchor.id, anna.actor, "Too dark");

    const [rejection, ...rest] = openRejections(db);
    expect(rest).toEqual([]);
    expect(rejection).toMatchObject({
      asset: { id: anchor.id, ref: "moonbase/anchor", name: "Anchor" },
      version: 2,
      creator: { id: bot.id, handle: "comfy-bot", kind: "agent" },
      reason: "Too dark",
      rejectedBy: { id: anna.id, handle: "anna" },
    });
    expect(rejection?.rejectedAt).toBeInstanceOf(Date);
    expect(rejection?.versionId).toBe(getVersion(db, anchor.id, 2).id);
  });

  test("a new version resolves the rejection (it becomes current automatically)", () => {
    const { anchor, anna } = seed();
    rejectCurrent(anchor.id, anna.actor, "Too dark");
    expect(open()).toEqual(["moonbase/anchor#2"]);

    const created = createVersion(db, { assetId: anchor.id, files });
    expect(created).toMatchObject({ number: 3, status: "draft" });
    expect(open()).toEqual([]);
    // The rejected version 2 stays `rejected` in the history; it is just no longer current.
    expect(statusOf(anchor.id, 2)).toBe("rejected");
  });

  test('"mark as current" on another version resolves it; with the rejected one it is open again', () => {
    const { anchor, anna } = seed();
    rejectCurrent(anchor.id, anna.actor);
    expect(open()).toEqual(["moonbase/anchor#2"]);

    makeVersionCurrent(db, anchor.id, 1);
    expect(open()).toEqual([]);

    // Version 1 is now current: if it is rejected, exactly this rejection is open, not that of version 2.
    rejectCurrent(anchor.id, anna.actor, "Not this either");
    expect(openRejections(db).map((r) => [r.version, r.reason])).toEqual([[1, "Not this either"]]);

    makeVersionCurrent(db, anchor.id, 2);
    expect(openRejections(db).map((r) => [r.version, r.reason])).toEqual([[2, null]]);
  });

  test("another status ends the rejection; the last rejection supplies reason and author", () => {
    const { anchor, anna } = seed();
    rejectCurrent(anchor.id, ADMIN_TOKEN, "First round");
    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, { status: "review" });
    expect(open()).toEqual([]);

    rejectCurrent(anchor.id, anna.actor, "Second round");
    const [rejection] = openRejections(db);
    expect(rejection).toMatchObject({ reason: "Second round", rejectedBy: { handle: "anna" } });

    setVersionStatus(db, ADMIN_TOKEN, anchor.id, 2, { status: "approved" });
    expect(open()).toEqual([]);
  });

  test("filter by the version's creator; admin token as author without a user", () => {
    const { anchor, cabin, anna, bot } = seed();
    rejectCurrent(anchor.id, ADMIN_TOKEN, "Too dark"); // creator: bot
    rejectCurrent(cabin.id, anna.actor, "Too angular"); // anna created version 2 of the cabin

    expect(open()).toHaveLength(2);
    expect(open({ createdBy: bot.id })).toEqual(["moonbase/anchor#2"]);
    expect(open({ createdBy: anna.id })).toEqual(["moonbase/cabin#2"]);
    expect(open({ createdBy: newId() })).toEqual([]);
    expect(openRejections(db, { createdBy: bot.id })[0]?.rejectedBy).toBeNull();
  });

  test("oldest rejection first; those rejected without history come first of all", () => {
    const { anchor, cabin } = seed();
    rejectCurrent(anchor.id, ADMIN_TOKEN);
    rejectCurrent(cabin.id, ADMIN_TOKEN);
    const rejectedAt = (assetId: string, at: number) =>
      db.$client
        .prepare("UPDATE status_changes SET created_at = ? WHERE asset_id = ?")
        .run(at, assetId);
    rejectedAt(cabin.id, 1000);
    rejectedAt(anchor.id, 2000);
    expect(open()).toEqual(["moonbase/cabin#2", "moonbase/anchor#2"]);
    rejectedAt(cabin.id, 3000);
    expect(open()).toEqual(["moonbase/anchor#2", "moonbase/cabin#2"]);
    db.$client.prepare("DELETE FROM status_changes WHERE asset_id = ?").run(cabin.id);
    expect(open()).toEqual(["moonbase/cabin#2", "moonbase/anchor#2"]);
  });

  test("only active assets in active projects; filter by projects", () => {
    const { anchor, cabin, project } = seed();
    const other = createProject(db, { name: "Another" });
    const buoy = createAsset(db, { project: other.id, name: "Buoy" });
    createVersion(db, { assetId: buoy.id, files });
    for (const asset of [anchor, cabin, buoy]) rejectCurrent(asset.id, ADMIN_TOKEN);
    expect(open()).toEqual(["moonbase/anchor#2", "moonbase/cabin#2", "another/buoy#1"]);
    expect(open({ projectIds: [other.id] })).toEqual(["another/buoy#1"]);
    expect(open({ projectIds: [] })).toEqual([]);

    setAssetArchived(db, cabin.id, true);
    expect(open()).toEqual(["moonbase/anchor#2", "another/buoy#1"]);
    setProjectArchived(db, project.id, true);
    expect(open()).toEqual(["another/buoy#1"]);
    setProjectArchived(db, project.id, false);
    setAssetArchived(db, cabin.id, false);
    expect(open()).toHaveLength(3);
  });

  test("rejected before the history (legacy data): open, but without reason, author and time", () => {
    const { anchor } = seed();
    db.$client
      .prepare("UPDATE versions SET status = 'rejected' WHERE asset_id = ? AND number = 2")
      .run(anchor.id);
    expect(openRejections(db)).toMatchObject([
      { version: 2, reason: null, rejectedBy: null, rejectedAt: null },
    ]);
  });

  test("assets without a version and without a rejection do not show up", () => {
    const { project } = seed();
    createAsset(db, { project: project.id, name: "Empty" });
    expect(open()).toEqual([]);
  });
});
