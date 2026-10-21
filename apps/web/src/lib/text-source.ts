// Wann der Text-Viewer eine Version zeigt (F-32) und welche Sprache er der Datei zuordnet.
// Ohne Shiki und react-markdown: Die Auswahl des Viewers braucht das schon im Haupt-Bundle.
import type { Asset, VersionFile } from "@kiste/api";
import { deriveAssetType, normalizeMime } from "@kiste/core";
import { mainFile } from "@/lib/version-info";

/** So viel einer Datei lädt der Text-Viewer höchstens; den Rest gibt es als Download. */
export const TEXT_LIMIT = 1024 * 1024;

/** Die Sprachen, die der Text-Viewer unterscheidet; `plaintext` bleibt ohne Hervorhebung. */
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
  // Godot-Ressourcen: Szenen und andere Ressourcen teilen ein Textformat; `.gd` ist GDScript.
  tscn: "gdresource",
  tres: "gdresource",
  gd: "gdscript",
  xml: "xml",
  csv: "csv",
};

/** Hinweise aus dem MIME-Typ, wenn die Endung nichts sagt. Der Server speichert den Typ, wie er kam. */
const BY_MIME: [RegExp, TextLanguage][] = [
  [/^text\/(x-)?markdown$/, "markdown"],
  [/^application\/(.+\+)?json$/, "json"],
  [/^(application|text)\/((x-)?yaml|.+\+yaml)$/, "yaml"],
  [/^(application|text)\/(.+\+)?xml$/, "xml"],
  [/^text\/csv$/, "csv"],
];

/**
 * Die Sprache einer Datei. Die Endung entscheidet, der MIME-Typ ist nur ein Hinweis: Der Server hält für
 * `.tscn`, `.gd` oder `.yaml` oft nur einen allgemeinen Typ (`application/octet-stream`, `text/plain`).
 */
export function languageOf(file: Pick<VersionFile, "path" | "mime">): TextLanguage {
  const extension = /\.([^./]+)$/.exec(file.path)?.[1]?.toLowerCase();
  const byExtension = extension ? BY_EXTENSION[extension] : undefined;
  if (byExtension) return byExtension;
  const mime = normalizeMime(file.mime);
  return BY_MIME.find(([pattern]) => pattern.test(mime))?.[1] ?? "plaintext";
}

/**
 * Gehört die Version in den Text-Viewer? Ja bei Textdateien (nach MIME-Typ und Endung, wie der Asset-Typ
 * `text` entsteht) und bei Assets, die jemand auf „Text“ gestellt hat. Was sich als Binärdatei entpuppt,
 * erkennt der Viewer beim Laden und zeigt dann die Dateiinfo.
 */
export function isText(
  asset: Pick<Asset, "type">,
  version: { files: readonly Pick<VersionFile, "path" | "mime" | "role">[] },
): boolean {
  const file = mainFile(version);
  if (!file) return false;
  return asset.type === "text" || deriveAssetType(file.mime, file.path) === "text";
}
