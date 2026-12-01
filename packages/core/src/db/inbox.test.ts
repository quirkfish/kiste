import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman, addMember } from "../../test/humans.ts";
import type { InboxSide } from "../index.ts";
import {
  addCandidates,
  addGeneratedRendition,
  type CandidateSet,
  type CommentActor,
  createAgent,
  createAsset,
  createCandidateSet,
  createComment,
  createProject,
  createVersion,
  type Db,
  decideSet,
  getCandidateSet,
  type Inbox,
  type InboxFilter,
  inbox,
  inboxCounts,
  makeVersionCurrent,
  openDb,
  promoteCandidates,
  registerBlob,
  reopenComment,
  resolveComment,
  setAssetArchived,
  setFavorite,
  setProjectArchived,
  setVersionStatus,
  updateComment,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-inbox-")), "data"));
});

const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];

/**
 * Project Moonbase with the agent `comfy-bot` and the humans Alex (the caller) and Anna; the agent uploaded the asset
 * "Anchor".
 */
function seed() {
  const project = createProject(db, { name: "Moonbase" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const botActor = { userId: bot.id, mayModerate: false } satisfies CommentActor;
  // Both humans take part as editors: mentions only work for participants (ADR 0016).
  const alex = addHuman(db, "alex");
  const anna = addHuman(db, "anna");
  addMember(db, project.id, alex, "editor");
  addMember(db, project.id, anna, "editor");
  const anchor = createAsset(db, { project: project.id, name: "Anchor" });
  const v1 = createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
  return { project, bot, botActor, alex, anna, anchor, v1 };
}

/** Asset with one version by `createdBy` (without: admin token). */
function asset(project: string, name: string, createdBy?: string) {
  const created = createAsset(db, { project, name });
  const version = createVersion(db, { assetId: created.id, files, createdBy });
  return { ...created, v1: version };
}

/** Set with `n` candidates of the agent. */
function seedSet(n = 3) {
  const base = seed();
  const set = createCandidateSet(db, { project: base.project.id, name: "Anchor-Run" });
  const created = addCandidates(
    db,
    set.id,
    Array.from({ length: n }, () => ({ files })),
    base.bot.id,
  );
  return { ...base, set, ids: created.map((c) => c.id) };
}

const me = (userId: string, filter: Omit<InboxFilter, "userId" | "side"> = {}) =>
  inbox(db, { userId, side: "me", ...filter });
const agents = (userId: string, filter: Omit<InboxFilter, "userId" | "side"> = {}) =>
  inbox(db, { userId, side: "agents", ...filter });

/** Short form: reference and reasons per entry. */
const summary = (result: Inbox) => result.items.map((e) => [e.ref, ...e.reasons]);

/** Sets timestamps of a table via SQL, to check orders and times exactly. */
const setTime = (table: string, column: string, id: string, at: number, key = "id") =>
  db.$client.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`).run(at, id);

describe("Versions in review (ADR 0021, ADR 0025)", () => {
  test("the current version in review waits for nobody: neither in `me` nor with agents, not even when created without a user", () => {
    const { project, botActor, alex, anna, anchor } = seed();
    setVersionStatus(db, botActor, anchor.id, 1, { status: "review" });
    const foreign = asset(project.id, "Foreign");
    setVersionStatus(db, { userId: null }, foreign.id, 1, { status: "review" });

    for (const user of [alex, anna]) {
      expect(me(user.id).items, user.handle).toEqual([]);
      expect(agents(user.id).items, user.handle).toEqual([]);
      expect(inboxCounts(db, { userId: user.id }), user.handle).toEqual({ me: 0, agents: 0 });
    }
  });

  test('a comment on it puts it as `open_thread` under "Waiting for agents"', () => {
    const { botActor, alex, anchor } = seed();
    setVersionStatus(db, botActor, anchor.id, 1, { status: "review" });

    createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });

    expect(me(alex.id).items).toEqual([]);
    expect(summary(agents(alex.id))).toEqual([["moonbase/anchor", "open_thread"]]);
    // The version stays in review.
    expect(agents(alex.id).items[0]).toMatchObject({ currentVersion: 1, status: "review" });
    expect(inboxCounts(db, { userId: alex.id })).toEqual({ me: 0, agents: 1 });
  });

  test("entries for assets: the preview is the current version's thumbnail, without a user the creator is `null`", () => {
    const { project, botActor, alex, anna, anchor, v1 } = seed();
    registerBlob(db, { sha256: "b".repeat(64), size: 1, mime: "image/webp" });
    addGeneratedRendition(db, v1.id, "thumb-256", "b".repeat(64));
    setVersionStatus(db, botActor, anchor.id, 1, { status: "review" });
    createComment(db, anna.actor, { assetId: anchor.id, body: "@alex take a look" });
    const foreign = asset(project.id, "Foreign");
    createComment(db, anna.actor, { assetId: foreign.id, body: "@alex and this" });

    const entries = me(alex.id).items;
    expect(entries.find((e) => e.assetId === anchor.id)).toMatchObject({
      status: "review",
      reasons: ["mentioned"],
      thumbnailSha256: "b".repeat(64),
      creator: { handle: "comfy-bot", kind: "agent" },
    });
    expect(entries.find((e) => e.assetId === foreign.id)).toMatchObject({
      reasons: ["mentioned"],
      thumbnailSha256: null,
      creator: null,
    });
  });
});

describe("Waiting for you: candidates (ADR 0020)", () => {
  /** Slugs of the entries in the user's "Waiting for you", sorted. */
  const waitingFor = (userId: string) =>
    me(userId)
      .items.map((e) => e.slug)
      .sort();

  test("a set without a decision with candidates waits; keeping changes nothing; counters as on the set", () => {
    const { alex, set, ids } = seedSet(3);
    const [entry, ...rest] = me(alex.id).items;
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      kind: "candidate_set",
      assetId: set.id,
      ref: "moonbase/anchor-run",
      type: "image",
      currentVersion: null,
      status: null,
      reasons: ["candidates"],
      creator: { handle: "comfy-bot", kind: "agent" },
      counts: { total: 3, kept: 0 },
    });

    // "Keeping" (a candidate becomes an asset of its own) is not a decision.
    promoteCandidates(db, alex.actor, set.id, {
      ids: [ids[0] ?? ""],
      target: { kind: "new-asset", name: "Anchor extra" },
    });
    const after = me(alex.id).items;
    expect(summary({ items: after })).toEqual([["moonbase/anchor-run", "candidates"]]);
    expect(after[0]?.counts).toEqual({ total: 3, kept: 1 });
    expect(after[0]?.counts).toEqual(getCandidateSet(db, set.id).counts);
  });

  test("a set with the agent's favorite does not wait, created with a target or without; one without a favorite waits until a human decides (ADR 0021)", () => {
    const { project, alex, anna, bot, set } = seedSet(3);
    const buoy = createAsset(db, { project: project.id, name: "Buoy" });
    const withTarget = createCandidateSet(db, {
      project: project.id,
      name: "Buoy-Run",
      target: buoy.id,
    });
    addCandidates(db, withTarget.id, [{ files }, { files }], bot.id);
    // Without a favorite the agent leaves the pick to the human: both wait.
    expect(waitingFor(alex.id)).toEqual(["anchor-run", "buoy-run"]);

    // With a favorite neither waits, the one with a target nor the one without (there the favorite creates the target):
    // it is neither in `me` nor with agents (ADR 0025: "New" is what came in since the last pass, not the inbox).
    setFavorite(db, { userId: bot.id }, set.id, 2);
    setFavorite(db, { userId: bot.id }, withTarget.id, 1);
    for (const user of [alex, anna]) {
      expect(me(user.id).items, user.handle).toEqual([]);
      expect(agents(user.id).items, user.handle).toEqual([]);
      expect(inboxCounts(db, { userId: user.id }), user.handle).toEqual({ me: 0, agents: 0 });
    }

    // Without a favorite a set waits until a human decides; who decided does not matter.
    const third = createCandidateSet(db, { project: project.id, name: "Third Run" });
    addCandidates(db, third.id, [{ files }, { files }], bot.id);
    expect(summary(me(alex.id))).toEqual([["moonbase/third-run", "candidates"]]);
    decideSet(db, anna.actor, third.id, { kind: "picked", number: 2, makeCurrent: true });
    expect(me(alex.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: alex.id }).me).toBe(0);
    decideSet(db, alex.actor, third.id, { kind: "none", reasons: ["style"] });
    expect(me(alex.id).items).toEqual([]);
  });

  test("superseded: a later set of the same project with the same target takes the place", () => {
    const { project, alex, bot, anchor } = seed();
    const run = (name: string, options: { target?: string } = {}) => {
      const created = createCandidateSet(db, { project: project.id, name, ...options });
      addCandidates(db, created.id, [{ files }], bot.id);
      return created;
    };
    const set = run("Anchor-Run", { target: anchor.id });
    // A set without a target and one with another target supersede nothing.
    const other = createAsset(db, { project: project.id, name: "Buoy" });
    run("No Target");
    run("Buoy-Run", { target: other.id });
    expect(waitingFor(alex.id)).toEqual(["anchor-run", "buoy-run", "no-target"]);

    // A newer run with the same target: only it waits; the old one stays reachable and decidable via its page.
    const second = run("Second Run", { target: "moonbase/anchor" });
    expect(waitingFor(alex.id)).toEqual(["buoy-run", "no-target", "second-run"]);
    expect(inboxCounts(db, { userId: alex.id }).me).toBe(3);
    expect(getCandidateSet(db, set.id)).toMatchObject({
      decision: null,
      favorite: null,
      target: { ref: "moonbase/anchor" },
    });

    // At the same creation time the one with the larger ID counts as created later.
    for (const id of [set.id, second.id]) setTime("assets", "created_at", id, 1000);
    const newer = set.id > second.id ? "anchor-run" : "second-run";
    expect(waitingFor(alex.id)).toEqual([newer, "buoy-run", "no-target"].sort());

    // The newer set counts when decided too: a human has already picked for the target.
    decideSet(db, alex.actor, newer === "anchor-run" ? set.id : second.id, {
      kind: "picked",
      number: 1,
      makeCurrent: true,
    });
    expect(waitingFor(alex.id)).toEqual(["buoy-run", "no-target"]);
  });

  test("a newer run with a favorite supersedes an older one without: then the favorite counts for the target", () => {
    const { project, alex, bot, anchor } = seed();
    const run = (name: string) => {
      const created = createCandidateSet(db, { project: project.id, name, target: anchor.id });
      addCandidates(db, created.id, [{ files }, { files }], bot.id);
      return created;
    };
    run("First Run");
    expect(waitingFor(alex.id)).toEqual(["first-run"]);

    // Run 2 with a favorite does not wait itself and still takes Run 1's place.
    const second = run("Second Run");
    setFavorite(db, { userId: bot.id }, second.id, 2);
    expect(me(alex.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: alex.id }).me).toBe(0);

    // An even newer run without a favorite asks again: only it waits.
    run("Third Run");
    expect(waitingFor(alex.id)).toEqual(["third-run"]);
  });

  test("an empty or discarded newer run does not supersede: otherwise nothing would wait for the target at all", () => {
    const { project, alex, bot, anchor } = seed();
    const target = anchor.id;
    const set = createCandidateSet(db, { project: project.id, name: "Anchor-Run", target });
    addCandidates(db, set.id, [{ files }, { files }], bot.id);
    const waiting = () => me(alex.id).items.map((e) => e.slug);
    // The agent creates Run 2 and stops before the candidates: Run 1 keeps waiting.
    const empty = createCandidateSet(db, { project: project.id, name: "Empty Run", target });
    expect(waiting()).toEqual(["anchor-run"]);
    // If the candidates come after all, Run 2 takes the place.
    addCandidates(db, empty.id, [{ files }], bot.id);
    expect(waiting()).toEqual(["empty-run"]);
    // If Alex discards Run 2 (archived, without a decision), Run 1 waits again.
    setAssetArchived(db, empty.id, true);
    expect(waiting()).toEqual(["anchor-run"]);
    // An archived but decided run still supersedes: a pick has been made for the target.
    setAssetArchived(db, empty.id, false);
    decideSet(db, alex.actor, empty.id, { kind: "picked", number: 1, makeCurrent: true });
    setAssetArchived(db, empty.id, true);
    expect(waiting()).toEqual([]);
  });

  test("a superseding set in another project does not count", () => {
    const { project, alex, bot, anchor } = seed();
    const set = createCandidateSet(db, {
      project: project.id,
      name: "Anchor-Run",
      target: anchor.id,
    });
    addCandidates(db, set.id, [{ files }, { files }], bot.id);
    const later = createCandidateSet(db, {
      project: project.id,
      name: "Second Run",
      target: anchor.id,
    });
    addCandidates(db, later.id, [{ files }], bot.id);
    expect(me(alex.id).items.map((e) => e.slug)).toEqual(["second-run"]);
    // The newer set moves to another project: in the target's project it supersedes nothing anymore.
    const other = createProject(db, { name: "Other" });
    db.$client.prepare("UPDATE assets SET project_id = ? WHERE id = ?").run(other.id, later.id);
    expect(me(alex.id).items.map((e) => e.slug)).toContain("anchor-run");
  });

  test("an empty set waits for nothing; the thumbnail is that of the first candidate that has one", () => {
    const { project, alex, set, ids } = seedSet(3);
    createCandidateSet(db, { project: project.id, name: "Empty" });
    registerBlob(db, { sha256: "b".repeat(64), size: 1, mime: "image/webp" });
    registerBlob(db, { sha256: "c".repeat(64), size: 1, mime: "image/webp" });
    // Candidate 1 has none (yet), 2 and 3 do: the preview shows candidate 2.
    addGeneratedRendition(db, ids[2] ?? "", "thumb-256", "c".repeat(64));
    addGeneratedRendition(db, ids[1] ?? "", "thumb-256", "b".repeat(64));
    const items = me(alex.id).items;
    expect(items.map((e) => e.assetId)).toEqual([set.id]);
    expect(items[0]?.thumbnailSha256).toBe("b".repeat(64));
  });

  test("since: the oldest candidate, changed: the newest", () => {
    const { alex, ids } = seedSet(3);
    [100, 200, 300].forEach((at, i) => {
      setTime("versions", "created_at", ids[i] ?? "", at);
    });
    const entry = me(alex.id).items[0];
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([100, 300]);
  });
});

describe("Waiting for you: fix_reported", () => {
  test("the agent resolves a thread of the caller in the current version", () => {
    const { project, bot, botActor, alex, anna, anchor } = seed();
    const root = createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
    expect(me(alex.id).items).toEqual([]);

    resolveComment(db, botActor, root.id, { version: 2 });
    const { items, nextCursor } = me(alex.id);
    expect(nextCursor).toBeUndefined();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "asset",
      assetId: anchor.id,
      ref: "moonbase/anchor",
      projectId: project.id,
      projectSlug: "moonbase",
      slug: "anchor",
      name: "Anchor",
      type: "image",
      currentVersion: 2,
      status: "draft",
      reasons: ["fix_reported"],
      thumbnailSha256: null,
      counts: null,
      creator: { handle: "comfy-bot", kind: "agent" },
    });
    expect(items[0]?.since).toEqual(items[0]?.changedAt);
    // It is Alex's thread, not Anna's.
    expect(me(anna.id).items).toEqual([]);

    // The point ends with the verdict on the version; being in review adds nothing (ADR 0021).
    setVersionStatus(db, botActor, anchor.id, 2, { status: "review" });
    expect(summary(me(alex.id))).toEqual([["moonbase/anchor", "fix_reported"]]);
    setVersionStatus(db, alex.actor, anchor.id, 2, { status: "approved" });
    expect(me(alex.id).items).toEqual([]);
    setVersionStatus(db, alex.actor, anchor.id, 2, { status: "rejected" });
    expect(me(alex.id).items).toEqual([]);
    setVersionStatus(db, alex.actor, anchor.id, 2, { status: "draft" });
    expect(summary(me(alex.id))).toEqual([["moonbase/anchor", "fix_reported"]]);
  });

  test("reopening, a newer version, a human as resolver and a missing version do not count", () => {
    const { bot, botActor, alex, anna, anchor } = seed();
    const root = createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });

    resolveComment(db, anna.actor, root.id, { version: 2 });
    expect(me(alex.id).items).toEqual([]);
    resolveComment(db, botActor, root.id);
    expect(me(alex.id).items).toEqual([]);
    resolveComment(db, botActor, root.id, { version: 1 });
    expect(me(alex.id).items).toEqual([]);

    resolveComment(db, botActor, root.id, { version: 2 });
    expect(me(alex.id).items).toHaveLength(1);
    // With a further version the fix is no longer in the current one.
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
    expect(me(alex.id).items).toEqual([]);
    makeVersionCurrent(db, anchor.id, 2);
    expect(me(alex.id).items).toHaveLength(1);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    expect(me(alex.id).items).toEqual([]);
  });

  test("the time is when it was resolved", () => {
    const { bot, botActor, alex, anchor } = seed();
    const first = createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });
    const second = createComment(db, alex.actor, { assetId: anchor.id, body: "Anchor bigger" });
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
    resolveComment(db, botActor, first.id, { version: 2 });
    resolveComment(db, botActor, second.id, { version: 2 });
    setTime("comments", "resolved_at", first.id, 1000);
    setTime("comments", "resolved_at", second.id, 4000);
    const [entry] = me(alex.id).items;
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([1000, 4000]);
  });

  test("a new open root thread of the caller on the current version ends the point; one on an older version or a reply does not", () => {
    const { bot, botActor, alex, anna, anchor } = seed();
    const root = createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
    resolveComment(db, botActor, root.id, { version: 2 });
    const fixed = [["moonbase/anchor", "fix_reported"]];
    expect(summary(me(alex.id))).toEqual(fixed);

    // Another thread on v1 is with the agent, the fix in v2 keeps waiting for Alex.
    createComment(db, alex.actor, { assetId: anchor.id, version: 1, body: "Chain too" });
    expect(summary(me(alex.id))).toEqual(fixed);
    expect(summary(agents(alex.id))).toEqual([["moonbase/anchor", "open_thread"]]);
    // Anna's thread on v2 and Alex's reply to it change nothing.
    const annas = createComment(db, anna.actor, { assetId: anchor.id, body: "Too dark" });
    createComment(db, alex.actor, { assetId: anchor.id, parentId: annas.id, body: "Right" });
    expect(summary(me(alex.id))).toEqual(fixed);

    // Alex comments on v2 himself: the ball is in the agent's court, the entry changes sides.
    const again = createComment(db, alex.actor, { assetId: anchor.id, body: "Now too bright" });
    expect(me(alex.id).items).toEqual([]);
    expect(summary(agents(alex.id))).toEqual([["moonbase/anchor", "open_thread"]]);
    expect(inboxCounts(db, { userId: alex.id })).toEqual({ me: 0, agents: 1 });

    // If the agent resolves the new thread without a new version, the fix in v2 is up again.
    resolveComment(db, botActor, again.id);
    expect(summary(me(alex.id))).toEqual(fixed);
    expect(inboxCounts(db, { userId: alex.id })).toEqual({ me: 1, agents: 1 });
  });
});

describe("Waiting for you: mentioned", () => {
  test("open thread in which someone else mentions the caller, in the root or a reply", () => {
    const { project, botActor, alex, anna, anchor } = seed();
    const cabin = asset(project.id, "Cabin", anna.id);
    const inRoot = createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "@alex does this fit?",
    });
    const root = createComment(db, anna.actor, { assetId: cabin.id, body: "Too big" });
    createComment(db, botActor, {
      assetId: cabin.id,
      parentId: root.id,
      body: "@Alex should decide that",
    });
    // Mentioning oneself is not a reason.
    createComment(db, alex.actor, { assetId: anchor.id, body: "Note for @alex" });
    setTime("comments", "created_at", inRoot.id, 1000);
    db.$client.prepare("UPDATE comments SET created_at = 2000 WHERE parent_id = ?").run(root.id);
    setTime("comments", "created_at", root.id, 500);

    const result = me(alex.id);
    expect(summary(result)).toEqual([
      ["moonbase/cabin", "mentioned"],
      ["moonbase/anchor", "mentioned"],
    ]);
    // Since the mention, not since the root comment.
    expect(result.items.map((e) => [e.since.getTime(), e.changedAt.getTime()])).toEqual([
      [2000, 2000],
      [1000, 1000],
    ]);
    expect(result.items[0]).toMatchObject({ currentVersion: 1, status: "draft" });

    resolveComment(db, anna.actor, root.id);
    expect(summary(me(alex.id))).toEqual([["moonbase/anchor", "mentioned"]]);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    expect(me(alex.id).items).toHaveLength(2);
    // If the mention is edited out, the thread drops out.
    updateComment(db, anna.actor, inRoot.id, "Does this fit?");
    expect(summary(me(alex.id))).toEqual([["moonbase/cabin", "mentioned"]]);
  });

  test("also on candidates of a set; editing and reopening are changes", () => {
    const { alex, anna, set } = seedSet(2);
    decideSet(db, alex.actor, set.id, { kind: "none" });
    expect(me(alex.id).items).toEqual([]);
    const root = createComment(db, anna.actor, {
      assetId: set.id,
      version: 2,
      body: "@alex this one?",
    });
    expect(me(alex.id).items[0]).toMatchObject({ kind: "candidate_set", reasons: ["mentioned"] });

    setTime("comments", "created_at", root.id, 1000);
    setTime("comments", "edited_at", root.id, 3000);
    const [entry] = me(alex.id).items;
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([1000, 3000]);
    resolveComment(db, alex.actor, root.id);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    setTime("comments", "reopened_at", root.id, 5000);
    expect(me(alex.id).items[0]?.changedAt.getTime()).toBe(5000);
  });

  test("if the mentioned user reopens the thread themselves, `changedAt` does not move forward", () => {
    const { alex, anna, anchor } = seed();
    const root = createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "@alex does this fit?",
    });
    setTime("comments", "created_at", root.id, 1000);
    const changedAt = () => me(alex.id).items[0]?.changedAt.getTime();
    expect(changedAt()).toBe(1000);

    resolveComment(db, anna.actor, root.id);
    reopenComment(db, alex.actor, root.id);
    setTime("comments", "reopened_at", root.id, 5000);
    expect(changedAt()).toBe(1000);

    // Someone else reopens: a change.
    resolveComment(db, alex.actor, root.id);
    reopenComment(db, anna.actor, root.id);
    setTime("comments", "reopened_at", root.id, 6000);
    expect(changedAt()).toBe(6000);
  });
});

describe("Waiting for you: several reasons", () => {
  test("one entry per asset with all reasons; since is the oldest, changed the newest", () => {
    const { botActor, alex, anna, anchor } = seed();
    const root = createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });
    resolveComment(db, botActor, root.id, { version: 1 });
    const mention = createComment(db, anna.actor, { assetId: anchor.id, body: "@alex look" });
    createComment(db, anna.actor, { assetId: anchor.id, body: "@alex look again" });
    setTime("comments", "resolved_at", root.id, 1000);
    setTime("comments", "created_at", mention.id, 5000);
    db.$client.prepare("UPDATE comments SET created_at = 3000 WHERE id != ?").run(mention.id);

    const { items } = me(alex.id);
    expect(items).toHaveLength(1);
    expect(items[0]?.reasons).toEqual(["fix_reported", "mentioned"]);
    expect([items[0]?.since.getTime(), items[0]?.changedAt.getTime()]).toEqual([1000, 5000]);
  });
});

describe("Waiting for you: only where the user may act (`actionableProjectIds`, ADR 0016)", () => {
  /**
   * In project Moonbase: a set with candidates without a favorite (`candidates`), Cabin with a thread of Alex resolved
   * by the agent (`fix_reported`), on Anchor a mention of Alex by Anna (`mentioned`) and an open thread of Alex on an
   * agent version (`open_thread`). Plus a second project with a set without a favorite. Anchor and Foreign in the second
   * project are in review; that brings them into the inbox in no case (ADR 0021).
   */
  function seedAll() {
    const base = seedSet(2);
    const { project, bot, botActor, alex, anna, anchor } = base;
    setVersionStatus(db, botActor, anchor.id, 1, { status: "review" });
    createComment(db, anna.actor, { assetId: anchor.id, body: "@alex have a look" });
    const cabin = asset(project.id, "Cabin", bot.id);
    const root = createComment(db, alex.actor, { assetId: cabin.id, body: "Rust lighter" });
    resolveComment(db, botActor, root.id, { version: 1 });
    const buoy = asset(project.id, "Buoy", bot.id);
    createComment(db, alex.actor, { assetId: buoy.id, body: "Too big" });
    const other = createProject(db, { name: "Other" });
    const foreign = asset(other.id, "Foreign", bot.id);
    setVersionStatus(db, botActor, foreign.id, 1, { status: "review" });
    const foreignRun = createCandidateSet(db, { project: other.id, name: "Foreign-Run" });
    addCandidates(db, foreignRun.id, [{ files }], bot.id);
    return { ...base, other };
  }
  const reasonsOf = (result: Inbox) => [...new Set(result.items.flatMap((e) => e.reasons))].sort();

  test("without the right to act `candidates` is missing, the other reasons stay; counters equal the lists", () => {
    const { project, other, alex } = seedAll();
    const both = [project.id, other.id];
    const all = { projectIds: both };
    expect(reasonsOf(me(alex.id, all))).toEqual(["candidates", "fix_reported", "mentioned"]);
    // Versions in review are in the inbox in no role.
    expect(summary(me(alex.id, all)).map(([ref]) => ref)).not.toContain("other/foreign");
    // Viewer or commenter everywhere: no action.
    const none = { projectIds: both, actionableProjectIds: [] };
    expect(reasonsOf(me(alex.id, none))).toEqual(["fix_reported", "mentioned"]);
    expect(summary(me(alex.id, none)).map(([ref]) => ref)).toEqual(
      expect.not.arrayContaining(["other/foreign-run", "moonbase/anchor-run"]),
    );
    // Editor only in the second project: `candidates` there, nothing to act on in Moonbase.
    const second = { projectIds: both, actionableProjectIds: [other.id] };
    expect(summary(me(alex.id, second)).filter((e) => e.includes("candidates"))).toEqual([
      ["other/foreign-run", "candidates"],
    ]);
    expect(summary(me(alex.id, second)).map(([ref]) => ref)).not.toContain("other/foreign");
    // The `agents` view is unchanged.
    expect(agents(alex.id, none)).toEqual(agents(alex.id, all));
    expect(reasonsOf(agents(alex.id, none))).toEqual(["open_thread"]);
    // Counters and lists stay the same length.
    for (const filter of [all, none, second]) {
      expect(inboxCounts(db, { userId: alex.id, ...filter })).toEqual({
        me: me(alex.id, filter).items.length,
        agents: agents(alex.id, filter).items.length,
      });
    }
  });

  test("with `project` the same rule applies; undefined means all allowed ones", () => {
    const { project, other, alex } = seedAll();
    const inProject = (actionableProjectIds?: string[]) =>
      reasonsOf(me(alex.id, { project: project.slug, actionableProjectIds }));
    expect(inProject()).toEqual(["candidates", "fix_reported", "mentioned"]);
    expect(inProject([project.id])).toEqual(["candidates", "fix_reported", "mentioned"]);
    expect(inProject([other.id])).toEqual(["fix_reported", "mentioned"]);
    expect(inProject([])).toEqual(["fix_reported", "mentioned"]);
    // A right to act outside the reach does not count.
    expect(
      reasonsOf(me(alex.id, { projectIds: [project.id], actionableProjectIds: [other.id] })),
    ).toEqual(["fix_reported", "mentioned"]);
    // Without a reach nothing, in both views and in the counters.
    const empty = { projectIds: [], actionableProjectIds: [] };
    expect(me(alex.id, empty).items).toEqual([]);
    expect(agents(alex.id, empty).items).toEqual([]);
    expect(inboxCounts(db, { userId: alex.id, ...empty })).toEqual({ me: 0, agents: 0 });
  });
});

describe("Waiting for agents", () => {
  test("open_thread: open root thread of the caller on a version of an agent", () => {
    const { project, botActor, alex, anna, anchor } = seed();
    const own = asset(project.id, "Own", alex.id);
    // Neither on the own version, nor Anna's thread, nor a reply are points of the caller with agents.
    createComment(db, alex.actor, { assetId: own.id, body: "Note" });
    const annas = createComment(db, anna.actor, { assetId: anchor.id, body: "From Anna" });
    createComment(db, alex.actor, { assetId: anchor.id, parentId: annas.id, body: "Right" });
    expect(agents(alex.id).items).toEqual([]);

    const root = createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });
    const { items } = agents(alex.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "asset",
      assetId: anchor.id,
      ref: "moonbase/anchor",
      currentVersion: 1,
      status: "draft",
      reasons: ["open_thread"],
      creator: { handle: "comfy-bot", kind: "agent" },
    });
    // A reply from the agent resolves nothing; if the agent resolves, the point is gone, reopened it is back.
    createComment(db, botActor, { assetId: anchor.id, parentId: root.id, body: "Will do" });
    expect(agents(alex.id).items).toHaveLength(1);
    resolveComment(db, botActor, root.id, { version: 1 });
    expect(agents(alex.id).items).toEqual([]);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    expect(agents(alex.id).items).toHaveLength(1);
    // The views are separate: Anna's thread is with her, not with Alex.
    expect(summary(agents(anna.id))).toEqual([["moonbase/anchor", "open_thread"]]);
    expect(me(alex.id).items).toEqual([]);
  });

  test("open_thread: since creation or reopening; changed by replies of others, not by one's own", () => {
    const { botActor, alex, anchor } = seed();
    const root = createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });
    setTime("comments", "created_at", root.id, 1000);
    let [entry] = agents(alex.id).items;
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([1000, 1000]);

    const own = createComment(db, alex.actor, {
      assetId: anchor.id,
      parentId: root.id,
      body: "Following up",
    });
    setTime("comments", "created_at", own.id, 2000);
    entry = agents(alex.id).items[0];
    expect(entry?.changedAt.getTime()).toBe(1000);

    const reply = createComment(db, botActor, {
      assetId: anchor.id,
      parentId: root.id,
      body: "On it",
    });
    setTime("comments", "created_at", reply.id, 3000);
    entry = agents(alex.id).items[0];
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([1000, 3000]);

    resolveComment(db, botActor, root.id);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    setTime("comments", "reopened_at", root.id, 4000);
    entry = agents(alex.id).items[0];
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([4000, 4000]);
  });

  test("open_thread: also on candidates of a set", () => {
    const { alex, set, ids } = seedSet(2);
    createComment(db, alex.actor, { assetId: set.id, version: 2, body: "I like this one" });
    const [entry] = agents(alex.id).items;
    expect(entry).toMatchObject({
      kind: "candidate_set",
      assetId: set.id,
      reasons: ["open_thread"],
      counts: { total: 2, kept: 0 },
    });
    expect(ids).toHaveLength(2);
  });

  test("rejected: rejection by the caller of an agent's current version", () => {
    const { project, bot, alex, anna, anchor } = seed();
    const foreign = asset(project.id, "Foreign", anna.id);
    const ownAsset = asset(project.id, "Own Asset", alex.id);
    setVersionStatus(db, alex.actor, foreign.id, 1, { status: "rejected" });
    setVersionStatus(db, alex.actor, ownAsset.id, 1, { status: "rejected" });
    expect(agents(alex.id).items).toEqual([]);

    setVersionStatus(db, alex.actor, anchor.id, 1, { status: "rejected", reason: "Too dark" });
    const [entry] = agents(alex.id).items;
    expect(entry).toMatchObject({
      assetId: anchor.id,
      currentVersion: 1,
      status: "rejected",
      reasons: ["rejected"],
      creator: { handle: "comfy-bot" },
    });
    expect(entry?.since).toEqual(entry?.changedAt);
    // A rejection by Anna is her point, not Alex's.
    const cabin = asset(project.id, "Cabin", bot.id);
    setVersionStatus(db, anna.actor, cabin.id, 1, { status: "rejected" });
    expect(agents(alex.id).items.map((e) => e.ref)).toEqual(["moonbase/anchor"]);
    expect(agents(anna.id).items.map((e) => e.ref)).toEqual(["moonbase/cabin"]);

    // A new version resolves the rejection; current again, it is open again.
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
    expect(agents(alex.id).items).toEqual([]);
    makeVersionCurrent(db, anchor.id, 1);
    expect(agents(alex.id).items).toHaveLength(1);
    expect(me(alex.id).items).toEqual([]);
  });

  test("rejected: the time is the last rejection", () => {
    const { alex, anchor, v1 } = seed();
    setVersionStatus(db, alex.actor, anchor.id, 1, { status: "rejected" });
    setTime("status_changes", "created_at", v1.id, 1000, "version_id");
    expect(agents(alex.id).items[0]?.changedAt.getTime()).toBe(1000);
    setVersionStatus(db, alex.actor, anchor.id, 1, { status: "draft" });
    setVersionStatus(db, alex.actor, anchor.id, 1, { status: "rejected" });
    db.$client
      .prepare(
        "UPDATE status_changes SET created_at = 3000 WHERE to_status = 'rejected' AND created_at > 1000",
      )
      .run();
    expect(agents(alex.id).items[0]?.changedAt.getTime()).toBe(3000);
  });

  test("open_thread and rejected on one entry", () => {
    const { alex, anchor } = seed();
    createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });
    setVersionStatus(db, alex.actor, anchor.id, 1, { status: "rejected" });
    expect(summary(agents(alex.id))).toEqual([["moonbase/anchor", "open_thread", "rejected"]]);
  });

  test("flow: agent delivers review → human comments → agent resolves in v2 → human comments on v2 → agent resolves in v3 → human approves", () => {
    const { bot, botActor, alex, anchor } = seed();
    // A version in review alone waits for nobody (ADR 0021).
    setVersionStatus(db, botActor, anchor.id, 1, { status: "review" });
    expect(me(alex.id).items).toEqual([]);
    expect(agents(alex.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: alex.id })).toEqual({ me: 0, agents: 0 });

    // Alex comments instead of approving: the ball is in the agent's court.
    const root = createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });
    expect(me(alex.id).items).toEqual([]);
    expect(summary(agents(alex.id))).toEqual([["moonbase/anchor", "open_thread"]]);
    expect(inboxCounts(db, { userId: alex.id })).toEqual({ me: 0, agents: 1 });

    // The agent delivers v2 in review and resolves there: as a reported fix with Alex, no longer with the agent.
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
    setVersionStatus(db, botActor, anchor.id, 2, { status: "review" });
    resolveComment(db, botActor, root.id, { version: 2 });
    expect(summary(me(alex.id))).toEqual([["moonbase/anchor", "fix_reported"]]);
    expect(agents(alex.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: alex.id })).toEqual({ me: 1, agents: 0 });

    // Alex comments on v2 via the bar: back with the agent.
    const again = createComment(db, alex.actor, { assetId: anchor.id, body: "Now too bright" });
    expect(me(alex.id).items).toEqual([]);
    expect(summary(agents(alex.id))).toEqual([["moonbase/anchor", "open_thread"]]);
    expect(inboxCounts(db, { userId: alex.id })).toEqual({ me: 0, agents: 1 });

    // The agent delivers v3 and resolves there; Alex approves, and nothing waits anymore.
    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
    resolveComment(db, botActor, again.id, { version: 3 });
    expect(summary(me(alex.id))).toEqual([["moonbase/anchor", "fix_reported"]]);
    expect(inboxCounts(db, { userId: alex.id })).toEqual({ me: 1, agents: 0 });
    setVersionStatus(db, alex.actor, anchor.id, 3, { status: "approved" });
    expect(me(alex.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: alex.id })).toEqual({ me: 0, agents: 0 });
  });
});

describe("Run outcome (ADR 0014)", () => {
  /** A follow-up set that starts from candidate 1 of set `from`. */
  const followUp = (from: CandidateSet, name: string) =>
    createCandidateSet(db, {
      project: from.projectId,
      name,
      provenance: { derivedFrom: [{ ref: `${from.projectSlug}/${from.slug}`, number: 1 }] },
    });
  const decidedAt = (set: { id: string }, at: number) =>
    setTime("assets", "set_outcome_at", set.id, at);
  const createdAt = (set: { id: string }, at: number) =>
    setTime("assets", "created_at", set.id, at);

  test("Waiting for you: a decided set no longer waits for a verdict, whoever decided", () => {
    const { alex, anna, set } = seedSet(3);
    expect(summary(me(alex.id))).toEqual([["moonbase/anchor-run", "candidates"]]);

    decideSet(db, anna.actor, set.id, { kind: "none" });
    expect(me(alex.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: alex.id }).me).toBe(0);
  });

  test('Waiting for agents, outcome: the caller\'s "None fits" decision on a set of an agent', () => {
    const { alex, anna, set } = seedSet(3);
    decideSet(db, alex.actor, set.id, { kind: "none", reasons: ["style"], note: "More like #2" });
    decidedAt(set, 5_000);

    const [entry, ...rest] = agents(alex.id).items;
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      kind: "candidate_set",
      assetId: set.id,
      ref: "moonbase/anchor-run",
      reasons: ["outcome"],
      creator: { handle: "comfy-bot", kind: "agent" },
      counts: { total: 3, kept: 0 },
    });
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([5_000, 5_000]);
    expect(inboxCounts(db, { userId: alex.id }).agents).toBe(1);

    // Someone else's decision is in their list, not the caller's; `picked` waits for nobody.
    expect(agents(anna.id).items).toEqual([]);
    decideSet(db, anna.actor, set.id, { kind: "none" });
    expect(agents(alex.id).items).toEqual([]);
    expect(summary(agents(anna.id))).toEqual([["moonbase/anchor-run", "outcome"]]);
    decideSet(db, anna.actor, set.id, { kind: "picked", number: 1, makeCurrent: true });
    expect(agents(anna.id).items).toEqual([]);
  });

  test("Waiting for agents, outcome: ends with a follow-up set after the decision", () => {
    const { project, alex, set } = seedSet(3);
    createdAt(followUp(set, "Before"), 4_000);
    createdAt(createCandidateSet(db, { project: project.id, name: "No Reference" }), 6_000);
    decideSet(db, alex.actor, set.id, { kind: "none" });
    decidedAt(set, 5_000);
    expect(agents(alex.id).items.map((e) => e.ref)).toEqual(["moonbase/anchor-run"]);

    createdAt(followUp(set, "Follow-up"), 6_000);
    expect(agents(alex.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: alex.id }).agents).toBe(0);

    // Decided again, after the follow-up set: the point is back.
    decideSet(db, alex.actor, set.id, { kind: "none", note: "once more" });
    decidedAt(set, 7_000);
    expect(summary(agents(alex.id))).toEqual([["moonbase/anchor-run", "outcome"]]);
  });

  test("Waiting for agents, outcome: chain over two steps", () => {
    const { alex, bot, set: first } = seedSet(3);
    decideSet(db, alex.actor, first.id, { kind: "none" });
    decidedAt(first, 5_000);
    const second = followUp(first, "Run 2");
    addCandidates(db, second.id, [{ files }], bot.id);
    createdAt(second, 6_000);
    expect(agents(alex.id).items).toEqual([]);
    // Run 2 waits for the caller's verdict, the decision on Run 1 is resolved.
    expect(summary(me(alex.id)).map(([ref]) => ref)).toEqual(["moonbase/run-2"]);

    decideSet(db, alex.actor, second.id, { kind: "none" });
    decidedAt(second, 7_000);
    expect(summary(agents(alex.id))).toEqual([["moonbase/run-2", "outcome"]]);
    createdAt(followUp(second, "Run 3"), 8_000);
    expect(agents(alex.id).items).toEqual([]);
  });

  test("Waiting for agents, outcome: only sets with candidates of an agent; archived ones do not appear", () => {
    const { project, alex, anna, set } = seedSet(2);
    // A set whose candidates only humans created waits for no agent.
    const human = createCandidateSet(db, { project: project.id, name: "From Anna" });
    addCandidates(db, human.id, [{ files }], anna.id);
    decideSet(db, alex.actor, human.id, { kind: "none" });
    expect(agents(alex.id).items).toEqual([]);

    decideSet(db, alex.actor, set.id, { kind: "none" });
    expect(agents(alex.id).items).toHaveLength(1);
    setAssetArchived(db, set.id, true);
    expect(agents(alex.id).items).toEqual([]);
  });

  test("open_thread and outcome on one entry: reasons in list order, since oldest, changed newest", () => {
    const { alex, set, ids } = seedSet(2);
    const root = createComment(db, alex.actor, {
      assetId: set.id,
      version: 2,
      body: "Rust too orange",
    });
    setTime("comments", "created_at", root.id, 3_000);
    decideSet(db, alex.actor, set.id, { kind: "none" });
    decidedAt(set, 5_000);
    expect(ids).toHaveLength(2);

    const [entry] = agents(alex.id).items;
    expect(entry?.reasons).toEqual(["open_thread", "outcome"]);
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([3_000, 5_000]);
  });
});

describe("Selection, order and pages", () => {
  /** A thread of Alex on the asset that the agent resolves in version 1 (`fix_reported`); with `at` at that time. */
  function reportFix(base: ReturnType<typeof seed>, assetId: string, at?: number) {
    const root = createComment(db, base.alex.actor, { assetId, body: "Rust lighter" });
    resolveComment(db, base.botActor, root.id, { version: 1 });
    if (at !== undefined) setTime("comments", "resolved_at", root.id, at);
  }

  /** Alex has something to judge in every project: a fix reported by the agent per asset. */
  function seedFixes() {
    const base = seed();
    const other = createProject(db, { name: "Another" });
    const buoy = asset(other.id, "Buoy", base.bot.id);
    reportFix(base, base.anchor.id);
    reportFix(base, buoy.id);
    return { ...base, other, buoy };
  }

  test("archived assets and projects do not appear", () => {
    const { alex, other, anchor, buoy } = seedFixes();
    expect(
      me(alex.id)
        .items.map((e) => e.ref)
        .sort(),
    ).toEqual(["another/buoy", "moonbase/anchor"]);
    setAssetArchived(db, anchor.id, true);
    expect(me(alex.id).items.map((e) => e.ref)).toEqual(["another/buoy"]);
    setProjectArchived(db, other.id, true);
    expect(me(alex.id).items).toEqual([]);
    setProjectArchived(db, other.id, false);
    setAssetArchived(db, buoy.id, true);
    expect(me(alex.id).items).toEqual([]);
    setAssetArchived(db, anchor.id, false);
    setAssetArchived(db, buoy.id, false);
    expect(me(alex.id).items).toHaveLength(2);
  });

  test("archived sets, threads and rejections do not appear", () => {
    const { alex, set, ids, anchor } = seedSet(2);
    createComment(db, alex.actor, { assetId: anchor.id, body: "Rust lighter" });
    setVersionStatus(db, alex.actor, anchor.id, 1, { status: "rejected" });
    createComment(db, alex.actor, { assetId: set.id, version: 1, body: "This one" });
    expect(ids).toHaveLength(2);
    expect(me(alex.id).items.map((e) => e.assetId)).toEqual([set.id]);
    expect(
      agents(alex.id)
        .items.map((e) => e.assetId)
        .sort(),
    ).toEqual([anchor.id, set.id].sort());
    setAssetArchived(db, set.id, true);
    setAssetArchived(db, anchor.id, true);
    expect(me(alex.id).items).toEqual([]);
    expect(agents(alex.id).items).toEqual([]);
  });

  test("project filter and allowed projects; a foreign or unknown project is unknown", () => {
    const { project, other, alex, anchor, buoy } = seedFixes();
    expect(me(alex.id, { project: "another" }).items.map((e) => e.ref)).toEqual(["another/buoy"]);
    expect(me(alex.id, { project: project.id }).items.map((e) => e.ref)).toEqual([
      "moonbase/anchor",
    ]);
    expect(me(alex.id, { projectIds: [other.id] }).items.map((e) => e.ref)).toEqual([
      "another/buoy",
    ]);
    expect(me(alex.id, { projectIds: [] }).items).toEqual([]);
    expect(() => me(alex.id, { project: "another", projectIds: [project.id] })).toThrow(
      expect.objectContaining({ code: "not_found", message: "Project not found" }),
    );
    expect(() => me(alex.id, { project: "does-not-exist" })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    // The restriction also applies to "Waiting for agents".
    createComment(db, alex.actor, { assetId: anchor.id, body: "Anchor lighter" });
    createComment(db, alex.actor, { assetId: buoy.id, body: "Buoy lighter" });
    expect(agents(alex.id, { projectIds: [other.id] }).items.map((e) => e.ref)).toEqual([
      "another/buoy",
    ]);
    expect(agents(alex.id, { project: "moonbase" }).items.map((e) => e.ref)).toEqual([
      "moonbase/anchor",
    ]);
  });

  test("latest change first; at the same time the asset ID decides, the larger first", () => {
    const base = seed();
    const { project, bot, alex } = base;
    const a = asset(project.id, "A", bot.id);
    const b = asset(project.id, "B", bot.id);
    const c = asset(project.id, "C", bot.id);
    reportFix(base, a.id, 3000);
    reportFix(base, b.id, 1000);
    reportFix(base, c.id, 3000);
    const refs = me(alex.id).items.map((e) => e.name);
    expect(refs).toEqual(c.id > a.id ? ["C", "A", "B"] : ["A", "C", "B"]);
  });

  test("the cursor separates entries with the same time by asset ID: none missing, none twice", () => {
    const base = seed();
    const { project, bot, alex } = base;
    for (let i = 0; i < 5; i++) {
      const a = asset(project.id, `Asset ${i}`, bot.id);
      reportFix(base, a.id, 1000);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = me(alex.id, { limit: 2, cursor });
      seen.push(...page.items.map((e) => e.assetId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual([...seen].sort().reverse());
  });

  test("the cursor pages without duplicates and gaps; invalid cursors and limit bounds", () => {
    const base = seed();
    const { project, bot, alex } = base;
    const created = Array.from({ length: 7 }, (_, i) => {
      const a = asset(project.id, `Asset ${i}`, bot.id);
      // Same time for assets 2 and 3: the ID decides.
      reportFix(base, a.id, 1000 + (i === 3 ? 2 : i) * 10);
      return a;
    });
    const all = me(alex.id, { limit: 100 }).items.map((e) => e.assetId);
    expect(all).toHaveLength(7);

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = me(alex.id, { limit: 3, cursor });
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items.map((e) => e.assetId));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(all);
    expect(new Set(seen).size).toBe(created.length);

    for (const bad of [
      "broken",
      Buffer.from("[1]").toString("base64url"),
      Buffer.from('["x","y"]').toString("base64url"),
      Buffer.from("[1,2]").toString("base64url"),
    ]) {
      expect(() => me(alex.id, { cursor: bad }), bad).toThrow(
        expect.objectContaining({ code: "invalid", message: "Invalid cursor" }),
      );
    }
    expect(me(alex.id, { limit: 0 }).items).toHaveLength(1);
    expect(me(alex.id, { limit: 100_000 }).items).toHaveLength(7);
  });

  test("inboxCounts counts the entries of both sides, with project restriction", () => {
    // To judge: Anchor and the set (2); on the Buoy Alex commented on the current version again, it is with the agent,
    // as is the rejected Cabin (agents: 2).
    const { project, other, alex, bot } = seedFixes();
    const set = createCandidateSet(db, { project: project.id, name: "Anchor-Run" });
    addCandidates(db, set.id, [{ files }, { files }], bot.id);
    const buoy = me(alex.id, { project: "another" }).items[0];
    createComment(db, alex.actor, { assetId: buoy?.assetId ?? "", body: "Buoy lighter" });
    const cabin = asset(project.id, "Cabin", bot.id);
    setVersionStatus(db, alex.actor, cabin.id, 1, { status: "rejected" });

    const counts = inboxCounts(db, { userId: alex.id });
    expect(counts).toEqual({
      me: me(alex.id, { limit: 200 }).items.length,
      agents: agents(alex.id, { limit: 200 }).items.length,
    });
    expect(counts.me).toBe(2);
    expect(counts.agents).toBe(2);
    expect(inboxCounts(db, { userId: alex.id, projectIds: [other.id] })).toEqual({
      me: 0,
      agents: 1,
    });
    expect(inboxCounts(db, { userId: alex.id, projectIds: [] })).toEqual({
      me: 0,
      agents: 0,
    });
    expect(inboxCounts(db, { userId: alex.id, projectIds: [project.id] })).toEqual({
      me: 2,
      agents: 1,
    });
  });
});

describe("Load (N-3)", () => {
  test("100,000 versions, 10,000 comments, 50 candidate sets: inbox and counters under 300 ms", {
    timeout: 120_000,
  }, () => {
    const raw = db.$client;
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const alex = addHuman(db, "alex");
    const anna = addHuman(db, "anna");
    const now = Date.now();
    // What the seed creates, it counts: the number per reason, and per view the assets that have something to report.
    const expected = {
      candidates: 0,
      fix_reported: 0,
      mentioned: 0,
      open_thread: 0,
      rejected: 0,
      outcome: 0,
    };
    const waiting = { me: new Set<string>(), agents: new Set<string>() };
    const count = (side: "me" | "agents", reason: keyof typeof expected, assetId: string) => {
      expected[reason]++;
      waiting[side].add(assetId);
    };
    raw.transaction(() => {
      const project = createProject(db, { name: "Last" });
      const insAsset = raw.prepare(
        "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, kind, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'image', 1, ?, ?, ?)",
      );
      const insVersion = raw.prepare(
        "INSERT INTO versions (id, asset_id, number, note, status, metadata, provenance, created_by, created_at) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?)",
      );
      const setCurrent = raw.prepare("UPDATE assets SET current_version_id = ? WHERE id = ?");
      const insComment = raw.prepare(
        "INSERT INTO comments (id, asset_id, version_id, parent_id, author_id, body, state, resolved_by, resolved_at, resolved_in_version_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      const insMention = raw.prepare(
        "INSERT INTO comment_mentions (comment_id, user_id) VALUES (?, ?)",
      );
      const insChange = raw.prepare(
        "INSERT INTO status_changes (id, version_id, asset_id, from_status, to_status, reason, actor_id, created_at) VALUES (?, ?, ?, 'draft', ?, NULL, ?, ?)",
      );
      const metadata = JSON.stringify({
        auto: {
          generator: { tool: "comfyui", prompt: "rusty anchor" },
          raw: { prompt: "x".repeat(200) },
        },
      });
      // 24,500 assets with 4 versions each, every seventh by Anna, the others by the agent. The current version is in
      // review (every tenth asset; that alone brings it into no inbox, ADR 0021), rejected by Alex (every tenth),
      // approved or draft; plus noise: for every fourth asset the long outdated version 1 is still on `review`.
      for (let i = 0; i < 24_500; i++) {
        const id = `a${String(i).padStart(6, "0")}`;
        const at = now - i * 1000;
        insAsset.run(id, project.id, id, `Asset ${i}`, "asset", at, at);
        const byAgent = i % 7 !== 0;
        const creator = byAgent ? bot.id : anna.id;
        const status =
          i % 20 === 5 || i % 20 === 0
            ? "review"
            : i % 10 === 3
              ? "rejected"
              : i % 20 === 8
                ? "approved"
                : "draft";
        for (let n = 1; n <= 4; n++) {
          const own = n === 4 ? status : n === 1 && i % 4 === 0 ? "review" : "draft";
          insVersion.run(`${id}v${n}`, id, n, own, metadata, "{}", creator, at);
        }
        setCurrent.run(`${id}v4`, id);
        if (status === "review") insChange.run(`${id}s`, `${id}v4`, id, "review", creator, at);
        if (status === "rejected") {
          insChange.run(`${id}s`, `${id}v4`, id, "rejected", alex.id, at);
          if (byAgent) count("agents", "rejected", id);
        }
        // Every fifth asset has a thread of a comment and a reply by the agent; every second is open, a resolved one by
        // the agent in the current version. Every seventh thread is Anna's and mentions Alex; all others are Alex's. For
        // every fourth resolved thread of Alex, Alex commented on the current version again afterwards (instead of the
        // reply an own open root thread): the ball is in the agent's court again.
        if (i % 5 === 0) {
          const mention = i % 35 === 0;
          const open = i % 10 === 0;
          const again = !open && !mention && i % 40 === 15;
          const author = mention ? anna.id : alex.id;
          insComment.run(
            `${id}c1`,
            id,
            `${id}v4`,
            null,
            author,
            "lighter please",
            open ? "open" : "resolved",
            open ? null : bot.id,
            open ? null : at + 1,
            open ? null : `${id}v4`,
            at,
          );
          insComment.run(
            `${id}c2`,
            id,
            `${id}v4`,
            again ? null : `${id}c1`,
            again ? alex.id : bot.id,
            again ? "even lighter" : "ok",
            again ? "open" : null,
            null,
            null,
            null,
            at + 2,
          );
          if (mention) {
            insMention.run(`${id}c1`, alex.id);
            if (open) count("me", "mentioned", id);
          } else if ((open || again) && byAgent) {
            count("agents", "open_thread", id);
          } else if (!open && !again && status !== "approved" && status !== "rejected") {
            count("me", "fix_reported", id);
          }
        }
      }
      const insCandidate = raw.prepare(
        "INSERT INTO candidates (version_id, promoted_version_id, promoted_at) VALUES (?, ?, ?)",
      );
      const decide = raw.prepare(
        "UPDATE assets SET set_outcome = 'none', set_outcome_reasons = '[\"style\"]', set_outcome_note = 'more like #4', set_outcome_by = ?, set_outcome_at = ? WHERE id = ?",
      );
      const pick = raw.prepare(
        "UPDATE assets SET set_outcome = 'picked', set_outcome_reasons = '[]', set_outcome_note = '', set_outcome_by = ?, set_outcome_at = ? WHERE id = ?",
      );
      const favorite = raw.prepare("UPDATE assets SET set_favorite_id = ? WHERE id = ?");
      const insFollowUp = raw.prepare(
        "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, kind, shared_provenance, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'image', 1, 'candidate_set', ?, ?, ?)",
      );
      // 50 sets with 40 candidates of the agent each (2,000 versions); Alex took one in ten sets (`picked`, ADR 0020;
      // the candidate is kept here, which does not count). Per set two threads of Alex on candidates, one open. In 20
      // sets Alex decided "None fits", in ten of them the agent already created a follow-up set. Of the 20 undecided
      // ones the agent set a favorite in ten (ADR 0021).
      for (let i = 0; i < 50; i++) {
        const id = `s${String(i).padStart(6, "0")}`;
        insAsset.run(id, project.id, id, `Run ${i}`, "candidate_set", now - i * 1000, now);
        for (let n = 1; n <= 40; n++) {
          insVersion.run(`${id}v${n}`, id, n, "draft", metadata, "{}", bot.id, now - i * 1000);
          const promoted = i < 10 && n === 1;
          insCandidate.run(
            `${id}v${n}`,
            promoted ? `a${String(i + 1).padStart(6, "0")}v1` : null,
            promoted ? now - i * 1000 : null,
          );
        }
        setCurrent.run(`${id}v40`, id);
        if (i < 10) pick.run(alex.id, now - 500, id);
        if (i >= 10 && i < 30) {
          decide.run(alex.id, now - 500, id);
          if (i < 20) {
            const provenance = JSON.stringify({
              derivedFrom: [{ ref: `last/${id}`, number: 1, set: id }],
            });
            insFollowUp.run(`f${id}`, project.id, `f${id}`, `Follow-up ${i}`, provenance, now, now);
          } else {
            count("agents", "outcome", id);
          }
        } else if (i >= 40) {
          // A set with a favorite waits for nobody: the favorite counts until a human decides otherwise.
          favorite.run(`${id}v3`, id);
        } else if (i >= 10) {
          // A decided set no longer waits for Alex's verdict, one without a favorite does.
          count("me", "candidates", id);
        }
        for (const n of [5, 25]) {
          const open = n === 5;
          insComment.run(
            `${id}c${n}`,
            id,
            `${id}v${n}`,
            null,
            alex.id,
            "seed fits",
            open ? "open" : "resolved",
            open ? null : bot.id,
            open ? null : now,
            open ? null : `${id}v${n}`,
            now,
          );
          insComment.run(
            `${id}r${n}`,
            id,
            `${id}v${n}`,
            `${id}c${n}`,
            bot.id,
            "ok",
            null,
            null,
            null,
            null,
            now,
          );
        }
        count("agents", "open_thread", id);
      }
    })();
    expect(raw.prepare("SELECT count(*) AS n FROM versions").get()).toEqual({ n: 100_000 });
    expect(raw.prepare("SELECT count(*) AS n FROM comments").get()).toEqual({ n: 10_000 });
    expect(
      raw
        .prepare(
          "SELECT count(*) AS n FROM versions v JOIN assets a ON a.id = v.asset_id WHERE a.kind = 'candidate_set'",
        )
        .get(),
    ).toEqual({ n: 2_000 });

    // What is measured is the capability, not scheduling luck: after the warm-up three runs, the fastest counts.
    // Otherwise the limit breaks as soon as other test files occupy the cores in parallel (16 workers run here).
    const timed = <T>(run: () => T) => {
      run(); // warm-up (statements, page cache)
      let ms = Number.POSITIVE_INFINITY;
      let result = run();
      for (let i = 0; i < 3; i++) {
        const start = performance.now();
        result = run();
        ms = Math.min(ms, performance.now() - start);
      }
      return { ms, result };
    };
    const list = (filter: InboxFilter) => () => inbox(db, filter);
    const first = timed(list({ userId: alex.id, side: "me" }));
    const cases = {
      ich: first,
      ichSeite2: timed(list({ userId: alex.id, side: "me", cursor: first.result.nextCursor })),
      ichHundert: timed(list({ userId: alex.id, side: "me", limit: 100 })),
      ichProjekt: timed(list({ userId: alex.id, side: "me", project: "last" })),
      agenten: timed(list({ userId: alex.id, side: "agents" })),
      agentenProjekt: timed(list({ userId: alex.id, side: "agents", project: "last" })),
      zaehler: timed(() => inboxCounts(db, { userId: alex.id })),
      zaehlerBeschraenkt: timed(() =>
        inboxCounts(db, {
          userId: alex.id,
          projectIds: [first.result.items[0]?.projectId ?? ""],
        }),
      ),
      // The agent as caller: sets without a favorite wait for it too.
      agentSelbst: timed(list({ userId: bot.id, side: "me" })),
    };

    // The counters are as long as the lists, and both match what the seed created.
    const all = (side: InboxSide) => {
      const items: Inbox["items"] = [];
      let cursor: string | undefined;
      do {
        const page = inbox(db, { userId: alex.id, side, cursor, limit: 200 });
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    };
    const [meAll, agentsAll] = [all("me"), all("agents")];
    expect(cases.zaehler.result).toEqual({
      me: meAll.length,
      agents: agentsAll.length,
    });
    expect(meAll).toHaveLength(waiting.me.size);
    expect(agentsAll).toHaveLength(waiting.agents.size);
    expect(new Set(meAll.map((e) => e.assetId))).toEqual(waiting.me);
    expect(new Set(agentsAll.map((e) => e.assetId))).toEqual(waiting.agents);
    const withReason = (items: Inbox["items"], reason: string) =>
      items.filter((e) => e.reasons.includes(reason as never)).length;
    expect(withReason(meAll, "candidates")).toBe(expected.candidates);
    expect(expected.candidates).toBe(10);
    expect(withReason(meAll, "fix_reported")).toBe(expected.fix_reported);
    expect(withReason(meAll, "mentioned")).toBe(expected.mentioned);
    expect(withReason(agentsAll, "open_thread")).toBe(expected.open_thread);
    expect(withReason(agentsAll, "rejected")).toBe(expected.rejected);
    expect(withReason(agentsAll, "outcome")).toBe(expected.outcome);
    expect(expected.outcome).toBe(10);
    // Sorted: latest change first.
    const times = meAll.map((e) => e.changedAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));

    expect(cases.ich.result.items).toHaveLength(50);
    expect(cases.ichHundert.result.items).toHaveLength(100);
    expect(cases.agentSelbst.result.items.length).toBeGreaterThan(0);
    for (const [name, { ms }] of Object.entries(cases)) {
      expect(ms, `${name}: ${ms.toFixed(1)} ms`).toBeLessThan(300);
    }
    console.info(
      `Eingang N-3: ${Object.entries(cases)
        .map(([name, { ms }]) => `${name} ${ms.toFixed(0)} ms`)
        .join(", ")}; me ${meAll.length}, agents ${agentsAll.length}`,
    );
  });
});
