import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman, addMember as joinProject } from "../../test/humans.ts";
import { queryPlans } from "../../test/query-plan.ts";
import type { Anchor } from "../anchors.ts";
import { COMMENT_MAX_LENGTH, type ProjectRole, type UserKind } from "../index.ts";
import {
  type CommentActor,
  createAsset,
  createComment,
  createProject,
  createVersion,
  type Db,
  deleteComment,
  getAsset,
  getComment,
  inbox,
  listAssets,
  listComments,
  listUsers,
  openDb,
  registerBlob,
  removeMember,
  reopenComment,
  resolveComment,
  searchAssets,
  setAssetTags,
  updateComment,
} from "./index.ts";

let dataDir: string;
let db: Db;
beforeEach(() => {
  dataDir = join(mkdtempSync(join(tmpdir(), "kiste-comments-")), "data");
  db = openDb(dataDir);
});

const ADMIN_TOKEN: CommentActor = { userId: null, mayModerate: true };
const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
const names = (r: { items: { name: string }[] }) => r.items.map((a) => a.name);

/** Humans and agents with a capitalized display name ("Anna"), as the expectations read it. */
const addUser = (handle: string, options: { kind?: UserKind; isAdmin?: boolean } = {}) =>
  addHuman(db, handle, { name: handle[0]?.toUpperCase() + handle.slice(1), ...options });

/** Anchor with two versions, Cabin with three; plus an admin, a user and an agent. */
function seed() {
  const p = createProject(db, { name: "Moonbase" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const anchor = createAsset(db, { project: p.id, name: "Anchor" });
  const cabin = createAsset(db, { project: p.id, name: "Cabin" });
  for (let i = 0; i < 2; i++) createVersion(db, { assetId: anchor.id, files });
  for (let i = 0; i < 3; i++) createVersion(db, { assetId: cabin.id, files });
  return {
    project: p,
    anchor,
    cabin,
    alex: addUser("alex", { isAdmin: true }),
    anna: addMember(addUser("anna"), p.id),
    bot: addUser("comfy-bot", { kind: "agent" }),
  };
}

/** Makes the human join the project (mentions only work for participants, ADR 0016) and returns them. */
function addMember<T extends { id: string }>(
  user: T,
  projectId: string,
  role: ProjectRole = "editor",
): T {
  joinProject(db, projectId, user, role);
  return user;
}

const mentionRows = (commentId: string) =>
  db.$client
    .prepare("SELECT user_id FROM comment_mentions WHERE comment_id = ?")
    .all(commentId) as { user_id: string }[];

/** Sets `updated_at` far back, so an activity becomes visible for sure. */
function resetActivity(assetId: string) {
  db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(assetId);
}
const activity = (assetId: string) => getAsset(db, assetId).updatedAt.getTime();

describe("Creating and reading comments", () => {
  test("root comment on the current version, reply, author; admin token without author", () => {
    const { anchor, anna, bot } = seed();
    const root = createComment(db, anna.actor, { assetId: anchor.id, body: "Too dark" });
    expect(root).toMatchObject({
      assetId: anchor.id,
      version: 2,
      parentId: null,
      body: "Too dark",
      state: "open",
      author: { id: anna.id, handle: "anna", name: "Anna", kind: "human" },
      resolvedBy: null,
      resolvedAt: null,
      resolvedInVersion: null,
      editedAt: null,
      mentions: [],
    });

    const reply = createComment(db, bot.actor, {
      assetId: anchor.id,
      body: "I will brighten it",
      parentId: root.id,
    });
    expect(reply).toMatchObject({
      parentId: root.id,
      version: 2,
      state: null,
      author: { handle: "comfy-bot", kind: "agent" },
    });

    const old = createComment(db, ADMIN_TOKEN, { assetId: anchor.id, body: "Old", version: 1 });
    expect(old).toMatchObject({ version: 1, author: null, state: "open" });

    expect(listComments(db, anchor.id).items.map((c) => c.body)).toEqual([
      "Too dark",
      "I will brighten it",
      "Old",
    ]);
    expect(getComment(db, reply.id)).toEqual(reply);
    expect(() => getComment(db, "does-not-exist")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => listComments(db, "does-not-exist").items).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("invalid input", () => {
    const { project, anchor, cabin, anna } = seed();
    const root = createComment(db, anna.actor, { assetId: anchor.id, body: "Root" });
    const reply = createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "Reply",
      parentId: root.id,
    });
    const foreign = createComment(db, anna.actor, { assetId: cabin.id, body: "Foreign" });
    const empty = createAsset(db, { project: project.id, name: "Without Version" });
    const invalid = (input: Parameters<typeof createComment>[2]) =>
      expect(() => createComment(db, anna.actor, input)).toThrow(
        expect.objectContaining({ code: "invalid" }),
      );

    invalid({ assetId: anchor.id, body: "   \n" });
    invalid({ assetId: anchor.id, body: "x".repeat(COMMENT_MAX_LENGTH + 1) });
    invalid({ assetId: anchor.id, body: "Version does not exist", version: 3 });
    invalid({ assetId: empty.id, body: "No version" });
    invalid({ assetId: anchor.id, body: "One level", parentId: reply.id });
    invalid({ assetId: anchor.id, body: "Fremdes Asset", parentId: foreign.id });
    invalid({ assetId: anchor.id, body: "Unknown", parentId: "does-not-exist" });
    invalid({ assetId: anchor.id, body: "Other version", parentId: root.id, version: 1 });
    expect(() => createComment(db, anna.actor, { assetId: "does-not-exist", body: "x" })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(
      createComment(db, anna.actor, { assetId: anchor.id, body: "x".repeat(COMMENT_MAX_LENGTH) })
        .body,
    ).toHaveLength(COMMENT_MAX_LENGTH);
  });

  test("paged: all pages together give the whole list, even at the same time", () => {
    const { anchor, anna } = seed();
    const roots = Array.from({ length: 4 }, (_, i) =>
      createComment(db, anna.actor, { assetId: anchor.id, body: `Thread ${i}` }),
    );
    for (const root of roots) {
      createComment(db, anna.actor, { assetId: anchor.id, body: "Reply", parentId: root.id });
    }
    // Same time for all: the ID decides the order, the cursor carries both.
    db.$client.prepare("UPDATE comments SET created_at = 5000 WHERE asset_id = ?").run(anchor.id);
    const all = listComments(db, anchor.id).items.map((c) => c.id);
    expect(all).toHaveLength(8);

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = listComments(db, anchor.id, { limit: 3, cursor });
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items.map((c) => c.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all);
    // The last full page has no cursor anymore if nothing follows.
    expect(listComments(db, anchor.id, { limit: 8 }).nextCursor).toBeUndefined();
    expect(() => listComments(db, anchor.id, { cursor: "kaputt" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
  });

  test("filter by version and state; replies follow their thread", () => {
    const { anchor, anna } = seed();
    const v1 = createComment(db, anna.actor, { assetId: anchor.id, body: "v1", version: 1 });
    const open = createComment(db, anna.actor, { assetId: anchor.id, body: "open" });
    createComment(db, anna.actor, { assetId: anchor.id, body: "Reply open", parentId: open.id });
    const done = createComment(db, anna.actor, { assetId: anchor.id, body: "resolved" });
    createComment(db, anna.actor, { assetId: anchor.id, body: "Reply res.", parentId: done.id });
    resolveComment(db, anna.actor, done.id);

    const bodies = (filter: Parameters<typeof listComments>[2]) =>
      listComments(db, anchor.id, filter).items.map((c) => c.body);
    expect(bodies({ version: 1 })).toEqual(["v1"]);
    expect(bodies({ version: 2 })).toEqual(["open", "Reply open", "resolved", "Reply res."]);
    expect(bodies({ version: 9 })).toEqual([]);
    expect(bodies({ state: "open" })).toEqual(["v1", "open", "Reply open"]);
    expect(bodies({ state: "resolved" })).toEqual(["resolved", "Reply res."]);
    expect(bodies({ state: "open", version: 1 })).toEqual([v1.body]);
  });
});

describe("@mentions", () => {
  test("@alex creates an entry, @unknown does not; editing replaces the set", () => {
    const { anchor, anna, alex, bot } = seed();
    const c = createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "@alex take a look, @unknown too",
    });
    expect(mentionRows(c.id)).toEqual([{ user_id: alex.id }]);
    expect(c.mentions).toEqual(["alex"]);

    const upper = createComment(db, anna.actor, { assetId: anchor.id, body: "@Alex big" });
    expect(upper.mentions).toEqual(["alex"]);

    const edited = updateComment(db, anna.actor, c.id, "Rather @comfy-bot and @anna");
    expect(edited.mentions).toEqual(["anna", "comfy-bot"]);
    expect(
      mentionRows(c.id)
        .map((r) => r.user_id)
        .sort(),
    ).toEqual([anna.id, bot.id].sort());

    updateComment(db, anna.actor, c.id, "Nobody anymore");
    expect(mentionRows(c.id)).toEqual([]);
  });

  test("the same parser as the web UI: not in code, addresses and package names, no falling back", () => {
    const { anchor, anna, alex } = seed();
    const c = createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "`@alex` https://x.de/@alex @robin_x @kiste/core\n\n```\n@anna\n```",
    });
    expect(c.mentions).toEqual([]);
    expect(mentionRows(c.id)).toEqual([]);
    const edited = updateComment(db, anna.actor, c.id, `${c.body}\n\nAber @alex.`);
    expect(edited.mentions).toEqual(["alex"]);
    expect(mentionRows(c.id)).toEqual([{ user_id: alex.id }]);
  });

  /** A comment without IDs and times: what remains must not reveal which handle was behind it. */
  const shape = (c: ReturnType<typeof createComment>) => ({
    ...c,
    id: "<id>",
    body: "<text>",
    createdAt: "<zeit>",
    editedAt: null,
  });

  test("no echo: a member of other projects only, an unknown handle and a disabled account stay text", () => {
    const { anchor, anna } = seed();
    const other = createProject(db, { name: "Another" });
    const fremd = addUser("fremd");
    joinProject(db, other.id, fremd, "editor");
    joinProject(db, anchor.projectId, addHuman(db, "weg", { disabled: true }), "editor");
    const answers = ["@fremd", "@niemand", "@weg"].map((body) =>
      createComment(db, anna.actor, { assetId: anchor.id, body }),
    );
    for (const c of answers) {
      expect(c.mentions).toEqual([]);
      expect(mentionRows(c.id)).toEqual([]);
    }
    const [first, ...rest] = answers.map(shape);
    for (const other of rest) expect(other).toEqual(first);
    expect(inbox(db, { userId: fremd.id, side: "me" }).items).toEqual([]);
  });

  test("effective: member of any role, global admin without membership and agent; `mentioned` in the inbox", () => {
    const { anchor, anna, alex, bot } = seed();
    const vera = addMember(addUser("vera"), anchor.projectId, "viewer");
    const c = createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "@vera @alex @comfy-bot please",
    });
    expect(c.mentions).toEqual(["alex", "comfy-bot", "vera"]);
    for (const user of [vera, alex, bot]) {
      const entries = inbox(db, { userId: user.id, side: "me" }).items;
      expect(entries.map((e) => [e.assetId, e.reasons.includes("mentioned")])).toEqual([
        [anchor.id, true],
      ]);
    }
  });

  test("editing resolves again by the same rule: removed ones stay in old comments, new ones work only after a change", () => {
    const { anchor, anna } = seed();
    const ben = addMember(addUser("ben"), anchor.projectId);
    const cleo = addUser("cleo");
    const old = createComment(db, anna.actor, { assetId: anchor.id, body: "@ben @cleo" });
    expect(old.mentions).toEqual(["ben"]);

    removeMember(db, anchor.projectId, ben.id);
    joinProject(db, anchor.projectId, cleo, "commenter");
    // Read unchanged: as stored.
    expect(getComment(db, old.id).mentions).toEqual(["ben"]);
    // The same text again changes nothing.
    expect(updateComment(db, anna.actor, old.id, "@ben @cleo").mentions).toEqual(["ben"]);
    // A changed text resolves again: ben no longer works, cleo now does.
    expect(updateComment(db, anna.actor, old.id, "@ben @cleo !").mentions).toEqual(["cleo"]);
  });

  test("EXPLAIN QUERY PLAN: `saveMentions` checks membership via the primary key of `project_members`", () => {
    const { anchor, anna } = seed();
    // Only the mention check (alias `m`); the author's role (`actingRoleLookup`) reads `project_members` too.
    const plans = queryPlans(db, /FROM project_members m\b/, () => {
      const c = createComment(db, anna.actor, { assetId: anchor.id, body: "@anna @alex" });
      updateComment(db, anna.actor, c.id, "@anna and @comfy-bot");
    });
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan).toMatch(/sqlite_autoindex_project_members_1/);
      expect(plan).not.toMatch(/SCAN m\b|SCAN project_members/);
    }
  });
});

describe("Rights", () => {
  test("edit and delete own ones; others' only as admin or with the admin token", () => {
    const { anchor, anna, alex, bot } = seed();
    const mine = createComment(db, anna.actor, { assetId: anchor.id, body: "by Anna" });
    const forbidden = expect.objectContaining({ code: "forbidden" });

    expect(() => updateComment(db, bot.actor, mine.id, "hijacked")).toThrow(forbidden);
    expect(() => deleteComment(db, bot.actor, mine.id)).toThrow(forbidden);
    expect(getComment(db, mine.id).body).toBe("by Anna");

    const edited = updateComment(db, anna.actor, mine.id, "by Anna, corrected");
    expect(edited.body).toBe("by Anna, corrected");
    expect(edited.editedAt).toBeInstanceOf(Date);

    expect(updateComment(db, alex.actor, mine.id, "by the admin").body).toBe("by the admin");
    expect(updateComment(db, ADMIN_TOKEN, mine.id, "by the token").body).toBe("by the token");

    // Comments of the admin token have no author; only admins may change them.
    const token = createComment(db, ADMIN_TOKEN, { assetId: anchor.id, body: "Token" });
    expect(() => updateComment(db, anna.actor, token.id, "x")).toThrow(forbidden);
    deleteComment(db, alex.actor, token.id);
    deleteComment(db, ADMIN_TOKEN, mine.id);
    expect(listComments(db, anchor.id).items).toEqual([]);

    expect(() => updateComment(db, anna.actor, "does-not-exist", "x")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("`edited_by`: who changes the text; admin token and unchanged text give no author", () => {
    const { anchor, anna, alex } = seed();
    const mine = createComment(db, anna.actor, { assetId: anchor.id, body: "by Anna" });
    expect(mine).toMatchObject({ editedAt: null, editedBy: null });

    // Unchanged text: nothing set.
    expect(updateComment(db, alex.actor, mine.id, "by Anna")).toMatchObject({
      editedAt: null,
      editedBy: null,
    });
    // An admin edits someone else's comment: they are in `editedBy`, the author stays.
    const byAdmin = updateComment(db, alex.actor, mine.id, "by the admin");
    expect(byAdmin).toMatchObject({
      author: { id: anna.id },
      editedBy: { id: alex.id, handle: "alex", name: "Alex", kind: "human" },
    });
    expect(byAdmin.editedAt).toBeInstanceOf(Date);
    expect(getComment(db, mine.id).editedBy).toMatchObject({ id: alex.id });
    // Unchanged also leaves the last author in place.
    expect(updateComment(db, anna.actor, mine.id, "by the admin").editedBy).toMatchObject({
      id: alex.id,
    });

    const byToken = updateComment(db, ADMIN_TOKEN, mine.id, "by the token");
    expect(byToken).toMatchObject({ author: { id: anna.id }, editedBy: null });
    expect(byToken.editedAt).toBeInstanceOf(Date);
  });

  test("a root comment takes its own replies and their mentions along when deleted", () => {
    const { anchor, anna, bot } = seed();
    const root = createComment(db, anna.actor, { assetId: anchor.id, body: "@comfy-bot please" });
    const reply = createComment(db, bot.actor, {
      assetId: anchor.id,
      body: "@anna erledigt",
      parentId: root.id,
    });
    const other = createComment(db, anna.actor, { assetId: anchor.id, body: "stays" });

    // Its author deletes a reply alone like any own comment.
    deleteComment(db, bot.actor, reply.id);
    expect(listComments(db, anchor.id).items.map((c) => c.id)).toEqual([root.id, other.id]);

    createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "@comfy-bot neu",
      parentId: root.id,
    });
    deleteComment(db, anna.actor, root.id);
    expect(listComments(db, anchor.id).items.map((c) => c.id)).toEqual([other.id]);
    expect(db.$client.prepare("SELECT count(*) AS n FROM comment_mentions").get()).toEqual({
      n: 0,
    });
  });

  test("root comment with others' replies: conflict without admin and nothing deleted", () => {
    const { anchor, anna, bot } = seed();
    const conflict = expect.objectContaining({ code: "conflict" });
    const root = createComment(db, anna.actor, { assetId: anchor.id, body: "@comfy-bot please" });
    createComment(db, anna.actor, { assetId: anchor.id, body: "eigene", parentId: root.id });
    createComment(db, bot.actor, { assetId: anchor.id, body: "@anna fremde", parentId: root.id });
    const before = listComments(db, anchor.id).items;
    const mentions = db.$client.prepare("SELECT count(*) AS n FROM comment_mentions").get();

    expect(() => deleteComment(db, anna.actor, root.id)).toThrow(conflict);
    expect(listComments(db, anchor.id).items).toEqual(before);
    expect(db.$client.prepare("SELECT count(*) AS n FROM comment_mentions").get()).toEqual(
      mentions,
    );

    // A reply of the admin token (without author) counts as foreign too.
    const second = createComment(db, anna.actor, { assetId: anchor.id, body: "zweiter" });
    createComment(db, ADMIN_TOKEN, { assetId: anchor.id, body: "Token", parentId: second.id });
    expect(() => deleteComment(db, anna.actor, second.id)).toThrow(conflict);
    expect(listComments(db, anchor.id).items).toHaveLength(5);
  });

  test("admins delete a root comment with all replies", () => {
    const { anchor, anna, bot, alex } = seed();
    for (const admin of [alex.actor, ADMIN_TOKEN]) {
      const root = createComment(db, anna.actor, { assetId: anchor.id, body: "Root" });
      createComment(db, anna.actor, { assetId: anchor.id, body: "@alex", parentId: root.id });
      createComment(db, bot.actor, { assetId: anchor.id, body: "@anna", parentId: root.id });
      createComment(db, ADMIN_TOKEN, { assetId: anchor.id, body: "Token", parentId: root.id });
      deleteComment(db, admin, root.id);
      expect(listComments(db, anchor.id).items).toEqual([]);
      expect(db.$client.prepare("SELECT count(*) AS n FROM comment_mentions").get()).toEqual({
        n: 0,
      });
    }
  });
});

describe("Resolving and reopening", () => {
  test("with a reference to a newer version; a version of another asset is invalid", () => {
    const { anchor, cabin, anna, bot } = seed();
    const c = createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "Chain missing",
      version: 1,
    });

    const resolved = resolveComment(db, bot.actor, c.id, { version: 2 });
    expect(resolved).toMatchObject({
      state: "resolved",
      resolvedBy: { handle: "comfy-bot", kind: "agent" },
      resolvedInVersion: 2,
    });
    expect(resolved.resolvedAt).toBeInstanceOf(Date);
    expect(getComment(db, c.id).resolvedInVersion).toBe(2);

    // Version 3 exists only for the cabin.
    expect(cabin.id).not.toBe(anchor.id);
    expect(() => resolveComment(db, bot.actor, c.id, { version: 3 })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(getComment(db, c.id).resolvedInVersion).toBe(2);

    // Without a version, by the admin token
    const again = resolveComment(db, ADMIN_TOKEN, c.id);
    expect(again).toMatchObject({ state: "resolved", resolvedBy: null, resolvedInVersion: null });

    const reopened = reopenComment(db, ADMIN_TOKEN, c.id);
    expect(reopened).toMatchObject({
      state: "open",
      resolvedBy: null,
      resolvedAt: null,
      resolvedInVersion: null,
    });
    expect(reopenComment(db, ADMIN_TOKEN, c.id)).toEqual(reopened);
  });

  test("`reopened_by`: who reopens; an open comment stays unchanged and sets nothing", () => {
    const { anchor, anna, bot } = seed();
    const c = createComment(db, anna.actor, { assetId: anchor.id, body: "Chain missing" });
    const stored = () =>
      db.$client.prepare("SELECT reopened_by, reopened_at FROM comments WHERE id = ?").get(c.id);

    expect(reopenComment(db, bot.actor, c.id)).toEqual(getComment(db, c.id));
    expect(stored()).toEqual({ reopened_by: null, reopened_at: null });

    resolveComment(db, bot.actor, c.id);
    reopenComment(db, anna.actor, c.id);
    expect(stored()).toEqual({ reopened_by: anna.id, reopened_at: expect.any(Number) });

    resolveComment(db, bot.actor, c.id);
    reopenComment(db, ADMIN_TOKEN, c.id);
    expect(stored()).toMatchObject({ reopened_by: null });
  });

  test("fixed in a version older than the commented one: invalid with its own reason", () => {
    const { cabin, anna } = seed();
    const c = createComment(db, anna.actor, { assetId: cabin.id, body: "Door sticks", version: 2 });
    expect(() => resolveComment(db, anna.actor, c.id, { version: 1 })).toThrow(
      expect.objectContaining({ code: "invalid", reason: "fixed_in_before_comment" }),
    );
    expect(getComment(db, c.id)).toMatchObject({ state: "open", resolvedInVersion: null });
    // The commented version itself is allowed (the change came without a new version), a later one anyway.
    expect(resolveComment(db, anna.actor, c.id, { version: 2 }).resolvedInVersion).toBe(2);
    expect(resolveComment(db, anna.actor, c.id, { version: 3 }).resolvedInVersion).toBe(3);
  });

  test("replies have no state", () => {
    const { anchor, anna } = seed();
    const root = createComment(db, anna.actor, { assetId: anchor.id, body: "Root" });
    const reply = createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "Reply",
      parentId: root.id,
    });
    const invalid = expect.objectContaining({ code: "invalid" });
    expect(() => resolveComment(db, anna.actor, reply.id)).toThrow(invalid);
    expect(() => reopenComment(db, ADMIN_TOKEN, reply.id)).toThrow(invalid);
  });
});

describe("Open comments on the asset and in search", () => {
  test("counts open root comments; filter openComments", () => {
    const { anchor, cabin, anna } = seed();
    const a = createComment(db, anna.actor, { assetId: anchor.id, body: "one" });
    createComment(db, anna.actor, { assetId: anchor.id, body: "two", version: 1 });
    createComment(db, anna.actor, { assetId: anchor.id, body: "Reply", parentId: a.id });
    const k = createComment(db, anna.actor, { assetId: cabin.id, body: "Cabin" });
    resolveComment(db, anna.actor, k.id);

    expect(getAsset(db, anchor.id).openComments).toBe(2);
    expect(getAsset(db, cabin.id).openComments).toBe(0);
    expect(Object.fromEntries(listAssets(db).items.map((x) => [x.name, x.openComments]))).toEqual({
      Anchor: 2,
      Cabin: 0,
    });

    const hits = searchAssets(db, { sort: "name" }).items;
    expect(hits.map((h) => [h.name, h.openComments])).toEqual([
      ["Anchor", 2],
      ["Cabin", 0],
    ]);
    expect(names(searchAssets(db, { openComments: true }))).toEqual(["Anchor"]);
    expect(names(searchAssets(db, { openComments: false }))).toEqual(["Cabin"]);

    resolveComment(db, anna.actor, a.id);
    expect(getAsset(db, anchor.id).openComments).toBe(1);
    reopenComment(db, ADMIN_TOKEN, k.id);
    expect(names(searchAssets(db, { openComments: true, sort: "name" }))).toEqual([
      "Anchor",
      "Cabin",
    ]);
  });

  test("full text finds words from comments and follows editing and deleting", () => {
    const { anchor, anna } = seed();
    const c = createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "The **Windlass** is too <b>short</b>",
    });
    const reply = createComment(db, anna.actor, {
      assetId: anchor.id,
      body: "Rust would be nice",
      parentId: c.id,
    });

    expect(names(searchAssets(db, { q: "windlass" }))).toEqual(["Anchor"]);
    expect(names(searchAssets(db, { q: "rust" }))).toEqual(["Anchor"]);
    const [hit] = searchAssets(db, { q: "short" }).items;
    expect(hit?.highlights?.comments).toContain("&lt;b&gt;<mark>short</mark>&lt;/b&gt;");

    // Resolved comments stay searchable.
    resolveComment(db, anna.actor, c.id);
    expect(names(searchAssets(db, { q: "windlass" }))).toEqual(["Anchor"]);

    updateComment(db, anna.actor, c.id, "The winch fits");
    expect(names(searchAssets(db, { q: "windlass" }))).toEqual([]);
    expect(names(searchAssets(db, { q: "fits" }))).toEqual(["Anchor"]);

    deleteComment(db, anna.actor, reply.id);
    expect(names(searchAssets(db, { q: "rust" }))).toEqual([]);
  });
});

describe("Activity (updated_at)", () => {
  test("creating, resolving, reopening and tag changes count; editing and deleting do not", () => {
    const { anchor, anna } = seed();
    const bumps = (action: () => unknown) => {
      resetActivity(anchor.id);
      action();
      return activity(anchor.id) > 1000;
    };

    let id = "";
    expect(
      bumps(() => {
        id = createComment(db, anna.actor, { assetId: anchor.id, body: "neu" }).id;
      }),
    ).toBe(true);
    expect(
      bumps(() => createComment(db, anna.actor, { assetId: anchor.id, body: "re", parentId: id })),
    ).toBe(true);
    expect(bumps(() => resolveComment(db, anna.actor, id))).toBe(true);
    expect(bumps(() => reopenComment(db, ADMIN_TOKEN, id))).toBe(true);
    expect(bumps(() => reopenComment(db, ADMIN_TOKEN, id))).toBe(false); // already open
    expect(bumps(() => updateComment(db, anna.actor, id, "changed"))).toBe(false);
    expect(bumps(() => setAssetTags(db, anchor.id, ["ship"]))).toBe(true);
    expect(bumps(() => setAssetTags(db, anchor.id, ["Ship"]))).toBe(false); // gleiche Tags
    expect(bumps(() => deleteComment(db, anna.actor, id))).toBe(false);
  });

  test("sort order `updated` follows activity", () => {
    const { anchor, cabin, anna } = seed();
    resetActivity(anchor.id);
    db.$client.prepare("UPDATE assets SET updated_at = 2000 WHERE id = ?").run(cabin.id);
    expect(names(searchAssets(db, { sort: "updated" }))).toEqual(["Cabin", "Anchor"]);
    createComment(db, anna.actor, { assetId: anchor.id, body: "frisch" });
    expect(names(searchAssets(db, { sort: "updated" }))).toEqual(["Anchor", "Cabin"]);
  });
});

describe("Anchored comments (F-53, ADR 0013)", () => {
  const files = {
    image: { path: "anchor.png", mime: "image/png" },
    video: { path: "flug.mp4", mime: "video/mp4" },
    audio: { path: "motor.wav", mime: "audio/wav" },
    markdown: { path: "notizen.md", mime: "text/markdown" },
    json: { path: "werte.json", mime: "application/json" },
    glb: { path: "hull.glb", mime: "model/gltf-binary" },
    blend: { path: "ship.blend", mime: "application/octet-stream" },
    obj: { path: "miniatur.obj", mime: "application/octet-stream" },
    stl: { path: "miniatur.stl", mime: "model/stl" },
    archive: { path: "paket.zip", mime: "application/zip" },
  };
  const point: Anchor = { kind: "point", x: 0.61, y: 0.56 };
  const surface: Anchor = {
    kind: "surface",
    position: [1.24, 0.31, -0.4],
    normal: [0, 1, 0],
    node: "Hull_Aft",
    camera: { position: [3, 2, 5], target: [0, 0, 0], fov: 45 },
  };

  let blobs = 0;
  const blob = (mime: string) => {
    const sha256 = (++blobs).toString(16).padStart(64, "0");
    registerBlob(db, { sha256, size: 1, mime });
    return sha256;
  };
  /** Asset with one version from `file`, plus renditions (kind and MIME type) and metadata. */
  function assetWith(
    project: string,
    name: string,
    file: { path: string; mime: string },
    options: {
      renditions?: { kind: string; mime: string }[];
      metadata?: Record<string, unknown>;
    } = {},
  ) {
    const asset = createAsset(db, { project, name });
    createVersion(db, {
      assetId: asset.id,
      files: [{ path: file.path, sha256: blob(file.mime), role: "main" }],
      renditions: (options.renditions ?? []).map((r) => ({ kind: r.kind, sha256: blob(r.mime) })),
      metadata: options.metadata,
    });
    return asset.id;
  }
  const GLB = "model/gltf-binary";
  function anchorSeed() {
    const base = seed();
    const make = (name: string, file: (typeof files)[keyof typeof files], options = {}) =>
      assetWith(base.project.id, name, file, options);
    return {
      ...base,
      ids: {
        image: make("Image", files.image),
        video: make("Video", files.video),
        audio: make("Audio", files.audio),
        markdown: make("Notes", files.markdown),
        json: make("Values", files.json),
        glb: make("Hull", files.glb),
        glbPreview: make("Hull with Preview", files.glb, {
          renditions: [{ kind: "preview-glb", mime: GLB }],
        }),
        blend: make("Ship without Preview", files.blend),
        obj: make("Miniature", files.obj),
        stl: make("Miniature Printed", files.stl),
        blendPreview: make("Ship", files.blend, {
          renditions: [{ kind: "preview-glb", mime: GLB }],
        }),
        archive: make("Package", files.archive),
        thumbed: make("Image with Thumbnail", files.image, {
          renditions: [{ kind: "thumb-1024", mime: "image/png" }],
        }),
      },
    };
  }
  const refused = expect.objectContaining({ code: "invalid", reason: "anchor_invalid" });

  test("every kind is accepted and is in the comment, in the lookup and in the list", () => {
    const { ids, anna } = anchorSeed();
    const accepted: [keyof typeof ids, Anchor][] = [
      ["image", point],
      ["image", { kind: "rect", x: 0.1, y: 0.2, w: 0.3, h: 0.4 }],
      ["image", { kind: "point", x: 0, y: 1 }],
      ["video", { kind: "point", x: 0.5, y: 0.5, t: 12.5 }],
      ["video", { kind: "time", from: 3 }],
      ["audio", { kind: "time", from: 42, to: 48 }],
      ["markdown", { kind: "lines", from: 12, to: 14, quote: "Rust on the shaft" }],
      ["json", { kind: "lines", from: 1 }],
      ["glb", surface],
      [
        "glb",
        {
          kind: "surface",
          position: [0, 0, 0],
          camera: { position: [1, 1, 1], target: [0, 0, 0], fov: 60 },
        },
      ],
      ["obj", surface], // the viewer shows OBJ and STL directly
      ["stl", surface],
      ["blendPreview", surface], // without `on`: the preview replaces the .blend
      ["blendPreview", { ...surface, on: "preview-glb" }],
      ["glbPreview", { ...surface, on: "preview-glb" }],
      ["thumbed", { ...point, on: "thumb-1024" }],
    ];
    for (const [asset, anchor] of accepted) {
      const created = createComment(db, anna.actor, {
        assetId: ids[asset],
        body: `Hier (${anchor.kind})`,
        anchor,
      });
      expect(created.anchor, `${asset} ${anchor.kind}`).toEqual(anchor);
      expect(getComment(db, created.id).anchor).toEqual(anchor);
      expect(listComments(db, ids[asset]).items.at(-1)?.anchor).toEqual(anchor);
    }
  });

  test("without an anchor everything stays as before: null, also for replies", () => {
    const { ids, anna } = anchorSeed();
    const root = createComment(db, anna.actor, { assetId: ids.image, body: "General" });
    const reply = createComment(db, anna.actor, {
      assetId: ids.image,
      body: "Reply",
      parentId: root.id,
    });
    for (const c of [root, reply]) expect(c).toMatchObject({ anchor: null, anchorPx: null });
  });

  test("wrong kind for the file type, values out of range and broken anchors: invalid, nothing stored", () => {
    const { ids, anna } = anchorSeed();
    const range: Anchor[] = [
      { kind: "point", x: 1.5, y: 0.5 },
      { kind: "point", x: -0.1, y: 0.5 },
      { kind: "point", x: 0.5, y: 1.01 },
      { kind: "rect", x: 0.5, y: 0.5, w: 1.2, h: 0.1 },
    ];
    const refusals: [string, keyof typeof ids, unknown][] = [
      ...range.map((a): [string, keyof typeof ids, unknown] => [
        `Bereich ${JSON.stringify(a)}`,
        "image",
        a,
      ]),
      ["lines on an image", "image", { kind: "lines", from: 1 }],
      ["point on a text", "markdown", point],
      ["rect on a video", "video", { kind: "rect", x: 0, y: 0, w: 0.5, h: 0.5 }],
      ["time on an image", "image", { kind: "time", from: 1 }],
      ["time on a text", "markdown", { kind: "time", from: 1 }],
      ["point on an audio", "audio", point],
      ["surface on an image", "image", surface],
      ["surface on a .blend without preview", "blend", surface],
      ["surface on a preview that does not exist", "blend", { ...surface, on: "preview-glb" }],
      ["point on a .blend, even with preview", "blendPreview", point],
      ["point on an OBJ", "obj", point],
      ["anchor on an archive", "archive", { kind: "lines", from: 1 }],
      ["time t on an image", "image", { ...point, t: 3 }],
      ["rendition that does not exist", "image", { ...point, on: "thumb-1024" }],
      ["negative time", "audio", { kind: "time", from: -1 }],
      ["end before start (time)", "audio", { kind: "time", from: 5, to: 4 }],
      ["line 0", "markdown", { kind: "lines", from: 0 }],
      ["line not an integer", "markdown", { kind: "lines", from: 1.5 }],
      ["end before start (lines)", "markdown", { kind: "lines", from: 5, to: 4 }],
      ["quote too long", "markdown", { kind: "lines", from: 1, quote: "x".repeat(501) }],
      [
        "field of view 0",
        "glb",
        { ...surface, camera: { position: [1, 1, 1], target: [0, 0, 0], fov: 0 } },
      ],
      [
        "field of view 180",
        "glb",
        { ...surface, camera: { position: [1, 1, 1], target: [0, 0, 0], fov: 180 } },
      ],
      ["position with two values", "glb", { ...surface, position: [1, 2] }],
      ["camera missing", "glb", { kind: "surface", position: [0, 0, 0] }],
      ["more than 2 KiB", "glb", { ...surface, node: "n".repeat(2100) }],
      ["unbekannte Art", "image", { kind: "circle", x: 0.5, y: 0.5 }],
      ["unbekanntes Feld", "image", { ...point, z: 1 }],
      ["y missing", "image", { kind: "point", x: 0.5 }],
      ["not an object", "image", "top left"],
      ["null", "image", null],
    ];
    for (const [label, asset, anchor] of refusals) {
      expect(
        () =>
          createComment(db, anna.actor, {
            assetId: ids[asset],
            body: "x",
            anchor: anchor as Anchor,
          }),
        label,
      ).toThrow(refused);
    }
    for (const id of Object.values(ids)) expect(listComments(db, id).items).toEqual([]);
  });

  test("the message names what fits the file type", () => {
    const { ids, anna } = anchorSeed();
    const message = (asset: keyof typeof ids, anchor: Anchor) => {
      try {
        createComment(db, anna.actor, { assetId: ids[asset], body: "x", anchor });
      } catch (err) {
        return (err as Error).message;
      }
      return "";
    };
    expect(message("image", { kind: "lines", from: 1 })).toMatch(/lines.*point, rect/s);
    expect(message("blend", surface)).toMatch(/preview-glb/);
    expect(message("image", { ...point, x: 2 })).toMatch(/x must be between 0 and 1/);
  });

  test("a reply carries no anchor", () => {
    const { ids, anna } = anchorSeed();
    const root = createComment(db, anna.actor, {
      assetId: ids.image,
      body: "Root",
      anchor: point,
    });
    expect(() =>
      createComment(db, anna.actor, {
        assetId: ids.image,
        body: "Reply",
        parentId: root.id,
        anchor: point,
      }),
    ).toThrow(refused);
    expect(listComments(db, ids.image).items.map((c) => c.id)).toEqual([root.id]);
  });

  test("the anchor is checked against the commented version, not against the current one", () => {
    const { project, anna } = anchorSeed();
    // Version 1 is an image, version 2 a text.
    const id = assetWith(project.id, "Changeable", files.image);
    createVersion(db, {
      assetId: id,
      files: [{ path: files.markdown.path, sha256: blob(files.markdown.mime), role: "main" }],
    });
    const comment = (version: number, anchor: Anchor) =>
      createComment(db, anna.actor, { assetId: id, version, body: "x", anchor });

    expect(comment(1, point).anchor).toEqual(point);
    expect(comment(2, { kind: "lines", from: 1 }).version).toBe(2);
    expect(() => comment(1, { kind: "lines", from: 1 })).toThrow(refused);
    expect(() => comment(2, point)).toThrow(refused);
  });

  test("image comments get pixels: from the extracted image size, otherwise from metadata.width/height", () => {
    const { project, anna } = anchorSeed();
    const sized = (name: string, metadata?: Record<string, unknown>) =>
      assetWith(project.id, name, files.image, { metadata });
    const px = (assetId: string, anchor: Anchor) =>
      createComment(db, anna.actor, { assetId, body: "x", anchor }).anchorPx;

    const read = sized("Extracted", { auto: { image: { width: 1024, height: 768 } } });
    expect(px(read, { kind: "point", x: 0.5, y: 0.25 })).toEqual({ x: 512, y: 192 });
    expect(px(read, { kind: "rect", x: 0.25, y: 0.5, w: 0.5, h: 0.25 })).toEqual({
      x: 256,
      y: 384,
      w: 512,
      h: 192,
    });
    // The edge is still inside the image: pixels 0 to width − 1.
    expect(px(read, { kind: "point", x: 1, y: 1 })).toEqual({ x: 1023, y: 767 });
    expect(px(read, { kind: "point", x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    // Rounding instead of truncating: 0.29 × 100 is 28.999999999999996.
    const small = sized("Small", { auto: { image: { width: 100, height: 100 } } });
    expect(px(small, { kind: "point", x: 0.29, y: 0.58 })).toEqual({ x: 29, y: 58 });

    const given = sized("Supplied", { width: 200, height: 100 });
    expect(px(given, { kind: "point", x: 0.5, y: 0.5 })).toEqual({ x: 100, y: 50 });
    // Extracted dimensions win over free metadata.
    const both = sized("Both", {
      width: 5,
      height: 5,
      auto: { image: { width: 40, height: 20 } },
    });
    expect(px(both, { kind: "point", x: 0.5, y: 0.5 })).toEqual({ x: 20, y: 10 });

    // No known size, broken size, other kinds, another file (`on`): no pixel value.
    expect(px(sized("Unknown"), point)).toBeNull();
    expect(px(sized("Null", { auto: { image: { width: 0, height: 0 } } }), point)).toBeNull();
    expect(px(sized("Text", { auto: { image: { width: "wide", height: 2 } } }), point)).toBeNull();
    const withThumb = assetWith(project.id, "Mit Thumbnail", files.image, {
      metadata: { auto: { image: { width: 64, height: 64 } } },
      renditions: [{ kind: "thumb-256", mime: "image/png" }],
    });
    expect(px(withThumb, { ...point, on: "thumb-256" })).toBeNull();
    expect(px(withThumb, point)).toEqual({ x: 39, y: 36 });
  });

  test("lines, times and surfaces have no pixels", () => {
    const { ids, anna } = anchorSeed();
    const lines = createComment(db, anna.actor, {
      assetId: ids.markdown,
      body: "x",
      anchor: { kind: "lines", from: 2 },
    });
    const surf = createComment(db, anna.actor, { assetId: ids.glb, body: "x", anchor: surface });
    const time = createComment(db, anna.actor, {
      assetId: ids.audio,
      body: "x",
      anchor: { kind: "time", from: 1 },
    });
    for (const c of [lines, surf, time]) expect(c.anchorPx).toBeNull();
  });

  test("the text can be changed, the anchor stays; resolving and reopening too", () => {
    const { ids, anna } = anchorSeed();
    const c = createComment(db, anna.actor, { assetId: ids.image, body: "Rust", anchor: point });
    expect(updateComment(db, anna.actor, c.id, "Lots of rust").anchor).toEqual(point);
    expect(resolveComment(db, anna.actor, c.id).anchor).toEqual(point);
    expect(reopenComment(db, ADMIN_TOKEN, c.id).anchor).toEqual(point);
  });

  test("the full text stays the text: quote and node name of the anchor are not in the index", () => {
    const { ids, anna } = anchorSeed();
    createComment(db, anna.actor, {
      assetId: ids.markdown,
      body: "Please shorten",
      anchor: { kind: "lines", from: 3, quote: "Crosswalk" },
    });
    createComment(db, anna.actor, { assetId: ids.glb, body: "Too narrow", anchor: surface });
    expect(names(searchAssets(db, { q: "crosswalk" }))).toEqual([]);
    expect(names(searchAssets(db, { q: "Hull_Aft" }))).toEqual([]);
    expect(names(searchAssets(db, { q: "shorten" }))).toEqual(["Notes"]);
  });
});

// Replays all migrations twice (up to 0006, then the rest); takes over 6 s on a slow runner.
test("update: the full-text index of an existing database is rebuilt with the comments column", {
  timeout: 30_000,
}, () => {
  // Database in the state before comments: only the migrations up to 0006.
  const migrations = fileURLToPath(new URL("../../drizzle", import.meta.url));
  const oldMigrations = mkdtempSync(join(tmpdir(), "kiste-migrations-"));
  cpSync(migrations, oldMigrations, { recursive: true });
  const journalPath = join(oldMigrations, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((e) => e.idx <= 6);
  writeFileSync(journalPath, JSON.stringify(journal));

  const oldDir = mkdtempSync(join(tmpdir(), "kiste-upgrade-"));
  const sqlite = new Database(join(oldDir, "kiste.db"));
  migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, description, created_at, updated_at)
      VALUES ('p1', 'old', 'Old', '', 0, 0);
    INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, created_at, updated_at)
      VALUES ('a1', 'p1', 'lighthouse', 'Lighthouse', 'White and red', 'image', 1, 0, 0);
    INSERT INTO search_docs (asset_id) VALUES ('a1');
    INSERT INTO asset_fts (rowid, name, description, tags, prompt)
      VALUES ((SELECT id FROM search_docs WHERE asset_id = 'a1'), 'Lighthouse', 'White and red', '', '');
  `);
  sqlite.close();

  const upgraded = openDb(oldDir);
  const columns = upgraded.$client.prepare("PRAGMA table_info(asset_fts)").all() as {
    name: string;
  }[];
  expect(columns.map((c) => c.name)).toEqual(["name", "description", "tags", "prompt", "comments"]);
  expect(names(searchAssets(upgraded, { q: "lighthouse" }))).toEqual(["Lighthouse"]);
  expect(names(searchAssets(upgraded, { q: "red" }))).toEqual(["Lighthouse"]);
});

test("listUsers: prefix on handle or name, case-insensitive, with kind", () => {
  addUser("alex", { isAdmin: true });
  addUser("anna");
  addUser("comfy-bot", { kind: "agent" });
  const handles = (prefix?: string) =>
    listUsers(db, { prefix, view: { kind: "all" } }).map((u) => u.handle);

  expect(handles()).toEqual(["alex", "anna", "comfy-bot"]);
  expect(handles("AL")).toEqual(["alex"]);
  expect(handles("@co")).toEqual(["comfy-bot"]);
  expect(handles("Comfy")).toEqual(["comfy-bot"]);
  expect(handles("%")).toEqual([]);
  expect(listUsers(db, { prefix: "comfy", view: { kind: "all" } })).toEqual([
    {
      id: expect.any(String),
      handle: "comfy-bot",
      name: "Comfy-bot",
      kind: "agent",
      lastActiveAt: null,
    },
  ]);
  expect(listUsers(db, { limit: 1, view: { kind: "all" } })).toHaveLength(1);
});
