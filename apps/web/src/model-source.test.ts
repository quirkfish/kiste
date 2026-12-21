import type { RenditionList, VersionFile } from "@quirkfish/kiste-api";
import { describe, expect, test } from "vitest";
import { sessionSource } from "@/lib/asset-source";
import { allowedUrl, isModel, type ModelSource, modelSource } from "@/lib/model-source";
import { hit, version } from "./test-utils";

const ASSET = hit("moonbase", "Hull", { type: "model" });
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
  test("glTF, other model formats and assets of type model belong in the 3D viewer", () => {
    const other = { ...ASSET, type: "other" as const };
    expect(isModel(other, withFile("hull.glb"))).toBe(true);
    expect(isModel(other, withFile("ship.blend"))).toBe(true);
    expect(isModel(other, withFile("ship.fbx"))).toBe(true);
    expect(isModel(other, withFile("ship.bin", "model/stl;charset=binary"))).toBe(true);
    // Unknown extension, but classified as a model by the user (say a Maya scene with a preview).
    expect(isModel(ASSET, withFile("ship.ma"))).toBe(true);
    expect(isModel(other, withFile("ship.ma"))).toBe(false);
    expect(isModel(other, withFile("notes.txt", "text/plain"))).toBe(false);
  });
});

describe("modelSource", () => {
  test("glTF as the main file: the file itself; external files may come from the same version", () => {
    expect(modelSource(SOURCE, withFile("models/hull v2.gltf"), undefined)).toEqual({
      url: `/api/v1/assets/${ASSET.id}/versions/2/files/models/hull%20v2.gltf`,
      base: `/api/v1/assets/${ASSET.id}/versions/2/files/`,
      preview: false,
    });
    // Even if a preview came along, the viewer shows the glTF itself.
    expect(modelSource(SOURCE, withFile("hull.glb"), renditions("preview-glb"))?.preview).toBe(
      false,
    );
  });

  test("OBJ and STL as the main file: the file itself, even with a preview; an OBJ may load MTL and textures of the version", () => {
    expect(modelSource(SOURCE, withFile("pilot mini.obj"), undefined)).toEqual({
      url: `/api/v1/assets/${ASSET.id}/versions/2/files/pilot%20mini.obj`,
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

  test("other model format: the preview-glb rendition, nothing without it", () => {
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

  test("files of the same version, also via ../ within the version", () => {
    expect(allowed(`${FILES}models/hull.gltf`)).toBe(`${ORIGIN}${FILES}models/hull.gltf`);
    expect(allowed(`${FILES}models/textures/hull%20paint.png`)).toBe(
      `${ORIGIN}${FILES}models/textures/hull%20paint.png`,
    );
    expect(allowed(`${FILES}models/../shared/hull.bin`)).toBe(`${ORIGIN}${FILES}shared/hull.bin`);
    expect(allowed(`${ORIGIN}${FILES}hull.bin`)).toBe(`${ORIGIN}${FILES}hull.bin`);
  });

  test("embedded data stays as it is", () => {
    expect(allowed("data:application/octet-stream;base64,AAAA")).toBe(
      "data:application/octet-stream;base64,AAAA",
    );
    expect(allowed(`blob:${ORIGIN}/0b6e`)).toBe(`blob:${ORIGIN}/0b6e`);
  });

  test("foreign hosts and other server paths are blocked", () => {
    expect(allowed("https://cdn.example.com/hull.png")).toBeUndefined();
    expect(allowed("//cdn.example.com/hull.png")).toBeUndefined();
    expect(
      allowed("http://kiste.example/api/v1/assets/a1/versions/2/files/hull.bin"),
    ).toBeUndefined();
    // Out of the version: another version, renditions, arbitrary API paths.
    expect(allowed(`${FILES}../../1/files/hull.bin`)).toBeUndefined();
    expect(allowed(`${FILES}models/../../renditions`)).toBeUndefined();
    expect(allowed(`${FILES}%2e%2e/%2e%2e/renditions`)).toBeUndefined();
    expect(allowed("/api/v1/auth/me")).toBeUndefined();
    // A prefix that only looks like it.
    expect(allowed("/api/v1/assets/a1/versions/2/files-other/hull.bin")).toBeUndefined();
  });

  test("the preview loads only itself; a .glb brings everything along", () => {
    expect(allowed(preview.url, preview)).toBe(`${ORIGIN}${preview.url}`);
    expect(allowed("/api/v1/blobs/textures.png", preview)).toBeUndefined();
    expect(allowed(`${FILES}hull.bin`, preview)).toBeUndefined();
  });
});
