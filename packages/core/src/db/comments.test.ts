import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { beforeEach, describe, expect, test } from "vitest";
import { COMMENT_MAX_LENGTH, newId, type UserKind } from "../index.ts";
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
  listAssets,
  listComments,
  listUsers,
  openDb,
  registerBlob,
  reopenComment,
  resolveComment,
  schema,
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

const ADMIN_TOKEN: CommentActor = { userId: null, isAdmin: true };
const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
const names = (r: { items: { name: string }[] }) => r.items.map((a) => a.name);

function addUser(handle: string, options: { kind?: UserKind; isAdmin?: boolean } = {}) {
  const id = newId();
  db.insert(schema.users)
    .values({
      id,
      handle,
      name: handle[0]?.toUpperCase() + handle.slice(1),
      kind: options.kind ?? "human",
      isAdmin: options.isAdmin ?? false,
    })
    .run();
  const actor: CommentActor = { userId: id, isAdmin: options.isAdmin ?? false };
  return { id, actor };
}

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
    anna: addUser("anna"),
    bot: addUser("comfy-bot", { kind: "agent" }),
  };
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

    const reopened = reopenComment(db, c.id);
    expect(reopened).toMatchObject({
      state: "open",
      resolvedBy: null,
      resolvedAt: null,
      resolvedInVersion: null,
    });
    expect(reopenComment(db, c.id)).toEqual(reopened);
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
    expect(() => reopenComment(db, reply.id)).toThrow(invalid);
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
    reopenComment(db, k.id);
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
    expect(bumps(() => reopenComment(db, id))).toBe(true);
    expect(bumps(() => reopenComment(db, id))).toBe(false); // schon offen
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
  const handles = (prefix?: string) => listUsers(db, { prefix }).map((u) => u.handle);

  expect(handles()).toEqual(["anna", "comfy-bot", "rainer"]);
  expect(handles("RA")).toEqual(["rainer"]);
  expect(handles("@co")).toEqual(["comfy-bot"]);
  expect(handles("Comfy")).toEqual(["comfy-bot"]);
  expect(handles("%")).toEqual([]);
  expect(listUsers(db, { prefix: "comfy" })).toEqual([
    {
      id: expect.any(String),
      handle: "comfy-bot",
      name: "Comfy-bot",
      kind: "agent",
      lastActiveAt: null,
    },
  ]);
  expect(listUsers(db, { limit: 1 })).toHaveLength(1);
});
