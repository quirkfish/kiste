import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman, addMember } from "../../test/humans.ts";
import { FEEDBACK_MARK_WINDOW_MS } from "../index.ts";
import {
  addCandidates,
  type CandidateSet,
  type CommentActor,
  clearCandidateSetOutcome,
  createAgent,
  createAsset,
  createCandidateSet,
  createComment,
  createProject,
  createVersion,
  type Db,
  type FeedbackFilter,
  makeVersionCurrent,
  markCandidates,
  type OpenFeedback,
  openDb,
  openFeedback,
  promoteCandidates,
  registerBlob,
  reopenComment,
  resolveComment,
  setAssetArchived,
  setCandidateSetOutcome,
  setProjectArchived,
  setVersionStatus,
  updateComment,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-feedback-")), "data"));
});

const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];

/** Projekt Space Boys mit dem Agenten `comfy-bot`, den Menschen Anna und Ben; das Asset „Anker“ hat der Agent hochgeladen. */
function seed() {
  const project = createProject(db, { name: "Space Boys" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const botActor = { userId: bot.id, mayModerate: false } satisfies CommentActor;
  // Beide wirken als Bearbeiter mit: Erwähnungen wirken nur bei Mitwirkenden (ADR 0016).
  const anna = addHuman(db, "anna");
  const ben = addHuman(db, "ben");
  addMember(db, project.id, anna, "editor");
  addMember(db, project.id, ben, "editor");
  const anker = createAsset(db, { project: project.id, name: "Anker" });
  createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
  return { project, bot, botActor, anna, ben, anker };
}

/** Asset mit einer Version von `createdBy` (ohne: Admin-Token). */
function asset(project: string, name: string, createdBy?: string) {
  const created = createAsset(db, { project, name });
  createVersion(db, { assetId: created.id, files, createdBy });
  return created;
}

/**
 * Offenes Feedback; ohne `now` eine Millisekunde nach jetzt: Ein Abruf meldet nur, was sich vor seiner Zeit geändert
 * hat, und die Tests rufen gleich nach dem Schreiben ab.
 */
const feedback = (userId: string, filter: Omit<FeedbackFilter, "userId"> = {}) =>
  openFeedback(db, { userId, now: new Date(Date.now() + 1), ...filter });

/** Kurzform: je Gruppe Referenz und ihre Punkte (`t:` Thread mit erstem Kommentar, `r:` Verwerfung, `m:` Markierung). */
const summary = (result: OpenFeedback) =>
  result.items.map((g) => [
    g.ref,
    ...g.threads.map((t) => `t:${t.comments[0]?.body}`),
    ...(g.rejection ? [`r:${g.rejection.reason}`] : []),
    ...g.marks.map((m) => `m:${m.number}=${m.mark}`),
  ]);

/** Setzt Zeitstempel einer Tabelle per SQL, um Reihenfolgen und `since` genau zu prüfen. */
const setTime = (table: string, column: string, id: string, at: number, key = "id") =>
  db.$client.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`).run(at, id);

describe("Quellen", () => {
  test("(a) Thread an einer eigenen Version: mit Autor, Antworten und Version", () => {
    const { bot, anna, ben, anker } = seed();
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "Rost **heller**" });
    createComment(db, ben.actor, { assetId: anker.id, parentId: root.id, body: "Finde ich auch" });

    const { items, nextCursor } = feedback(bot.id);
    expect(nextCursor).toBeUndefined();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "asset",
      assetId: anker.id,
      ref: "space-boys/anker",
      name: "Anker",
      currentVersion: 1,
      status: "draft",
      rejection: null,
      marks: [],
    });
    const [thread] = items[0]?.threads ?? [];
    expect(thread).toMatchObject({ id: root.id, version: 1, reasons: ["own_version"] });
    expect(thread?.comments.map((c) => [c.author?.handle, c.body])).toEqual([
      ["anna", "Rost **heller**"],
      ["ben", "Finde ich auch"],
    ]);
    // Fremde Versionen und erledigte Threads gehören nicht dazu.
    expect(feedback(anna.id).items).toEqual([]);
    resolveComment(db, anna.actor, root.id);
    expect(feedback(bot.id).items).toEqual([]);
  });

  test("(a) eigener Wurzelkommentar zählt erst mit der Antwort eines anderen", () => {
    const { bot, botActor, anna, anker } = seed();
    const note = createComment(db, botActor, { assetId: anker.id, body: "Seed 7 probiert" });
    createComment(db, botActor, { assetId: anker.id, parentId: note.id, body: "Nachtrag" });
    expect(feedback(bot.id).items).toEqual([]);

    const reply = createComment(db, anna.actor, {
      assetId: anker.id,
      parentId: note.id,
      body: "Bitte Seed 8",
    });
    const [thread] = feedback(bot.id).items[0]?.threads ?? [];
    expect(thread?.comments.map((c) => c.body)).toEqual([
      "Seed 7 probiert",
      "Nachtrag",
      "Bitte Seed 8",
    ]);
    // Neu ist nur Annas Antwort; dass der Agent seine Notiz danach bearbeitet, ist keine Neuigkeit für ihn.
    setTime("comments", "created_at", reply.id, 2000);
    setTime("comments", "edited_at", note.id, 4000);
    expect(feedback(bot.id).items[0]?.threads[0]?.changedAt.getTime()).toBe(2000);
    expect(feedback(bot.id, { since: new Date(3000) }).items).toEqual([]);
    // Das Admin-Token (ohne Autor) ist auch „ein anderer“.
    const other = createComment(db, botActor, { assetId: anker.id, body: "Zweite Notiz" });
    createComment(
      db,
      { userId: null, mayModerate: true },
      { assetId: anker.id, parentId: other.id, body: "ok" },
    );
    expect(feedback(bot.id).items[0]?.threads).toHaveLength(2);
  });

  test("(b) @Erwähnung an einem fremden Asset, in der Wurzel oder einer Antwort; der Zustand des Threads zählt", () => {
    const { project, bot, botActor, anna, ben } = seed();
    const kabine = asset(project.id, "Kabine", anna.id);
    const boje = asset(project.id, "Boje", ben.id);
    const inRoot = createComment(db, anna.actor, {
      assetId: kabine.id,
      body: "@comfy-bot bitte neu rendern",
    });
    const root = createComment(db, ben.actor, { assetId: boje.id, body: "Zu groß" });
    createComment(db, anna.actor, {
      assetId: boje.id,
      parentId: root.id,
      body: "Kann @Comfy-Bot das?",
    });
    // Sich selbst zu erwähnen ist kein Feedback.
    createComment(db, botActor, { assetId: boje.id, body: "Notiz für @comfy-bot" });

    const result = feedback(bot.id);
    expect(summary(result)).toEqual([
      ["space-boys/kabine", "t:@comfy-bot bitte neu rendern"],
      ["space-boys/boje", "t:Zu groß"],
    ]);
    expect(result.items.flatMap((g) => g.threads.map((t) => t.reasons))).toEqual([
      ["mentioned"],
      ["mentioned"],
    ]);

    resolveComment(db, ben.actor, root.id);
    expect(summary(feedback(bot.id))).toEqual([
      ["space-boys/kabine", "t:@comfy-bot bitte neu rendern"],
    ]);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    expect(feedback(bot.id).items).toHaveLength(2);
    // Wird die Erwähnung herausbearbeitet, fällt der Thread heraus.
    updateComment(db, anna.actor, inRoot.id, "Bitte neu rendern");
    expect(summary(feedback(bot.id))).toEqual([["space-boys/boje", "t:Zu groß"]]);
  });

  test("Erwähnung für Menschen: offenes Feedback gilt für jeden Benutzer", () => {
    const { bot, botActor, anna, anker } = seed();
    createComment(db, botActor, { assetId: anker.id, body: "@anna passt das so?" });
    expect(summary(feedback(anna.id))).toEqual([["space-boys/anker", "t:@anna passt das so?"]]);
    expect(feedback(bot.id).items).toEqual([]);
  });

  test("ein Thread aus zwei Quellen kommt einmal, mit beiden Gründen", () => {
    const { bot, anna, anker } = seed();
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "Rost" });
    createComment(db, anna.actor, {
      assetId: anker.id,
      parentId: root.id,
      body: "@comfy-bot siehst du das?",
    });
    createComment(db, anna.actor, {
      assetId: anker.id,
      parentId: root.id,
      body: "@comfy-bot hallo?",
    });

    const [group, ...rest] = feedback(bot.id).items;
    expect(rest).toEqual([]);
    expect(group?.threads).toHaveLength(1);
    expect(group?.threads[0]?.reasons).toEqual(["own_version", "mentioned"]);
    expect(group?.threads[0]?.comments).toHaveLength(3);
  });

  test("(c) offene Verwerfung einer eigenen Version mit Begründung; eine neue Version erledigt sie", () => {
    const { bot, anna, anker, project } = seed();
    setVersionStatus(db, anna.actor, anker.id, 1, { status: "rejected", reason: "Zu dunkel" });
    const fremd = asset(project.id, "Fremd", anna.id);
    setVersionStatus(db, anna.actor, fremd.id, 1, { status: "rejected", reason: "Nicht von dir" });

    const [group] = feedback(bot.id).items;
    expect(summary(feedback(bot.id))).toEqual([["space-boys/anker", "r:Zu dunkel"]]);
    expect(group).toMatchObject({ status: "rejected", currentVersion: 1, threads: [] });
    expect(group?.rejection).toMatchObject({
      version: 1,
      reason: "Zu dunkel",
      rejectedBy: { handle: "anna" },
    });

    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
    expect(feedback(bot.id).items).toEqual([]);
    // Wieder aktuell gemacht, ist die Verwerfung wieder offen.
    makeVersionCurrent(db, anker.id, 1);
    expect(summary(feedback(bot.id))).toEqual([["space-boys/anker", "r:Zu dunkel"]]);
  });

  test("Kommentare an Kandidaten und an übernommenen Versionen (Ersteller bleibt der Agent)", () => {
    const { project, bot, anna } = seed();
    registerBlob(db, { sha256: "b".repeat(64), size: 1, mime: "image/png" });
    const set = createCandidateSet(db, { project: project.id, name: "Anker-Lauf" });
    const [, second] = addCandidates(
      db,
      set.id,
      [1, 2].map(() => ({
        files: [{ path: "b.png", sha256: "b".repeat(64), role: "main" as const }],
      })),
      bot.id,
    );
    createComment(db, anna.actor, { assetId: set.id, version: 2, body: "Der Rost ist zu orange" });
    const { asset: promoted } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [second?.id ?? ""],
      target: { kind: "new-asset", name: "Anker final" },
    });
    createComment(db, anna.actor, { assetId: promoted.id, body: "Noch etwas schärfer" });

    const { items } = feedback(bot.id);
    const setGroup = items.find((g) => g.assetId === set.id);
    expect(setGroup).toMatchObject({ kind: "candidate_set", currentVersion: null, status: null });
    expect(setGroup?.threads.map((t) => [t.version, t.comments[0]?.body])).toEqual([
      [2, "Der Rost ist zu orange"],
    ]);
    expect(items.find((g) => g.assetId === promoted.id)?.threads[0]?.reasons).toEqual([
      "own_version",
    ]);
  });
});

describe("Sichtung", () => {
  function seedSet() {
    const base = seed();
    const sha = (i: number) => i.toString(16).padStart(64, "0");
    const set = createCandidateSet(db, {
      project: base.project.id,
      name: "Anker-Lauf",
      provenance: { tool: "comfyui" },
    });
    const created = addCandidates(
      db,
      set.id,
      [1, 2, 3, 4].map((i) => {
        registerBlob(db, { sha256: sha(i), size: 1, mime: "image/png" });
        return {
          files: [{ path: `anker_${i}.png`, sha256: sha(i), role: "main" as const }],
          // Kandidat 3 hat Seed und Prompt nur aus der Datei.
          provenance: i === 3 ? {} : { seed: 1000 + i, prompt: "rostiger anker" },
          metadata:
            i === 3
              ? { auto: { generator: { seed: 77, prompt: "aus dem PNG" }, raw: { prompt: "{}" } } }
              : undefined,
        };
      }),
      base.bot.id,
    );
    const id = (n: number) => created[n - 1]?.id ?? "";
    // Ein Seed über 2^53 bleibt genau (als JS-Zahl wäre er gerundet).
    db.$client
      .prepare(`UPDATE versions SET provenance = '{"seed": 9007199254740993}' WHERE id = ?`)
      .run(id(4));
    return { ...base, set, id };
  }

  test("Mensch favorisiert und verwirft: mit `since` vor der Sichtung beide, mit `nextSince` danach keine", () => {
    const { bot, anna, set, id } = seedSet();
    const before = new Date(Date.now() - 1000);
    markCandidates(db, anna.actor, set.id, { ids: [id(2)], mark: "favorite" });
    markCandidates(db, anna.actor, set.id, { ids: [id(3)], mark: "rejected" });

    const first = feedback(bot.id, { since: before, now: new Date(Date.now() + 5) });
    expect(summary(first)).toEqual([["space-boys/anker-lauf", "m:2=favorite", "m:3=rejected"]]);
    const [favorite, rejected] = first.items[0]?.marks ?? [];
    expect(favorite).toMatchObject({
      number: 2,
      candidateId: id(2),
      markedBy: { handle: "anna" },
      seed: "1002",
      prompt: "rostiger anker",
      promoted: null,
    });
    expect(rejected).toMatchObject({ seed: "77", prompt: "aus dem PNG" });
    expect(JSON.stringify(first)).not.toContain("raw");

    expect(feedback(bot.id, { since: first.nextSince }).items).toEqual([]);

    // Eine spätere Markierung und eine Übernahme kommen beim nächsten Abruf.
    markCandidates(db, anna.actor, set.id, { ids: [id(2)], mark: "none" });
    const { asset: target, versions } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [id(4)],
      target: { kind: "new-asset", name: "Anker final" },
    });
    setTime("candidates", "marked_at", id(2), first.nextSince.getTime() + 1, "version_id");
    setTime("candidates", "promoted_at", id(4), first.nextSince.getTime() + 2, "version_id");
    const second = feedback(bot.id, {
      since: first.nextSince,
      now: new Date(first.nextSince.getTime() + 10),
    });
    expect(summary(second)).toEqual([["space-boys/anker-lauf", "m:2=none", "m:4=none"]]);
    expect(second.items[0]?.marks[1]).toMatchObject({
      seed: "9007199254740993",
      promoted: {
        assetId: target.id,
        ref: "space-boys/anker-final",
        version: 1,
        versionId: versions[0]?.id,
      },
    });
  });

  test("ohne `since` die letzten 7 Tage; eigene Markierungen des Akteurs zählen nicht", () => {
    const { bot, anna, set, id } = seedSet();
    const now = new Date();
    markCandidates(db, anna.actor, set.id, { ids: [id(1), id(2)], mark: "favorite" });
    markCandidates(db, { userId: bot.id }, set.id, { ids: [id(3)], mark: "rejected" });
    setTime(
      "candidates",
      "marked_at",
      id(1),
      now.getTime() - FEEDBACK_MARK_WINDOW_MS - 1,
      "version_id",
    );
    setTime(
      "candidates",
      "marked_at",
      id(2),
      now.getTime() - FEEDBACK_MARK_WINDOW_MS,
      "version_id",
    );

    expect(summary(feedback(bot.id, { now }))).toEqual([["space-boys/anker-lauf", "m:2=favorite"]]);
    // Für Anna, die keine Kandidaten angelegt hat, gibt es keine Sichtung.
    expect(feedback(anna.id, { now }).items).toEqual([]);
  });

  test("archivierte Sets erscheinen nicht", () => {
    const { bot, anna, set, id } = seedSet();
    markCandidates(db, anna.actor, set.id, { ids: [id(1)], mark: "favorite" });
    setAssetArchived(db, set.id, true);
    expect(feedback(bot.id).items).toEqual([]);
  });

  test("Übernahme (#185): die eigene zählt nicht, die eines anderen und eine ohne Urheber schon; im Fenster und mit `since`", () => {
    const { bot, anna, set, id } = seedSet();
    const before = new Date(Date.now() - 1000);
    const promote = (actor: { userId: string | null }, n: number) =>
      promoteCandidates(db, actor, set.id, {
        ids: [id(n)],
        target: { kind: "new-asset", name: `Anker ${n}` },
      });
    promote({ userId: bot.id }, 1);
    // Nur die eigene Übernahme: keine Sichtung, weder im Fenster der letzten 7 Tage noch mit `since`.
    expect(feedback(bot.id).items).toEqual([]);
    expect(feedback(bot.id, { since: before }).items).toEqual([]);

    promote(anna.actor, 2);
    promote({ userId: null }, 3);
    for (const result of [feedback(bot.id), feedback(bot.id, { since: before })]) {
      expect(summary(result)).toEqual([["space-boys/anker-lauf", "m:2=none", "m:3=none"]]);
      const [byAnna, byToken] = result.items[0]?.marks ?? [];
      expect(byAnna?.promoted).toMatchObject({
        ref: "space-boys/anker-2",
        by: { id: anna.id, handle: "anna" },
      });
      expect(byAnna?.promoted?.at).toBeInstanceOf(Date);
      expect(byToken?.promoted).toMatchObject({ ref: "space-boys/anker-3", by: null });
    }
    // Für Anna, die übernommen hat, ist es ohnehin kein Feedback (sie hat keine Kandidaten angelegt).
    expect(feedback(anna.id).items).toEqual([]);
  });
});

describe("Eigenes Wiederöffnen (#185)", () => {
  test("zählt für den Akteur nicht als Änderung; durch jemand anderes oder ohne Urheber schon", () => {
    const { bot, botActor, anna, ben, anker } = seed();
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "Rost heller" });
    const t0 = 1_000_000;
    setTime("comments", "created_at", root.id, t0 - 5);
    const since = feedback(bot.id, { now: new Date(t0) }).nextSince;
    const changed = () => feedback(bot.id, { since }).items.map((g) => g.ref);
    const reopenBy = (actor: CommentActor) => {
      resolveComment(db, anna.actor, root.id);
      reopenComment(db, actor, root.id);
    };

    // Der Agent öffnet selbst wieder: keine Neuigkeit für ihn, ohne `since` bleibt die alte Änderungszeit.
    reopenBy(botActor);
    expect(changed()).toEqual([]);
    expect(feedback(bot.id).items[0]?.threads[0]?.changedAt.getTime()).toBe(t0 - 5);

    // Ben öffnet wieder: für den Agenten eine Änderung.
    reopenBy(ben.actor);
    expect(changed()).toEqual(["space-boys/anker"]);

    // Ältere Zeilen ohne Urheber zählen wie bisher.
    reopenBy(botActor);
    expect(changed()).toEqual([]);
    db.$client.prepare("UPDATE comments SET reopened_by = NULL WHERE id = ?").run(root.id);
    expect(changed()).toEqual(["space-boys/anker"]);
  });
});

describe("Ausgang eines Laufs (ADR 0014)", () => {
  /** Das Set „Anker-Lauf“ mit drei Kandidaten des Agenten. */
  function seedSet() {
    const base = seed();
    const set = createCandidateSet(db, { project: base.project.id, name: "Anker-Lauf" });
    const created = addCandidates(db, set.id, [{ files }, { files }, { files }], base.bot.id);
    return { ...base, set, id: (n: number) => created[n - 1]?.id ?? "" };
  }

  /** Ein Folge-Set, das von Kandidat `number` des Sets `from` ausgeht. */
  const followUp = (from: CandidateSet, name: string, number = 1) =>
    createCandidateSet(db, {
      project: from.projectId,
      name,
      provenance: { derivedFrom: [{ ref: `${from.projectSlug}/${from.slug}`, number }] },
    });

  /** Zeit der Entscheidung und Anlage eines Sets, um Reihenfolgen genau zu prüfen. */
  const decidedAt = (set: CandidateSet, at: number) =>
    setTime("assets", "set_outcome_at", set.id, at);
  const createdAt = (set: CandidateSet, at: number) => setTime("assets", "created_at", set.id, at);

  test("„Keiner passt“: der Agent sieht Gründe, Notiz, Urheber und Zeit in der Gruppe des Sets", () => {
    const { bot, anna, set } = seedSet();
    expect(feedback(bot.id).items).toEqual([]);

    setCandidateSetOutcome(db, anna.actor, set.id, {
      kind: "none",
      reasons: ["style", "prompt"],
      note: "Alles zu bunt; der Prompt war missverständlich",
    });
    const result = feedback(bot.id);
    expect(result.items).toHaveLength(1);
    const [group] = result.items;
    expect(group).toMatchObject({
      kind: "candidate_set",
      assetId: set.id,
      ref: "space-boys/anker-lauf",
      name: "Anker-Lauf",
      currentVersion: null,
      status: null,
      threads: [],
      rejection: null,
      marks: [],
      outcome: {
        kind: "none",
        reasons: ["style", "prompt"],
        note: "Alles zu bunt; der Prompt war missverständlich",
        basis: [],
        by: { handle: "anna", kind: "human" },
        at: expect.any(Date),
      },
    });
    // Die Gruppe ist so alt wie ihr ältester Punkt: der Ausgang.
    expect(group?.oldestAt).toEqual(group?.outcome?.at);
  });

  test("„Neuer Lauf“ trägt die Favoriten als Basis, auch wenn sie danach anders markiert werden", () => {
    const { bot, anna, set, id } = seedSet();
    markCandidates(db, anna.actor, set.id, { ids: [id(1), id(3)], mark: "favorite" });
    setCandidateSetOutcome(db, anna.actor, set.id, {
      kind: "refine",
      reasons: ["detail"],
      note: "Mehr wie #3",
    });
    markCandidates(db, anna.actor, set.id, { ids: [id(3)], mark: "rejected" });

    const [group] = feedback(bot.id).items;
    expect(group?.outcome).toMatchObject({ kind: "refine", basis: [1, 3], note: "Mehr wie #3" });
    // Die Sichtung kommt wie bisher dazu, mit den heutigen Markierungen.
    expect(summary(feedback(bot.id))).toEqual([
      ["space-boys/anker-lauf", "m:1=favorite", "m:3=rejected"],
    ]);
  });

  test("mit rejectAll stehen die Markierungen wie bisher als Sichtung in derselben Gruppe", () => {
    const { bot, anna, set } = seedSet();
    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "none", rejectAll: true });
    const result = feedback(bot.id);
    expect(summary(result)).toEqual([
      ["space-boys/anker-lauf", "m:1=rejected", "m:2=rejected", "m:3=rejected"],
    ]);
    expect(result.items[0]?.outcome?.kind).toBe("none");
  });

  test("Sets und Assets ohne Ausgang tragen `outcome: null`, auch wenn sie wegen einer Markierung oder eines Threads dabei sind", () => {
    const { bot, anna, set, id, anker } = seedSet();
    markCandidates(db, anna.actor, set.id, { ids: [id(2)], mark: "favorite" });
    createComment(db, anna.actor, { assetId: anker.id, body: "Rost heller" });
    expect(Object.fromEntries(feedback(bot.id).items.map((g) => [g.ref, g.outcome]))).toEqual({
      "space-boys/anker-lauf": null,
      "space-boys/anker": null,
    });
  });

  test("ein Folge-Set mit derivedFrom, das nach der Entscheidung angelegt wurde, beendet den Punkt", () => {
    const { bot, anna, set } = seedSet();
    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "refine", note: "mehr wie #2" });
    decidedAt(set, 5_000);
    expect(feedback(bot.id).items).toHaveLength(1);

    createdAt(followUp(set, "Anker-Lauf 2", 2), 6_000);
    expect(feedback(bot.id).items).toEqual([]);
  });

  test("ein Folge-Set von vorher, ein Set ohne Verweis und ein Verweis auf ein anderes Set beenden ihn nicht", () => {
    const { project, bot, anna, set } = seedSet();
    const other = createCandidateSet(db, { project: project.id, name: "Anderer Lauf" });
    addCandidates(db, other.id, [{ files }], bot.id);
    createdAt(followUp(set, "Davor"), 4_000);
    createdAt(createCandidateSet(db, { project: project.id, name: "Ohne Verweis" }), 6_000);
    createdAt(followUp(other, "Von anderem"), 6_000);
    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "none" });
    decidedAt(set, 5_000);

    expect(feedback(bot.id).items.map((g) => g.ref)).toEqual(["space-boys/anker-lauf"]);
  });

  test("zurücknehmen beendet den Punkt; ein neuer Ausgang öffnet ihn wieder", () => {
    const { bot, anna, set } = seedSet();
    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "none", note: "eins" });
    clearCandidateSetOutcome(db, set.id);
    expect(feedback(bot.id).items).toEqual([]);

    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "refine", note: "zwei" });
    expect(feedback(bot.id).items[0]?.outcome).toMatchObject({ kind: "refine", note: "zwei" });
  });

  test("wer nach dem Folge-Set neu entscheidet, öffnet den Punkt wieder, mit dem neuen Ausgang", () => {
    const { bot, anna, set } = seedSet();
    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "refine", note: "erst" });
    decidedAt(set, 5_000);
    createdAt(followUp(set, "Anker-Lauf 2"), 6_000);
    expect(feedback(bot.id).items).toEqual([]);

    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "none", note: "doch nicht" });
    decidedAt(set, 7_000);
    expect(feedback(bot.id).items[0]?.outcome).toMatchObject({ kind: "none", note: "doch nicht" });
  });

  test("seine eigene Entscheidung ist kein Feedback; die des Admin-Tokens schon", () => {
    const { bot, botActor, set } = seedSet();
    setCandidateSetOutcome(db, botActor, set.id, { kind: "none" });
    expect(feedback(bot.id).items).toEqual([]);
    setCandidateSetOutcome(db, { userId: null }, set.id, { kind: "none", note: "vom Skript" });
    expect(feedback(bot.id).items[0]?.outcome).toMatchObject({ by: null, note: "vom Skript" });
  });

  test("nur wer Kandidaten im Set angelegt hat, bekommt den Ausgang", () => {
    const { bot, anna, ben, set } = seedSet();
    const helper = createAgent(db, { handle: "helper", name: "Helper" });
    addCandidates(db, set.id, [{ files }], helper.id);
    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "none" });

    expect(feedback(bot.id).items).toHaveLength(1);
    expect(feedback(helper.id).items).toHaveLength(1);
    expect(feedback(ben.id).items).toEqual([]);
    expect(feedback(anna.id).items).toEqual([]);
  });

  test("archivierte Sets und Projekte erscheinen nicht; die Projektbeschränkung gilt", () => {
    const { project, bot, anna, set } = seedSet();
    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "none" });
    expect(feedback(bot.id, { projectIds: [project.id] }).items).toHaveLength(1);
    expect(feedback(bot.id, { projectIds: [] }).items).toEqual([]);
    expect(feedback(bot.id, { projectIds: ["anderes"] }).items).toEqual([]);

    setAssetArchived(db, set.id, true);
    expect(feedback(bot.id).items).toEqual([]);
    setAssetArchived(db, set.id, false);
    setProjectArchived(db, project.id, true);
    expect(feedback(bot.id).items).toEqual([]);
  });

  test("since und nextSince: die Entscheidung kommt in genau einem Abruf; ab der Abrufzeit erst im nächsten", () => {
    const { bot, anna, set } = seedSet();
    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "none" });
    decidedAt(set, 5_000);

    // Ohne `since` steht alles Offene da, wie alt es auch ist.
    expect(feedback(bot.id).items).toHaveLength(1);
    // `since` schließt seinen Zeitpunkt ein, die Abrufzeit nicht.
    expect(feedback(bot.id, { since: new Date(5_000) }).items).toHaveLength(1);
    expect(feedback(bot.id, { since: new Date(5_001) }).items).toEqual([]);
    expect(feedback(bot.id, { now: new Date(5_000) }).items).toEqual([]);
    expect(feedback(bot.id, { now: new Date(5_001) }).items).toHaveLength(1);
    // Der Ausgang ist eine Änderung des Sets: Wer ihn schon kennt, ruft mit `since` danach nichts Neues ab.
    const first = feedback(bot.id);
    expect(feedback(bot.id, { since: first.nextSince }).items).toEqual([]);
  });

  test("Kette über zwei Stufen: Jeder Ausgang bleibt offen, bis sein Folge-Set da ist", () => {
    const { bot, anna, set: first } = seedSet();
    setCandidateSetOutcome(db, anna.actor, first.id, { kind: "refine", note: "Lauf 1" });
    decidedAt(first, 5_000);
    const second = followUp(first, "Lauf 2");
    addCandidates(db, second.id, [{ files }], bot.id);
    createdAt(second, 6_000);
    expect(feedback(bot.id).items).toEqual([]);

    setCandidateSetOutcome(db, anna.actor, second.id, { kind: "none", note: "Lauf 2" });
    decidedAt(second, 7_000);
    expect(feedback(bot.id).items.map((g) => [g.ref, g.outcome?.note])).toEqual([
      ["space-boys/lauf-2", "Lauf 2"],
    ]);

    createdAt(followUp(second, "Lauf 3"), 8_000);
    expect(feedback(bot.id).items).toEqual([]);
    // Lauf 1 bleibt beendet, auch wenn Lauf 2 nur über Lauf 3 weitergeführt wurde.
    expect(feedback(bot.id, { since: new Date(0) }).items).toEqual([]);
  });

  test("Gruppen sortieren nach ihrem ältesten Punkt: ein alter Ausgang steht vor einem neuen Thread", () => {
    const { bot, anna, set, anker } = seedSet();
    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "none" });
    decidedAt(set, 1_000);
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "Rost heller" });
    setTime("comments", "created_at", root.id, 2_000);

    expect(feedback(bot.id).items.map((g) => g.ref)).toEqual([
      "space-boys/anker-lauf",
      "space-boys/anker",
    ]);
  });
});

describe("since und nextSince", () => {
  test("Threads und Verwerfungen nur, wenn andere sie seit `since` geändert haben", () => {
    const { project, bot, botActor, anna, anker } = seed();
    const kabine = asset(project.id, "Kabine", bot.id);
    const root = createComment(db, anna.actor, { assetId: anker.id, body: "Rost heller" });
    setVersionStatus(db, anna.actor, kabine.id, 1, { status: "rejected", reason: "Eckig" });
    // Feste Zeiten weit vor jetzt; was die Funktionen selbst stempeln (Wiederöffnen), liegt sicher danach.
    const t0 = 1_000_000;
    setTime("comments", "created_at", root.id, t0 - 5);
    const rejectedAt = db.$client.prepare("UPDATE status_changes SET created_at = ?");
    rejectedAt.run(t0 - 5);

    const first = feedback(bot.id, { now: new Date(t0) });
    expect(first.nextSince.getTime()).toBe(t0);
    expect(summary(first)).toEqual([
      ["space-boys/anker", "t:Rost heller"],
      ["space-boys/kabine", "r:Eckig"],
    ]);
    const since = first.nextSince;
    expect(feedback(bot.id, { since }).items).toEqual([]);

    // Eine eigene Antwort ist keine Neuigkeit, eine fremde schon.
    const own = createComment(db, botActor, {
      assetId: anker.id,
      parentId: root.id,
      body: "Mache ich",
    });
    setTime("comments", "created_at", own.id, t0 + 1);
    expect(feedback(bot.id, { since }).items).toEqual([]);
    const reply = createComment(db, anna.actor, {
      assetId: anker.id,
      parentId: root.id,
      body: "Danke",
    });
    setTime("comments", "created_at", reply.id, t0 + 2);
    const [thread] = feedback(bot.id, { since }).items[0]?.threads ?? [];
    expect(thread?.changedAt.getTime()).toBe(t0 + 2);
    expect(thread?.createdAt.getTime()).toBe(t0 - 5);
    expect(thread?.comments.map((c) => c.body)).toEqual(["Rost heller", "Mache ich", "Danke"]);
    // `since` schließt den Zeitpunkt ein.
    expect(feedback(bot.id, { since: new Date(t0 + 2) }).items).toHaveLength(1);
    expect(feedback(bot.id, { since: new Date(t0 + 3) }).items).toEqual([]);

    // Bearbeiten und Wiederöffnen zählen als Änderung, ebenso eine spätere Verwerfung.
    setTime("comments", "edited_at", root.id, t0 + 10);
    expect(feedback(bot.id, { since: new Date(t0 + 10) }).items).toHaveLength(1);
    const later = new Date(t0 + 11);
    expect(feedback(bot.id, { since: later }).items).toEqual([]);
    resolveComment(db, anna.actor, root.id);
    reopenComment(db, { userId: null, mayModerate: true }, root.id);
    expect(feedback(bot.id, { since: later }).items.map((g) => g.ref)).toEqual([
      "space-boys/anker",
    ]);
    rejectedAt.run(t0 + 20);
    expect(feedback(bot.id, { since: later }).items.map((g) => g.ref)).toEqual([
      "space-boys/anker",
      "space-boys/kabine",
    ]);
  });
});

describe("Auswahl, Reihenfolge und Seiten", () => {
  test("archivierte Assets und Projekte erscheinen nicht", () => {
    const { bot, anna, anker } = seed();
    const other = createProject(db, { name: "Anderes" });
    const boje = asset(other.id, "Boje", bot.id);
    createComment(db, anna.actor, { assetId: anker.id, body: "A" });
    createComment(db, anna.actor, { assetId: boje.id, body: "B" });
    setVersionStatus(db, anna.actor, boje.id, 1, { status: "rejected" });
    const fremd = asset(other.id, "Fremd", anna.id);
    createComment(db, anna.actor, { assetId: fremd.id, body: "@comfy-bot C" });
    expect(feedback(bot.id).items.map((g) => g.ref)).toEqual([
      "space-boys/anker",
      "anderes/boje",
      "anderes/fremd",
    ]);

    setAssetArchived(db, anker.id, true);
    setProjectArchived(db, other.id, true);
    expect(feedback(bot.id).items).toEqual([]);
    setProjectArchived(db, other.id, false);
    expect(feedback(bot.id).items.map((g) => g.ref)).toEqual(["anderes/boje", "anderes/fremd"]);
    expect(feedback(bot.id).items[0]?.rejection).not.toBeNull();
  });

  test("Projekt-Filter und erlaubte Projekte; ein fremdes Projekt ist unbekannt", () => {
    const { project, bot, anna, anker } = seed();
    const other = createProject(db, { name: "Anderes" });
    const boje = asset(other.id, "Boje", bot.id);
    createComment(db, anna.actor, { assetId: anker.id, body: "A" });
    createComment(db, anna.actor, { assetId: boje.id, body: "B" });

    expect(summary(feedback(bot.id, { project: "anderes" }))).toEqual([["anderes/boje", "t:B"]]);
    expect(summary(feedback(bot.id, { projectIds: [project.id] }))).toEqual([
      ["space-boys/anker", "t:A"],
    ]);
    expect(feedback(bot.id, { projectIds: [] }).items).toEqual([]);
    expect(() => feedback(bot.id, { project: "anderes", projectIds: [project.id] })).toThrow(
      expect.objectContaining({ code: "not_found", message: "Projekt nicht gefunden" }),
    );
    expect(() => feedback(bot.id, { project: "gibts-nicht" })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("älteste Punkte zuerst: Gruppen nach ihrem ältesten Punkt, darin jeder Punkt nach Zeit", () => {
    const { project, bot, anna, anker } = seed();
    const kabine = asset(project.id, "Kabine", bot.id);
    const late = createComment(db, anna.actor, { assetId: anker.id, body: "spät" });
    const early = createComment(db, anna.actor, { assetId: anker.id, body: "früh" });
    setVersionStatus(db, anna.actor, kabine.id, 1, { status: "rejected", reason: "mittel" });
    setTime("comments", "created_at", late.id, 3000);
    setTime("comments", "created_at", early.id, 2000);
    db.$client.prepare("UPDATE status_changes SET created_at = 1000").run();

    const result = feedback(bot.id);
    expect(summary(result)).toEqual([
      ["space-boys/kabine", "r:mittel"],
      ["space-boys/anker", "t:früh", "t:spät"],
    ]);
    expect(result.items.map((g) => g.oldestAt.getTime())).toEqual([1000, 2000]);
  });

  test("Cursor blättert über Gruppen ohne Doppelte; alle Seiten tragen dasselbe `nextSince`", () => {
    const { project, bot, anna } = seed();
    const refs: string[] = [];
    for (let i = 0; i < 7; i++) {
      const a = asset(project.id, `Asset ${i}`, bot.id);
      // Je Asset zwei Threads: Eine Seite schneidet nie mitten in einer Gruppe.
      const c1 = createComment(db, anna.actor, { assetId: a.id, body: `${i}a` });
      const c2 = createComment(db, anna.actor, { assetId: a.id, body: `${i}b` });
      // Gleiche Zeiten für 3 und 4: Die Asset-ID entscheidet.
      setTime("comments", "created_at", c1.id, 1000 + (i === 4 ? 3 : i) * 10);
      setTime("comments", "created_at", c2.id, 5000 + i);
      refs.push(`space-boys/asset-${i}`);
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
        expect.objectContaining({ code: "invalid", message: "Ungültiger Cursor" }),
      );
    }
  });
});

describe("Änderungen zwischen zwei Seiten und zwei Abrufen", () => {
  /** Alle Seiten eines Abrufs; `between` läuft nach jeder Seite (Änderungen während des Blätterns). */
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

  test("ein alter Punkt, der zwischen zwei Seiten offen wird, schiebt seine Gruppe nicht vor den Cursor", () => {
    const { project, bot, botActor, anna } = seed();
    const t0 = 1_000_000;
    const [a1, a2, a3] = ["A1", "A2", "A3"].map((name) => asset(project.id, name, bot.id));
    const at = (comment: { id: string }, time: number) =>
      setTime("comments", "created_at", comment.id, time);
    at(createComment(db, anna.actor, { assetId: a1?.id ?? "", body: "A1 alt" }), t0 + 1000);
    at(createComment(db, anna.actor, { assetId: a2?.id ?? "", body: "A2 alt" }), t0 + 3000);
    at(createComment(db, anna.actor, { assetId: a3?.id ?? "", body: "A3 alt" }), t0 + 4000);
    const note = createComment(db, botActor, { assetId: a3?.id ?? "", body: "A3 eigene Notiz" });
    at(note, t0 + 500);
    // Ein alter, erledigter Thread an A3, der während des Blätterns wieder geöffnet wird.
    const done = createComment(db, anna.actor, { assetId: a3?.id ?? "", body: "A3 erledigt" });
    at(done, t0 + 200);
    resolveComment(db, anna.actor, done.id);

    let step = 0;
    const first = walk(bot.id, { limit: 2, now: new Date(t0 + 10_000) }, () => {
      if (step++ > 0) return;
      // Nach der ersten Seite antwortet Anna auf die alte Notiz und öffnet den alten Thread wieder.
      at(
        createComment(db, anna.actor, {
          assetId: a3?.id ?? "",
          parentId: note.id,
          body: "Antwort",
        }),
        t0 + 20_000,
      );
      reopenComment(db, { userId: null, mayModerate: true }, done.id);
    });
    expect(first.map((p) => p.items.map((g) => g.ref))).toEqual([
      ["space-boys/a1", "space-boys/a2"],
      ["space-boys/a3"],
    ]);
    expect(threadBodies(first)).toEqual(["A1 alt", "A2 alt", "A3 alt"]);

    // Was während des Blätterns geschah, kommt mit dem nächsten Abruf.
    const next = walk(bot.id, { since: first[0]?.nextSince });
    expect(threadBodies(next)).toEqual(["A3 erledigt", "A3 eigene Notiz"]);
  });

  test("Mit Cursor gelten `since` und `project` der ersten Seite; abweichende Angaben zählen nicht", () => {
    const { project, bot, anna } = seed();
    const other = createProject(db, { name: "Anderes" });
    for (const [i, p] of [project.id, project.id, project.id, other.id].entries()) {
      const a = asset(p, `Asset ${i}`, bot.id);
      const comment = createComment(db, anna.actor, { assetId: a.id, body: `${i}` });
      setTime("comments", "created_at", comment.id, 1000 * (i + 1));
    }
    const filter = {
      since: new Date(2000),
      project: "space-boys",
      limit: 1,
      now: new Date(10_000),
    };
    const first = feedback(bot.id, filter);
    expect(summary(first)).toEqual([["space-boys/asset-1", "t:1"]]);
    const cursor = first.nextCursor;
    const second = feedback(bot.id, { cursor });
    expect(summary(second)).toEqual([["space-boys/asset-2", "t:2"]]);
    expect(second.nextCursor).toBeUndefined();
    expect(second.nextSince).toEqual(first.nextSince);
    for (const changed of [
      { since: new Date(0) },
      { since: new Date(3500) },
      { project: "anderes" },
      { since: new Date(0), project: undefined },
      { now: new Date(20_000) },
    ]) {
      expect(feedback(bot.id, { ...filter, ...changed, cursor }), JSON.stringify(changed)).toEqual(
        second,
      );
    }
    // Der Cursor ersetzt nicht die Projektbeschränkung: ein fremdes Projekt bleibt unbekannt.
    expect(() => feedback(bot.id, { cursor, projectIds: [other.id] })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("eine eigene Markierung an einem übernommenen Kandidaten schiebt das Set nicht vor den Cursor", () => {
    const { project, bot, anna } = seed();
    const t0 = 1_000_000;
    const a1 = asset(project.id, "A1", bot.id);
    setTime(
      "comments",
      "created_at",
      createComment(db, anna.actor, { assetId: a1.id, body: "A1" }).id,
      t0 + 3000,
    );
    const set = createCandidateSet(db, { project: project.id, name: "Lauf" });
    const [c1, c2] = addCandidates(db, set.id, [{ files }, { files }], bot.id).map((c) => c.id);
    promoteCandidates(db, { userId: null }, set.id, {
      ids: [c1 ?? ""],
      target: { kind: "new-asset", name: "Final" },
    });
    markCandidates(db, anna.actor, set.id, { ids: [c1 ?? ""], mark: "favorite" });
    markCandidates(db, anna.actor, set.id, { ids: [c2 ?? ""], mark: "rejected" });
    setTime("candidates", "promoted_at", c1 ?? "", t0 + 1000, "version_id");
    setTime("candidates", "marked_at", c1 ?? "", t0 + 5000, "version_id");
    setTime("candidates", "marked_at", c2 ?? "", t0 + 6000, "version_id");

    let step = 0;
    const first = walk(bot.id, { limit: 1, now: new Date(t0 + 10_000) }, () => {
      // Nach der ersten Seite nimmt der Agent seine Markierung an Kandidat 1 zurück: Als eigene zählt sie nicht,
      // die Zeit des Kandidaten fiele ohne sie auf die alte Übernahme zurück.
      if (step++ === 0) {
        markCandidates(db, { userId: bot.id }, set.id, { ids: [c1 ?? ""], mark: "none" });
      }
    });
    expect(first.map((p) => summary(p))).toEqual([
      [["space-boys/a1", "t:A1"]],
      [["space-boys/lauf", "m:2=rejected"]],
    ]);
    expect(walk(bot.id, { since: first[0]?.nextSince }).flatMap((p) => p.items)).toEqual([]);
  });

  test("jede Änderung kommt in genau einem Abruf: vor der Abrufzeit in diesem, ab ihr im nächsten", () => {
    const { project, bot, anna, anker } = seed();
    const t0 = 1_000_000;
    const before = createComment(db, anna.actor, { assetId: anker.id, body: "davor" });
    const exactly = createComment(db, anna.actor, { assetId: anker.id, body: "genau dann" });
    setTime("comments", "created_at", before.id, t0 - 1);
    setTime("comments", "created_at", exactly.id, t0);
    // Verwerfung und Markierung genau zur Abrufzeit gehören ebenfalls zum nächsten Abruf.
    const kabine = asset(project.id, "Kabine", bot.id);
    setVersionStatus(db, anna.actor, kabine.id, 1, { status: "rejected", reason: "Eckig" });
    db.$client.prepare("UPDATE status_changes SET created_at = ?").run(t0);
    const set = createCandidateSet(db, { project: project.id, name: "Lauf" });
    const [candidate] = addCandidates(db, set.id, [{ files }], bot.id);
    markCandidates(db, anna.actor, set.id, { ids: [candidate?.id ?? ""], mark: "favorite" });
    setTime("candidates", "marked_at", candidate?.id ?? "", t0, "version_id");

    const first = feedback(bot.id, { now: new Date(t0) });
    expect(summary(first)).toEqual([["space-boys/anker", "t:davor"]]);
    const second = feedback(bot.id, { since: first.nextSince, now: new Date(t0 + 10) });
    expect(summary(second)).toEqual([
      ["space-boys/anker", "t:genau dann"],
      ["space-boys/kabine", "r:Eckig"],
      ["space-boys/lauf", "m:1=favorite"],
    ]);
    // Mit `since` stehen nur die geänderten Punkte in einer Gruppe: Die Kabine ist verworfen, ihre Verwerfung
    // aber nicht neu.
    const later = createComment(db, anna.actor, { assetId: kabine.id, body: "noch was" });
    setTime("comments", "created_at", later.id, t0 + 20);
    const third = feedback(bot.id, { since: new Date(t0 + 10), now: new Date(t0 + 30) });
    expect(summary(third)).toEqual([["space-boys/kabine", "t:noch was"]]);
    expect(third.items[0]).toMatchObject({ status: "rejected", rejection: null });
  });
});

describe("Last (N-3)", () => {
  test("100.000 Versionen, 10.000 Kommentare, 50 Kandidaten-Sets: offenes Feedback unter 300 ms", {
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
        "INSERT INTO status_changes (id, version_id, asset_id, from_status, to_status, reason, actor_id, created_at) VALUES (?, ?, ?, 'draft', 'rejected', 'zu dunkel', ?, ?)",
      );
      const metadata = JSON.stringify({
        auto: {
          generator: { tool: "comfyui", prompt: "rusty anchor" },
          raw: { prompt: "x".repeat(200) },
        },
      });
      // 24.500 Assets mit je 4 Versionen, jedes siebte von Anna, die übrigen vom Agenten.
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
        // Jedes fünfte Asset hat einen Thread (Anna fragt, der Agent antwortet), jeder zweite ist offen; an Annas
        // Assets erwähnt jeder fünfte Thread den Agenten.
        if (i % 5 === 0) {
          const state = i % 10 === 0 ? "open" : "resolved";
          insComment.run(`${id}c1`, id, `${id}v4`, null, anna.id, "bitte heller", state, at);
          insComment.run(`${id}c2`, id, `${id}v4`, `${id}c1`, bot.id, "erledigt", null, at);
          if (i % 35 === 0) insMention.run(`${id}c1`, bot.id);
        }
      }
      const insCandidate = raw.prepare(
        "INSERT INTO candidates (version_id, mark, marked_by, marked_at, promoted_version_id, promoted_at) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const decide = raw.prepare(
        "UPDATE assets SET set_outcome = 'none', set_outcome_reasons = '[\"style\"]', set_outcome_note = 'zu bunt', set_outcome_basis = '[]', set_outcome_by = ?, set_outcome_at = ? WHERE id = ?",
      );
      const insFollowUp = raw.prepare(
        "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, kind, shared_provenance, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'image', 1, 'candidate_set', ?, ?, ?)",
      );
      // 50 Sets mit je 40 Kandidaten des Agenten; Anna hat jeden vierten markiert, in zehn Sets einen übernommen. In 20
      // Sets hat sie einen Ausgang festgehalten (ADR 0014), in zehn davon hat der Agent schon ein Folge-Set angelegt.
      for (let i = 0; i < 50; i++) {
        const id = `s${String(i).padStart(6, "0")}`;
        insAsset.run(id, project.id, id, `Lauf ${i}`, "candidate_set", now - i * 1000, now);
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
          const mark = n % 4 === 0 ? (n % 8 === 0 ? "rejected" : "favorite") : "none";
          const promoted = i < 10 && n === 1;
          insCandidate.run(
            `${id}v${n}`,
            mark,
            mark === "none" ? null : anna.id,
            mark === "none" ? null : now - (i * 40 + n) * 1000,
            promoted ? `a${String(i + 1).padStart(6, "0")}v1` : null,
            promoted ? now - i * 1000 : null,
          );
        }
        setCurrent.run(`${id}v40`, id);
        if (i >= 10 && i < 30) {
          decide.run(anna.id, now - 500, id);
          if (i < 20) {
            const provenance = JSON.stringify({
              derivedFrom: [{ ref: `last/${id}`, number: 1, set: id }],
            });
            insFollowUp.run(`f${id}`, project.id, `f${id}`, `Folge ${i}`, provenance, now, now);
          }
        }
        for (const n of [5, 25]) {
          const state = n === 5 ? "open" : "resolved";
          insComment.run(`${id}c${n}`, id, `${id}v${n}`, null, anna.id, "seed passt", state, now);
          insComment.run(`${id}r${n}`, id, `${id}v${n}`, `${id}c${n}`, bot.id, "ok", null, now);
        }
      }
    })();
    expect(raw.prepare("SELECT count(*) AS n FROM versions").get()).toEqual({ n: 100_000 });
    expect(raw.prepare("SELECT count(*) AS n FROM comments").get()).toEqual({ n: 10_000 });

    const timed = (filter: FeedbackFilter) => {
      openFeedback(db, filter); // Aufwärmen (Statements, Seiten-Cache)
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
    // Agent: offene Threads an eigenen Versionen und mit Erwähnung, Verwerfungen, Sichtung in allen 50 Sets.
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
    // Zehn Ausgänge warten noch auf den Agenten, die zehn mit Folge-Set nicht mehr.
    expect(groups.filter((g) => g.outcome)).toHaveLength(10);
    expect(groups.filter((g) => g.rejection)).toHaveLength(2100);
    expect(
      groups.flatMap((g) => g.threads).filter((t) => t.reasons.includes("mentioned")),
    ).toHaveLength(350);
    expect(cases.agent.result.items).toHaveLength(20);
    expect(cases.agentHundert.result.items).toHaveLength(100);
    expect(JSON.stringify(cases.agentHundert.result)).not.toContain('"raw"');
    expect(cases.mensch.result.items.length).toBeGreaterThan(0);
    for (const [name, { ms }] of Object.entries(cases)) {
      expect(ms, `${name}: ${ms.toFixed(1)} ms`).toBeLessThan(300);
    }
  });
});

describe("Verortete Threads (F-53)", () => {
  /** Ein Bild des Agenten mit bekannter Größe. */
  function sizedImage() {
    const base = seed();
    const bild = createAsset(db, { project: base.project.id, name: "Bild" });
    createVersion(db, {
      assetId: bild.id,
      files,
      createdBy: base.bot.id,
      metadata: { auto: { image: { width: 1024, height: 768 } } },
    });
    return { ...base, bild };
  }
  const threads = (userId: string) =>
    Object.fromEntries(
      feedback(userId).items.flatMap((g) => g.threads.map((t) => [t.comments[0]?.body, t])),
    );

  test("der Thread trägt Anker und Pixel des Wurzelkommentars, ohne Ort beides null", () => {
    const { bot, anna, bild } = sizedImage();
    createComment(db, anna.actor, {
      assetId: bild.id,
      body: "Rost zu orange",
      anchor: { kind: "point", x: 0.5, y: 0.25 },
    });
    createComment(db, anna.actor, { assetId: bild.id, body: "Insgesamt zu dunkel" });

    const found = threads(bot.id);
    expect(found["Rost zu orange"]).toMatchObject({
      anchor: { kind: "point", x: 0.5, y: 0.25 },
      anchorPx: { x: 512, y: 192 },
    });
    expect(found["Insgesamt zu dunkel"]).toMatchObject({ anchor: null, anchorPx: null });
  });

  test("Antworten ändern den Ort nicht; Bearbeiten lässt ihn; Gruppierung und since bleiben", () => {
    const { bot, anna, bild } = sizedImage();
    const root = createComment(db, anna.actor, {
      assetId: bild.id,
      body: "Rost",
      anchor: { kind: "rect", x: 0.25, y: 0.5, w: 0.5, h: 0.25 },
    });
    createComment(db, anna.actor, { assetId: bild.id, parentId: root.id, body: "Noch mehr Rost" });
    updateComment(db, anna.actor, root.id, "Viel Rost");

    const result = feedback(bot.id);
    expect(result.items).toHaveLength(1);
    const [thread] = result.items[0]?.threads ?? [];
    expect(thread?.comments.map((c) => c.body)).toEqual(["Viel Rost", "Noch mehr Rost"]);
    expect(thread).toMatchObject({
      anchor: { kind: "rect", x: 0.25, y: 0.5, w: 0.5, h: 0.25 },
      anchorPx: { x: 256, y: 384, w: 512, h: 192 },
    });
    // Mit `since` nach der letzten Änderung ist nichts mehr neu.
    expect(feedback(bot.id, { since: result.nextSince }).items).toEqual([]);
  });

  test("Anker an einem Kandidaten: der Thread nennt die Kandidatennummer, den Ort und die Pixel", () => {
    const { project, bot, anna } = seed();
    registerBlob(db, { sha256: "b".repeat(64), size: 1, mime: "image/png" });
    const set = createCandidateSet(db, { project: project.id, name: "Anker-Lauf" });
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
      body: "Rost zu orange",
      anchor: { kind: "point", x: 0.5, y: 0.5 },
    });

    const [thread] = feedback(bot.id).items.find((g) => g.assetId === set.id)?.threads ?? [];
    expect(thread).toMatchObject({
      version: 2,
      anchor: { kind: "point", x: 0.5, y: 0.5 },
      anchorPx: { x: 100, y: 50 },
    });
  });

  test("Anker anderer Arten kommen ohne Pixel; ein Bild ohne bekannte Größe auch", () => {
    const { project, bot, anna } = seed();
    const notes = createAsset(db, { project: project.id, name: "Notizen" });
    registerBlob(db, { sha256: "c".repeat(64), size: 1, mime: "text/markdown" });
    createVersion(db, {
      assetId: notes.id,
      files: [{ path: "notizen.md", sha256: "c".repeat(64), role: "main" }],
      createdBy: bot.id,
    });
    createComment(db, anna.actor, {
      assetId: notes.id,
      body: "Zeilen prüfen",
      anchor: { kind: "lines", from: 12, to: 14, quote: "Rost am Schaft" },
    });
    createComment(db, anna.actor, {
      assetId: asset(project.id, "Ohne Größe", bot.id).id,
      body: "Ohne Größe",
      anchor: { kind: "point", x: 0.5, y: 0.5 },
    });

    const found = threads(bot.id);
    expect(found["Zeilen prüfen"]).toMatchObject({
      anchor: { kind: "lines", from: 12, to: 14, quote: "Rost am Schaft" },
      anchorPx: null,
    });
    expect(found["Ohne Größe"]).toMatchObject({ anchor: { kind: "point" }, anchorPx: null });
  });
});
