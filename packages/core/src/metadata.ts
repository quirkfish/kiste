// Automatische Metadaten (F-5): Bildgröße, KI-Herkunft aus PNG-Textchunks, glTF-Kennzahlen.
import { buffer } from "node:stream/consumers";
import { inflateSync } from "node:zlib";
import { getBounds, NodeIO } from "@gltf-transform/core";
import sharp from "sharp";
import { type Conn, getVersionById, setAutoMetadata } from "./db/index.ts";
import { errorDetail, type MetadataWarningCode, type Notice } from "./index.ts";
import { type BlobStore, isBlobMissing } from "./storage.ts";

export type Generator = {
  tool: "comfyui" | "a1111";
  prompt?: string;
  negativePrompt?: string;
  /** Als String, wenn die Zahl für JavaScript zu groß ist (ComfyUI erlaubt 64 Bit). */
  seed?: number | string;
  steps?: number;
  sampler?: string;
  cfg?: number;
  model?: string;
};

export type AutoMetadata = {
  image?: { width: number; height: number; format: string; hasAlpha: boolean };
  model?: {
    meshes: number;
    triangles: number;
    materials: number;
    textures: number;
    animations: number;
    /** Meter (glTF-Einheit). */
    boundingBox?: { min: number[]; max: number[]; size: number[] };
  };
  generator?: Generator;
  /** Unveränderte PNG-Textchunks, z. B. ComfyUI-`workflow`. */
  raw?: Record<string, string>;
  /** Warum Werte fehlen, als Codes (ADR 0011); ältere Versionen haben hier deutsche Sätze. */
  warnings?: MetadataWarning[];
};

export type MetadataWarning = Notice<MetadataWarningCode>;

/** Hinweis mit der Meldung des Fehlers als `detail` (`errorDetail`); sie stammt meist von sharp oder glTF-Transform. */
const failed = (code: MetadataWarningCode, err: unknown): MetadataWarning => ({
  code,
  params: { detail: errorDetail(err) },
});

/** Größere Dateien werden nicht für Metadaten in den Speicher geladen (N-2: wenig RAM). */
export const MAX_METADATA_BYTES = 100 * 1024 * 1024;
export const METADATA_TIMEOUT_MS = 10_000;

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Liest tEXt-, zTXt- und iTXt-Chunks einer PNG-Datei; kaputte Chunks werden übersprungen. */
export function readPngText(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  if (!data.subarray(0, 8).equals(PNG_SIGNATURE)) return out;
  for (let pos = 8; pos + 12 <= data.length; ) {
    const length = data.readUInt32BE(pos);
    const type = data.toString("latin1", pos + 4, pos + 8);
    const chunk = data.subarray(pos + 8, pos + 8 + length);
    pos += 12 + length;
    if (type === "IEND") break;
    const nul = chunk.indexOf(0);
    if (nul < 1 || !["tEXt", "zTXt", "iTXt"].includes(type)) continue;
    const keyword = chunk.toString("latin1", 0, nul);
    try {
      if (type === "tEXt") out[keyword] = chunk.toString("latin1", nul + 1);
      if (type === "zTXt") out[keyword] = inflateSync(chunk.subarray(nul + 2)).toString("latin1");
      if (type === "iTXt") {
        const compressed = chunk[nul + 1] === 1;
        const lang = chunk.indexOf(0, nul + 3);
        const translated = chunk.indexOf(0, lang + 1);
        const text = chunk.subarray(translated + 1);
        out[keyword] = (compressed ? inflateSync(text) : text).toString("utf8");
      }
    } catch {
      // ponytail: ein kaputter Chunk soll den Rest nicht verhindern
    }
  }
  return out;
}

const num = (v: unknown) =>
  typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v)) ? toNumber(v) : undefined;
const toNumber = (v: number | string) => {
  const n = Number(v);
  return Number.isSafeInteger(n) || !Number.isInteger(n) ? n : String(v);
};
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const dropEmpty = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "")) as T;

/** Große Ganzzahlen bleiben als String erhalten, statt still gerundet zu werden. */
const exactJson = (text: string) =>
  JSON.parse(text, (_key, value, context?: { source?: string }) =>
    typeof value === "number" &&
    Number.isInteger(value) &&
    !Number.isSafeInteger(value) &&
    context?.source
      ? context.source
      : value,
  ) as unknown;

type ComfyNode = { class_type?: string; inputs?: Record<string, unknown> };

/** ComfyUI-API-Graph (`prompt`-Chunk): Werte des Samplers, Prompt-Texte über die Verknüpfungen. */
export function parseComfyUi(promptJson: string): Generator {
  const graph = exactJson(promptJson) as Record<string, ComfyNode>;
  const nodes = Object.values(graph);
  const text = (ref: unknown, depth = 0): string | undefined => {
    if (typeof ref === "string") return ref;
    if (!Array.isArray(ref) || depth > 8) return undefined;
    const inputs = graph[String(ref[0])]?.inputs ?? {};
    for (const key of ["text", "text_g", "prompt", "conditioning", "conditioning_1", "positive"]) {
      const found = key in inputs ? text(inputs[key], depth + 1) : undefined;
      if (found) return found;
    }
    return undefined;
  };
  const sampler =
    nodes.find((n) => /KSampler|SamplerCustom/i.test(n.class_type ?? ""))?.inputs ?? {};
  const loader =
    nodes.find((n) => /CheckpointLoader|UNETLoader/i.test(n.class_type ?? ""))?.inputs ?? {};
  return dropEmpty({
    tool: "comfyui" as const,
    prompt: text(sampler.positive),
    negativePrompt: text(sampler.negative),
    seed: num(sampler.seed ?? sampler.noise_seed),
    steps: num(sampler.steps) as number | undefined,
    sampler: str(sampler.sampler_name),
    cfg: num(sampler.cfg) as number | undefined,
    model: str(loader.ckpt_name ?? loader.unet_name),
  });
}

/** A1111-`parameters`: Prompt, „Negative prompt:“, dann eine Zeile `Steps: …, Seed: …`. */
export function parseA1111(parameters: string): Generator {
  const lines = parameters.split("\n");
  const settingsAt = lines.findLastIndex((l) => /^Steps: \d/.test(l));
  const head = (settingsAt >= 0 ? lines.slice(0, settingsAt) : lines).join("\n");
  const [prompt = "", negative] = head.split(/^Negative prompt: /m);
  const settings = Object.fromEntries(
    [...(lines[settingsAt] ?? "").matchAll(/\s*([\w ]+): ("(?:[^"\\]|\\.)*"|[^,]*)(?:,|$)/g)].map(
      (m) => [(m[1] ?? "").trim(), (m[2] ?? "").trim().replace(/^"|"$/g, "")],
    ),
  );
  return dropEmpty({
    tool: "a1111" as const,
    prompt: prompt.trim(),
    negativePrompt: negative?.trim(),
    seed: num(settings.Seed),
    steps: num(settings.Steps) as number | undefined,
    sampler: str(settings.Sampler),
    cfg: settings["CFG scale"] ? Number(settings["CFG scale"]) : undefined,
    model: str(settings.Model),
  });
}

async function modelInfo(
  data: Buffer,
  isJson: boolean,
): Promise<NonNullable<AutoMetadata["model"]>> {
  const io = new NodeIO();
  const doc = isJson
    ? await io.readJSON({ json: JSON.parse(data.toString("utf8")), resources: {} })
    : await io.readBinary(new Uint8Array(data));
  const root = doc.getRoot();
  let triangles = 0;
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const count = prim.getIndices()?.getCount() ?? prim.getAttribute("POSITION")?.getCount() ?? 0;
      const mode = prim.getMode();
      if (mode === 4) triangles += count / 3;
      else if (mode === 5 || mode === 6) triangles += Math.max(0, count - 2);
    }
  }
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const bounds = scene && scene.listChildren().length > 0 ? getBounds(scene) : undefined;
  return {
    meshes: root.listMeshes().length,
    triangles,
    materials: root.listMaterials().length,
    textures: root.listTextures().length,
    animations: root.listAnimations().length,
    boundingBox: bounds && {
      min: [...bounds.min],
      max: [...bounds.max],
      size: bounds.max.map((v, i) => v - (bounds.min[i] ?? 0)),
    },
  };
}

/** Wertet eine Datei aus. Fehler werden zu Hinweisen in `warnings`, nie zu Ausnahmen. */
export async function extractMetadata(
  data: Buffer,
  file: { mime: string; path: string },
): Promise<AutoMetadata> {
  const result: AutoMetadata = {};
  const warnings: MetadataWarning[] = [];
  const isPng = data.subarray(0, 8).equals(PNG_SIGNATURE);
  const isGltf = /\.gltf$/i.test(file.path) || file.mime === "model/gltf+json";
  const isGlb = /\.glb$/i.test(file.path) || file.mime === "model/gltf-binary";

  if (file.mime.startsWith("image/") || isPng) {
    try {
      const meta = await sharp(data).metadata();
      result.image = {
        width: meta.width ?? 0,
        height: meta.height ?? 0,
        format: meta.format ?? "unknown",
        hasAlpha: meta.hasAlpha ?? false,
      };
    } catch (err) {
      warnings.push(failed("image_unreadable", err));
    }
  }

  if (isPng) {
    const text = readPngText(data);
    if (Object.keys(text).length > 0) result.raw = text;
    try {
      if (text.prompt) result.generator = parseComfyUi(text.prompt);
      else if (text.parameters) result.generator = parseA1111(text.parameters);
    } catch (err) {
      warnings.push(failed("generator_unreadable", err));
    }
  }

  if (isGlb || isGltf) {
    try {
      result.model = await modelInfo(data, isGltf);
    } catch (err) {
      warnings.push(failed("model_unreadable", err));
    }
  }

  if (warnings.length > 0) result.warnings = warnings;
  return result;
}

class MetadataTimeout extends Error {}

const timeout = (ms: number) =>
  new Promise<never>((_, reject) => setTimeout(() => reject(new MetadataTimeout()), ms).unref());

/**
 * Liest die Hauptdatei einer Version aus und legt das Ergebnis unter `metadata.auto` ab; nach `signal` (Zeitlimit des
 * Workers) nicht mehr.
 */
export async function applyAutoMetadata(
  db: Conn,
  blobs: BlobStore,
  versionId: string,
  signal?: AbortSignal,
) {
  const version = getVersionById(db, versionId);
  const main = version.files.find((f) => f.role === "main");
  if (!main) return version;

  let auto: AutoMetadata;
  if (main.size > MAX_METADATA_BYTES) {
    auto = {
      warnings: [{ code: "file_too_large", params: { maxMb: MAX_METADATA_BYTES / 1024 / 1024 } }],
    };
  } else {
    try {
      const data = await buffer(await blobs.get(main.sha256));
      auto = await Promise.race([extractMetadata(data, main), timeout(METADATA_TIMEOUT_MS)]);
    } catch (err) {
      // Einen `DomainError` wirft hier nur der Speicher, wenn die Datei fehlt.
      auto = {
        warnings: [
          err instanceof MetadataTimeout
            ? { code: "metadata_timeout", params: { seconds: METADATA_TIMEOUT_MS / 1000 } }
            : isBlobMissing(err)
              ? { code: "blob_missing" }
              : failed("metadata_unreadable", err),
        ],
      };
    }
  }
  if (Object.keys(auto).length === 0) return version;
  signal?.throwIfAborted();
  setAutoMetadata(db, version.id, auto);
  return getVersionById(db, versionId);
}
