// Automatische Metadaten (F-5): Bildgröße, KI-Herkunft aus PNG-Textchunks, Kennzahlen von glTF, OBJ und STL.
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
    /**
     * Meter (glTF-Einheit), Y oben. Bei OBJ und STL (`unitAssumed`) dagegen Datei-Einheiten und Datei-Achsen: Die Datei
     * nennt weder Einheit noch Oben-Achse, die stehen in `metadata.model` (ohne Angabe Meter, Y oben).
     */
    boundingBox?: { min: number[]; max: number[]; size: number[] };
    /**
     * Woher die Werte stammen. Fehlt es, aus der Hauptdatei (ein glTF). `obj`, `stl`: aus der Hauptdatei in diesem
     * Format (#286). `preview-glb`: aus der mitgelieferten Vorschau, weil die Hauptdatei (z. B. `.blend`) kein glTF, OBJ
     * oder STL ist; Dreiecke und Maße beschreiben dann die Vorschau, die der Exporteur des Uploaders erzeugt hat, nicht
     * die Hauptdatei selbst.
     */
    source?: typeof PREVIEW_GLB_KIND | MeshMetrics["source"];
    /** Nur bei OBJ und STL: Die Bounding Box ist in Datei-Einheiten, die Einheit nimmt erst `metadata.model` an. */
    unitAssumed?: true;
    /**
     * Wie viele Knoten eine Game-Engine nicht zeichnet (Kollision, Occluder, Navmesh; `isHiddenByEngine`); nur, wenn es
     * welche gibt. Sie und ihre Kinder fehlen in `meshes`, `triangles` und `boundingBox` (#272), wie im 3D-Viewer.
     */
    hiddenNodes?: number;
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

/**
 * Die Knoten, die eine Engine nicht zeichnet (`isHiddenByEngine`), samt Kindern; `hiddenNodes` zählt die mit dem Namen,
 * nicht ihre Kinder. Ein Gang von den Wurzeln (Knoten ohne Elternknoten) abwärts, ohne Rekursion und jeder Knoten einmal:
 * Der Graph stammt aus einer hochgeladenen Datei. glTF verbietet Zyklen, glTF-Transform liest sie aber ein (ein Zyklus hängt
 * dann ohne Wurzel neben der Szene); eine solche Datei gilt als unlesbar, statt dass die Auswertung im Kreis läuft.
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
  // Ein Mesh zählt nicht, wenn es nur ausgeblendete Knoten benutzen; eines ohne Knoten zählt wie bisher.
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

/** Wertet eine Datei aus. Fehler werden zu Hinweisen in `warnings`, nie zu Ausnahmen. */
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

/** Eine Datei im Speicher: ganz gelesen (Bilder, glTF) oder als Strom (OBJ, STL). */
type BlobSource = {
  buffer: () => Promise<Buffer>;
  stream: () => Promise<AsyncIterable<Uint8Array>>;
};
type Extract = (source: BlobSource, signal: AbortSignal) => Promise<AutoMetadata>;

/** Wertet die mitgelieferte 3D-Vorschau (`preview-glb`, eine `.glb`) aus: Kennzahlen des Modells, `source` nennt die Vorschau. */
const extractPreview: Extract = async (source) => ({
  model: { ...(await modelInfo(await source.buffer(), false)), source: PREVIEW_GLB_KIND },
});

/**
 * Wertet ein OBJ oder STL als Strom aus (`mesh-metrics.ts`), ohne die Datei ganz in den Speicher zu laden. Eine kaputte
 * Datei wird zum Hinweis `model_unreadable` wie ein kaputtes glTF; das Zeitlimit (`signal`) gilt weiter als Zeitüberschreitung.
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
 * Die Hinweise, wenn das Lesen einer Datei scheitert. Die Vorschau hat eigene Codes, damit der Hinweis sagt, welche
 * Datei gemeint ist: Beide Dateien einer Version können scheitern, und „Datei fehlt“ ohne Namen ließe offen, welche.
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
 * Liest eine Datei aus dem Speicher und wertet sie mit `extract` aus. Was schiefgeht (zu groß, fehlt, hängt, kaputt),
 * wird zu einem Hinweis in `warnings` (mit den Codes aus `codes`), nie zu einer Ausnahme.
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
  // Nach dem Zeitlimit hört ein Leser im Strom auf (er prüft `signal` zwischen zwei Stücken), statt im Hintergrund weiterzulaufen.
  const controller = new AbortController();
  const source: BlobSource = {
    buffer: async () => buffer(await blobs.get(file.sha256)),
    stream: () => blobs.get(file.sha256),
  };
  try {
    return await Promise.race([extract(source, controller.signal), timeout(METADATA_TIMEOUT_MS)]);
  } catch (err) {
    // Einen `DomainError` wirft hier nur der Speicher, wenn die Datei fehlt.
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
 * Gibt `extractMetadata` aus dieser Hauptdatei etwas her? Bilder (nach MIME-Typ oder Endung `.png`; bei PNG entscheidet
 * dann die Signatur) und glTF; OBJ und STL liest `extractMesh` als Strom. Alles andere (`.blend`, Text, Archive) ergibt nichts: Es wird nicht gelesen, denn sonst
 * landeten bis zu 100 MB im Speicher, und eine große `.blend` bekäme den Hinweis „zu groß“ neben den Kennzahlen ihrer
 * Vorschau.
 */
const hasFileMetadata = (file: { path: string; mime: string }) =>
  normalizeMime(file.mime).startsWith("image/") || /\.png$/i.test(file.path) || isGltf(file);

/**
 * Liest die Hauptdatei einer Version aus und legt das Ergebnis unter `metadata.auto` ab; nach `signal` (Zeitlimit des
 * Workers) nicht mehr. Ist die Hauptdatei kein glTF, OBJ oder STL (etwa eine `.blend`), die Version hat aber die Rendition
 * `preview-glb`, kommen Dreiecke, Bounding Box und Co. aus ihr; `auto.model.source` nennt dann die Vorschau.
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
    // Aus der Hauptdatei kommt dann kein `model`, die Schlüssel unterscheiden sich bis auf `warnings`; deren Codes tragen
    // die Datei, daher gleichen sich Hinweise beider Dateien nie.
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
