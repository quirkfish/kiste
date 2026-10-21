import { describe, expect, test } from "vitest";
import { blobUrl, fileUrl, renditionsQuery } from "@/api";
import { sessionSource } from "@/lib/asset-source";

const ASSET_ID = "a-space-boys-hull";
const source = sessionSource(ASSET_ID, 3);

describe("sessionSource", () => {
  test("fileUrl: dieselbe Adresse wie das bisherige fileUrl, auch für Verzeichnis, Unterordner und Sonderzeichen", () => {
    for (const path of [
      "",
      "a.png",
      "textures/hull.png",
      "rumpf v2.glb",
      "Höhe#1?.png",
      "100%.png",
    ]) {
      expect(source.fileUrl(path)).toBe(fileUrl(ASSET_ID, 3, path));
    }
    // Das Verzeichnis endet mit `/`: die `base` eines `.gltf`.
    expect(source.fileUrl("")).toBe(`/api/v1/assets/${ASSET_ID}/versions/3/files/`);
    expect(source.fileUrl("Höhe#1?.png")).toBe(
      `/api/v1/assets/${ASSET_ID}/versions/3/files/H%C3%B6he%231%3F.png`,
    );
  });

  test("renditionUrl: dieselbe Adresse wie blobUrl", () => {
    const sha256 = "b".repeat(64);
    expect(source.renditionUrl({ kind: "thumb-1024", sha256, mime: "image/webp", size: 9 })).toBe(
      blobUrl(sha256),
    );
  });

  test("renditions: die bisherige Abfrage (Schlüssel, Nachfragen solange Jobs laufen)", () => {
    const options = source.renditions();
    const before = renditionsQuery(ASSET_ID, 3);
    expect(options.queryKey).toEqual(before.queryKey);
    expect(options.refetchInterval).toBe(before.refetchInterval);
  });

  test("fileKey: der Hash der Datei, unabhängig von Asset und Version", () => {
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

  test("ohne asset.id ist es ein Programmierfehler: Die Session-Quelle wirft", () => {
    expect(() => sessionSource(undefined, 1)).toThrow(/asset\.id/);
  });

  test("ohne Hash wirft die Session-Quelle statt eine falsche Adresse zu bauen", () => {
    expect(() => source.renditionUrl({ kind: "thumb-1024", mime: "image/webp", size: 9 })).toThrow(
      /sha256/,
    );
    expect(() =>
      source.fileKey({ path: "a.txt", role: "main", size: 1, mime: "text/plain" }),
    ).toThrow(/sha256/);
  });
});
