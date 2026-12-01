import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman, addMember } from "../../test/humans.ts";
import { FEEDBACK_PICKED_WINDOW_MS } from "../index.ts";
import {
  addCandidates,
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
  type FeedbackFilter,
  makeVersionCurrent,
  type OpenFeedback,
  openDb,
  openFeedback,
  promoteCandidates,
  registerBlob,
  reopenComment,
  resolveComment,
  setAssetArchived,
  setProjectArchived,
  setVersionStatus,
  updateComment,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-feedback-")), "data"));
});

const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];

/** Project Moonbase with the agent `comfy-bot`, the humans Anna and Ben; the agent uploaded the asset "Anchor". */
function seed() {
  const project = createProject(db, { name: "Moonbase" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const botActor = { userId: bot.id, mayModerate: false } satisfies CommentActor;
  // Both take part as editors: mentions only work for participants (ADR 0016).
  const anna = addHuman(db, "anna");
  const ben = addHuman(db, "ben");
  addMember(db, project.id, anna, "editor");
  addMember(db, project.id, ben, "editor");
  const anchor = createAsset(db, { project: project.id, name: "Anchor" });
  createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
  return { project, bot, botActor, anna, ben, anchor };
}

/** Asset with one version by `createdBy` (without: admin token). */
function asset(project: string, name: string, createdBy?: string) {
  const created = createAsset(db, { project, name });
  createVersion(db, { assetId: created.id, files, createdBy });
  return created;
}

/**
 * Open feedback; without `now` one millisecond after now: a poll reports only what changed before its time, and the
 * tests poll right after writing.
 */
const feedback = (userId: string, filter: Omit<FeedbackFilter, "userId"> = {}) =>
  openFeedback(db, { userId, now: new Date(Date.now() + 1), ...filter });

/** Short form: per group the reference and its points (`t:` thread with first comment, `r:` rejection, `d:` decision). */
const summary = (result: OpenFeedback) =>
  result.items.map((g) => [
    g.ref,
    ...g.threads.map((t) => `t:${t.comments[0]?.body}`),
    ...(g.rejection ? [`r:${g.rejection.reason}`] : []),
    ...(g.decision ? [`d:${g.decision.kind}`] : []),
  ]);

/** Sets timestamps of a table via SQL, to check orders and `since` exactly. */
const setTime = (table: string, column: string, id: string, at: number, key = "id") =>
  db.$client.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`).run(at, id);

describe("Sources", () => {
  test("(a) thread on an own version: with author, replies and version", () => {
    const { bot, anna, ben, anchor } = seed();
    const root = createComment(db, anna.actor, { assetId: anchor.id, body: "Rust **lighter**" });
    createComment(db, ben.actor, { assetId: anchor.id, parentId: root.id, body: "I agree" });

    const { items, nextCursor } = feedback(bot.id);
    expect(nextCursor).toBeUndefined();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "asset",
      assetId: anchor.id,
      ref: "moonbase/anchor",
      name: "Anchor",
      currentVersion: 1,
      status: "draft",
      rejection: null,
      decision: null,
    });
    const [thread] = items[0]?.threads ?? [];
    expect(thread).toMatchObject({ id: root.id, version: 1, reasons: ["own_version"] });
    expect(thread?.comments.map((c) => [c.author?.handle, c.body])).toEqual([
      ["anna", "Rust **lighter**"],
      ["ben", "I agree"],
    ]);
    // Others' versions and resolved threads do not belong to it.
    expect(feedback(anna.id).items).toEqual([]);
    resolveComment(db, anna.actor, root.id);
    expect(feedback(bot.id).items).toEqual([]);
  });

  test("(a) an own root comment counts only with someone else's reply", () => {
    const { bot, botActor, anna, anchor } = seed();
    const note = createComment(db, botActor, { assetId: anchor.id, body: "Seed 7 probiert" });
    createComment(db, botActor, { assetId: anchor.id, parentId: note.id, body: "Addendum" });
    expect(feedback(bot.id).items).toEqual([]);

    const reply = createComment(db, anna.actor, {
      assetId: anchor.id,
      parentId: note.id,
      body: "Please seed 8",
    });
    const [thread] = feedback(bot.id).items[0]?.threads ?? [];
    expect(thread?.comments.map((c) => c.body)).toEqual([
      "Seed 7 probiert",
      "Addendum",
      "Please seed 8",
    ]);
    // Only Anna's reply is new; that the agent edits its note afterwards is no news for it.
    setTime("comments", "created_at", reply.id, 2000);
    setTime("comments", "edited_at", note.id, 4000);
    expect(feedback(bot.id).items[0]?.threads[0]?.changedAt.getTime()).toBe(2000);
    expect(feedback(bot.id, { since: new Date(3000) }).items).toEqual([]);
    // The admin token (without author) is "someone else" too.
    const other = createComment(db, botActor, { assetId: anchor.id, body: "Second note" });
    createComment(
      db,
      { userId: null, mayModerate: true },
      { assetId: anchor.id, parentId: other.id, body: "ok" },
    );
    expect(feedback(bot.id).items[0]?.threads).toHaveLength(2);
  });

  test("(b) @mention on someone else's asset, in the root or a reply; the thread's state counts", () => {
    const { project, bot, botActor, anna, ben } = seed();
    const cabin = asset(project.id, "Cabin", anna.id);
    const buoy = asset(project.id, "Buoy", ben.id);
    const inRoot = createComment(db, anna.actor, {
      assetId: cabin.id,
      body: "@comfy-bot please render again",
    });
    const root = createComment(db, ben.actor, { assetId: buoy.id, body: "Too large" });
    createComment(db, anna.actor, {
      assetId: buoy.id,
      parentId: root.id,
      body: "Can @Comfy-Bot do this?",
    });
    // Mentioning oneself is not feedback.
    createComment(db, botActor, { assetId: buoy.id, body: "Note for @comfy-bot" });

    const result = feedback(bot.id);
    expect(summary(result)).toEqual([
      ["moonbase/cabin", "t:@comfy-bot please render again"],
      ["moonbase/buoy", "t:Too large"],
    ]);
    expect(result.items.flatMap((g) => g.threads.map((t) => t.reasons))).toEqual([
      ["mentioned"],
      ["mentioned"],
    ]);

    resolveComment(db, ben.actor, root.id);
    expect(summary(feedback(bot.id))).toEqual([
      ["moonbase/cabin", "t:@comfy-bot please render again"],
    ]);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    expect(feedback(bot.id).items).toHaveLength(2);
    // If the mention is edited out, the thread drops out.
    updateComment(db, anna.actor, inRoot.id, "Please render again");
    expect(summary(feedback(bot.id))).toEqual([["moonbase/buoy", "t:Too large"]]);
  });

  test("mention for humans: open feedback applies to every user", () => {
    const { bot, botActor, anna, anchor } = seed();
    createComment(db, botActor, { assetId: anchor.id, body: "@anna is this fine?" });
    expect(summary(feedback(anna.id))).toEqual([["moonbase/anchor", "t:@anna is this fine?"]]);
    expect(feedback(bot.id).items).toEqual([]);
  });

  test("a thread from two sources comes once, with both reasons", () => {
    const { bot, anna, anchor } = seed();
    const root = createComment(db, anna.actor, { assetId: anchor.id, body: "Rust" });
    createComment(db, anna.actor, {
      assetId: anchor.id,
      parentId: root.id,
      body: "@comfy-bot do you see this?",
    });
    createComment(db, anna.actor, {
      assetId: anchor.id,
      parentId: root.id,
      body: "@comfy-bot hallo?",
    });

    const [group, ...rest] = feedback(bot.id).items;
    expect(rest).toEqual([]);
    expect(group?.threads).toHaveLength(1);
    expect(group?.threads[0]?.reasons).toEqual(["own_version", "mentioned"]);
    expect(group?.threads[0]?.comments).toHaveLength(3);
  });

  test("(c) open rejection of an own version with reason; a new version resolves it", () => {
    const { bot, anna, anchor, project } = seed();
    setVersionStatus(db, anna.actor, anchor.id, 1, { status: "rejected", reason: "Zu dunkel" });
    const fremd = asset(project.id, "Foreign", anna.id);
    setVersionStatus(db, anna.actor, fremd.id, 1, { status: "rejected", reason: "Not by you" });

    const [group] = feedback(bot.id).items;
    expect(summary(feedback(bot.id))).toEqual([["moonbase/anchor", "r:Zu dunkel"]]);
    expect(group).toMatchObject({ status: "rejected", currentVersion: 1, threads: [] });
    expect(group?.rejection).toMatchObject({
      version: 1,
      reason: "Zu dunkel",
      rejectedBy: { handle: "anna" },
    });

    createVersion(db, { assetId: anchor.id, files, createdBy: bot.id });
    expect(feedback(bot.id).items).toEqual([]);
    // Made current again, the rejection is open again.
    makeVersionCurrent(db, anchor.id, 1);
    expect(summary(feedback(bot.id))).toEqual([["moonbase/anchor", "r:Zu dunkel"]]);
  });

  test("comments on candidates and on kept versions (the creator stays the agent)", () => {
    const { project, bot, anna } = seed();
    registerBlob(db, { sha256: "b".repeat(64), size: 1, mime: "image/png" });
    const set = createCandidateSet(db, { project: project.id, name: "Anchor-Run" });
    const [, second] = addCandidates(
      db,
      set.id,
      [1, 2].map(() => ({
        files: [{ path: "b.png", sha256: "b".repeat(64), role: "main" as const }],
      })),
      bot.id,
    );
    createComment(db, anna.actor, { assetId: set.id, version: 2, body: "The rust is too orange" });
    const { asset: promoted } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [second?.id ?? ""],
      target: { kind: "new-asset", name: "Anchor final" },
    });
    createComment(db, anna.actor, { assetId: promoted.id, body: "A bit sharper" });

    const { items } = feedback(bot.id);
    const setGroup = items.find((g) => g.assetId === set.id);
    expect(setGroup).toMatchObject({ kind: "candidate_set", currentVersion: null, status: null });
    expect(setGroup?.threads.map((t) => [t.version, t.comments[0]?.body])).toEqual([
      [2, "The rust is too orange"],
    ]);
    expect(items.find((g) => g.assetId === promoted.id)?.threads[0]?.reasons).toEqual([
      "own_version",
    ]);
  });
});

describe("Own reopening", () => {
  test("does not count as a change for the actor; by someone else or without author it does", () => {
    const { bot, botActor, anna, ben, anchor } = seed();
    const root = createComment(db, anna.actor, { assetId: anchor.id, body: "Rust lighter" });
    const t0 = 1_000_000;
    setTime("comments", "created_at", root.id, t0 - 5);
    const since = feedback(bot.id, { now: new Date(t0) }).nextSince;
    const changed = () => feedback(bot.id, { since }).items.map((g) => g.ref);
    const reopenBy = (actor: CommentActor) => {
      resolveComment(db, anna.actor, root.id);
      reopenComment(db, actor, root.id);
    };

    // The agent reopens itself: no news for it, without `since` the old change time stays.
    reopenBy(botActor);
    expect(changed()).toEqual([]);
    expect(feedback(bot.id).items[0]?.threads[0]?.changedAt.getTime()).toBe(t0 - 5);

    // Ben reopens: a change for the agent.
    reopenBy(ben.actor);
    expect(changed()).toEqual(["moonbase/anchor"]);

    // Older rows without author count as before.
    reopenBy(botActor);
    expect(changed()).toEqual([]);
    db.$client.prepare("UPDATE comments SET reopened_by = NULL WHERE id = ?").run(root.id);
    expect(changed()).toEqual(["moonbase/anchor"]);
  });
});

describe('Decision "None fits" (ADR 0020)', () => {
  /** The set "Anchor-Run" with three candidates of the agent. */
  function seedSet() {
    const base = seed();
    const set = createCandidateSet(db, { project: base.project.id, name: "Anchor-Run" });
    const created = addCandidates(db, set.id, [{ files }, { files }, { files }], base.bot.id);
    return { ...base, set, id: (n: number) => created[n - 1]?.id ?? "" };
  }

  /** A follow-up set that starts from candidate `number` of set `from`. */
  const followUp = (from: CandidateSet, name: string, number = 1) =>
    createCandidateSet(db, {
      project: from.projectId,
      name,
      provenance: { derivedFrom: [{ ref: `${from.projectSlug}/${from.slug}`, number }] },
    });

  /** "None fits" by `userId` (without: admin token), with a note. */
  const none = (userId: string | null, set: CandidateSet, note = "") =>
    decideSet(db, { userId }, set.id, { kind: "none", note });

  /** Time of the decision and creation of a set, to check orders exactly. */
  const decidedAt = (set: CandidateSet, at: number) =>
    setTime("assets", "set_outcome_at", set.id, at);
  const createdAt = (set: CandidateSet, at: number) => setTime("assets", "created_at", set.id, at);

  test("the agent sees reasons, note, author and time in the set's group, without marks or outcome", () => {
    const { bot, anna, set } = seedSet();
    expect(feedback(bot.id).items).toEqual([]);

    decideSet(db, anna.actor, set.id, {
      kind: "none",
      reasons: ["style", "prompt"],
      note: "All too colorful; the prompt was misleading",
    });
    const result = feedback(bot.id);
    expect(result.items).toHaveLength(1);
    const [group] = result.items;
    expect(group).toMatchObject({
      kind: "candidate_set",
      assetId: set.id,
      ref: "moonbase/anchor-run",
      name: "Anchor-Run",
      currentVersion: null,
      status: null,
      threads: [],
      rejection: null,
      decision: {
        kind: "none",
        pick: null,
        favorite: null,
        reasons: ["style", "prompt"],
        note: "All too colorful; the prompt was misleading",
        by: { handle: "anna", kind: "human" },
        at: expect.any(Date),
      },
    });
    // Marks and the outcome of a run no longer exist.
    expect(group).not.toHaveProperty("marks");
    expect(group).not.toHaveProperty("outcome");
    // The group is as old as its oldest point: the decision.
    expect(group?.oldestAt).toEqual(group?.decision?.at);
  });

  test("sets and assets without a decision carry `decision: null`, even if they are included because of a thread", () => {
    const { bot, anna, set, anchor } = seedSet();
    createComment(db, anna.actor, { assetId: set.id, version: 2, body: "Seed fits" });
    createComment(db, anna.actor, { assetId: anchor.id, body: "Rust lighter" });
    expect(Object.fromEntries(feedback(bot.id).items.map((g) => [g.ref, g.decision]))).toEqual({
      "moonbase/anchor-run": null,
      "moonbase/anchor": null,
    });
  });

  test("keeping is not feedback: neither for the agent nor for whoever keeps", () => {
    const { bot, anna, set, id } = seedSet();
    promoteCandidates(db, { userId: anna.id }, set.id, {
      ids: [id(2)],
      target: { kind: "new-asset", name: "Anchor 2" },
    });
    promoteCandidates(db, { userId: null }, set.id, {
      ids: [id(3)],
      target: { kind: "new-asset", name: "Anchor 3" },
    });
    expect(feedback(bot.id).items).toEqual([]);
    expect(feedback(bot.id, { since: new Date(0) }).items).toEqual([]);
    expect(feedback(anna.id).items).toEqual([]);
  });

  test("a follow-up set with derivedFrom created after the decision ends the point", () => {
    const { bot, anna, set } = seedSet();
    none(anna.id, set, "more like #2");
    decidedAt(set, 5_000);
    expect(feedback(bot.id).items).toHaveLength(1);

    createdAt(followUp(set, "Anchor-Run 2", 2), 6_000);
    expect(feedback(bot.id).items).toEqual([]);
  });

  test("a follow-up set from before, a set without a reference and a reference to another set do not end it", () => {
    const { project, bot, anna, set } = seedSet();
    const other = createCandidateSet(db, { project: project.id, name: "Other Run" });
    addCandidates(db, other.id, [{ files }], bot.id);
    createdAt(followUp(set, "Before"), 4_000);
    createdAt(createCandidateSet(db, { project: project.id, name: "Without Reference" }), 6_000);
    createdAt(followUp(other, "From Another"), 6_000);
    none(anna.id, set);
    decidedAt(set, 5_000);

    expect(feedback(bot.id).items.map((g) => g.ref)).toEqual(["moonbase/anchor-run"]);
  });

  test("a new decision replaces the old one: `picked` does not stay open, only in the window", () => {
    const { bot, anna, set } = seedSet();
    none(anna.id, set, "one");
    decidedAt(set, 5_000);
    const late = new Date(5_000 + FEEDBACK_PICKED_WINDOW_MS + 1);
    expect(feedback(bot.id, { now: late }).items[0]?.decision).toMatchObject({ kind: "none" });

    decideSet(db, anna.actor, set.id, { kind: "picked", number: 2, makeCurrent: true });
    decidedAt(set, 5_000);
    expect(feedback(bot.id, { now: new Date(6_000) }).items[0]?.decision).toMatchObject({
      kind: "picked",
      pick: { number: 2, ref: "moonbase/anchor-run-2", version: 1 },
    });
    // At the edge of the window (seven days without `since`) it still counts, afterwards not.
    const edge = new Date(5_000 + FEEDBACK_PICKED_WINDOW_MS);
    expect(feedback(bot.id, { now: edge }).items.map((g) => g.ref)).toEqual([
      "moonbase/anchor-run",
    ]);
    expect(feedback(bot.id, { now: late }).items.map((g) => g.ref)).not.toContain(
      "moonbase/anchor-run",
    );
  });

  test("whoever decides again after the follow-up set reopens the point, with the new decision", () => {
    const { bot, anna, set } = seedSet();
    none(anna.id, set, "first");
    decidedAt(set, 5_000);
    createdAt(followUp(set, "Anchor-Run 2"), 6_000);
    expect(feedback(bot.id).items).toEqual([]);

    none(anna.id, set, "not after all");
    decidedAt(set, 7_000);
    expect(feedback(bot.id).items[0]?.decision).toMatchObject({
      kind: "none",
      note: "not after all",
    });
  });

  test("one's own decision is not feedback; the admin token's is", () => {
    const { bot, ben, set } = seedSet();
    // Ben has a candidate of his own in the set: his own decision reports nothing to him, but to the agent it does.
    addCandidates(db, set.id, [{ files }], ben.id);
    none(ben.id, set);
    expect(feedback(ben.id).items).toEqual([]);
    expect(feedback(bot.id).items).toHaveLength(1);
    none(null, set, "by the script");
    expect(feedback(ben.id).items[0]?.decision).toMatchObject({ by: null, note: "by the script" });
  });

  test("only whoever created candidates in the set gets the decision", () => {
    const { bot, anna, ben, set } = seedSet();
    const helper = createAgent(db, { handle: "helper", name: "Helper" });
    addCandidates(db, set.id, [{ files }], helper.id);
    none(anna.id, set);

    expect(feedback(bot.id).items).toHaveLength(1);
    expect(feedback(helper.id).items).toHaveLength(1);
    expect(feedback(ben.id).items).toEqual([]);
    expect(feedback(anna.id).items).toEqual([]);
  });

  test("archived sets and projects do not appear; the project restriction applies", () => {
    const { project, bot, anna, set } = seedSet();
    none(anna.id, set);
    expect(feedback(bot.id, { projectIds: [project.id] }).items).toHaveLength(1);
    expect(feedback(bot.id, { projectIds: [] }).items).toEqual([]);
    expect(feedback(bot.id, { projectIds: ["another"] }).items).toEqual([]);

    setAssetArchived(db, set.id, true);
    expect(feedback(bot.id).items).toEqual([]);
    setAssetArchived(db, set.id, false);
    setProjectArchived(db, project.id, true);
    expect(feedback(bot.id).items).toEqual([]);
  });

  test("since and nextSince: the decision comes in exactly one poll; from the poll time only in the next", () => {
    const { bot, anna, set } = seedSet();
    none(anna.id, set);
    decidedAt(set, 5_000);

    // Without `since` everything open is there, however old.
    expect(feedback(bot.id).items).toHaveLength(1);
    // `since` includes its time, the poll time does not.
    expect(feedback(bot.id, { since: new Date(5_000) }).items).toHaveLength(1);
    expect(feedback(bot.id, { since: new Date(5_001) }).items).toEqual([]);
    expect(feedback(bot.id, { now: new Date(5_000) }).items).toEqual([]);
    expect(feedback(bot.id, { now: new Date(5_001) }).items).toHaveLength(1);
    // The decision is a change of the set: whoever already knows it gets nothing new with `since` afterwards.
    const first = feedback(bot.id);
    expect(feedback(bot.id, { since: first.nextSince }).items).toEqual([]);
  });

  test("chain over two steps: every decision stays open until its follow-up set is there", () => {
    const { bot, anna, set: first } = seedSet();
    none(anna.id, first, "Run 1");
    decidedAt(first, 5_000);
    const second = followUp(first, "Run 2");
    addCandidates(db, second.id, [{ files }], bot.id);
    createdAt(second, 6_000);
    expect(feedback(bot.id).items).toEqual([]);

    none(anna.id, second, "Run 2");
    decidedAt(second, 7_000);
    expect(feedback(bot.id).items.map((g) => [g.ref, g.decision?.note])).toEqual([
      ["moonbase/run-2", "Run 2"],
    ]);

    createdAt(followUp(second, "Run 3"), 8_000);
    expect(feedback(bot.id).items).toEqual([]);
    // Run 1 stays ended, even though Run 2 was continued only via Run 3.
    expect(feedback(bot.id, { since: new Date(0) }).items).toEqual([]);
  });

  test("groups sort by their oldest point: an old decision comes before a new thread", () => {
    const { bot, anna, set, anchor } = seedSet();
    none(anna.id, set);
    decidedAt(set, 1_000);
    const root = createComment(db, anna.actor, { assetId: anchor.id, body: "Rust lighter" });
    setTime("comments", "created_at", root.id, 2_000);

    expect(feedback(bot.id).items.map((g) => g.ref)).toEqual([
      "moonbase/anchor-run",
      "moonbase/anchor",
    ]);
  });
});

describe("since and nextSince", () => {
  test("threads and rejections only if others changed them since `since`", () => {
    const { project, bot, botActor, anna, anchor } = seed();
    const cabin = asset(project.id, "Cabin", bot.id);
    const root = createComment(db, anna.actor, { assetId: anchor.id, body: "Rust lighter" });
    setVersionStatus(db, anna.actor, cabin.id, 1, { status: "rejected", reason: "Angular" });
    // Fixed times far before now; what the functions stamp themselves (reopening) is safely after.
    const t0 = 1_000_000;
    setTime("comments", "created_at", root.id, t0 - 5);
    const rejectedAt = db.$client.prepare("UPDATE status_changes SET created_at = ?");
    rejectedAt.run(t0 - 5);

    const first = feedback(bot.id, { now: new Date(t0) });
    expect(first.nextSince.getTime()).toBe(t0);
    expect(summary(first)).toEqual([
      ["moonbase/anchor", "t:Rust lighter"],
      ["moonbase/cabin", "r:Angular"],
    ]);
    const since = first.nextSince;
    expect(feedback(bot.id, { since }).items).toEqual([]);

    // An own reply is no news, someone else's is.
    const own = createComment(db, botActor, {
      assetId: anchor.id,
      parentId: root.id,
      body: "Will do",
    });
    setTime("comments", "created_at", own.id, t0 + 1);
    expect(feedback(bot.id, { since }).items).toEqual([]);
    const reply = createComment(db, anna.actor, {
      assetId: anchor.id,
      parentId: root.id,
      body: "Thanks",
    });
    setTime("comments", "created_at", reply.id, t0 + 2);
    const [thread] = feedback(bot.id, { since }).items[0]?.threads ?? [];
    expect(thread?.changedAt.getTime()).toBe(t0 + 2);
    expect(thread?.createdAt.getTime()).toBe(t0 - 5);
    expect(thread?.comments.map((c) => c.body)).toEqual(["Rust lighter", "Will do", "Thanks"]);
    // `since` includes the time.
    expect(feedback(bot.id, { since: new Date(t0 + 2) }).items).toHaveLength(1);
    expect(feedback(bot.id, { since: new Date(t0 + 3) }).items).toEqual([]);

    // Editing and reopening count as a change, as does a later rejection.
    setTime("comments", "edited_at", root.id, t0 + 10);
    expect(feedback(bot.id, { since: new Date(t0 + 10) }).items).toHaveLength(1);
    const later = new Date(t0 + 11);
    expect(feedback(bot.id, { since: later }).items).toEqual([]);
    resolveComment(db, anna.actor, root.id);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    expect(feedback(bot.id, { since: later }).items.map((g) => g.ref)).toEqual(["moonbase/anchor"]);
    rejectedAt.run(t0 + 20);
    expect(feedback(bot.id, { since: later }).items.map((g) => g.ref)).toEqual([
      "moonbase/anchor",
      "moonbase/cabin",
    ]);
  });
});

describe("Selection, order and pages", () => {
  test("archived assets and projects do not appear", () => {
    const { bot, anna, anchor } = seed();
    const other = createProject(db, { name: "Another" });
    const buoy = asset(other.id, "Buoy", bot.id);
    createComment(db, anna.actor, { assetId: anchor.id, body: "A" });
    createComment(db, anna.actor, { assetId: buoy.id, body: "B" });
    setVersionStatus(db, anna.actor, buoy.id, 1, { status: "rejected" });
    const fremd = asset(other.id, "Foreign", anna.id);
    createComment(db, anna.actor, { assetId: fremd.id, body: "@comfy-bot C" });
    expect(feedback(bot.id).items.map((g) => g.ref)).toEqual([
      "moonbase/anchor",
      "another/buoy",
      "another/foreign",
    ]);

    setAssetArchived(db, anchor.id, true);
    setProjectArchived(db, other.id, true);
    expect(feedback(bot.id).items).toEqual([]);
    setProjectArchived(db, other.id, false);
    expect(feedback(bot.id).items.map((g) => g.ref)).toEqual(["another/buoy", "another/foreign"]);
    expect(feedback(bot.id).items[0]?.rejection).not.toBeNull();
  });

  test("project filter and allowed projects; a foreign project is unknown", () => {
    const { project, bot, anna, anchor } = seed();
    const other = createProject(db, { name: "Another" });
    const buoy = asset(other.id, "Buoy", bot.id);
    createComment(db, anna.actor, { assetId: anchor.id, body: "A" });
    createComment(db, anna.actor, { assetId: buoy.id, body: "B" });

    expect(summary(feedback(bot.id, { project: "another" }))).toEqual([["another/buoy", "t:B"]]);
    expect(summary(feedback(bot.id, { projectIds: [project.id] }))).toEqual([
      ["moonbase/anchor", "t:A"],
    ]);
    expect(feedback(bot.id, { projectIds: [] }).items).toEqual([]);
    expect(() => feedback(bot.id, { project: "another", projectIds: [project.id] })).toThrow(
      expect.objectContaining({ code: "not_found", message: "Project not found" }),
    );
    expect(() => feedback(bot.id, { project: "does-not-exist" })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("oldest points first: groups by their oldest point, within each point by time", () => {
    const { project, bot, anna, anchor } = seed();
    const cabin = asset(project.id, "Cabin", bot.id);
    const late = createComment(db, anna.actor, { assetId: anchor.id, body: "late" });
    const early = createComment(db, anna.actor, { assetId: anchor.id, body: "early" });
    setVersionStatus(db, anna.actor, cabin.id, 1, { status: "rejected", reason: "mittel" });
    setTime("comments", "created_at", late.id, 3000);
    setTime("comments", "created_at", early.id, 2000);
    db.$client.prepare("UPDATE status_changes SET created_at = 1000").run();

    const result = feedback(bot.id);
    expect(summary(result)).toEqual([
      ["moonbase/cabin", "r:mittel"],
      ["moonbase/anchor", "t:early", "t:late"],
    ]);
    expect(result.items.map((g) => g.oldestAt.getTime())).toEqual([1000, 2000]);
  });

  test("cursor pages over groups without duplicates; all pages carry the same `nextSince`", () => {
    const { project, bot, anna } = seed();
    const refs: string[] = [];
    for (let i = 0; i < 7; i++) {
      const a = asset(project.id, `Asset ${i}`, bot.id);
      // Two threads per asset: a page never cuts through a group.
      const c1 = createComment(db, anna.actor, { assetId: a.id, body: `${i}a` });
      const c2 = createComment(db, anna.actor, { assetId: a.id, body: `${i}b` });
      // Same times for 3 and 4: the asset ID decides.
      setTime("comments", "created_at", c1.id, 1000 + (i === 4 ? 3 : i) * 10);
      setTime("comments", "created_at", c2.id, 5000 + i);
      refs.push(`moonbase/asset-${i}`);
    }
    const seen: string[] = [];
    const sinces = new Set<number>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = feedback(bot.id, { limit: 3, cursor });
      seen.push(...page.items.map((g) => g.ref));
      expect(page.items.every((g) => g.threads.length === 2)).toBe(true);
      sinces.add(page.nextSince.getTime());
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(refs);
    expect(sinces.size).toBe(1);

    for (const bad of [
      "kaputt",
      Buffer.from("[1,2]").toString("base64url"),
      Buffer.from('[1,"x","y"]').toString("base64url"),
    ]) {
      expect(() => feedback(bot.id, { cursor: bad }), bad).toThrow(
        expect.objectContaining({ code: "invalid", message: "Invalid cursor" }),
      );
    }
  });
});

describe("Changes between two pages and two polls", () => {
  /** All pages of a poll; `between` runs after each page (changes while paging). */
  function walk(userId: string, filter: Omit<FeedbackFilter, "userId">, between = () => {}) {
    const pages: OpenFeedback[] = [];
    let cursor: string | undefined;
    do {
      const page = feedback(userId, { ...filter, cursor });
      pages.push(page);
      between();
      cursor = page.nextCursor;
    } while (cursor);
    return pages;
  }
  const threadBodies = (pages: OpenFeedback[]) =>
    pages.flatMap((p) => p.items.flatMap((g) => g.threads.map((t) => t.comments[0]?.body)));

  test("an old point that becomes open between two pages does not move its group before the cursor", () => {
    const { project, bot, botActor, anna } = seed();
    const t0 = 1_000_000;
    const [a1, a2, a3] = ["A1", "A2", "A3"].map((name) => asset(project.id, name, bot.id));
    const at = (comment: { id: string }, time: number) =>
      setTime("comments", "created_at", comment.id, time);
    at(createComment(db, anna.actor, { assetId: a1?.id ?? "", body: "A1 old" }), t0 + 1000);
    at(createComment(db, anna.actor, { assetId: a2?.id ?? "", body: "A2 old" }), t0 + 3000);
    at(createComment(db, anna.actor, { assetId: a3?.id ?? "", body: "A3 old" }), t0 + 4000);
    const note = createComment(db, botActor, { assetId: a3?.id ?? "", body: "A3 own note" });
    at(note, t0 + 500);
    // An old, resolved thread on A3 that is reopened while paging.
    const done = createComment(db, anna.actor, { assetId: a3?.id ?? "", body: "A3 resolved" });
    at(done, t0 + 200);
    resolveComment(db, anna.actor, done.id);

    let step = 0;
    const first = walk(bot.id, { limit: 2, now: new Date(t0 + 10_000) }, () => {
      if (step++ > 0) return;
      // After the first page Anna replies to the old note and reopens the old thread.
      at(
        createComment(db, anna.actor, {
          assetId: a3?.id ?? "",
          parentId: note.id,
          body: "Reply",
        }),
        t0 + 20_000,
      );
      reopenComment(db, { userId: null, mayModerate: true }, done.id);
    });
    expect(first.map((p) => p.items.map((g) => g.ref))).toEqual([
      ["moonbase/a1", "moonbase/a2"],
      ["moonbase/a3"],
    ]);
    expect(threadBodies(first)).toEqual(["A1 old", "A2 old", "A3 old"]);

    // What happened while paging comes with the next poll.
    const next = walk(bot.id, { since: first[0]?.nextSince });
    expect(threadBodies(next)).toEqual(["A3 resolved", "A3 own note"]);
  });

  test("with a cursor `since` and `project` of the first page apply; different values do not count", () => {
    const { project, bot, anna } = seed();
    const other = createProject(db, { name: "Another" });
    for (const [i, p] of [project.id, project.id, project.id, other.id].entries()) {
      const a = asset(p, `Asset ${i}`, bot.id);
      const comment = createComment(db, anna.actor, { assetId: a.id, body: `${i}` });
      setTime("comments", "created_at", comment.id, 1000 * (i + 1));
    }
    const filter = {
      since: new Date(2000),
      project: "moonbase",
      limit: 1,
      now: new Date(10_000),
    };
    const first = feedback(bot.id, filter);
    expect(summary(first)).toEqual([["moonbase/asset-1", "t:1"]]);
    const cursor = first.nextCursor;
    const second = feedback(bot.id, { cursor });
    expect(summary(second)).toEqual([["moonbase/asset-2", "t:2"]]);
    expect(second.nextCursor).toBeUndefined();
    expect(second.nextSince).toEqual(first.nextSince);
    for (const changed of [
      { since: new Date(0) },
      { since: new Date(3500) },
      { project: "another" },
      { since: new Date(0), project: undefined },
      { now: new Date(20_000) },
    ]) {
      expect(feedback(bot.id, { ...filter, ...changed, cursor }), JSON.stringify(changed)).toEqual(
        second,
      );
    }
    // The cursor does not replace the project restriction: a foreign project stays unknown.
    expect(() => feedback(bot.id, { cursor, projectIds: [other.id] })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("every change comes in exactly one poll: before the poll time in this one, from it on in the next", () => {
    const { project, bot, anna, anchor } = seed();
    const t0 = 1_000_000;
    const before = createComment(db, anna.actor, { assetId: anchor.id, body: "before" });
    const exactly = createComment(db, anna.actor, { assetId: anchor.id, body: "exactly then" });
    setTime("comments", "created_at", before.id, t0 - 1);
    setTime("comments", "created_at", exactly.id, t0);
    // Rejection and decision exactly at the poll time also belong to the next poll.
    const cabin = asset(project.id, "Cabin", bot.id);
    setVersionStatus(db, anna.actor, cabin.id, 1, { status: "rejected", reason: "Angular" });
    db.$client.prepare("UPDATE status_changes SET created_at = ?").run(t0);
    const set = createCandidateSet(db, { project: project.id, name: "Run" });
    addCandidates(db, set.id, [{ files }], bot.id);
    decideSet(db, anna.actor, set.id, { kind: "none" });
    setTime("assets", "set_outcome_at", set.id, t0);

    const first = feedback(bot.id, { now: new Date(t0) });
    expect(summary(first)).toEqual([["moonbase/anchor", "t:before"]]);
    const second = feedback(bot.id, { since: first.nextSince, now: new Date(t0 + 10) });
    expect(summary(second)).toEqual([
      ["moonbase/anchor", "t:exactly then"],
      ["moonbase/cabin", "r:Angular"],
      ["moonbase/run", "d:none"],
    ]);
    // With `since` only the changed points are in a group: the cabin is rejected, but its rejection
    // is not new.
    const later = createComment(db, anna.actor, { assetId: cabin.id, body: "one more thing" });
    setTime("comments", "created_at", later.id, t0 + 20);
    const third = feedback(bot.id, { since: new Date(t0 + 10), now: new Date(t0 + 30) });
    expect(summary(third)).toEqual([["moonbase/cabin", "t:one more thing"]]);
    expect(third.items[0]).toMatchObject({ status: "rejected", rejection: null });
  });
});

describe("Load (N-3)", () => {
  test("100,000 versions, 10,000 comments, 50 candidate sets: open feedback under 300 ms", {
    timeout: 120_000,
  }, () => {
    const raw = db.$client;
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const anna = addHuman(db, "anna");
    const now = Date.now();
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
        "INSERT INTO comments (id, asset_id, version_id, parent_id, author_id, body, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      const insMention = raw.prepare(
        "INSERT INTO comment_mentions (comment_id, user_id) VALUES (?, ?)",
      );
      const insChange = raw.prepare(
        "INSERT INTO status_changes (id, version_id, asset_id, from_status, to_status, reason, actor_id, created_at) VALUES (?, ?, ?, 'draft', 'rejected', 'too dark', ?, ?)",
      );
      const metadata = JSON.stringify({
        auto: {
          generator: { tool: "comfyui", prompt: "rusty anchor" },
          raw: { prompt: "x".repeat(200) },
        },
      });
      // 24,500 assets with 4 versions each, every seventh by Anna, the others by the agent.
      for (let i = 0; i < 24_500; i++) {
        const id = `a${String(i).padStart(6, "0")}`;
        const at = now - i * 1000;
        insAsset.run(id, project.id, id, `Asset ${i}`, "asset", at, at);
        const creator = i % 7 === 0 ? anna.id : bot.id;
        for (let n = 1; n <= 4; n++) {
          const status = n === 4 && i % 10 === 3 ? "rejected" : "draft";
          insVersion.run(`${id}v${n}`, id, n, status, metadata, "{}", creator, at);
        }
        setCurrent.run(`${id}v4`, id);
        if (i % 10 === 3) insChange.run(`${id}s`, `${id}v4`, id, anna.id, at);
        // Every fifth asset has a thread (Anna asks, the agent replies), every second one is open; on Anna's
        // assets every fifth thread mentions the agent.
        if (i % 5 === 0) {
          const state = i % 10 === 0 ? "open" : "resolved";
          insComment.run(`${id}c1`, id, `${id}v4`, null, anna.id, "please lighter", state, at);
          insComment.run(`${id}c2`, id, `${id}v4`, `${id}c1`, bot.id, "done", null, at);
          if (i % 35 === 0) insMention.run(`${id}c1`, bot.id);
        }
      }
      const insCandidate = raw.prepare(
        "INSERT INTO candidates (version_id, promoted_version_id, promoted_at, promoted_by) VALUES (?, ?, ?, ?)",
      );
      const decide = raw.prepare(
        "UPDATE assets SET set_outcome = 'none', set_outcome_reasons = '[\"style\"]', set_outcome_note = 'too colorful', set_outcome_by = ?, set_outcome_at = ? WHERE id = ?",
      );
      const insFollowUp = raw.prepare(
        "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, kind, shared_provenance, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'image', 1, 'candidate_set', ?, ?, ?)",
      );
      // 50 sets with 40 candidates of the agent each; Anna kept one in ten sets. She decided "None fits" on 20 sets
      // (ADR 0020), and in ten of them the agent has already created a follow-up set.
      for (let i = 0; i < 50; i++) {
        const id = `s${String(i).padStart(6, "0")}`;
        insAsset.run(id, project.id, id, `Run ${i}`, "candidate_set", now - i * 1000, now);
        for (let n = 1; n <= 40; n++) {
          const provenance = JSON.stringify({ seed: 1000 + n, prompt: "rusty anchor" });
          insVersion.run(
            `${id}v${n}`,
            id,
            n,
            "draft",
            metadata,
            provenance,
            bot.id,
            now - i * 1000,
          );
          const kept = i < 10 && n === 1;
          insCandidate.run(
            `${id}v${n}`,
            kept ? `a${String(i + 1).padStart(6, "0")}v1` : null,
            kept ? now - i * 1000 : null,
            kept ? anna.id : null,
          );
        }
        setCurrent.run(`${id}v40`, id);
        if (i >= 10 && i < 30) {
          decide.run(anna.id, now - 500, id);
          if (i < 20) {
            const provenance = JSON.stringify({
              derivedFrom: [{ ref: `last/${id}`, number: 1, set: id }],
            });
            insFollowUp.run(`f${id}`, project.id, `f${id}`, `Follow-up ${i}`, provenance, now, now);
          }
        }
        for (const n of [5, 25]) {
          const state = n === 5 ? "open" : "resolved";
          insComment.run(`${id}c${n}`, id, `${id}v${n}`, null, anna.id, "seed fits", state, now);
          insComment.run(`${id}r${n}`, id, `${id}v${n}`, `${id}c${n}`, bot.id, "ok", null, now);
        }
      }
    })();
    expect(raw.prepare("SELECT count(*) AS n FROM versions").get()).toEqual({ n: 100_000 });
    expect(raw.prepare("SELECT count(*) AS n FROM comments").get()).toEqual({ n: 10_000 });

    const timed = (filter: FeedbackFilter) => {
      openFeedback(db, filter); // warm-up (statements, page cache)
      const start = performance.now();
      const result = openFeedback(db, filter);
      return { ms: performance.now() - start, result };
    };
    const first = timed({ userId: bot.id });
    const cases = {
      agent: first,
      agentSeite2: timed({ userId: bot.id, cursor: first.result.nextCursor }),
      agentHundert: timed({ userId: bot.id, limit: 100 }),
      agentSeitEinerStunde: timed({ userId: bot.id, since: new Date(now - 3_600_000) }),
      agentProjekt: timed({ userId: bot.id, project: "last" }),
      mensch: timed({ userId: anna.id }),
    };
    // Agent: open threads on own versions and with mention, rejections, decisions; threads in all 50 sets.
    const all = (filter: FeedbackFilter) => {
      const groups: OpenFeedback["items"] = [];
      let cursor: string | undefined;
      do {
        const page = openFeedback(db, { ...filter, cursor, limit: 100 });
        groups.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return groups;
    };
    const groups = all({ userId: bot.id });
    expect(groups.filter((g) => g.kind === "candidate_set")).toHaveLength(50);
    // Ten decisions still wait for the agent, the ten with a follow-up set no longer.
    expect(groups.filter((g) => g.decision)).toHaveLength(10);
    expect(groups.filter((g) => g.rejection)).toHaveLength(2100);
    expect(
      groups.flatMap((g) => g.threads).filter((t) => t.reasons.includes("mentioned")),
    ).toHaveLength(350);
    expect(cases.agent.result.items).toHaveLength(20);
    expect(cases.agentHundert.result.items).toHaveLength(100);
    // No metadata of the versions (`auto`, including `auto.raw`); a group's `raw` is the set's flag.
    expect(JSON.stringify(cases.agentHundert.result)).not.toContain('"auto"');
    expect(cases.mensch.result.items.length).toBeGreaterThan(0);
    for (const [name, { ms }] of Object.entries(cases)) {
      expect(ms, `${name}: ${ms.toFixed(1)} ms`).toBeLessThan(300);
    }
  });
});

describe("Anchored threads (F-53)", () => {
  /** An image of the agent with known size. */
  function sizedImage() {
    const base = seed();
    const picture = createAsset(db, { project: base.project.id, name: "Picture" });
    createVersion(db, {
      assetId: picture.id,
      files,
      createdBy: base.bot.id,
      metadata: { auto: { image: { width: 1024, height: 768 } } },
    });
    return { ...base, picture };
  }
  const threads = (userId: string) =>
    Object.fromEntries(
      feedback(userId).items.flatMap((g) => g.threads.map((t) => [t.comments[0]?.body, t])),
    );

  test("the thread carries anchor and pixels of the root comment, both null without a place", () => {
    const { bot, anna, picture } = sizedImage();
    createComment(db, anna.actor, {
      assetId: picture.id,
      body: "Rust too orange",
      anchor: { kind: "point", x: 0.5, y: 0.25 },
    });
    createComment(db, anna.actor, { assetId: picture.id, body: "Too dark overall" });

    const found = threads(bot.id);
    expect(found["Rust too orange"]).toMatchObject({
      anchor: { kind: "point", x: 0.5, y: 0.25 },
      anchorPx: { x: 512, y: 192 },
    });
    expect(found["Too dark overall"]).toMatchObject({ anchor: null, anchorPx: null });
  });

  test("replies do not change the place; editing leaves it; grouping and since stay", () => {
    const { bot, anna, picture } = sizedImage();
    const root = createComment(db, anna.actor, {
      assetId: picture.id,
      body: "Rust",
      anchor: { kind: "rect", x: 0.25, y: 0.5, w: 0.5, h: 0.25 },
    });
    createComment(db, anna.actor, {
      assetId: picture.id,
      parentId: root.id,
      body: "Even more rust",
    });
    updateComment(db, anna.actor, root.id, "Lots of rust");

    const result = feedback(bot.id);
    expect(result.items).toHaveLength(1);
    const [thread] = result.items[0]?.threads ?? [];
    expect(thread?.comments.map((c) => c.body)).toEqual(["Lots of rust", "Even more rust"]);
    expect(thread).toMatchObject({
      anchor: { kind: "rect", x: 0.25, y: 0.5, w: 0.5, h: 0.25 },
      anchorPx: { x: 256, y: 384, w: 512, h: 192 },
    });
    // With `since` after the last change nothing is new anymore.
    expect(feedback(bot.id, { since: result.nextSince }).items).toEqual([]);
  });

  test("anchor on a candidate: the thread names the candidate number, the place and the pixels", () => {
    const { project, bot, anna } = seed();
    registerBlob(db, { sha256: "b".repeat(64), size: 1, mime: "image/png" });
    const set = createCandidateSet(db, { project: project.id, name: "Anchor-Run" });
    addCandidates(
      db,
      set.id,
      [1, 2].map(() => ({
        files: [{ path: "b.png", sha256: "b".repeat(64), role: "main" as const }],
        metadata: { auto: { image: { width: 200, height: 100 } } },
      })),
      bot.id,
    );
    createComment(db, anna.actor, {
      assetId: set.id,
      version: 2,
      body: "Rust too orange",
      anchor: { kind: "point", x: 0.5, y: 0.5 },
    });

    const [thread] = feedback(bot.id).items.find((g) => g.assetId === set.id)?.threads ?? [];
    expect(thread).toMatchObject({
      version: 2,
      anchor: { kind: "point", x: 0.5, y: 0.5 },
      anchorPx: { x: 100, y: 50 },
    });
  });

  test("anchors of other kinds come without pixels; an image without known size too", () => {
    const { project, bot, anna } = seed();
    const notes = createAsset(db, { project: project.id, name: "Notes" });
    registerBlob(db, { sha256: "c".repeat(64), size: 1, mime: "text/markdown" });
    createVersion(db, {
      assetId: notes.id,
      files: [{ path: "notizen.md", sha256: "c".repeat(64), role: "main" }],
      createdBy: bot.id,
    });
    createComment(db, anna.actor, {
      assetId: notes.id,
      body: "Check lines",
      anchor: { kind: "lines", from: 12, to: 14, quote: "Rust on the shaft" },
    });
    createComment(db, anna.actor, {
      assetId: asset(project.id, "Unknown Size", bot.id).id,
      body: "Unknown Size",
      anchor: { kind: "point", x: 0.5, y: 0.5 },
    });

    const found = threads(bot.id);
    expect(found["Check lines"]).toMatchObject({
      anchor: { kind: "lines", from: 12, to: 14, quote: "Rust on the shaft" },
      anchorPx: null,
    });
    expect(found["Unknown Size"]).toMatchObject({ anchor: { kind: "point" }, anchorPx: null });
  });
});
