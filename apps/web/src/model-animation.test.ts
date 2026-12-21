import { describe, expect, test } from "vitest";
import { clipLabels } from "@/lib/model-animation";

describe("clip labels", () => {
  const unnamed = (n: number) => `Clip ${n}`;

  test("names from the file; empty and generated names become Clip <n>", () => {
    expect(clipLabels(["idle", "", "animation_2", "  hack  "], unnamed)).toEqual([
      "idle",
      "Clip 2",
      "Clip 3",
      "hack",
    ]);
  });

  test("a name used twice gets its number, so no two entries look the same", () => {
    expect(clipLabels(["walk", "walk", "talk"], unnamed)).toEqual(["walk (1)", "walk (2)", "talk"]);
  });
});
