import { describe, expect, test } from "vitest";
import { readsOutcome, readsPromote, readsThreads, whereText } from "@/lib/agent-reads";
import type { Anchor } from "@/lib/pins";

// Die Vorschau in der Entscheidung ist der Text, den `kiste feedback` zeigt (`describeOutcome` und `describeThread` in
// `packages/cli/src/commands/feedback.ts`), ohne Zeit, Link und Kennung, die erst der Server vergibt.

describe("readsOutcome", () => {
  test("Neuer Lauf: Entscheidung, Basis, Gründe und Notiz wie in `kiste feedback`", () => {
    expect(
      readsOutcome("rainer", {
        kind: "refine",
        basis: [3, 11, 18],
        reasons: ["proportions", "detail"],
        note: "Mehr wie #3.\nWeniger Rost.",
      }),
    ).toEqual([
      "Run decision: new run, by @rainer",
      "  Basis: #3 #11 #18",
      "  Reasons: proportions, level of detail",
      "  Note:",
      "    Mehr wie #3.",
      "    Weniger Rost.",
    ]);
  });

  test("Keiner passt: ohne Basis, ohne Gründe und ohne Notiz bleibt nur die Entscheidung", () => {
    expect(readsOutcome("rainer", { kind: "none", basis: [], reasons: [], note: " \n " })).toEqual([
      "Run decision: none fits, by @rainer",
    ]);
  });

  test("jeder Grund hat den Text der CLI; sie stehen in der Reihenfolge der festen Liste, jeder einmal", () => {
    const lines = readsOutcome("rainer", {
      kind: "none",
      basis: [],
      reasons: ["technical", "prompt", "style", "prompt", "proportions", "detail"],
      note: "",
    });
    expect(lines[1]).toBe(
      "  Reasons: proportions, style, level of detail, prompt misunderstood, technical problems",
    );
  });

  test("eine Notiz mit Zeilenumbrüchen (auch Windows) bleibt eingerückt, jede Zeile", () => {
    const lines = readsOutcome("rainer", {
      kind: "none",
      basis: [],
      reasons: [],
      note: "a\r\n\r\nb",
    });
    expect(lines).toEqual(["Run decision: none fits, by @rainer", "  Note:", "    a", "", "    b"]);
  });
});

describe("readsThreads", () => {
  test("ein Thread je Punkt: Version, Ort und Text des Kommentars", () => {
    expect(
      readsThreads("rainer", 1, [
        { anchor: { kind: "point", x: 0.609375, y: 0.5 }, text: "Heck breiter" },
        { anchor: { kind: "lines", from: 12, to: 14 }, text: "Zu lang.\nKürzen." },
      ]),
    ).toEqual([
      "Thread  v1  (yours)",
      "  Location: x 0.609 · y 0.5",
      "  @rainer:",
      "    Heck breiter",
      "Thread  v1  (yours)",
      "  Location: lines 12-14",
      "  @rainer:",
      "    Zu lang.",
      "    Kürzen.",
    ]);
  });

  test("ohne Punkte gibt es nichts zu lesen", () => {
    expect(readsThreads("rainer", 1, [])).toEqual([]);
  });
});

describe("readsPromote", () => {
  test("die Zeile der Sichtung mit dem Ziel der Übernahme", () => {
    expect(readsPromote(11, "space-boys/anker v1")).toEqual([
      "CANDIDATE  MARK      PROMOTED TO",
      "#11        favorite  space-boys/anker v1",
    ]);
  });
});

describe("whereText", () => {
  const cases: [Anchor, string][] = [
    [{ kind: "point", x: 0.61, y: 0.56 }, "x 0.61 · y 0.56"],
    [{ kind: "point", x: 1, y: 0 }, "x 1 · y 0"],
    [{ kind: "lines", from: 5 }, "line 5"],
    [{ kind: "lines", from: 5, to: 5 }, "line 5"],
    [{ kind: "lines", from: 12, to: 14 }, "lines 12-14"],
    [
      {
        kind: "surface",
        position: [1.24, 0.31, -0.4],
        node: "Hull_Aft",
        camera: { position: [0, 0, 3], target: [0, 0, 0], fov: 45 },
      },
      "node Hull_Aft · x 1.24 y 0.31 z -0.4 m",
    ],
    [
      {
        kind: "surface",
        position: [0, 0, 0],
        camera: { position: [0, 0, 3], target: [0, 0, 0], fov: 45 },
      },
      "x 0 y 0 z 0 m",
    ],
  ];
  test.each(cases)("%j wird zu %j", (anchor, text) => {
    expect(whereText(anchor)).toBe(text);
  });
});
