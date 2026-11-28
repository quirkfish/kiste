// Rohmaterial-Sets (ADR 0021, #307): Kennzeichen beim Anlegen, gebaute Versionen (`setBuilt`), Favorit und Entscheidungen.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asc } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import type { AuditContext } from "../index.ts";
import { decide } from "../versions.ts";
import {
  addCandidates,
  createAgent,
  createAsset,
  createCandidateSet,
  createProject,
  createVersion,
  type Db,
  decideSet,
  getAsset,
  getCandidateSet,
  getComment,
  listAssets,
  listCandidates,
  listComments,
  listStatusChanges,
  listVersions,
  moveAsset,
  openDb,
  openFeedback,
  pickThreadBody,
  registerBlob,
  resolveComment,
  schema,
  setAssetArchived,
  setBuilt,
  setFavorite,
  setVersionStatus,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-set-raw-")), "data"));
});

const sha = (i: number) => i.toString(16).padStart(64, "0");

/** Kandidaten-Eingaben `from` bis `from + n - 1`: ungeschnittene Aufnahmen, je mit eigenem Blob. */
function inputs(n: number, from = 1) {
  return Array.from({ length: n }, (_, k) => {
    const i = from + k;
    registerBlob(db, { sha256: sha(i), size: 100, mime: "audio/wav" });
    return {
      files: [{ path: `durst_${i}.wav`, sha256: sha(i), role: "main" as const }],
      provenance: { take: i },
    };
  });
}

/**
 * Projekt Zwergen Idler, der Agent `ton-bot`, die Menschen Rainer und Anna, das Asset „Durst“ mit dem geschnittenen
 * Spielton als v1 und ein Rohmaterial-Set „Durst, Aufnahmen“ mit `n` Kandidaten des Agenten, mit Ziel „Durst“ oder ohne.
 */
function seed(options: { n?: number; target?: boolean } = {}) {
  const project = createProject(db, { name: "Zwergen Idler" });
  const bot = createAgent(db, { handle: "ton-bot", name: "Ton" });
  const rainer = addHuman(db, "rainer");
  const anna = addHuman(db, "anna");
  const durst = createAsset(db, { project: project.id, name: "Durst" });
  build(durst.id, bot, 0);
  const set = createCandidateSet(db, {
    project: project.id,
    name: "Durst, Aufnahmen",
    raw: true,
    ...(options.target === false ? {} : { target: "zwergen-idler/durst" }),
  });
  addCandidates(db, set.id, inputs(options.n ?? 4), bot.id);
  const agent = { userId: bot.id };
  return { project, bot, agent, rainer, anna, durst, set };
}

/** Eine vom Agenten gebaute Version im Asset `assetId` (der geschnittene Ton); sie wird aktuell. */
function build(assetId: string, bot: { id: string }, i: number) {
  registerBlob(db, { sha256: sha(700 + i), size: 1, mime: "audio/ogg" });
  return createVersion(db, {
    assetId,
    files: [{ path: `durst_${i}.ogg`, sha256: sha(700 + i), role: "main" }],
    provenance: i === 0 ? {} : { sources: [`zwergen-idler/durst-aufnahmen#${i}`] },
    createdBy: bot.id,
  });
}

const human = (h: { id: string }) => ({ userId: h.id });
/** „Nehmen“ (ADR 0021). */
const take = (number: number) => ({ kind: "picked" as const, number, makeCurrent: true });
/** „Passt“ (ADR 0021). */
const pass = (number: number) => ({ kind: "picked" as const, number });

/** Die Version im Ziel je Kandidat, nach Nummer (`null`: nicht gebaut). */
const builtVersions = (setId: string) =>
  listCandidates(db, setId).items.map((c) => c.targetVersion?.version ?? null);

/** Die offenen Wurzelthreads eines Sets: Nummer des Kandidaten, Text und Autor. */
const openThreads = (setId: string) =>
  listComments(db, setId, { state: "open" })
    .items.filter((c) => c.parentId === null)
    .map((c) => ({ version: c.version, body: c.body, author: c.author?.handle ?? null }));

describe("Kennzeichen beim Anlegen", () => {
  test("raw: true macht ein Rohmaterial-Set; ohne Angabe ist ein Set keins", () => {
    const { project, set } = seed();
    expect(set.raw).toBe(true);
    expect(getCandidateSet(db, set.id).raw).toBe(true);
    const plain = createCandidateSet(db, { project: project.id, name: "Normal" });
    expect(plain.raw).toBe(false);
    expect(createCandidateSet(db, { project: project.id, name: "Aus", raw: false }).raw).toBe(
      false,
    );
  });

  test("ein Folge-Set mit derivedFrom erbt raw; angegeben gilt das angegebene", () => {
    const { project, set } = seed();
    const derivedFrom = [{ ref: `zwergen-idler/${set.slug}`, number: 2 }];
    const next = createCandidateSet(db, {
      project: project.id,
      name: "Durst, Aufnahmen 2",
      provenance: { derivedFrom },
    });
    expect(next).toMatchObject({ raw: true, target: { ref: "zwergen-idler/durst" } });
    const notRaw = createCandidateSet(db, {
      project: project.id,
      name: "Durst, fertig",
      provenance: { derivedFrom },
      raw: false,
    });
    expect(notRaw.raw).toBe(false);

    // Vorgänger, die kein Rohmaterial sind, vererben `false`.
    const plain = createCandidateSet(db, { project: project.id, name: "Normal" });
    addCandidates(db, plain.id, inputs(1, 50));
    const fromPlain = createCandidateSet(db, {
      project: project.id,
      name: "Normal 2",
      provenance: { derivedFrom: [{ ref: `zwergen-idler/${plain.slug}`, number: 1 }] },
    });
    expect(fromPlain.raw).toBe(false);
  });

  test("Vorgänger, die nicht übereinstimmen: invalid mit Hinweis auf raw, und es entsteht nichts; mit raw gilt es", () => {
    const { project, set } = seed();
    const plain = createCandidateSet(db, {
      project: project.id,
      name: "Normal",
      target: "zwergen-idler/durst",
    });
    addCandidates(db, plain.id, inputs(1, 50));
    const derivedFrom = [
      { ref: `zwergen-idler/${set.slug}`, number: 1 },
      { ref: `zwergen-idler/${plain.slug}`, number: 1 },
    ];
    expect(() =>
      createCandidateSet(db, { project: project.id, name: "Beides", provenance: { derivedFrom } }),
    ).toThrow(
      expect.objectContaining({
        code: "invalid",
        message: expect.stringContaining("raw"),
        details: { field: "raw" },
      }),
    );
    expect(listAssets(db, { project: project.id }).items.map((a) => a.name)).not.toContain(
      "Beides",
    );
    const chosen = createCandidateSet(db, {
      project: project.id,
      name: "Beides",
      provenance: { derivedFrom },
      raw: true,
    });
    expect(chosen.raw).toBe(true);
  });
});

describe("gebaute Version melden (setBuilt)", () => {
  test("ohne version: die aktuelle des Ziels wird die Version des Kandidaten; Favorit, Wahl und aktuelle Version bleiben", () => {
    const { agent, bot, durst, set } = seed();
    build(durst.id, bot, 2);
    const result = setBuilt(db, agent, set.id, { number: 2 });
    expect(result).toMatchObject({ number: 2, version: 2, isPick: false });
    expect(result.set).toMatchObject({ raw: true, favorite: null, pick: null, decision: null });
    expect(result.set.target).toMatchObject({ version: null, currentVersion: 2 });
    expect(builtVersions(set.id)).toEqual([null, 2, null, null]);
    expect(getAsset(db, durst.id).currentVersion).toBe(2);
    expect(listVersions(db, durst.id)).toHaveLength(2);
  });

  test("mit version und asset (Ref oder ID) des Ziels; dieselbe Meldung noch einmal ändert nichts", () => {
    const { agent, bot, durst, set } = seed();
    build(durst.id, bot, 1);
    build(durst.id, bot, 3);
    expect(
      setBuilt(db, agent, set.id, { number: 1, asset: "zwergen-idler/durst", version: 2 }),
    ).toMatchObject({ version: 2 });
    expect(setBuilt(db, agent, set.id, { number: 3, asset: durst.id, version: 3 })).toMatchObject({
      version: 3,
    });
    expect(setBuilt(db, agent, set.id, { number: 3, version: 3 }).version).toBe(3);
    expect(builtVersions(set.id)).toEqual([2, null, 3, null]);
    expect(getAsset(db, durst.id).currentVersion).toBe(3);
  });

  test("eine Version eines anderen Kandidaten desselben Sets wechselt zum neuen", () => {
    const { agent, bot, durst, set } = seed();
    build(durst.id, bot, 1);
    setBuilt(db, agent, set.id, { number: 1 });
    setBuilt(db, agent, set.id, { number: 3 });
    expect(builtVersions(set.id)).toEqual([null, null, 2, null]);
  });

  test("ohne Ziel: asset wird das Ziel des Sets; ohne asset invalid", () => {
    const { agent, durst, set } = seed({ target: false });
    expect(set.target).toBeNull();
    expect(() => setBuilt(db, agent, set.id, { number: 1 })).toThrow(
      expect.objectContaining({ code: "invalid", message: expect.stringContaining("asset") }),
    );
    const result = setBuilt(db, agent, set.id, { number: 1, asset: "zwergen-idler/durst" });
    expect(result.set.target).toMatchObject({
      assetId: durst.id,
      version: null,
      currentVersion: 1,
    });
    expect(builtVersions(set.id)).toEqual([1, null, null, null]);
  });

  test("ohne Ziel wird asset wie target beim Anlegen geprüft, und nichts ändert sich", () => {
    const { agent, project, set } = seed({ target: false });
    const other = createProject(db, { name: "Andere" });
    const foreign = createAsset(db, { project: other.id, name: "Fremd" });
    const archived = createAsset(db, { project: project.id, name: "Alt" });
    setAssetArchived(db, archived.id, true);
    const empty = createAsset(db, { project: project.id, name: "Leer" });
    for (const [asset, message] of [
      ["zwergen-idler/gibt-es-nicht", "Ziel-Asset nicht gefunden"],
      [`zwergen-idler/${set.slug}`, "kein Kandidaten-Set"],
      [foreign.id, "im Projekt des Sets"],
      ["zwergen-idler/alt", "archiviert"],
      [empty.id, "noch keine Version"],
    ]) {
      expect(() => setBuilt(db, agent, set.id, { number: 1, asset })).toThrow(
        expect.objectContaining({
          code: "invalid",
          message: expect.stringContaining(message as string),
        }),
      );
    }
    expect(getCandidateSet(db, set.id).target).toBeNull();
    expect(builtVersions(set.id)).toEqual([null, null, null, null]);
  });

  test("ein anderes Asset als das Ziel: target_mismatch; eine unbekannte Version oder ein unbekannter Kandidat: invalid", () => {
    const { agent, project, set } = seed();
    createAsset(db, { project: project.id, name: "Hunger" });
    for (const asset of ["zwergen-idler/hunger", "zwergen-idler/gibt-es-nicht"]) {
      expect(() => setBuilt(db, agent, set.id, { number: 1, asset })).toThrow(
        expect.objectContaining({ code: "invalid", reason: "target_mismatch" }),
      );
    }
    expect(() => setBuilt(db, agent, set.id, { number: 1, version: 7 })).toThrow(
      expect.objectContaining({ code: "invalid", message: expect.stringContaining("7") }),
    );
    expect(() => setBuilt(db, agent, set.id, { number: 9 })).toThrow(
      expect.objectContaining({ code: "invalid", message: expect.stringContaining("9") }),
    );
    expect(builtVersions(set.id)).toEqual([null, null, null, null]);
  });

  test("eine Version, die einem Kandidaten eines anderen Sets gehört: version_taken", () => {
    const { agent, durst, project, set } = seed();
    // Ein normales Set mit Favorit legt seine Kopie als v2 an.
    const plain = createCandidateSet(db, { project: project.id, name: "Normal", target: durst.id });
    addCandidates(db, plain.id, inputs(1, 60), agent.userId);
    setFavorite(db, agent, plain.id, 1);
    expect(() => setBuilt(db, agent, set.id, { number: 1, version: 2 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "version_taken" }),
    );
    expect(builtVersions(set.id)).toEqual([null, null, null, null]);
    expect(builtVersions(plain.id)).toEqual([2]);
  });

  test("nur Agenten: ein Mensch und das Admin-Token bekommen agent_only", () => {
    const { rainer, set } = seed();
    for (const actor of [human(rainer), { userId: null }]) {
      expect(() => setBuilt(db, actor, set.id, { number: 1 })).toThrow(
        expect.objectContaining({ code: "forbidden", reason: "agent_only" }),
      );
    }
  });

  test("ein normales Set: set_not_raw; ein archiviertes Set: set_archived; ein archiviertes oder verschobenes Ziel: target_archived bzw. target_moved", () => {
    const { agent, durst, project, set } = seed();
    const plain = createCandidateSet(db, { project: project.id, name: "Normal", target: durst.id });
    addCandidates(db, plain.id, inputs(1, 60), agent.userId);
    expect(() => setBuilt(db, agent, plain.id, { number: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "set_not_raw" }),
    );
    setAssetArchived(db, durst.id, true);
    expect(() => setBuilt(db, agent, set.id, { number: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_archived" }),
    );
    setAssetArchived(db, durst.id, false);
    moveAsset(db, durst.id, createProject(db, { name: "Andere" }).id);
    expect(() => setBuilt(db, agent, set.id, { number: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_moved" }),
    );
    setAssetArchived(db, set.id, true);
    expect(() => setBuilt(db, agent, set.id, { number: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "set_archived" }),
    );
    expect(builtVersions(set.id)).toEqual([null, null, null, null]);
  });

  test("nach einer Entscheidung: erlaubt; Wahl, Entscheidung, Thread und aktuelle Version bleiben, isPick nennt die Wahl", () => {
    const { agent, bot, durst, rainer, set } = seed();
    build(durst.id, bot, 1);
    setBuilt(db, agent, set.id, { number: 1 });
    setFavorite(db, agent, set.id, 1);
    decideSet(db, human(rainer), set.id, take(3));
    const thread = openThreads(set.id);
    expect(thread).toHaveLength(1);

    // Erst eine Neufassung von #2 (nicht die Wahl), dann die von #3.
    build(durst.id, bot, 2);
    expect(setBuilt(db, agent, set.id, { number: 2 }).isPick).toBe(false);
    build(durst.id, bot, 3);
    const result = setBuilt(db, agent, set.id, { number: 3 });
    expect(result).toMatchObject({ number: 3, version: 4, isPick: true });
    expect(result.set).toMatchObject({
      favorite: 1,
      pick: 3,
      decision: { kind: "picked", pick: { number: 3, version: 4 } },
      target: { version: 4, currentVersion: 4 },
    });
    expect(builtVersions(set.id)).toEqual([2, 3, 4, null]);
    expect(openThreads(set.id)).toEqual(thread);
  });
});

describe("Favorit", () => {
  test("ein nicht gebauter Kandidat: not_built, und nichts ändert sich", () => {
    const { agent, durst, set } = seed();
    expect(() => setFavorite(db, agent, set.id, 2)).toThrow(
      expect.objectContaining({ code: "invalid", reason: "not_built" }),
    );
    expect(getCandidateSet(db, set.id)).toMatchObject({ favorite: null, pick: null });
    expect(listVersions(db, durst.id)).toHaveLength(1);
  });

  test("ein gebauter: seine Version wird die aktuelle, ohne eine weitere anzulegen", () => {
    const { agent, bot, durst, set } = seed();
    build(durst.id, bot, 2);
    setBuilt(db, agent, set.id, { number: 2 });
    build(durst.id, bot, 9);
    expect(getAsset(db, durst.id).currentVersion).toBe(3);

    const result = setFavorite(db, agent, set.id, 2);
    expect(result.createdVersionIds).toEqual([]);
    expect(result.set).toMatchObject({
      favorite: 2,
      pick: 2,
      target: { version: 2, currentVersion: 2 },
    });
    expect(getAsset(db, durst.id).currentVersion).toBe(2);
    expect(listVersions(db, durst.id).map((v) => v.number)).toEqual([1, 2, 3]);
  });
});

/** Set mit gebautem Favoriten #1 (v2 im Ziel). */
function seedWithFavorite(options: { n?: number; target?: boolean } = {}) {
  const seeded = seed(options);
  const { agent, bot, durst, set } = seeded;
  build(durst.id, bot, 1);
  setBuilt(db, agent, set.id, { number: 1 });
  setFavorite(db, agent, set.id, 1);
  return seeded;
}

describe("Entscheidungen", () => {
  test("Nehmen eines nicht gebauten #3: nur die Wahl, keine Version, die aktuelle bleibt; ein Thread bittet ums Bauen", () => {
    const { bot, durst, rainer, set } = seedWithFavorite();
    const before = db.select().from(schema.jobs).all().length;
    const result = decide(db, human(rainer), set.id, take(3));

    expect(result.createdVersionIds).toEqual([]);
    expect(db.select().from(schema.jobs).all()).toHaveLength(before);
    expect(result.set).toMatchObject({
      favorite: 1,
      pick: 3,
      target: { ref: "zwergen-idler/durst", version: null, currentVersion: 2 },
    });
    expect(result.set.decision).toMatchObject({
      kind: "picked",
      pick: { number: 3, ref: "zwergen-idler/durst", version: null },
      favorite: 1,
    });
    expect(listVersions(db, durst.id).map((v) => v.number)).toEqual([1, 2]);
    expect(getAsset(db, durst.id).currentVersion).toBe(2);
    expect(builtVersions(set.id)).toEqual([2, null, null, null]);
    expect(openThreads(set.id)).toEqual([
      {
        version: 3,
        body: "Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version.",
        author: "rainer",
      },
    ]);
    // Der Agent sieht die Bitte in seinem offenen Feedback, am Set.
    const group = openFeedback(db, { userId: bot.id }).items.find((g) => g.assetId === set.id);
    expect(group?.raw).toBe(true);
    expect(group?.threads.map((t) => [t.version, t.comments[0]?.body])).toEqual([
      [3, pickThreadBody(3, 1, true)],
    ]);
    expect(group?.decision?.pick).toEqual({
      number: 3,
      ref: "zwergen-idler/durst",
      projectSlug: "zwergen-idler",
      slug: "durst",
      version: null,
    });
  });

  test("ohne Favorit und ohne Ziel: Nehmen legt kein Ziel an; der Thread nennt keinen Favoriten, die Wahl kein Ziel", () => {
    const { project, rainer, set } = seed({ target: false });
    const assetsBefore = listAssets(db, { project: project.id }).items.length;
    const { set: after } = decideSet(db, { userId: null }, set.id, take(2));
    expect(after).toMatchObject({ favorite: null, pick: 2, target: null });
    expect(after.decision?.pick).toEqual({
      number: 2,
      ref: null,
      projectSlug: null,
      slug: null,
      version: null,
    });
    expect(listAssets(db, { project: project.id }).items).toHaveLength(assetsBefore);
    expect(openThreads(set.id)).toEqual([
      { version: 2, body: "Gewählt: #2. Bau daraus eine neue Version.", author: null },
    ]);
    // Passt auf einen anderen nicht gebauten: kein not_in_target, der Thread wechselt zur neuen Wahl.
    decideSet(db, human(rainer), set.id, pass(4));
    expect(getCandidateSet(db, set.id)).toMatchObject({ pick: 4, target: null });
    expect(openThreads(set.id)).toEqual([
      { version: 4, body: pickThreadBody(4, null, true), author: "rainer" },
    ]);
  });

  test("Passt auf die nicht gebaute Wahl: nur die Entscheidung, der offene Thread bleibt", () => {
    const { anna, rainer, set } = seedWithFavorite();
    decideSet(db, human(rainer), set.id, take(3));
    const [first] = listComments(db, set.id).items;
    const { set: after } = decideSet(db, human(anna), set.id, pass(3));
    expect(after.decision).toMatchObject({ kind: "picked", pick: { number: 3, version: null } });
    expect(listComments(db, set.id).items.map((c) => [c.id, c.state])).toEqual([
      [first?.id, "open"],
    ]);
  });

  test("Nehmen eines gebauten Kandidaten macht seine Version aktuell; zurück zum Favoriten erledigt den Thread", () => {
    const { agent, bot, durst, rainer, set } = seedWithFavorite();
    build(durst.id, bot, 2);
    setBuilt(db, agent, set.id, { number: 2 });
    // Der Agent hat inzwischen weiter am Ton gearbeitet.
    build(durst.id, bot, 9);
    decideSet(db, human(rainer), set.id, take(1));
    expect(getAsset(db, durst.id).currentVersion).toBe(2);
    expect(openThreads(set.id)).toEqual([]);

    const result = decideSet(db, human(rainer), set.id, take(2));
    expect(result.createdVersionIds).toEqual([]);
    expect(result.set.decision?.pick).toMatchObject({ number: 2, version: 3 });
    expect(getAsset(db, durst.id).currentVersion).toBe(3);
    expect(listVersions(db, durst.id)).toHaveLength(4);
    // Gebaut, aber nicht der Favorit: der Thread wie in jedem Set.
    expect(openThreads(set.id)).toEqual([
      { version: 2, body: pickThreadBody(2, 1), author: "rainer" },
    ]);
  });

  test("ein Favorit, dessen Version an einen anderen Kandidaten ging, gilt als nicht gebaut", () => {
    const { agent, rainer, set } = seedWithFavorite();
    setBuilt(db, agent, set.id, { number: 2 });
    decideSet(db, human(rainer), set.id, pass(1));
    expect(openThreads(set.id)).toEqual([
      { version: 1, body: "Gewählt: #1. Bau daraus eine neue Version.", author: "rainer" },
    ]);
  });

  test("nach dem Bauen erledigt der Agent den Thread; eine neue Wahl legt einen neuen an", () => {
    const { agent, bot, durst, rainer, set } = seedWithFavorite();
    decideSet(db, human(rainer), set.id, take(3));
    const [thread] = listComments(db, set.id).items;
    build(durst.id, bot, 3);
    setBuilt(db, agent, set.id, { number: 3 });
    expect(getComment(db, thread?.id as string).state).toBe("open");
    resolveComment(db, { userId: bot.id, mayModerate: false }, thread?.id as string);
    expect(openThreads(set.id)).toEqual([]);

    decideSet(db, human(rainer), set.id, take(4));
    expect(openThreads(set.id)).toEqual([
      { version: 4, body: pickThreadBody(4, 1, true), author: "rainer" },
    ]);
  });

  test("Keiner passt mit nicht gebauter Wahl verwirft die Version des Favoriten im Ziel", () => {
    const { durst, rainer, set } = seedWithFavorite();
    decideSet(db, human(rainer), set.id, take(3));
    const { set: after } = decideSet(db, human(rainer), set.id, { kind: "none", note: "zu hart" });
    expect(after.decision).toMatchObject({ kind: "none", pick: { number: 3, version: null } });
    expect(listVersions(db, durst.id).map((v) => [v.number, v.status])).toEqual([
      [1, "draft"],
      [2, "rejected"],
    ]);
    expect(openThreads(set.id)).toEqual([]);
    // Nehmen eines nicht gebauten gibt nichts frei und setzt nichts zurück.
    decideSet(db, human(rainer), set.id, take(4));
    expect(getAsset(db, durst.id).status).toBe("rejected");
  });

  test("Keiner passt ohne gebauten Favoriten: nur die Entscheidung", () => {
    const { durst, rainer, set } = seed();
    decideSet(db, human(rainer), set.id, take(2));
    decideSet(db, human(rainer), set.id, { kind: "none" });
    expect(listVersions(db, durst.id).map((v) => v.status)).toEqual(["draft"]);
  });
});

describe("Entscheidung picked und Freigabe in Rohmaterial-Sets (ADR 0025)", () => {
  /** Ein gebauter Kandidat #1 (Version 2 im Ziel). */
  function builtSeed() {
    const s = seed();
    build(s.durst.id, s.bot, 1);
    setBuilt(db, s.agent, s.set.id, { number: 1 });
    return s;
  }

  test("Passt ohne version: nichts wird freigegeben; eine verworfene Version wird wieder Entwurf", () => {
    const { durst, rainer, set } = builtSeed();
    decideSet(db, human(rainer), set.id, pass(1));
    expect(listVersions(db, durst.id).map((v) => v.status)).toEqual(["draft", "draft"]);
    setVersionStatus(db, human(rainer), durst.id, 2, { status: "rejected", reason: "nein" });
    decideSet(db, human(rainer), set.id, pass(1));
    expect(listVersions(db, durst.id).map((v) => v.status)).toEqual(["draft", "draft"]);
  });

  test("mit passender version: freigegeben, der Verlauf nennt den Menschen", () => {
    const { durst, rainer, set } = builtSeed();
    decideSet(db, human(rainer), set.id, { ...pass(1), version: 2 });
    expect(listVersions(db, durst.id).map((v) => v.status)).toEqual(["draft", "approved"]);
    expect(listStatusChanges(db, durst.id, { version: 2 })).toMatchObject([
      { from: "draft", to: "approved", actor: { handle: "rainer" } },
    ]);
  });

  test("der Agent hängt den Kandidaten nach dem Laden um: version_changed, weder Entscheidung noch Status ändern sich", () => {
    const { agent, bot, durst, rainer, set } = builtSeed();
    build(durst.id, bot, 2);
    setBuilt(db, agent, set.id, { number: 1, version: 3 });
    expect(() => decideSet(db, human(rainer), set.id, { ...pass(1), version: 2 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "version_changed" }),
    );
    expect(getCandidateSet(db, set.id).decision).toBeNull();
    expect(listVersions(db, durst.id).map((v) => v.status)).toEqual(["draft", "draft", "draft"]);
    expect(listStatusChanges(db, durst.id)).toEqual([]);
    // Mit der jetzigen Version geht es.
    decideSet(db, human(rainer), set.id, { ...pass(1), version: 3 });
    expect(listVersions(db, durst.id).map((v) => v.status)).toEqual(["draft", "draft", "approved"]);
  });

  test("version bei einer nicht gebauten Wahl: version_changed", () => {
    const { rainer, set } = seed();
    expect(() => decideSet(db, human(rainer), set.id, { ...take(2), version: 1 })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "version_changed" }),
    );
    expect(getCandidateSet(db, set.id).decision).toBeNull();
  });
});

describe("Audit-Log", () => {
  const audit: AuditContext = {
    auth: "token",
    actorId: null,
    tokenId: null,
    via: "direct",
    requestId: "req-307",
  };
  const rows = () =>
    db
      .select({ action: schema.auditEvents.action, details: schema.auditEvents.details })
      .from(schema.auditEvents)
      .orderBy(asc(schema.auditEvents.id))
      .all();

  test("set.built mit Nummer, Ziel und Version; set.decided einer nicht gebauten Wahl ohne versionNumber", () => {
    const { agent, bot, durst, rainer, set } = seed();
    const noTarget = createCandidateSet(db, { project: set.projectId, name: "Ohne", raw: true });
    addCandidates(db, noTarget.id, inputs(2, 80), bot.id);
    build(durst.id, bot, 1);
    const start = rows().length;

    setBuilt(db, { ...agent, audit }, set.id, { number: 1 });
    decideSet(db, { ...human(rainer), audit }, set.id, take(3));
    decideSet(db, { ...human(rainer), audit }, noTarget.id, pass(2));
    const target = { assetId: durst.id, ref: "zwergen-idler/durst" };
    expect(rows().slice(start)).toEqual([
      { action: "set.built", details: { number: 1, target, versionNumber: 2 } },
      {
        action: "set.decided",
        details: {
          kind: "picked",
          number: 3,
          reasons: [],
          makeCurrent: true,
          target: { ...target, isNew: false },
        },
      },
      {
        action: "set.decided",
        details: { kind: "picked", number: 2, reasons: [], makeCurrent: false },
      },
    ]);
  });
});
