import type { CandidateSetDetail } from "@kiste/api";
import i18n from "i18next";
import { expect, test } from "vitest";
import {
  adjacent,
  awaitsBuild,
  awaitsPreviews,
  awaitsThumbnails,
  candidateLabel,
  candidateState,
  canKeep,
  canTake,
  changeCandidateSearch,
  cursorIndex,
  fileName,
  keepName,
  parseCandidateSearch,
  type SetChoices,
  THUMBNAIL_POLLS,
  tileSizeOf,
} from "@/lib/candidates";
import "./i18n";
import { candidateSetQuery, candidateSetsQuery, pollForPreviews, pollForThumbnails } from "./api";
import { candidate } from "./test-utils";

const SET = "set";
const NUMBERS = [1, 2, 3, 4, 5].map((n) => candidate(SET, n));
const KEPT = {
  versionId: "v",
  assetId: "a",
  ref: "p/a",
  version: 1,
  by: null,
  at: "2026-10-19T12:00:00.000Z",
};
const NONE: SetChoices = {
  favorite: null,
  pick: null,
  decision: null,
  target: null,
  raw: false,
};
/** Ein Ziel, in dem die Wahl als Version `version` liegt; `currentVersion` ist seine aktuelle. */
const target = (version: number | null, currentVersion: number | null) => ({
  id: "a",
  ref: "p/a",
  name: "A",
  version,
  currentVersion,
  url: "https://kiste.example/p/p/a/a",
});
/** Eine Entscheidung eines Menschen über die Wahl `number`. */
const decided = (kind: "picked" | "none", number: number, favorite: number | null = null) => ({
  kind,
  pick: { number, ref: "p/a", version: null, url: null },
  favorite,
  reasons: [],
  note: "",
  by: null,
  at: "2026-01-01T00:00:00.000Z",
});

test("Adresse: Kandidat und Kachelgröße; Ungültiges und das alte `?mark=` fallen weg, jeder Schlüssel steht im Ergebnis", () => {
  expect(parseCandidateSearch({ mark: "favorite", c: 12, size: "l" })).toEqual({
    c: 12,
    size: "l",
  });
  // Alle Schlüssel stehen da, auch ohne Wert: Nur so überschreibt der Router einen ungültigen Rohwert.
  expect(Object.keys(parseCandidateSearch({})).sort()).toEqual(["c", "size"]);
  // Die mittlere Größe ist der Standard und steht nicht in der Adresse.
  expect(parseCandidateSearch({ size: "m" }).size).toBeUndefined();
  expect(parseCandidateSearch({ size: "xl" }).size).toBeUndefined();
  for (const bad of [0, -1, 1.5, "abc", "", null, Number.NaN, 2 ** 60]) {
    expect(parseCandidateSearch({ c: bad }).c, String(bad)).toBeUndefined();
  }
  // Der Router liest `?c=5` als Zahl, ein anderer Weg liefert Text.
  expect(parseCandidateSearch({ c: "5" }).c).toBe(5);
});

test("Änderungen an der Adresse: ungültige und leere Werte entfernen den Wert", () => {
  const current = parseCandidateSearch({ c: 3, size: "l" });
  expect(changeCandidateSearch(current, { c: 4 })).toEqual({ c: 4, size: "l" });
  expect(changeCandidateSearch(current, { c: undefined }).c).toBeUndefined();
  expect(changeCandidateSearch(current, { size: "bogus" }).size).toBeUndefined();
  expect(changeCandidateSearch(current, { size: "s" }).size).toBe("s");
  expect(tileSizeOf({})).toBe("m");
  expect(tileSizeOf({ size: "s" })).toBe("s");
});

test("der Cursor des Rasters: seine Kachel, sonst die nächste danach, sonst die letzte; ohne Cursor die erste", () => {
  const list = [2, 4, 6].map((n) => candidate(SET, n));
  expect(cursorIndex(list, undefined)).toBe(0);
  expect(cursorIndex(list, 4)).toBe(1);
  expect(cursorIndex(list, 3)).toBe(1);
  expect(cursorIndex(list, 1)).toBe(0);
  expect(cursorIndex(list, 99)).toBe(2);
  expect(cursorIndex([], 3)).toBe(-1);
  expect(cursorIndex([], undefined)).toBe(-1);
});

test("Nachbarn nach Nummer, auch von einem Kandidaten, der nicht in der Liste steht", () => {
  const list = [2, 4, 6].map((n) => candidate(SET, n));
  expect(adjacent(list, 4, 1)?.number).toBe(6);
  expect(adjacent(list, 4, -1)?.number).toBe(2);
  expect(adjacent(list, 6, 1)).toBeUndefined();
  expect(adjacent(list, 2, -1)).toBeUndefined();
  expect(adjacent(list, 5, 1)?.number).toBe(6);
  expect(adjacent(list, 5, -1)?.number).toBe(4);
  expect(adjacent([], 1, 1)).toBeUndefined();
});

test("Favorit, Wahl, Gewählt, Verworfen, Behalten: was die Kachel trägt und was Nehmen und Behalten dürfen (ADR 0020, ADR 0021)", () => {
  const [one, two, three] = NUMBERS as [
    (typeof NUMBERS)[number],
    (typeof NUMBERS)[number],
    (typeof NUMBERS)[number],
  ];
  const kept = { ...three, promoted: KEPT };
  const set: SetChoices = {
    favorite: 1,
    pick: 2,
    decision: null,
    target: target(2, 2),
    raw: false,
  };
  // Ohne Favorit und Wahl trägt keine Kachel etwas, und alles geht.
  expect(candidateState(NONE, one)).toEqual({
    favorite: false,
    isPick: false,
    picked: false,
    rejected: false,
    current: false,
    unbuilt: false,
    kept: false,
    keeping: false,
  });
  expect([canTake(candidateState(NONE, one)), canKeep(candidateState(NONE, one))]).toEqual([
    true,
    true,
  ]);
  // Der verdrängte Favorit (#1): Nehmen und Behalten gehen beide.
  const displaced = candidateState(set, one);
  expect(displaced).toMatchObject({ favorite: true, isPick: false, picked: false });
  expect([canTake(displaced), canKeep(displaced)]).toEqual([true, true]);
  // Die Wahl (#2), ihre Version ist die aktuelle des Ziels: weder Nehmen noch Behalten. „Gewählt“ heißt sie erst nach
  // einer Entscheidung eines Menschen.
  const pick = candidateState(set, two);
  expect(pick).toMatchObject({ isPick: true, picked: false, rejected: false, current: true });
  expect([canTake(pick), canKeep(pick)]).toEqual([false, false]);
  const picked = candidateState({ ...set, decision: decided("picked", 2, 1) }, two);
  expect(picked).toMatchObject({ isPick: true, picked: true, rejected: false, current: true });
  expect([canTake(picked), canKeep(picked)]).toEqual([false, false]);
  // Nach der Entscheidung ist der verdrängte Favorit weder Wahl noch gewählt.
  expect(candidateState({ ...set, decision: decided("picked", 2, 1) }, one)).toMatchObject({
    favorite: true,
    isPick: false,
    picked: false,
  });
  // Behalten (#3): Nehmen geht, Behalten nicht mehr; ebenso, solange „+ Behalten“ wartet.
  expect([canTake(candidateState(set, kept)), canKeep(candidateState(set, kept))]).toEqual([
    true,
    false,
  ]);
  const keeping = candidateState(set, three, new Set([3]));
  expect(keeping).toMatchObject({ kept: false, keeping: true });
  expect(canKeep(keeping)).toBe(false);
  // Sobald der Server es behalten hat, ist es nicht mehr „wird behalten“.
  expect(candidateState(set, kept, new Set([3]))).toMatchObject({ kept: true, keeping: false });
  // Nach „Keiner passt“ ist die Wahl verworfen, nicht gewählt.
  expect(candidateState({ ...set, decision: decided("none", 2, 1) }, two)).toMatchObject({
    isPick: true,
    picked: false,
    rejected: true,
  });
});

test("Nehmen an der Wahl, wenn ihre Version nicht mehr die aktuelle des Ziels ist (ADR 0021)", () => {
  const two = candidate(SET, 2);
  const one = candidate(SET, 1);
  const set = (version: number | null, currentVersion: number | null): SetChoices => ({
    favorite: 2,
    pick: 2,
    decision: null,
    target: target(version, currentVersion),
    raw: false,
  });
  const take = (choices: SetChoices) => canTake(candidateState(choices, two));
  // Die Version der Wahl ist die aktuelle: kein Nehmen.
  expect(take(set(3, 3))).toBe(false);
  // Ein späterer Upload des Agenten (v4) oder ein anderer Lauf hat sie verdrängt: Nehmen holt sie zurück.
  expect(candidateState(set(3, 4), two)).toMatchObject({ isPick: true, current: false });
  expect(take(set(3, 4))).toBe(true);
  // Die Wahl liegt noch nicht als Version im Ziel: Nehmen macht sie dazu.
  expect(take(set(null, 4))).toBe(true);
  // Ohne sichtbares Ziel (es liegt in einem anderen Projekt) bleibt es bei der Wahl ohne Nehmen.
  expect(take({ ...set(3, 3), target: null })).toBe(false);
  // Auch verworfen: Ist ihre Version noch die aktuelle, gibt es Passt, aber kein Nehmen.
  const none = {
    kind: "none" as const,
    pick: null,
    favorite: 2,
    reasons: [],
    note: "",
    by: null,
    at: "2026-01-01T00:00:00.000Z",
  };
  expect(take({ ...set(3, 3), decision: none })).toBe(false);
  expect(take({ ...set(3, 4), decision: none })).toBe(true);
  // An jedem anderen Kandidaten geht Nehmen wie bisher; `current` gilt nur für die Wahl.
  expect(candidateState(set(3, 3), one)).toMatchObject({ isPick: false, current: false });
  expect(canTake(candidateState(set(3, 3), one))).toBe(true);
  // Behalten bleibt an der Wahl gesperrt, auch wenn sie verdrängt ist.
  expect(canKeep(candidateState(set(3, 4), two))).toBe(false);
});

test("Rohmaterial-Set: Nehmen an jedem Kandidaten, aber nicht an einer nicht gebauten Wahl; gebaute wie überall (ADR 0021)", () => {
  /** Kandidat `n`, aus dem der Agent Version `version` des Ziels gebaut hat (`set_built`). */
  const built = (n: number, version: number) =>
    candidate(SET, n, {
      targetVersion: { version, url: `https://kiste.example/p/p/a/a?v=${version}` },
    });
  const one = built(1, 1);
  const two = candidate(SET, 2);
  const three = candidate(SET, 3);
  /** Gebauter Favorit #1 (v1, die aktuelle Version des Ziels); `pick` mit ihrer Version im Ziel `version`. */
  const raw = (pick: number, version: number | null): SetChoices => ({
    favorite: 1,
    pick,
    decision: null,
    target: target(version, 1),
    raw: true,
  });
  // Der gebaute Favorit ist die Wahl, seine Version die aktuelle: kein Nehmen, wie in jedem Set.
  const favorite = candidateState(raw(1, 1), one);
  expect(favorite).toMatchObject({ isPick: true, current: true, unbuilt: false });
  expect(canTake(favorite)).toBe(false);
  // Ein nicht gebauter Kandidat lässt sich nehmen (der Agent baut ihn dann) und behalten.
  const open = candidateState(raw(1, 1), two);
  expect(open).toMatchObject({ isPick: false, unbuilt: true });
  expect([canTake(open), canKeep(open)]).toEqual([true, true]);
  // Ein Mensch hat #2 genommen, gebaut ist er noch nicht: An der Wahl gibt es kein Nehmen, obwohl ihre Version nicht die
  // aktuelle ist; sie hat keine.
  const taken = candidateState(raw(2, null), two);
  expect(taken).toMatchObject({ isPick: true, current: false, unbuilt: true });
  expect(canTake(taken)).toBe(false);
  // Ebenso ohne Ziel (der Agent hat noch nichts gebaut).
  expect(canTake(candidateState({ ...raw(2, null), target: null }, two))).toBe(false);
  // Der gebaute, verdrängte Favorit lässt sich wieder nehmen, ein anderer nicht gebauter auch.
  expect(canTake(candidateState(raw(2, null), one))).toBe(true);
  expect(canTake(candidateState(raw(2, null), three))).toBe(true);
  // Eine gebaute Wahl, deren Version nicht mehr die aktuelle ist: Nehmen holt sie zurück.
  const pushedAside = candidateState(raw(3, 2), built(3, 2));
  expect(pushedAside).toMatchObject({ isPick: true, current: false, unbuilt: false });
  expect(canTake(pushedAside)).toBe(true);
  // In einem normalen Set heißt eine fehlende Version im Ziel nicht „nicht gebaut“.
  expect(candidateState({ ...raw(2, null), raw: false }, two)).toMatchObject({ unbuilt: false });
  expect(canTake(candidateState({ ...raw(2, null), raw: false }, two))).toBe(true);
});

test("eine nicht gebaute Wahl wartet auf den Agenten: nur nach `picked` in einem Rohmaterial-Set, solange sie keine Version hat", () => {
  const decision = (
    kind: "picked" | "none",
    version: number | null,
    ref: string | null = "p/a",
  ) => ({
    kind,
    pick: { number: 2, ref, version, url: version === null ? null : "https://kiste.example/x" },
    favorite: 1,
    reasons: [],
    note: "",
    by: null,
    at: "2026-01-01T00:00:00.000Z",
  });
  expect(awaitsBuild({ raw: true, decision: decision("picked", null) })).toBe(true);
  // Auch ohne Ziel: Der Agent hat noch nichts gebaut.
  expect(awaitsBuild({ raw: true, decision: decision("picked", null, null) })).toBe(true);
  expect(awaitsBuild({ raw: true, decision: decision("picked", 3) })).toBe(false);
  // „Keiner passt“ wartet auf keinen Bau.
  expect(awaitsBuild({ raw: true, decision: decision("none", null) })).toBe(false);
  expect(awaitsBuild({ raw: false, decision: decision("picked", null) })).toBe(false);
  expect(awaitsBuild({ raw: true, decision: null })).toBe(false);
  // Ohne `pick` (das Ziel ist verborgen) weiß die Ansicht es nicht.
  expect(awaitsBuild({ raw: true, decision: { ...decision("picked", null), pick: null } })).toBe(
    false,
  );
});

test("+ Behalten heißt das neue Asset nach der Hauptdatei ohne Endung", () => {
  const withFile = (path: string) =>
    candidate(SET, 7, {
      files: [{ path, sha256: "0".repeat(64), role: "main", size: 1, mime: "image/png" }],
    });
  expect(keepName(withFile("wing_run_3.png"))).toBe("wing_run_3");
  expect(keepName(withFile("renders/hull.v2.glb"))).toBe("hull.v2");
  expect(keepName(withFile("README"))).toBe("README");
  expect(keepName(withFile(".png"))).toBe("#7");
  expect(fileName(withFile("renders/hull.v2.glb"))).toBe("hull.v2.glb");
});

test("Thumbnails werden nur für Bild-Kandidaten erwartet", () => {
  const withThumb = candidate(SET, 1);
  const waiting = candidate(SET, 2, { thumbnailSha256: null });
  const model = candidate(SET, 3, {
    thumbnailSha256: null,
    files: [
      { path: "a.glb", sha256: "0".repeat(64), role: "main", size: 1, mime: "model/gltf-binary" },
    ],
  });
  expect(awaitsThumbnails([withThumb])).toBe(false);
  expect(awaitsThumbnails([withThumb, waiting])).toBe(true);
  // Ein Modell bekommt nie ein Thumbnail: Darauf wartet niemand.
  expect(awaitsThumbnails([withThumb, model])).toBe(false);
  expect(awaitsThumbnails([])).toBe(false);
});

function detail(): CandidateSetDetail {
  return {
    id: SET,
    ref: "p/set",
    projectId: "id-p",
    projectSlug: "p",
    slug: "set",
    name: "Set",
    description: "",
    kind: "candidate_set",
    type: "image",
    typeAuto: true,
    tags: [],
    status: null,
    currentVersion: 5,
    openComments: 0,
    usage: { state: "never", versions: [], modified: false },
    deletedAt: null,
    deletionSuggestion: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    url: "http://localhost:3000/p/p/sets/set",
    provenance: {},
    counts: { total: 5, kept: 0 },
    creator: null,
    previewSha256s: [],
    previewPending: false,
    derivedFrom: [],
    favorite: null,
    pick: null,
    target: null,
    decision: null,
    raw: false,
    candidates: NUMBERS,
  };
}

test("die Liste der Sets fragt nach, solange der Server die Vorschau als unfertig meldet, höchstens 40-mal", () => {
  const set = (total: number, previews: number, previewPending: boolean) => ({
    ...detail(),
    counts: { total, kept: 0 },
    previewSha256s: Array.from({ length: previews }, (_, i) => String(i).repeat(64)),
    previewPending,
  });
  // Es zählt allein, was der Server meldet, nicht wie viele Bilder schon da sind: Vier spätere Kandidaten können fertig
  // sein, während die ersten noch rechnen; ein Set mit 3D-Modellen bekommt nie alle Bilder und wartet trotzdem nicht.
  expect(awaitsPreviews([set(41, 4, true)])).toBe(true);
  expect(awaitsPreviews([set(41, 0, false), set(2, 1, false)])).toBe(false);
  expect(awaitsPreviews([set(0, 0, false), set(3, 1, true)])).toBe(true);
  expect(awaitsPreviews([])).toBe(false);

  const page = (items: ReturnType<typeof set>[]) => ({
    pages: [{ items: items.slice(0, 1) }, { items: items.slice(1) }],
  });
  const state = (data: ReturnType<typeof page> | undefined, dataUpdateCount: number) => ({
    state: { data, dataUpdateCount },
  });
  // Auch Sets auf einer späteren Seite zählen.
  expect(pollForPreviews(state(page([set(2, 2, false), set(3, 1, true)]), 1))).toBe(3000);
  expect(pollForPreviews(state(page([set(2, 2, false), set(3, 1, false)]), 1))).toBe(false);
  expect(pollForPreviews(state(undefined, 0))).toBe(false);
  // Hängen Jobs (der Worker steht), ist nach 40 Anfragen Schluss.
  expect(pollForPreviews(state(page([set(2, 0, true)]), THUMBNAIL_POLLS))).toBe(false);
  expect(candidateSetsQuery("p").refetchInterval).toBe(pollForPreviews);
});

test("der Name einer Kachel nennt Nummer und Marken; „Gewählt“ erst nach einer Entscheidung (ADR 0021)", async () => {
  const t = i18n.getFixedT("en");
  const seven = candidate(SET, 7);
  // Ohne Entscheidung ist die Wahl der Favorit des Agenten, und mehr sagt die Kachel nicht.
  const undecided: SetChoices = { favorite: 7, pick: 7, decision: null, target: null, raw: false };
  expect(candidateLabel(t, seven, candidateState(undecided, seven))).toBe(
    "Candidate 7, Agent's favorite",
  );
  expect(candidateLabel(i18n.getFixedT("de"), seven, candidateState(undecided, seven))).toBe(
    "Kandidat 7, Favorit des Agenten",
  );
  // Ein Mensch hat #7 statt des Favoriten #12 gewählt.
  const set: SetChoices = { ...undecided, favorite: 12, decision: decided("picked", 7, 12) };
  expect(candidateLabel(t, candidate(SET, 3), candidateState(set, candidate(SET, 3)))).toBe(
    "Candidate 3",
  );
  const twelve = candidate(SET, 12, { promoted: KEPT });
  expect(candidateLabel(t, twelve, candidateState(set, twelve))).toBe(
    "Candidate 12, Agent's favorite, Kept",
  );
  expect(candidateLabel(t, seven, candidateState(set, seven))).toBe("Candidate 7, Picked");
  expect(
    candidateLabel(i18n.getFixedT("de"), seven, candidateState({ ...set, favorite: 7 }, seven)),
  ).toBe("Kandidat 7, Favorit des Agenten, Gewählt");
  expect(
    candidateLabel(t, seven, candidateState({ ...set, decision: decided("none", 7, 12) }, seven)),
  ).toBe("Candidate 7, Rejected");
  const four = candidate(SET, 4);
  expect(candidateLabel(t, four, candidateState(set, four, new Set([4])))).toBe(
    "Candidate 4, Keeping …",
  );
});

test("die Abfrage der Kandidaten fragt in Abständen nach Thumbnails, solange welche fehlen", () => {
  const waiting = { ...detail(), candidates: [candidate(SET, 1, { thumbnailSha256: null })] };
  const done = { ...detail(), candidates: [candidate(SET, 1)] };
  const state = (data: CandidateSetDetail | undefined, dataUpdateCount: number) => ({
    state: { data, dataUpdateCount },
  });
  expect(pollForThumbnails(state(waiting, 1))).toBe(3000);
  expect(pollForThumbnails(state(done, 1))).toBe(false);
  expect(pollForThumbnails(state(undefined, 0))).toBe(false);
  // Nach 40 Anfragen gibt sie auf (ein Bild, das nie ein Thumbnail bekommt, soll nicht ewig nachfragen).
  expect(pollForThumbnails(state(waiting, THUMBNAIL_POLLS))).toBe(false);
  expect(candidateSetQuery(SET).refetchInterval).toBe(pollForThumbnails);
});
