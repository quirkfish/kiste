// Favorite, pick, target and decision of a candidate set (ADR 0020).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import type { AuditContext } from "../index.ts";
import { JOB_TYPES } from "../jobs.ts";
import { createVersions, decide, favorite, fulfilUploadIntent } from "../versions.ts";
import {
  addCandidates,
  createAgent,
  createAsset,
  createCandidateSet,
  createComment,
  createProject,
  createUploadIntent,
  createVersion,
  type Db,
  decideSet,
  deleteComment,
  getAsset,
  getCandidateSet,
  getComment,
  inbox,
  listAssets,
  listCandidates,
  listComments,
  listStatusChanges,
  listVersions,
  moveAsset,
  openDb,
  openFeedback,
  pickThreadBody,
  promoteCandidates,
  registerBlob,
  schema,
  setAssetArchived,
  setFavorite,
  setVersionStatus,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-set-favorite-")), "data"));
});

const sha = (i: number) => i.toString(16).padStart(64, "0");

/** Candidate inputs `from` to `from + n - 1`, each with its own blob, seed and one rendition. */
function inputs(n: number, from = 1) {
  return Array.from({ length: n }, (_, k) => {
    const i = from + k;
    registerBlob(db, { sha256: sha(i), size: 100, mime: "image/png" });
    registerBlob(db, { sha256: sha(1000 + i), size: 10, mime: "image/png" });
    return {
      files: [{ path: `anchor_${i}.png`, sha256: sha(i), role: "main" as const }],
      note: `Candidate ${i}`,
      metadata: { auto: { generator: { seed: i }, raw: { workflow: "x".repeat(10) } } },
      provenance: { seed: i },
      renditions: [{ kind: "thumb-256", sha256: sha(1000 + i) }],
    };
  });
}

/**
 * Project Moonbase, the agent `comfy-bot`, the humans Alex and Anna, an asset "Anchor" with one version, a set
 * "Anchor, Run 1" with `n` candidates of the agent, with `target` on the anchor or without a target.
 */
function seed(options: { n?: number; target?: boolean } = {}) {
  const project = createProject(db, { name: "Moonbase" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const alex = addHuman(db, "alex");
  const anna = addHuman(db, "anna");
  const anchor = createAsset(db, { project: project.id, name: "Anchor" });
  registerBlob(db, { sha256: sha(999), size: 1, mime: "image/png" });
  createVersion(db, {
    assetId: anchor.id,
    files: [{ path: "anchor.png", sha256: sha(999), role: "main" }],
    createdBy: bot.id,
  });
  const set = createCandidateSet(db, {
    project: project.id,
    name: "Anchor, Run 1",
    ...(options.target === false ? {} : { target: "moonbase/anchor" }),
  });
  addCandidates(db, set.id, inputs(options.n ?? 3), bot.id);
  const agent = { userId: bot.id };
  return { project, bot, agent, alex, anna, anchor, set };
}

const human = (h: { id: string }) => ({ userId: h.id });

describe("Target on creation", () => {
  test("an asset of the project by ref or ID becomes the target; the set names it without a pick", () => {
    const { project, anchor, set } = seed();
    expect(set.target).toEqual({
      assetId: anchor.id,
      projectId: project.id,
      projectSlug: "moonbase",
      slug: "anchor",
      ref: "moonbase/anchor",
      name: "Anchor",
      version: null,
      currentVersion: 1,
    });
    expect(set).toMatchObject({ favorite: null, pick: null, decision: null });
    const byId = createCandidateSet(db, { project: project.id, name: "Run 2", target: anchor.id });
    expect(byId.target?.assetId).toBe(anchor.id);
  });

  test("unknown, a set, another project or archived: invalid, and nothing is created", () => {
    const { project, set } = seed();
    const other = createProject(db, { name: "Other" });
    const foreign = createAsset(db, { project: other.id, name: "Foreign" });
    const archived = createAsset(db, { project: project.id, name: "Old" });
    setAssetArchived(db, archived.id, true);
    for (const [target, message] of [
      ["moonbase/does-not-exist", "target asset not found"],
      ["0199cc1c-797b-7fff-bfff-ffffffffffff", "target asset not found"],
      ["moonbase/anchor/too-many", "target asset not found"],
      [`moonbase/${set.slug}`, "not a candidate set"],
      [foreign.id, "in the set's project"],
      ["moonbase/old", "archived"],
    ]) {
      expect(() =>
        createCandidateSet(db, { project: project.id, name: "Run X", target: target as string }),
      ).toThrow(
        expect.objectContaining({
          code: "invalid",
          message: expect.stringContaining(message as string),
        }),
      );
    }
    const sets = db
      .select({ name: schema.assets.name })
      .from(schema.assets)
      .where(eq(schema.assets.kind, "candidate_set"))
      .all();
    expect(sets).toEqual([{ name: "Anchor, Run 1" }]);
  });

  test("a follow-up set with derivedFrom inherits the target; without a target of the predecessors it has none", () => {
    const { project, anchor, set } = seed();
    const next = createCandidateSet(db, {
      project: project.id,
      name: "Anchor, Run 2",
      provenance: { derivedFrom: [{ ref: `moonbase/${set.slug}`, number: 2 }] },
    });
    expect(next.target?.assetId).toBe(anchor.id);

    const loose = createCandidateSet(db, { project: project.id, name: "Without Target" });
    addCandidates(db, loose.id, inputs(1, 50));
    const noTarget = createCandidateSet(db, {
      project: project.id,
      name: "Follow-up without Target",
      provenance: { derivedFrom: [{ ref: `moonbase/${loose.slug}`, number: 1 }] },
    });
    expect(noTarget.target).toBeNull();
    // A predecessor without a target does not count: the one target of the others applies.
    const mixed = createCandidateSet(db, {
      project: project.id,
      name: "Follow-up Mixed",
      provenance: {
        derivedFrom: [
          { ref: `moonbase/${loose.slug}`, number: 1 },
          { ref: `moonbase/${set.slug}`, number: 1 },
        ],
      },
    });
    expect(mixed.target?.assetId).toBe(anchor.id);
  });

  test("predecessors with different targets: invalid with both refs; with target the given one applies", () => {
    const { project, set } = seed();
    createAsset(db, { project: project.id, name: "Compass" });
    const other = createCandidateSet(db, {
      project: project.id,
      name: "Compass, Run 1",
      target: "moonbase/compass",
    });
    addCandidates(db, other.id, inputs(1, 60));
    const derivedFrom = [
      { ref: `moonbase/${set.slug}`, number: 1 },
      { ref: `moonbase/${other.slug}`, number: 1 },
    ];
    expect(() =>
      createCandidateSet(db, { project: project.id, name: "Both", provenance: { derivedFrom } }),
    ).toThrow(
      expect.objectContaining({
        code: "invalid",
        message: expect.stringMatching(/moonbase\/anchor, moonbase\/compass.*target/),
      }),
    );
    const chosen = createCandidateSet(db, {
      project: project.id,
      name: "Both",
      provenance: { derivedFrom },
      target: "moonbase/compass",
    });
    expect(chosen.target?.ref).toBe("moonbase/compass");
  });

  test("a predecessor's target in another project does not count and appears in no message", () => {
    const { project, set } = seed();
    createAsset(db, { project: project.id, name: "Compass" });
    const other = createCandidateSet(db, {
      project: project.id,
      name: "Compass, Run 1",
      target: "moonbase/compass",
    });
    addCandidates(db, other.id, inputs(1, 60));
    const vault = createAsset(db, { project: project.id, name: "Vault" });
    const hidden = createCandidateSet(db, {
      project: project.id,
      name: "Vault, Run 1",
      target: vault.id,
    });
    addCandidates(db, hidden.id, inputs(1, 70));
    moveAsset(db, vault.id, createProject(db, { name: "Secret" }).id);
    // As in the set itself (`target: null`), the moved target counts as none.
    expect(getCandidateSet(db, hidden.id).target).toBeNull();

    const both = createCandidateSet(db, {
      project: project.id,
      name: "Both",
      provenance: {
        derivedFrom: [
          { ref: `moonbase/${hidden.slug}`, number: 1 },
          { ref: `moonbase/${other.slug}`, number: 1 },
        ],
      },
    });
    expect(both.target?.ref).toBe("moonbase/compass");
    const alone = createCandidateSet(db, {
      project: project.id,
      name: "Alone",
      provenance: { derivedFrom: [{ ref: `moonbase/${hidden.slug}`, number: 1 }] },
    });
    expect(alone.target).toBeNull();
    // With another target in the project the message names only the two, never the moved one.
    expect(() =>
      createCandidateSet(db, {
        project: project.id,
        name: "All Three",
        provenance: {
          derivedFrom: [
            { ref: `moonbase/${set.slug}`, number: 1 },
            { ref: `moonbase/${hidden.slug}`, number: 1 },
            { ref: `moonbase/${other.slug}`, number: 1 },
          ],
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "invalid",
        message: expect.stringContaining("(moonbase/anchor, moonbase/compass)"),
      }),
    );
  });
});

describe("Favorite", () => {
  test("favorite #2: new current version of the target from #2, draft, with provenance, blobs, metadata and renditions", () => {
    const { anchor, agent, bot, set } = seed();
    const result = setFavorite(db, agent, set.id, 2);

    expect(result.set).toMatchObject({ favorite: 2, pick: 2, decision: null });
    expect(result.set.target).toMatchObject({
      ref: "moonbase/anchor",
      version: 2,
      currentVersion: 2,
    });
    const target = getAsset(db, anchor.id);
    expect(target).toMatchObject({ currentVersion: 2, status: "draft" });
    const [, v2] = listVersions(db, anchor.id);
    expect(v2).toMatchObject({
      number: 2,
      status: "draft",
      note: "Candidate 2",
      createdBy: bot.id,
      provenance: { seed: 2, candidate: { set: set.id, number: 2 } },
      files: [{ path: "anchor_2.png", sha256: sha(2), role: "main" }],
    });
    expect(result.createdVersionIds).toEqual([v2?.id]);
    // Complete metadata including `auto.raw` and the candidate's renditions.
    const full = db
      .select({ metadata: schema.versions.metadata })
      .from(schema.versions)
      .where(eq(schema.versions.id, v2?.id ?? ""))
      .get();
    expect(full?.metadata).toEqual({
      auto: { generator: { seed: 2 }, raw: { workflow: "x".repeat(10) } },
    });
    const renditions = db
      .select({ kind: schema.renditions.kind, sha256: schema.renditions.blobSha256 })
      .from(schema.renditions)
      .where(eq(schema.renditions.versionId, v2?.id ?? ""))
      .all();
    expect(renditions).toEqual([{ kind: "thumb-256", sha256: sha(1002) }]);
    // The candidate knows its version in the target; none is kept.
    const candidates = listCandidates(db, set.id).items;
    expect(candidates.map((c) => c.targetVersion?.version ?? null)).toEqual([null, 2, null]);
    expect(candidates.map((c) => c.promoted)).toEqual([null, null, null]);
    expect(candidates[1]?.targetVersion).toMatchObject({
      ref: "moonbase/anchor",
      assetId: anchor.id,
    });
  });

  test("without a target: a new asset with the set's name without the run suffix becomes the target", () => {
    const { agent, set } = seed({ target: false });
    expect(set.target).toBeNull();
    const { set: after } = setFavorite(db, agent, set.id, 1);
    expect(after.target).toMatchObject({ ref: "moonbase/anchor-2", name: "Anchor", version: 1 });
    const target = getAsset(db, after.target?.assetId ?? "");
    expect(target).toMatchObject({ kind: "asset", currentVersion: 1, type: "image" });
    // A second favorite stays in the same target.
    expect(setFavorite(db, agent, set.id, 3).set.target).toMatchObject({
      assetId: target.id,
      version: 2,
    });
  });

  test("a new favorite becomes current; the old one as favorite again makes its version current, without a second one", () => {
    const { anchor, agent, set } = seed();
    setFavorite(db, agent, set.id, 2);
    const third = setFavorite(db, agent, set.id, 3);
    expect(third.set).toMatchObject({ favorite: 3, pick: 3, target: { version: 3 } });
    expect(getAsset(db, anchor.id).currentVersion).toBe(3);

    const again = setFavorite(db, agent, set.id, 2);
    expect(again.createdVersionIds).toEqual([]);
    expect(again.set).toMatchObject({ favorite: 2, pick: 2, target: { version: 2 } });
    expect(getAsset(db, anchor.id).currentVersion).toBe(2);
    expect(listVersions(db, anchor.id).map((v) => v.number)).toEqual([1, 2, 3]);
  });

  test("D-4 (#37): a favorite does not bring back a target version a human rejected", () => {
    const { anchor, agent, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    setVersionStatus(db, human(alex), anchor.id, 2, { status: "rejected" });
    setFavorite(db, agent, set.id, 3);
    expect(() => setFavorite(db, agent, set.id, 2)).toThrow(
      expect.objectContaining({ code: "forbidden", reason: "agent_rejected_version" }),
    );
    expect(getAsset(db, anchor.id).currentVersion).toBe(3);
    expect(getCandidateSet(db, set.id).favorite).toBe(3);
  });

  test("agents only: a human and the admin token get agent_only", () => {
    const { alex, set } = seed();
    for (const actor of [human(alex), { userId: null }]) {
      expect(() => setFavorite(db, actor, set.id, 1)).toThrow(
        expect.objectContaining({ code: "forbidden", reason: "agent_only" }),
      );
    }
    expect(getCandidateSet(db, set.id).favorite).toBeNull();
  });

  test("after a decision, also an old outcome (migration 0028): set_decided, and nothing changes", () => {
    const { agent, alex, set } = seed();
    setFavorite(db, agent, set.id, 1);
    decideSet(db, human(alex), set.id, { kind: "picked", number: 1 });
    expect(() => setFavorite(db, agent, set.id, 2)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "set_decided" }),
    );
    expect(getCandidateSet(db, set.id)).toMatchObject({ favorite: 1, pick: 1 });

    const other = createCandidateSet(db, { project: set.projectId, name: "Old" });
    addCandidates(db, other.id, inputs(1, 70), agent.userId);
    // An old outcome "new run" became `none` with migration 0028; like a freshly decided set.
    decideSet(db, human(alex), other.id, { kind: "none" });
    expect(() => setFavorite(db, agent, other.id, 1)).toThrow(
      expect.objectContaining({ reason: "set_decided" }),
    );
  });

  test("an unknown candidate, an archived set or target: error without a change", () => {
    const { agent, anchor, set } = seed();
    expect(() => setFavorite(db, agent, set.id, 9)).toThrow(
      expect.objectContaining({ code: "invalid", message: expect.stringContaining("9") }),
    );
    setAssetArchived(db, anchor.id, true);
    expect(() => setFavorite(db, agent, set.id, 1)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_archived" }),
    );
    setAssetArchived(db, anchor.id, false);
    setAssetArchived(db, set.id, true);
    expect(() => setFavorite(db, agent, set.id, 1)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "set_archived" }),
    );
    expect(listVersions(db, anchor.id)).toHaveLength(1);
  });

  test("a moved target: the set hides it and does not write into it (target_moved)", () => {
    const { agent, anchor, set } = seed();
    setFavorite(db, agent, set.id, 1);
    const other = createProject(db, { name: "Other" });
    moveAsset(db, anchor.id, other.id);
    expect(getCandidateSet(db, set.id).target).toBeNull();
    expect(() => setFavorite(db, agent, set.id, 2)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_moved" }),
    );
  });

  test("favorite queues the jobs of the new version, none more on repetition", () => {
    const { agent, set } = seed();
    const before = db.select().from(schema.jobs).all().length;
    const first = favorite(db, agent, set.id, 1);
    const jobs = db
      .select({ type: schema.jobs.type, ref: schema.jobs.ref })
      .from(schema.jobs)
      .all()
      .slice(before);
    // The thumbnail is copied; the metadata job always exists (as after promoting).
    expect(jobs).toContainEqual({ type: JOB_TYPES.metadata, ref: first.createdVersionIds[0] });
    const count = db.select().from(schema.jobs).all().length;
    favorite(db, agent, set.id, 1);
    expect(db.select().from(schema.jobs).all()).toHaveLength(count);
  });
});

/** The open root threads on an asset or set, with version (for the set: candidate number), text and author. */
const openThreads = (assetId: string) =>
  listComments(db, assetId, { state: "open" })
    .items.filter((c) => c.parentId === null)
    .map((c) => ({ version: c.version, body: c.body, author: c.author?.handle ?? null }));

/** The set's `set_pick_thread_id`. */
const pickThreadOf = (setId: string) =>
  db.select().from(schema.assets).where(eq(schema.assets.id, setId)).get()?.setPickThreadId ?? null;

/** "Take": the candidate's version becomes the target's current one (ADR 0021). */
const take = (number: number) => ({ kind: "picked" as const, number, makeCurrent: true });
/** "Looks good": the candidate becomes the pick, the target's current version stays (ADR 0021). */
const pass = (number: number) => ({ kind: "picked" as const, number });

/** A new version by the agent in the target, like an upload after the favorite; it becomes current. */
function uploadToTarget(assetId: string, bot: { id: string }, i: number) {
  registerBlob(db, { sha256: sha(500 + i), size: 1, mime: "image/png" });
  createVersion(db, {
    assetId,
    files: [{ path: `anchor_neu_${i}.png`, sha256: sha(500 + i), role: "main" }],
    createdBy: bot.id,
  });
}

describe("Decision picked", () => {
  test("Take #3 instead of favorite #2: #3 is current, the thread is on candidate 3, the agent sees it in the set's group", () => {
    const { anchor, agent, bot, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    const { set: after } = decideSet(db, human(alex), set.id, take(3));

    expect(after).toMatchObject({
      favorite: 2,
      pick: 3,
      target: { version: 3, currentVersion: 3 },
    });
    expect(after.decision).toMatchObject({
      kind: "picked",
      pick: { number: 3, ref: "moonbase/anchor", version: 3 },
      favorite: 2,
      reasons: [],
      note: "",
      by: { handle: "alex" },
    });
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 3, status: "approved" });
    expect(openThreads(set.id)).toEqual([
      { version: 3, body: "Picked: #3 instead of your favorite #2.", author: "alex" },
    ]);
    expect(openThreads(anchor.id)).toEqual([]);
    const feedback = openFeedback(db, { userId: bot.id });
    const group = feedback.items.find((g) => g.assetId === set.id);
    expect(group?.threads.map((t) => [t.version, t.comments[0]?.body, t.reasons])).toEqual([
      [3, pickThreadBody(3, 2), ["own_version"]],
    ]);
    expect(group?.decision).toMatchObject({ kind: "picked", pick: { number: 3 } });
    expect(feedback.items.find((g) => g.assetId === anchor.id)).toBeUndefined();
    // For the human the thread is in "Waiting for agents", on the set.
    expect(
      inbox(db, { userId: alex.id, side: "agents" }).items.map((e) => [e.ref, ...e.reasons]),
    ).toEqual([["moonbase/anchor-run-1", "open_thread"]]);
  });

  test("Take #4 resolves the thread and creates a new one; Take #2 (the favorite) resolves it without a new one", () => {
    const { anchor, agent, alex, set } = seed({ n: 4 });
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(alex), set.id, take(3));
    const first = pickThreadOf(set.id) as string;

    decideSet(db, human(alex), set.id, take(4));
    expect(getComment(db, first)).toMatchObject({
      state: "resolved",
      resolvedBy: { handle: "alex" },
    });
    expect(openThreads(set.id)).toEqual([
      { version: 4, body: pickThreadBody(4, 2), author: "alex" },
    ]);

    decideSet(db, human(alex), set.id, take(2));
    expect(openThreads(set.id)).toEqual([]);
    expect(getAsset(db, anchor.id).currentVersion).toBe(2);
    expect(listVersions(db, anchor.id).map((v) => v.number)).toEqual([1, 2, 3, 4]);
  });

  test("the same pick again (Looks good, second human): the open thread stays, without a second one", () => {
    const { agent, anna, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(alex), set.id, take(3));
    const first = pickThreadOf(set.id) as string;

    decideSet(db, human(anna), set.id, pass(3));
    expect(getComment(db, first)).toMatchObject({ state: "open", resolvedBy: null });
    expect(
      listComments(db, set.id)
        .items.filter((c) => c.parentId === null)
        .map((c) => [c.state, c.version, c.body]),
    ).toEqual([["open", 3, pickThreadBody(3, 2)]]);
    expect(pickThreadOf(set.id)).toBe(first);
  });

  test("without a favorite: Take makes the pick a new version, no thread is created; the admin token may decide", () => {
    const { anchor, set } = seed();
    const { set: after } = decideSet(db, { userId: null }, set.id, take(1));
    expect(after).toMatchObject({
      favorite: null,
      pick: 1,
      decision: { kind: "picked", by: null },
    });
    expect(getAsset(db, anchor.id).currentVersion).toBe(2);
    expect(openThreads(set.id)).toEqual([]);
    expect(openThreads(anchor.id)).toEqual([]);
  });

  test("a deleted thread: the set forgets it, the next pick creates a new one", () => {
    const { agent, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(alex), set.id, take(3));
    const threadId = listComments(db, set.id).items[0]?.id as string;
    deleteComment(db, { userId: alex.id, mayModerate: false }, threadId);
    expect(pickThreadOf(set.id)).toBeNull();
    decideSet(db, human(alex), set.id, take(1));
    expect(openThreads(set.id)).toEqual([
      { version: 1, body: pickThreadBody(1, 2), author: "alex" },
    ]);
  });

  test("Looks good after newer versions by the agent: the current version stays, a rejected pick is approved", () => {
    const { anchor, agent, bot, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    uploadToTarget(anchor.id, bot, 1);
    uploadToTarget(anchor.id, bot, 2);
    expect(getCandidateSet(db, set.id).target).toMatchObject({ version: 2, currentVersion: 4 });
    // First "None fits" (rejects v2), then "Looks good" after all.
    decideSet(db, human(alex), set.id, { kind: "none", note: "not yet" });
    expect(listVersions(db, anchor.id).map((v) => v.status)).toEqual([
      "draft",
      "rejected",
      "draft",
      "draft",
    ]);

    const result = decideSet(db, human(alex), set.id, pass(2));
    expect(result.createdVersionIds).toEqual([]);
    expect(result.set).toMatchObject({
      pick: 2,
      favorite: 2,
      decision: { kind: "picked", pick: { number: 2, version: 2 } },
      target: { version: 2, currentVersion: 4 },
    });
    expect(getAsset(db, anchor.id).currentVersion).toBe(4);
    expect(listVersions(db, anchor.id).map((v) => [v.number, v.status])).toEqual([
      [1, "draft"],
      [2, "approved"],
      [3, "draft"],
      [4, "draft"],
    ]);
    expect(openThreads(set.id)).toEqual([]);
  });

  test("Looks good on the shown pick after the agent moved the favorite: thread on this pick, the current version stays", () => {
    const { anchor, agent, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    // The human sees #2; meanwhile the agent sets #3, which becomes current.
    setFavorite(db, agent, set.id, 3);
    const { set: after } = decideSet(db, human(alex), set.id, pass(2));
    expect(after).toMatchObject({
      favorite: 3,
      pick: 2,
      decision: { kind: "picked", pick: { number: 2, version: 2 }, favorite: 3 },
      target: { version: 2, currentVersion: 3 },
    });
    expect(getAsset(db, anchor.id).currentVersion).toBe(3);
    expect(listVersions(db, anchor.id).map((v) => v.number)).toEqual([1, 2, 3]);
    expect(openThreads(set.id)).toEqual([
      { version: 2, body: pickThreadBody(2, 3), author: "alex" },
    ]);
  });

  test("Looks good on a candidate without a version in the target: conflict not_in_target, and nothing changes", () => {
    const { anchor, agent, alex, set } = seed();
    // Without a favorite no candidate has a version in the target.
    expect(() => decideSet(db, human(alex), set.id, pass(1))).toThrow(
      expect.objectContaining({ code: "conflict", reason: "not_in_target" }),
    );
    setFavorite(db, agent, set.id, 2);
    expect(() => decideSet(db, human(alex), set.id, pass(3))).toThrow(
      expect.objectContaining({ code: "conflict", reason: "not_in_target" }),
    );
    expect(getCandidateSet(db, set.id)).toMatchObject({ favorite: 2, pick: 2, decision: null });
    expect(listVersions(db, anchor.id).map((v) => v.number)).toEqual([1, 2]);
    expect(openThreads(set.id)).toEqual([]);
  });

  test("Looks good on an archived or moved target: conflict target_archived or target_moved, and nothing changes", () => {
    const { anchor, agent, alex, set } = seed();
    // #2 lies in the target as a version but is no longer the favorite: without the check there would be pick, decision and thread.
    setFavorite(db, agent, set.id, 2);
    setFavorite(db, agent, set.id, 3);
    setAssetArchived(db, anchor.id, true);
    expect(() => decideSet(db, human(alex), set.id, pass(2))).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_archived" }),
    );
    expect(getCandidateSet(db, set.id)).toMatchObject({ favorite: 3, pick: 3, decision: null });

    setAssetArchived(db, anchor.id, false);
    moveAsset(db, anchor.id, createProject(db, { name: "Other" }).id);
    expect(() => decideSet(db, human(alex), set.id, pass(2))).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_moved" }),
    );
    expect(getCandidateSet(db, set.id)).toMatchObject({ favorite: 3, pick: 3, decision: null });
    expect(getAsset(db, anchor.id).currentVersion).toBe(3);
    expect(openThreads(set.id)).toEqual([]);
    expect(pickThreadOf(set.id)).toBeNull();
  });

  test("Take on a displaced pick makes its version current again, without a copy", () => {
    const { anchor, agent, bot, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    uploadToTarget(anchor.id, bot, 1);
    const result = decideSet(db, human(alex), set.id, take(2));
    expect(result.createdVersionIds).toEqual([]);
    expect(result.set).toMatchObject({ pick: 2, target: { version: 2, currentVersion: 2 } });
    expect(getAsset(db, anchor.id).currentVersion).toBe(2);
    expect(listVersions(db, anchor.id).map((v) => v.number)).toEqual([1, 2, 3]);
  });

  test("none resolves the open thread; a later picked of the same pick opens a new one", () => {
    const { agent, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(alex), set.id, take(3));
    const first = pickThreadOf(set.id) as string;

    decideSet(db, human(alex), set.id, { kind: "none", note: "not after all" });
    expect(getComment(db, first)).toMatchObject({
      state: "resolved",
      resolvedBy: { handle: "alex" },
    });
    expect(openThreads(set.id)).toEqual([]);

    decideSet(db, human(alex), set.id, pass(3));
    const second = pickThreadOf(set.id);
    expect(second).not.toBe(first);
    expect(getComment(db, second as string)).toMatchObject({ state: "open", version: 3 });
    expect(openThreads(set.id)).toEqual([
      { version: 3, body: pickThreadBody(3, 2), author: "alex" },
    ]);
  });

  test("an older open thread on the pick's version in the target stays and is not duplicated", () => {
    const { anchor, agent, anna, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(alex), set.id, take(3));
    // The state before ADR 0021: the thread was on the pick's version in the target (v3).
    deleteComment(db, { userId: alex.id, mayModerate: false }, pickThreadOf(set.id) as string);
    const old = createComment(
      db,
      { userId: alex.id, mayModerate: false },
      { assetId: anchor.id, version: 3, body: pickThreadBody(3, 2) },
    );
    db.update(schema.assets)
      .set({ setPickThreadId: old.id })
      .where(eq(schema.assets.id, set.id))
      .run();

    decideSet(db, human(anna), set.id, pass(3));
    expect(pickThreadOf(set.id)).toBe(old.id);
    expect(getComment(db, old.id)).toMatchObject({ state: "open" });
    expect(openThreads(set.id)).toEqual([]);
    expect(openThreads(anchor.id)).toEqual([
      { version: 3, body: pickThreadBody(3, 2), author: "alex" },
    ]);

    // Picking the favorite resolves it like any other.
    decideSet(db, human(anna), set.id, pass(2));
    expect(getComment(db, old.id)).toMatchObject({
      state: "resolved",
      resolvedBy: { handle: "anna" },
    });
    expect(openThreads(anchor.id)).toEqual([]);
    expect(openThreads(set.id)).toEqual([]);
  });

  test("an older open thread on the version of an earlier pick in the target is resolved and replaced on the new pick's candidate", () => {
    const { anchor, agent, anna, alex, set } = seed({ n: 4 });
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(alex), set.id, take(3));
    // The state before ADR 0021: the thread was on the pick's version in the target (v3).
    deleteComment(db, { userId: alex.id, mayModerate: false }, pickThreadOf(set.id) as string);
    const old = createComment(
      db,
      { userId: alex.id, mayModerate: false },
      { assetId: anchor.id, version: 3, body: pickThreadBody(3, 2) },
    );
    db.update(schema.assets)
      .set({ setPickThreadId: old.id })
      .where(eq(schema.assets.id, set.id))
      .run();

    // Another pick that is not the favorite either: the old thread does not belong to it.
    decideSet(db, human(anna), set.id, take(4));
    expect(getComment(db, old.id)).toMatchObject({
      state: "resolved",
      resolvedBy: { handle: "anna" },
    });
    expect(openThreads(anchor.id)).toEqual([]);
    expect(openThreads(set.id)).toEqual([
      { version: 4, body: pickThreadBody(4, 2), author: "anna" },
    ]);
    const current = pickThreadOf(set.id);
    expect(current).not.toBe(old.id);
    expect(getComment(db, current as string)).toMatchObject({ state: "open", version: 4 });
  });

  test("agents never decide: agent_decision_forbidden", () => {
    const { agent, set } = seed();
    for (const input of [take(1), pass(1), { kind: "none" as const }]) {
      expect(() => decideSet(db, agent, set.id, input)).toThrow(
        expect.objectContaining({ code: "forbidden", reason: "agent_decision_forbidden" }),
      );
    }
    expect(getCandidateSet(db, set.id).decision).toBeNull();
  });

  test("decide queues the jobs of a new version", () => {
    const { alex, set } = seed();
    const before = db.select().from(schema.jobs).all().length;
    const result = decide(db, human(alex), set.id, take(1));
    const added = db.select({ ref: schema.jobs.ref }).from(schema.jobs).all().slice(before);
    expect(added.map((j) => j.ref)).toContain(result.createdVersionIds[0]);
  });
});

describe("Decision picked approves (ADR 0025)", () => {
  test("Looks good: the pick's version is approved, the target's current version stays; the history names the human", () => {
    const { anchor, agent, bot, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    uploadToTarget(anchor.id, bot, 1);
    decideSet(db, human(alex), set.id, pass(2));
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 3, status: "draft" });
    expect(listVersions(db, anchor.id).map((v) => [v.number, v.status])).toEqual([
      [1, "draft"],
      [2, "approved"],
      [3, "draft"],
    ]);
    expect(listStatusChanges(db, anchor.id, { version: 2 })).toMatchObject([
      { from: "draft", to: "approved", actor: { handle: "alex" } },
    ]);
  });

  test("version: if it matches, it is approved; if not, version_changed and nothing changes", () => {
    const { anchor, agent, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    expect(() => decideSet(db, human(alex), set.id, { ...pass(2), version: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "version_changed" }),
    );
    expect(getCandidateSet(db, set.id).decision).toBeNull();
    expect(listStatusChanges(db, anchor.id)).toEqual([]);
    decideSet(db, human(alex), set.id, { ...pass(2), version: 2 });
    expect(getAsset(db, anchor.id).status).toBe("approved");
  });

  test("an already approved version stays; the repetition writes no second entry", () => {
    const { anchor, agent, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    setVersionStatus(db, human(alex), anchor.id, 2, { status: "approved" });
    decideSet(db, human(alex), set.id, pass(2));
    decideSet(db, human(alex), set.id, take(2));
    expect(listStatusChanges(db, anchor.id, { version: 2 })).toHaveLength(1);
  });

  test("None fits, then Take: the version is approved", () => {
    const { anchor, agent, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(alex), set.id, { kind: "none", note: "no" });
    decideSet(db, human(alex), set.id, take(3));
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 3, status: "approved" });
    decideSet(db, human(alex), set.id, take(2));
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 2, status: "approved" });
  });

  test("also with the admin token (without a user): approved, author empty", () => {
    const { anchor, agent, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, { userId: null }, set.id, pass(2));
    expect(listStatusChanges(db, anchor.id, { version: 2 })).toMatchObject([
      { from: "draft", to: "approved", actor: null },
    ]);
  });
});

describe("Decision none", () => {
  test("with a pick: its version is rejected, with the note; the pick stays stored", () => {
    const { anchor, agent, bot, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    const { set: after } = decideSet(db, human(alex), set.id, {
      kind: "none",
      reasons: ["style", "detail", "style"],
      note: "Too much rust",
    });
    expect(after).toMatchObject({ pick: 2, favorite: 2 });
    expect(after.decision).toMatchObject({
      kind: "none",
      pick: { number: 2, version: 2 },
      reasons: ["style", "detail"],
      note: "Too much rust",
    });
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 2, status: "rejected" });
    expect(listStatusChanges(db, anchor.id, { version: 2 })).toMatchObject([
      { from: "draft", to: "rejected", reason: "Too much rust", actor: { handle: "alex" } },
    ]);

    // The agent sees the open decision on the set and the rejection on the target.
    const feedback = openFeedback(db, { userId: bot.id });
    expect(feedback.items.find((g) => g.assetId === set.id)?.decision).toMatchObject({
      kind: "none",
      pick: { number: 2 },
      favorite: 2,
    });
    expect(feedback.items.find((g) => g.assetId === anchor.id)?.rejection).toMatchObject({
      version: 2,
      reason: "Too much rust",
    });

    // A later picked of the same number approves it (ADR 0025).
    decideSet(db, human(alex), set.id, pass(2));
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 2, status: "approved" });
    expect(listStatusChanges(db, anchor.id, { version: 2 }).at(-1)).toMatchObject({
      from: "rejected",
      to: "approved",
      actor: { handle: "alex" },
    });
  });

  test("version: if it names the pick's version, it is rejected; if the agent moved the pick, version_changed and nothing changes (ADR 0025, addendum)", () => {
    const { anchor, agent, alex, set } = seed();
    setFavorite(db, agent, set.id, 2); // v2 in the target; the human sees it
    setFavorite(db, agent, set.id, 3); // the agent moves the favorite: v3, the pick follows
    expect(() =>
      decideSet(db, human(alex), set.id, { kind: "none", note: "no", version: 2 }),
    ).toThrow(expect.objectContaining({ code: "conflict", reason: "version_changed" }));
    expect(getCandidateSet(db, set.id).decision).toBeNull();
    expect(listStatusChanges(db, anchor.id)).toEqual([]);

    decideSet(db, human(alex), set.id, { kind: "none", note: "no", version: 3 });
    expect(getCandidateSet(db, set.id).decision).toMatchObject({ kind: "none" });
    expect(listVersions(db, anchor.id).map((v) => [v.number, v.status])).toEqual([
      [1, "draft"],
      [2, "draft"],
      [3, "rejected"],
    ]);
  });

  test("version without a pick: version_changed", () => {
    const { alex, set } = seed();
    expect(() => decideSet(db, human(alex), set.id, { kind: "none", version: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "version_changed" }),
    );
    expect(getCandidateSet(db, set.id).decision).toBeNull();
  });

  test("Looks good after None fits: the decision becomes picked, the version approved, no none stays open for the agent", () => {
    const { anchor, agent, bot, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(alex), set.id, { kind: "none", note: "no", version: 2 });
    decideSet(db, human(alex), set.id, { ...pass(2), version: 2 });
    expect(getCandidateSet(db, set.id).decision).toMatchObject({ kind: "picked" });
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 2, status: "approved" });
    const feedback = openFeedback(db, { userId: bot.id });
    expect(feedback.items.find((g) => g.assetId === set.id)?.decision?.kind).not.toBe("none");
    expect(feedback.items.find((g) => g.assetId === anchor.id)?.rejection ?? null).toBeNull();
  });

  test("without a pick: only the decision; a second none with another note does not fail on the rejection", () => {
    const { anchor, agent, alex, set } = seed();
    const plain = decideSet(db, human(alex), set.id, { kind: "none" });
    expect(plain.set.decision).toMatchObject({ kind: "none", pick: null, note: "" });
    expect(listVersions(db, anchor.id)).toHaveLength(1);

    const other = createCandidateSet(db, {
      project: set.projectId,
      name: "Run 2",
      target: anchor.id,
    });
    addCandidates(db, other.id, inputs(1, 80), agent.userId);
    setFavorite(db, agent, other.id, 1);
    decideSet(db, human(alex), other.id, { kind: "none", note: "first" });
    const second = decideSet(db, human(alex), other.id, { kind: "none", note: "then" });
    expect(second.set.decision?.note).toBe("then");
    expect(listStatusChanges(db, anchor.id, { version: 2 })).toHaveLength(1);
  });

  test("a moved target stays untouched; the decision still counts", () => {
    const { anchor, agent, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    moveAsset(db, anchor.id, createProject(db, { name: "Other" }).id);
    const { set: after } = decideSet(db, human(alex), set.id, { kind: "none", note: "no" });
    expect(after.decision).toMatchObject({ kind: "none", note: "no", pick: null });
    expect(getAsset(db, anchor.id).status).toBe("draft");
  });

  test("reasons and note as with the outcome: an unknown reason and a note that is too long are invalid", () => {
    const { alex, set } = seed();
    expect(() =>
      decideSet(db, human(alex), set.id, {
        kind: "none",
        reasons: ["bunt" as "style"],
      }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(() =>
      decideSet(db, human(alex), set.id, { kind: "none", note: "x".repeat(2001) }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
  });
});

describe("decided sets get no candidates", () => {
  test("addCandidates, a version on the set and an upload intent: set_decided, and nothing is created", () => {
    const { bot, alex, set } = seed();
    decideSet(db, human(alex), set.id, { kind: "none" });
    const decided = expect.objectContaining({ code: "conflict", reason: "set_decided" });
    expect(() => addCandidates(db, set.id, inputs(1, 90), bot.id)).toThrow(decided);
    expect(() =>
      createVersions(db, { kind: "version", assetId: set.id, version: inputs(1, 91)[0] as never }),
    ).toThrow(decided);
    const intent = createUploadIntent(db, {
      target: { kind: "candidate", setId: set.id },
      path: "neu.png",
      issuerKind: "session",
      issuedBy: bot.id,
      tokenId: null,
      sessionRef: "s",
    });
    let commits = 0;
    const upload = { sha256: sha(95), size: 1, mime: "image/png", commit: () => void commits++ };
    expect(() => fulfilUploadIntent(db, intent.id, upload, () => {}, new Date())).toThrow(decided);
    expect(commits).toBe(0);
    expect(listCandidates(db, set.id).items).toHaveLength(3);
  });
});

describe("open feedback", () => {
  const audit: AuditContext = {
    auth: "session",
    actorId: null,
    tokenId: null,
    via: "direct",
    requestId: null,
  };

  test("picked appears only in the window and not for one's own decision; none until the follow-up set", () => {
    const { agent, bot, alex, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, { ...human(alex), audit }, set.id, { kind: "picked", number: 2 });
    const at = getCandidateSet(db, set.id).decision?.at.getTime() ?? 0;

    const group = (f: ReturnType<typeof openFeedback>) => f.items.find((g) => g.assetId === set.id);
    expect(group(openFeedback(db, { userId: bot.id }))?.decision).toMatchObject({
      kind: "picked",
      pick: { number: 2, ref: "moonbase/anchor", version: 2 },
      favorite: 2,
      by: { handle: "alex" },
    });
    expect(group(openFeedback(db, { userId: bot.id, since: new Date(at + 1) }))).toBeUndefined();
    // Without `since` seven days.
    expect(
      group(openFeedback(db, { userId: bot.id, now: new Date(at + 8 * 86_400_000) })),
    ).toBeUndefined();
    // One's own decision is not feedback to oneself.
    expect(group(openFeedback(db, { userId: alex.id }))).toBeUndefined();

    // `none` stays open, also after the window, until a follow-up set follows.
    const other = createCandidateSet(db, {
      project: set.projectId,
      name: "Run 2",
      target: "moonbase/anchor",
    });
    addCandidates(db, other.id, inputs(1, 40), bot.id);
    decideSet(db, human(alex), other.id, { kind: "none", note: "no" });
    const later = new Date(Date.now() + 8 * 86_400_000);
    expect(
      openFeedback(db, { userId: bot.id, now: later }).items.find((g) => g.assetId === other.id)
        ?.decision,
    ).toMatchObject({ kind: "none", note: "no" });
    createCandidateSet(db, {
      project: set.projectId,
      name: "Run 3",
      provenance: { derivedFrom: [{ ref: `moonbase/${other.slug}`, number: 1 }] },
    });
    expect(
      openFeedback(db, { userId: bot.id, now: later }).items.find((g) => g.assetId === other.id),
    ).toBeUndefined();
  });
});

describe("Audit log", () => {
  const audit: AuditContext = {
    auth: "token",
    actorId: null,
    tokenId: null,
    via: "direct",
    requestId: "req-296",
  };
  const rows = () =>
    db
      .select({ action: schema.auditEvents.action, details: schema.auditEvents.details })
      .from(schema.auditEvents)
      .orderBy(asc(schema.auditEvents.id))
      .all();

  test("favorite without a target: asset.created and set.favorite_set; decision: set.decided with makeCurrent and the replaced one", () => {
    const { agent, alex, set } = seed({ target: false });
    setFavorite(db, { ...agent, audit }, set.id, 1);
    setFavorite(db, { ...agent, audit }, set.id, 2);
    decideSet(db, { ...human(alex), audit }, set.id, { kind: "none", note: "secret" });
    decideSet(db, { ...human(alex), audit }, set.id, pass(1));
    decideSet(db, { ...human(alex), audit }, set.id, take(2));
    const target = { assetId: expect.any(String), ref: "moonbase/anchor-2" };
    expect(rows()).toEqual([
      { action: "asset.created", details: { name: "Anchor", type: "other" } },
      {
        action: "set.favorite_set",
        details: {
          number: 1,
          target: { ...target, isNew: true },
          versionNumber: 1,
          created: true,
          previous: null,
        },
      },
      {
        action: "set.favorite_set",
        details: {
          number: 2,
          target: { ...target, isNew: false },
          versionNumber: 2,
          created: true,
          previous: 1,
        },
      },
      {
        action: "version.status_changed",
        details: expect.objectContaining({ number: 2, from: "draft", to: "rejected" }),
      },
      { action: "set.decided", details: { kind: "none", number: 2, reasons: [] } },
      {
        action: "version.status_changed",
        details: expect.objectContaining({ number: 1, from: "draft", to: "approved" }),
      },
      {
        action: "set.decided",
        details: {
          kind: "picked",
          number: 1,
          reasons: [],
          makeCurrent: false,
          target: { ...target, isNew: false },
          versionNumber: 1,
          replaced: { kind: "none", byId: alex.id },
        },
      },
      // "Take" of the rejected #2: current again and approved.
      {
        action: "version.status_changed",
        details: expect.objectContaining({ number: 2, from: "rejected", to: "approved" }),
      },
      {
        action: "set.decided",
        details: {
          kind: "picked",
          number: 2,
          reasons: [],
          makeCurrent: true,
          target: { ...target, isNew: false },
          versionNumber: 2,
          replaced: { kind: "picked", byId: alex.id },
        },
      },
    ]);
    // Never the note.
    expect(JSON.stringify(rows())).not.toContain("secret");
  });
});

test("favorite and pick do not count as kept: `counts.kept` stays 0", () => {
  const { agent, alex, set } = seed();
  setFavorite(db, agent, set.id, 1);
  const { set: after } = decideSet(db, human(alex), set.id, take(2));
  expect(after).not.toHaveProperty("outcome");
  expect(after.counts).toEqual({ total: 3, kept: 0 });
});

test('the pick cannot be kept, not even after "None fits"; a displaced favorite can', () => {
  const { agent, project, alex, set } = seed();
  const [, c2, c3] = listCandidates(db, set.id).items.map((c) => c.id);
  const keep = (id: string | undefined, name: string) =>
    promoteCandidates(db, human(alex), set.id, {
      ids: [id as string],
      target: { kind: "new-asset", name },
    });
  const assetNames = () => listAssets(db, { project: project.id }).items.map((a) => a.name);

  setFavorite(db, agent, set.id, 2);
  expect(() => keep(c2, "Copy")).toThrow(
    expect.objectContaining({ code: "conflict", message: expect.stringContaining("Candidate 2") }),
  );
  expect(assetNames()).not.toContain("Copy");
  expect(getCandidateSet(db, set.id).counts).toEqual({ total: 3, kept: 0 });

  // #3 displaces #2: now #2 can be kept, the new pick #3 cannot.
  setFavorite(db, agent, set.id, 3);
  expect(keep(c2, "Second").asset.name).toBe("Second");
  expect(() => keep(c3, "Third")).toThrow(expect.objectContaining({ code: "conflict" }));

  // With "None fits" the pick stays stored and its version in the target rejected: still no keeping.
  decideSet(db, human(alex), set.id, { kind: "none" });
  expect(() => keep(c3, "Third")).toThrow(expect.objectContaining({ code: "conflict" }));
  expect(getCandidateSet(db, set.id).counts).toEqual({ total: 3, kept: 1 });
  expect(assetNames()).not.toContain("Third");
});
