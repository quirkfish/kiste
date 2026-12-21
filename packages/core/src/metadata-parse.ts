// The parsers of automatic metadata (F-5): PNG text chunks with AI provenance, glTF metrics. They run in a process of
// their own (`metadata-child.ts`, #11) that is killed at the time limit and has its own memory limit: they read files
// from users. Therefore no database and no sharp here.
import { inflateSync } from "node:zlib";
import { type GLTF, type Mesh, Node, NodeIO, type Scene } from "@gltf-transform/core";
import { isHiddenByEngine } from "./engine-hints.ts";
import { errorDetail, type MetadataWarningCode, type Notice, PREVIEW_GLB_KIND } from "./index.ts";
import type { MeshMetrics } from "./mesh-metrics.ts";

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
  /**
   * Audio and video (`media-duration.ts`): the length in seconds, rounded to milliseconds. Missing if the format is
   * unknown or the file is broken (no warning: the file itself may be fine for whoever uses it).
   */
  media?: { durationSeconds: number };
  /** Unchanged PNG text chunks, e.g. ComfyUI `workflow`. */
  raw?: Record<string, string>;
  /** Why values are missing, as codes (ADR 0011); older versions have German sentences here. */
  warnings?: MetadataWarning[];
};

export type MetadataWarning = Notice<MetadataWarningCode>;

/** Warning with the error's message as `detail` (`errorDetail`); it mostly comes from sharp or glTF-Transform. */
export const failed = (code: MetadataWarningCode, err: unknown): MetadataWarning => ({
  code,
  params: { detail: errorDetail(err) },
});

export const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * A text chunk larger than this (decompressed) is skipped (S-03 of #8): zlib packs 65 KB into 67 MB. Real ComfyUI
 * workflows are well below it.
 */
export const MAX_PNG_TEXT_CHUNK_BYTES = 1024 * 1024;
/** All text chunks of a file together; the ones after it are skipped. */
export const MAX_PNG_TEXT_TOTAL_BYTES = 4 * 1024 * 1024;
/**
 * `metadata.auto.raw` is stored in the database and returned with every single version: each value is cut to this
 * many bytes (UTF-8) ...
 */
export const MAX_RAW_VALUE_BYTES = 512 * 1024;
/** ... and values that would make the whole of `raw` larger than this are left out. */
export const MAX_RAW_TOTAL_BYTES = 768 * 1024;

/**
 * Reads tEXt, zTXt and iTXt chunks of a PNG file; broken chunks are skipped, as are chunks above
 * `MAX_PNG_TEXT_CHUNK_BYTES` and everything after `MAX_PNG_TEXT_TOTAL_BYTES` (counted in `skipped`).
 */
export function readPngTextChunks(data: Buffer): { text: Record<string, string>; skipped: number } {
  const out: Record<string, string> = {};
  let skipped = 0;
  let total = 0;
  if (!data.subarray(0, 8).equals(PNG_SIGNATURE)) return { text: out, skipped };
  // Decompressing stops at the limit instead of allocating whatever the chunk asks for.
  const inflate = (buf: Buffer) => inflateSync(buf, { maxOutputLength: MAX_PNG_TEXT_CHUNK_BYTES });
  for (let pos = 8; pos + 12 <= data.length; ) {
    const length = data.readUInt32BE(pos);
    const type = data.toString("latin1", pos + 4, pos + 8);
    const chunk = data.subarray(pos + 8, pos + 8 + length);
    pos += 12 + length;
    if (type === "IEND") break;
    if (!["tEXt", "zTXt", "iTXt"].includes(type)) continue;
    const nul = chunk.indexOf(0);
    if (nul < 1) continue;
    const keyword = chunk.toString("latin1", 0, nul);
    try {
      let text: Buffer;
      let encoding: BufferEncoding = "latin1";
      if (type === "tEXt") text = chunk.subarray(nul + 1);
      else if (type === "zTXt") text = inflate(chunk.subarray(nul + 2));
      else {
        const compressed = chunk[nul + 1] === 1;
        const lang = chunk.indexOf(0, nul + 3);
        const translated = chunk.indexOf(0, lang + 1);
        const raw = chunk.subarray(translated + 1);
        text = compressed ? inflate(raw) : raw;
        encoding = "utf8";
      }
      if (
        text.length > MAX_PNG_TEXT_CHUNK_BYTES ||
        total + text.length > MAX_PNG_TEXT_TOTAL_BYTES
      ) {
        skipped++;
        continue;
      }
      total += text.length;
      out[keyword] = text.toString(encoding);
    } catch (err) {
      // Above the limit zlib stops with a RangeError (`ERR_BUFFER_TOO_LARGE`); anything else is a broken chunk, which
      // should not prevent the rest. ponytail
      if ((err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") skipped++;
    }
  }
  return { text: out, skipped };
}

/** The text chunks of a PNG file (`readPngTextChunks` without the count of skipped chunks). */
export const readPngText = (data: Buffer) => readPngTextChunks(data).text;

/**
 * Cuts `raw` to `MAX_RAW_VALUE_BYTES` per value and `MAX_RAW_TOTAL_BYTES` in all (in the order of the file); `cut` says
 * whether anything was cut or left out.
 */
function limitRaw(text: Record<string, string>): { raw: Record<string, string>; cut: boolean } {
  const raw: Record<string, string> = {};
  let total = 0;
  let cut = false;
  for (const [key, value] of Object.entries(text)) {
    let bytes = Buffer.from(value, "utf8");
    if (bytes.length > MAX_RAW_VALUE_BYTES) {
      // A character cut in half at the end becomes U+FFFD; it is dropped.
      bytes = Buffer.from(
        bytes
          .subarray(0, MAX_RAW_VALUE_BYTES)
          .toString("utf8")
          .replace(/\uFFFD$/, ""),
      );
      cut = true;
    }
    if (total + bytes.length > MAX_RAW_TOTAL_BYTES) {
      cut = true;
      continue;
    }
    total += bytes.length;
    raw[key] = bytes.toString("utf8");
  }
  return { raw, cut };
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

/** Longer settings lines are cut here before parsing: real ones are a few hundred characters (S-02 of #8). */
export const MAX_A1111_SETTINGS_LENGTH = 8 * 1024;

const SETTINGS_KEY_CHAR = /[\w ]/;

/**
 * The settings line of A1111 (`Steps: 20, Sampler: Euler a, Lora hashes: "a: 1, b: 2", …`) as key/value pairs: a key
 * of word characters and spaces before `: `, a value up to the next comma or as a double-quoted string (with `\`
 * escapes) that may contain commas; the quotes are dropped. A single left-to-right scan: a regular expression for the
 * same grammar backtracks cubically on runs of spaces.
 */
function parseA1111Settings(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  let colon = -1;
  for (let i = 0; i < line.length; ) {
    let comma = line.indexOf(",", i);
    if (comma === -1) comma = line.length;
    if (colon < i) colon = line.indexOf(": ", i);
    if (colon === -1) break;
    if (colon > comma) {
      i = comma + 1;
      continue;
    }
    let keyStart = colon;
    while (keyStart > i && SETTINGS_KEY_CHAR.test(line[keyStart - 1] ?? "")) keyStart--;
    const key = line.slice(keyStart, colon).trim();
    const valueStart = colon + 2;
    let next = comma + 1;
    let value: string | undefined;
    if (line[valueStart] === '"') {
      let j = valueStart + 1;
      while (j < line.length && line[j] !== '"') j += line[j] === "\\" ? 2 : 1;
      if (j < line.length && (j + 1 === line.length || line[j + 1] === ",")) {
        value = line.slice(valueStart + 1, j);
        next = j + 2;
      }
    }
    if (value === undefined) {
      value = line.slice(valueStart, comma).trim();
      if (value.startsWith('"')) value = value.slice(1);
      if (value.endsWith('"')) value = value.slice(0, -1);
    }
    if (key) out[key] = value;
    i = next;
  }
  return out;
}

/** A1111 `parameters`: prompt, "Negative prompt:", then a line `Steps: …, Seed: …`. */
export function parseA1111(parameters: string): Generator {
  const lines = parameters.split("\n");
  const settingsAt = lines.findLastIndex((l) => /^Steps: \d/.test(l));
  const head = (settingsAt >= 0 ? lines.slice(0, settingsAt) : lines).join("\n");
  const [prompt = "", negative] = head.split(/^Negative prompt: /m);
  const settings = parseA1111Settings(
    (lines[settingsAt] ?? "").slice(0, MAX_A1111_SETTINGS_LENGTH),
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

/**
 * glTF-Transform fills an accessor without `bufferView` with `count` zeros: unlike every other accessor, its size is not
 * bounded by the file. A few KB of JSON could ask for gigabytes; above this many values (all such accessors together)
 * the file counts as unreadable before it is loaded.
 */
export const MAX_UNBACKED_ACCESSOR_VALUES = 1 << 22;

/**
 * Up to this many transformed vertices (each mesh's vertices times the nodes that use it) the bounding box is exact,
 * vertex by vertex as in glTF-Transform's `getBounds`. Above it, each mesh's own box is computed once and only its 8
 * corners are transformed per node: still a box around everything, slightly larger for rotated nodes, but linear in the
 * size of the file instead of nodes × vertices (S-02 of #8).
 */
export const EXACT_BOUNDS_BUDGET = 1 << 22;

const ELEMENT_SIZES: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

/** The JSON of a `.gltf` or the JSON chunk of a `.glb`; `undefined` if the file is too broken to find it. */
function gltfJsonOf(data: Buffer, isJson: boolean): unknown {
  if (isJson) return JSON.parse(data.toString("utf8"));
  if (data.length < 20 || data.toString("latin1", 0, 4) !== "glTF") return undefined;
  const length = data.readUInt32LE(12);
  if (data.toString("latin1", 16, 20) !== "JSON") return undefined;
  return JSON.parse(data.toString("utf8", 20, 20 + length));
}

function checkUnbackedAccessors(json: unknown) {
  const accessors = (json as { accessors?: unknown } | undefined)?.accessors;
  if (!Array.isArray(accessors)) return;
  let values = 0;
  for (const accessor of accessors as { bufferView?: unknown; count?: unknown; type?: unknown }[]) {
    if (accessor?.bufferView !== undefined) continue;
    const count = typeof accessor?.count === "number" ? accessor.count : 0;
    values += count * (ELEMENT_SIZES[String(accessor?.type)] ?? 16);
  }
  if (values > MAX_UNBACKED_ACCESSOR_VALUES) {
    throw new Error(
      `Accessors without bufferView ask for ${values} values (limit ${MAX_UNBACKED_ACCESSOR_VALUES})`,
    );
  }
}

type Bounds = { min: number[]; max: number[] };
type Mat4 = ArrayLike<number>;

const emptyBounds = (): Bounds => ({
  min: [Infinity, Infinity, Infinity],
  max: [-Infinity, -Infinity, -Infinity],
});
const isFiniteBounds = (b: Bounds) => b.min.every(Number.isFinite) && b.max.every(Number.isFinite);

function expand(b: Bounds, x: number, y: number, z: number) {
  if (x < (b.min[0] ?? 0)) b.min[0] = x;
  if (y < (b.min[1] ?? 0)) b.min[1] = y;
  if (z < (b.min[2] ?? 0)) b.min[2] = z;
  if (x > (b.max[0] ?? 0)) b.max[0] = x;
  if (y > (b.max[1] ?? 0)) b.max[1] = y;
  if (z > (b.max[2] ?? 0)) b.max[2] = z;
}

/** `a · b` for column-major 4×4 matrices (glTF). */
function multiply(a: Mat4, b: Mat4): number[] {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += (a[k * 4 + row] ?? 0) * (b[col * 4 + k] ?? 0);
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function expandTransformed(b: Bounds, m: Mat4, x: number, y: number, z: number) {
  const w = (m[3] ?? 0) * x + (m[7] ?? 0) * y + (m[11] ?? 0) * z + (m[15] ?? 0) || 1;
  expand(
    b,
    ((m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z + (m[12] ?? 0)) / w,
    ((m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z + (m[13] ?? 0)) / w,
    ((m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z + (m[14] ?? 0)) / w,
  );
}

/** Every vertex of a mesh (through its indices, like `getBounds`), transformed with `matrix`. */
function meshBounds(mesh: Mesh, matrix: Mat4): Bounds {
  const b = emptyBounds();
  const p = [0, 0, 0];
  for (const prim of mesh.listPrimitives()) {
    const position = prim.getAttribute("POSITION");
    if (!position) continue;
    const indices = prim.getIndices();
    const count = indices ? indices.getCount() : position.getCount();
    for (let i = 0; i < count; i++) {
      position.getElement(indices ? indices.getScalar(i) : i, p);
      expandTransformed(b, matrix, p[0] ?? 0, p[1] ?? 0, p[2] ?? 0);
    }
  }
  return b;
}

const vertexCount = (mesh: Mesh) =>
  mesh
    .listPrimitives()
    .reduce(
      (sum, prim) =>
        sum +
        (prim.getAttribute("POSITION")
          ? (prim.getIndices()?.getCount() ?? prim.getAttribute("POSITION")?.getCount() ?? 0)
          : 0),
      0,
    );

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/**
 * World-space box of everything a scene draws (meshes of all nodes below it). World matrices are built top-down in one
 * pass (`getWorldMatrix` per node walks up to the root each time: quadratic on a deep chain). Exact up to
 * `EXACT_BOUNDS_BUDGET`, otherwise from the 8 corners of each mesh's own box.
 */
function sceneBounds(scene: Scene): Bounds | undefined {
  const instances: { mesh: Mesh; world: number[] }[] = [];
  const seen = new Set<Node>();
  const stack: [Node, Mat4][] = scene.listChildren().map((node) => [node, IDENTITY]);
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [node, parent] = next;
    if (seen.has(node)) continue;
    seen.add(node);
    const world = multiply(parent, node.getMatrix());
    const mesh = node.getMesh();
    if (mesh) instances.push({ mesh, world });
    for (const child of node.listChildren()) stack.push([child, world]);
  }
  const counts = new Map<Mesh, number>();
  let work = 0;
  for (const { mesh } of instances) {
    const count = counts.get(mesh) ?? vertexCount(mesh);
    counts.set(mesh, count);
    work += count;
  }
  const exact = work <= EXACT_BOUNDS_BUDGET;
  const local = new Map<Mesh, Bounds>();
  const result = emptyBounds();
  for (const { mesh, world } of instances) {
    let b: Bounds;
    if (exact) b = meshBounds(mesh, world);
    else {
      const own = local.get(mesh) ?? meshBounds(mesh, IDENTITY);
      local.set(mesh, own);
      b = emptyBounds();
      if (isFiniteBounds(own)) {
        for (const x of [own.min[0] ?? 0, own.max[0] ?? 0]) {
          for (const y of [own.min[1] ?? 0, own.max[1] ?? 0]) {
            for (const z of [own.min[2] ?? 0, own.max[2] ?? 0])
              expandTransformed(b, world, x, y, z);
          }
        }
      }
    }
    // Like `getBounds`: a mesh without finite bounds (no positions) does not count.
    if (isFiniteBounds(b)) {
      expand(result, b.min[0] ?? 0, b.min[1] ?? 0, b.min[2] ?? 0);
      expand(result, b.max[0] ?? 0, b.max[1] ?? 0, b.max[2] ?? 0);
    }
  }
  return result;
}

async function modelInfo(
  data: Buffer,
  isJson: boolean,
): Promise<NonNullable<AutoMetadata["model"]>> {
  const json = gltfJsonOf(data, isJson);
  checkUnbackedAccessors(json);
  const io = new NodeIO();
  const doc = isJson
    ? await io.readJSON({ json: json as GLTF.IGLTF, resources: {} })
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
  const bounds = scene && scene.listChildren().length > 0 ? sceneBounds(scene) : undefined;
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

/**
 * Everything read from a file in the parser process (`metadata-child.ts`): PNG text and the generator, glTF metrics.
 * The image size comes from sharp in the main thread (`extractMetadata`). Errors become warnings, never exceptions.
 */
export async function parseFile(
  data: Buffer,
  file: { isPng: boolean; gltf?: "gltf" | "glb" },
): Promise<AutoMetadata> {
  const result: AutoMetadata = {};
  const warnings: MetadataWarning[] = [];
  if (file.isPng) {
    const { text, skipped } = readPngTextChunks(data);
    const { raw, cut } = limitRaw(text);
    if (Object.keys(raw).length > 0) result.raw = raw;
    if (skipped > 0 || cut) {
      warnings.push({
        code: "metadata_truncated",
        params: { maxKb: MAX_RAW_TOTAL_BYTES / 1024, skippedChunks: skipped },
      });
    }
    try {
      if (text.prompt) result.generator = parseComfyUi(text.prompt);
      else if (text.parameters) result.generator = parseA1111(text.parameters);
    } catch (err) {
      warnings.push(failed("generator_unreadable", err));
    }
  }
  if (file.gltf) {
    try {
      result.model = await modelInfo(data, file.gltf === "gltf");
    } catch (err) {
      warnings.push(failed("model_unreadable", err));
    }
  }
  if (warnings.length > 0) result.warnings = warnings;
  return result;
}

/** The metrics of a supplied 3D preview (`preview-glb`, a `.glb`); throws if it is unreadable. */
export async function parsePreview(data: Buffer): Promise<NonNullable<AutoMetadata["model"]>> {
  return { ...(await modelInfo(data, false)), source: PREVIEW_GLB_KIND };
}
