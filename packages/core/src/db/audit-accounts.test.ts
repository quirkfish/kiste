// Accounts, tokens, members and invitations in the audit log (ADR 0018) at the level of the domain functions: only real
// changes write a row, and without a context there is never one.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import type { AuditContext } from "../index.ts";
import {
  createAgent,
  createApiToken,
  createInvitation,
  createProject,
  type Db,
  openDb,
  removeMember,
  renameAgent,
  renameUser,
  revokeApiToken,
  revokeInvitation,
  schema,
  setMember,
  setUserAdmin,
  setUserDisabled,
  updateAccount,
} from "./index.ts";

const AUDIT: AuditContext = {
  auth: "admin",
  actorId: null,
  tokenId: null,
  via: "direct",
  requestId: "kern",
};

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-audit-accounts-")), "data"));
});

const actions = () =>
  db
    .select({ action: schema.auditEvents.action })
    .from(schema.auditEvents)
    .all()
    .map((r) => r.action);

describe("No-ops write nothing", () => {
  test("same name, same state, same role, revoked token, non-member", () => {
    const admin = addHuman(db, "alex", { isAdmin: true });
    db.update(schema.users).set({ passwordHash: "x" }).run();
    const anna = addHuman(db, "anna");
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const project = createProject(db, { name: "Moonbase" });
    setMember(db, { projectId: project.id, userId: anna.id, role: "editor" });
    const { apiToken } = createApiToken(db, { userId: bot.id, name: "t", scopes: ["read"] });
    revokeApiToken(db, bot.id, apiToken.id);
    setUserDisabled(db, bot.id, "agent", true);

    renameAgent(db, bot.id, "Comfy", AUDIT);
    renameUser(db, anna.id, "anna", AUDIT);
    updateAccount(db, admin.id, { name: "alex", isAdmin: true }, null, AUDIT);
    setUserAdmin(db, anna.id, false, null, AUDIT);
    setUserDisabled(db, bot.id, "agent", true, null, AUDIT);
    setUserDisabled(db, anna.id, "human", false, null, AUDIT);
    revokeApiToken(db, bot.id, apiToken.id, undefined, AUDIT);
    setMember(db, { projectId: project.id, userId: anna.id, role: "editor" }, AUDIT);
    expect(removeMember(db, project.id, admin.id, AUDIT)).toBeUndefined();
    expect(actions()).toEqual([]);
  });

  test("revoking an expired invitation changes nothing and writes nothing", () => {
    addHuman(db, "alex", { isAdmin: true });
    const issued = new Date("2026-10-01T00:00:00Z");
    const { invitation } = createInvitation(db, { createdBy: null, expiresInDays: 1 }, issued);
    const later = new Date("2026-10-05T00:00:00Z");
    expect(revokeInvitation(db, invitation.id, later, AUDIT)).toMatchObject({
      status: "expired",
      revokedAt: null,
    });
    expect(actions()).toEqual([]);
  });
});

describe("without a context", () => {
  test("the functions write no row", () => {
    const anna = addHuman(db, "anna");
    const project = createProject(db, { name: "Moonbase" });
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    renameAgent(db, bot.id, "New");
    renameUser(db, anna.id, "Anna");
    setUserDisabled(db, bot.id, "agent", true);
    setMember(db, { projectId: project.id, userId: anna.id, role: "viewer" });
    setMember(db, { projectId: project.id, userId: anna.id, role: "editor" });
    removeMember(db, project.id, anna.id);
    expect(actions()).toEqual([]);
  });
});

describe("with a context", () => {
  test("memberships: added, role changed, removed, with project", () => {
    const anna = addHuman(db, "anna");
    const project = createProject(db, { name: "Moonbase" });
    setMember(db, { projectId: project.id, userId: anna.id, role: "viewer" }, AUDIT);
    setMember(db, { projectId: project.id, userId: anna.id, role: "editor" }, AUDIT);
    removeMember(db, project.id, anna.id, AUDIT);
    const rows = db.select().from(schema.auditEvents).all();
    expect(rows.map((r) => [r.action, r.projectId, r.targetRef, r.details])).toEqual([
      ["member.added", project.id, "@anna", { role: "viewer" }],
      ["member.role_changed", project.id, "@anna", { from: "viewer", to: "editor" }],
      ["member.removed", project.id, "@anna", { role: "editor" }],
    ]);
  });
});
