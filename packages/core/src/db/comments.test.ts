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

/** Menschen und Agenten mit großgeschriebenem Anzeigenamen („Anna“), wie die Erwartungen ihn lesen. */
const addUser = (handle: string, options: { kind?: UserKind; isAdmin?: boolean } = {}) =>
  addHuman(db, handle, { name: handle[0]?.toUpperCase() + handle.slice(1), ...options });

/** Anker mit zwei Versionen, Kabine mit drei; dazu ein Admin, eine Benutzerin und ein Agent. */
function seed() {
  const p = createProject(db, { name: "Space Boys" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const anker = createAsset(db, { project: p.id, name: "Anker" });
  const kabine = createAsset(db, { project: p.id, name: "Kabine" });
  for (let i = 0; i < 2; i++) createVersion(db, { assetId: anker.id, files });
  for (let i = 0; i < 3; i++) createVersion(db, { assetId: kabine.id, files });
  return {
    project: p,
    anker,
    kabine,
    rainer: addUser("rainer", { isAdmin: true }),
    anna: addMember(addUser("anna"), p.id),
    bot: addUser("comfy-bot", { kind: "agent" }),
  };
}

/** Lässt den Menschen dem Projekt beitreten (Erwähnungen wirken nur bei Mitwirkenden, ADR 0016) und gibt ihn zurück. */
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

/** Setzt `updated_at` weit zurück, damit eine Aktivität sicher sichtbar wird. */
function resetActivity(assetId: string) {
  db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(assetId);
}
const activity = (assetId: string) => getAsset(db, assetId).updatedAt.getTime();

describe("Kommentare anlegen und lesen", () => {
  test("Wurzelkommentar zur aktuellen Version, Antwort, Autor; Admin-Token ohne Autor", () => {
    const { anker, anna, bot } = seed();
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "Zu dunkel" });
    expect(root).toMatchObject({
      assetId: anker.id,
      version: 2,
      parentId: null,
      body: "Zu dunkel",
      state: "open",
      author: { id: anna.id, handle: "anna", name: "Anna", kind: "human" },
      resolvedBy: null,
      resolvedAt: null,
      resolvedInVersion: null,
      editedAt: null,
      mentions: [],
    });

    const reply = createComment(db, bot.actor, {
      assetId: anker.id,
      body: "Ich hellen es auf",
      parentId: root.id,
    });
    expect(reply).toMatchObject({
      parentId: root.id,
      version: 2,
      state: null,
      author: { handle: "comfy-bot", kind: "agent" },
    });

    const old = createComment(db, ADMIN_TOKEN, { assetId: anker.id, body: "Alt", version: 1 });
    expect(old).toMatchObject({ version: 1, author: null, state: "open" });

    expect(listComments(db, anker.id).items.map((c) => c.body)).toEqual([
      "Zu dunkel",
      "Ich hellen es auf",
      "Alt",
    ]);
    expect(getComment(db, reply.id)).toEqual(reply);
    expect(() => getComment(db, "gibts-nicht")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => listComments(db, "gibts-nicht").items).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("ungültige Eingaben", () => {
    const { project, anker, kabine, anna } = seed();
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "Wurzel" });
    const reply = createComment(db, anna.actor, {
      assetId: anker.id,
      body: "Antwort",
      parentId: root.id,
    });
    const foreign = createComment(db, anna.actor, { assetId: kabine.id, body: "Fremd" });
    const leer = createAsset(db, { project: project.id, name: "Ohne Version" });
    const invalid = (input: Parameters<typeof createComment>[2]) =>
      expect(() => createComment(db, anna.actor, input)).toThrow(
        expect.objectContaining({ code: "invalid" }),
      );

    invalid({ assetId: anker.id, body: "   \n" });
    invalid({ assetId: anker.id, body: "x".repeat(COMMENT_MAX_LENGTH + 1) });
    invalid({ assetId: anker.id, body: "Version gibt es nicht", version: 3 });
    invalid({ assetId: leer.id, body: "Keine Version" });
    invalid({ assetId: anker.id, body: "Eine Ebene", parentId: reply.id });
    invalid({ assetId: anker.id, body: "Fremdes Asset", parentId: foreign.id });
    invalid({ assetId: anker.id, body: "Unbekannt", parentId: "gibts-nicht" });
    invalid({ assetId: anker.id, body: "Andere Version", parentId: root.id, version: 1 });
    expect(() => createComment(db, anna.actor, { assetId: "gibts-nicht", body: "x" })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(
      createComment(db, anna.actor, { assetId: anker.id, body: "x".repeat(COMMENT_MAX_LENGTH) })
        .body,
    ).toHaveLength(COMMENT_MAX_LENGTH);
  });

  test("seitenweise: alle Seiten zusammen ergeben die ganze Liste, auch bei gleicher Zeit", () => {
    const { anker, anna } = seed();
    const roots = Array.from({ length: 4 }, (_, i) =>
      createComment(db, anna.actor, { assetId: anker.id, body: `Thread ${i}` }),
    );
    for (const root of roots) {
      createComment(db, anna.actor, { assetId: anker.id, body: "Antwort", parentId: root.id });
    }
    // Gleiche Zeit für alle: Die ID entscheidet die Reihenfolge, der Cursor trägt beides.
    db.$client.prepare("UPDATE comments SET created_at = 5000 WHERE asset_id = ?").run(anker.id);
    const all = listComments(db, anker.id).items.map((c) => c.id);
    expect(all).toHaveLength(8);

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = listComments(db, anker.id, { limit: 3, cursor });
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items.map((c) => c.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all);
    // Die letzte volle Seite hat keinen Cursor mehr, wenn nichts folgt.
    expect(listComments(db, anker.id, { limit: 8 }).nextCursor).toBeUndefined();
    expect(() => listComments(db, anker.id, { cursor: "kaputt" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
  });

  test("Filter nach Version und Zustand; Antworten folgen ihrem Thread", () => {
    const { anker, anna } = seed();
    const v1 = createComment(db, anna.actor, { assetId: anker.id, body: "v1", version: 1 });
    const open = createComment(db, anna.actor, { assetId: anker.id, body: "offen" });
    createComment(db, anna.actor, { assetId: anker.id, body: "Antwort offen", parentId: open.id });
    const done = createComment(db, anna.actor, { assetId: anker.id, body: "erledigt" });
    createComment(db, anna.actor, { assetId: anker.id, body: "Antwort erl.", parentId: done.id });
    resolveComment(db, anna.actor, done.id);

    const bodies = (filter: Parameters<typeof listComments>[2]) =>
      listComments(db, anker.id, filter).items.map((c) => c.body);
    expect(bodies({ version: 1 })).toEqual(["v1"]);
    expect(bodies({ version: 2 })).toEqual(["offen", "Antwort offen", "erledigt", "Antwort erl."]);
    expect(bodies({ version: 9 })).toEqual([]);
    expect(bodies({ state: "open" })).toEqual(["v1", "offen", "Antwort offen"]);
    expect(bodies({ state: "resolved" })).toEqual(["erledigt", "Antwort erl."]);
    expect(bodies({ state: "open", version: 1 })).toEqual([v1.body]);
  });
});

describe("@Erwähnungen", () => {
  test("@rainer erzeugt einen Eintrag, @unbekannt nicht; Bearbeiten ersetzt die Menge", () => {
    const { anker, anna, rainer, bot } = seed();
    const c = createComment(db, anna.actor, {
      assetId: anker.id,
      body: "@rainer schau mal, @unbekannt auch",
    });
    expect(mentionRows(c.id)).toEqual([{ user_id: rainer.id }]);
    expect(c.mentions).toEqual(["rainer"]);

    const upper = createComment(db, anna.actor, { assetId: anker.id, body: "@Rainer groß" });
    expect(upper.mentions).toEqual(["rainer"]);

    const edited = updateComment(db, anna.actor, c.id, "Doch lieber @comfy-bot und @anna");
    expect(edited.mentions).toEqual(["anna", "comfy-bot"]);
    expect(
      mentionRows(c.id)
        .map((r) => r.user_id)
        .sort(),
    ).toEqual([anna.id, bot.id].sort());

    updateComment(db, anna.actor, c.id, "Niemand mehr");
    expect(mentionRows(c.id)).toEqual([]);
  });

  test("derselbe Parser wie die Web-UI: nicht in Code, Adressen und Paketnamen, kein Zurückfallen", () => {
    const { anker, anna, rainer } = seed();
    const c = createComment(db, anna.actor, {
      assetId: anker.id,
      body: "`@rainer` https://x.de/@rainer @rainer_x @kiste/core\n\n```\n@anna\n```",
    });
    expect(c.mentions).toEqual([]);
    expect(mentionRows(c.id)).toEqual([]);
    const edited = updateComment(db, anna.actor, c.id, `${c.body}\n\nAber @rainer.`);
    expect(edited.mentions).toEqual(["rainer"]);
    expect(mentionRows(c.id)).toEqual([{ user_id: rainer.id }]);
  });

  /** Ein Kommentar, ohne IDs und Zeiten: Was bleibt, darf nicht verraten, welcher Handle dahinter steckte. */
  const shape = (c: ReturnType<typeof createComment>) => ({
    ...c,
    id: "<id>",
    body: "<text>",
    createdAt: "<zeit>",
    editedAt: null,
  });

  test("ohne Echo: ein Mitglied nur anderer Projekte, ein unbekannter Handle und ein deaktiviertes Konto bleiben Text", () => {
    const { anker, anna } = seed();
    const other = createProject(db, { name: "Anderes" });
    const fremd = addUser("fremd");
    joinProject(db, other.id, fremd, "editor");
    joinProject(db, anker.projectId, addHuman(db, "weg", { disabled: true }), "editor");
    const answers = ["@fremd", "@niemand", "@weg"].map((body) =>
      createComment(db, anna.actor, { assetId: anker.id, body }),
    );
    for (const c of answers) {
      expect(c.mentions).toEqual([]);
      expect(mentionRows(c.id)).toEqual([]);
    }
    const [first, ...rest] = answers.map(shape);
    for (const other of rest) expect(other).toEqual(first);
    expect(inbox(db, { userId: fremd.id, side: "me" }).items).toEqual([]);
  });

  test("wirksam: Mitglied jeder Rolle, globaler Admin ohne Mitgliedschaft und Agent; im Eingang `mentioned`", () => {
    const { anker, anna, rainer, bot } = seed();
    const vera = addMember(addUser("vera"), anker.projectId, "viewer");
    const c = createComment(db, anna.actor, {
      assetId: anker.id,
      body: "@vera @rainer @comfy-bot bitte",
    });
    expect(c.mentions).toEqual(["comfy-bot", "rainer", "vera"]);
    for (const user of [vera, rainer, bot]) {
      const entries = inbox(db, { userId: user.id, side: "me" }).items;
      expect(entries.map((e) => [e.assetId, e.reasons.includes("mentioned")])).toEqual([
        [anker.id, true],
      ]);
    }
  });

  test("Bearbeiten löst nach derselben Regel neu auf: entfernte bleiben in alten Kommentaren, neue wirken erst nach einer Änderung", () => {
    const { anker, anna } = seed();
    const ben = addMember(addUser("ben"), anker.projectId);
    const cleo = addUser("cleo");
    const old = createComment(db, anna.actor, { assetId: anker.id, body: "@ben @cleo" });
    expect(old.mentions).toEqual(["ben"]);

    removeMember(db, anker.projectId, ben.id);
    joinProject(db, anker.projectId, cleo, "commenter");
    // Unverändert gelesen: wie gespeichert.
    expect(getComment(db, old.id).mentions).toEqual(["ben"]);
    // Derselbe Text noch einmal ändert nichts.
    expect(updateComment(db, anna.actor, old.id, "@ben @cleo").mentions).toEqual(["ben"]);
    // Ein geänderter Text löst neu auf: ben wirkt nicht mehr, cleo jetzt schon.
    expect(updateComment(db, anna.actor, old.id, "@ben @cleo !").mentions).toEqual(["cleo"]);
  });

  test("EXPLAIN QUERY PLAN: `saveMentions` prüft die Mitgliedschaft über den Primärschlüssel von `project_members`", () => {
    const { anker, anna } = seed();
    const plans = queryPlans(db, /project_members/, () => {
      const c = createComment(db, anna.actor, { assetId: anker.id, body: "@anna @rainer" });
      updateComment(db, anna.actor, c.id, "@anna und @comfy-bot");
    });
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan).toMatch(/sqlite_autoindex_project_members_1/);
      expect(plan).not.toMatch(/SCAN m\b|SCAN project_members/);
    }
  });
});

describe("Rechte", () => {
  test("eigene bearbeiten und löschen; fremde nur als Admin oder mit Admin-Token", () => {
    const { anker, anna, rainer, bot } = seed();
    const mine = createComment(db, anna.actor, { assetId: anker.id, body: "von Anna" });
    const forbidden = expect.objectContaining({ code: "forbidden" });

    expect(() => updateComment(db, bot.actor, mine.id, "gekapert")).toThrow(forbidden);
    expect(() => deleteComment(db, bot.actor, mine.id)).toThrow(forbidden);
    expect(getComment(db, mine.id).body).toBe("von Anna");

    const edited = updateComment(db, anna.actor, mine.id, "von Anna, korrigiert");
    expect(edited.body).toBe("von Anna, korrigiert");
    expect(edited.editedAt).toBeInstanceOf(Date);

    expect(updateComment(db, rainer.actor, mine.id, "vom Admin").body).toBe("vom Admin");
    expect(updateComment(db, ADMIN_TOKEN, mine.id, "vom Token").body).toBe("vom Token");

    // Kommentare des Admin-Tokens haben keinen Autor; ändern dürfen sie nur Admins.
    const token = createComment(db, ADMIN_TOKEN, { assetId: anker.id, body: "Token" });
    expect(() => updateComment(db, anna.actor, token.id, "x")).toThrow(forbidden);
    deleteComment(db, rainer.actor, token.id);
    deleteComment(db, ADMIN_TOKEN, mine.id);
    expect(listComments(db, anker.id).items).toEqual([]);

    expect(() => updateComment(db, anna.actor, "gibts-nicht", "x")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("`edited_by` (#185): wer den Text ändert; Admin-Token und unveränderter Text ergeben keinen Urheber", () => {
    const { anker, anna, rainer } = seed();
    const mine = createComment(db, anna.actor, { assetId: anker.id, body: "von Anna" });
    expect(mine).toMatchObject({ editedAt: null, editedBy: null });

    // Unveränderter Text: nichts gesetzt.
    expect(updateComment(db, rainer.actor, mine.id, "von Anna")).toMatchObject({
      editedAt: null,
      editedBy: null,
    });
    // Ein Admin bearbeitet einen fremden Kommentar: er steht in `editedBy`, der Autor bleibt.
    const byAdmin = updateComment(db, rainer.actor, mine.id, "vom Admin");
    expect(byAdmin).toMatchObject({
      author: { id: anna.id },
      editedBy: { id: rainer.id, handle: "rainer", name: "Rainer", kind: "human" },
    });
    expect(byAdmin.editedAt).toBeInstanceOf(Date);
    expect(getComment(db, mine.id).editedBy).toMatchObject({ id: rainer.id });
    // Unverändert lässt auch den letzten Urheber stehen.
    expect(updateComment(db, anna.actor, mine.id, "vom Admin").editedBy).toMatchObject({
      id: rainer.id,
    });

    const byToken = updateComment(db, ADMIN_TOKEN, mine.id, "vom Token");
    expect(byToken).toMatchObject({ author: { id: anna.id }, editedBy: null });
    expect(byToken.editedAt).toBeInstanceOf(Date);
  });

  test("ein Wurzelkommentar nimmt beim Löschen eigene Antworten und deren Erwähnungen mit", () => {
    const { anker, anna, bot } = seed();
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "@comfy-bot bitte" });
    const reply = createComment(db, bot.actor, {
      assetId: anker.id,
      body: "@anna erledigt",
      parentId: root.id,
    });
    const other = createComment(db, anna.actor, { assetId: anker.id, body: "bleibt" });

    // Eine Antwort allein löscht ihr Autor wie jeden eigenen Kommentar.
    deleteComment(db, bot.actor, reply.id);
    expect(listComments(db, anker.id).items.map((c) => c.id)).toEqual([root.id, other.id]);

    createComment(db, anna.actor, { assetId: anker.id, body: "@comfy-bot neu", parentId: root.id });
    deleteComment(db, anna.actor, root.id);
    expect(listComments(db, anker.id).items.map((c) => c.id)).toEqual([other.id]);
    expect(db.$client.prepare("SELECT count(*) AS n FROM comment_mentions").get()).toEqual({
      n: 0,
    });
  });

  test("Wurzelkommentar mit fremden Antworten: ohne Admin conflict und nichts gelöscht", () => {
    const { anker, anna, bot } = seed();
    const conflict = expect.objectContaining({ code: "conflict" });
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "@comfy-bot bitte" });
    createComment(db, anna.actor, { assetId: anker.id, body: "eigene", parentId: root.id });
    createComment(db, bot.actor, { assetId: anker.id, body: "@anna fremde", parentId: root.id });
    const before = listComments(db, anker.id).items;
    const mentions = db.$client.prepare("SELECT count(*) AS n FROM comment_mentions").get();

    expect(() => deleteComment(db, anna.actor, root.id)).toThrow(conflict);
    expect(listComments(db, anker.id).items).toEqual(before);
    expect(db.$client.prepare("SELECT count(*) AS n FROM comment_mentions").get()).toEqual(
      mentions,
    );

    // Auch eine Antwort des Admin-Tokens (ohne Autor) zählt als fremd.
    const second = createComment(db, anna.actor, { assetId: anker.id, body: "zweiter" });
    createComment(db, ADMIN_TOKEN, { assetId: anker.id, body: "Token", parentId: second.id });
    expect(() => deleteComment(db, anna.actor, second.id)).toThrow(conflict);
    expect(listComments(db, anker.id).items).toHaveLength(5);
  });

  test("Admins löschen einen Wurzelkommentar samt allen Antworten", () => {
    const { anker, anna, bot, rainer } = seed();
    for (const admin of [rainer.actor, ADMIN_TOKEN]) {
      const root = createComment(db, anna.actor, { assetId: anker.id, body: "Wurzel" });
      createComment(db, anna.actor, { assetId: anker.id, body: "@rainer", parentId: root.id });
      createComment(db, bot.actor, { assetId: anker.id, body: "@anna", parentId: root.id });
      createComment(db, ADMIN_TOKEN, { assetId: anker.id, body: "Token", parentId: root.id });
      deleteComment(db, admin, root.id);
      expect(listComments(db, anker.id).items).toEqual([]);
      expect(db.$client.prepare("SELECT count(*) AS n FROM comment_mentions").get()).toEqual({
        n: 0,
      });
    }
  });
});

describe("Erledigen und wieder öffnen", () => {
  test("mit Verweis auf eine neuere Version; Version eines anderen Assets ist ungültig", () => {
    const { anker, kabine, anna, bot } = seed();
    const c = createComment(db, anna.actor, { assetId: anker.id, body: "Kette fehlt", version: 1 });

    const resolved = resolveComment(db, bot.actor, c.id, { version: 2 });
    expect(resolved).toMatchObject({
      state: "resolved",
      resolvedBy: { handle: "comfy-bot", kind: "agent" },
      resolvedInVersion: 2,
    });
    expect(resolved.resolvedAt).toBeInstanceOf(Date);
    expect(getComment(db, c.id).resolvedInVersion).toBe(2);

    // Version 3 gibt es nur bei der Kabine.
    expect(kabine.id).not.toBe(anker.id);
    expect(() => resolveComment(db, bot.actor, c.id, { version: 3 })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(getComment(db, c.id).resolvedInVersion).toBe(2);

    // Ohne Version, durch das Admin-Token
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

  test("`reopened_by` (#185): wer wieder öffnet; ein offener Kommentar bleibt unverändert und setzt nichts", () => {
    const { anker, anna, bot } = seed();
    const c = createComment(db, anna.actor, { assetId: anker.id, body: "Kette fehlt" });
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

  test("behoben in einer älteren Version als der kommentierten: ungültig mit eigenem Grund", () => {
    const { kabine, anna } = seed();
    const c = createComment(db, anna.actor, { assetId: kabine.id, body: "Tür klemmt", version: 2 });
    expect(() => resolveComment(db, anna.actor, c.id, { version: 1 })).toThrow(
      expect.objectContaining({ code: "invalid", reason: "fixed_in_before_comment" }),
    );
    expect(getComment(db, c.id)).toMatchObject({ state: "open", resolvedInVersion: null });
    // Die kommentierte Version selbst darf es sein (die Änderung kam ohne neue Version), eine spätere sowieso.
    expect(resolveComment(db, anna.actor, c.id, { version: 2 }).resolvedInVersion).toBe(2);
    expect(resolveComment(db, anna.actor, c.id, { version: 3 }).resolvedInVersion).toBe(3);
  });

  test("Antworten haben keinen Zustand", () => {
    const { anker, anna } = seed();
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "Wurzel" });
    const reply = createComment(db, anna.actor, {
      assetId: anker.id,
      body: "Antwort",
      parentId: root.id,
    });
    const invalid = expect.objectContaining({ code: "invalid" });
    expect(() => resolveComment(db, anna.actor, reply.id)).toThrow(invalid);
    expect(() => reopenComment(db, ADMIN_TOKEN, reply.id)).toThrow(invalid);
  });
});

describe("Offene Kommentare am Asset und in der Suche", () => {
  test("zählt offene Wurzelkommentare; Filter openComments", () => {
    const { anker, kabine, anna } = seed();
    const a = createComment(db, anna.actor, { assetId: anker.id, body: "eins" });
    createComment(db, anna.actor, { assetId: anker.id, body: "zwei", version: 1 });
    createComment(db, anna.actor, { assetId: anker.id, body: "Antwort", parentId: a.id });
    const k = createComment(db, anna.actor, { assetId: kabine.id, body: "Kabine" });
    resolveComment(db, anna.actor, k.id);

    expect(getAsset(db, anker.id).openComments).toBe(2);
    expect(getAsset(db, kabine.id).openComments).toBe(0);
    expect(Object.fromEntries(listAssets(db).items.map((x) => [x.name, x.openComments]))).toEqual({
      Anker: 2,
      Kabine: 0,
    });

    const hits = searchAssets(db, { sort: "name" }).items;
    expect(hits.map((h) => [h.name, h.openComments])).toEqual([
      ["Anker", 2],
      ["Kabine", 0],
    ]);
    expect(names(searchAssets(db, { openComments: true }))).toEqual(["Anker"]);
    expect(names(searchAssets(db, { openComments: false }))).toEqual(["Kabine"]);

    resolveComment(db, anna.actor, a.id);
    expect(getAsset(db, anker.id).openComments).toBe(1);
    reopenComment(db, ADMIN_TOKEN, k.id);
    expect(names(searchAssets(db, { openComments: true, sort: "name" }))).toEqual([
      "Anker",
      "Kabine",
    ]);
  });

  test("Volltext findet Wörter aus Kommentaren und folgt Bearbeiten und Löschen", () => {
    const { anker, anna } = seed();
    const c = createComment(db, anna.actor, {
      assetId: anker.id,
      body: "Die **Ankerkette** ist zu <b>kurz</b>",
    });
    const reply = createComment(db, anna.actor, {
      assetId: anker.id,
      body: "Rost wäre schön",
      parentId: c.id,
    });

    expect(names(searchAssets(db, { q: "ankerkette" }))).toEqual(["Anker"]);
    expect(names(searchAssets(db, { q: "rost" }))).toEqual(["Anker"]);
    const [hit] = searchAssets(db, { q: "kurz" }).items;
    expect(hit?.highlights?.comments).toContain("&lt;b&gt;<mark>kurz</mark>&lt;/b&gt;");

    // Erledigte Kommentare bleiben durchsuchbar.
    resolveComment(db, anna.actor, c.id);
    expect(names(searchAssets(db, { q: "ankerkette" }))).toEqual(["Anker"]);

    updateComment(db, anna.actor, c.id, "Die Kette passt");
    expect(names(searchAssets(db, { q: "ankerkette" }))).toEqual([]);
    expect(names(searchAssets(db, { q: "passt" }))).toEqual(["Anker"]);

    deleteComment(db, anna.actor, reply.id);
    expect(names(searchAssets(db, { q: "rost" }))).toEqual([]);
  });
});

describe("Aktivität (updated_at)", () => {
  test("Anlegen, Erledigen, Wieder öffnen und Tag-Änderungen zählen; Bearbeiten und Löschen nicht", () => {
    const { anker, anna } = seed();
    const bumps = (action: () => unknown) => {
      resetActivity(anker.id);
      action();
      return activity(anker.id) > 1000;
    };

    let id = "";
    expect(
      bumps(() => {
        id = createComment(db, anna.actor, { assetId: anker.id, body: "neu" }).id;
      }),
    ).toBe(true);
    expect(
      bumps(() => createComment(db, anna.actor, { assetId: anker.id, body: "re", parentId: id })),
    ).toBe(true);
    expect(bumps(() => resolveComment(db, anna.actor, id))).toBe(true);
    expect(bumps(() => reopenComment(db, ADMIN_TOKEN, id))).toBe(true);
    expect(bumps(() => reopenComment(db, ADMIN_TOKEN, id))).toBe(false); // schon offen
    expect(bumps(() => updateComment(db, anna.actor, id, "geändert"))).toBe(false);
    expect(bumps(() => setAssetTags(db, anker.id, ["schiff"]))).toBe(true);
    expect(bumps(() => setAssetTags(db, anker.id, ["Schiff"]))).toBe(false); // gleiche Tags
    expect(bumps(() => deleteComment(db, anna.actor, id))).toBe(false);
  });

  test("Sortierung `updated` folgt der Aktivität", () => {
    const { anker, kabine, anna } = seed();
    resetActivity(anker.id);
    db.$client.prepare("UPDATE assets SET updated_at = 2000 WHERE id = ?").run(kabine.id);
    expect(names(searchAssets(db, { sort: "updated" }))).toEqual(["Kabine", "Anker"]);
    createComment(db, anna.actor, { assetId: anker.id, body: "frisch" });
    expect(names(searchAssets(db, { sort: "updated" }))).toEqual(["Anker", "Kabine"]);
  });
});

describe("Verortete Kommentare (F-53, ADR 0013)", () => {
  const files = {
    image: { path: "anker.png", mime: "image/png" },
    video: { path: "flug.mp4", mime: "video/mp4" },
    audio: { path: "motor.wav", mime: "audio/wav" },
    markdown: { path: "notizen.md", mime: "text/markdown" },
    json: { path: "werte.json", mime: "application/json" },
    glb: { path: "rumpf.glb", mime: "model/gltf-binary" },
    blend: { path: "schiff.blend", mime: "application/octet-stream" },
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
  /** Asset mit einer Version aus `file`, dazu Renditions (Art und MIME-Typ) und Metadaten. */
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
        image: make("Bild", files.image),
        video: make("Video", files.video),
        audio: make("Audio", files.audio),
        markdown: make("Notizen", files.markdown),
        json: make("Werte", files.json),
        glb: make("Rumpf", files.glb),
        glbPreview: make("Rumpf mit Vorschau", files.glb, {
          renditions: [{ kind: "preview-glb", mime: GLB }],
        }),
        blend: make("Schiff ohne Vorschau", files.blend),
        obj: make("Miniatur", files.obj),
        stl: make("Miniatur gedruckt", files.stl),
        blendPreview: make("Schiff", files.blend, {
          renditions: [{ kind: "preview-glb", mime: GLB }],
        }),
        archive: make("Paket", files.archive),
        thumbed: make("Bild mit Thumbnail", files.image, {
          renditions: [{ kind: "thumb-1024", mime: "image/png" }],
        }),
      },
    };
  }
  const refused = expect.objectContaining({ code: "invalid", reason: "anchor_invalid" });

  test("jede Art wird angenommen und steht im Kommentar, im Abruf und in der Liste", () => {
    const { ids, anna } = anchorSeed();
    const accepted: [keyof typeof ids, Anchor][] = [
      ["image", point],
      ["image", { kind: "rect", x: 0.1, y: 0.2, w: 0.3, h: 0.4 }],
      ["image", { kind: "point", x: 0, y: 1 }],
      ["video", { kind: "point", x: 0.5, y: 0.5, t: 12.5 }],
      ["video", { kind: "time", from: 3 }],
      ["audio", { kind: "time", from: 42, to: 48 }],
      ["markdown", { kind: "lines", from: 12, to: 14, quote: "Rost am Schaft" }],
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
      ["obj", surface], // OBJ und STL zeigt der Viewer direkt (#286)
      ["stl", surface],
      ["blendPreview", surface], // ohne `on`: die Vorschau ersetzt die .blend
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

  test("ohne Anker bleibt alles beim Alten: null, auch bei Antworten", () => {
    const { ids, anna } = anchorSeed();
    const root = createComment(db, anna.actor, { assetId: ids.image, body: "Allgemein" });
    const reply = createComment(db, anna.actor, {
      assetId: ids.image,
      body: "Antwort",
      parentId: root.id,
    });
    for (const c of [root, reply]) expect(c).toMatchObject({ anchor: null, anchorPx: null });
  });

  test("falsche Art für den Dateityp, Werte außerhalb des Bereichs und kaputte Anker: invalid, nichts gespeichert", () => {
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
      ["Zeilen an einem Bild", "image", { kind: "lines", from: 1 }],
      ["Punkt an einem Text", "markdown", point],
      ["Rechteck an einem Video", "video", { kind: "rect", x: 0, y: 0, w: 0.5, h: 0.5 }],
      ["Zeit an einem Bild", "image", { kind: "time", from: 1 }],
      ["Zeit an einem Text", "markdown", { kind: "time", from: 1 }],
      ["Punkt an einem Audio", "audio", point],
      ["Fläche an einem Bild", "image", surface],
      ["Fläche an einer .blend ohne Vorschau", "blend", surface],
      ["Fläche auf die Vorschau, die es nicht gibt", "blend", { ...surface, on: "preview-glb" }],
      ["Punkt an einer .blend, auch mit Vorschau", "blendPreview", point],
      ["Punkt an einem OBJ", "obj", point],
      ["Anker an einem Archiv", "archive", { kind: "lines", from: 1 }],
      ["Zeit t an einem Bild", "image", { ...point, t: 3 }],
      ["Rendition, die es nicht gibt", "image", { ...point, on: "thumb-1024" }],
      ["Zeit negativ", "audio", { kind: "time", from: -1 }],
      ["Ende vor dem Anfang (Zeit)", "audio", { kind: "time", from: 5, to: 4 }],
      ["Zeile 0", "markdown", { kind: "lines", from: 0 }],
      ["Zeile nicht ganzzahlig", "markdown", { kind: "lines", from: 1.5 }],
      ["Ende vor dem Anfang (Zeilen)", "markdown", { kind: "lines", from: 5, to: 4 }],
      ["Zitat zu lang", "markdown", { kind: "lines", from: 1, quote: "x".repeat(501) }],
      [
        "Öffnungswinkel 0",
        "glb",
        { ...surface, camera: { position: [1, 1, 1], target: [0, 0, 0], fov: 0 } },
      ],
      [
        "Öffnungswinkel 180",
        "glb",
        { ...surface, camera: { position: [1, 1, 1], target: [0, 0, 0], fov: 180 } },
      ],
      ["Position mit zwei Werten", "glb", { ...surface, position: [1, 2] }],
      ["Kamera fehlt", "glb", { kind: "surface", position: [0, 0, 0] }],
      ["mehr als 2 KiB", "glb", { ...surface, node: "n".repeat(2100) }],
      ["unbekannte Art", "image", { kind: "circle", x: 0.5, y: 0.5 }],
      ["unbekanntes Feld", "image", { ...point, z: 1 }],
      ["y fehlt", "image", { kind: "point", x: 0.5 }],
      ["kein Objekt", "image", "oben links"],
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

  test("die Meldung nennt, was zum Dateityp passt", () => {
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
    expect(message("image", { ...point, x: 2 })).toMatch(/x muss zwischen 0 und 1 liegen/);
  });

  test("eine Antwort trägt keinen Anker", () => {
    const { ids, anna } = anchorSeed();
    const root = createComment(db, anna.actor, {
      assetId: ids.image,
      body: "Wurzel",
      anchor: point,
    });
    expect(() =>
      createComment(db, anna.actor, {
        assetId: ids.image,
        body: "Antwort",
        parentId: root.id,
        anchor: point,
      }),
    ).toThrow(refused);
    expect(listComments(db, ids.image).items.map((c) => c.id)).toEqual([root.id]);
  });

  test("der Anker wird gegen die kommentierte Version geprüft, nicht gegen die aktuelle", () => {
    const { project, anna } = anchorSeed();
    // Version 1 ist ein Bild, Version 2 ein Text.
    const id = assetWith(project.id, "Wandelbar", files.image);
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

  test("Bildkommentare bekommen Pixel: aus der ausgelesenen Bildgröße, sonst aus metadata.width/height", () => {
    const { project, anna } = anchorSeed();
    const sized = (name: string, metadata?: Record<string, unknown>) =>
      assetWith(project.id, name, files.image, { metadata });
    const px = (assetId: string, anchor: Anchor) =>
      createComment(db, anna.actor, { assetId, body: "x", anchor }).anchorPx;

    const read = sized("Gelesen", { auto: { image: { width: 1024, height: 768 } } });
    expect(px(read, { kind: "point", x: 0.5, y: 0.25 })).toEqual({ x: 512, y: 192 });
    expect(px(read, { kind: "rect", x: 0.25, y: 0.5, w: 0.5, h: 0.25 })).toEqual({
      x: 256,
      y: 384,
      w: 512,
      h: 192,
    });
    // Der Rand liegt noch im Bild: Pixel 0 bis Breite − 1.
    expect(px(read, { kind: "point", x: 1, y: 1 })).toEqual({ x: 1023, y: 767 });
    expect(px(read, { kind: "point", x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    // Rundung statt Abschneiden: 0.29 × 100 ist 28.999999999999996.
    const small = sized("Klein", { auto: { image: { width: 100, height: 100 } } });
    expect(px(small, { kind: "point", x: 0.29, y: 0.58 })).toEqual({ x: 29, y: 58 });

    const given = sized("Geliefert", { width: 200, height: 100 });
    expect(px(given, { kind: "point", x: 0.5, y: 0.5 })).toEqual({ x: 100, y: 50 });
    // Ausgelesene Maße gewinnen gegenüber freien Metadaten.
    const both = sized("Beides", {
      width: 5,
      height: 5,
      auto: { image: { width: 40, height: 20 } },
    });
    expect(px(both, { kind: "point", x: 0.5, y: 0.5 })).toEqual({ x: 20, y: 10 });

    // Keine Größe bekannt, kaputte Größe, andere Arten, andere Datei (`on`): kein Pixelwert.
    expect(px(sized("Unbekannt"), point)).toBeNull();
    expect(px(sized("Null", { auto: { image: { width: 0, height: 0 } } }), point)).toBeNull();
    expect(px(sized("Text", { auto: { image: { width: "breit", height: 2 } } }), point)).toBeNull();
    const withThumb = assetWith(project.id, "Mit Thumbnail", files.image, {
      metadata: { auto: { image: { width: 64, height: 64 } } },
      renditions: [{ kind: "thumb-256", mime: "image/png" }],
    });
    expect(px(withThumb, { ...point, on: "thumb-256" })).toBeNull();
    expect(px(withThumb, point)).toEqual({ x: 39, y: 36 });
  });

  test("Zeilen, Zeiten und Flächen haben keine Pixel", () => {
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

  test("der Text lässt sich ändern, der Anker bleibt; Erledigen und Wiederöffnen auch", () => {
    const { ids, anna } = anchorSeed();
    const c = createComment(db, anna.actor, { assetId: ids.image, body: "Rost", anchor: point });
    expect(updateComment(db, anna.actor, c.id, "Viel Rost").anchor).toEqual(point);
    expect(resolveComment(db, anna.actor, c.id).anchor).toEqual(point);
    expect(reopenComment(db, ADMIN_TOKEN, c.id).anchor).toEqual(point);
  });

  test("der Volltext bleibt der Text: Zitat und Knotenname des Ankers stehen nicht im Index", () => {
    const { ids, anna } = anchorSeed();
    createComment(db, anna.actor, {
      assetId: ids.markdown,
      body: "Bitte kürzen",
      anchor: { kind: "lines", from: 3, quote: "Zebrastreifen" },
    });
    createComment(db, anna.actor, { assetId: ids.glb, body: "Zu schmal", anchor: surface });
    expect(names(searchAssets(db, { q: "zebrastreifen" }))).toEqual([]);
    expect(names(searchAssets(db, { q: "Hull_Aft" }))).toEqual([]);
    expect(names(searchAssets(db, { q: "kürzen" }))).toEqual(["Notizen"]);
  });
});

// Spielt alle Migrationen zweimal ab (bis 0006, dann der Rest); auf dem NAS-Runner über 6 s.
test("Update: der Volltextindex einer bestehenden Datenbank wird mit Kommentarspalte neu aufgebaut", {
  timeout: 30_000,
}, () => {
  // Datenbank auf dem Stand vor den Kommentaren: nur die Migrationen bis 0006.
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
      VALUES ('p1', 'alt', 'Alt', '', 0, 0);
    INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, created_at, updated_at)
      VALUES ('a1', 'p1', 'leuchtturm', 'Leuchtturm', 'Weiß und rot', 'image', 1, 0, 0);
    INSERT INTO search_docs (asset_id) VALUES ('a1');
    INSERT INTO asset_fts (rowid, name, description, tags, prompt)
      VALUES ((SELECT id FROM search_docs WHERE asset_id = 'a1'), 'Leuchtturm', 'Weiß und rot', '', '');
  `);
  sqlite.close();

  const upgraded = openDb(oldDir);
  const columns = upgraded.$client.prepare("PRAGMA table_info(asset_fts)").all() as {
    name: string;
  }[];
  expect(columns.map((c) => c.name)).toEqual(["name", "description", "tags", "prompt", "comments"]);
  expect(names(searchAssets(upgraded, { q: "leuchtturm" }))).toEqual(["Leuchtturm"]);
  expect(names(searchAssets(upgraded, { q: "rot" }))).toEqual(["Leuchtturm"]);
});

test("listUsers: Präfix auf Handle oder Name, ohne Groß/klein, mit Art", () => {
  addUser("rainer", { isAdmin: true });
  addUser("anna");
  addUser("comfy-bot", { kind: "agent" });
  const handles = (prefix?: string) =>
    listUsers(db, { prefix, view: { kind: "all" } }).map((u) => u.handle);

  expect(handles()).toEqual(["anna", "comfy-bot", "rainer"]);
  expect(handles("RA")).toEqual(["rainer"]);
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
