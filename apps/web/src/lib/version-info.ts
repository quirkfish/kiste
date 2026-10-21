// Werte aus den Metadaten einer Version für die Detailseite. `metadata` und `provenance` sind frei
// befüllbar (Agenten setzen sie per API), auch `metadata.auto` kann der Nutzer überschreiben: Alles
// wird deshalb defensiv gelesen, statt einem Typ zu vertrauen.
import type { Notice, Version, VersionFile } from "@kiste/api";
import { normalizeMime, PREVIEW_GLB_KIND } from "@kiste/core";
import { formatBytes } from "@/lib/format";
import { noticeOf } from "@/lib/notices";

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);
const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** Hauptdatei einer Version (jede hat genau eine; die erste Datei als Notnagel). */
export const mainFile = <F extends Pick<VersionFile, "role">>(version: {
  files: readonly F[];
}): F | undefined => version.files.find((file) => file.role === "main") ?? version.files[0];

/** Ist es ein SVG (Vektorbild)? Parameter und Schreibweise des MIME-Typs zählen nicht (`normalizeMime`). */
export const isSvg = (mime: string) => normalizeMime(mime) === "image/svg+xml";

/** Bildformate, die der Bild-Viewer zeigt (F-30): Der Browser stellt sie als `<img>` dar. */
const VIEWABLE_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
];

/** Die Hauptdatei, wenn sie ein Bild ist, das der Viewer zeigen kann (nach ihrem Typ, nicht nach dem Asset-Typ). */
export const viewableImage = <F extends Pick<VersionFile, "role" | "mime">>(version: {
  files: readonly F[];
}): F | undefined => {
  const file = mainFile(version);
  return file && VIEWABLE_IMAGE_TYPES.includes(normalizeMime(file.mime)) ? file : undefined;
};

/**
 * Kennzahlen eines 3D-Modells laut ausgelesenen Metadaten (glTF): Dreiecke und Kantenlängen der Bounding Box in Metern.
 * `fromPreview`: Sie stammen aus der mitgelieferten Vorschau (`preview-glb`), weil die Hauptdatei kein glTF ist; sie
 * beschreiben dann die Vorschau, nicht die Hauptdatei.
 */
export function modelStats(version: Pick<Version, "metadata">): {
  triangles?: number;
  size?: [number, number, number];
  fromPreview: boolean;
} {
  const model = record(record(version.metadata.auto).model);
  const size = record(model.boundingBox).size;
  const valid = Array.isArray(size) && size.length === 3 && size.every((v) => num(v) !== undefined);
  return {
    triangles: num(model.triangles),
    size: valid ? (size as [number, number, number]) : undefined,
    fromPreview: model.source === PREVIEW_GLB_KIND,
  };
}

/**
 * Kantenlängen in Metern lesbar, z. B. `2 × 1 × 0.5 m`. Zwei Nachkommastellen, bei kleinen Maßen aber mindestens
 * zwei signifikante Stellen: Ein Bauteil von 4 mm wird zu `0.004 m`, nicht zu `0 m`.
 */
export const formatMeters = (size: readonly number[], locale?: string) => {
  const number = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 2,
    maximumSignificantDigits: 2,
    roundingPriority: "morePrecision",
  });
  return `${size.map((v) => number.format(v)).join(" × ")} m`;
};

/** Breite und Höhe laut ausgelesenen Metadaten; `undefined`, wenn sie fehlen. */
export function imageSize(
  version: Pick<Version, "metadata">,
): { width: number; height: number } | undefined {
  const image = record(record(version.metadata.auto).image);
  const [width, height] = [num(image.width), num(image.height)];
  return width && height ? { width, height } : undefined;
}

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
  "modelSource",
  "hiddenNodes",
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
 * Kennzahlen eines 3D-Modells (mit `modelSource`, wenn sie aus der Vorschau stammen) und die Einstellungen der
 * KI-Erzeugung. Was fehlt, erscheint nicht.
 */
export function autoFacts(version: Version, locale?: string): Fact[] {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const auto = record(version.metadata.auto);
  const model = record(auto.model);
  const generator = record(auto.generator);
  const main = mainFile(version);
  const facts: Fact[] = [];
  const add = (key: FactKey, value: string | number | undefined) => {
    if (value !== undefined) {
      facts.push({ key, value: typeof value === "number" ? number.format(value) : value });
    }
  };

  const dimensions = imageSize(version);
  add("format", text(record(auto.image).format)?.toUpperCase() ?? main?.mime);
  add(
    "dimensions",
    dimensions
      ? `${number.format(dimensions.width)} × ${number.format(dimensions.height)} px`
      : undefined,
  );

  const stats = modelStats(version);
  add("triangles", stats.triangles);
  add("meshes", num(model.meshes));
  add("materials", num(model.materials));
  add("textures", num(model.textures));
  add("animations", num(model.animations));
  add("boundingBox", stats.size && formatMeters(stats.size, locale));
  // Aus der Vorschau gemessen, nicht an der Hauptdatei (`.blend`): Sonst läsen sich die Werte oben (neben dem Format der
  // Hauptdatei) als deren Eigenschaften. Der Wert ist der Name der Rendition, wie ihn auch die API und die CLI kennen.
  add("modelSource", stats.fromPreview ? PREVIEW_GLB_KIND : undefined);
  // Kollisions- und Hilfsformen, die der Viewer ausblendet und die Kennzahlen oben nicht enthalten (#272).
  add("hiddenNodes", num(model.hiddenNodes));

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

/** Der Seed der KI-Erzeugung: vom Agenten in der Herkunft gesetzt, sonst aus der Datei gelesen; Seeds über 2^53 stehen als Text da. */
export function seedOf(version: Version): string | undefined {
  const generator = record(record(version.metadata.auto).generator);
  const seed = [version.provenance.seed, generator.seed].find(
    (value) => num(value) !== undefined || text(value) !== undefined,
  );
  return seed === undefined ? undefined : String(seed);
}

/**
 * Hinweise des Auslesens, z. B. „Datei zu groß“; sie erklären, warum Werte fehlen. Als Codes (ADR 0011), bei älteren
 * Versionen als Sätze; anzeigen mit `noticeText`.
 */
export function metadataWarnings(version: Version): (Notice | string)[] {
  const warnings = record(version.metadata.auto).warnings;
  return Array.isArray(warnings)
    ? warnings.flatMap((w) => (typeof w === "string" && !text(w) ? [] : (noticeOf(w) ?? [])))
    : [];
}

/** Freie Metadaten ohne die automatisch gelesenen; `undefined`, wenn es keine gibt. */
export function freeMetadata(version: Version): Json | undefined {
  const { auto: _, ...free } = version.metadata;
  return Object.keys(free).length > 0 ? free : undefined;
}

/** Lesbares JSON für die Anzeige; als Text, nie als HTML. */
export const prettyJson = (value: unknown) => JSON.stringify(value, null, 2);
