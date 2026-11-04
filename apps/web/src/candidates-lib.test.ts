import type { CandidateSetDetail } from "@kiste/api";
import i18n from "i18next";
import { expect, test } from "vitest";
import {
  adjacent,
  applyMarks,
  awaitsPreviews,
  awaitsThumbnails,
  candidateLabel,
  changeCandidateSearch,
  countMarks,
  cursorIndex,
  filterByMark,
  isPromotable,
  parseCandidateSearch,
  THUMBNAIL_POLLS,
  tileSizeOf,
  toggledMark,
  withCandidates,
} from "@/lib/candidates";
import "./i18n";
import { candidateSetQuery, candidateSetsQuery, pollForPreviews, pollForThumbnails } from "./api";
import { candidate } from "./test-utils";

const SET = "set";
const NUMBERS = [1, 2, 3, 4, 5].map((n) => candidate(SET, n));

test("Adresse: Filter, Kandidat und Kachelgröße; Ungültiges fällt weg, jeder Schlüssel steht im Ergebnis", () => {
  expect(parseCandidateSearch({ mark: "favorite", c: 12, size: "l" })).toEqual({
    mark: "favorite",
    c: 12,
    size: "l",
  });
  // Alle Schlüssel stehen da, auch ohne Wert: Nur so überschreibt der Router einen ungültigen Rohwert.
  expect(Object.keys(parseCandidateSearch({})).sort()).toEqual(["c", "mark", "size"]);
  // Die mittlere Größe ist der Standard und steht nicht in der Adresse.
  expect(parseCandidateSearch({ size: "m" }).size).toBeUndefined();
  expect(parseCandidateSearch({ size: "xl" }).size).toBeUndefined();
  expect(parseCandidateSearch({ mark: "all" }).mark).toBeUndefined();
  expect(parseCandidateSearch({ mark: "none" }).mark).toBe("none");
  for (const bad of [0, -1, 1.5, "abc", "", null, Number.NaN, 2 ** 60]) {
    expect(parseCandidateSearch({ c: bad }).c, String(bad)).toBeUndefined();
  }
  // Der Router liest `?c=5` als Zahl, ein anderer Weg liefert Text.
  expect(parseCandidateSearch({ c: "5" }).c).toBe(5);
});

test("Änderungen an der Adresse: ungültige und leere Werte entfernen den Wert", () => {
  const current = parseCandidateSearch({ mark: "rejected", c: 3 });
  expect(changeCandidateSearch(current, { c: 4 })).toEqual({
    mark: "rejected",
    c: 4,
    size: undefined,
  });
  expect(changeCandidateSearch(current, { c: undefined }).c).toBeUndefined();
  expect(changeCandidateSearch(current, { mark: "bogus" }).mark).toBeUndefined();
  expect(changeCandidateSearch(current, { size: "s" }).size).toBe("s");
  expect(tileSizeOf({})).toBe("m");
  expect(tileSizeOf({ size: "s" })).toBe("s");
});

test("Zähler und Filter rechnen mit den geladenen Kandidaten", () => {
  const list = [
    candidate(SET, 1, { mark: "favorite" }),
    candidate(SET, 2, { mark: "rejected" }),
    candidate(SET, 3),
    candidate(SET, 4, {
      mark: "favorite",
      promoted: {
        versionId: "v",
        assetId: "a",
        ref: "p/a",
        version: 1,
        by: null,
        at: "2026-10-19T12:00:00.000Z",
      },
    }),
  ];
  expect(countMarks(list)).toEqual({ none: 1, favorite: 2, rejected: 1, total: 4, promoted: 1 });
  expect(countMarks([])).toEqual({ none: 0, favorite: 0, rejected: 0, total: 0, promoted: 0 });
  expect(filterByMark(list).map((c) => c.number)).toEqual([1, 2, 3, 4]);
  expect(filterByMark(list, "favorite").map((c) => c.number)).toEqual([1, 4]);
  expect(filterByMark(list, "none").map((c) => c.number)).toEqual([3]);
  expect(isPromotable(list[0] as (typeof list)[number])).toBe(true);
  expect(isPromotable(list[3] as (typeof list)[number])).toBe(false);
});

test("der Cursor des Rasters: seine Kachel, sonst die nächste danach, sonst die letzte; ohne Cursor die erste", () => {
  const list = [2, 4, 6].map((n) => candidate(SET, n));
  expect(cursorIndex(list, undefined)).toBe(0);
  expect(cursorIndex(list, 4)).toBe(1);
  // Kandidat 3 fiel aus dem Filter: Der Cursor rückt auf die nächste Kachel vor.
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
  // 5 steht nicht in der Liste (der Filter trifft ihn nicht mehr): vor und zurück gehen von seiner Stelle aus.
  expect(adjacent(list, 5, 1)?.number).toBe(6);
  expect(adjacent(list, 5, -1)?.number).toBe(4);
  expect(adjacent([], 1, 1)).toBeUndefined();
});

test("dieselbe Taste noch einmal nimmt die Markierung zurück", () => {
  expect(toggledMark("none", "favorite")).toBe("favorite");
  expect(toggledMark("favorite", "favorite")).toBe("none");
  expect(toggledMark("rejected", "favorite")).toBe("favorite");
  expect(toggledMark("none", "rejected")).toBe("rejected");
  expect(toggledMark("rejected", "rejected")).toBe("none");
  expect(toggledMark("favorite", "rejected")).toBe("rejected");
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
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    url: "http://localhost:3000/p/p/sets/set",
    provenance: {},
    counts: { none: 5, favorite: 0, rejected: 0, total: 5, promoted: 0 },
    creator: null,
    previewSha256s: [],
    previewPending: false,
    outcome: null,
    derivedFrom: [],
    favorite: null,
    pick: null,
    target: null,
    decision: null,
    candidates: NUMBERS,
  };
}

test("unterwegs befindliche Markierungen liegen über dem bestätigten Stand, in der Reihenfolge der Tasten", () => {
  const confirmed = NUMBERS.map((c) => (c.number === 3 ? { ...c, mark: "rejected" as const } : c));
  const marks = (list: readonly { mark: string }[]) => list.map((c) => c.mark);

  // Ohne unterwegs befindliche Markierung ist es dieselbe Liste.
  expect(applyMarks(confirmed, [])).toBe(confirmed);
  // Eine Markierung für mehrere Kandidaten; der Rest bleibt, das Original wird nicht verändert.
  const one = applyMarks(confirmed, [{ ids: [`${SET}-v2`, `${SET}-v4`], mark: "favorite" }]);
  expect(marks(one)).toEqual(["none", "favorite", "rejected", "favorite", "none"]);
  expect(marks(confirmed)).toEqual(["none", "none", "rejected", "none", "none"]);
  expect(one[0]).toBe(confirmed[0]); // unberührte Kandidaten bleiben dieselben Objekte
  // Zwei Markierungen für denselben Kandidaten: die spätere gilt (f, dann x).
  const two = applyMarks(confirmed, [
    { ids: [`${SET}-v2`], mark: "favorite" },
    { ids: [`${SET}-v2`], mark: "rejected" },
  ]);
  expect(two[1]?.mark).toBe("rejected");
  // Wieder auf den bestätigten Stand gelegt (der Server lehnte die erste ab): Nur die zweite bleibt darüber.
  expect(applyMarks(confirmed, [{ ids: [`${SET}-v2`], mark: "rejected" }])[1]?.mark).toBe(
    "rejected",
  );
  expect(applyMarks(confirmed, [])[1]?.mark).toBe("none");
  // Eine Markierung, die dem bestätigten Stand entspricht, ändert nichts; unbekannte IDs werden übergangen.
  expect(applyMarks(confirmed, [{ ids: [`${SET}-v3`, "unknown"], mark: "rejected" }])[2]).toBe(
    confirmed[2],
  );
});

test("die Antwort des Servers ersetzt die Kandidaten im Cache", () => {
  const answer = candidate(SET, 1, { mark: "favorite" });
  const merged = withCandidates(detail(), [answer]);
  expect(merged.candidates.map((c) => c.mark)).toEqual([
    "favorite",
    "none",
    "none",
    "none",
    "none",
  ]);
  expect(merged.candidates[0]).toBe(answer);
  expect(detail().candidates.every((c) => c.mark === "none")).toBe(true);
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

test("die Liste der Sets fragt nach, solange der Server die Vorschau als unfertig meldet, höchstens 40-mal", () => {
  const set = (total: number, previews: number, previewPending: boolean) => ({
    ...detail(),
    counts: { none: total, favorite: 0, rejected: 0, total, promoted: 0 },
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

test("der Name einer Kachel nennt Nummer, Markierung und Übernahme", async () => {
  const t = i18n.getFixedT("en");
  expect(candidateLabel(t, candidate(SET, 12))).toBe("Candidate 12");
  expect(candidateLabel(t, candidate(SET, 12, { mark: "favorite" }))).toBe(
    "Candidate 12, Favorite",
  );
  expect(
    candidateLabel(
      t,
      candidate(SET, 7, {
        mark: "rejected",
        promoted: {
          versionId: "v",
          assetId: "a",
          ref: "p/a",
          version: 1,
          by: null,
          at: "2026-10-19T12:00:00.000Z",
        },
      }),
    ),
  ).toBe("Candidate 7, Rejected, Promoted");
  expect(candidateLabel(i18n.getFixedT("de"), candidate(SET, 12, { mark: "favorite" }))).toBe(
    "Kandidat 12, Favorit",
  );
});

test("die Abfrage der Kandidaten fragt in Abständen nach Thumbnails, solange welche fehlen, und pausiert mit Markierungen unterwegs", () => {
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

  const running = candidateSetQuery(SET);
  expect(running.refetchInterval).toBe(pollForThumbnails);
  expect(running.refetchOnWindowFocus).toBe(true);
  expect(running.refetchOnReconnect).toBe(true);
  const paused = candidateSetQuery(SET, { paused: true });
  expect(paused.refetchInterval).toBe(false);
  expect(paused.refetchOnWindowFocus).toBe(false);
  expect(paused.refetchOnReconnect).toBe(false);
  // Derselbe Schlüssel: Pausieren ändert nicht, welche Daten gemeint sind.
  expect(paused.queryKey).toEqual(running.queryKey);
});
