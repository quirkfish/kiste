import i18n from "i18next";
import { expect, test } from "vitest";
import { buildThreads } from "./lib/comments";
import {
  anchorWhere,
  excerpt,
  ghostsOf,
  lineSpan,
  pinLabel,
  pinPlace,
  pinsOf,
  pointText,
  type SurfaceAnchor,
  surfaceText,
} from "./lib/pins";
import { comment } from "./test-comments";
import "./i18n";

const point = (x: number, y: number) => ({ kind: "point", x, y }) as const;
/** Ein Punkt auf der Oberfläche eines Modells, gesetzt aus einer Kamera 5 m vor dem Ursprung. */
const surface = (position: number[], node?: string): SurfaceAnchor => ({
  kind: "surface",
  position,
  ...(node !== undefined && { node }),
  camera: { position: [0, 0, 5], target: [0, 0, 0], fov: 45 },
});

/** Wer wann was kommentiert hat: v1 mit drei Threads (zwei verortet), v2 mit zwei (einer verortet). */
const list = [
  comment("a", "c1", { version: 1, anchor: point(0.61, 0.56) }),
  comment("a", "c2", { version: 1 }),
  comment("a", "c3", { version: 1, anchor: { kind: "lines", from: 3 } }),
  comment("a", "c4", { version: 2, anchor: point(0.1, 0.2) }),
  comment("a", "c5", { version: 2 }),
  // Antworten tragen keinen Anker und zählen nicht.
  comment("a", "c6", { version: 1, parentId: "c1" }),
  // `rect` und `time` bedient die Oberfläche noch nicht: keine Nummer, keine Lücke.
  comment("a", "c7", { version: 2, anchor: { kind: "rect", x: 0, y: 0, w: 0.5, h: 0.5 } }),
  comment("a", "c8", { version: 2, anchor: point(0.9, 0.9) }),
];

test("verortete Threads haben eine Nummer, die je Version bei 1 beginnt, in der Reihenfolge der Threads", () => {
  const pins = pinsOf(buildThreads(list));
  expect(pins.map((pin) => [pin.thread.root.id, pin.number])).toEqual([
    ["c1", 1],
    ["c3", 2],
    ["c4", 1],
    ["c8", 2],
  ]);
  expect(pins[0]?.anchor).toEqual(point(0.61, 0.56));
  expect(pinsOf([])).toEqual([]);
});

test("Geisterpunkte: offene Punkte früherer Versionen und die erst in dieser Version erledigten", () => {
  const threads = buildThreads([
    comment("a", "open", { version: 1, anchor: point(0.1, 0.1) }),
    comment("a", "fixed-here", {
      version: 1,
      anchor: point(0.2, 0.2),
      state: "resolved",
      resolvedInVersion: 3,
    }),
    comment("a", "fixed-before", {
      version: 1,
      anchor: point(0.3, 0.3),
      state: "resolved",
      resolvedInVersion: 2,
    }),
    comment("a", "resolved-open-end", {
      version: 1,
      anchor: point(0.4, 0.4),
      state: "resolved",
      resolvedInVersion: null,
    }),
    comment("a", "same-version", { version: 3, anchor: point(0.5, 0.5) }),
    comment("a", "later", { version: 4, anchor: point(0.6, 0.6) }),
    comment("a", "text", { version: 2, anchor: { kind: "lines", from: 1 } }),
  ]);
  const pins = pinsOf(threads);
  expect(ghostsOf(pins, 3).map((pin) => pin.thread.root.id)).toEqual(["open", "fixed-here"]);
  // Die Nummer bleibt die aus der eigenen Version.
  expect(ghostsOf(pins, 3).map((pin) => pin.number)).toEqual([1, 2]);
  // Auf Version 1 gibt es keine früheren; auf Version 2 sind „fixed-here“ und „same-version“ noch kein Geist.
  expect(ghostsOf(pins, 1)).toEqual([]);
  expect(ghostsOf(pins, 2).map((pin) => pin.thread.root.id)).toEqual(["open", "fixed-before"]);
});

test("der Anfang eines Kommentars für den Namen eines Markers: eine Zeile, ohne Markdown-Zeichen, gekürzt", () => {
  expect(excerpt("Rost zu orange,\n\n  bitte mehr Blau.")).toBe("Rost zu orange, bitte mehr Blau.");
  expect(excerpt("## **Rost** zu `orange`, siehe [Referenz](https://example.com/x)")).toBe(
    "Rost zu orange, siehe Referenz",
  );
  expect(excerpt("> - 1. Zitat")).toBe("Zitat");
  const long = excerpt("wort ".repeat(40), 20);
  expect(long).toHaveLength(20);
  expect(long.endsWith("…")).toBe(true);
  expect(excerpt("kurz", 20)).toBe("kurz");
  expect(excerpt("   ")).toBe("");
});

test("der Ort eines Punktes für Menschen: zwei Nachkommastellen in der Schreibweise der Sprache", () => {
  expect(pointText(point(0.61, 0.56), "de")).toBe("x 0,61 · y 0,56");
  expect(pointText(point(0.61, 0.56), "en")).toBe("x 0.61 · y 0.56");
  expect(pointText(point(0, 1), "en")).toBe("x 0.00 · y 1.00");
  expect(pointText(point(0.6149, 0.005), "de")).toBe("x 0,61 · y 0,01");
});

test("wovon ein Marker spricht: ein Punkt mit Nummer, Zeilen mit Bereich, in beiden Sprachen", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const [first, lines, range] = pinsOf(
    buildThreads([
      comment("a", "c1", { anchor: point(0.5, 0.5) }),
      comment("b", "c2", { anchor: { kind: "lines", from: 12 } }),
      comment("b", "c3", { anchor: { kind: "lines", from: 12, to: 14 } }),
    ]),
  );
  if (!first || !lines || !range) throw new Error("drei Pins erwartet");
  expect(pinPlace(en, first)).toBe("Point 1");
  expect(pinPlace(de, first)).toBe("Punkt 1");
  expect(pinPlace(en, lines)).toBe("Line 12");
  expect(pinPlace(de, lines)).toBe("Zeile 12");
  expect(pinPlace(en, range)).toBe("Lines 12–14");
  expect(pinPlace(de, range)).toBe("Zeilen 12–14");
  expect(range.anchor.kind === "lines" && lineSpan(range.anchor)).toEqual({ from: 12, to: 14 });
  expect(lines.anchor.kind === "lines" && lineSpan(lines.anchor)).toEqual({ from: 12, to: 12 });
});

test("der Name eines Markers nennt Ort, Zustand und den Anfang des Kommentars, nicht nur eine Zahl", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const [open, done] = pinsOf(
    buildThreads([
      comment("a", "c1", { body: "Rost **zu orange**", anchor: point(0.5, 0.5) }),
      comment("a", "c2", {
        body: "Kante",
        anchor: point(0.1, 0.1),
        state: "resolved",
        resolvedInVersion: 2,
      }),
    ]),
  );
  if (!open || !done) throw new Error("zwei Pins erwartet");
  expect(pinLabel(en, open)).toBe("Point 1: Rost zu orange");
  expect(pinLabel(de, done)).toBe("Punkt 2 (erledigt): Kante");
  expect(pinLabel(en, done)).toBe("Point 2 (resolved): Kante");
  // Ein Geisterpunkt sagt, aus welcher Version er stammt.
  expect(pinLabel(en, open, true)).toBe("Point 1 from v1: Rost zu orange");
  expect(pinLabel(de, done, true)).toBe("Punkt 2 aus v1, in dieser Version erledigt: Kante");
});

test("Punkte am 3D-Modell (surface) werden nummeriert wie die im Bild; Geisterpunkte gibt es für sie nicht", () => {
  const pins = pinsOf(
    buildThreads([
      comment("m", "s1", { version: 1, anchor: surface([0, 0, 0.5], "Hull_Aft") }),
      comment("m", "s2", { version: 1, anchor: surface([1, 0, 0]) }),
      comment("m", "s3", { version: 2, anchor: surface([0, 1, 0]) }),
    ]),
  );
  expect(pins.map((pin) => [pin.thread.root.id, pin.number])).toEqual([
    ["s1", 1],
    ["s2", 2],
    ["s3", 1],
  ]);
  // Die Geometrie kann sich in der nächsten Version geändert haben: Der Punkt bleibt an seiner Version.
  expect(ghostsOf(pins, 2)).toEqual([]);
});

test("der Ort an der Oberfläche: Knoten und Meter, mit echtem Minuszeichen, in der Schreibweise der Sprache", () => {
  const spot = surface([1.2399, 0.31, -0.4], "Hull_Aft");
  expect(surfaceText(spot, "de")).toBe("Hull_Aft · x 1,24 y 0,31 z −0,40 m");
  expect(surfaceText(spot, "en")).toBe("Hull_Aft · x 1.24 y 0.31 z −0.40 m");
  // Ohne Knoten stehen nur die Meter da; ein Wert, der auf 0,00 rundet, ist keine Null mit Vorzeichen.
  expect(surfaceText(surface([-0.001, 0, 12.5]), "en")).toBe("x 0.00 y 0.00 z 12.50 m");
  // Keine Tausendertrennung: Es sind Koordinaten, keine Mengen.
  expect(surfaceText(surface([1234.5, 0, 0]), "de")).toBe("x 1234,50 y 0,00 z 0,00 m");
});

test("anchorWhere und pinPlace kennen die Oberfläche: der Ort wie oben, der Marker heißt Punkt", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const spot = surface([1.24, 0.31, -0.4], "Hull_Aft");
  expect(anchorWhere(en, spot, "en")).toBe("Hull_Aft · x 1.24 y 0.31 z −0.40 m");
  expect(anchorWhere(de, spot, "de")).toBe("Hull_Aft · x 1,24 y 0,31 z −0,40 m");
  expect(pinPlace(en, { anchor: spot, number: 2 })).toBe("Point 2");
  expect(pinPlace(de, { anchor: spot, number: 2 })).toBe("Punkt 2");
});
