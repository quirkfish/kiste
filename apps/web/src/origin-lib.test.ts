import { describe, expect, test } from "vitest";
import { groupOrigins, ORIGIN_LEVELS, type Origin, originLevels } from "@/lib/origin";

const origin = (set: string, number: number): Origin => ({
  assetId: `id-${set}`,
  ref: `space/${set}`,
  number,
  name: set.replace("run-", "Run "),
  url: `http://localhost/p/space/sets/${set}?c=${number}`,
});

describe("groupOrigins", () => {
  test("candidates of the same set stay together, sets in order of first appearance", () => {
    expect(
      groupOrigins([
        origin("run-1", 3),
        origin("run-0", 2),
        origin("run-1", 11),
        origin("run-1", 18),
      ]),
    ).toEqual([
      { assetId: "id-run-1", ref: "space/run-1", name: "Run 1", numbers: [3, 11, 18] },
      { assetId: "id-run-0", ref: "space/run-0", name: "Run 0", numbers: [2] },
    ]);
  });

  test("a candidate counts once", () => {
    expect(groupOrigins([origin("run-1", 3), origin("run-1", 3)])[0]?.numbers).toEqual([3]);
  });

  test("without predecessors there is no level", () => {
    expect(groupOrigins([])).toEqual([]);
  });
});

describe("originLevels", () => {
  /** A server with sets that each name their predecessors; every request is recorded in `asked`. */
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

  test("the chain further back, oldest level first: Run 0 → #2 → Run 1 → #17 → (this set)", async () => {
    const { asked, load } = server({ "id-run-1": [origin("run-0", 2)], "id-run-0": [] });
    const levels = await originLevels([origin("run-1", 17)], load);
    expect(levels.map((level) => level.map((s) => [s.ref, s.numbers]))).toEqual([
      [["space/run-0", [2]]],
      [["space/run-1", [17]]],
    ]);
    // One request per further level; the last asks for the predecessors of the oldest set.
    expect(asked).toEqual(["id-run-1", "id-run-0"]);
  });

  test("without direct predecessors there is no request and no level", async () => {
    const { asked, load } = server({});
    expect(await originLevels([], load)).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("further back, only the first set of a level is followed", async () => {
    const { asked, load } = server({ "id-run-1": [origin("run-b", 1)], "id-run-b": [] });
    const levels = await originLevels([origin("run-1", 3), origin("run-0", 2)], load);
    expect(levels).toHaveLength(2);
    expect(levels[1]?.map((s) => s.ref)).toEqual(["space/run-1", "space/run-0"]);
    expect(asked).toEqual(["id-run-1", "id-run-b"]);
  });

  test("limited: at most as many levels as ORIGIN_LEVELS says, and not one request more", async () => {
    // A long chain: run-N comes from run-(N-1).
    const sets: Record<string, Origin[]> = {};
    for (let n = 1; n <= 20; n++) sets[`id-run-${n}`] = [origin(`run-${n - 1}`, 1)];
    const { asked, load } = server(sets);
    const levels = await originLevels([origin("run-20", 1)], load);
    expect(levels).toHaveLength(ORIGIN_LEVELS);
    expect(levels.at(-1)?.[0]?.ref).toBe("space/run-20");
    expect(asked).toHaveLength(ORIGIN_LEVELS - 1);
  });

  test("if a request fails (no access, deleted), the chain ends there with what it has", async () => {
    const { load } = server({});
    const levels = await originLevels([origin("run-1", 17)], load);
    expect(levels.map((level) => level.map((s) => s.ref))).toEqual([["space/run-1"]]);
  });

  test("a set seen before ends the chain (no cycle)", async () => {
    const { asked, load } = server({
      "id-run-1": [origin("run-0", 2)],
      "id-run-0": [origin("run-1", 5)],
    });
    const levels = await originLevels([origin("run-1", 17)], load);
    expect(levels).toHaveLength(2);
    expect(asked).toEqual(["id-run-1", "id-run-0"]);
  });
});
