import type { RenditionList, VersionFile } from "@kiste/api";
import { describe, expect, test } from "vitest";
import { sessionSource } from "@/lib/asset-source";
import { allowedUrl, isModel, type ModelSource, modelSource } from "@/lib/model-source";
import { hit, version } from "./test-utils";

const ASSET = hit("space-boys", "Hull", { type: "model" });
const SOURCE = sessionSource(ASSET.id, 2);
const file = (path: string, mime = "application/octet-stream"): VersionFile => ({
  path,
  sha256: "a".repeat(64),
  role: "main",
  size: 4096,
  mime,
});
const withFile = (path: string, mime?: string) =>
  version(ASSET.id, 2, { files: [file(path, mime)] });
const PREVIEW = "b".repeat(64);
const renditions = (...kinds: string[]): RenditionList => ({
  status: "done",
  items: kinds.map((kind, i) => ({
    kind,
    sha256: i === 0 ? PREVIEW : "c".repeat(64),
    source: "uploaded",
    size: 896,
    mime: "model/gltf-binary",
  })),
});

describe("isModel", () => {
  test("glTF und andere Modellformate und Assets vom Typ Modell gehören in den 3D-Viewer", () => {
    const other = { ...ASSET, type: "other" as const };
    expect(isModel(other, withFile("hull.glb"))).toBe(true);
    expect(isModel(other, withFile("ship.blend"))).toBe(true);
    expect(isModel(other, withFile("ship.fbx"))).toBe(true);
    expect(isModel(other, withFile("ship.bin", "model/stl;charset=binary"))).toBe(true);
    // Unbekannte Endung, aber vom Nutzer als Modell eingeordnet (etwa eine Maya-Szene mit Vorschau).
    expect(isModel(ASSET, withFile("ship.ma"))).toBe(true);
    expect(isModel(other, withFile("ship.ma"))).toBe(false);
    expect(isModel(other, withFile("notes.txt", "text/plain"))).toBe(false);
  });
});

describe("modelSource", () => {
  test("glTF als Hauptdatei: die Datei selbst; externe Dateien dürfen aus derselben Version kommen", () => {
    expect(modelSource(SOURCE, withFile("models/hull v2.gltf"), undefined)).toEqual({
      url: `/api/v1/assets/${ASSET.id}/versions/2/files/models/hull%20v2.gltf`,
      base: `/api/v1/assets/${ASSET.id}/versions/2/files/`,
      preview: false,
    });
    // Auch wenn eine Vorschau mitkam, zeigt der Viewer das glTF selbst.
    expect(modelSource(SOURCE, withFile("hull.glb"), renditions("preview-glb"))?.preview).toBe(
      false,
    );
  });

  test("OBJ und STL als Hauptdatei: die Datei selbst, auch mit Vorschau; ein OBJ darf MTL und Texturen der Version laden", () => {
    expect(modelSource(SOURCE, withFile("nystral mini.obj"), undefined)).toEqual({
      url: `/api/v1/assets/${ASSET.id}/versions/2/files/nystral%20mini.obj`,
      base: `/api/v1/assets/${ASSET.id}/versions/2/files/`,
      preview: false,
      format: "obj",
    });
    expect(modelSource(SOURCE, withFile("mini.STL"), renditions("preview-glb"))).toEqual({
      url: `/api/v1/assets/${ASSET.id}/versions/2/files/mini.STL`,
      preview: false,
      format: "stl",
    });
    expect(modelSource(SOURCE, withFile("mini.bin", "model/obj"), undefined)?.format).toBe("obj");
  });

  test("anderes Modellformat: die Rendition preview-glb, ohne sie nichts", () => {
    const blend = withFile("ship.blend", "application/x-blender");
    expect(modelSource(SOURCE, blend, renditions("thumb-256", "preview-glb"))).toEqual({
      url: "/api/v1/blobs/cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      preview: true,
    });
    expect(modelSource(SOURCE, blend, renditions("preview-glb"))).toEqual({
      url: `/api/v1/blobs/${PREVIEW}`,
      preview: true,
    });
    expect(modelSource(SOURCE, blend, renditions("thumb-256", "thumb-1024"))).toBeUndefined();
    expect(modelSource(SOURCE, blend, undefined)).toBeUndefined();
  });
});

describe("allowedUrl", () => {
  const ORIGIN = "https://kiste.example";
  const FILES = "/api/v1/assets/a1/versions/2/files/";
  const gltf: ModelSource = { url: `${FILES}models/hull.gltf`, base: FILES, preview: false };
  const preview: ModelSource = { url: `/api/v1/blobs/${PREVIEW}`, preview: true };
  const allowed = (url: string, source = gltf) => allowedUrl(url, source, ORIGIN);

  test("Dateien derselben Version, auch über ../ innerhalb der Version", () => {
    expect(allowed(`${FILES}models/hull.gltf`)).toBe(`${ORIGIN}${FILES}models/hull.gltf`);
    expect(allowed(`${FILES}models/textures/hull%20paint.png`)).toBe(
      `${ORIGIN}${FILES}models/textures/hull%20paint.png`,
    );
    expect(allowed(`${FILES}models/../shared/hull.bin`)).toBe(`${ORIGIN}${FILES}shared/hull.bin`);
    expect(allowed(`${ORIGIN}${FILES}hull.bin`)).toBe(`${ORIGIN}${FILES}hull.bin`);
  });

  test("eingebettete Daten bleiben, wie sie sind", () => {
    expect(allowed("data:application/octet-stream;base64,AAAA")).toBe(
      "data:application/octet-stream;base64,AAAA",
    );
    expect(allowed(`blob:${ORIGIN}/0b6e`)).toBe(`blob:${ORIGIN}/0b6e`);
  });

  test("fremde Hosts und andere Pfade des Servers sind gesperrt", () => {
    expect(allowed("https://cdn.example.com/hull.png")).toBeUndefined();
    expect(allowed("//cdn.example.com/hull.png")).toBeUndefined();
    expect(
      allowed("http://kiste.example/api/v1/assets/a1/versions/2/files/hull.bin"),
    ).toBeUndefined();
    // Aus der Version heraus: andere Version, Renditions, beliebige API-Pfade.
    expect(allowed(`${FILES}../../1/files/hull.bin`)).toBeUndefined();
    expect(allowed(`${FILES}models/../../renditions`)).toBeUndefined();
    expect(allowed(`${FILES}%2e%2e/%2e%2e/renditions`)).toBeUndefined();
    expect(allowed("/api/v1/auth/me")).toBeUndefined();
    // Ein Präfix, das nur so aussieht.
    expect(allowed("/api/v1/assets/a1/versions/2/files-other/hull.bin")).toBeUndefined();
  });

  test("die Vorschau lädt nur sich selbst; eine .glb bringt alles mit", () => {
    expect(allowed(preview.url, preview)).toBe(`${ORIGIN}${preview.url}`);
    expect(allowed("/api/v1/blobs/textures.png", preview)).toBeUndefined();
    expect(allowed(`${FILES}hull.bin`, preview)).toBeUndefined();
  });
});
