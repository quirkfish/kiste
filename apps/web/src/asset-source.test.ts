import { describe, expect, test } from "vitest";
import { blobUrl, fileUrl, renditionsQuery } from "@/api";
import { sessionSource } from "@/lib/asset-source";

const ASSET_ID = "a-moonbase-hull";
const source = sessionSource(ASSET_ID, 3);

describe("sessionSource", () => {
  test("fileUrl: the same address as the existing fileUrl, also for directory, subfolder and special characters", () => {
    for (const path of [
      "",
      "a.png",
      "textures/hull.png",
      "hull v2.glb",
      // Umlaut, `#` and `?` on purpose: they must be percent-encoded.
      "Höhe#1?.png",
      "100%.png",
    ]) {
      expect(source.fileUrl(path)).toBe(fileUrl(ASSET_ID, 3, path));
    }
    // The directory ends with `/`: the `base` of a `.gltf`.
    expect(source.fileUrl("")).toBe(`/api/v1/assets/${ASSET_ID}/versions/3/files/`);
    expect(source.fileUrl("Höhe#1?.png")).toBe(
      `/api/v1/assets/${ASSET_ID}/versions/3/files/H%C3%B6he%231%3F.png`,
    );
  });

  test("renditionUrl: the same address as blobUrl", () => {
    const sha256 = "b".repeat(64);
    expect(source.renditionUrl({ kind: "thumb-1024", sha256, mime: "image/webp", size: 9 })).toBe(
      blobUrl(sha256),
    );
  });

  test("renditions: the existing query (key, polling while jobs run)", () => {
    const options = source.renditions();
    const before = renditionsQuery(ASSET_ID, 3);
    expect(options.queryKey).toEqual(before.queryKey);
    expect(options.refetchInterval).toBe(before.refetchInterval);
  });

  test("fileKey: the file's hash, independent of asset and version", () => {
    const file = {
      path: "notes.md",
      sha256: "c".repeat(64),
      role: "main",
      size: 5,
      mime: "text/markdown",
    } as const;
    expect(source.fileKey(file)).toEqual(["file-text", file.sha256]);
    expect(sessionSource("a-other", 7).fileKey(file)).toEqual(source.fileKey(file));
  });

  test("without asset.id it is a programming error: the session source throws", () => {
    expect(() => sessionSource(undefined, 1)).toThrow(/asset\.id/);
  });

  test("without a hash the session source throws instead of building a wrong address", () => {
    expect(() => source.renditionUrl({ kind: "thumb-1024", mime: "image/webp", size: 9 })).toThrow(
      /sha256/,
    );
    expect(() =>
      source.fileKey({ path: "a.txt", role: "main", size: 1, mime: "text/plain" }),
    ).toThrow(/sha256/);
  });
});
