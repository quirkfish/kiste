import type { VersionFile } from "@quirkfish/kiste-api";
import { expect, test } from "vitest";
import { isText, languageOf } from "@/lib/text-source";
import { hit, version } from "./test-utils";

const file = (path: string, mime = "application/octet-stream"): VersionFile => ({
  path,
  sha256: "a".repeat(64),
  role: "main",
  size: 100,
  mime,
});

test("languageOf: the extension decides the language, even when the server only has a generic MIME type", () => {
  expect(languageOf(file("level.tscn"))).toBe("gdresource");
  expect(languageOf(file("materials/ship.tres", "text/plain"))).toBe("gdresource");
  expect(languageOf(file("player.gd"))).toBe("gdscript");
  expect(languageOf(file("notes.md", "text/plain"))).toBe("markdown");
  expect(languageOf(file("README.markdown"))).toBe("markdown");
  expect(languageOf(file("config.json", "text/plain"))).toBe("json");
  expect(languageOf(file("ci.yml"))).toBe("yaml");
  expect(languageOf(file("ci.yaml", "text/plain"))).toBe("yaml");
  expect(languageOf(file("scene.xml"))).toBe("xml");
  expect(languageOf(file("table.csv"))).toBe("csv");
  expect(languageOf(file("note.txt", "application/json"))).toBe("plaintext");
});

test("languageOf: the extension's case does not matter, only the last extension counts", () => {
  expect(languageOf(file("LEVEL.TSCN"))).toBe("gdresource");
  expect(languageOf(file("data.json.txt"))).toBe("plaintext");
  expect(languageOf(file("archive.tar.json"))).toBe("json");
});

test("languageOf: without a known extension the MIME type gives a hint, also with parameters", () => {
  expect(languageOf(file("data", "application/json; charset=utf-8"))).toBe("json");
  expect(languageOf(file("data", "application/vnd.api+json"))).toBe("json");
  expect(languageOf(file("data", "text/markdown"))).toBe("markdown");
  expect(languageOf(file("data", "TEXT/X-MARKDOWN"))).toBe("markdown");
  expect(languageOf(file("data", "application/x-yaml"))).toBe("yaml");
  expect(languageOf(file("data", "text/yaml"))).toBe("yaml");
  expect(languageOf(file("data", "application/xml"))).toBe("xml");
  expect(languageOf(file("data", "application/rss+xml"))).toBe("xml");
  expect(languageOf(file("data", "text/csv"))).toBe("csv");
  expect(languageOf(file("data", "text/plain"))).toBe("plaintext");
  expect(languageOf(file("data", "application/octet-stream"))).toBe("plaintext");
  expect(languageOf(file("Makefile", "text/x-makefile"))).toBe("plaintext");
});

test("isText: text files by MIME type and extension, plus assets someone set to text", () => {
  const asset = hit("moonbase", "Notes", { type: "other" });
  const shows = (path: string, mime: string, type: "text" | "other" | "image" = "other") =>
    isText({ ...asset, type }, version(asset.id, 1, { files: [file(path, mime)] }));

  expect(shows("notes.txt", "text/plain")).toBe(true);
  expect(shows("config.json", "application/json")).toBe(true);
  expect(shows("level.tscn", "application/octet-stream")).toBe(true);
  expect(shows("player.gd", "application/octet-stream")).toBe(true);
  expect(shows("data", "text/csv; charset=utf-8")).toBe(true);
  // Source code in other languages too: it stays text, without highlighting.
  expect(shows("main.py", "text/x-python")).toBe(true);

  expect(shows("ship.zip", "application/zip")).toBe(false);
  expect(shows("clip.mp4", "video/mp4")).toBe(false);
  // If someone set the asset to "text", the viewer shows it, whatever the file is.
  expect(shows("log.dat", "application/octet-stream", "text")).toBe(true);
});

test("isText: not without a main file", () => {
  const asset = hit("moonbase", "Notes", { type: "text" });
  expect(isText(asset, version(asset.id, 1, { files: [] }))).toBe(false);
});
