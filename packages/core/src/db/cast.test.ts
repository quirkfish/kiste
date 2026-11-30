// Besetzung eines Projekts (ADR 0025, Abschnitte 1 und 2, #346): Zustände, Rangfolge, „neu seit dem letzten Durchgang“,
// „im Spiel“, Läufe, Sortierung und Blättern.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addHuman, addMember } from "../../test/humans.ts";
import {
  addCandidates,
  type Cast,
  type CastFilter,
  cast,
  castCounts,
  createAgent,
  createAsset,
  createCandidateSet,
  createComment,
  createProject,
  createVersion,
  type Db,
  decideSet,
  moveAsset,
  openDb,
  registerBlob,
  removeConsumer,
  setAssetArchived,
  setBuilt,
  setFavorite,
  setNeeded,
  setProjectSeen,
  setVersionStatus,
  suggestDeletion,
  syncUsage,
  trashAsset,
  trashCast,
  updateAsset,
} from "./index.ts";

let db: Db;
/** Die Uhr läuft nur, wenn ein Test sie stellt: `at(ms)`. */
const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);
const at = (ms: number) => vi.setSystemTime(new Date(T0 + ms));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-cast-")), "data"));
});
afterEach(() => {
  vi.useRealTimers();
});

const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];

/** Projekt Space Boys mit dem Agenten `comfy-bot` und den Menschen Rainer (Betrachter der Besetzung) und Anna. */
function seed() {
  const project = createProject(db, { name: "Space Boys" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const rainer = addHuman(db, "rainer");
  const anna = addHuman(db, "anna");
  addMember(db, project.id, rainer, "editor");
  addMember(db, project.id, anna, "editor");
  return { project, bot, rainer, anna };
}

/** Asset mit `versions` Versionen des Agenten (bzw. von `createdBy`). */
function asset(project: string, name: string, createdBy?: string, versions = 1) {
  const created = createAsset(db, { project, name });
  for (let i = 0; i < versions; i++) createVersion(db, { assetId: created.id, files, createdBy });
  return created;
}

const view = (userId: string, project: string, filter: Partial<CastFilter> = {}) =>
  cast(db, { userId, project, ...filter });
/** Kurzform: je Eintrag Slug und Zustand. */
const states = (result: Cast) => result.items.map((e) => [e.slug, e.state]);

describe("Zustände", () => {
  test("ohne Durchgang ist alles nicht Beurteilte neu; beurteilt sind `approved`, `rejected` und offene Wurzelthreads eines Menschen an der aktuellen Version", () => {
    const { project, bot, rainer, anna } = seed();
    const neu = asset(project.id, "Neu", bot.id);
    at(1000);
    const frei = asset(project.id, "Frei", bot.id);
    setVersionStatus(db, { userId: rainer.id }, frei.id, 1, { status: "approved" });
    const weg = asset(project.id, "Weg", bot.id);
    setVersionStatus(db, { userId: rainer.id }, weg.id, 1, { status: "rejected" });
    // Ein Mensch (nicht der Betrachter) hat einen offenen Wurzelthread an der aktuellen Version: Der Agent ist dran.
    const kommentiert = asset(project.id, "Kommentiert", bot.id);
    createComment(db, anna.actor, { assetId: kommentiert.id, body: "heller" });
    // Ein Thread des Agenten, ein erledigter und einer an einer älteren Version beurteilen nichts.
    const agentThread = asset(project.id, "Agent-Thread", bot.id);
    createComment(
      db,
      { userId: bot.id, mayModerate: false },
      {
        assetId: agentThread.id,
        body: "Frage",
      },
    );
    const alt = asset(project.id, "Alt", bot.id);
    createComment(db, anna.actor, { assetId: alt.id, body: "heller" });
    createVersion(db, { assetId: alt.id, files, createdBy: bot.id });
    // „In Prüfung“ macht keinen Unterschied.
    const pruefung = asset(project.id, "Pruefung", bot.id);
    setVersionStatus(db, { userId: bot.id }, pruefung.id, 1, { status: "review" });
    void neu;

    const result = view(rainer.id, project.id);
    expect(Object.fromEntries(states(result))).toEqual({
      neu: "new",
      frei: "never",
      weg: "never",
      kommentiert: "never",
      "agent-thread": "new",
      alt: "new",
      pruefung: "new",
    });
    expect(result.counts).toEqual({
      waiting: 0,
      new: 4,
      in_game: 0,
      needed: 0,
      left_game: 0,
      never: 3,
    });
    expect(result.seenAt).toBeNull();
    expect(result.syncedAt).toBeNull();
    // 1 ms vor der Abfrage: Eine Version aus derselben Millisekunde gilt nach „Alles gesehen“ nicht als gesehen.
    expect(result.asOf).toEqual(new Date(T0 + 999));
  });

  test("Rangfolge: ein Asset mit Erwähnung und neuer Version ist `waiting`, nicht `new`", () => {
    const { project, bot, rainer, anna } = seed();
    const anker = asset(project.id, "Anker", bot.id);
    createComment(db, anna.actor, { assetId: anker.id, body: "@rainer sieh dir das an" });
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
    at(1000);
    asset(project.id, "Kabine", bot.id);

    const result = view(rainer.id, project.id);
    expect(result.items.map((e) => [e.slug, e.state, e.reasons])).toEqual([
      ["anker", "waiting", ["mentioned"]],
      ["kabine", "new", []],
    ]);
    expect(result.counts).toMatchObject({ waiting: 1, new: 1 });
    // Der Eintrag im Eingang ist das Asset selbst; was nicht wartet, hat keinen.
    expect(result.items.map((e) => e.waitingRef)).toEqual([`${project.slug}/anker`, null]);
    // Für Anna wartet nichts: Für sie ist Anker nur neu.
    expect(states(view(anna.id, project.id))).toEqual([
      ["kabine", "new"],
      ["anker", "new"],
    ]);
  });

  test("ein wartendes Set mit Ziel macht das Ziel `waiting`; ein Set ohne Ziel mit `candidates` ist ein eigener Eintrag, andere Sets nie", () => {
    const { project, bot, rainer } = seed();
    const anker = asset(project.id, "Anker", bot.id);
    const lauf = createCandidateSet(db, {
      project: project.id,
      name: "Anker-Lauf",
      target: anker.id,
    });
    addCandidates(db, lauf.id, [{ files }, { files }], bot.id);
    at(1000);
    const frei = createCandidateSet(db, { project: project.id, name: "Freier Lauf" });
    addCandidates(db, frei.id, [{ files }], bot.id);
    at(2000);
    // Mit Favorit wartet ein Set auf niemanden und hat keinen Eintrag; die Wahl landet in einem neuen Ziel.
    const fav = createCandidateSet(db, { project: project.id, name: "Favorit-Lauf" });
    addCandidates(db, fav.id, [{ files }], bot.id);
    setFavorite(db, { userId: bot.id }, fav.id, 1);

    const result = view(rainer.id, project.id);
    expect(result.items.map((e) => [e.kind, e.slug, e.state, e.reasons])).toEqual([
      ["candidate_set", "freier-lauf", "waiting", ["candidates"]],
      ["asset", "anker", "waiting", ["candidates"]],
      ["asset", "favorit-lauf-2", "new", []],
    ]);
    // Der Eintrag im Eingang ist das Set (beim Ziel der Lauf, der es warten lässt), nicht das Asset.
    expect(result.items.map((e) => e.waitingRef)).toEqual([
      `${project.slug}/freier-lauf`,
      `${project.slug}/anker-lauf`,
      null,
    ]);
    const set = result.items[0];
    expect(set).toMatchObject({ currentVersion: null, status: null, runs: 0, currentRun: null });
    expect(set?.usage).toEqual({
      state: "never",
      version: null,
      path: null,
      morePaths: 0,
      until: null,
      consumer: null,
      consumers: 0,
    });
    // Ohne Handlungsrecht wartet `candidates` nicht: Anker ist dann neu, die Sets fehlen.
    expect(states(view(rainer.id, project.id, { actionableProjectIds: [] }))).toEqual([
      ["favorit-lauf-2", "new"],
      ["anker", "new"],
    ]);
  });

  test("ein Asset ohne Version ist nicht `new`: Es gibt nichts zu beurteilen (ADR 0025, Nachtrag)", () => {
    const { project, bot, rainer } = seed();
    createAsset(db, { project: project.id, name: "Leer" });
    asset(project.id, "Voll", bot.id);
    expect(Object.fromEntries(states(view(rainer.id, project.id)))).toEqual({
      leer: "never",
      voll: "new",
    });
    expect(castCounts(db, { userId: rainer.id })[0]?.counts.new).toBe(1);
  });

  test("eine ungebaute Wahl eines Menschen nach der aktuellen Version macht das Ziel nicht `new`; gebaut oder überholt schon (ADR 0025, Nachtrag)", () => {
    const { project, bot, rainer } = seed();
    const ziel = asset(project.id, "Ziel", bot.id);
    const set = createCandidateSet(db, {
      project: project.id,
      name: "Ziel, Aufnahmen",
      raw: true,
      target: ziel.id,
    });
    addCandidates(
      db,
      set.id,
      [1, 2].map((i) => {
        const sha256 = String(i).repeat(64);
        registerBlob(db, { sha256, size: 1, mime: "image/png" });
        return { files: [{ path: `take_${i}.png`, sha256, role: "main" as const }] };
      }),
      bot.id,
    );
    // v1 ist #1 gebaut und der Favorit; so wartet das Set nicht auf eine Wahl.
    setBuilt(db, { userId: bot.id }, set.id, { number: 1, version: 1 });
    setFavorite(db, { userId: bot.id }, set.id, 1);
    expect(states(view(rainer.id, project.id))).toEqual([["ziel", "new"]]);

    const takeTwo = () =>
      decideSet(db, { userId: rainer.id }, set.id, {
        kind: "picked",
        number: 2,
        makeCurrent: true,
      });
    at(1000);
    takeTwo();
    // Der Agent ist dran: Er baut #2.
    expect(states(view(rainer.id, project.id))).toEqual([["ziel", "never"]]);
    expect(castCounts(db, { userId: rainer.id })[0]?.counts.new).toBe(0);

    // Lädt er eine Version hoch, ist die Wahl älter als die aktuelle Version: wieder neu.
    at(2000);
    createVersion(db, { assetId: ziel.id, files, createdBy: bot.id });
    expect(states(view(rainer.id, project.id))).toEqual([["ziel", "new"]]);

    // Eine neue Wahl danach gilt wieder; ordnet der Agent dann #2 eine Version zu, ist die Wahl gebaut und die Version
    // zu beurteilen.
    at(3000);
    takeTwo();
    expect(states(view(rainer.id, project.id))).toEqual([["ziel", "never"]]);
    setBuilt(db, { userId: bot.id }, set.id, { number: 2, version: 2 });
    expect(states(view(rainer.id, project.id))).toEqual([["ziel", "new"]]);
  });

  test("archivierte Assets und Assets im Papierkorb fehlen", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Anker", bot.id);
    const archiviert = asset(project.id, "Archiviert", bot.id);
    setAssetArchived(db, archiviert.id, true);
    const geloescht = asset(project.id, "Geloescht", bot.id);
    trashAsset(db, geloescht.id, rainer.id);
    expect(states(view(rainer.id, project.id))).toEqual([["anker", "new"]]);
  });
});

describe("Im Spiel", () => {
  test("Projekt ohne Abgleich: `syncedAt` null, alles `never`; mit Abgleich und leerer Liste ist `syncedAt` gesetzt", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Anker", bot.id);
    asset(project.id, "Kabine", bot.id);
    at(1000);
    setProjectSeen(db, rainer.id, project.id, new Date(T0 + 1000));
    const before = view(rainer.id, project.id);
    expect(before.syncedAt).toBeNull();
    expect(before.items.map((e) => [e.state, e.usage.state])).toEqual([
      ["never", "never"],
      ["never", "never"],
    ]);
    at(2000);
    syncUsage(db, project.slug, []);
    expect(view(rainer.id, project.id).syncedAt).toEqual(new Date(T0 + 2000));
  });

  test("Zustand, Pfad, weitere Pfade und `until`: offen zuerst eine Zeile, die zurückliegt, dann der alphabetisch erste Pfad, nicht mehr im Spiel die zuletzt geschlossene Zeile", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Anker", bot.id, 2);
    asset(project.id, "Kabine", bot.id);
    asset(project.id, "Boje", bot.id);
    asset(project.id, "Mast", bot.id, 2);
    const anker = [
      { asset: "anker", version: 2, path: "sfx/z.ogg" },
      { asset: "anker", version: 2, path: "sfx/b.ogg" },
      { asset: "anker", version: 1, path: "sfx/m.ogg" },
    ];
    at(1000);
    syncUsage(db, project.slug, [
      ...anker,
      { asset: "kabine", version: 1, path: "img/kabine.png" },
      { asset: "mast", version: 1, path: "a/frueh.png" },
    ]);
    // Mast wechselt auf Version 2 unter zwei Pfaden; beide fallen später zugleich heraus.
    at(1500);
    syncUsage(db, project.slug, [
      ...anker,
      { asset: "kabine", version: 1, path: "img/kabine.png" },
      { asset: "mast", version: 2, path: "z/spaet.png" },
      { asset: "mast", version: 2, path: "m/spaet.png" },
    ]);
    at(2000);
    syncUsage(db, project.slug, anker);
    at(3000);
    setProjectSeen(db, rainer.id, project.id, new Date(T0 + 3000));

    const result = view(rainer.id, project.id);
    const bySlug = Object.fromEntries(result.items.map((e) => [e.slug, e]));
    expect(bySlug.anker?.state).toBe("in_game");
    // Gezeigt ist die Zeile, die zurückliegt (v1), nicht der alphabetisch erste Pfad der aktuellen Version (#379).
    expect(bySlug.anker?.usage).toEqual({
      state: "in_game",
      version: 1,
      path: "sfx/m.ogg",
      morePaths: 2,
      until: null,
      consumer: "default",
      consumers: 1,
    });
    expect(bySlug.kabine?.state).toBe("left_game");
    expect(bySlug.kabine?.usage).toEqual({
      state: "left_game",
      version: 1,
      path: "img/kabine.png",
      morePaths: 0,
      until: new Date(T0 + 2000),
      consumer: "default",
      consumers: 0,
    });
    // Nicht die früher geschlossene Zeile von Version 1; bei gleicher Zeit der alphabetisch erste Pfad.
    expect(bySlug.mast?.usage).toEqual({
      state: "left_game",
      version: 2,
      path: "m/spaet.png",
      morePaths: 0,
      until: new Date(T0 + 2000),
      consumer: "default",
      consumers: 0,
    });
    expect(bySlug.boje?.usage).toEqual({
      state: "never",
      version: null,
      path: null,
      morePaths: 0,
      until: null,
      consumer: null,
      consumers: 0,
    });
    expect(bySlug.boje?.state).toBe("never");
    expect(result.counts).toEqual({
      waiting: 0,
      new: 0,
      in_game: 1,
      needed: 0,
      left_game: 2,
      never: 1,
    });
  });

  test("benennt `syncUsage` einen Pfad derselben Version um, wird das Asset dadurch nicht neu; eine andere Version im Spiel schon", () => {
    const { project, bot, rainer } = seed();
    const anker = asset(project.id, "Anker", bot.id, 2);
    at(1000);
    syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "sfx/anker.ogg" }]);
    // Erstes Benutzen der Version im Spiel ist eine Änderung (nach dem Anlegen der aktuellen Version).
    expect(view(rainer.id, project.id).items[0]?.changedAt).toEqual(new Date(T0 + 1000));
    at(2000);
    setProjectSeen(db, rainer.id, project.id, new Date(T0 + 2000));
    at(3000);
    syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "sfx/neu/anker.ogg" }]);
    const renamed = view(rainer.id, project.id).items[0];
    expect(renamed?.state).toBe("in_game");
    expect(renamed?.changedAt).toEqual(new Date(T0 + 1000));
    expect(renamed?.usage.path).toBe("sfx/neu/anker.ogg");

    at(4000);
    syncUsage(db, project.slug, [{ asset: "anker", version: 2, path: "sfx/neu/anker.ogg" }]);
    const switched = view(rainer.id, project.id).items[0];
    expect(switched?.state).toBe("new");
    expect(switched?.changedAt).toEqual(new Date(T0 + 4000));
    void anker;
  });

  test("mehrere Verbraucher (ADR 0026): gezeigt die erste offene Zeile nach Verbraucher und Pfad, `morePaths` über alle", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Anker", bot.id, 2);
    asset(project.id, "Kabine", bot.id);
    at(1000);
    syncUsage(db, project.slug, [{ asset: "anker", version: 2, path: "a/anker.ogg" }], {
      consumer: "zebra",
    });
    syncUsage(
      db,
      project.slug,
      [
        { asset: "anker", version: 1, path: "z/anker.ogg" },
        { asset: "anker", version: 1, path: "m/anker.ogg" },
        { asset: "kabine", version: 1, path: "k.png" },
      ],
      { consumer: "kritzel" },
    );
    syncUsage(
      db,
      project.slug,
      [
        { asset: "anker", version: 2, path: "a/anker.ogg" },
        { asset: "kabine", version: 1, path: "a.png" },
      ],
      { consumer: "zebra" },
    );
    at(2000);
    // Kabine fällt bei `kritzel` heraus, bei `zebra` später: gezeigt wird die zuletzt geschlossene Zeile.
    syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "z/anker.ogg" }], {
      consumer: "kritzel",
    });
    at(3000);
    syncUsage(db, project.slug, [{ asset: "anker", version: 2, path: "a/anker.ogg" }], {
      consumer: "zebra",
    });
    at(4000);
    setProjectSeen(db, rainer.id, project.id, new Date(T0 + 4000));

    const bySlug = Object.fromEntries(view(rainer.id, project.id).items.map((e) => [e.slug, e]));
    expect(bySlug.anker?.usage).toEqual({
      state: "in_game",
      version: 1,
      path: "z/anker.ogg",
      morePaths: 1,
      until: null,
      consumer: "kritzel",
      consumers: 2,
    });
    expect(bySlug.kabine?.usage).toEqual({
      state: "left_game",
      version: 1,
      path: "a.png",
      morePaths: 0,
      until: new Date(T0 + 3000),
      consumer: "zebra",
      consumers: 0,
    });
    // Zwei Versionen im Spiel bei zwei Verbrauchern: „Bisher“ ist die andere als die aktuelle.
    expect(bySlug.anker?.compareVersion).toBe(1);
  });

  test("ein Verbraucher, der zurückliegt, ist die gezeigte Zeile, gleich wie die Verbraucher heißen (#379)", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Anker", bot.id, 3);
    asset(project.id, "Boje", bot.id, 3);
    at(1000);
    // Anker: `alpha` auf der aktuellen v3, `beta` auf v2; Boje mit vertauschten Namen.
    syncUsage(
      db,
      project.slug,
      [
        { asset: "anker", version: 3, path: "a.ogg" },
        { asset: "boje", version: 2, path: "b.ogg" },
      ],
      { consumer: "alpha" },
    );
    syncUsage(
      db,
      project.slug,
      [
        { asset: "anker", version: 2, path: "a.ogg" },
        { asset: "boje", version: 3, path: "b.ogg" },
      ],
      { consumer: "beta" },
    );
    const bySlug = Object.fromEntries(view(rainer.id, project.id).items.map((e) => [e.slug, e]));
    expect(bySlug.anker?.usage).toMatchObject({ version: 2, consumer: "beta", morePaths: 1 });
    expect(bySlug.boje?.usage).toMatchObject({ version: 2, consumer: "alpha", morePaths: 1 });
    expect(bySlug.anker?.compareVersion).toBe(2);
  });

  test("`consumers`: die Verbraucher mit offener Zeile, `default` mitgezählt; nicht mehr im Spiel und nie 0 (#379)", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Anker", bot.id);
    asset(project.id, "Kabine", bot.id);
    asset(project.id, "Boje", bot.id);
    asset(project.id, "Mast", bot.id);
    at(1000);
    syncUsage(db, project.slug, [
      { asset: "anker", version: 1, path: "sfx/boom.wav" },
      { asset: "kabine", version: 1, path: "k.png" },
      { asset: "mast", version: 1, path: "m1.png" },
      { asset: "mast", version: 1, path: "m2.png" },
    ]);
    syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "audio/boom.wav" }], {
      consumer: "mond-spiel",
    });
    at(2000);
    syncUsage(db, project.slug, [
      { asset: "anker", version: 1, path: "sfx/boom.wav" },
      { asset: "mast", version: 1, path: "m1.png" },
      { asset: "mast", version: 1, path: "m2.png" },
    ]);
    const bySlug = Object.fromEntries(view(rainer.id, project.id).items.map((e) => [e.slug, e]));
    // `default` sortiert vor `mond-spiel`: Gezeigt ist die Zeile von `default`, gezählt sind beide.
    expect(bySlug.anker?.usage).toMatchObject({
      consumer: "default",
      path: "sfx/boom.wav",
      morePaths: 1,
      consumers: 2,
    });
    // Zwei Pfade eines Verbrauchers sind ein Verbraucher.
    expect(bySlug.mast?.usage).toMatchObject({ morePaths: 1, consumers: 1 });
    expect(bySlug.kabine?.usage).toMatchObject({ state: "left_game", consumers: 0 });
    expect(bySlug.boje?.usage).toMatchObject({ state: "never", consumers: 0 });
  });

  test("Umbenennen oder Abmelden, gefolgt von einem Sync, macht nichts neu (#379)", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Anker", bot.id);
    asset(project.id, "Kabine", bot.id);
    at(1000);
    const list = [
      { asset: "anker", version: 1, path: "a.ogg" },
      { asset: "kabine", version: 1, path: "k.png" },
    ];
    syncUsage(db, project.slug, list);
    at(2000);
    setProjectSeen(db, rainer.id, project.id, new Date(T0 + 2000));
    // Umbenennen, wie `kiste init --name` es tut: erst unter dem neuen Namen melden, dann den alten abmelden.
    at(3000);
    syncUsage(db, project.slug, list, { consumer: "kritzel" });
    removeConsumer(db, project.slug, "default");
    expect(states(view(rainer.id, project.id))).toEqual([
      ["kabine", "in_game"],
      ["anker", "in_game"],
    ]);
    // Abmelden aus den Einstellungen, danach meldet das Repo wieder.
    at(4000);
    removeConsumer(db, project.slug, "kritzel");
    at(5000);
    syncUsage(db, project.slug, list, { consumer: "kritzel" });
    const after = view(rainer.id, project.id);
    expect(states(after)).toEqual([
      ["kabine", "in_game"],
      ["anker", "in_game"],
    ]);
    expect(after.items.map((e) => e.changedAt)).toEqual([new Date(T0 + 1000), new Date(T0 + 1000)]);
  });

  test("`changedAt` mit mehreren Versionen im Spiel: der späteste erste Einsatz, aber nie vor dem Anlegen der aktuellen Version", () => {
    const { project, bot, rainer } = seed();
    const anker = asset(project.id, "Anker", bot.id, 2);
    at(1000);
    syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "a.ogg" }]);
    at(2000);
    syncUsage(db, project.slug, [
      { asset: "anker", version: 1, path: "a.ogg" },
      { asset: "anker", version: 2, path: "b.ogg" },
    ]);
    expect(view(rainer.id, project.id).items[0]?.changedAt).toEqual(new Date(T0 + 2000));
    at(3000);
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id });
    expect(view(rainer.id, project.id).items[0]?.changedAt).toEqual(new Date(T0 + 3000));
  });
});

describe("Bisher (`compareVersion`)", () => {
  test("die Version im Spiel, sonst die zuletzt geschlossene andere, sonst die nächstkleinere vorhandene, sonst null", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Eins", bot.id, 1);
    asset(project.id, "Drei", bot.id, 3);
    asset(project.id, "Spiel", bot.id, 3);
    asset(project.id, "Frueher", bot.id, 3);
    at(1000);
    syncUsage(db, project.slug, [
      { asset: "spiel", version: 2, path: "spiel.png" },
      { asset: "frueher", version: 1, path: "frueher.png" },
    ]);
    at(2000);
    syncUsage(db, project.slug, [
      { asset: "spiel", version: 2, path: "spiel.png" },
      { asset: "frueher", version: 3, path: "frueher.png" },
    ]);
    // Eine Lücke in den Nummern: „Drei“ ohne Version 2 vergleicht mit 1.
    db.$client
      .prepare(
        "UPDATE versions SET number = 0 WHERE number = 2 AND asset_id = (SELECT id FROM assets WHERE slug = 'drei')",
      )
      .run();
    const compare = Object.fromEntries(
      view(rainer.id, project.id).items.map((e) => [e.slug, [e.currentVersion, e.compareVersion]]),
    );
    expect(compare).toEqual({
      eins: [1, null],
      drei: [3, 1],
      spiel: [3, 2],
      frueher: [3, 1],
    });
  });
});

describe("Läufe und Notiz", () => {
  test("aktuelle Version ohne Lauf: `currentRun` null, `runs` zählt trotzdem, `note` ist die Notiz der Version", () => {
    const { project, bot, rainer } = seed();
    const anker = asset(project.id, "Anker", bot.id);
    const lauf = createCandidateSet(db, {
      project: project.id,
      name: "Anker-Lauf",
      description: "Explosion lauter",
      target: anker.id,
    });
    addCandidates(db, lauf.id, [{ files }, { files }], bot.id);
    setFavorite(db, { userId: bot.id }, lauf.id, 2);
    // Ein leerer Lauf und ein archivierter zählen nicht.
    createCandidateSet(db, { project: project.id, name: "Leer", target: anker.id });
    const alt = createCandidateSet(db, { project: project.id, name: "Alt", target: anker.id });
    addCandidates(db, alt.id, [{ files }], bot.id);
    setAssetArchived(db, alt.id, true);

    const withRun = view(rainer.id, project.id).items[0];
    expect(withRun?.runs).toBe(1);
    expect(withRun?.currentRun).toEqual({
      id: lauf.id,
      ref: "space-boys/anker-lauf",
      name: "Anker-Lauf",
      candidates: 2,
      favorite: 2,
      pick: 2,
      decision: null,
      raw: false,
      note: "Explosion lauter",
    });
    expect(withRun?.note).toBe("Explosion lauter");

    // Der Agent lädt danach selbst eine Version hoch: kein Lauf der aktuellen Version mehr.
    createVersion(db, { assetId: anker.id, files, createdBy: bot.id, note: "selbst gebaut" });
    const without = view(rainer.id, project.id).items[0];
    expect(without?.runs).toBe(1);
    expect(without?.currentRun).toBeNull();
    expect(without?.note).toBe("selbst gebaut");
  });

  test("ein Lauf ohne Beschreibung verdeckt die Notiz der Version nicht", () => {
    const { project, bot, rainer } = seed();
    const anker = asset(project.id, "Anker", bot.id);
    const lauf = createCandidateSet(db, {
      project: project.id,
      name: "Anker-Lauf",
      target: anker.id,
    });
    addCandidates(
      db,
      lauf.id,
      [
        { files, note: "heller" },
        { files, note: "dunkler" },
      ],
      bot.id,
    );
    setFavorite(db, { userId: bot.id }, lauf.id, 2);
    const entry = view(rainer.id, project.id).items[0];
    expect(entry?.currentRun?.note).toBe("");
    expect(entry?.note).toBe("dunkler");
  });

  test("Inhalt eines Eintrags: Ref, Typ, Status, Ersteller und Löschvorschlag", () => {
    const { project, bot, rainer } = seed();
    const anker = asset(project.id, "Anker", bot.id);
    suggestDeletion(db, anker.id, { reason: "doppelt", by: bot.id });
    const entry = view(rainer.id, project.id).items[0];
    expect(entry).toMatchObject({
      kind: "asset",
      assetId: anker.id,
      ref: "space-boys/anker",
      slug: "anker",
      name: "Anker",
      type: "image",
      currentVersion: 1,
      status: "draft",
      thumbnailSha256: null,
      creator: { id: bot.id, handle: "comfy-bot" },
      reasons: [],
      deletionSuggested: true,
    });
  });
});

describe("Durchgang (`setProjectSeen`)", () => {
  test("geht nie rückwärts und nie in die Zukunft; danach ist nichts mehr neu, was sich bis `until` geändert hat", () => {
    const { project, bot, rainer, anna } = seed();
    asset(project.id, "Anker", bot.id);
    at(1000);
    asset(project.id, "Kabine", bot.id);
    at(2000);
    const asOf = view(rainer.id, project.id).asOf;
    asset(project.id, "Gleich", bot.id); // in derselben Millisekunde wie die Abfrage, nach ihr
    at(3000);
    asset(project.id, "Boje", bot.id); // nach dem Laden der Liste

    expect(setProjectSeen(db, rainer.id, project.slug, asOf)).toEqual(new Date(T0 + 1999));
    const after = view(rainer.id, project.id);
    expect(after.seenAt).toEqual(new Date(T0 + 1999));
    expect(states(after)).toEqual([
      ["boje", "new"],
      ["gleich", "new"],
      ["kabine", "never"],
      ["anker", "never"],
    ]);
    // Rückwärts ändert nichts.
    expect(setProjectSeen(db, rainer.id, project.id, new Date(T0 + 500))).toEqual(
      new Date(T0 + 1999),
    );
    // In die Zukunft wird auf jetzt gekappt.
    at(4000);
    expect(setProjectSeen(db, rainer.id, project.id, new Date(T0 + 60_000))).toEqual(
      new Date(T0 + 4000),
    );
    expect(view(rainer.id, project.id).counts.new).toBe(0);
    // Die Marke gilt je Mensch: Für Anna ist alles neu.
    expect(view(anna.id, project.id).counts.new).toBe(4);
    // Ein unbekanntes Projekt gibt es nicht.
    expect(() => setProjectSeen(db, rainer.id, "gibt-es-nicht", new Date())).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });
});

describe("Sortierung und Blättern", () => {
  test("ohne `state` nach Rang, in `new` Assets im Spiel zuerst, sonst jüngste Änderung zuerst; blättert über alle Einträge", () => {
    const { project, bot, rainer, anna } = seed();
    asset(project.id, "Alt-Im-Spiel", bot.id); // 0
    at(1000);
    asset(project.id, "Nie", bot.id);
    at(2000);
    asset(project.id, "Gesehen", bot.id);
    at(3000);
    setProjectSeen(db, rainer.id, project.id, new Date(T0 + 3000));
    at(4000);
    asset(project.id, "Neu-A", bot.id);
    at(5000);
    asset(project.id, "Neu-B", bot.id);
    at(6000);
    const neuImSpiel = asset(project.id, "Neu-Im-Spiel", bot.id);
    at(7000);
    syncUsage(db, project.slug, [
      { asset: "alt-im-spiel", version: 1, path: "a.png" },
      { asset: "neu-im-spiel", version: 1, path: "b.png" },
    ]);
    // `changedAt` von Alt-im-Spiel ist jetzt 7000 (erstes Benutzen), also neu; Neu-im-Spiel ebenso.
    at(8000);
    const wartet = asset(project.id, "Wartet", bot.id);
    createComment(db, anna.actor, { assetId: wartet.id, body: "@rainer schau" });
    void neuImSpiel;

    const all = view(rainer.id, project.id);
    expect(states(all)).toEqual([
      ["wartet", "waiting"],
      ["neu-im-spiel", "new"],
      ["alt-im-spiel", "new"],
      ["neu-b", "new"],
      ["neu-a", "new"],
      ["gesehen", "never"],
      ["nie", "never"],
    ]);
    // Seitenweise dieselbe Reihenfolge.
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = view(rainer.id, project.id, { limit: 3, cursor });
      seen.push(...page.items.map((e) => e.slug));
      expect(page.counts).toEqual(all.counts);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(all.items.map((e) => e.slug));

    // Mit `state` nur dieser, Zähler bleiben die aller Zustände.
    const onlyNew = view(rainer.id, project.id, { state: "new", limit: 2 });
    expect(onlyNew.items.map((e) => e.slug)).toEqual(["neu-im-spiel", "alt-im-spiel"]);
    expect(onlyNew.counts).toEqual(all.counts);
    const next = view(rainer.id, project.id, {
      state: "new",
      cursor: onlyNew.nextCursor ?? undefined,
    });
    expect(next.items.map((e) => e.slug)).toEqual(["neu-b", "neu-a"]);
    expect(next.nextCursor).toBeNull();
  });

  test("gleiches `changedAt` über eine Seitengrenze: kein Eintrag fehlt, keiner kommt doppelt", () => {
    const { project, bot, rainer } = seed();
    // Die Uhr steht: Alle fünf haben dieselbe Zeit, die ID entscheidet.
    for (const name of ["A", "B", "C", "D", "E"]) asset(project.id, name, bot.id);
    const all = view(rainer.id, project.id);
    expect(new Set(all.items.map((e) => e.changedAt.getTime())).size).toBe(1);
    for (const state of [undefined, "new" as const]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = view(rainer.id, project.id, { state, limit: 2, cursor });
        seen.push(...page.items.map((e) => e.assetId));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(seen).toEqual(all.items.map((e) => e.assetId));
      expect(new Set(seen).size).toBe(5);
    }
  });

  test("`type` filtert Liste und Zähler; ein ungültiger Cursor ist `invalid`", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Bild", bot.id);
    const ton = asset(project.id, "Ton", bot.id);
    updateAsset(db, ton.id, { type: "audio" });
    const audio = view(rainer.id, project.id, { type: "audio" });
    expect(states(audio)).toEqual([["ton", "new"]]);
    expect(audio.counts.new).toBe(1);
    expect(() => view(rainer.id, project.id, { cursor: "kaputt" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
  });
});

describe("Sichtbarkeit und Zähler je Projekt", () => {
  const NONE = { waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 };

  test("ein Projekt außerhalb der Reichweite ist `not_found`; `castCounts` nennt nur sichtbare aktive Projekte, nach Name", () => {
    const { project, bot, rainer, anna } = seed();
    asset(project.id, "Anker", bot.id);
    const anker = asset(project.id, "Kabine", bot.id);
    createComment(db, anna.actor, { assetId: anker.id, body: "@rainer schau" });
    const other = createProject(db, { name: "Kritzel" });
    asset(other.id, "Stift", bot.id);
    const archived = createProject(db, { name: "Alt" });
    asset(archived.id, "Weg", bot.id);
    db.$client.prepare("UPDATE projects SET archived_at = 1 WHERE id = ?").run(archived.id);

    expect(() => view(rainer.id, other.id, { projectIds: [project.id] })).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    // Kabine wartet und zählt darum nicht als neu; ohne Abgleich gibt es kein Spiel.
    expect(castCounts(db, { userId: rainer.id })).toEqual([
      { projectId: other.id, projectSlug: "kritzel", counts: { ...NONE, new: 1 }, syncedAt: null },
      {
        projectId: project.id,
        projectSlug: "space-boys",
        counts: { ...NONE, waiting: 1, new: 1 },
        syncedAt: null,
      },
    ]);
    expect(castCounts(db, { userId: rainer.id, projectIds: [project.id] })).toEqual([
      {
        projectId: project.id,
        projectSlug: "space-boys",
        counts: { ...NONE, waiting: 1, new: 1 },
        syncedAt: null,
      },
    ]);
    expect(castCounts(db, { userId: rainer.id, projectIds: [] })).toEqual([]);
    at(1000);
    setProjectSeen(db, rainer.id, other.id, new Date(T0 + 1000));
    expect(castCounts(db, { userId: rainer.id }).map((c) => c.counts.new)).toEqual([0, 1]);
  });

  /**
   * Die Wand des Starts (ADR 0029) mit allem, was die Zahlen ändert: Space Boys hat für Rainer jeden Zustand (dazu ein
   * archiviertes Asset, eines im Papierkorb und beurteilte), Kritzel hat keinen Abgleich, Leer keine Assets und einen
   * leeren Abgleich, Alt ist archiviert.
   */
  function seedWall() {
    const { project, bot, rainer, anna } = seed();
    const kritzel = createProject(db, { name: "Kritzel" });
    const leer = createProject(db, { name: "Leer" });
    const alt = createProject(db, { name: "Alt" });
    for (const other of [kritzel, leer]) {
      addMember(db, other.id, rainer, "editor");
      addMember(db, other.id, anna, "editor");
    }

    asset(project.id, "Anker", bot.id); // im Spiel
    asset(project.id, "Boje", bot.id); // nicht mehr im Spiel
    const fracht = asset(project.id, "Fracht", bot.id);
    setVersionStatus(db, { userId: rainer.id }, fracht.id, 1, { status: "approved" });
    const deck = asset(project.id, "Deck", bot.id);
    setVersionStatus(db, { userId: rainer.id }, deck.id, 1, { status: "rejected" });
    const hort = asset(project.id, "Hort", bot.id);
    createComment(db, anna.actor, { assetId: hort.id, body: "heller" }); // beurteilt durch einen Thread
    setNeeded(db, asset(project.id, "Elster", bot.id).id, { purpose: "itch", by: null });
    const kabine = asset(project.id, "Kabine", bot.id);
    createComment(db, anna.actor, { assetId: kabine.id, body: "@rainer schau" }); // wartet auf Rainer
    const lauf = createCandidateSet(db, { project: project.id, name: "Freier Lauf" });
    addCandidates(db, lauf.id, [{ files }], bot.id); // ein Set ohne Ziel wartet auf eine Wahl
    setAssetArchived(db, asset(project.id, "Archiviert", bot.id).id, true);
    trashAsset(db, asset(project.id, "Geloescht", bot.id).id, rainer.id);

    asset(kritzel.id, "Stift", bot.id);
    const pinsel = asset(kritzel.id, "Pinsel", bot.id);
    setVersionStatus(db, { userId: rainer.id }, pinsel.id, 1, { status: "approved" });
    const farbe = asset(kritzel.id, "Farbe", bot.id);
    setVersionStatus(db, { userId: rainer.id }, farbe.id, 1, { status: "approved" });
    setNeeded(db, farbe.id, { purpose: "website", by: null });

    asset(alt.id, "Weg", bot.id);
    db.$client.prepare("UPDATE projects SET archived_at = 1 WHERE id = ?").run(alt.id);

    at(1000);
    syncUsage(db, project.slug, [
      { asset: "anker", version: 1, path: "anker.png" },
      { asset: "boje", version: 1, path: "boje.png" },
    ]);
    at(2000);
    syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "anker.png" }]);
    syncUsage(db, leer.slug, []);
    at(3000);
    // Der Durchgang ist persönlich: Rainer in Space Boys, Anna in Kritzel.
    setProjectSeen(db, rainer.id, project.id, new Date(T0 + 3000));
    setProjectSeen(db, anna.id, kritzel.id, new Date(T0 + 3000));
    at(4000);
    asset(project.id, "Neu 1", bot.id);
    asset(project.id, "Neu 2", bot.id);
    return { project, kritzel, leer, alt, bot, rainer, anna };
  }

  test("`castCounts` zählt je Projekt dasselbe wie `cast(…).counts`: jeder Zustand, ohne Papierkorb und Archiv, für jeden Benutzer", () => {
    const { project, kritzel, rainer, anna } = seedWall();

    const forRainer = castCounts(db, { userId: rainer.id });
    // Nach Name; das archivierte Projekt Alt fehlt.
    expect(forRainer.map((c) => [c.projectSlug, c.counts])).toEqual([
      ["kritzel", { waiting: 0, new: 1, in_game: 0, needed: 1, left_game: 0, never: 1 }],
      ["leer", NONE],
      ["space-boys", { waiting: 2, new: 2, in_game: 1, needed: 1, left_game: 1, never: 3 }],
    ]);
    for (const user of [rainer, anna]) {
      const entries = castCounts(db, { userId: user.id });
      expect(entries).toHaveLength(3);
      for (const entry of entries) {
        const single = view(user.id, entry.projectId);
        expect(entry.counts, `${user.handle} in ${entry.projectSlug}`).toEqual(single.counts);
        expect(entry.syncedAt, `${user.handle} in ${entry.projectSlug}`).toEqual(single.syncedAt);
      }
    }
    // Die Zahlen sind die des Betrachters: Anna hat in Kritzel den Durchgang gemacht, Rainer in Space Boys.
    const newOf = (entries: ReturnType<typeof castCounts>, projectId: string) =>
      entries.find((c) => c.projectId === projectId)?.counts.new;
    const forAnna = castCounts(db, { userId: anna.id });
    expect(newOf(forRainer, kritzel.id)).toBe(1);
    expect(newOf(forAnna, kritzel.id)).toBe(0);
    expect(newOf(forRainer, project.id)).toBe(2);
    expect(newOf(forAnna, project.id)).toBeGreaterThan(2);
    // Jeder Eintrag der Besetzung zählt in genau einem Zustand.
    for (const entry of forRainer) {
      const all = view(rainer.id, entry.projectId, { limit: 200 });
      expect(Object.values(entry.counts).reduce((a, b) => a + b, 0)).toBe(all.items.length);
    }
  });

  test("mit Reichweite und ohne Handlungsrecht rechnet `castCounts` wie `cast`: das Set ohne Ziel wartet dann nicht", () => {
    const { project, kritzel, rainer } = seedWall();
    const scope = { projectIds: [project.id, kritzel.id], actionableProjectIds: [] };

    const entries = castCounts(db, { userId: rainer.id, ...scope });
    expect(entries.map((c) => c.projectSlug)).toEqual(["kritzel", "space-boys"]);
    for (const entry of entries) {
      expect(entry.counts, entry.projectSlug).toEqual(
        view(rainer.id, entry.projectId, scope).counts,
      );
    }
    // Die Erwähnung wartet weiter, nur `candidates` fehlt.
    expect(entries.find((c) => c.projectId === project.id)?.counts.waiting).toBe(1);
  });

  test("ein Set in einem anderen Projekt als sein Ziel lässt weder das Ziel noch das Projekt des Sets warten, in einer Rechnung für alle wie je Projekt", () => {
    const { project, bot, rainer } = seed();
    const other = createProject(db, { name: "Andere" });
    const ziel = asset(project.id, "Ziel", bot.id);
    const lauf = createCandidateSet(db, {
      project: project.id,
      name: "Ziel-Lauf",
      target: ziel.id,
    });
    addCandidates(db, lauf.id, [{ files }, { files }], bot.id);
    const anker = asset(project.id, "Anker", bot.id);
    const second = createCandidateSet(db, {
      project: project.id,
      name: "Anker-Lauf",
      target: anker.id,
    });
    addCandidates(db, second.id, [{ files }], bot.id);
    // Beide Ziele warten auf ihre Läufe.
    expect(castCounts(db, { userId: rainer.id }).map((c) => c.counts.waiting)).toEqual([0, 2]);

    // Das Set wandert weg von seinem Ziel, bzw. das Ziel weg von seinem Set: Im Projekt des Ziels wartet nichts mehr, im
    // anderen Projekt kennt das Set sein Ziel nicht.
    moveAsset(db, lauf.id, other.id);
    moveAsset(db, anker.id, other.id);
    const entries = castCounts(db, { userId: rainer.id });
    expect(entries.map((c) => [c.projectSlug, c.counts])).toEqual([
      ["andere", { ...NONE, new: 1 }],
      ["space-boys", { ...NONE, new: 1 }],
    ]);
    for (const entry of entries) {
      expect(entry.counts, entry.projectSlug).toEqual(view(rainer.id, entry.projectId).counts);
    }
  });

  test("`syncedAt` ist der letzte Abgleich des Projekts: ohne `null`, auch ein leerer zählt; er gehört dem Projekt, nicht dem Betrachter", () => {
    const { project, kritzel, rainer, anna } = seedWall();
    const syncedAt = (userId: string) =>
      Object.fromEntries(castCounts(db, { userId }).map((c) => [c.projectSlug, c.syncedAt]));
    const expected = {
      kritzel: null,
      leer: new Date(T0 + 2000),
      "space-boys": new Date(T0 + 2000),
    };
    expect(syncedAt(rainer.id)).toEqual(expected);
    expect(syncedAt(anna.id)).toEqual(expected);

    // Ein neuer Abgleich ändert nur das Projekt, das ihn meldet.
    at(5000);
    syncUsage(db, kritzel.slug, []);
    expect(syncedAt(rainer.id)).toEqual({ ...expected, kritzel: new Date(T0 + 5000) });
    expect(view(rainer.id, kritzel.id).syncedAt).toEqual(new Date(T0 + 5000));
    expect(view(rainer.id, project.id).syncedAt).toEqual(new Date(T0 + 2000));
  });
});

describe("Aufräumen je Zustand (ADR 0027)", () => {
  test("legt genau ab, was der Zustand zeigt: nie Neues, nie im Spiel; mit den Läufen; ohne Abgleich `not_synced`", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Held", bot.id);
    asset(project.id, "Alt", bot.id);
    asset(project.id, "Skizze", bot.id);
    const lauf = createCandidateSet(db, { project: project.id, name: "Skizze, Lauf" });
    expect(() =>
      trashCast(db, { userId: rainer.id, project: project.slug, state: "never", by: rainer.id }),
    ).toThrowError(expect.objectContaining({ code: "conflict", reason: "not_synced" }));

    syncUsage(db, project.slug, [
      { asset: "held", version: 1, path: "held.png" },
      { asset: "alt", version: 1, path: "alt.png" },
    ]);
    syncUsage(db, project.slug, [{ asset: "held", version: 1, path: "held.png" }]);
    at(1000);
    setProjectSeen(db, rainer.id, project.id, new Date(T0 + 1000));
    at(2000);
    asset(project.id, "Boom", bot.id);

    expect(
      trashCast(db, {
        userId: rainer.id,
        project: project.slug,
        state: "left_game",
        by: rainer.id,
      }),
    ).toEqual({
      trashed: 1,
    });
    expect(
      trashCast(db, { userId: rainer.id, project: project.slug, state: "never", by: rainer.id }),
    ).toEqual({
      trashed: 1,
    });
    expect(states(view(rainer.id, project.slug)).sort()).toEqual([
      ["boom", "new"],
      ["held", "in_game"],
    ]);
    // Ein Lauf ohne Ziel ist kein Eintrag „nie im Spiel“ und bleibt.
    expect(
      db.query.assets.findFirst({ where: (a, { eq }) => eq(a.id, lauf.id) }).sync()?.deletedAt,
    ).toBeNull();
  });

  test("`type` beschränkt wie auf der Seite", () => {
    const { project, bot, rainer } = seed();
    asset(project.id, "Bild", bot.id);
    createAsset(db, { project: project.id, name: "Notiz", type: "text" });
    syncUsage(db, project.slug, []);
    setProjectSeen(db, rainer.id, project.id, new Date(T0 + 1));
    const done = trashCast(db, {
      userId: rainer.id,
      project: project.slug,
      state: "never",
      type: "text",
      by: rainer.id,
    });
    expect(done).toEqual({ trashed: 1 });
    expect(states(view(rainer.id, project.slug))).toEqual([["bild", "never"]]);
  });
});

describe("Gebraucht (ADR 0028)", () => {
  test("markiert und nicht im Spiel ist `needed`, auch ohne Abgleich; im Spiel und neu gehen vor; das Aufräumen trifft es nicht", () => {
    const { project, bot, rainer } = seed();
    const held = asset(project.id, "Held", bot.id);
    const banner = asset(project.id, "Banner", bot.id);
    asset(project.id, "Alt", bot.id);
    setNeeded(db, held.id, { purpose: "website", by: null });
    setNeeded(db, banner.id, { purpose: "itch", by: null });
    // Ohne Durchgang ist alles neu, auch das Markierte.
    expect(states(view(rainer.id, project.slug)).map(([, state]) => state)).toEqual([
      "new",
      "new",
      "new",
    ]);
    setProjectSeen(db, rainer.id, project.id, new Date(T0 + 1));
    expect(states(view(rainer.id, project.slug)).sort()).toEqual([
      ["alt", "never"],
      ["banner", "needed"],
      ["held", "needed"],
    ]);
    syncUsage(db, project.slug, [{ asset: "held", version: 1, path: "held.png" }]);
    const result = view(rainer.id, project.slug);
    expect(states(result)).toEqual([
      ["held", "in_game"],
      ["banner", "needed"],
      ["alt", "never"],
    ]);
    expect(result.items.find((e) => e.slug === "banner")?.neededFor).toBe("itch");
    expect(
      trashCast(db, { userId: rainer.id, project: project.slug, state: "never", by: rainer.id }),
    ).toEqual({
      trashed: 1,
    });
    expect(states(view(rainer.id, project.slug)).map(([slug]) => slug)).toEqual(["held", "banner"]);
  });
});
