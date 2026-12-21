// When the text viewer shows a version (F-32) and which language it assigns to the file.
// No Shiki and no react-markdown: the viewer selection needs this in the main bundle already.

import { deriveAssetType, normalizeMime } from "@kiste/core";
import type { Asset, VersionFile } from "@quirkfish/kiste-api";
import { mainFile } from "@/lib/version-info";

/** The text viewer loads at most this much of a file; the rest is available as a download. */
export const TEXT_LIMIT = 1024 * 1024;

/** The languages the text viewer distinguishes; `plaintext` stays without highlighting. */
export const TEXT_LANGUAGES = [
  "plaintext",
  "markdown",
  "json",
  "yaml",
  "gdresource",
  "gdscript",
  "xml",
  "csv",
] as const;
export type TextLanguage = (typeof TEXT_LANGUAGES)[number];

const BY_EXTENSION: Record<string, TextLanguage> = {
  txt: "plaintext",
  md: "markdown",
  markdown: "markdown",
  json: "json",
  yml: "yaml",
  yaml: "yaml",
  // Godot resources: scenes and other resources share a text format; `.gd` is GDScript.
  tscn: "gdresource",
  tres: "gdresource",
  gd: "gdscript",
  xml: "xml",
  csv: "csv",
};

/** Hints from the MIME type when the extension says nothing. The server stores the type as it came. */
const BY_MIME: [RegExp, TextLanguage][] = [
  [/^text\/(x-)?markdown$/, "markdown"],
  [/^application\/(.+\+)?json$/, "json"],
  [/^(application|text)\/((x-)?yaml|.+\+yaml)$/, "yaml"],
  [/^(application|text)\/(.+\+)?xml$/, "xml"],
  [/^text\/csv$/, "csv"],
];

/**
 * The language of a file. The extension decides, the MIME type is only a hint: for `.tscn`, `.gd` or `.yaml` the server
 * often only has a generic type (`application/octet-stream`, `text/plain`).
 */
export function languageOf(file: Pick<VersionFile, "path" | "mime">): TextLanguage {
  const extension = /\.([^./]+)$/.exec(file.path)?.[1]?.toLowerCase();
  const byExtension = extension ? BY_EXTENSION[extension] : undefined;
  if (byExtension) return byExtension;
  const mime = normalizeMime(file.mime);
  return BY_MIME.find(([pattern]) => pattern.test(mime))?.[1] ?? "plaintext";
}

/**
 * Does the version belong in the text viewer? Yes for text files (by MIME type and extension, the same way the asset type
 * `text` is derived) and for assets someone set to "Text". The viewer detects a binary file while loading and then shows
 * the file info.
 */
export function isText(
  asset: Pick<Asset, "type">,
  version: { files: readonly Pick<VersionFile, "path" | "mime" | "role">[] },
): boolean {
  const file = mainFile(version);
  if (!file) return false;
  return asset.type === "text" || deriveAssetType(file.mime, file.path) === "text";
}
