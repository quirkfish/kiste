// Audit log (F-75, ADR 0018): writing, condensing, reading and pruning `audit_events`, plus the three assumptions of
// the design (upsert against the partial index, time filters via ID bounds, query plans).
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { desc } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { addHuman } from "../../test/humans.ts";
import {
  AUDIT_ACTIONS,
  AUDIT_CATALOG,
  type AuditAction,
  type AuditChangeAction,
  type AuditContext,
  type AuditDetailsMap,
  type AuditEvent,
  actionsWithPrefix,
  auditClassOf,
  idBoundary,
  idTimestamp,
  newId,
} from "../index.ts";
import {
  AUDIT_LOCK_WINDOW_MS,
  type AuditFilter,
  type AuditRow,
  assetTarget,
  configureAuditRetention,
  createApiToken,
  createAsset,
  createProject,
  createVersion,
  type Db,
  listAudit,
  listAuditQuery,
  openDb,
  projectTarget,
  pruneAudit,
  recordAccess,
  recordAudit,
  registerBlob,
  schema,
  tokenTarget,
  userTarget,
  versionTarget,
} from "./index.ts";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

// The clock in these tests only runs forward and starts in the future: `newId()` keeps the timestamp monotonic per
// process, so after setting the clock back an ID would carry a later timestamp than `Date.now()`, and `created_at`
// (from the ID) would differ from the set time.
let clock = Math.ceil((Date.now() + 365 * DAY) / DAY) * DAY;
function setClock(ms: number) {
  if (ms < clock) throw new Error("the clock only runs forward in the test");
  clock = ms;
  vi.setSystemTime(ms);
}
const advance = (ms: number) => setClock(clock + ms);
/** Jumps to the start of the next day (UTC); that also starts a new 10-minute window. */
const nextDay = () => setClock((Math.floor(clock / DAY) + 1) * DAY);

/** Deterministic randomness (LCG), so a red run is repeatable. */
function random(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state % n;
  };
}

const session = (actorId: string | null, requestId: string | null = null): AuditContext => ({
  auth: "session",
  actorId,
  tokenId: null,
  via: "direct",
  requestId,
});
const ADMIN: AuditContext = {
  auth: "admin",
  actorId: null,
  tokenId: null,
  via: "direct",
  requestId: null,
};

/** A change without `details` fields; the target type follows the catalog. */
function change(
  action: AuditChangeAction,
  projectId: string | null,
  targetId = "t1",
): AuditEvent<AuditChangeAction> {
  const type = AUDIT_CATALOG[action].target;
  return {
    action,
    projectId,
    target: type ? { type, id: targetId, ref: `ref-${targetId}` } : null,
    details: {},
  } as AuditEvent<AuditChangeAction>;
}
const download = (versionId: string, path = "a.png"): AuditEvent<"file.downloaded"> => ({
  action: "file.downloaded",
  projectId: "p1",
  target: { type: "version", id: versionId, ref: "p/a@1" },
  details: { number: 1, path },
});

let db: Db;
const rows = () => db.select().from(schema.auditEvents).orderBy(desc(schema.auditEvents.id)).all();

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  nextDay();
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-audit-")), "data"));
});
afterEach(() => {
  configureAuditRetention({ eventsDays: 0, accessDays: 90 });
});

describe("recordAudit", () => {
  test("writes a row with a snapshot of handle and token prefix", () => {
    const anna = addHuman(db, "anna");
    const { apiToken } = createApiToken(db, { userId: anna.id, name: "cli", scopes: ["read"] });
    const audit: AuditContext = {
      auth: "token",
      actorId: anna.id,
      tokenId: apiToken.id,
      via: "presigned",
      requestId: "req-1",
    };
    recordAudit(db, audit, () => ({
      action: "project.created",
      projectId: "p1",
      target: { type: "project", id: "p1", ref: "hull" },
      details: { name: "Hull", slug: "hull" },
    }));
    const [row] = rows();
    expect(row).toMatchObject({
      action: "project.created",
      auth: "token",
      actorId: anna.id,
      actorHandle: "anna",
      tokenId: apiToken.id,
      tokenPrefix: apiToken.prefix,
      via: "presigned",
      requestId: "req-1",
      projectId: "p1",
      targetType: "project",
      targetId: "p1",
      targetRef: "hull",
      details: { name: "Hull", slug: "hull" },
      count: 1,
      lastAt: null,
      dedupeKey: null,
      expiresAt: null,
    });
    expect(row?.createdAt.getTime()).toBe(idTimestamp(row?.id ?? ""));
    expect(row?.createdAt.getTime()).toBe(clock);
  });

  test("an unknown actor or token ID gives empty snapshots without an error", () => {
    recordAudit(db, { ...session("gone"), auth: "token", tokenId: "also-gone" }, () =>
      change("asset.archived", "p1"),
    );
    expect(rows()[0]).toMatchObject({
      actorId: "gone",
      actorHandle: null,
      tokenId: "also-gone",
      tokenPrefix: null,
    });
  });

  test("without a context it writes nothing and does not build the event", () => {
    const event = vi.fn(() => change("asset.archived", "p1"));
    recordAudit(db, undefined, event);
    expect(event).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  test("an access does not belong here: programming error", () => {
    const event = () => download("v1") as unknown as AuditEvent<AuditChangeAction>;
    expect(() => recordAudit(db, ADMIN, event)).toThrow(/recordAccess/);
    expect(() =>
      recordAccess(
        db,
        ADMIN,
        change("asset.archived", "p1") as unknown as AuditEvent<"file.downloaded">,
      ),
    ).toThrow(/recordAudit/);
    expect(rows()).toEqual([]);
  });

  test("the admin token and the system have neither user nor handle", () => {
    recordAudit(db, ADMIN, () => change("setup.completed", null));
    recordAudit(db, { ...ADMIN, auth: "system" }, () => ({
      action: "audit.pruned",
      projectId: null,
      target: null,
      details: { deleted: 3, olderThan: new Date(clock).toISOString() },
    }));
    expect(rows().map((r) => [r.auth, r.actorId, r.actorHandle, r.targetType])).toEqual([
      ["system", null, null, null],
      ["admin", null, null, "user"],
    ]);
  });
});

describe("Table", () => {
  test("has no foreign key and accepts unknown projects, users and targets", () => {
    expect(db.$client.prepare("PRAGMA foreign_key_list(audit_events)").all()).toEqual([]);
    recordAudit(db, session("no-user"), () => ({
      action: "member.added",
      projectId: "no-project",
      target: { type: "user", id: "no-target", ref: "@nobody" },
      details: { role: "viewer" },
    }));
    expect(rows()).toHaveLength(1);
  });

  test("has the six indexes from ADR 0018 and none on created_at", () => {
    const indexes = db.$client
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'audit_events' AND sql IS NOT NULL ORDER BY name",
      )
      .all() as { name: string; sql: string }[];
    expect(indexes.map((i) => i.name)).toEqual([
      "audit_action",
      "audit_actor",
      "audit_dedupe",
      "audit_expires",
      "audit_project",
      "audit_target",
    ]);
    expect(indexes.some((i) => i.sql.includes("created_at"))).toBe(false);
  });
});

describe("Source code", () => {
  const srcDir = fileURLToPath(new URL("..", import.meta.url));
  const sources = readdirSync(srcDir, { recursive: true, encoding: "utf8" })
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => ({ file: f, text: readFileSync(join(srcDir, f), "utf8") }));

  test("auditEvents occurs only in schema.ts and db/audit.ts (N-3: no list, search or inbox path)", () => {
    expect(sources.length).toBeGreaterThan(20);
    expect(
      sources
        .filter((s) => /auditEvents|audit_events/.test(s.text))
        .map((s) => s.file)
        .sort(),
    ).toEqual(["db/audit.ts", "db/schema.ts"]);
  });

  test("append-only: one delete (pruneAudit) and one upsert (recordAccess), otherwise no update or delete", () => {
    const audit = sources.find((s) => s.file === "db/audit.ts")?.text ?? "";
    const writes = sources.flatMap(({ file, text }) =>
      [...text.matchAll(/\.(update|delete)\(\s*(schema\.)?auditEvents\b/g)].map(
        (m) => `${file}: ${m[1]}`,
      ),
    );
    expect(writes).toEqual(["db/audit.ts: delete"]);
    expect(audit.match(/onConflictDoUpdate/g)).toHaveLength(1);
    expect(audit).toMatch(/set: \{ count: sql`\$\{auditEvents\.count\} \+ 1`, lastAt: /);
    const prune = audit.slice(audit.indexOf("export function pruneAudit"));
    expect(prune.indexOf(".delete(")).toBeGreaterThan(0);
    expect(prune.slice(0, prune.indexOf(".delete("))).toMatch(/lte\(auditEvents\.expiresAt, now\)/);
    for (const { file, text } of sources) {
      expect(text, file).not.toMatch(/(UPDATE|DELETE FROM)\s+[`"]?audit_events/i);
    }
  });
});

describe("recordAccess", () => {
  test("assumption 2a: the upsert runs against the partial index, rows without a key never collide", () => {
    recordAccess(db, session("u1"), download("v1"));
    advance(MINUTE);
    recordAccess(db, session("u1"), download("v1"));
    const [row] = rows();
    expect(rows()).toHaveLength(1);
    expect(row?.count).toBe(2);
    expect(row?.lastAt?.getTime()).toBe(clock);
    expect(row?.createdAt.getTime()).toBe(clock - MINUTE);
    expect(row?.dedupeKey).toMatch(/^[0-9a-f]{32}$/);

    recordAudit(db, session("u1"), () => change("asset.archived", "p1"));
    recordAudit(db, session("u1"), () => change("asset.archived", "p1"));
    expect(rows().filter((r) => r.dedupeKey === null)).toHaveLength(2);
  });

  test("new row for a new window, another actor, token, file or via; otherwise count + 1", () => {
    const user = session("u1");
    const token: AuditContext = { ...user, auth: "token", tokenId: "tok1" };
    recordAccess(db, user, download("v1"));
    recordAccess(db, user, download("v1"));
    recordAccess(db, session("u2"), download("v1"));
    recordAccess(db, token, download("v1"));
    recordAccess(db, { ...token, tokenId: "tok2" }, download("v1"));
    recordAccess(db, user, download("v1", "b.png"));
    recordAccess(db, user, {
      ...download("v1"),
      details: { number: 1, rendition: "thumb" },
    });
    recordAccess(db, { ...user, via: "presigned" }, download("v1"));
    recordAccess(db, user, download("v2"));
    recordAccess(db, ADMIN, download("v1"));
    recordAccess(db, user, { ...download("v1"), action: "download_url.issued" });
    expect(rows()).toHaveLength(10);
    advance(10 * MINUTE);
    recordAccess(db, user, download("v1"));
    expect(rows()).toHaveLength(11);
    expect(
      rows()
        .map((r) => r.count)
        .sort(),
    ).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2]);
  });

  test("with a window of one day two lockouts of the same day share a row", () => {
    const system: AuditContext = { ...ADMIN, auth: "system" };
    const locked = (userId: string): AuditEvent<"login.locked"> => ({
      action: "login.locked",
      projectId: null,
      target: { type: "user", id: userId, ref: "@anna" },
      details: { lockedUntil: new Date(clock + 15 * MINUTE).toISOString() },
    });
    recordAccess(db, system, locked("u1"), AUDIT_LOCK_WINDOW_MS);
    advance(10 * 60 * MINUTE);
    recordAccess(db, system, locked("u1"), AUDIT_LOCK_WINDOW_MS);
    recordAccess(db, system, locked("u2"), AUDIT_LOCK_WINDOW_MS);
    expect(rows().map((r) => [r.targetId, r.count])).toEqual([
      ["u2", 1],
      ["u1", 2],
    ]);
    nextDay();
    recordAccess(db, system, locked("u1"), AUDIT_LOCK_WINDOW_MS);
    expect(rows()).toHaveLength(3);
  });

  test("without a context it writes nothing", () => {
    recordAccess(db, undefined, download("v1"));
    expect(rows()).toEqual([]);
  });
});

describe("Retention", () => {
  test("accesses expire after 90 days, security and content never", () => {
    recordAccess(db, session("u1"), download("v1"));
    recordAudit(db, session("u1"), () => change("asset.archived", "p1"));
    recordAudit(db, session("u1"), () => change("user.admin_granted", null));
    const [admin, archived, access] = rows();
    expect(access?.expiresAt?.getTime()).toBe((access?.createdAt.getTime() ?? 0) + 90 * DAY);
    expect(archived?.expiresAt).toBeNull();
    expect(admin?.expiresAt).toBeNull();
  });

  test("configureAuditRetention affects only new rows", () => {
    recordAudit(db, session("u1"), () => change("asset.archived", "p1"));
    recordAccess(db, session("u1"), download("v1"));
    configureAuditRetention({ eventsDays: 30, accessDays: 7 });
    advance(10 * MINUTE);
    recordAudit(db, session("u1"), () => change("asset.unarchived", "p1"));
    recordAccess(db, session("u1"), download("v1"));
    const byAction = rows().map((r) => [
      r.action,
      r.expiresAt ? (r.expiresAt.getTime() - r.createdAt.getTime()) / DAY : null,
    ]);
    expect(byAction).toEqual([
      ["file.downloaded", 7],
      ["asset.unarchived", 30],
      ["file.downloaded", 90],
      ["asset.archived", null],
    ]);
    configureAuditRetention({ eventsDays: 0, accessDays: 0 });
    advance(10 * MINUTE);
    recordAccess(db, session("u1"), download("v1"));
    expect(rows()[0]?.expiresAt).toBeNull();
    expect(() => configureAuditRetention({ eventsDays: -1, accessDays: 90 })).toThrow();
    expect(() => configureAuditRetention({ eventsDays: 1.5, accessDays: 90 })).toThrow();
  });
});

describe("details", () => {
  test("over 4,096 bytes are replaced by { truncated: true }, without an error", () => {
    recordAudit(db, ADMIN, () => ({
      action: "project.created",
      projectId: "p1",
      target: { type: "project", id: "p1", ref: "p" },
      details: { name: "ä".repeat(2_100), slug: "p" }, // two bytes per character in UTF-8
    }));
    expect(rows()[0]?.details).toEqual({ truncated: true });
  });

  test("the worst case of every catalog action stays below 2,048 bytes", () => {
    const name = "n".repeat(200); // NAME_MAX_LENGTH
    const slug = "s".repeat(64); // slugify cuts to 64
    const handle = "h".repeat(32); // HANDLE_MAX_LENGTH
    const id = "0199cc1c-797b-7fff-bfff-ffffffffffff";
    const iso = "2026-10-21T12:34:56.789Z";
    const big = 999_999;
    const path = "p".repeat(1_024); // maximum length of a file path in the API
    const tags = Array.from({ length: 10 }, () => "t".repeat(60)); // AUDIT_TAGS_MAX, AUDIT_TAG_MAX_LENGTH
    const hundred = Array.from({ length: 100 }, () => big); // CANDIDATES_PER_REQUEST, the old basis (at most 100)
    const project = { projectId: id, projectSlug: slug };
    const outcome = { outcome: "refine" as const, byId: id };
    const worst: { [A in AuditAction]: AuditDetailsMap[A] } = {
      "project.created": { name, slug },
      "project.updated": {
        name: { from: name, to: name },
        slug: { from: slug, to: slug },
        color: { from: "violet", to: "cobalt" },
        description: true,
      },
      "project.archived": {},
      "project.unarchived": {},
      "project.deleted": {
        name,
        slug,
        assets: big,
        candidateSets: big,
        versions: big,
        comments: big,
        guestLinks: big,
        members: big,
        inGame: big,
        needed: big,
        files: big,
        bytes: Number.MAX_SAFE_INTEGER,
        tokensRevoked: big,
        tokensNarrowed: big,
        invitations: big,
      },
      "asset.created": { name, type: "model" },
      "asset.updated": {
        name: { from: name, to: name },
        slug: { from: slug, to: slug },
        type: { from: "image", to: "model" },
        description: true,
      },
      "asset.archived": {},
      "asset.unarchived": {},
      "asset.trashed": {},
      "asset.needed_set": { purpose: "itch" },
      "asset.needed_cleared": { purpose: "itch" },
      "asset.restored": {},
      "asset.purged": { name: "Anchor", versions: 2, reason: "admin" },
      "asset.deletion_suggested": { reason: "Duplicate" },
      "asset.deletion_suggestion_cleared": {},
      "asset.moved": {
        direction: "out",
        from: project,
        to: project,
        slugBefore: slug,
        slugAfter: slug,
      },
      "asset.tags_changed": { added: tags, removed: tags, addedCount: 100, removedCount: 100 },
      "version.created": {
        number: big,
        mainPath: path,
        sha256: "f".repeat(64),
        size: Number.MAX_SAFE_INTEGER,
        intentId: id,
      },
      "candidates.added": { count: 100, firstNumber: big, lastNumber: big },
      "candidate_set.created": {
        name,
        derivedFrom: 100,
        target: { assetId: id, ref: `${slug}/${slug}` },
      },
      "version.updated": { number: big, fields: ["note", "metadata", "metadata.auto"] },
      "version.made_current": { number: big, previousNumber: big },
      "version.rendition_added": {
        number: big,
        kind: "a".repeat(100),
        sha256: "f".repeat(64),
        mime: "application/octet-stream",
      },
      "version.renditions_regenerated": { number: big },
      "version.status_changed": { number: big, from: "review", to: "approved", statusChangeId: id },
      "candidates.promoted": {
        numbers: hundred,
        target: { assetId: id, ref: `${slug}/${slug}`, isNew: true },
        versionNumbers: hundred,
      },
      "set.outcome_set": {
        outcome: "refine",
        reasons: ["proportions", "style", "detail", "prompt", "technical"],
        basis: hundred,
        basisCount: 250,
        rejectAll: true,
        rejected: big,
        replaced: outcome,
      },
      "set.outcome_cleared": { previous: outcome },
      "set.favorite_set": {
        number: big,
        target: { assetId: id, ref: `${slug}/${slug}`, isNew: true },
        versionNumber: big,
        created: true,
        previous: big,
      },
      "set.decided": {
        kind: "none",
        number: big,
        reasons: ["proportions", "style", "detail", "prompt", "technical"],
        target: { assetId: id, ref: `${slug}/${slug}`, isNew: true },
        versionNumber: big,
        makeCurrent: false,
        replaced: { kind: "refine", byId: id },
      },
      "set.built": {
        number: big,
        target: { assetId: id, ref: `${slug}/${slug}` },
        versionNumber: big,
      },
      "usage.synced": { consumer: "c".repeat(64), added: big, removed: big, changed: big },
      "usage.consumer_removed": { consumer: "c".repeat(64), closed: big },
      "comment.deleted": {
        assetId: id,
        version: big,
        authorId: id,
        authorHandle: handle,
        replies: big,
      },
      "comment.edited_by_other": { assetId: id, authorId: id, authorHandle: handle },
      "comment.reopened": { assetId: id, previousResolvedById: id },
      "setup.completed": {},
      "password.changed": { endedSessions: big },
      "token.created": {
        name: "n".repeat(100), // TOKEN_NAME_MAX_LENGTH
        scopes: ["read", "write", "comment"],
        projectCount: 100,
        projectIds: Array.from({ length: 20 }, () => id), // AUDIT_TOKEN_PROJECTS_MAX
        expiresAt: iso,
        ownerHandle: handle,
      },
      "token.revoked": { name: "n".repeat(100), ownerHandle: handle },
      "agent.created": { name },
      "agent.renamed": { from: name, to: name },
      "user.created": { invitationId: id },
      "invitation.created": {
        expiresAt: iso,
        memberships: Array.from({ length: 20 }, () => ({
          projectId: id,
          role: "project_admin" as const,
        })), // AUDIT_MEMBERSHIPS_MAX
        membershipsCount: 100,
      },
      "invitation.revoked": {},
      "invitation.redeemed": { userId: id, memberships: 100 },
      "reset.issued": {
        linkId: id,
        expiresAt: iso,
        revokeTokens: true,
        revokedTokens: big,
        supersededLinks: big,
      },
      "reset.redeemed": { linkId: id, endedSessions: big },
      "user.renamed": { from: name, to: name },
      "user.disabled": {
        kind: "human",
        endedSessions: big,
        revokedLinks: big,
        revokedShareLinks: big,
      },
      "user.enabled": { kind: "agent" },
      "user.admin_granted": {},
      "user.admin_revoked": { revokedInvitations: big },
      "member.added": { role: "project_admin", invitationId: id },
      "member.role_changed": { from: "project_admin", to: "commenter" },
      "member.removed": { role: "project_admin" },
      "share_link.created": { versionNumber: big, expiresAt: iso },
      "share_link.revoked": {},
      "audit.pruned": { deleted: big, olderThan: iso },
      "login.locked": { lockedUntil: iso },
      "file.downloaded": { number: big, path },
      "download_url.issued": { number: big, path },
    };
    expect(Object.keys(worst).sort()).toEqual([...AUDIT_ACTIONS].sort());
    for (const [action, details] of Object.entries(worst)) {
      expect(Buffer.byteLength(JSON.stringify(details)), action).toBeLessThan(2_048);
    }
  });
});

describe("listAudit", () => {
  const PROJECTS = ["p1", "p2", "p3", null];
  const ACTORS = ["a1", "a2", "a3", null];
  const ACTIONS: AuditChangeAction[] = [
    "asset.archived",
    "asset.unarchived",
    "project.archived",
    "project.unarchived",
    "user.admin_granted",
    "invitation.revoked",
    "setup.completed",
  ];

  /** 260 rows spread over projects, actors, actions and targets; returns them newest first. */
  function seed(count = 260) {
    const pick = random(7);
    for (let i = 0; i < count; i++) {
      advance(pick(3));
      const actorId = ACTORS[pick(ACTORS.length)] ?? null;
      const action = ACTIONS[pick(ACTIONS.length)] as AuditChangeAction;
      recordAudit(db, actorId ? session(actorId) : ADMIN, () =>
        change(action, PROJECTS[pick(PROJECTS.length)] ?? null, `t${pick(3)}`),
      );
    }
    return rows();
  }

  const FILTERS = {
    projectId: () => ({ projectId: "p1" }),
    actorId: () => ({ actorId: "a1" }),
    target: () => ({ target: { type: "asset", id: "t1" } }),
    from: (all: AuditRow[]) => ({ from: at(all, 0.8) }),
    to: (all: AuditRow[]) => ({ to: at(all, 0.3) }),
    cursor: (all: AuditRow[]) => ({ cursor: all[40]?.id }),
  };
  /** A point in time at which the share `share` of the rows (newest first) lies. */
  const at = (all: AuditRow[], share: number) =>
    all[Math.floor(all.length * share)]?.createdAt ?? new Date(0);

  /** What the filters give in JavaScript. */
  function expected(all: AuditRow[], filter: AuditFilter) {
    const actions =
      filter.actions === undefined
        ? undefined
        : typeof filter.actions === "string"
          ? [filter.actions]
          : filter.actions;
    return all.filter(
      (r) =>
        (filter.projectId === undefined || r.projectId === filter.projectId) &&
        (filter.actorId === undefined || r.actorId === filter.actorId) &&
        (actions === undefined || actions.includes(r.action as AuditAction)) &&
        (filter.target === undefined ||
          (r.targetType === filter.target.type && r.targetId === filter.target.id)) &&
        (filter.from === undefined || r.createdAt.getTime() >= filter.from.getTime()) &&
        (filter.to === undefined || r.createdAt.getTime() < filter.to.getTime()) &&
        (filter.cursor === undefined || r.id < filter.cursor),
    );
  }

  test("every filter alone and in every combination, with one and several actions", () => {
    const all = seed();
    const names = Object.keys(FILTERS) as (keyof typeof FILTERS)[];
    const actionVariants: (AuditFilter["actions"] | undefined)[] = [
      undefined,
      "asset.archived",
      actionsWithPrefix("asset."),
    ];
    let checked = 0;
    for (let mask = 0; mask < 2 ** names.length; mask++) {
      for (const actions of actionVariants) {
        const filter: AuditFilter = { limit: 200, ...(actions ? { actions } : {}) };
        names.forEach((name, i) => {
          if (mask & (1 << i)) Object.assign(filter, FILTERS[name](all));
        });
        const want = expected(all, filter);
        const page = listAudit(db, filter);
        expect(page.items.map((r) => r.id)).toEqual(want.slice(0, 200).map((r) => r.id));
        expect(page.nextCursor).toBe(want.length > 200 ? want[199]?.id : undefined);
        checked++;
      }
    }
    expect(checked).toBe(192);
  });

  test("an action list is the union of the single actions, descending by id", () => {
    const all = seed();
    const list = listAudit(db, { actions: actionsWithPrefix("asset."), limit: 200 }).items;
    const single = actionsWithPrefix("asset.").flatMap(
      (action) => listAudit(db, { actions: action, limit: 200 }).items,
    );
    expect(list.map((r) => r.id)).toEqual(single.map((r) => r.id).sort((a, b) => (a < b ? 1 : -1)));
    expect(list.length).toBe(all.filter((r) => r.action.startsWith("asset.")).length);
    expect(listAudit(db, { actions: ["asset.archived"] })).toEqual(
      listAudit(db, { actions: "asset.archived" }),
    );
    expect(listAudit(db, { actions: [] })).toEqual({ items: [], nextCursor: undefined });
    expect(listAudit(db, { actions: actionsWithPrefix("nothing.") }).items).toEqual([]);
  });

  test("order and limit: default 50, at most 200, at least 1", () => {
    const all = seed();
    expect(listAudit(db).items.map((r) => r.id)).toEqual(all.slice(0, 50).map((r) => r.id));
    expect(listAudit(db, { limit: 500 }).items).toHaveLength(200);
    expect(listAudit(db, { limit: 0 }).items).toHaveLength(1);
    const ids = listAudit(db, { limit: 200 }).items.map((r) => r.id);
    expect(ids).toEqual([...ids].sort().reverse());
  });

  test("paging without duplicates and gaps, even if rows are added between the pages", () => {
    const all = seed(100);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = listAudit(db, { limit: 7, cursor });
      seen.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor;
      advance(1);
      recordAudit(db, ADMIN, () => change("asset.archived", "p1"));
    } while (cursor);
    expect(seen).toEqual(all.map((r) => r.id));
  });
});

describe("Time filters via ID bounds", () => {
  test("assumption 2b: equal to the comparison with created_at, also on the millisecond", () => {
    const pick = random(11);
    for (let i = 0; i < 2_000; i++) {
      // Many rows share a millisecond, with gaps in between: the edge cases.
      advance(pick(4) === 0 ? pick(3) : 0);
      recordAudit(db, ADMIN, () => change("asset.archived", "p1"));
    }
    const all = rows();
    for (const r of all) expect(r.createdAt.getTime()).toBe(idTimestamp(r.id));
    const first = all.at(-1)?.createdAt.getTime() ?? 0;
    const last = all[0]?.createdAt.getTime() ?? 0;
    const span = last - first;
    for (let i = 0; i < 300; i++) {
      // Points in time also exactly on rows and just outside the occupied range.
      const from = first - 2 + pick(span + 4);
      const to = from + pick(40);
      const byId = all.filter((r) => r.id >= idBoundary(from) && r.id < idBoundary(to));
      const byTime = all.filter((r) => r.createdAt.getTime() >= from && r.createdAt.getTime() < to);
      expect(byId.map((r) => r.id)).toEqual(byTime.map((r) => r.id));
      const page = listAudit(db, { from: new Date(from), to: new Date(to), limit: 200 });
      expect(page.items.map((r) => r.id)).toEqual(byTime.slice(0, 200).map((r) => r.id));
    }
  });
});

describe("Query plans", () => {
  test("assumption 2c: with 20,000 rows every filter combination uses an index", {
    timeout: 20_000,
  }, () => {
    const pick = random(13);
    const actions = AUDIT_ACTIONS.filter((a) => auditClassOf(a) !== "access");
    const values = Array.from({ length: 20_000 }, () => {
      const id = newId();
      const action = actions[pick(actions.length)] as AuditAction;
      return {
        id,
        createdAt: new Date(idTimestamp(id)),
        action,
        auth: "session" as const,
        actorId: `a${pick(20)}`,
        projectId: pick(5) === 0 ? null : `p${pick(20)}`,
        targetType: AUDIT_CATALOG[action].target,
        targetId: `t${pick(500)}`,
        details: {},
      };
    });
    db.transaction((tx) => {
      for (let i = 0; i < values.length; i += 500) {
        tx.insert(schema.auditEvents)
          .values(values.slice(i, i + 500))
          .run();
      }
    });
    const middle = new Date(idTimestamp(values[10_000]?.id ?? ""));
    const parts: AuditFilter[] = [
      { projectId: "p3" },
      { actorId: "a4" },
      { target: { type: "asset", id: "t7" } },
      { from: middle },
      { to: new Date(middle.getTime() + 5) },
      { cursor: values[15_000]?.id },
    ];
    const actionVariants: AuditFilter[] = [
      {},
      { actions: "asset.archived" },
      { actions: actionsWithPrefix("asset.") },
    ];
    let checked = 0;
    for (let mask = 0; mask < 2 ** parts.length; mask++) {
      for (const variant of actionVariants) {
        const filter: AuditFilter = Object.assign(
          {},
          variant,
          ...parts.filter((_, i) => mask & (1 << i)),
        );
        const page = listAuditQuery(db, filter);
        if (!page) throw new Error("no query");
        const { sql, params } = page.query.toSQL();
        const plan = (
          db.$client.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]
        ).map((p) => p.detail);
        const label = `${JSON.stringify(filter)}\n${plan.join("\n")}`;
        const reads = plan.filter((d) => /\baudit_events\b/.test(d));
        expect(reads.length, label).toBeGreaterThan(0);
        for (const d of reads) expect(d, label).toMatch(/USING (COVERING )?INDEX /);
        // With an equality filter the query searches via one of its indexes, with only time and cursor via a range of
        // the primary key; a scan of the primary key is only allowed without a filter.
        const own = [
          filter.projectId && "audit_project",
          filter.actorId && "audit_actor",
          filter.target && "audit_target",
          filter.actions && "audit_action",
        ].filter(Boolean);
        const range = filter.from || filter.to || filter.cursor;
        if (own.length > 0) {
          expect(
            reads.some((d) =>
              own.some((index) => d.startsWith(`SEARCH audit_events USING INDEX ${index} `)),
            ),
            label,
          ).toBe(true);
        } else if (range) {
          expect(reads.join("\n"), label).toMatch(
            /^SEARCH audit_events USING INDEX sqlite_autoindex_audit_events_1 \(id[<>]/,
          );
        }
        if (!Array.isArray(variant.actions)) {
          expect(
            plan.some((d) => d.includes("TEMP B-TREE")),
            label,
          ).toBe(false);
        }
        checked++;
      }
    }
    expect(checked).toBe(192);
  });
});

describe("pruneAudit", () => {
  test("deletes at most one chunk, only expired rows, and never rows without an expiry", () => {
    configureAuditRetention({ eventsDays: 1, accessDays: 1 });
    for (let i = 0; i < 5; i++) recordAudit(db, ADMIN, () => change("asset.archived", "p1"));
    configureAuditRetention({ eventsDays: 0, accessDays: 0 });
    for (let i = 0; i < 2; i++) recordAudit(db, ADMIN, () => change("asset.unarchived", "p1"));
    advance(DAY - 1);
    expect(pruneAudit(db, new Date(clock))).toEqual({ deleted: 0 });
    advance(1);
    configureAuditRetention({ eventsDays: 1, accessDays: 1 });
    recordAudit(db, ADMIN, () => change("project.archived", "p1"));

    expect(pruneAudit(db, new Date(clock), 3)).toEqual({ deleted: 3 });
    expect(rows()).toHaveLength(5);
    expect(pruneAudit(db, new Date(clock), 3)).toEqual({ deleted: 2 });
    expect(pruneAudit(db, new Date(clock), 3)).toEqual({ deleted: 0 });
    expect(rows().map((r) => r.action)).toEqual([
      "project.archived",
      "asset.unarchived",
      "asset.unarchived",
    ]);
    expect(pruneAudit(db, new Date(clock + 100 * DAY))).toEqual({ deleted: 1 });
    expect(rows()).toHaveLength(2);
  });

  test("the chunk's plan uses the partial index audit_expires", () => {
    const plan = db.$client
      .prepare("EXPLAIN QUERY PLAN SELECT id FROM audit_events WHERE expires_at <= ? LIMIT 1000")
      .all(clock) as { detail: string }[];
    expect(plan.map((p) => p.detail).join("\n")).toMatch(/USING (COVERING )?INDEX audit_expires/);
  });
});

describe("Target builders", () => {
  test("return project and reference at the time", () => {
    const anna = addHuman(db, "anna");
    const project = createProject(db, { name: "Hull", slug: "hull" });
    const asset = createAsset(db, { project: project.id, name: "Anchor", slug: "anchor" });
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
    const version = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "a.png", sha256: "a".repeat(64), role: "main" }],
    });
    const { apiToken } = createApiToken(db, { userId: anna.id, name: "cli", scopes: ["read"] });

    expect(projectTarget(db, project.id)).toEqual({
      projectId: project.id,
      target: { type: "project", id: project.id, ref: "hull" },
    });
    expect(assetTarget(db, asset.id)).toEqual({
      projectId: project.id,
      target: { type: "asset", id: asset.id, ref: "hull/anchor" },
    });
    expect(versionTarget(db, asset.id, 1)).toEqual({
      projectId: project.id,
      target: { type: "version", id: version.id, ref: "hull/anchor@1" },
    });
    expect(userTarget(db, anna.id)).toEqual({ type: "user", id: anna.id, ref: "@anna" });
    expect(tokenTarget(db, apiToken.id)).toEqual({
      type: "token",
      id: apiToken.id,
      ref: apiToken.prefix,
    });
    expect(() => assetTarget(db, "gone")).toThrow(/not found/);
    expect(() => versionTarget(db, asset.id, 2)).toThrow(/not found/);
    expect(() => userTarget(db, "gone")).toThrow(/not found/);
  });
});
