import { describe, expect, test } from "vitest";
import { isHiddenByEngine, MAX_HINT_NAME_LENGTH } from "./engine-hints.ts";

describe("isHiddenByEngine", () => {
  test.each([
    // Godot: reine Kollision, Occluder, Navmesh, nicht importiert; `-` oder `_`, Groß/Klein egal.
    "ArmA-convcolonly",
    "ArmA-colonly",
    "ArmA_colonly",
    "ArmA_ConvColOnly",
    "ARMA-COLONLY",
    "Wall-occonly",
    "Floor-navmesh",
    "Floor_NavMesh",
    "Helper-noimp",
    // Godot schneidet Ziffern, Leerzeichen und `_` am Ende ab (Blender-Duplikate `.001`, bei Godot `_001`).
    "ArmA-convcolonly.001",
    "ArmA-convcolonly_001",
    "ArmA-colonly 2",
    // `$hint` gilt irgendwo im Namen.
    "ArmA$colonly",
    "ArmA$colonlyLeft",
    // Unreal: Präfix und Name des sichtbaren Meshes.
    "UCX_Body",
    "UCX_Body_01",
    "UBX_Crate",
    "USP_Ball",
    "UCP_Pill",
    "ucx_body",
  ])("%s wird nicht gezeichnet", (name) => {
    expect(isHiddenByEngine(name)).toBe(true);
  });

  test.each([
    // Sichtbar und Kollision bzw. Occluder: bleibt sichtbar.
    "ArmA-col",
    "ArmA-convcol",
    "ArmA_convcol",
    "Wall-occ",
    "Body-rigid",
    "Car-vehicle",
    "Tyre-wheel",
    // Ohne Trenner oder mitten im Namen.
    "ArmAcolonly",
    "colonly",
    "ArmA-colonly-Left",
    "Colonly_Arm",
    "ArmA-convcolonlyX",
    // Unreal: Präfix ohne `_` oder ohne Namen dahinter.
    "UCXmesh",
    "UCX_",
    "MyUCX_Body",
    "",
    "SM_Drone_ArmA",
  ])("%s bleibt sichtbar", (name) => {
    expect(isHiddenByEngine(name)).toBe(false);
  });

  test(`Namen über ${MAX_HINT_NAME_LENGTH} Zeichen sind nie ein Hinweis`, () => {
    const at = (length: number) => `${"a".repeat(length - "-colonly".length)}-colonly`;
    expect(isHiddenByEngine(at(MAX_HINT_NAME_LENGTH))).toBe(true);
    expect(isHiddenByEngine(at(MAX_HINT_NAME_LENGTH + 1))).toBe(false);
    expect(isHiddenByEngine(`UCX_${"a".repeat(MAX_HINT_NAME_LENGTH)}`)).toBe(false);
  });

  test("lange Namen aus hochgeladenen Dateien sind schnell entschieden (kein ReDoS)", () => {
    const names = [
      `${"1".repeat(100_000)}x`,
      `${"_. 9".repeat(25_000)}x`,
      `${"$".repeat(100_000)}`,
      `a-colonly${"0".repeat(99_991)}`,
      // Knapp unter der Grenze, damit auch das Abschneiden am Ende läuft.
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
