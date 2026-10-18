// Werte aus den Metadaten einer Version für die Detailseite. `metadata` und `provenance` sind frei
// befüllbar (Agenten setzen sie per API), auch `metadata.auto` kann der Nutzer überschreiben: Alles
// wird deshalb defensiv gelesen, statt einem Typ zu vertrauen.
import type { Version, VersionFile } from "@kiste/api";
import { formatBytes } from "@/lib/format";

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);
const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** Hauptdatei einer Version (jede hat genau eine; die erste Datei als Notnagel). */
export const mainFile = (version: Version): VersionFile | undefined =>
  version.files.find((file) => file.role === "main") ?? version.files[0];

/** Die Bezeichner der automatisch gelesenen Werte; die Oberfläche übersetzt sie. */
export const FACT_KEYS = [
  "size",
  "format",
  "dimensions",
  "triangles",
  "meshes",
  "materials",
  "textures",
  "animations",
  "boundingBox",
  "tool",
  "model",
  "seed",
  "steps",
  "sampler",
  "cfg",
] as const;
export type FactKey = (typeof FACT_KEYS)[number];
export type Fact = { key: FactKey; value: string };

const TOOLS: Record<string, string> = { comfyui: "ComfyUI", a1111: "Automatic1111" };

/**
 * Automatisch ausgelesene Werte (F-5) lesbar aufbereitet: Größe und Format der Hauptdatei, Bildgröße,
 * Kennzahlen eines 3D-Modells und die Einstellungen der KI-Erzeugung. Was fehlt, erscheint nicht.
 */
export function autoFacts(version: Version, locale?: string): Fact[] {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const auto = record(version.metadata.auto);
  const image = record(auto.image);
  const model = record(auto.model);
  const generator = record(auto.generator);
  const main = mainFile(version);
  const facts: Fact[] = [];
  const add = (key: FactKey, value: string | number | undefined) => {
    if (value !== undefined) {
      facts.push({ key, value: typeof value === "number" ? number.format(value) : value });
    }
  };

  const [width, height] = [num(image.width), num(image.height)];
  add("format", text(image.format)?.toUpperCase() ?? main?.mime);
  add(
    "dimensions",
    width && height ? `${number.format(width)} × ${number.format(height)} px` : undefined,
  );

  add("triangles", num(model.triangles));
  add("meshes", num(model.meshes));
  add("materials", num(model.materials));
  add("textures", num(model.textures));
  add("animations", num(model.animations));
  const size = record(model.boundingBox).size;
  if (Array.isArray(size) && size.length === 3 && size.every((v) => num(v) !== undefined)) {
    add("boundingBox", `${size.map((v) => number.format(v)).join(" × ")} m`);
  }

  const tool = text(generator.tool);
  add("tool", tool && (TOOLS[tool] ?? tool));
  add("model", text(generator.model));
  // Seeds über 2^53 stehen als Text da, sonst würden sie gerundet.
  const seed = num(generator.seed);
  add("seed", seed === undefined ? text(generator.seed) : String(seed));
  add("steps", num(generator.steps));
  add("sampler", text(generator.sampler));
  add("cfg", num(generator.cfg));

  // Die Größe steht vorn: Sie gilt für jede Datei, auch wenn nichts ausgelesen werden konnte.
  if (main) facts.unshift({ key: "size", value: formatBytes(main.size, locale) });
  return facts;
}

/** Prompt und Negativ-Prompt: aus der KI-Erzeugung der Datei, sonst vom Agenten in der Herkunft gesetzt. */
export function promptOf(version: Version): { prompt?: string; negativePrompt?: string } {
  const generator = record(record(version.metadata.auto).generator);
  return {
    prompt: text(generator.prompt) ?? text(version.provenance.prompt),
    negativePrompt: text(generator.negativePrompt),
  };
}

/** Hinweise des Auslesens, z. B. „Datei zu groß“; sie erklären, warum Werte fehlen. */
export function metadataWarnings(version: Version): string[] {
  const warnings = record(version.metadata.auto).warnings;
  return Array.isArray(warnings) ? warnings.filter((w): w is string => text(w) !== undefined) : [];
}

/** Freie Metadaten ohne die automatisch gelesenen; `undefined`, wenn es keine gibt. */
export function freeMetadata(version: Version): Json | undefined {
  const { auto: _, ...free } = version.metadata;
  return Object.keys(free).length > 0 ? free : undefined;
}

/** Lesbares JSON für die Anzeige; als Text, nie als HTML. */
export const prettyJson = (value: unknown) => JSON.stringify(value, null, 2);
