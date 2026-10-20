import { describe, expect, test } from "vitest";
import { groupOrigins, ORIGIN_LEVELS, type Origin, originLevels } from "@/lib/origin";

const origin = (set: string, number: number): Origin => ({
  assetId: `id-${set}`,
  ref: `space/${set}`,
  number,
  name: set.replace("lauf-", "Lauf "),
  url: `http://localhost/p/space/sets/${set}?c=${number}`,
});

describe("groupOrigins", () => {
  test("die Kandidaten desselben Sets stehen zusammen, die Sets in der Reihenfolge des ersten Vorkommens", () => {
    expect(
      groupOrigins([
        origin("lauf-1", 3),
        origin("lauf-0", 2),
        origin("lauf-1", 11),
        origin("lauf-1", 18),
      ]),
    ).toEqual([
      { assetId: "id-lauf-1", ref: "space/lauf-1", name: "Lauf 1", numbers: [3, 11, 18] },
      { assetId: "id-lauf-0", ref: "space/lauf-0", name: "Lauf 0", numbers: [2] },
    ]);
  });

  test("ein Kandidat zählt einmal", () => {
    expect(groupOrigins([origin("lauf-1", 3), origin("lauf-1", 3)])[0]?.numbers).toEqual([3]);
  });

  test("ohne Vorgänger gibt es keine Stufe", () => {
    expect(groupOrigins([])).toEqual([]);
  });
});

describe("originLevels", () => {
  /** Ein Server mit Sets, die je ihre Vorgänger nennen; jede Anfrage steht in `asked`. */
  const server = (sets: Record<string, Origin[]>) => {
    const asked: string[] = [];
    const load = async (assetId: string) => {
      asked.push(assetId);
      const found = sets[assetId];
      if (!found) throw new Error("not found");
      return found;
    };
    return { asked, load };
  };

  test("die Kette weiter zurück, die älteste Stufe zuerst: Lauf 0 → #2 → Lauf 1 → #17 → (dieses Set)", async () => {
    const { asked, load } = server({ "id-lauf-1": [origin("lauf-0", 2)], "id-lauf-0": [] });
    const levels = await originLevels([origin("lauf-1", 17)], load);
    expect(levels.map((level) => level.map((s) => [s.ref, s.numbers]))).toEqual([
      [["space/lauf-0", [2]]],
      [["space/lauf-1", [17]]],
    ]);
    // Eine Anfrage je weiterer Stufe, die letzte fragt nach Vorgängern des ältesten Sets.
    expect(asked).toEqual(["id-lauf-1", "id-lauf-0"]);
  });

  test("ohne direkte Vorgänger gibt es keine Anfrage und keine Stufe", async () => {
    const { asked, load } = server({});
    expect(await originLevels([], load)).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("weiter zurück folgt nur das erste Set einer Stufe", async () => {
    const { asked, load } = server({ "id-lauf-1": [origin("lauf-b", 1)], "id-lauf-b": [] });
    const levels = await originLevels([origin("lauf-1", 3), origin("lauf-0", 2)], load);
    expect(levels).toHaveLength(2);
    expect(levels[1]?.map((s) => s.ref)).toEqual(["space/lauf-1", "space/lauf-0"]);
    expect(asked).toEqual(["id-lauf-1", "id-lauf-b"]);
  });

  test("begrenzt: höchstens so viele Stufen, wie ORIGIN_LEVELS sagt, und nicht eine Anfrage mehr", async () => {
    // Eine lange Kette: lauf-N geht aus lauf-(N-1) hervor.
    const sets: Record<string, Origin[]> = {};
    for (let n = 1; n <= 20; n++) sets[`id-lauf-${n}`] = [origin(`lauf-${n - 1}`, 1)];
    const { asked, load } = server(sets);
    const levels = await originLevels([origin("lauf-20", 1)], load);
    expect(levels).toHaveLength(ORIGIN_LEVELS);
    expect(levels.at(-1)?.[0]?.ref).toBe("space/lauf-20");
    expect(asked).toHaveLength(ORIGIN_LEVELS - 1);
  });

  test("scheitert eine Anfrage (kein Zugriff, gelöscht), endet die Kette dort, mit dem, was da ist", async () => {
    const { load } = server({});
    const levels = await originLevels([origin("lauf-1", 17)], load);
    expect(levels.map((level) => level.map((s) => s.ref))).toEqual([["space/lauf-1"]]);
  });

  test("ein Set, das schon vorkam, beendet die Kette (kein Kreis)", async () => {
    const { asked, load } = server({
      "id-lauf-1": [origin("lauf-0", 2)],
      "id-lauf-0": [origin("lauf-1", 5)],
    });
    const levels = await originLevels([origin("lauf-1", 17)], load);
    expect(levels).toHaveLength(2);
    expect(asked).toEqual(["id-lauf-1", "id-lauf-0"]);
  });
});
