import { describe, expect, test } from "vitest";
import { isHiddenByEngine, MAX_HINT_NAME_LENGTH } from "./engine-hints.ts";

describe("isHiddenByEngine", () => {
  test.each([
    // Godot: collision only, occluder, navmesh, not imported; `-` or `_`, case-insensitive.
    "ArmA-convcolonly",
    "ArmA-colonly",
    "ArmA_colonly",
    "ArmA_ConvColOnly",
    "ARMA-COLONLY",
    "Wall-occonly",
    "Floor-navmesh",
    "Floor_NavMesh",
    "Helper-noimp",
    // Godot cuts off trailing digits, spaces and `_` (Blender duplicates `.001`, in Godot `_001`).
    "ArmA-convcolonly.001",
    "ArmA-convcolonly_001",
    "ArmA-colonly 2",
    // `$hint` counts anywhere in the name.
    "ArmA$colonly",
    "ArmA$colonlyLeft",
    // Unreal: prefix and name of the visible mesh.
    "UCX_Body",
    "UCX_Body_01",
    "UBX_Crate",
    "USP_Ball",
    "UCP_Pill",
    "ucx_body",
  ])("%s is not drawn", (name) => {
    expect(isHiddenByEngine(name)).toBe(true);
  });

  test.each([
    // Visible plus collision or occluder: stays visible.
    "ArmA-col",
    "ArmA-convcol",
    "ArmA_convcol",
    "Wall-occ",
    "Body-rigid",
    "Car-vehicle",
    "Tyre-wheel",
    // Without a separator or in the middle of the name.
    "ArmAcolonly",
    "colonly",
    "ArmA-colonly-Left",
    "Colonly_Arm",
    "ArmA-convcolonlyX",
    // Unreal: prefix without `_` or without a name after it.
    "UCXmesh",
    "UCX_",
    "MyUCX_Body",
    "",
    "SM_Drone_ArmA",
  ])("%s stays visible", (name) => {
    expect(isHiddenByEngine(name)).toBe(false);
  });

  test(`names over ${MAX_HINT_NAME_LENGTH} characters are never a hint`, () => {
    const at = (length: number) => `${"a".repeat(length - "-colonly".length)}-colonly`;
    expect(isHiddenByEngine(at(MAX_HINT_NAME_LENGTH))).toBe(true);
    expect(isHiddenByEngine(at(MAX_HINT_NAME_LENGTH + 1))).toBe(false);
    expect(isHiddenByEngine(`UCX_${"a".repeat(MAX_HINT_NAME_LENGTH)}`)).toBe(false);
  });

  test("long names from uploaded files are decided quickly (no ReDoS)", () => {
    const names = [
      `${"1".repeat(100_000)}x`,
      `${"_. 9".repeat(25_000)}x`,
      `${"$".repeat(100_000)}`,
      `a-colonly${"0".repeat(99_991)}`,
      // Just below the limit, so the trimming at the end runs too.
      `${"1".repeat(MAX_HINT_NAME_LENGTH - 1)}x`,
      `x${"1".repeat(MAX_HINT_NAME_LENGTH - 1)}`,
    ];
    for (const name of names) {
      const start = performance.now();
      isHiddenByEngine(name);
      expect(performance.now() - start, name.slice(0, 20)).toBeLessThan(50);
    }
  });
});
