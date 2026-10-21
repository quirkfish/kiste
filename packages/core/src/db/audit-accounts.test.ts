// Konten, Tokens, Mitglieder und Einladungen im Audit-Log (#206, ADR 0018) auf Ebene der Domänenfunktionen: Nur echte
// Änderungen schreiben eine Zeile, ohne Kontext entsteht nie eine.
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

describe("No-ops schreiben nichts", () => {
  test("gleicher Name, gleicher Zustand, gleiche Rolle, widerrufenes Token, Nicht-Mitglied", () => {
    const admin = addHuman(db, "rainer", { isAdmin: true });
    db.update(schema.users).set({ passwordHash: "x" }).run();
    const anna = addHuman(db, "anna");
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const project = createProject(db, { name: "Space Boys" });
    setMember(db, { projectId: project.id, userId: anna.id, role: "editor" });
    const { apiToken } = createApiToken(db, { userId: bot.id, name: "t", scopes: ["read"] });
    revokeApiToken(db, bot.id, apiToken.id);
    setUserDisabled(db, bot.id, "agent", true);

    renameAgent(db, bot.id, "Comfy", AUDIT);
    renameUser(db, anna.id, "anna", AUDIT);
    updateAccount(db, admin.id, { name: "rainer", isAdmin: true }, null, AUDIT);
    setUserAdmin(db, anna.id, false, null, AUDIT);
    setUserDisabled(db, bot.id, "agent", true, null, AUDIT);
    setUserDisabled(db, anna.id, "human", false, null, AUDIT);
    revokeApiToken(db, bot.id, apiToken.id, undefined, AUDIT);
    setMember(db, { projectId: project.id, userId: anna.id, role: "editor" }, AUDIT);
    expect(removeMember(db, project.id, admin.id, AUDIT)).toBeUndefined();
    expect(actions()).toEqual([]);
  });

  test("abgelaufene Einladung widerrufen ändert nichts und schreibt nichts", () => {
    addHuman(db, "rainer", { isAdmin: true });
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

describe("ohne Kontext", () => {
  test("schreiben die Funktionen keine Zeile", () => {
    const anna = addHuman(db, "anna");
    const project = createProject(db, { name: "Space Boys" });
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    renameAgent(db, bot.id, "Neu");
    renameUser(db, anna.id, "Anna");
    setUserDisabled(db, bot.id, "agent", true);
    setMember(db, { projectId: project.id, userId: anna.id, role: "viewer" });
    setMember(db, { projectId: project.id, userId: anna.id, role: "editor" });
    removeMember(db, project.id, anna.id);
    expect(actions()).toEqual([]);
  });
});

describe("mit Kontext", () => {
  test("Mitgliedschaften: hinzugefügt, Rolle geändert, entfernt, mit Projekt", () => {
    const anna = addHuman(db, "anna");
    const project = createProject(db, { name: "Space Boys" });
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
