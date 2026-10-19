import type { VersionFile } from "@kiste/api";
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

test("languageOf: die Endung bestimmt die Sprache, auch wenn der Server nur einen allgemeinen MIME-Typ hat", () => {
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

test("languageOf: Groß- und Kleinschreibung der Endung ist egal, nur die letzte Endung zählt", () => {
  expect(languageOf(file("LEVEL.TSCN"))).toBe("gdresource");
  expect(languageOf(file("data.json.txt"))).toBe("plaintext");
  expect(languageOf(file("archive.tar.json"))).toBe("json");
});

test("languageOf: ohne bekannte Endung gibt der MIME-Typ einen Hinweis, auch mit Parametern", () => {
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

test("isText: Textdateien nach MIME-Typ und Endung, dazu Assets, die jemand auf Text gestellt hat", () => {
  const asset = hit("space-boys", "Notes", { type: "other" });
  const shows = (path: string, mime: string, type: "text" | "other" | "image" = "other") =>
    isText({ ...asset, type }, version(asset.id, 1, { files: [file(path, mime)] }));

  expect(shows("notes.txt", "text/plain")).toBe(true);
  expect(shows("config.json", "application/json")).toBe(true);
  expect(shows("level.tscn", "application/octet-stream")).toBe(true);
  expect(shows("player.gd", "application/octet-stream")).toBe(true);
  expect(shows("data", "text/csv; charset=utf-8")).toBe(true);
  // Auch Quelltext anderer Sprachen: Er bleibt Text, ohne Hervorhebung.
  expect(shows("main.py", "text/x-python")).toBe(true);

  expect(shows("ship.zip", "application/zip")).toBe(false);
  expect(shows("clip.mp4", "video/mp4")).toBe(false);
  // Hat jemand das Asset auf „Text“ gestellt, zeigt der Viewer es, was immer die Datei ist.
  expect(shows("log.dat", "application/octet-stream", "text")).toBe(true);
});

test("isText: ohne Hauptdatei nicht", () => {
  const asset = hit("space-boys", "Notes", { type: "text" });
  expect(isText(asset, version(asset.id, 1, { files: [] }))).toBe(false);
});
