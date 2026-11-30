import { describe, expect, test } from "vitest";
import {
  audioMimeOf,
  deriveAssetType,
  gltfFormat,
  isGltf,
  newId,
  nextProjectColor,
  normalizeMime,
  PROJECT_COLORS,
  type ProjectColor,
  slugify,
  suggestName,
} from "./index.ts";

describe("newId", () => {
  test("liefert UUIDv7", () => {
    expect(newId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  test("ist streng aufsteigend, auch viele pro Millisekunde", () => {
    const ids = Array.from({ length: 10_000 }, () => newId());
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("slugify", () => {
  test.each([
    ["Bergeschlepper Rumpf", "bergeschlepper-rumpf"],
    ["Größe & Übermaß", "groesse-uebermass"],
    ["  Café  Noir!! ", "cafe-noir"],
    ["***", "item"],
    ["a".repeat(80), "a".repeat(64)],
  ])("%s → %s", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});

describe("suggestName (#117)", () => {
  test.each([
    ["Anker, Lauf 1", "Anker"],
    ["Anker Lauf 2", "Anker"],
    ["Anker Run 3", "Anker"],
    ["Anker, Run 3", "Anker"],
    ["Anker - Lauf 12", "Anker"],
    ["Anker – Lauf 12", "Anker"],
    ["Anker: Lauf 4", "Anker"],
    ["Anker (Lauf 1)", "Anker"],
    ["Anker [Run 7]", "Anker"],
    ["Schiff, Lauf 2", "Schiff"],
    ["Raumschiff Mark 2, Lauf 3", "Raumschiff Mark 2"],
    ["anker lauf 1", "anker"],
    ["  Anker, Lauf 1  ", "Anker"],
  ])("%j wird zu %j", (name, expected) => {
    expect(suggestName(name)).toBe(expected);
  });

  test.each([
    // „Run“ ohne Nummer gehört zum Namen.
    ["Anchor Run", "Anchor Run"],
    // Nur am Ende: In der Mitte ist es Teil des Namens.
    ["Lauf 1 Anker", "Lauf 1 Anker"],
    ["Anker Lauf 1 final", "Anker Lauf 1 final"],
    // Keine Nummer, kein Lauf.
    ["Anker Lauf 1a", "Anker Lauf 1a"],
    ["Anker Laufwerk 3", "Anker Laufwerk 3"],
    // Bliebe nichts übrig, bleibt der Name, wie er ist.
    ["Lauf 2", "Lauf 2"],
    ["Run 12", "Run 12"],
    ["", ""],
  ])("%j bleibt %j", (name, expected) => {
    expect(suggestName(name)).toBe(expected);
  });

  test("der Vorschlag enthält keine Kandidatennummer: derselbe Name für einen und für viele Kandidaten", () => {
    expect(suggestName("Anker, Lauf 1")).not.toMatch(/\d/);
  });
});

describe("normalizeMime", () => {
  test.each([
    ["image/png", "image/png"],
    ["image/png; charset=binary", "image/png"],
    ["image/png;charset=binary", "image/png"],
    ["image/svg+xml;charset=utf-8", "image/svg+xml"],
    // Schreibweise und Leerraum
    ["IMAGE/PNG", "image/png"],
    [" Image/PNG ; charset=binary", "image/png"],
    ["\tText/Markdown\t", "text/markdown"],
    ["Model/glTF+JSON; charset=utf-8", "model/gltf+json"],
    // Parameter mit Semikolon in Anführungszeichen ändern nichts: Es zählt der Teil vor dem ersten `;`.
    ['application/vnd.api+json; profile="a;b"', "application/vnd.api+json"],
    ["application/x-blender", "application/x-blender"],
  ])("%j → %s", (value, expected) => {
    expect(normalizeMime(value)).toBe(expected);
  });

  test.each([
    [undefined],
    [null],
    [""],
    ["   "],
    [";"],
    ["; charset=binary"],
    ["image"],
    ["image/"],
    ["/png"],
    ["image/png/extra"],
    ["ima ge/png"],
    ["bild/pñg"],
    [`a/${"b".repeat(300)}`],
  ])("%j → application/octet-stream", (value) => {
    expect(normalizeMime(value)).toBe("application/octet-stream");
  });

  test("ist idempotent", () => {
    for (const value of ["Image/PNG; charset=binary", "", "x", "text/plain"]) {
      expect(normalizeMime(normalizeMime(value))).toBe(normalizeMime(value));
    }
  });
});

describe("gltfFormat und isGltf", () => {
  const file = (path: string, mime = "application/octet-stream") => ({ path, mime });

  test.each([
    // Die Endung entscheidet, in jeder Schreibweise und mit Verzeichnis.
    ["hull.glb", "application/octet-stream", "glb"],
    ["models/Hull.GLTF", "application/octet-stream", "gltf"],
    ["hull.glb", "model/gltf+json", "glb"],
    // Ohne passende Endung der MIME-Typ, auch mit Parametern und in anderer Schreibweise.
    ["hull.bin", "model/gltf-binary", "glb"],
    ["hull", "Model/glTF+JSON; charset=utf-8", "gltf"],
    ["hull.glb.bak", "model/gltf-binary", "glb"],
  ])("%s mit %s ist %s", (path, mime, format) => {
    expect(gltfFormat(file(path, mime))).toBe(format);
    expect(isGltf(file(path, mime))).toBe(true);
  });

  test.each([
    ["hull.blend", "application/x-blender"],
    ["hull.obj", "model/obj"],
    ["hull.glb.bak", "application/octet-stream"],
    ["glb", "application/octet-stream"],
    ["hull.png", "image/png"],
    ["hull", ""],
  ])("%s mit %j ist kein glTF", (path, mime) => {
    expect(gltfFormat(file(path, mime))).toBeUndefined();
    expect(isGltf(file(path, mime))).toBe(false);
  });
});

describe("deriveAssetType", () => {
  test.each([
    ["image/png", "a.png", "image"],
    ["model/gltf-binary", "a.glb", "model"],
    ["application/octet-stream", "schiff.blend", "model"],
    ["video/mp4", "a.mp4", "video"],
    ["audio/wav", "a.wav", "audio"],
    ["application/octet-stream", "szene.tscn", "text"],
    ["application/octet-stream", "README.markdown", "text"],
    ["application/octet-stream", "README.MD", "text"],
    ["application/json", "a.json", "text"],
    ["application/zip", "a.zip", "other"],
    // Parameter und Schreibweise des MIME-Typs zählen nicht.
    ["image/png; charset=binary", "a.dat", "image"],
    ["Application/JSON; charset=utf-8", "a.dat", "text"],
    ["MODEL/GLTF-BINARY", "a.bin", "model"],
    ["", "a.md", "text"],
    ["", "a.dat", "other"],
  ])("%j %s → %s", (mime, path, type) => {
    expect(deriveAssetType(mime, path)).toBe(type);
  });

  // Ein Browser nennt für `.flac` unter Windows oft keinen Typ, `curl -T` schickt `application/octet-stream`.
  const AUDIO_FILES = ["a.flac", "a.wav", "a.mp3", "a.ogg", "a.oga", "a.opus", "a.m4a", "a.aac"];
  test.each(
    AUDIO_FILES.flatMap((path) => [
      ["", path],
      ["application/octet-stream", path],
      ["application/octet-stream", path.replace("a.", "Laut.Take 2.").toUpperCase()],
    ]),
  )("%j %s → audio", (mime, path) => {
    expect(deriveAssetType(mime, path)).toBe("audio");
  });

  test.each([
    ["audio/x-flac", "a.dat"],
    ["audio/x-wav", "a.dat"],
    ["audio/flac", "a"],
    ["Audio/MPEG; charset=binary", "a.bin"],
  ])("%j %s → audio", (mime, path) => {
    expect(deriveAssetType(mime, path)).toBe("audio");
  });

  test("ein genannter anderer Typ gewinnt über die Audio-Endung", () => {
    expect(deriveAssetType("video/ogg", "a.ogg")).toBe("video");
    expect(deriveAssetType("application/zip", "a.wav")).toBe("other");
    expect(deriveAssetType("", "wav")).toBe("other");
    expect(deriveAssetType("", "ordner.flac/datei")).toBe("other");
  });
});

describe("audioMimeOf", () => {
  test.each([
    ["take.flac", "audio/flac"],
    ["TAKE.WAV", "audio/wav"],
    ["a.mp3", "audio/mpeg"],
    ["a.ogg", "audio/ogg"],
    ["a.oga", "audio/ogg"],
    ["a.opus", "audio/ogg"],
    ["a.m4a", "audio/mp4"],
    ["a.aac", "audio/aac"],
    ["sounds/a.b.flac", "audio/flac"],
  ])("%s → %s", (path, mime) => {
    expect(audioMimeOf(path)).toBe(mime);
  });

  test.each(["a.png", "flac", "a.", "a.toString", "a.constructor", ""])(
    "%j → undefined",
    (path) => {
      expect(audioMimeOf(path)).toBeUndefined();
    },
  );
});

describe("PROJECT_COLORS (ADR 0029)", () => {
  test("zehn verschiedene Schlüssel, in der Reihenfolge der Vergabe", () => {
    expect(PROJECT_COLORS).toEqual([
      "amber",
      "teal",
      "violet",
      "cobalt",
      "rose",
      "sky",
      "orchid",
      "moss",
      "olive",
      "brick",
    ]);
    expect(new Set(PROJECT_COLORS).size).toBe(10);
  });
});

describe("nextProjectColor (ADR 0029)", () => {
  const next = (...used: ProjectColor[]) => nextProjectColor(used);

  test("ohne Projekte die erste Farbe, danach die nächste in der Reihenfolge", () => {
    expect(next()).toBe("amber");
    expect(next("amber")).toBe("teal");
    expect(next("amber", "teal")).toBe("violet");
    // Eins nach dem anderen vergeben: jede Farbe genau einmal, in der Reihenfolge der Palette.
    const used: ProjectColor[] = [];
    for (const color of PROJECT_COLORS) {
      expect(nextProjectColor(used)).toBe(color);
      used.push(color);
    }
  });

  test("Lücken: die erste Farbe der Reihenfolge, die niemand benutzt, nicht die nach der letzten", () => {
    expect(next("teal")).toBe("amber");
    expect(next("amber", "violet")).toBe("teal");
    expect(next("amber", "teal", "cobalt")).toBe("violet");
    expect(next("brick")).toBe("amber");
    // Auch eine mehrfach benutzte Farbe ist benutzt, und die Reihenfolge der Liste ist gleichgültig.
    expect(next("teal", "teal", "amber", "amber", "violet")).toBe("cobalt");
    expect(next("violet", "amber", "teal")).toBe("cobalt");
  });

  test("alle vergeben: die am seltensten benutzte, bei Gleichstand die frühere der Reihenfolge", () => {
    expect(nextProjectColor(PROJECT_COLORS)).toBe("amber");
    expect(next(...PROJECT_COLORS, "amber")).toBe("teal");
    expect(next(...PROJECT_COLORS, "amber", "teal")).toBe("violet");
    // Alle zweimal, nur `moss` einmal: die seltenste, auch wenn sie spät in der Reihenfolge steht.
    const twice = PROJECT_COLORS.flatMap((color) => (color === "moss" ? [color] : [color, color]));
    expect(nextProjectColor(twice)).toBe("moss");
    // Zwei gleich seltene (`sky` und `olive` einmal, die übrigen zweimal): die frühere.
    const tie = PROJECT_COLORS.flatMap((color) =>
      color === "sky" || color === "olive" ? [color] : [color, color],
    );
    expect(nextProjectColor(tie)).toBe("sky");
  });

  test("verändert die Eingabe nicht", () => {
    const used: readonly ProjectColor[] = Object.freeze(["teal", "amber", "teal"]);
    expect(nextProjectColor(used)).toBe("violet");
    expect(used).toEqual(["teal", "amber", "teal"]);
  });
});
