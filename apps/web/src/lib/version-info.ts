// Values from a version's metadata for the detail page. `metadata` and `provenance` are free-form (agents set them via
// the API), and the user may overwrite `metadata.auto` too: everything is therefore read defensively instead of trusting
// a type.

import { normalizeMime, PREVIEW_GLB_KIND } from "@kiste/core";
import {
  type ModelOrientation,
  modelOrientationOf,
  sizeInMeters,
} from "@kiste/core/model-orientation";
import type { Notice, Version, VersionFile } from "@quirkfish/kiste-api";
import { formatBytes, formatDuration } from "@/lib/format";
import { noticeOf } from "@/lib/notices";

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);
const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** A version's main file (each has exactly one; the first file as a fallback). */
export const mainFile = <F extends Pick<VersionFile, "role">>(version: {
  files: readonly F[];
}): F | undefined => version.files.find((file) => file.role === "main") ?? version.files[0];

/** Is it an SVG (vector image)? Parameters and spelling of the MIME type do not matter (`normalizeMime`). */
export const isSvg = (mime: string) => normalizeMime(mime) === "image/svg+xml";

/** Image formats the image viewer shows (F-30): the browser renders them as `<img>`. */
const VIEWABLE_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
];

/** The main file if it is an image the viewer can show (by its type, not by the asset type). */
export const viewableImage = <F extends Pick<VersionFile, "role" | "mime">>(version: {
  files: readonly F[];
}): F | undefined => {
  const file = mainFile(version);
  return file && VIEWABLE_IMAGE_TYPES.includes(normalizeMime(file.mime)) ? file : undefined;
};

/**
 * Key figures of a 3D model according to the extracted metadata: triangles and bounding box edge lengths in metres
 * (width, height, depth with Y up). For OBJ and STL (`auto.model.unitAssumed`) the dimensions are in file units and axes;
 * they are converted with `orientation` (otherwise `metadata.model`, by default Y up, metres) so that a setting just
 * tried out applies right away. `fromPreview`: they come from the bundled preview (`preview-glb`) because the main file
 * is not a glTF, OBJ or STL; they then describe the preview, not the main file.
 */
export function modelStats(
  version: Pick<Version, "metadata">,
  orientation?: Required<ModelOrientation>,
): {
  triangles?: number;
  size?: [number, number, number];
  fromPreview: boolean;
} {
  const model = record(record(version.metadata.auto).model);
  const size = record(model.boundingBox).size;
  const valid = Array.isArray(size) && size.length === 3 && size.every((v) => num(v) !== undefined);
  const box = valid ? (size as [number, number, number]) : undefined;
  return {
    triangles: num(model.triangles),
    size:
      box && model.unitAssumed === true
        ? sizeInMeters(box, orientation ?? modelOrientationOf(version.metadata))
        : box,
    fromPreview: model.source === PREVIEW_GLB_KIND,
  };
}

/** Units of the dimensions display with their length in metres, from small to large. */
const LENGTH_UNITS = [
  { unit: "mm", meters: 0.001, below: 0.1 },
  { unit: "cm", meters: 0.01, below: 1 },
  { unit: "m", meters: 1, below: Number.POSITIVE_INFINITY },
] as const;

/**
 * Edge lengths (in metres) readable in a fitting unit based on the longest edge: under 10 cm in millimetres, under 1 m in
 * centimetres, otherwise in metres, e.g. `20 × 41.3 × 16 mm` or `2 × 1 × 0.5 m`. Two decimals, but at least two
 * significant digits for small dimensions: a 0.4 mm wire becomes `0.4 mm`, not `0 mm`.
 */
export const formatSize = (size: readonly number[], locale?: string) => {
  const longest = Math.max(0, ...size.map((v) => Math.abs(v)));
  const { unit, meters } = LENGTH_UNITS.find((entry) => longest < entry.below) ?? LENGTH_UNITS[2];
  const number = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 2,
    maximumSignificantDigits: 2,
    roundingPriority: "morePrecision",
  });
  return `${size.map((v) => number.format(v / meters)).join(" × ")} ${unit}`;
};

/** Width and height according to the extracted metadata; `undefined` if missing. */
export function imageSize(
  version: Pick<Version, "metadata">,
): { width: number; height: number } | undefined {
  const image = record(record(version.metadata.auto).image);
  const [width, height] = [num(image.width), num(image.height)];
  return width && height ? { width, height } : undefined;
}

/** The identifiers of the automatically extracted values; the UI translates them. */
export const FACT_KEYS = [
  "size",
  "format",
  "dimensions",
  "duration",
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
 * Automatically extracted values (F-5) prepared for reading: size and format of the main file, image size, playing time of audio and video, key figures
 * of a 3D model (with `modelSource` if they come from the preview) and the AI generation settings. Whatever is missing
 * does not appear.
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

  const duration = num(record(auto.media).durationSeconds);
  add(
    "duration",
    duration !== undefined && duration > 0 ? formatDuration(duration, locale) : undefined,
  );

  const stats = modelStats(version);
  add("triangles", stats.triangles);
  add("meshes", num(model.meshes));
  add("materials", num(model.materials));
  add("textures", num(model.textures));
  add("animations", num(model.animations));
  add("boundingBox", stats.size && formatSize(stats.size, locale));
  // Measured from the preview, not from the main file (`.blend`): otherwise the values above (next to the main file's
  // format) would read as its properties. The value is the rendition's name, as the API and the CLI know it too.
  add("modelSource", stats.fromPreview ? PREVIEW_GLB_KIND : undefined);
  // Collision and helper shapes the viewer hides and that the key figures above do not include.
  add("hiddenNodes", num(model.hiddenNodes));

  const tool = text(generator.tool);
  add("tool", tool && (TOOLS[tool] ?? tool));
  add("model", text(generator.model));
  // Seeds above 2^53 are kept as text, otherwise they would be rounded.
  const seed = num(generator.seed);
  add("seed", seed === undefined ? text(generator.seed) : String(seed));
  add("steps", num(generator.steps));
  add("sampler", text(generator.sampler));
  add("cfg", num(generator.cfg));

  // The size comes first: it applies to every file, even if nothing could be extracted.
  if (main) facts.unshift({ key: "size", value: formatBytes(main.size, locale) });
  return facts;
}

/** Prompt and negative prompt: from the file's AI generation, otherwise set by the agent in the provenance. */
export function promptOf(version: Version): { prompt?: string; negativePrompt?: string } {
  const generator = record(record(version.metadata.auto).generator);
  return {
    prompt: text(generator.prompt) ?? text(version.provenance.prompt),
    negativePrompt: text(generator.negativePrompt),
  };
}

/** The seed of the AI generation: set by the agent in the provenance, otherwise read from the file; seeds above 2^53 are kept as text. */
export function seedOf(version: Version): string | undefined {
  const generator = record(record(version.metadata.auto).generator);
  const seed = [version.provenance.seed, generator.seed].find(
    (value) => num(value) !== undefined || text(value) !== undefined,
  );
  return seed === undefined ? undefined : String(seed);
}

/**
 * Notices from extraction, e.g. "File too large"; they explain why values are missing. As codes (ADR 0011), as
 * sentences for older versions; display with `noticeText`.
 */
export function metadataWarnings(version: Version): (Notice | string)[] {
  const warnings = record(version.metadata.auto).warnings;
  return Array.isArray(warnings)
    ? warnings.flatMap((w) => (typeof w === "string" && !text(w) ? [] : (noticeOf(w) ?? [])))
    : [];
}

/** Free-form metadata without the automatically extracted values; `undefined` if there is none. */
export function freeMetadata(version: Version): Json | undefined {
  const { auto: _, ...free } = version.metadata;
  return Object.keys(free).length > 0 ? free : undefined;
}

/** Readable JSON for display; as text, never as HTML. */
export const prettyJson = (value: unknown) => JSON.stringify(value, null, 2);
