import { expect, test } from "vitest";
import { mimeOfPath } from "./mime.ts";

test.each([
  ["image.png", "image/png"],
  ["Photo.JPG", "image/jpeg"],
  ["model.glb", "model/gltf-binary"],
  ["scene.gltf", "model/gltf+json"],
  ["ship.blend", "application/x-blender"],
  ["/path/with.dots/note.v2.md", "text/markdown"],
  ["README.markdown", "text/markdown"],
  ["take.flac", "audio/flac"],
  ["Take.WAV", "audio/wav"],
  ["voice.opus", "audio/ogg"],
  ["loop.m4a", "audio/mp4"],
  ["no-extension", "application/octet-stream"],
  [".bashrc", "application/octet-stream"],
  ["archive.unknown", "application/octet-stream"],
])("%s has the MIME type %s", (path, mime) => {
  expect(mimeOfPath(path)).toBe(mime);
});
