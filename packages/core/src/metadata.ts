// Automatic metadata (F-5): image size, AI provenance from PNG text chunks, metrics of glTF, OBJ and STL.
import { buffer } from "node:stream/consumers";
import { inflateSync } from "node:zlib";
import { getBounds, Node, NodeIO } from "@gltf-transform/core";
import sharp from "sharp";
import { type Conn, getVersionById, listRenditions, setAutoMetadata } from "./db/index.ts";
import { isHiddenByEngine } from "./engine-hints.ts";
import {
  errorDetail,
  gltfFormat,
  isGltf,
  isViewableModel,
  type MetadataWarningCode,
  meshFormat,
  type Notice,
  normalizeMime,
  PREVIEW_GLB_KIND,
} from "./index.ts";
import { type MeshMetrics, objMetrics, stlMetrics } from "./mesh-metrics.ts";
import { type BlobStore, isBlobMissing } from "./storage.ts";

export type Generator = {
  tool: "comfyui" | "a1111";
  prompt?: string;
  negativePrompt?: string;
  /** As a string if the number is too large for JavaScript (ComfyUI allows 64 bits). */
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
    /**
     * Meters (glTF unit), Y up. For OBJ and STL (`unitAssumed`), however, file units and file axes: the file names
     * neither unit nor up axis; those are in `metadata.model` (meters and Y up if omitted).
     */
    boundingBox?: { min: number[]; max: number[]; size: number[] };
    /**
     * Where the values come from. If missing, from the main file (a glTF). `obj`, `stl`: from the main file in that
     * format. `preview-glb`: from the supplied preview, because the main file (e.g. `.blend`) is not glTF, OBJ or STL;
     * triangles and dimensions then describe the preview the uploader's exporter produced, not the main file itself.
     */
    source?: typeof PREVIEW_GLB_KIND | MeshMetrics["source"];
    /** Only for OBJ and STL: the bounding box is in file units; the unit comes from `metadata.model`. */
    unitAssumed?: true;
    /**
     * How many nodes a game engine does not draw (collision, occluder, navmesh; `isHiddenByEngine`); only if there are
     * any. They and their children are missing from `meshes`, `triangles` and `boundingBox`, as in the 3D viewer.
     */
    hiddenNodes?: number;
  };
  generator?: Generator;
  /** Unchanged PNG text chunks, e.g. ComfyUI `workflow`. */
  raw?: Record<string, string>;
  /** Why values are missing, as codes (ADR 0011); older versions have German sentences here. */
  warnings?: MetadataWarning[];
};

export type MetadataWarning = Notice<MetadataWarningCode>;

/** Warning with the error's message as `detail` (`errorDetail`); it mostly comes from sharp or glTF-Transform. */
const failed = (code: MetadataWarningCode, err: unknown): MetadataWarning => ({
  code,
  params: { detail: errorDetail(err) },
});

/** Larger files are not loaded into memory for metadata (N-2: little RAM). */
export const MAX_METADATA_BYTES = 100 * 1024 * 1024;
export const METADATA_TIMEOUT_MS = 10_000;

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Reads tEXt, zTXt and iTXt chunks of a PNG file; broken chunks are skipped. */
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
      // ponytail: a broken chunk should not prevent the rest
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

/** Large integers stay strings instead of being silently rounded. */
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

/** ComfyUI API graph (`prompt` chunk): sampler values, prompt texts via the links. */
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

/** A1111 `parameters`: prompt, "Negative prompt:", then a line `Steps: …, Seed: …`. */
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

/**
 * The nodes an engine does not draw (`isHiddenByEngine`), with their children; `hiddenNodes` counts the named ones, not
 * their children. A walk down from the roots (nodes without a parent), without recursion and visiting each node once:
 * the graph comes from an uploaded file. glTF forbids cycles, but glTF-Transform reads them (a cycle then hangs next to
 * the scene without a root); such a file counts as unreadable instead of the evaluation running in circles.
 */
function hiddenByEngine(nodes: Node[]): { hidden: Set<Node>; hiddenNodes: number } {
  const hidden = new Set<Node>();
  const seen = new Set<Node>();
  let hiddenNodes = 0;
  const stack: [Node, boolean][] = nodes
    .filter((node) => !node.getParentNode())
    .map((node) => [node, false]);
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [node, inHidden] = next;
    if (seen.has(node)) continue;
    seen.add(node);
    const named = !inHidden && isHiddenByEngine(node.getName());
    if (named) hiddenNodes++;
    if (inHidden || named) hidden.add(node);
    for (const child of node.listChildren()) stack.push([child, inHidden || named]);
  }
  if (seen.size < nodes.length) throw new Error("glTF node hierarchy contains a cycle");
  return { hidden, hiddenNodes };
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
  const { hidden, hiddenNodes } = hiddenByEngine(root.listNodes());
  // A mesh does not count if only hidden nodes use it; one without nodes counts as before.
  const meshes = root.listMeshes().filter((mesh) => {
    const users = mesh.listParents().filter((parent) => parent instanceof Node);
    return users.length === 0 || users.some((node) => !hidden.has(node));
  });
  let triangles = 0;
  for (const mesh of meshes) {
    for (const prim of mesh.listPrimitives()) {
      const count = prim.getIndices()?.getCount() ?? prim.getAttribute("POSITION")?.getCount() ?? 0;
      const mode = prim.getMode();
      if (mode === 4) triangles += count / 3;
      else if (mode === 5 || mode === 6) triangles += Math.max(0, count - 2);
    }
  }
  for (const node of hidden) node.detach();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const bounds = scene && scene.listChildren().length > 0 ? getBounds(scene) : undefined;
  return {
    meshes: meshes.length,
    triangles,
    materials: root.listMaterials().length,
    textures: root.listTextures().length,
    animations: root.listAnimations().length,
    boundingBox: bounds && {
      min: [...bounds.min],
      max: [...bounds.max],
      size: bounds.max.map((v, i) => v - (bounds.min[i] ?? 0)),
    },
    ...(hiddenNodes > 0 && { hiddenNodes }),
  };
}

/** Evaluates a file. Errors become warnings in `warnings`, never exceptions. */
export async function extractMetadata(
  data: Buffer,
  file: { mime: string; path: string },
): Promise<AutoMetadata> {
  const result: AutoMetadata = {};
  const warnings: MetadataWarning[] = [];
  const isPng = data.subarray(0, 8).equals(PNG_SIGNATURE);
  const gltf = gltfFormat(file);

  if (normalizeMime(file.mime).startsWith("image/") || isPng) {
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

  if (gltf) {
    try {
      result.model = await modelInfo(data, gltf === "gltf");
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

/** A file in memory: fully read (images, glTF) or as a stream (OBJ, STL). */
type BlobSource = {
  buffer: () => Promise<Buffer>;
  stream: () => Promise<AsyncIterable<Uint8Array>>;
};
type Extract = (source: BlobSource, signal: AbortSignal) => Promise<AutoMetadata>;

/** Evaluates the supplied 3D preview (`preview-glb`, a `.glb`): model metrics; `source` names the preview. */
const extractPreview: Extract = async (source) => ({
  model: { ...(await modelInfo(await source.buffer(), false)), source: PREVIEW_GLB_KIND },
});

/**
 * Evaluates an OBJ or STL as a stream (`mesh-metrics.ts`) without loading the whole file into memory. A broken file
 * becomes the warning `model_unreadable` like a broken glTF; the time limit (`signal`) still counts as a timeout.
 */
const extractMesh =
  (file: { path: string; mime: string; size: number }): Extract =>
  async (source, signal) => {
    try {
      const model =
        meshFormat(file) === "stl"
          ? await stlMetrics(source.stream, file.size, signal)
          : await objMetrics(source.stream, signal);
      return { model };
    } catch (err) {
      if (signal.aborted) throw err;
      return { warnings: [failed("model_unreadable", err)] };
    }
  };

/**
 * The warnings when reading a file fails. The preview has its own codes so the warning says which file is meant: both
 * files of a version can fail, and "file missing" without a name would leave open which one.
 */
const MAIN_FILE_CODES = {
  tooLarge: "file_too_large",
  missing: "blob_missing",
  timeout: "metadata_timeout",
  unreadable: "metadata_unreadable",
} as const satisfies Record<string, MetadataWarningCode>;
const PREVIEW_CODES = {
  tooLarge: "preview_too_large",
  missing: "preview_blob_missing",
  timeout: "preview_timeout",
  unreadable: "preview_unreadable",
} as const satisfies Record<string, MetadataWarningCode>;

/**
 * Reads a file from storage and evaluates it with `extract`. Whatever goes wrong (too large, missing, hangs, broken)
 * becomes a warning in `warnings` (with the codes from `codes`), never an exception.
 */
async function readMetadata(
  blobs: BlobStore,
  file: { sha256: string; size: number },
  extract: Extract,
  codes: typeof MAIN_FILE_CODES | typeof PREVIEW_CODES,
): Promise<AutoMetadata> {
  if (file.size > MAX_METADATA_BYTES) {
    return {
      warnings: [{ code: codes.tooLarge, params: { maxMb: MAX_METADATA_BYTES / 1024 / 1024 } }],
    };
  }
  // After the time limit a stream reader stops (it checks `signal` between two chunks) instead of running on in the background.
  const controller = new AbortController();
  const source: BlobSource = {
    buffer: async () => buffer(await blobs.get(file.sha256)),
    stream: () => blobs.get(file.sha256),
  };
  try {
    return await Promise.race([extract(source, controller.signal), timeout(METADATA_TIMEOUT_MS)]);
  } catch (err) {
    // Here only storage throws a `DomainError`, when the file is missing.
    return {
      warnings: [
        err instanceof MetadataTimeout
          ? { code: codes.timeout, params: { seconds: METADATA_TIMEOUT_MS / 1000 } }
          : isBlobMissing(err)
            ? { code: codes.missing }
            : failed(codes.unreadable, err),
      ],
    };
  } finally {
    controller.abort();
  }
}

/**
 * Does `extractMetadata` get anything from this main file? Images (by MIME type or the `.png` extension; for PNG the
 * signature then decides) and glTF; `extractMesh` reads OBJ and STL as a stream. Anything else (`.blend`, text,
 * archives) yields nothing: it is not read, because otherwise up to 100 MB would end up in memory, and a large `.blend`
 * would get the "too large" warning next to its preview's metrics.
 */
const hasFileMetadata = (file: { path: string; mime: string }) =>
  normalizeMime(file.mime).startsWith("image/") || /\.png$/i.test(file.path) || isGltf(file);

/**
 * Reads the main file of a version and stores the result under `metadata.auto`; no longer after `signal` (the worker's
 * time limit). If the main file is not glTF, OBJ or STL (say a `.blend`) but the version has the rendition
 * `preview-glb`, triangles, bounding box and so on come from it; `auto.model.source` then names the preview.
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

  const auto: AutoMetadata = meshFormat(main)
    ? await readMetadata(blobs, main, extractMesh(main), MAIN_FILE_CODES)
    : hasFileMetadata(main)
      ? await readMetadata(
          blobs,
          main,
          async (source) => extractMetadata(await source.buffer(), main),
          MAIN_FILE_CODES,
        )
      : {};
  const preview = isViewableModel(main)
    ? undefined
    : listRenditions(db, version.id).find((r) => r.kind === PREVIEW_GLB_KIND);
  if (preview) {
    // Then no `model` comes from the main file, and the keys differ except for `warnings`; their codes carry the file,
    // so warnings of the two files are never alike.
    const { warnings = [], ...fromPreview } = await readMetadata(
      blobs,
      preview,
      extractPreview,
      PREVIEW_CODES,
    );
    Object.assign(auto, fromPreview);
    if (warnings.length > 0) auto.warnings = [...(auto.warnings ?? []), ...warnings];
  }
  if (Object.keys(auto).length === 0) return version;
  signal?.throwIfAborted();
  setAutoMetadata(db, version.id, auto);
  return getVersionById(db, versionId);
}
