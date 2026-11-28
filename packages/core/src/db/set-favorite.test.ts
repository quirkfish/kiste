// Favorit, Wahl, Ziel und Entscheidung eines Kandidaten-Sets (ADR 0020, #296).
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

/** Kandidaten-Eingaben `from` bis `from + n - 1`, je mit eigenem Blob, Seed und einer Rendition. */
function inputs(n: number, from = 1) {
  return Array.from({ length: n }, (_, k) => {
    const i = from + k;
    registerBlob(db, { sha256: sha(i), size: 100, mime: "image/png" });
    registerBlob(db, { sha256: sha(1000 + i), size: 10, mime: "image/png" });
    return {
      files: [{ path: `anker_${i}.png`, sha256: sha(i), role: "main" as const }],
      note: `Kandidat ${i}`,
      metadata: { auto: { generator: { seed: i }, raw: { workflow: "x".repeat(10) } } },
      provenance: { seed: i },
      renditions: [{ kind: "thumb-256", sha256: sha(1000 + i) }],
    };
  });
}

/**
 * Projekt Space Boys, der Agent `comfy-bot`, die Menschen Rainer und Anna, ein Asset „Anker“ mit einer Version, ein Set
 * „Anker, Lauf 1“ mit `n` Kandidaten des Agenten, mit `target` auf den Anker oder ohne Ziel.
 */
function seed(options: { n?: number; target?: boolean } = {}) {
  const project = createProject(db, { name: "Space Boys" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const rainer = addHuman(db, "rainer");
  const anna = addHuman(db, "anna");
  const anchor = createAsset(db, { project: project.id, name: "Anker" });
  registerBlob(db, { sha256: sha(999), size: 1, mime: "image/png" });
  createVersion(db, {
    assetId: anchor.id,
    files: [{ path: "anker.png", sha256: sha(999), role: "main" }],
    createdBy: bot.id,
  });
  const set = createCandidateSet(db, {
    project: project.id,
    name: "Anker, Lauf 1",
    ...(options.target === false ? {} : { target: "space-boys/anker" }),
  });
  addCandidates(db, set.id, inputs(options.n ?? 3), bot.id);
  const agent = { userId: bot.id };
  return { project, bot, agent, rainer, anna, anchor, set };
}

const human = (h: { id: string }) => ({ userId: h.id });

describe("Ziel beim Anlegen", () => {
  test("ein Asset des Projekts per Ref oder ID wird das Ziel; das Set nennt es ohne Wahl", () => {
    const { project, anchor, set } = seed();
    expect(set.target).toEqual({
      assetId: anchor.id,
      projectId: project.id,
      projectSlug: "space-boys",
      slug: "anker",
      ref: "space-boys/anker",
      name: "Anker",
      version: null,
      currentVersion: 1,
    });
    expect(set).toMatchObject({ favorite: null, pick: null, decision: null });
    const byId = createCandidateSet(db, { project: project.id, name: "Lauf 2", target: anchor.id });
    expect(byId.target?.assetId).toBe(anchor.id);
  });

  test("unbekannt, ein Set, ein anderes Projekt oder archiviert: invalid, und es entsteht nichts", () => {
    const { project, set } = seed();
    const other = createProject(db, { name: "Andere" });
    const foreign = createAsset(db, { project: other.id, name: "Fremd" });
    const archived = createAsset(db, { project: project.id, name: "Alt" });
    setAssetArchived(db, archived.id, true);
    for (const [target, message] of [
      ["space-boys/gibt-es-nicht", "Ziel-Asset nicht gefunden"],
      ["0199cc1c-797b-7fff-bfff-ffffffffffff", "Ziel-Asset nicht gefunden"],
      ["space-boys/anker/zu-viel", "Ziel-Asset nicht gefunden"],
      [`space-boys/${set.slug}`, "kein Kandidaten-Set"],
      [foreign.id, "im Projekt des Sets"],
      ["space-boys/alt", "archiviert"],
    ]) {
      expect(() =>
        createCandidateSet(db, { project: project.id, name: "Lauf X", target: target as string }),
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
    expect(sets).toEqual([{ name: "Anker, Lauf 1" }]);
  });

  test("ein Folge-Set mit derivedFrom erbt das Ziel; ohne Ziel der Vorgänger hat es keins", () => {
    const { project, anchor, set } = seed();
    const next = createCandidateSet(db, {
      project: project.id,
      name: "Anker, Lauf 2",
      provenance: { derivedFrom: [{ ref: `space-boys/${set.slug}`, number: 2 }] },
    });
    expect(next.target?.assetId).toBe(anchor.id);

    const loose = createCandidateSet(db, { project: project.id, name: "Ohne Ziel" });
    addCandidates(db, loose.id, inputs(1, 50));
    const noTarget = createCandidateSet(db, {
      project: project.id,
      name: "Folge ohne Ziel",
      provenance: { derivedFrom: [{ ref: `space-boys/${loose.slug}`, number: 1 }] },
    });
    expect(noTarget.target).toBeNull();
    // Ein Vorgänger ohne Ziel zählt nicht: Das eine Ziel der anderen gilt.
    const mixed = createCandidateSet(db, {
      project: project.id,
      name: "Folge gemischt",
      provenance: {
        derivedFrom: [
          { ref: `space-boys/${loose.slug}`, number: 1 },
          { ref: `space-boys/${set.slug}`, number: 1 },
        ],
      },
    });
    expect(mixed.target?.assetId).toBe(anchor.id);
  });

  test("Vorgänger mit verschiedenen Zielen: invalid mit beiden Refs; mit target gilt das angegebene", () => {
    const { project, set } = seed();
    createAsset(db, { project: project.id, name: "Kompass" });
    const other = createCandidateSet(db, {
      project: project.id,
      name: "Kompass, Lauf 1",
      target: "space-boys/kompass",
    });
    addCandidates(db, other.id, inputs(1, 60));
    const derivedFrom = [
      { ref: `space-boys/${set.slug}`, number: 1 },
      { ref: `space-boys/${other.slug}`, number: 1 },
    ];
    expect(() =>
      createCandidateSet(db, { project: project.id, name: "Beides", provenance: { derivedFrom } }),
    ).toThrow(
      expect.objectContaining({
        code: "invalid",
        message: expect.stringMatching(/space-boys\/anker, space-boys\/kompass.*target/),
      }),
    );
    const chosen = createCandidateSet(db, {
      project: project.id,
      name: "Beides",
      provenance: { derivedFrom },
      target: "space-boys/kompass",
    });
    expect(chosen.target?.ref).toBe("space-boys/kompass");
  });

  test("ein Ziel eines Vorgängers in einem anderen Projekt zählt nicht und steht in keiner Meldung", () => {
    const { project, set } = seed();
    createAsset(db, { project: project.id, name: "Kompass" });
    const other = createCandidateSet(db, {
      project: project.id,
      name: "Kompass, Lauf 1",
      target: "space-boys/kompass",
    });
    addCandidates(db, other.id, inputs(1, 60));
    const tresor = createAsset(db, { project: project.id, name: "Tresor" });
    const hidden = createCandidateSet(db, {
      project: project.id,
      name: "Tresor, Lauf 1",
      target: tresor.id,
    });
    addCandidates(db, hidden.id, inputs(1, 70));
    moveAsset(db, tresor.id, createProject(db, { name: "Geheim" }).id);
    // Wie im Set selbst (`target: null`) gilt das verschobene Ziel als keins.
    expect(getCandidateSet(db, hidden.id).target).toBeNull();

    const both = createCandidateSet(db, {
      project: project.id,
      name: "Beides",
      provenance: {
        derivedFrom: [
          { ref: `space-boys/${hidden.slug}`, number: 1 },
          { ref: `space-boys/${other.slug}`, number: 1 },
        ],
      },
    });
    expect(both.target?.ref).toBe("space-boys/kompass");
    const alone = createCandidateSet(db, {
      project: project.id,
      name: "Allein",
      provenance: { derivedFrom: [{ ref: `space-boys/${hidden.slug}`, number: 1 }] },
    });
    expect(alone.target).toBeNull();
    // Mit einem weiteren Ziel im Projekt nennt die Meldung nur die beiden, nie das verschobene.
    expect(() =>
      createCandidateSet(db, {
        project: project.id,
        name: "Alle drei",
        provenance: {
          derivedFrom: [
            { ref: `space-boys/${set.slug}`, number: 1 },
            { ref: `space-boys/${hidden.slug}`, number: 1 },
            { ref: `space-boys/${other.slug}`, number: 1 },
          ],
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "invalid",
        message: expect.stringContaining("(space-boys/anker, space-boys/kompass)"),
      }),
    );
  });
});

describe("Favorit", () => {
  test("Favorit #2: neue aktuelle Version des Ziels aus #2, Entwurf, mit Herkunft, Blobs, Metadaten und Renditions", () => {
    const { anchor, agent, bot, set } = seed();
    const result = setFavorite(db, agent, set.id, 2);

    expect(result.set).toMatchObject({ favorite: 2, pick: 2, decision: null });
    expect(result.set.target).toMatchObject({
      ref: "space-boys/anker",
      version: 2,
      currentVersion: 2,
    });
    const target = getAsset(db, anchor.id);
    expect(target).toMatchObject({ currentVersion: 2, status: "draft" });
    const [, v2] = listVersions(db, anchor.id);
    expect(v2).toMatchObject({
      number: 2,
      status: "draft",
      note: "Kandidat 2",
      createdBy: bot.id,
      provenance: { seed: 2, candidate: { set: set.id, number: 2 } },
      files: [{ path: "anker_2.png", sha256: sha(2), role: "main" }],
    });
    expect(result.createdVersionIds).toEqual([v2?.id]);
    // Vollständige Metadaten samt `auto.raw` und die Renditions des Kandidaten.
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
    // Der Kandidat kennt seine Version im Ziel; behalten ist keiner.
    const candidates = listCandidates(db, set.id).items;
    expect(candidates.map((c) => c.targetVersion?.version ?? null)).toEqual([null, 2, null]);
    expect(candidates.map((c) => c.promoted)).toEqual([null, null, null]);
    expect(candidates[1]?.targetVersion).toMatchObject({
      ref: "space-boys/anker",
      assetId: anchor.id,
    });
  });

  test("ohne Ziel: ein neues Asset mit dem Namen des Sets ohne Laufangabe wird das Ziel", () => {
    const { agent, set } = seed({ target: false });
    expect(set.target).toBeNull();
    const { set: after } = setFavorite(db, agent, set.id, 1);
    expect(after.target).toMatchObject({ ref: "space-boys/anker-2", name: "Anker", version: 1 });
    const target = getAsset(db, after.target?.assetId ?? "");
    expect(target).toMatchObject({ kind: "asset", currentVersion: 1, type: "image" });
    // Ein zweiter Favorit bleibt im selben Ziel.
    expect(setFavorite(db, agent, set.id, 3).set.target).toMatchObject({
      assetId: target.id,
      version: 2,
    });
  });

  test("ein neuer Favorit wird aktuell; der alte wieder Favorit macht seine Version aktuell, ohne zweite", () => {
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

  test("nur Agenten: ein Mensch und das Admin-Token bekommen agent_only", () => {
    const { rainer, set } = seed();
    for (const actor of [human(rainer), { userId: null }]) {
      expect(() => setFavorite(db, actor, set.id, 1)).toThrow(
        expect.objectContaining({ code: "forbidden", reason: "agent_only" }),
      );
    }
    expect(getCandidateSet(db, set.id).favorite).toBeNull();
  });

  test("nach einer Entscheidung, auch einem alten Ausgang (Migration 0028): set_decided, und nichts ändert sich", () => {
    const { agent, rainer, set } = seed();
    setFavorite(db, agent, set.id, 1);
    decideSet(db, human(rainer), set.id, { kind: "picked", number: 1 });
    expect(() => setFavorite(db, agent, set.id, 2)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "set_decided" }),
    );
    expect(getCandidateSet(db, set.id)).toMatchObject({ favorite: 1, pick: 1 });

    const other = createCandidateSet(db, { project: set.projectId, name: "Alt" });
    addCandidates(db, other.id, inputs(1, 70), agent.userId);
    // Ein alter Ausgang „Neuer Lauf“ wurde mit Migration 0028 zu `none`; wie ein frisch entschiedenes Set.
    decideSet(db, human(rainer), other.id, { kind: "none" });
    expect(() => setFavorite(db, agent, other.id, 1)).toThrow(
      expect.objectContaining({ reason: "set_decided" }),
    );
  });

  test("ein unbekannter Kandidat, ein archiviertes Set oder Ziel: Fehler ohne Änderung", () => {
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

  test("ein verschobenes Ziel: das Set verbirgt es und schreibt nicht hinein (target_moved)", () => {
    const { agent, anchor, set } = seed();
    setFavorite(db, agent, set.id, 1);
    const other = createProject(db, { name: "Andere" });
    moveAsset(db, anchor.id, other.id);
    expect(getCandidateSet(db, set.id).target).toBeNull();
    expect(() => setFavorite(db, agent, set.id, 2)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_moved" }),
    );
  });

  test("favorite reiht die Jobs der neuen Version ein, beim Wiederholen keine weiteren", () => {
    const { agent, set } = seed();
    const before = db.select().from(schema.jobs).all().length;
    const first = favorite(db, agent, set.id, 1);
    const jobs = db
      .select({ type: schema.jobs.type, ref: schema.jobs.ref })
      .from(schema.jobs)
      .all()
      .slice(before);
    // Das Thumbnail ist kopiert; den Metadaten-Job gibt es immer (wie nach dem Übernehmen).
    expect(jobs).toContainEqual({ type: JOB_TYPES.metadata, ref: first.createdVersionIds[0] });
    const count = db.select().from(schema.jobs).all().length;
    favorite(db, agent, set.id, 1);
    expect(db.select().from(schema.jobs).all()).toHaveLength(count);
  });
});

/** Die offenen Wurzelthreads an einem Asset oder Set, mit Version (beim Set: Nummer des Kandidaten), Text und Autor. */
const openThreads = (assetId: string) =>
  listComments(db, assetId, { state: "open" })
    .items.filter((c) => c.parentId === null)
    .map((c) => ({ version: c.version, body: c.body, author: c.author?.handle ?? null }));

/** `set_pick_thread_id` des Sets. */
const pickThreadOf = (setId: string) =>
  db.select().from(schema.assets).where(eq(schema.assets.id, setId)).get()?.setPickThreadId ?? null;

/** „Nehmen“: Die Version des Kandidaten wird die aktuelle des Ziels (ADR 0021). */
const take = (number: number) => ({ kind: "picked" as const, number, makeCurrent: true });
/** „Passt“: Der Kandidat wird die Wahl, die aktuelle Version des Ziels bleibt (ADR 0021). */
const pass = (number: number) => ({ kind: "picked" as const, number });

/** Eine neue Version des Agenten im Ziel, wie ein Upload nach dem Favoriten; sie wird aktuell. */
function uploadToTarget(assetId: string, bot: { id: string }, i: number) {
  registerBlob(db, { sha256: sha(500 + i), size: 1, mime: "image/png" });
  createVersion(db, {
    assetId,
    files: [{ path: `anker_neu_${i}.png`, sha256: sha(500 + i), role: "main" }],
    createdBy: bot.id,
  });
}

describe("Entscheidung picked", () => {
  test("Nehmen #3 statt Favorit #2: #3 ist aktuell, der Thread steht an Kandidat 3, der Agent sieht ihn in der Gruppe des Sets", () => {
    const { anchor, agent, bot, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    const { set: after } = decideSet(db, human(rainer), set.id, take(3));

    expect(after).toMatchObject({
      favorite: 2,
      pick: 3,
      target: { version: 3, currentVersion: 3 },
    });
    expect(after.decision).toMatchObject({
      kind: "picked",
      pick: { number: 3, ref: "space-boys/anker", version: 3 },
      favorite: 2,
      reasons: [],
      note: "",
      by: { handle: "rainer" },
    });
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 3, status: "approved" });
    expect(openThreads(set.id)).toEqual([
      { version: 3, body: "Gewählt: #3 statt deines Favoriten #2.", author: "rainer" },
    ]);
    expect(openThreads(anchor.id)).toEqual([]);
    const feedback = openFeedback(db, { userId: bot.id });
    const group = feedback.items.find((g) => g.assetId === set.id);
    expect(group?.threads.map((t) => [t.version, t.comments[0]?.body, t.reasons])).toEqual([
      [3, pickThreadBody(3, 2), ["own_version"]],
    ]);
    expect(group?.decision).toMatchObject({ kind: "picked", pick: { number: 3 } });
    expect(feedback.items.find((g) => g.assetId === anchor.id)).toBeUndefined();
    // Für den Menschen steht der Thread in „Wartet auf Agenten“, am Set.
    expect(
      inbox(db, { userId: rainer.id, side: "agents" }).items.map((e) => [e.ref, ...e.reasons]),
    ).toEqual([["space-boys/anker-lauf-1", "open_thread"]]);
  });

  test("Nehmen #4 erledigt den Thread und legt einen neuen an; Nehmen #2 (der Favorit) erledigt ihn ohne neuen", () => {
    const { anchor, agent, rainer, set } = seed({ n: 4 });
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(rainer), set.id, take(3));
    const first = pickThreadOf(set.id) as string;

    decideSet(db, human(rainer), set.id, take(4));
    expect(getComment(db, first)).toMatchObject({
      state: "resolved",
      resolvedBy: { handle: "rainer" },
    });
    expect(openThreads(set.id)).toEqual([
      { version: 4, body: pickThreadBody(4, 2), author: "rainer" },
    ]);

    decideSet(db, human(rainer), set.id, take(2));
    expect(openThreads(set.id)).toEqual([]);
    expect(getAsset(db, anchor.id).currentVersion).toBe(2);
    expect(listVersions(db, anchor.id).map((v) => v.number)).toEqual([1, 2, 3, 4]);
  });

  test("dieselbe Wahl noch einmal (Passt, zweiter Mensch): Der offene Thread bleibt, ohne zweiten", () => {
    const { agent, anna, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(rainer), set.id, take(3));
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

  test("ohne Favorit: Nehmen macht die Wahl zu einer neuen Version, ein Thread entsteht nicht; das Admin-Token darf entscheiden", () => {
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

  test("ein gelöschter Thread: Das Set vergisst ihn, die nächste Wahl legt einen neuen an", () => {
    const { agent, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(rainer), set.id, take(3));
    const threadId = listComments(db, set.id).items[0]?.id as string;
    deleteComment(db, { userId: rainer.id, mayModerate: false }, threadId);
    expect(pickThreadOf(set.id)).toBeNull();
    decideSet(db, human(rainer), set.id, take(1));
    expect(openThreads(set.id)).toEqual([
      { version: 1, body: pickThreadBody(1, 2), author: "rainer" },
    ]);
  });

  test("Passt nach neueren Versionen des Agenten: Die aktuelle Version bleibt, eine verworfene Wahl wird freigegeben", () => {
    const { anchor, agent, bot, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    uploadToTarget(anchor.id, bot, 1);
    uploadToTarget(anchor.id, bot, 2);
    expect(getCandidateSet(db, set.id).target).toMatchObject({ version: 2, currentVersion: 4 });
    // Erst „Keiner passt“ (verwirft v2), dann doch „Passt“.
    decideSet(db, human(rainer), set.id, { kind: "none", note: "erst nicht" });
    expect(listVersions(db, anchor.id).map((v) => v.status)).toEqual([
      "draft",
      "rejected",
      "draft",
      "draft",
    ]);

    const result = decideSet(db, human(rainer), set.id, pass(2));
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

  test("Passt auf die angezeigte Wahl, nachdem der Agent den Favoriten verlegt hat: Thread an dieser Wahl, die aktuelle Version bleibt", () => {
    const { anchor, agent, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    // Der Mensch sieht #2; der Agent setzt inzwischen #3, das wird aktuell.
    setFavorite(db, agent, set.id, 3);
    const { set: after } = decideSet(db, human(rainer), set.id, pass(2));
    expect(after).toMatchObject({
      favorite: 3,
      pick: 2,
      decision: { kind: "picked", pick: { number: 2, version: 2 }, favorite: 3 },
      target: { version: 2, currentVersion: 3 },
    });
    expect(getAsset(db, anchor.id).currentVersion).toBe(3);
    expect(listVersions(db, anchor.id).map((v) => v.number)).toEqual([1, 2, 3]);
    expect(openThreads(set.id)).toEqual([
      { version: 2, body: pickThreadBody(2, 3), author: "rainer" },
    ]);
  });

  test("Passt auf einen Kandidaten ohne Version im Ziel: conflict not_in_target, und nichts ändert sich", () => {
    const { anchor, agent, rainer, set } = seed();
    // Ohne Favorit hat kein Kandidat eine Version im Ziel.
    expect(() => decideSet(db, human(rainer), set.id, pass(1))).toThrow(
      expect.objectContaining({ code: "conflict", reason: "not_in_target" }),
    );
    setFavorite(db, agent, set.id, 2);
    expect(() => decideSet(db, human(rainer), set.id, pass(3))).toThrow(
      expect.objectContaining({ code: "conflict", reason: "not_in_target" }),
    );
    expect(getCandidateSet(db, set.id)).toMatchObject({ favorite: 2, pick: 2, decision: null });
    expect(listVersions(db, anchor.id).map((v) => v.number)).toEqual([1, 2]);
    expect(openThreads(set.id)).toEqual([]);
  });

  test("Passt auf ein archiviertes oder verschobenes Ziel: conflict target_archived bzw. target_moved, und nichts ändert sich", () => {
    const { anchor, agent, rainer, set } = seed();
    // #2 liegt als Version im Ziel, ist aber nicht mehr der Favorit: Ohne Prüfung gäbe es Wahl, Entscheidung und Thread.
    setFavorite(db, agent, set.id, 2);
    setFavorite(db, agent, set.id, 3);
    setAssetArchived(db, anchor.id, true);
    expect(() => decideSet(db, human(rainer), set.id, pass(2))).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_archived" }),
    );
    expect(getCandidateSet(db, set.id)).toMatchObject({ favorite: 3, pick: 3, decision: null });

    setAssetArchived(db, anchor.id, false);
    moveAsset(db, anchor.id, createProject(db, { name: "Andere" }).id);
    expect(() => decideSet(db, human(rainer), set.id, pass(2))).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_moved" }),
    );
    expect(getCandidateSet(db, set.id)).toMatchObject({ favorite: 3, pick: 3, decision: null });
    expect(getAsset(db, anchor.id).currentVersion).toBe(3);
    expect(openThreads(set.id)).toEqual([]);
    expect(pickThreadOf(set.id)).toBeNull();
  });

  test("Nehmen auf eine verdrängte Wahl macht ihre Version wieder aktuell, ohne Kopie", () => {
    const { anchor, agent, bot, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    uploadToTarget(anchor.id, bot, 1);
    const result = decideSet(db, human(rainer), set.id, take(2));
    expect(result.createdVersionIds).toEqual([]);
    expect(result.set).toMatchObject({ pick: 2, target: { version: 2, currentVersion: 2 } });
    expect(getAsset(db, anchor.id).currentVersion).toBe(2);
    expect(listVersions(db, anchor.id).map((v) => v.number)).toEqual([1, 2, 3]);
  });

  test("none erledigt den offenen Thread; ein späteres picked derselben Wahl öffnet einen neuen", () => {
    const { agent, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(rainer), set.id, take(3));
    const first = pickThreadOf(set.id) as string;

    decideSet(db, human(rainer), set.id, { kind: "none", note: "doch nicht" });
    expect(getComment(db, first)).toMatchObject({
      state: "resolved",
      resolvedBy: { handle: "rainer" },
    });
    expect(openThreads(set.id)).toEqual([]);

    decideSet(db, human(rainer), set.id, pass(3));
    const second = pickThreadOf(set.id);
    expect(second).not.toBe(first);
    expect(getComment(db, second as string)).toMatchObject({ state: "open", version: 3 });
    expect(openThreads(set.id)).toEqual([
      { version: 3, body: pickThreadBody(3, 2), author: "rainer" },
    ]);
  });

  test("ein älterer offener Thread an der Version der Wahl im Ziel bleibt und wird nicht verdoppelt", () => {
    const { anchor, agent, anna, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(rainer), set.id, take(3));
    // Der Stand vor ADR 0021: Der Thread stand an der Version der Wahl im Ziel (v3).
    deleteComment(db, { userId: rainer.id, mayModerate: false }, pickThreadOf(set.id) as string);
    const old = createComment(
      db,
      { userId: rainer.id, mayModerate: false },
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
      { version: 3, body: pickThreadBody(3, 2), author: "rainer" },
    ]);

    // Die Wahl des Favoriten erledigt ihn wie jeden anderen.
    decideSet(db, human(anna), set.id, pass(2));
    expect(getComment(db, old.id)).toMatchObject({
      state: "resolved",
      resolvedBy: { handle: "anna" },
    });
    expect(openThreads(anchor.id)).toEqual([]);
    expect(openThreads(set.id)).toEqual([]);
  });

  test("ein älterer offener Thread an der Version einer früheren Wahl im Ziel wird erledigt und am Kandidaten der neuen Wahl ersetzt", () => {
    const { anchor, agent, anna, rainer, set } = seed({ n: 4 });
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(rainer), set.id, take(3));
    // Der Stand vor ADR 0021: Der Thread stand an der Version der Wahl im Ziel (v3).
    deleteComment(db, { userId: rainer.id, mayModerate: false }, pickThreadOf(set.id) as string);
    const old = createComment(
      db,
      { userId: rainer.id, mayModerate: false },
      { assetId: anchor.id, version: 3, body: pickThreadBody(3, 2) },
    );
    db.update(schema.assets)
      .set({ setPickThreadId: old.id })
      .where(eq(schema.assets.id, set.id))
      .run();

    // Eine andere Wahl, die auch nicht der Favorit ist: Der alte Thread gehört nicht zu ihr.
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

  test("Agenten entscheiden nie: agent_decision_forbidden", () => {
    const { agent, set } = seed();
    for (const input of [take(1), pass(1), { kind: "none" as const }]) {
      expect(() => decideSet(db, agent, set.id, input)).toThrow(
        expect.objectContaining({ code: "forbidden", reason: "agent_decision_forbidden" }),
      );
    }
    expect(getCandidateSet(db, set.id).decision).toBeNull();
  });

  test("decide reiht die Jobs einer neuen Version ein", () => {
    const { rainer, set } = seed();
    const before = db.select().from(schema.jobs).all().length;
    const result = decide(db, human(rainer), set.id, take(1));
    const added = db.select({ ref: schema.jobs.ref }).from(schema.jobs).all().slice(before);
    expect(added.map((j) => j.ref)).toContain(result.createdVersionIds[0]);
  });
});

describe("Entscheidung picked gibt frei (ADR 0025)", () => {
  test("Passt: die Version der Wahl ist freigegeben, die aktuelle Version des Ziels bleibt; der Verlauf nennt den Menschen", () => {
    const { anchor, agent, bot, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    uploadToTarget(anchor.id, bot, 1);
    decideSet(db, human(rainer), set.id, pass(2));
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 3, status: "draft" });
    expect(listVersions(db, anchor.id).map((v) => [v.number, v.status])).toEqual([
      [1, "draft"],
      [2, "approved"],
      [3, "draft"],
    ]);
    expect(listStatusChanges(db, anchor.id, { version: 2 })).toMatchObject([
      { from: "draft", to: "approved", actor: { handle: "rainer" } },
    ]);
  });

  test("version: passt sie, wird freigegeben; passt sie nicht, version_changed und nichts ändert sich", () => {
    const { anchor, agent, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    expect(() => decideSet(db, human(rainer), set.id, { ...pass(2), version: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "version_changed" }),
    );
    expect(getCandidateSet(db, set.id).decision).toBeNull();
    expect(listStatusChanges(db, anchor.id)).toEqual([]);
    decideSet(db, human(rainer), set.id, { ...pass(2), version: 2 });
    expect(getAsset(db, anchor.id).status).toBe("approved");
  });

  test("eine schon freigegebene Version bleibt; die Wiederholung schreibt keinen zweiten Eintrag", () => {
    const { anchor, agent, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    setVersionStatus(db, human(rainer), anchor.id, 2, { status: "approved" });
    decideSet(db, human(rainer), set.id, pass(2));
    decideSet(db, human(rainer), set.id, take(2));
    expect(listStatusChanges(db, anchor.id, { version: 2 })).toHaveLength(1);
  });

  test("Keiner passt, dann Nehmen: die Version ist freigegeben", () => {
    const { anchor, agent, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(rainer), set.id, { kind: "none", note: "nein" });
    decideSet(db, human(rainer), set.id, take(3));
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 3, status: "approved" });
    decideSet(db, human(rainer), set.id, take(2));
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 2, status: "approved" });
  });

  test("auch mit dem Admin-Token (ohne Benutzer): freigegeben, Urheber leer", () => {
    const { anchor, agent, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, { userId: null }, set.id, pass(2));
    expect(listStatusChanges(db, anchor.id, { version: 2 })).toMatchObject([
      { from: "draft", to: "approved", actor: null },
    ]);
  });
});

describe("Entscheidung none", () => {
  test("mit Wahl: ihre Version wird verworfen, mit der Notiz; die Wahl bleibt gespeichert", () => {
    const { anchor, agent, bot, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    const { set: after } = decideSet(db, human(rainer), set.id, {
      kind: "none",
      reasons: ["style", "detail", "style"],
      note: "Zu viel Rost",
    });
    expect(after).toMatchObject({ pick: 2, favorite: 2 });
    expect(after.decision).toMatchObject({
      kind: "none",
      pick: { number: 2, version: 2 },
      reasons: ["style", "detail"],
      note: "Zu viel Rost",
    });
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 2, status: "rejected" });
    expect(listStatusChanges(db, anchor.id, { version: 2 })).toMatchObject([
      { from: "draft", to: "rejected", reason: "Zu viel Rost", actor: { handle: "rainer" } },
    ]);

    // Der Agent sieht die offene Entscheidung am Set und die Verwerfung am Ziel.
    const feedback = openFeedback(db, { userId: bot.id });
    expect(feedback.items.find((g) => g.assetId === set.id)?.decision).toMatchObject({
      kind: "none",
      pick: { number: 2 },
      favorite: 2,
    });
    expect(feedback.items.find((g) => g.assetId === anchor.id)?.rejection).toMatchObject({
      version: 2,
      reason: "Zu viel Rost",
    });

    // Ein späteres picked derselben Nummer gibt sie frei (ADR 0025).
    decideSet(db, human(rainer), set.id, pass(2));
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 2, status: "approved" });
    expect(listStatusChanges(db, anchor.id, { version: 2 }).at(-1)).toMatchObject({
      from: "rejected",
      to: "approved",
      actor: { handle: "rainer" },
    });
  });

  test("version: nennt sie die Version der Wahl, wird sie verworfen; hat der Agent die Wahl verlegt, version_changed und nichts ändert sich (ADR 0025, Nachtrag)", () => {
    const { anchor, agent, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2); // v2 im Ziel; der Mensch sieht sie
    setFavorite(db, agent, set.id, 3); // der Agent verlegt den Favoriten: v3, die Wahl folgt
    expect(() =>
      decideSet(db, human(rainer), set.id, { kind: "none", note: "nein", version: 2 }),
    ).toThrow(expect.objectContaining({ code: "conflict", reason: "version_changed" }));
    expect(getCandidateSet(db, set.id).decision).toBeNull();
    expect(listStatusChanges(db, anchor.id)).toEqual([]);

    decideSet(db, human(rainer), set.id, { kind: "none", note: "nein", version: 3 });
    expect(getCandidateSet(db, set.id).decision).toMatchObject({ kind: "none" });
    expect(listVersions(db, anchor.id).map((v) => [v.number, v.status])).toEqual([
      [1, "draft"],
      [2, "draft"],
      [3, "rejected"],
    ]);
  });

  test("version ohne Wahl: version_changed", () => {
    const { rainer, set } = seed();
    expect(() => decideSet(db, human(rainer), set.id, { kind: "none", version: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "version_changed" }),
    );
    expect(getCandidateSet(db, set.id).decision).toBeNull();
  });

  test("Passt nach Keiner passt: die Entscheidung wird picked, die Version freigegeben, für den Agenten bleibt kein none offen", () => {
    const { anchor, agent, bot, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, human(rainer), set.id, { kind: "none", note: "nein", version: 2 });
    decideSet(db, human(rainer), set.id, { ...pass(2), version: 2 });
    expect(getCandidateSet(db, set.id).decision).toMatchObject({ kind: "picked" });
    expect(getAsset(db, anchor.id)).toMatchObject({ currentVersion: 2, status: "approved" });
    const feedback = openFeedback(db, { userId: bot.id });
    expect(feedback.items.find((g) => g.assetId === set.id)?.decision?.kind).not.toBe("none");
    expect(feedback.items.find((g) => g.assetId === anchor.id)?.rejection ?? null).toBeNull();
  });

  test("ohne Wahl: nur die Entscheidung; ein zweites none mit anderer Notiz scheitert nicht an der Verwerfung", () => {
    const { anchor, agent, rainer, set } = seed();
    const plain = decideSet(db, human(rainer), set.id, { kind: "none" });
    expect(plain.set.decision).toMatchObject({ kind: "none", pick: null, note: "" });
    expect(listVersions(db, anchor.id)).toHaveLength(1);

    const other = createCandidateSet(db, {
      project: set.projectId,
      name: "Lauf 2",
      target: anchor.id,
    });
    addCandidates(db, other.id, inputs(1, 80), agent.userId);
    setFavorite(db, agent, other.id, 1);
    decideSet(db, human(rainer), other.id, { kind: "none", note: "erst" });
    const second = decideSet(db, human(rainer), other.id, { kind: "none", note: "dann" });
    expect(second.set.decision?.note).toBe("dann");
    expect(listStatusChanges(db, anchor.id, { version: 2 })).toHaveLength(1);
  });

  test("ein verschobenes Ziel bleibt unberührt; die Entscheidung gilt trotzdem", () => {
    const { anchor, agent, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    moveAsset(db, anchor.id, createProject(db, { name: "Andere" }).id);
    const { set: after } = decideSet(db, human(rainer), set.id, { kind: "none", note: "nein" });
    expect(after.decision).toMatchObject({ kind: "none", note: "nein", pick: null });
    expect(getAsset(db, anchor.id).status).toBe("draft");
  });

  test("Gründe und Notiz wie beim Ausgang: unbekannter Grund und zu lange Notiz sind invalid", () => {
    const { rainer, set } = seed();
    expect(() =>
      decideSet(db, human(rainer), set.id, {
        kind: "none",
        reasons: ["bunt" as "style"],
      }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(() =>
      decideSet(db, human(rainer), set.id, { kind: "none", note: "x".repeat(2001) }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
  });
});

describe("entschiedene Sets bekommen keine Kandidaten", () => {
  test("addCandidates, eine Version am Set und eine Upload-Absicht: set_decided, und es entsteht nichts", () => {
    const { bot, rainer, set } = seed();
    decideSet(db, human(rainer), set.id, { kind: "none" });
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
    });
    let commits = 0;
    const upload = { sha256: sha(95), size: 1, mime: "image/png", commit: () => void commits++ };
    expect(() => fulfilUploadIntent(db, intent.id, upload, () => {}, new Date())).toThrow(decided);
    expect(commits).toBe(0);
    expect(listCandidates(db, set.id).items).toHaveLength(3);
  });
});

describe("offenes Feedback", () => {
  const audit: AuditContext = {
    auth: "session",
    actorId: null,
    tokenId: null,
    via: "direct",
    requestId: null,
  };

  test("picked erscheint nur im Fenster und nicht für die eigene Entscheidung; none bis zum Folge-Set", () => {
    const { agent, bot, rainer, set } = seed();
    setFavorite(db, agent, set.id, 2);
    decideSet(db, { ...human(rainer), audit }, set.id, { kind: "picked", number: 2 });
    const at = getCandidateSet(db, set.id).decision?.at.getTime() ?? 0;

    const group = (f: ReturnType<typeof openFeedback>) => f.items.find((g) => g.assetId === set.id);
    expect(group(openFeedback(db, { userId: bot.id }))?.decision).toMatchObject({
      kind: "picked",
      pick: { number: 2, ref: "space-boys/anker", version: 2 },
      favorite: 2,
      by: { handle: "rainer" },
    });
    expect(group(openFeedback(db, { userId: bot.id, since: new Date(at + 1) }))).toBeUndefined();
    // Ohne `since` sieben Tage.
    expect(
      group(openFeedback(db, { userId: bot.id, now: new Date(at + 8 * 86_400_000) })),
    ).toBeUndefined();
    // Die eigene Entscheidung ist kein Feedback an einen selbst.
    expect(group(openFeedback(db, { userId: rainer.id }))).toBeUndefined();

    // `none` bleibt offen, auch nach dem Fenster, bis ein Folge-Set folgt.
    const other = createCandidateSet(db, {
      project: set.projectId,
      name: "Lauf 2",
      target: "space-boys/anker",
    });
    addCandidates(db, other.id, inputs(1, 40), bot.id);
    decideSet(db, human(rainer), other.id, { kind: "none", note: "nein" });
    const later = new Date(Date.now() + 8 * 86_400_000);
    expect(
      openFeedback(db, { userId: bot.id, now: later }).items.find((g) => g.assetId === other.id)
        ?.decision,
    ).toMatchObject({ kind: "none", note: "nein" });
    createCandidateSet(db, {
      project: set.projectId,
      name: "Lauf 3",
      provenance: { derivedFrom: [{ ref: `space-boys/${other.slug}`, number: 1 }] },
    });
    expect(
      openFeedback(db, { userId: bot.id, now: later }).items.find((g) => g.assetId === other.id),
    ).toBeUndefined();
  });
});

describe("Audit-Log", () => {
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

  test("Favorit ohne Ziel: asset.created und set.favorite_set; Entscheidung: set.decided mit makeCurrent und der ersetzten", () => {
    const { agent, rainer, set } = seed({ target: false });
    setFavorite(db, { ...agent, audit }, set.id, 1);
    setFavorite(db, { ...agent, audit }, set.id, 2);
    decideSet(db, { ...human(rainer), audit }, set.id, { kind: "none", note: "geheim" });
    decideSet(db, { ...human(rainer), audit }, set.id, pass(1));
    decideSet(db, { ...human(rainer), audit }, set.id, take(2));
    const target = { assetId: expect.any(String), ref: "space-boys/anker-2" };
    expect(rows()).toEqual([
      { action: "asset.created", details: { name: "Anker", type: "other" } },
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
          replaced: { kind: "none", byId: rainer.id },
        },
      },
      // „Nehmen“ der verworfenen #2: wieder aktuell und freigegeben.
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
          replaced: { kind: "picked", byId: rainer.id },
        },
      },
    ]);
    // Nie die Notiz.
    expect(JSON.stringify(rows())).not.toContain("geheim");
  });
});

test("Favorit und Wahl zählen nicht als behalten: `counts.kept` bleibt 0", () => {
  const { agent, rainer, set } = seed();
  setFavorite(db, agent, set.id, 1);
  const { set: after } = decideSet(db, human(rainer), set.id, take(2));
  expect(after).not.toHaveProperty("outcome");
  expect(after.counts).toEqual({ total: 3, kept: 0 });
});

test("die Wahl lässt sich nicht behalten, auch nach „Keiner passt“; ein verdrängter Favorit schon", () => {
  const { agent, project, rainer, set } = seed();
  const [, c2, c3] = listCandidates(db, set.id).items.map((c) => c.id);
  const keep = (id: string | undefined, name: string) =>
    promoteCandidates(db, human(rainer), set.id, {
      ids: [id as string],
      target: { kind: "new-asset", name },
    });
  const assetNames = () => listAssets(db, { project: project.id }).items.map((a) => a.name);

  setFavorite(db, agent, set.id, 2);
  expect(() => keep(c2, "Kopie")).toThrow(
    expect.objectContaining({ code: "conflict", message: expect.stringContaining("Kandidat 2") }),
  );
  expect(assetNames()).not.toContain("Kopie");
  expect(getCandidateSet(db, set.id).counts).toEqual({ total: 3, kept: 0 });

  // #3 verdrängt #2: Jetzt lässt sich #2 behalten, die neue Wahl #3 nicht.
  setFavorite(db, agent, set.id, 3);
  expect(keep(c2, "Zweiter").asset.name).toBe("Zweiter");
  expect(() => keep(c3, "Dritter")).toThrow(expect.objectContaining({ code: "conflict" }));

  // Bei „Keiner passt“ bleibt die Wahl gespeichert und ihre Version im Ziel verworfen: weiter kein Behalten.
  decideSet(db, human(rainer), set.id, { kind: "none" });
  expect(() => keep(c3, "Dritter")).toThrow(expect.objectContaining({ code: "conflict" }));
  expect(getCandidateSet(db, set.id).counts).toEqual({ total: 3, kept: 1 });
  expect(assetNames()).not.toContain("Dritter");
});
