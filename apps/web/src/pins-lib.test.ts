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
/** A point on a model's surface, placed from a camera 5 m in front of the origin. */
const surface = (position: number[], node?: string): SurfaceAnchor => ({
  kind: "surface",
  position,
  ...(node !== undefined && { node }),
  camera: { position: [0, 0, 5], target: [0, 0, 0], fov: 45 },
});

/** Who commented what when: v1 with three threads (two anchored), v2 with two (one anchored). */
const list = [
  comment("a", "c1", { version: 1, anchor: point(0.61, 0.56) }),
  comment("a", "c2", { version: 1 }),
  comment("a", "c3", { version: 1, anchor: { kind: "lines", from: 3 } }),
  comment("a", "c4", { version: 2, anchor: point(0.1, 0.2) }),
  comment("a", "c5", { version: 2 }),
  // Replies carry no anchor and do not count.
  comment("a", "c6", { version: 1, parentId: "c1" }),
  // The UI does not handle `rect` and `time` yet: no number, no gap.
  comment("a", "c7", { version: 2, anchor: { kind: "rect", x: 0, y: 0, w: 0.5, h: 0.5 } }),
  comment("a", "c8", { version: 2, anchor: point(0.9, 0.9) }),
];

test("anchored threads get a number starting at 1 per version, in thread order", () => {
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

test("ghost points: open points of earlier versions and those resolved only in this version", () => {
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
  // The number stays the one from its own version.
  expect(ghostsOf(pins, 3).map((pin) => pin.number)).toEqual([1, 2]);
  // Version 1 has no earlier ones; on version 2, “fixed-here” and “same-version” are not ghosts yet.
  expect(ghostsOf(pins, 1)).toEqual([]);
  expect(ghostsOf(pins, 2).map((pin) => pin.thread.root.id)).toEqual(["open", "fixed-before"]);
});

test("the start of a comment for a marker's name: one line, without Markdown characters, shortened", () => {
  expect(excerpt("Rust too orange,\n\n  more blue please.")).toBe(
    "Rust too orange, more blue please.",
  );
  expect(excerpt("## **Rust** too `orange`, see [reference](https://example.com/x)")).toBe(
    "Rust too orange, see reference",
  );
  expect(excerpt("> - 1. Quote")).toBe("Quote");
  const long = excerpt("word ".repeat(40), 20);
  expect(long).toHaveLength(20);
  expect(long.endsWith("…")).toBe(true);
  expect(excerpt("short", 20)).toBe("short");
  expect(excerpt("   ")).toBe("");
});

test("a point's place for humans: two decimals in the language's notation", () => {
  expect(pointText(point(0.61, 0.56), "de")).toBe("x 0,61 · y 0,56");
  expect(pointText(point(0.61, 0.56), "en")).toBe("x 0.61 · y 0.56");
  expect(pointText(point(0, 1), "en")).toBe("x 0.00 · y 1.00");
  expect(pointText(point(0.6149, 0.005), "de")).toBe("x 0,61 · y 0,01");
});

test("what a marker refers to: a point with a number, lines with a range, in both languages", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const [first, lines, range] = pinsOf(
    buildThreads([
      comment("a", "c1", { anchor: point(0.5, 0.5) }),
      comment("b", "c2", { anchor: { kind: "lines", from: 12 } }),
      comment("b", "c3", { anchor: { kind: "lines", from: 12, to: 14 } }),
    ]),
  );
  if (!first || !lines || !range) throw new Error("expected three pins");
  expect(pinPlace(en, first)).toBe("Point 1");
  expect(pinPlace(de, first)).toBe("Punkt 1");
  expect(pinPlace(en, lines)).toBe("Line 12");
  expect(pinPlace(de, lines)).toBe("Zeile 12");
  expect(pinPlace(en, range)).toBe("Lines 12–14");
  expect(pinPlace(de, range)).toBe("Zeilen 12–14");
  expect(range.anchor.kind === "lines" && lineSpan(range.anchor)).toEqual({ from: 12, to: 14 });
  expect(lines.anchor.kind === "lines" && lineSpan(lines.anchor)).toEqual({ from: 12, to: 12 });
});

test("a marker's name gives place, state and the start of the comment, not just a number", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const [open, done] = pinsOf(
    buildThreads([
      comment("a", "c1", { body: "Rust **too orange**", anchor: point(0.5, 0.5) }),
      comment("a", "c2", {
        body: "Edge",
        anchor: point(0.1, 0.1),
        state: "resolved",
        resolvedInVersion: 2,
      }),
    ]),
  );
  if (!open || !done) throw new Error("expected two pins");
  // The German expectations match de.json.
  expect(pinLabel(en, open)).toBe("Point 1: Rust too orange");
  expect(pinLabel(de, done)).toBe("Punkt 2 (erledigt): Edge");
  expect(pinLabel(en, done)).toBe("Point 2 (resolved): Edge");
  // A ghost point says which version it comes from.
  expect(pinLabel(en, open, true)).toBe("Point 1 from v1: Rust too orange");
  expect(pinLabel(de, done, true)).toBe("Punkt 2 aus v1, in dieser Version erledigt: Edge");
});

test("points on the 3D model (surface) are numbered like those on an image; they have no ghost points", () => {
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
  // The geometry may have changed in the next version: the point stays with its version.
  expect(ghostsOf(pins, 2)).toEqual([]);
});

test("the place on the surface: node and metres, with a real minus sign, in the language's notation", () => {
  const spot = surface([1.2399, 0.31, -0.4], "Hull_Aft");
  expect(surfaceText(spot, "de")).toBe("Hull_Aft · x 1,24 y 0,31 z −0,40 m");
  expect(surfaceText(spot, "en")).toBe("Hull_Aft · x 1.24 y 0.31 z −0.40 m");
  // Without a node only the metres remain; a value that rounds to 0.00 is not a signed zero.
  expect(surfaceText(surface([-0.001, 0, 12.5]), "en")).toBe("x 0.00 y 0.00 z 12.50 m");
  // No thousands separator: these are coordinates, not quantities.
  expect(surfaceText(surface([1234.5, 0, 0]), "de")).toBe("x 1234,50 y 0,00 z 0,00 m");
});

test("anchorWhere and pinPlace know the surface: the place as above, the marker is called a point", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const spot = surface([1.24, 0.31, -0.4], "Hull_Aft");
  expect(anchorWhere(en, spot, "en")).toBe("Hull_Aft · x 1.24 y 0.31 z −0.40 m");
  expect(anchorWhere(de, spot, "de")).toBe("Hull_Aft · x 1,24 y 0,31 z −0,40 m");
  expect(pinPlace(en, { anchor: spot, number: 2 })).toBe("Point 2");
  expect(pinPlace(de, { anchor: spot, number: 2 })).toBe("Punkt 2");
});
