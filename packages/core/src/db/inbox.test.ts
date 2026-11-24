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
 * Projekt Space Boys mit dem Agenten `comfy-bot` und den Menschen Rainer (der Aufrufer) und Anna; das Asset „Anker“
 * hat der Agent hochgeladen.
 */
function seed() {
  const project = createProject(db, { name: "Space Boys" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const botActor = { userId: bot.id, mayModerate: false } satisfies CommentActor;
  // Beide Menschen wirken als Bearbeiter mit: Erwähnungen wirken nur bei Mitwirkenden (ADR 0016).
  const rainer = addHuman(db, "rainer");
  const anna = addHuman(db, "anna");
  addMember(db, project.id, rainer, "editor");
  addMember(db, project.id, anna, "editor");
  const anker = createAsset(db, { project: project.id, name: "Anker" });
  const v1 = createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
  return { project, bot, botActor, rainer, anna, anker, v1 };
}

/** Asset mit einer Version von `createdBy` (ohne: Admin-Token). */
function asset(project: string, name: string, createdBy?: string) {
  const created = createAsset(db, { project, name });
  const version = createVersion(db, { assetId: created.id, files, createdBy });
  return { ...created, v1: version };
}

/** Set mit `n` Kandidaten des Agenten. */
function seedSet(n = 3) {
  const base = seed();
  const set = createCandidateSet(db, { project: base.project.id, name: "Anker-Lauf" });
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
const pile = (userId: string, filter: Omit<InboxFilter, "userId" | "side"> = {}) =>
  inbox(db, { userId, side: "pile", ...filter });
const agents = (userId: string, filter: Omit<InboxFilter, "userId" | "side"> = {}) =>
  inbox(db, { userId, side: "agents", ...filter });

/** Kurzform: je Eintrag Referenz und Gründe. */
const summary = (result: Inbox) => result.items.map((e) => [e.ref, ...e.reasons]);

/** Setzt Zeitstempel einer Tabelle per SQL, um Reihenfolgen und Zeiten genau zu prüfen. */
const setTime = (table: string, column: string, id: string, at: number, key = "id") =>
  db.$client.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`).run(at, id);

describe("Durchsicht: Versionen in Prüfung (ADR 0021, ADR 0022)", () => {
  test("die aktuelle Version eines Agenten in Prüfung wartet in niemandes `me`, steht aber in der `pile` jedes Bearbeiters", () => {
    const { project, bot, botActor, rainer, anna, anker } = seed();
    setVersionStatus(db, botActor, anker.id, 1, { status: "review" });
    // Auch eine ohne Benutzer (Admin-Token) angelegte Version in Prüfung ist vorgelegt.
    const fremd = asset(project.id, "Fremd");
    setVersionStatus(db, { userId: null }, fremd.id, 1, { status: "review" });

    // Rainer und Anna sind Bearbeiter in Space Boys; ausdrücklich handlungsberechtigt ändert sich nichts.
    for (const user of [rainer, anna]) {
      expect(me(user.id).items, user.handle).toEqual([]);
      expect(me(user.id, { actionableProjectIds: [project.id] }).items, user.handle).toEqual([]);
      expect(agents(user.id).items, user.handle).toEqual([]);
      expect(summary(pile(user.id)), user.handle).toEqual([
        ["space-boys/fremd", "review"],
        ["space-boys/anker", "review"],
      ]);
      expect(inboxCounts(db, { userId: user.id }), user.handle).toEqual({
        me: 0,
        pile: 2,
        agents: 0,
      });
    }
    // Der Agent sieht seine eigene Vorlage nicht: `review` zählt nur fremde Versionen.
    expect(summary(pile(bot.id))).toEqual([["space-boys/fremd", "review"]]);
  });

  test("ein Kommentar daran nimmt sie aus der Durchsicht und stellt sie als `open_thread` zu „Wartet auf Agenten“", () => {
    const { botActor, rainer, anker } = seed();
    setVersionStatus(db, botActor, anker.id, 1, { status: "review" });
    expect(summary(pile(rainer.id))).toEqual([["space-boys/anker", "review"]]);

    createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });

    expect(me(rainer.id).items).toEqual([]);
    expect(pile(rainer.id).items).toEqual([]);
    expect(summary(agents(rainer.id))).toEqual([["space-boys/anker", "open_thread"]]);
    // Die Version bleibt in Prüfung.
    expect(agents(rainer.id).items[0]).toMatchObject({ currentVersion: 1, status: "review" });
    expect(inboxCounts(db, { userId: rainer.id })).toEqual({ me: 0, pile: 0, agents: 1 });
  });

  test("Einträge zu Assets: die Vorschau ist das Thumbnail der aktuellen Version, ohne Benutzer ist der Ersteller `null`", () => {
    const { project, botActor, rainer, anna, anker, v1 } = seed();
    registerBlob(db, { sha256: "b".repeat(64), size: 1, mime: "image/webp" });
    addGeneratedRendition(db, v1.id, "thumb-256", "b".repeat(64));
    setVersionStatus(db, botActor, anker.id, 1, { status: "review" });
    createComment(db, anna.actor, { assetId: anker.id, body: "@rainer sieh dir das an" });
    const fremd = asset(project.id, "Fremd");
    createComment(db, anna.actor, { assetId: fremd.id, body: "@rainer und das" });

    const entries = me(rainer.id).items;
    expect(entries.find((e) => e.assetId === anker.id)).toMatchObject({
      status: "review",
      reasons: ["mentioned"],
      thumbnailSha256: "b".repeat(64),
      creator: { handle: "comfy-bot", kind: "agent" },
    });
    expect(entries.find((e) => e.assetId === fremd.id)).toMatchObject({
      reasons: ["mentioned"],
      thumbnailSha256: null,
      creator: null,
    });
  });
});

describe("Wartet auf dich: candidates (ADR 0020)", () => {
  /** Slugs der Einträge in „Wartet auf dich“ des Benutzers, sortiert. */
  const waitingFor = (userId: string) =>
    me(userId)
      .items.map((e) => e.slug)
      .sort();

  test("ein Set ohne Entscheidung mit Kandidaten wartet; Behalten ändert nichts; Zähler wie am Set", () => {
    const { rainer, set, ids } = seedSet(3);
    const [entry, ...rest] = me(rainer.id).items;
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      kind: "candidate_set",
      assetId: set.id,
      ref: "space-boys/anker-lauf",
      type: "image",
      currentVersion: null,
      status: null,
      reasons: ["candidates"],
      creator: { handle: "comfy-bot", kind: "agent" },
      counts: { total: 3, kept: 0 },
    });

    // „Behalten“ (ein Kandidat wird ein eigenes Asset) ist keine Entscheidung.
    promoteCandidates(db, rainer.actor, set.id, {
      ids: [ids[0] ?? ""],
      target: { kind: "new-asset", name: "Anker extra" },
    });
    const after = me(rainer.id).items;
    expect(summary({ items: after })).toEqual([["space-boys/anker-lauf", "candidates"]]);
    expect(after[0]?.counts).toEqual({ total: 3, kept: 1 });
    expect(after[0]?.counts).toEqual(getCandidateSet(db, set.id).counts);
  });

  test("ein Set mit Favorit des Agenten wartet nicht, mit Ziel angelegt oder ohne; eines ohne Favorit wartet, bis ein Mensch entscheidet (ADR 0021)", () => {
    const { project, rainer, anna, bot, set } = seedSet(3);
    const boje = createAsset(db, { project: project.id, name: "Boje" });
    const withTarget = createCandidateSet(db, {
      project: project.id,
      name: "Boje-Lauf",
      target: boje.id,
    });
    addCandidates(db, withTarget.id, [{ files }, { files }], bot.id);
    // Ohne Favorit überlässt der Agent die Wahl dem Menschen: Beide warten.
    expect(waitingFor(rainer.id)).toEqual(["anker-lauf", "boje-lauf"]);

    // Mit Favorit wartet keins, weder das mit Ziel noch das ohne (dort legt der Favorit das Ziel an): Es verlässt `me`
    // und steht als `set_open` in der Durchsicht (ADR 0022), angesehen hat es ja noch niemand. Bei Agenten steht es nicht.
    setFavorite(db, { userId: bot.id }, set.id, 2);
    setFavorite(db, { userId: bot.id }, withTarget.id, 1);
    for (const user of [rainer, anna]) {
      expect(me(user.id).items, user.handle).toEqual([]);
      expect(summary(pile(user.id)), user.handle).toEqual([
        ["space-boys/boje-lauf", "set_open"],
        ["space-boys/anker-lauf", "set_open"],
      ]);
      expect(inboxCounts(db, { userId: user.id }), user.handle).toEqual({
        me: 0,
        pile: 2,
        agents: 0,
      });
    }

    // Ohne Favorit wartet ein Set, bis ein Mensch entscheidet; wer entschieden hat, ist gleich.
    const third = createCandidateSet(db, { project: project.id, name: "Dritter Lauf" });
    addCandidates(db, third.id, [{ files }, { files }], bot.id);
    expect(summary(me(rainer.id))).toEqual([["space-boys/dritter-lauf", "candidates"]]);
    decideSet(db, anna.actor, third.id, { kind: "picked", number: 2, makeCurrent: true });
    expect(me(rainer.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: rainer.id }).me).toBe(0);
    decideSet(db, rainer.actor, third.id, { kind: "none", reasons: ["style"] });
    expect(me(rainer.id).items).toEqual([]);
  });

  test("überholt: ein später angelegtes Set desselben Projekts mit demselben Ziel nimmt den Platz ein", () => {
    const { project, rainer, bot, anker } = seed();
    const run = (name: string, options: { target?: string } = {}) => {
      const created = createCandidateSet(db, { project: project.id, name, ...options });
      addCandidates(db, created.id, [{ files }], bot.id);
      return created;
    };
    const set = run("Anker-Lauf", { target: anker.id });
    // Ein Set ohne Ziel und eines mit einem anderen Ziel überholen nichts.
    const other = createAsset(db, { project: project.id, name: "Boje" });
    run("Ohne Ziel");
    run("Boje-Lauf", { target: other.id });
    expect(waitingFor(rainer.id)).toEqual(["anker-lauf", "boje-lauf", "ohne-ziel"]);

    // Ein neuerer Lauf mit demselben Ziel: Nur er wartet; der alte bleibt über seine Seite erreichbar und entscheidbar.
    const second = run("Zweiter Lauf", { target: "space-boys/anker" });
    expect(waitingFor(rainer.id)).toEqual(["boje-lauf", "ohne-ziel", "zweiter-lauf"]);
    expect(inboxCounts(db, { userId: rainer.id }).me).toBe(3);
    expect(getCandidateSet(db, set.id)).toMatchObject({
      decision: null,
      favorite: null,
      target: { ref: "space-boys/anker" },
    });

    // Bei gleicher Anlagezeit gilt das mit der größeren ID als später angelegt.
    for (const id of [set.id, second.id]) setTime("assets", "created_at", id, 1000);
    const newer = set.id > second.id ? "anker-lauf" : "zweiter-lauf";
    expect(waitingFor(rainer.id)).toEqual([newer, "boje-lauf", "ohne-ziel"].sort());

    // Das neuere Set zählt auch entschieden: Für das Ziel hat ein Mensch schon gewählt.
    decideSet(db, rainer.actor, newer === "anker-lauf" ? set.id : second.id, {
      kind: "picked",
      number: 1,
      makeCurrent: true,
    });
    expect(waitingFor(rainer.id)).toEqual(["boje-lauf", "ohne-ziel"]);
  });

  test("ein neuerer Lauf mit Favorit überholt einen älteren ohne: Für das Ziel gilt dann der Favorit", () => {
    const { project, rainer, bot, anker } = seed();
    const run = (name: string) => {
      const created = createCandidateSet(db, { project: project.id, name, target: anker.id });
      addCandidates(db, created.id, [{ files }, { files }], bot.id);
      return created;
    };
    run("Erster Lauf");
    expect(waitingFor(rainer.id)).toEqual(["erster-lauf"]);

    // Lauf 2 mit Favorit wartet selbst nicht und nimmt Lauf 1 trotzdem den Platz.
    const second = run("Zweiter Lauf");
    setFavorite(db, { userId: bot.id }, second.id, 2);
    expect(me(rainer.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: rainer.id }).me).toBe(0);

    // Ein noch neuerer Lauf ohne Favorit fragt wieder: Nur er wartet.
    run("Dritter Lauf");
    expect(waitingFor(rainer.id)).toEqual(["dritter-lauf"]);
  });

  test("ein leerer oder verworfener neuerer Lauf überholt nicht: Sonst wartete für das Ziel gar nichts mehr", () => {
    const { project, rainer, bot, anker } = seed();
    const target = anker.id;
    const set = createCandidateSet(db, { project: project.id, name: "Anker-Lauf", target });
    addCandidates(db, set.id, [{ files }, { files }], bot.id);
    const waiting = () => me(rainer.id).items.map((e) => e.slug);
    // Der Agent legt Lauf 2 an und bricht vor den Kandidaten ab: Lauf 1 wartet weiter.
    const empty = createCandidateSet(db, { project: project.id, name: "Leerer Lauf", target });
    expect(waiting()).toEqual(["anker-lauf"]);
    // Kommen die Kandidaten doch noch, nimmt Lauf 2 den Platz ein.
    addCandidates(db, empty.id, [{ files }], bot.id);
    expect(waiting()).toEqual(["leerer-lauf"]);
    // Verwirft Rainer Lauf 2 (archiviert, ohne Entscheidung), wartet wieder Lauf 1.
    setAssetArchived(db, empty.id, true);
    expect(waiting()).toEqual(["anker-lauf"]);
    // Ein archivierter, aber entschiedener Lauf überholt weiter: Für das Ziel ist gewählt.
    setAssetArchived(db, empty.id, false);
    decideSet(db, rainer.actor, empty.id, { kind: "picked", number: 1, makeCurrent: true });
    setAssetArchived(db, empty.id, true);
    expect(waiting()).toEqual([]);
  });

  test("ein überholtes Set in einem anderen Projekt zählt nicht", () => {
    const { project, rainer, bot, anker } = seed();
    const set = createCandidateSet(db, {
      project: project.id,
      name: "Anker-Lauf",
      target: anker.id,
    });
    addCandidates(db, set.id, [{ files }, { files }], bot.id);
    const later = createCandidateSet(db, {
      project: project.id,
      name: "Zweiter Lauf",
      target: anker.id,
    });
    addCandidates(db, later.id, [{ files }], bot.id);
    expect(me(rainer.id).items.map((e) => e.slug)).toEqual(["zweiter-lauf"]);
    // Das neuere Set zieht in ein anderes Projekt um: Im Projekt des Ziels überholt es nichts mehr.
    const other = createProject(db, { name: "Andere" });
    db.$client.prepare("UPDATE assets SET project_id = ? WHERE id = ?").run(other.id, later.id);
    expect(me(rainer.id).items.map((e) => e.slug)).toContain("anker-lauf");
  });

  test("ein leeres Set wartet auf nichts; das Thumbnail ist das des ersten Kandidaten mit einem", () => {
    const { project, rainer, set, ids } = seedSet(3);
    createCandidateSet(db, { project: project.id, name: "Leer" });
    registerBlob(db, { sha256: "b".repeat(64), size: 1, mime: "image/webp" });
    registerBlob(db, { sha256: "c".repeat(64), size: 1, mime: "image/webp" });
    // Kandidat 1 hat (noch) keins, 2 und 3 schon: Die Vorschau zeigt Kandidat 2.
    addGeneratedRendition(db, ids[2] ?? "", "thumb-256", "c".repeat(64));
    addGeneratedRendition(db, ids[1] ?? "", "thumb-256", "b".repeat(64));
    const items = me(rainer.id).items;
    expect(items.map((e) => e.assetId)).toEqual([set.id]);
    expect(items[0]?.thumbnailSha256).toBe("b".repeat(64));
  });

  test("seit: der älteste Kandidat, geändert: der jüngste", () => {
    const { rainer, ids } = seedSet(3);
    [100, 200, 300].forEach((at, i) => {
      setTime("versions", "created_at", ids[i] ?? "", at);
    });
    const entry = me(rainer.id).items[0];
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([100, 300]);
  });
});

describe("Wartet auf dich: fix_reported", () => {
  test("der Agent erledigt einen Thread des Aufrufers in der aktuellen Version", () => {
    const { project, bot, botActor, rainer, anna, anker } = seed();
    const root = createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
    expect(me(rainer.id).items).toEqual([]);

    resolveComment(db, botActor, root.id, { version: 2 });
    const { items, nextCursor } = me(rainer.id);
    expect(nextCursor).toBeUndefined();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "asset",
      assetId: anker.id,
      ref: "space-boys/anker",
      projectId: project.id,
      projectSlug: "space-boys",
      slug: "anker",
      name: "Anker",
      type: "image",
      currentVersion: 2,
      status: "draft",
      reasons: ["fix_reported"],
      thumbnailSha256: null,
      counts: null,
      creator: { handle: "comfy-bot", kind: "agent" },
    });
    expect(items[0]?.since).toEqual(items[0]?.changedAt);
    // Es ist Rainers Thread, nicht Annas.
    expect(me(anna.id).items).toEqual([]);

    // Der Punkt endet mit dem Urteil über die Version; dass sie in Prüfung ist, fügt nichts hinzu (ADR 0021).
    setVersionStatus(db, botActor, anker.id, 2, { status: "review" });
    expect(summary(me(rainer.id))).toEqual([["space-boys/anker", "fix_reported"]]);
    setVersionStatus(db, rainer.actor, anker.id, 2, { status: "approved" });
    expect(me(rainer.id).items).toEqual([]);
    setVersionStatus(db, rainer.actor, anker.id, 2, { status: "rejected" });
    expect(me(rainer.id).items).toEqual([]);
    setVersionStatus(db, rainer.actor, anker.id, 2, { status: "draft" });
    expect(summary(me(rainer.id))).toEqual([["space-boys/anker", "fix_reported"]]);
  });

  test("Wiederöffnen, eine neuere Version, ein Mensch als Erledigender und eine fehlende Version zählen nicht", () => {
    const { bot, botActor, rainer, anna, anker } = seed();
    const root = createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });

    resolveComment(db, anna.actor, root.id, { version: 2 });
    expect(me(rainer.id).items).toEqual([]);
    resolveComment(db, botActor, root.id);
    expect(me(rainer.id).items).toEqual([]);
    resolveComment(db, botActor, root.id, { version: 1 });
    expect(me(rainer.id).items).toEqual([]);

    resolveComment(db, botActor, root.id, { version: 2 });
    expect(me(rainer.id).items).toHaveLength(1);
    // Mit einer weiteren Version steht der Fix nicht mehr in der aktuellen.
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
    expect(me(rainer.id).items).toEqual([]);
    makeVersionCurrent(db, anker.id, 2);
    expect(me(rainer.id).items).toHaveLength(1);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    expect(me(rainer.id).items).toEqual([]);
  });

  test("die Zeit ist der Zeitpunkt des Erledigens", () => {
    const { bot, botActor, rainer, anker } = seed();
    const first = createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });
    const second = createComment(db, rainer.actor, { assetId: anker.id, body: "Anker größer" });
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
    resolveComment(db, botActor, first.id, { version: 2 });
    resolveComment(db, botActor, second.id, { version: 2 });
    setTime("comments", "resolved_at", first.id, 1000);
    setTime("comments", "resolved_at", second.id, 4000);
    const [entry] = me(rainer.id).items;
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([1000, 4000]);
  });

  test("ein neuer offener Wurzelthread des Aufrufers an der aktuellen Version beendet den Punkt; einer an einer älteren Version oder eine Antwort nicht", () => {
    const { bot, botActor, rainer, anna, anker } = seed();
    const root = createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
    resolveComment(db, botActor, root.id, { version: 2 });
    const fixed = [["space-boys/anker", "fix_reported"]];
    expect(summary(me(rainer.id))).toEqual(fixed);

    // Ein weiterer Thread an v1 liegt beim Agenten, der Fix in v2 wartet weiter auf Rainer.
    createComment(db, rainer.actor, { assetId: anker.id, version: 1, body: "Kette auch" });
    expect(summary(me(rainer.id))).toEqual(fixed);
    expect(summary(agents(rainer.id))).toEqual([["space-boys/anker", "open_thread"]]);
    // Annas Thread an v2 und Rainers Antwort darauf ändern nichts.
    const annas = createComment(db, anna.actor, { assetId: anker.id, body: "Zu dunkel" });
    createComment(db, rainer.actor, { assetId: anker.id, parentId: annas.id, body: "Stimmt" });
    expect(summary(me(rainer.id))).toEqual(fixed);

    // Rainer kommentiert v2 selbst: Der Ball liegt beim Agenten, der Eintrag wechselt die Seite.
    const again = createComment(db, rainer.actor, { assetId: anker.id, body: "Jetzt zu hell" });
    expect(me(rainer.id).items).toEqual([]);
    expect(summary(agents(rainer.id))).toEqual([["space-boys/anker", "open_thread"]]);
    expect(inboxCounts(db, { userId: rainer.id })).toEqual({ me: 0, pile: 0, agents: 1 });

    // Erledigt der Agent den neuen Thread ohne neue Version, ist der Fix in v2 wieder dran.
    resolveComment(db, botActor, again.id);
    expect(summary(me(rainer.id))).toEqual(fixed);
    expect(inboxCounts(db, { userId: rainer.id })).toEqual({ me: 1, pile: 0, agents: 1 });
  });
});

describe("Wartet auf dich: mentioned", () => {
  test("offener Thread, in dem ein anderer den Aufrufer erwähnt, in der Wurzel oder einer Antwort", () => {
    const { project, botActor, rainer, anna, anker } = seed();
    const kabine = asset(project.id, "Kabine", anna.id);
    const inRoot = createComment(db, anna.actor, { assetId: anker.id, body: "@rainer passt das?" });
    const root = createComment(db, anna.actor, { assetId: kabine.id, body: "Zu groß" });
    createComment(db, botActor, {
      assetId: kabine.id,
      parentId: root.id,
      body: "Das soll @Rainer entscheiden",
    });
    // Sich selbst zu erwähnen ist kein Grund.
    createComment(db, rainer.actor, { assetId: anker.id, body: "Notiz für @rainer" });
    setTime("comments", "created_at", inRoot.id, 1000);
    db.$client.prepare("UPDATE comments SET created_at = 2000 WHERE parent_id = ?").run(root.id);
    setTime("comments", "created_at", root.id, 500);

    const result = me(rainer.id);
    expect(summary(result)).toEqual([
      ["space-boys/kabine", "mentioned"],
      ["space-boys/anker", "mentioned"],
    ]);
    // Seit der Erwähnung, nicht seit dem Wurzelkommentar.
    expect(result.items.map((e) => [e.since.getTime(), e.changedAt.getTime()])).toEqual([
      [2000, 2000],
      [1000, 1000],
    ]);
    expect(result.items[0]).toMatchObject({ currentVersion: 1, status: "draft" });

    resolveComment(db, anna.actor, root.id);
    expect(summary(me(rainer.id))).toEqual([["space-boys/anker", "mentioned"]]);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    expect(me(rainer.id).items).toHaveLength(2);
    // Wird die Erwähnung herausbearbeitet, fällt der Thread heraus.
    updateComment(db, anna.actor, inRoot.id, "Passt das?");
    expect(summary(me(rainer.id))).toEqual([["space-boys/kabine", "mentioned"]]);
  });

  test("auch an Kandidaten eines Sets; Bearbeiten und Wiederöffnen sind Änderungen", () => {
    const { rainer, anna, set } = seedSet(2);
    decideSet(db, rainer.actor, set.id, { kind: "none" });
    expect(me(rainer.id).items).toEqual([]);
    const root = createComment(db, anna.actor, {
      assetId: set.id,
      version: 2,
      body: "@rainer der hier?",
    });
    expect(me(rainer.id).items[0]).toMatchObject({ kind: "candidate_set", reasons: ["mentioned"] });

    setTime("comments", "created_at", root.id, 1000);
    setTime("comments", "edited_at", root.id, 3000);
    const [entry] = me(rainer.id).items;
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([1000, 3000]);
    resolveComment(db, rainer.actor, root.id);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    setTime("comments", "reopened_at", root.id, 5000);
    expect(me(rainer.id).items[0]?.changedAt.getTime()).toBe(5000);
  });

  test("öffnet der Erwähnte den Thread selbst wieder, schiebt das `changedAt` nicht vor (#185)", () => {
    const { rainer, anna, anker } = seed();
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "@rainer passt das?" });
    setTime("comments", "created_at", root.id, 1000);
    const changedAt = () => me(rainer.id).items[0]?.changedAt.getTime();
    expect(changedAt()).toBe(1000);

    resolveComment(db, anna.actor, root.id);
    reopenComment(db, rainer.actor, root.id);
    setTime("comments", "reopened_at", root.id, 5000);
    expect(changedAt()).toBe(1000);

    // Ein anderer öffnet wieder: eine Änderung.
    resolveComment(db, rainer.actor, root.id);
    reopenComment(db, anna.actor, root.id);
    setTime("comments", "reopened_at", root.id, 6000);
    expect(changedAt()).toBe(6000);
  });
});

describe("Wartet auf dich: mehrere Gründe", () => {
  test("ein Eintrag je Asset mit allen Gründen; seit ist der älteste, geändert der jüngste", () => {
    const { botActor, rainer, anna, anker } = seed();
    const root = createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });
    resolveComment(db, botActor, root.id, { version: 1 });
    const mention = createComment(db, anna.actor, { assetId: anker.id, body: "@rainer ansehen" });
    createComment(db, anna.actor, { assetId: anker.id, body: "@rainer noch mal ansehen" });
    setTime("comments", "resolved_at", root.id, 1000);
    setTime("comments", "created_at", mention.id, 5000);
    db.$client.prepare("UPDATE comments SET created_at = 3000 WHERE id != ?").run(mention.id);

    const { items } = me(rainer.id);
    expect(items).toHaveLength(1);
    expect(items[0]?.reasons).toEqual(["fix_reported", "mentioned"]);
    expect([items[0]?.since.getTime(), items[0]?.changedAt.getTime()]).toEqual([1000, 5000]);
  });
});

describe("Wartet auf dich: nur wo der Benutzer handeln darf (`actionableProjectIds`, ADR 0016)", () => {
  /**
   * Im Projekt Space Boys: ein Set mit Kandidaten ohne Favorit (`candidates`), Kabine mit einem vom Agenten erledigten
   * Thread Rainers (`fix_reported`), an Anker eine Erwähnung Rainers durch Anna (`mentioned`) und ein offener Thread
   * Rainers an einer Agenten-Version (`open_thread`). Dazu ein zweites Projekt mit einem Set ohne Favorit. Anker und
   * Fremd im zweiten Projekt sind in Prüfung; das bringt sie in keinem Fall in den Eingang (ADR 0021).
   */
  function seedAll() {
    const base = seedSet(2);
    const { project, bot, botActor, rainer, anna, anker } = base;
    setVersionStatus(db, botActor, anker.id, 1, { status: "review" });
    createComment(db, anna.actor, { assetId: anker.id, body: "@rainer schau mal" });
    const kabine = asset(project.id, "Kabine", bot.id);
    const root = createComment(db, rainer.actor, { assetId: kabine.id, body: "Rost heller" });
    resolveComment(db, botActor, root.id, { version: 1 });
    const boje = asset(project.id, "Boje", bot.id);
    createComment(db, rainer.actor, { assetId: boje.id, body: "Zu groß" });
    const other = createProject(db, { name: "Andere" });
    const fremd = asset(other.id, "Fremd", bot.id);
    setVersionStatus(db, botActor, fremd.id, 1, { status: "review" });
    const fremdLauf = createCandidateSet(db, { project: other.id, name: "Fremd-Lauf" });
    addCandidates(db, fremdLauf.id, [{ files }], bot.id);
    return { ...base, other };
  }
  const reasonsOf = (result: Inbox) => [...new Set(result.items.flatMap((e) => e.reasons))].sort();

  test("ohne Handlungsrecht fehlt `candidates`, die übrigen Gründe bleiben; Zähler gleich den Listen", () => {
    const { project, other, rainer } = seedAll();
    const both = [project.id, other.id];
    const all = { projectIds: both };
    expect(reasonsOf(me(rainer.id, all))).toEqual(["candidates", "fix_reported", "mentioned"]);
    // Versionen in Prüfung stehen in keiner Rolle im Eingang.
    expect(summary(me(rainer.id, all)).map(([ref]) => ref)).not.toContain("andere/fremd");
    // Betrachter oder Kommentator überall: keine Handlung.
    const none = { projectIds: both, actionableProjectIds: [] };
    expect(reasonsOf(me(rainer.id, none))).toEqual(["fix_reported", "mentioned"]);
    expect(summary(me(rainer.id, none)).map(([ref]) => ref)).toEqual(
      expect.not.arrayContaining(["andere/fremd-lauf", "space-boys/anker-lauf"]),
    );
    // Bearbeiter nur im zweiten Projekt: dort `candidates`, in Space Boys nichts zum Handeln.
    const second = { projectIds: both, actionableProjectIds: [other.id] };
    expect(summary(me(rainer.id, second)).filter((e) => e.includes("candidates"))).toEqual([
      ["andere/fremd-lauf", "candidates"],
    ]);
    expect(summary(me(rainer.id, second)).map(([ref]) => ref)).not.toContain("andere/fremd");
    // Die Sicht `agents` ist unverändert.
    expect(agents(rainer.id, none)).toEqual(agents(rainer.id, all));
    expect(reasonsOf(agents(rainer.id, none))).toEqual(["open_thread"]);
    // Zähler und Listen bleiben gleich lang.
    for (const filter of [all, none, second]) {
      expect(inboxCounts(db, { userId: rainer.id, ...filter })).toEqual({
        me: me(rainer.id, filter).items.length,
        pile: pile(rainer.id, filter).items.length,
        agents: agents(rainer.id, filter).items.length,
      });
    }
  });

  test("mit `project` gilt dieselbe Regel; undefiniert heißt alle erlaubten", () => {
    const { project, other, rainer } = seedAll();
    const inProject = (actionableProjectIds?: string[]) =>
      reasonsOf(me(rainer.id, { project: project.slug, actionableProjectIds }));
    expect(inProject()).toEqual(["candidates", "fix_reported", "mentioned"]);
    expect(inProject([project.id])).toEqual(["candidates", "fix_reported", "mentioned"]);
    expect(inProject([other.id])).toEqual(["fix_reported", "mentioned"]);
    expect(inProject([])).toEqual(["fix_reported", "mentioned"]);
    // Handlungsrecht außerhalb der Reichweite zählt nicht.
    expect(
      reasonsOf(me(rainer.id, { projectIds: [project.id], actionableProjectIds: [other.id] })),
    ).toEqual(["fix_reported", "mentioned"]);
    // Ohne Reichweite nichts, in beiden Sichten und in den Zählern.
    const empty = { projectIds: [], actionableProjectIds: [] };
    expect(me(rainer.id, empty).items).toEqual([]);
    expect(agents(rainer.id, empty).items).toEqual([]);
    expect(inboxCounts(db, { userId: rainer.id, ...empty })).toEqual({ me: 0, pile: 0, agents: 0 });
  });
});

describe("Wartet auf Agenten", () => {
  test("open_thread: offener Wurzelthread des Aufrufers an einer Version eines Agenten", () => {
    const { project, botActor, rainer, anna, anker } = seed();
    const own = asset(project.id, "Eigenes", rainer.id);
    // Weder an der eigenen Version noch Annas Thread noch eine Antwort sind Punkte des Aufrufers bei Agenten.
    createComment(db, rainer.actor, { assetId: own.id, body: "Notiz" });
    const annas = createComment(db, anna.actor, { assetId: anker.id, body: "Von Anna" });
    createComment(db, rainer.actor, { assetId: anker.id, parentId: annas.id, body: "Stimmt" });
    expect(agents(rainer.id).items).toEqual([]);

    const root = createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });
    const { items } = agents(rainer.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "asset",
      assetId: anker.id,
      ref: "space-boys/anker",
      currentVersion: 1,
      status: "draft",
      reasons: ["open_thread"],
      creator: { handle: "comfy-bot", kind: "agent" },
    });
    // Eine Antwort des Agenten erledigt nichts; erledigt der Agent, ist der Punkt weg, wiedergeöffnet wieder da.
    createComment(db, botActor, { assetId: anker.id, parentId: root.id, body: "Mache ich" });
    expect(agents(rainer.id).items).toHaveLength(1);
    resolveComment(db, botActor, root.id, { version: 1 });
    expect(agents(rainer.id).items).toEqual([]);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    expect(agents(rainer.id).items).toHaveLength(1);
    // Die Sichten sind getrennt: Annas Thread steht bei ihr, nicht bei Rainer.
    expect(summary(agents(anna.id))).toEqual([["space-boys/anker", "open_thread"]]);
    expect(me(rainer.id).items).toEqual([]);
  });

  test("open_thread: seit dem Anlegen bzw. Wiederöffnen; geändert durch Antworten anderer, nicht eigene", () => {
    const { botActor, rainer, anker } = seed();
    const root = createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });
    setTime("comments", "created_at", root.id, 1000);
    let [entry] = agents(rainer.id).items;
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([1000, 1000]);

    const own = createComment(db, rainer.actor, {
      assetId: anker.id,
      parentId: root.id,
      body: "Nachgefasst",
    });
    setTime("comments", "created_at", own.id, 2000);
    entry = agents(rainer.id).items[0];
    expect(entry?.changedAt.getTime()).toBe(1000);

    const reply = createComment(db, botActor, {
      assetId: anker.id,
      parentId: root.id,
      body: "Bin dran",
    });
    setTime("comments", "created_at", reply.id, 3000);
    entry = agents(rainer.id).items[0];
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([1000, 3000]);

    resolveComment(db, botActor, root.id);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    setTime("comments", "reopened_at", root.id, 4000);
    entry = agents(rainer.id).items[0];
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([4000, 4000]);
  });

  test("open_thread: auch an Kandidaten eines Sets", () => {
    const { rainer, set, ids } = seedSet(2);
    createComment(db, rainer.actor, { assetId: set.id, version: 2, body: "Der hier gefällt" });
    const [entry] = agents(rainer.id).items;
    expect(entry).toMatchObject({
      kind: "candidate_set",
      assetId: set.id,
      reasons: ["open_thread"],
      counts: { total: 2, kept: 0 },
    });
    expect(ids).toHaveLength(2);
  });

  test("rejected: Verwerfung des Aufrufers an der aktuellen Version eines Agenten", () => {
    const { project, bot, rainer, anna, anker } = seed();
    const fremd = asset(project.id, "Fremd", anna.id);
    const eigen = asset(project.id, "Eigen", rainer.id);
    setVersionStatus(db, rainer.actor, fremd.id, 1, { status: "rejected" });
    setVersionStatus(db, rainer.actor, eigen.id, 1, { status: "rejected" });
    expect(agents(rainer.id).items).toEqual([]);

    setVersionStatus(db, rainer.actor, anker.id, 1, { status: "rejected", reason: "Zu dunkel" });
    const [entry] = agents(rainer.id).items;
    expect(entry).toMatchObject({
      assetId: anker.id,
      currentVersion: 1,
      status: "rejected",
      reasons: ["rejected"],
      creator: { handle: "comfy-bot" },
    });
    expect(entry?.since).toEqual(entry?.changedAt);
    // Eine Verwerfung durch Anna ist ihr Punkt, nicht Rainers.
    const kabine = asset(project.id, "Kabine", bot.id);
    setVersionStatus(db, anna.actor, kabine.id, 1, { status: "rejected" });
    expect(agents(rainer.id).items.map((e) => e.ref)).toEqual(["space-boys/anker"]);
    expect(agents(anna.id).items.map((e) => e.ref)).toEqual(["space-boys/kabine"]);

    // Eine neue Version erledigt die Verwerfung; wieder aktuell, ist sie wieder offen.
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
    expect(agents(rainer.id).items).toEqual([]);
    makeVersionCurrent(db, anker.id, 1);
    expect(agents(rainer.id).items).toHaveLength(1);
    expect(me(rainer.id).items).toEqual([]);
  });

  test("rejected: die Zeit ist die letzte Verwerfung", () => {
    const { rainer, anker, v1 } = seed();
    setVersionStatus(db, rainer.actor, anker.id, 1, { status: "rejected" });
    setTime("status_changes", "created_at", v1.id, 1000, "version_id");
    expect(agents(rainer.id).items[0]?.changedAt.getTime()).toBe(1000);
    setVersionStatus(db, rainer.actor, anker.id, 1, { status: "draft" });
    setVersionStatus(db, rainer.actor, anker.id, 1, { status: "rejected" });
    db.$client
      .prepare(
        "UPDATE status_changes SET created_at = 3000 WHERE to_status = 'rejected' AND created_at > 1000",
      )
      .run();
    expect(agents(rainer.id).items[0]?.changedAt.getTime()).toBe(3000);
  });

  test("open_thread und rejected an einem Eintrag", () => {
    const { rainer, anker } = seed();
    createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });
    setVersionStatus(db, rainer.actor, anker.id, 1, { status: "rejected" });
    expect(summary(agents(rainer.id))).toEqual([["space-boys/anker", "open_thread", "rejected"]]);
  });

  test("Ablauf: Agent liefert review → Mensch kommentiert → Agent erledigt in v2 → Mensch kommentiert v2 → Agent erledigt in v3 → Mensch gibt frei", () => {
    const { bot, botActor, rainer, anker } = seed();
    // Eine Version in Prüfung allein wartet auf niemanden (ADR 0021), steht aber in der Durchsicht (ADR 0022).
    setVersionStatus(db, botActor, anker.id, 1, { status: "review" });
    expect(me(rainer.id).items).toEqual([]);
    expect(agents(rainer.id).items).toEqual([]);
    expect(summary(pile(rainer.id))).toEqual([["space-boys/anker", "review"]]);
    expect(inboxCounts(db, { userId: rainer.id })).toEqual({ me: 0, pile: 1, agents: 0 });

    // Rainer kommentiert statt freizugeben: Der Ball liegt beim Agenten.
    const root = createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });
    expect(me(rainer.id).items).toEqual([]);
    expect(summary(agents(rainer.id))).toEqual([["space-boys/anker", "open_thread"]]);
    expect(inboxCounts(db, { userId: rainer.id })).toEqual({ me: 0, pile: 0, agents: 1 });

    // Der Agent liefert v2 in Prüfung und erledigt dort: als gemeldete Korrektur bei Rainer, nicht mehr beim Agenten.
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
    setVersionStatus(db, botActor, anker.id, 2, { status: "review" });
    resolveComment(db, botActor, root.id, { version: 2 });
    expect(summary(me(rainer.id))).toEqual([["space-boys/anker", "fix_reported"]]);
    expect(agents(rainer.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: rainer.id })).toEqual({ me: 1, pile: 0, agents: 0 });

    // Rainer kommentiert v2 über die Leiste: wieder beim Agenten.
    const again = createComment(db, rainer.actor, { assetId: anker.id, body: "Jetzt zu hell" });
    expect(me(rainer.id).items).toEqual([]);
    expect(summary(agents(rainer.id))).toEqual([["space-boys/anker", "open_thread"]]);
    expect(inboxCounts(db, { userId: rainer.id })).toEqual({ me: 0, pile: 0, agents: 1 });

    // Der Agent liefert v3 und erledigt dort; Rainer gibt frei, und nichts wartet mehr.
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
    resolveComment(db, botActor, again.id, { version: 3 });
    expect(summary(me(rainer.id))).toEqual([["space-boys/anker", "fix_reported"]]);
    expect(inboxCounts(db, { userId: rainer.id })).toEqual({ me: 1, pile: 0, agents: 0 });
    setVersionStatus(db, rainer.actor, anker.id, 3, { status: "approved" });
    expect(me(rainer.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: rainer.id })).toEqual({ me: 0, pile: 0, agents: 0 });
  });
});

describe("Lauf-Ausgang (ADR 0014)", () => {
  /** Ein Folge-Set, das von Kandidat 1 des Sets `from` ausgeht. */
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

  test("Wartet auf dich: ein entschiedenes Set wartet nicht mehr auf ein Urteil, wer auch entschied", () => {
    const { rainer, anna, set } = seedSet(3);
    expect(summary(me(rainer.id))).toEqual([["space-boys/anker-lauf", "candidates"]]);

    decideSet(db, anna.actor, set.id, { kind: "none" });
    expect(me(rainer.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: rainer.id }).me).toBe(0);
  });

  test("Wartet auf Agenten, outcome: die Entscheidung „Keiner passt“ des Aufrufers an einem Set eines Agenten", () => {
    const { rainer, anna, set } = seedSet(3);
    decideSet(db, rainer.actor, set.id, { kind: "none", reasons: ["style"], note: "Mehr wie #2" });
    decidedAt(set, 5_000);

    const [entry, ...rest] = agents(rainer.id).items;
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      kind: "candidate_set",
      assetId: set.id,
      ref: "space-boys/anker-lauf",
      reasons: ["outcome"],
      creator: { handle: "comfy-bot", kind: "agent" },
      counts: { total: 3, kept: 0 },
    });
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([5_000, 5_000]);
    expect(inboxCounts(db, { userId: rainer.id }).agents).toBe(1);

    // Die Entscheidung eines anderen steht in dessen Liste, nicht in der des Aufrufers; `picked` wartet auf niemanden.
    expect(agents(anna.id).items).toEqual([]);
    decideSet(db, anna.actor, set.id, { kind: "none" });
    expect(agents(rainer.id).items).toEqual([]);
    expect(summary(agents(anna.id))).toEqual([["space-boys/anker-lauf", "outcome"]]);
    decideSet(db, anna.actor, set.id, { kind: "picked", number: 1, makeCurrent: true });
    expect(agents(anna.id).items).toEqual([]);
  });

  test("Wartet auf Agenten, outcome: endet mit einem Folge-Set nach der Entscheidung", () => {
    const { project, rainer, set } = seedSet(3);
    createdAt(followUp(set, "Davor"), 4_000);
    createdAt(createCandidateSet(db, { project: project.id, name: "Ohne Verweis" }), 6_000);
    decideSet(db, rainer.actor, set.id, { kind: "none" });
    decidedAt(set, 5_000);
    expect(agents(rainer.id).items.map((e) => e.ref)).toEqual(["space-boys/anker-lauf"]);

    createdAt(followUp(set, "Folge"), 6_000);
    expect(agents(rainer.id).items).toEqual([]);
    expect(inboxCounts(db, { userId: rainer.id }).agents).toBe(0);

    // Neu entschieden, nach dem Folge-Set: Der Punkt ist wieder da.
    decideSet(db, rainer.actor, set.id, { kind: "none", note: "noch einmal" });
    decidedAt(set, 7_000);
    expect(summary(agents(rainer.id))).toEqual([["space-boys/anker-lauf", "outcome"]]);
  });

  test("Wartet auf Agenten, outcome: Kette über zwei Stufen", () => {
    const { rainer, bot, set: first } = seedSet(3);
    decideSet(db, rainer.actor, first.id, { kind: "none" });
    decidedAt(first, 5_000);
    const second = followUp(first, "Lauf 2");
    addCandidates(db, second.id, [{ files }], bot.id);
    createdAt(second, 6_000);
    expect(agents(rainer.id).items).toEqual([]);
    // Lauf 2 wartet auf das Urteil des Aufrufers, die Entscheidung an Lauf 1 ist erledigt.
    expect(summary(me(rainer.id)).map(([ref]) => ref)).toEqual(["space-boys/lauf-2"]);

    decideSet(db, rainer.actor, second.id, { kind: "none" });
    decidedAt(second, 7_000);
    expect(summary(agents(rainer.id))).toEqual([["space-boys/lauf-2", "outcome"]]);
    createdAt(followUp(second, "Lauf 3"), 8_000);
    expect(agents(rainer.id).items).toEqual([]);
  });

  test("Wartet auf Agenten, outcome: nur Sets mit Kandidaten eines Agenten; archivierte erscheinen nicht", () => {
    const { project, rainer, anna, set } = seedSet(2);
    // Ein Set, dessen Kandidaten nur Menschen angelegt haben, wartet auf keinen Agenten.
    const human = createCandidateSet(db, { project: project.id, name: "Von Anna" });
    addCandidates(db, human.id, [{ files }], anna.id);
    decideSet(db, rainer.actor, human.id, { kind: "none" });
    expect(agents(rainer.id).items).toEqual([]);

    decideSet(db, rainer.actor, set.id, { kind: "none" });
    expect(agents(rainer.id).items).toHaveLength(1);
    setAssetArchived(db, set.id, true);
    expect(agents(rainer.id).items).toEqual([]);
  });

  test("open_thread und outcome an einem Eintrag: Gründe in der Reihenfolge der Liste, seit ältester, geändert jüngster", () => {
    const { rainer, set, ids } = seedSet(2);
    const root = createComment(db, rainer.actor, {
      assetId: set.id,
      version: 2,
      body: "Rost zu orange",
    });
    setTime("comments", "created_at", root.id, 3_000);
    decideSet(db, rainer.actor, set.id, { kind: "none" });
    decidedAt(set, 5_000);
    expect(ids).toHaveLength(2);

    const [entry] = agents(rainer.id).items;
    expect(entry?.reasons).toEqual(["open_thread", "outcome"]);
    expect([entry?.since.getTime(), entry?.changedAt.getTime()]).toEqual([3_000, 5_000]);
  });
});

describe("Auswahl, Reihenfolge und Seiten", () => {
  /** Ein Thread Rainers am Asset, den der Agent in Version 1 erledigt (`fix_reported`); mit `at` zu dieser Zeit. */
  function reportFix(base: ReturnType<typeof seed>, assetId: string, at?: number) {
    const root = createComment(db, base.rainer.actor, { assetId, body: "Rost heller" });
    resolveComment(db, base.botActor, root.id, { version: 1 });
    if (at !== undefined) setTime("comments", "resolved_at", root.id, at);
  }

  /** Rainer hat in jedem Projekt etwas zu beurteilen: je Asset eine vom Agenten gemeldete Korrektur. */
  function seedFixes() {
    const base = seed();
    const other = createProject(db, { name: "Anderes" });
    const boje = asset(other.id, "Boje", base.bot.id);
    reportFix(base, base.anker.id);
    reportFix(base, boje.id);
    return { ...base, other, boje };
  }

  test("archivierte Assets und Projekte erscheinen nicht", () => {
    const { rainer, other, anker, boje } = seedFixes();
    expect(
      me(rainer.id)
        .items.map((e) => e.ref)
        .sort(),
    ).toEqual(["anderes/boje", "space-boys/anker"]);
    setAssetArchived(db, anker.id, true);
    expect(me(rainer.id).items.map((e) => e.ref)).toEqual(["anderes/boje"]);
    setProjectArchived(db, other.id, true);
    expect(me(rainer.id).items).toEqual([]);
    setProjectArchived(db, other.id, false);
    setAssetArchived(db, boje.id, true);
    expect(me(rainer.id).items).toEqual([]);
    setAssetArchived(db, anker.id, false);
    setAssetArchived(db, boje.id, false);
    expect(me(rainer.id).items).toHaveLength(2);
  });

  test("archivierte Sets, Threads und Verwerfungen erscheinen nicht", () => {
    const { rainer, set, ids, anker } = seedSet(2);
    createComment(db, rainer.actor, { assetId: anker.id, body: "Rost heller" });
    setVersionStatus(db, rainer.actor, anker.id, 1, { status: "rejected" });
    createComment(db, rainer.actor, { assetId: set.id, version: 1, body: "Der hier" });
    expect(ids).toHaveLength(2);
    expect(me(rainer.id).items.map((e) => e.assetId)).toEqual([set.id]);
    expect(
      agents(rainer.id)
        .items.map((e) => e.assetId)
        .sort(),
    ).toEqual([anker.id, set.id].sort());
    setAssetArchived(db, set.id, true);
    setAssetArchived(db, anker.id, true);
    expect(me(rainer.id).items).toEqual([]);
    expect(agents(rainer.id).items).toEqual([]);
  });

  test("Projekt-Filter und erlaubte Projekte; ein fremdes oder unbekanntes Projekt ist unbekannt", () => {
    const { project, other, rainer, anker, boje } = seedFixes();
    expect(me(rainer.id, { project: "anderes" }).items.map((e) => e.ref)).toEqual(["anderes/boje"]);
    expect(me(rainer.id, { project: project.id }).items.map((e) => e.ref)).toEqual([
      "space-boys/anker",
    ]);
    expect(me(rainer.id, { projectIds: [other.id] }).items.map((e) => e.ref)).toEqual([
      "anderes/boje",
    ]);
    expect(me(rainer.id, { projectIds: [] }).items).toEqual([]);
    expect(() => me(rainer.id, { project: "anderes", projectIds: [project.id] })).toThrow(
      expect.objectContaining({ code: "not_found", message: "Projekt nicht gefunden" }),
    );
    expect(() => me(rainer.id, { project: "gibts-nicht" })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    // Die Beschränkung gilt auch für „Wartet auf Agenten“.
    createComment(db, rainer.actor, { assetId: anker.id, body: "Anker heller" });
    createComment(db, rainer.actor, { assetId: boje.id, body: "Boje heller" });
    expect(agents(rainer.id, { projectIds: [other.id] }).items.map((e) => e.ref)).toEqual([
      "anderes/boje",
    ]);
    expect(agents(rainer.id, { project: "space-boys" }).items.map((e) => e.ref)).toEqual([
      "space-boys/anker",
    ]);
  });

  test("jüngste Änderung zuerst; bei gleicher Zeit entscheidet die Asset-ID, die größere zuerst", () => {
    const base = seed();
    const { project, bot, rainer } = base;
    const a = asset(project.id, "A", bot.id);
    const b = asset(project.id, "B", bot.id);
    const c = asset(project.id, "C", bot.id);
    reportFix(base, a.id, 3000);
    reportFix(base, b.id, 1000);
    reportFix(base, c.id, 3000);
    const refs = me(rainer.id).items.map((e) => e.name);
    expect(refs).toEqual(c.id > a.id ? ["C", "A", "B"] : ["A", "C", "B"]);
  });

  test("Cursor trennt Einträge mit gleicher Zeit nach Asset-ID: keiner fehlt, keiner ist doppelt", () => {
    const base = seed();
    const { project, bot, rainer } = base;
    for (let i = 0; i < 5; i++) {
      const a = asset(project.id, `Asset ${i}`, bot.id);
      reportFix(base, a.id, 1000);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = me(rainer.id, { limit: 2, cursor });
      seen.push(...page.items.map((e) => e.assetId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual([...seen].sort().reverse());
  });

  test("Cursor blättert ohne Doppelte und Lücken; ungültige Cursor und Grenzen des Limits", () => {
    const base = seed();
    const { project, bot, rainer } = base;
    const created = Array.from({ length: 7 }, (_, i) => {
      const a = asset(project.id, `Asset ${i}`, bot.id);
      // Gleiche Zeit für Asset 2 und 3: Die ID entscheidet.
      reportFix(base, a.id, 1000 + (i === 3 ? 2 : i) * 10);
      return a;
    });
    const all = me(rainer.id, { limit: 100 }).items.map((e) => e.assetId);
    expect(all).toHaveLength(7);

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = me(rainer.id, { limit: 3, cursor });
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items.map((e) => e.assetId));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(all);
    expect(new Set(seen).size).toBe(created.length);

    for (const bad of [
      "kaputt",
      Buffer.from("[1]").toString("base64url"),
      Buffer.from('["x","y"]').toString("base64url"),
      Buffer.from("[1,2]").toString("base64url"),
    ]) {
      expect(() => me(rainer.id, { cursor: bad }), bad).toThrow(
        expect.objectContaining({ code: "invalid", message: "Ungültiger Cursor" }),
      );
    }
    expect(me(rainer.id, { limit: 0 }).items).toHaveLength(1);
    expect(me(rainer.id, { limit: 100_000 }).items).toHaveLength(7);
  });

  test("inboxCounts zählt die Einträge beider Seiten, mit Projektbeschränkung", () => {
    // Zu beurteilen: Anker und das Set (2); an der Boje hat Rainer die aktuelle Version erneut kommentiert, sie liegt
    // beim Agenten, ebenso die verworfene Kabine (agents: 2).
    const { project, other, rainer, bot } = seedFixes();
    const set = createCandidateSet(db, { project: project.id, name: "Anker-Lauf" });
    addCandidates(db, set.id, [{ files }, { files }], bot.id);
    const boje = me(rainer.id, { project: "anderes" }).items[0];
    createComment(db, rainer.actor, { assetId: boje?.assetId ?? "", body: "Boje heller" });
    const kabine = asset(project.id, "Kabine", bot.id);
    setVersionStatus(db, rainer.actor, kabine.id, 1, { status: "rejected" });

    const counts = inboxCounts(db, { userId: rainer.id });
    expect(counts).toEqual({
      me: me(rainer.id, { limit: 200 }).items.length,
      pile: pile(rainer.id, { limit: 200 }).items.length,
      agents: agents(rainer.id, { limit: 200 }).items.length,
    });
    expect(counts.me).toBe(2);
    expect(counts.agents).toBe(2);
    expect(inboxCounts(db, { userId: rainer.id, projectIds: [other.id] })).toEqual({
      me: 0,
      pile: 0,
      agents: 1,
    });
    expect(inboxCounts(db, { userId: rainer.id, projectIds: [] })).toEqual({
      me: 0,
      pile: 0,
      agents: 0,
    });
    expect(inboxCounts(db, { userId: rainer.id, projectIds: [project.id] })).toEqual({
      me: 2,
      pile: 0,
      agents: 1,
    });
  });
});

describe("Last (N-3)", () => {
  test("100.000 Versionen, 10.000 Kommentare, 50 Kandidaten-Sets: Eingang und Zähler unter 300 ms", {
    timeout: 120_000,
  }, () => {
    const raw = db.$client;
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const rainer = addHuman(db, "rainer");
    const anna = addHuman(db, "anna");
    const now = Date.now();
    // Was der Seed anlegt, zählt er mit: je Grund die Zahl, und je Sicht die Assets, die etwas zu melden haben.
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
      // 24.500 Assets mit je 4 Versionen, jedes siebte von Anna, die übrigen vom Agenten. Die aktuelle Version ist in
      // Prüfung (jedes zehnte Asset; das allein bringt sie in keinen Eingang, ADR 0021), verworfen von Rainer (jedes
      // zehnte), freigegeben oder Entwurf; dazu ein Rauschen: Bei jedem vierten Asset steht die längst nicht mehr
      // aktuelle Version 1 noch auf `review`.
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
          insChange.run(`${id}s`, `${id}v4`, id, "rejected", rainer.id, at);
          if (byAgent) count("agents", "rejected", id);
        }
        // Jedes fünfte Asset hat einen Thread aus Kommentar und Antwort des Agenten; jeder zweite ist offen, ein
        // erledigter vom Agenten in der aktuellen Version. Jeder siebte Thread stammt von Anna und erwähnt Rainer;
        // alle anderen sind Rainers. Bei jedem vierten erledigten Thread Rainers hat Rainer die aktuelle Version danach
        // erneut kommentiert (statt der Antwort ein eigener offener Wurzelthread): Der Ball liegt wieder beim Agenten.
        if (i % 5 === 0) {
          const mention = i % 35 === 0;
          const open = i % 10 === 0;
          const again = !open && !mention && i % 40 === 15;
          const author = mention ? anna.id : rainer.id;
          insComment.run(
            `${id}c1`,
            id,
            `${id}v4`,
            null,
            author,
            "bitte heller",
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
            again ? rainer.id : bot.id,
            again ? "noch heller" : "ok",
            again ? "open" : null,
            null,
            null,
            null,
            at + 2,
          );
          if (mention) {
            insMention.run(`${id}c1`, rainer.id);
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
        "UPDATE assets SET set_outcome = 'none', set_outcome_reasons = '[\"style\"]', set_outcome_note = 'mehr wie #4', set_outcome_by = ?, set_outcome_at = ? WHERE id = ?",
      );
      const pick = raw.prepare(
        "UPDATE assets SET set_outcome = 'picked', set_outcome_reasons = '[]', set_outcome_note = '', set_outcome_by = ?, set_outcome_at = ? WHERE id = ?",
      );
      const favorite = raw.prepare("UPDATE assets SET set_favorite_id = ? WHERE id = ?");
      const insFollowUp = raw.prepare(
        "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, kind, shared_provenance, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'image', 1, 'candidate_set', ?, ?, ?)",
      );
      // 50 Sets mit je 40 Kandidaten des Agenten (2.000 Versionen); Rainer hat in zehn Sets einen genommen (`picked`,
      // ADR 0020; der Kandidat liegt hier als behalten vor, das zählt nicht). Je Set zwei Threads Rainers an Kandidaten,
      // einer offen. In 20 Sets hat Rainer „Keiner passt“ entschieden, in zehn davon hat der Agent schon ein Folge-Set
      // angelegt. Von den 20 unentschiedenen hat der Agent in zehn einen Favoriten gesetzt (ADR 0021).
      for (let i = 0; i < 50; i++) {
        const id = `s${String(i).padStart(6, "0")}`;
        insAsset.run(id, project.id, id, `Lauf ${i}`, "candidate_set", now - i * 1000, now);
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
        if (i < 10) pick.run(rainer.id, now - 500, id);
        if (i >= 10 && i < 30) {
          decide.run(rainer.id, now - 500, id);
          if (i < 20) {
            const provenance = JSON.stringify({
              derivedFrom: [{ ref: `last/${id}`, number: 1, set: id }],
            });
            insFollowUp.run(`f${id}`, project.id, `f${id}`, `Folge ${i}`, provenance, now, now);
          } else {
            count("agents", "outcome", id);
          }
        } else if (i >= 40) {
          // Ein Set mit Favorit wartet auf niemanden: Der Favorit gilt, bis ein Mensch anders entscheidet.
          favorite.run(`${id}v3`, id);
        } else if (i >= 10) {
          // Ein entschiedenes Set wartet nicht mehr auf Rainers Urteil, eines ohne Favorit schon.
          count("me", "candidates", id);
        }
        for (const n of [5, 25]) {
          const open = n === 5;
          insComment.run(
            `${id}c${n}`,
            id,
            `${id}v${n}`,
            null,
            rainer.id,
            "seed passt",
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

    // Gemessen wird die Fähigkeit, nicht das Scheduling-Glück: nach dem Aufwärmen drei Läufe, der schnellste zählt.
    // Sonst reißt die Schranke, sobald andere Testdateien parallel die Kerne belegen (hier laufen 16 Worker).
    const timed = <T>(run: () => T) => {
      run(); // Aufwärmen (Statements, Seiten-Cache)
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
    const first = timed(list({ userId: rainer.id, side: "me" }));
    const cases = {
      ich: first,
      ichSeite2: timed(list({ userId: rainer.id, side: "me", cursor: first.result.nextCursor })),
      ichHundert: timed(list({ userId: rainer.id, side: "me", limit: 100 })),
      ichProjekt: timed(list({ userId: rainer.id, side: "me", project: "last" })),
      durchsicht: timed(list({ userId: rainer.id, side: "pile" })),
      durchsichtProjekt: timed(list({ userId: rainer.id, side: "pile", project: "last" })),
      agenten: timed(list({ userId: rainer.id, side: "agents" })),
      agentenProjekt: timed(list({ userId: rainer.id, side: "agents", project: "last" })),
      zaehler: timed(() => inboxCounts(db, { userId: rainer.id })),
      zaehlerBeschraenkt: timed(() =>
        inboxCounts(db, {
          userId: rainer.id,
          projectIds: [first.result.items[0]?.projectId ?? ""],
        }),
      ),
      // Der Agent als Aufrufer: Sets ohne Favorit warten auch bei ihm.
      agentSelbst: timed(list({ userId: bot.id, side: "me" })),
    };

    // Die Zähler sind so lang wie die Listen, und beide stimmen mit dem überein, was der Seed angelegt hat.
    const all = (side: InboxSide) => {
      const items: Inbox["items"] = [];
      let cursor: string | undefined;
      do {
        const page = inbox(db, { userId: rainer.id, side, cursor, limit: 200 });
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    };
    const [meAll, pileAll, agentsAll] = [all("me"), all("pile"), all("agents")];
    expect(cases.zaehler.result).toEqual({
      me: meAll.length,
      pile: pileAll.length,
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
    // Sortiert: jüngste Änderung zuerst.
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
