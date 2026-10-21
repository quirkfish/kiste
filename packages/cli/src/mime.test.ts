import { expect, test } from "vitest";
import { mimeOfPath } from "./mime.ts";

test.each([
  ["bild.png", "image/png"],
  ["Foto.JPG", "image/jpeg"],
  ["modell.glb", "model/gltf-binary"],
  ["szene.gltf", "model/gltf+json"],
  ["schiff.blend", "application/x-blender"],
  ["/pfad/mit.punkten/notiz.v2.md", "text/markdown"],
  ["README.markdown", "text/markdown"],
  ["take.flac", "audio/flac"],
  ["Take.WAV", "audio/wav"],
  ["stimme.opus", "audio/ogg"],
  ["loop.m4a", "audio/mp4"],
  ["ohne-endung", "application/octet-stream"],
  [".bashrc", "application/octet-stream"],
  ["archiv.unbekannt", "application/octet-stream"],
])("%s hat den MIME-Typ %s", (path, mime) => {
  expect(mimeOfPath(path)).toBe(mime);
});
