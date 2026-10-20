import { describe, expect, test } from "vitest";
import {
  type DraftState,
  draftPins,
  draftReducer,
  EMPTY_DRAFTS,
  pointsOf,
} from "@/lib/draft-points";
import { createKeyring } from "@/lib/idempotency";
import { hit, version } from "./test-utils";

const A = { kind: "point", x: 0.2, y: 0.5 } as const;
const B = { kind: "point", x: 0.7, y: 0.1 } as const;

const run = (actions: Parameters<typeof draftReducer>[1][], from: DraftState = EMPTY_DRAFTS) =>
  actions.reduce(draftReducer, from);

describe("draftReducer", () => {
  test("ein gesetzter Ort wartet auf seinen Text; ein neuer Ort ersetzt ihn; null nimmt ihn zurück", () => {
    const placed = run([{ type: "place", candidate: 11, anchor: A }]);
    expect(placed.placing).toEqual({ candidate: 11, anchor: A });
    expect(run([{ type: "place", candidate: 3, anchor: B }], placed).placing).toEqual({
      candidate: 3,
      anchor: B,
    });
    expect(run([{ type: "place", candidate: 11, anchor: null }], placed).placing).toBeNull();
  });

  test("Text dazu macht aus dem Ort einen Punkt am Kandidaten; der Ort ist danach verbraucht", () => {
    const state = run([
      { type: "place", candidate: 11, anchor: A },
      { type: "add", text: "  Heck breiter  " },
    ]);
    expect(state.placing).toBeNull();
    expect(pointsOf(state, 11).map(({ anchor, text }) => ({ anchor, text }))).toEqual([
      { anchor: A, text: "Heck breiter" },
    ]);
    expect(pointsOf(state, 3)).toEqual([]);
  });

  test("ohne Ort oder mit leerem Text entsteht kein Punkt", () => {
    expect(run([{ type: "add", text: "Heck" }])).toEqual(EMPTY_DRAFTS);
    const placed = run([{ type: "place", candidate: 11, anchor: A }]);
    expect(run([{ type: "add", text: "  " }], placed)).toBe(placed);
  });

  test("Punkte bleiben in der Reihenfolge, in der sie entstanden; jeder hat eine eigene Kennung, auch nach dem Entfernen", () => {
    let state = run([
      { type: "place", candidate: 11, anchor: A },
      { type: "add", text: "eins" },
      { type: "place", candidate: 11, anchor: B },
      { type: "add", text: "zwei" },
    ]);
    const [first, second] = pointsOf(state, 11);
    expect(first?.text).toBe("eins");
    expect(second?.text).toBe("zwei");
    state = run(
      [
        { type: "remove", candidate: 11, id: first?.id ?? "" },
        { type: "place", candidate: 11, anchor: A },
        { type: "add", text: "drei" },
      ],
      state,
    );
    const ids = pointsOf(state, 11).map((p) => p.id);
    expect(pointsOf(state, 11).map((p) => p.text)).toEqual(["zwei", "drei"]);
    expect(new Set([first?.id, ...ids]).size).toBe(3);
  });

  test("Punkte gehören ihrem Kandidaten: Entfernen und Räumen berühren die anderen nicht", () => {
    const state = run([
      { type: "place", candidate: 11, anchor: A },
      { type: "add", text: "elf" },
      { type: "place", candidate: 3, anchor: B },
      { type: "add", text: "drei" },
    ]);
    const cleared = run([{ type: "clear", candidate: 11 }], state);
    expect(pointsOf(cleared, 11)).toEqual([]);
    expect(pointsOf(cleared, 3).map((p) => p.text)).toEqual(["drei"]);
    const wrong = run(
      [{ type: "remove", candidate: 3, id: pointsOf(state, 11)[0]?.id ?? "" }],
      state,
    );
    expect(pointsOf(wrong, 3)).toHaveLength(1);
    expect(pointsOf(wrong, 11)).toHaveLength(1);
  });
});

describe("draftPins", () => {
  const set = hit("space", "Schiff, Lauf 2", { id: "set1", kind: "candidate_set" });
  const candidate = version("set1", 11);

  test("jeder Punkt wird ein Marker wie der eines Threads: nummeriert von 1, offen, mit seinem Text als Kommentar", () => {
    const state = run([
      { type: "place", candidate: 11, anchor: A },
      { type: "add", text: "Heck breiter" },
      { type: "place", candidate: 11, anchor: B },
      { type: "add", text: "Kabine kleiner" },
    ]);
    const pins = draftPins(set, candidate, pointsOf(state, 11));
    expect(pins.map((pin) => pin.number)).toEqual([1, 2]);
    expect(pins.map((pin) => pin.anchor)).toEqual([A, B]);
    expect(pins[0]?.thread.root).toMatchObject({
      id: pointsOf(state, 11)[0]?.id,
      assetId: "set1",
      versionId: candidate.id,
      version: 11,
      parentId: null,
      body: "Heck breiter",
      anchor: A,
      state: "open",
    });
    expect(pins[0]?.thread.replies).toEqual([]);
  });
});

describe("createKeyring", () => {
  const ring = () => {
    let n = 0;
    return createKeyring(() => `key-${++n}`);
  };

  test("derselbe Vorgang bekommt bei jedem Versuch denselben Schlüssel", () => {
    const keys = ring();
    expect(keys.keyFor({ ids: ["a"], target: { name: "Anker" } })).toBe("key-1");
    expect(keys.keyFor({ ids: ["a"], target: { name: "Anker" } })).toBe("key-1");
  });

  test("ein anderer Inhalt ist ein anderer Vorgang und bekommt einen neuen Schlüssel", () => {
    const keys = ring();
    keys.keyFor({ name: "Anker" });
    expect(keys.keyFor({ name: "Anker 2" })).toBe("key-2");
  });

  test("nach einem Erfolg beginnt der nächste Vorgang mit demselben Inhalt neu", () => {
    const keys = ring();
    keys.keyFor({ name: "Anker" });
    keys.done();
    expect(keys.keyFor({ name: "Anker" })).toBe("key-2");
  });
});
