// Automatic metadata (F-5): image size, AI provenance from PNG text chunks, metrics of glTF, OBJ and STL, the duration of
// audio and video. The parsers themselves are in `metadata-parse.ts` and run in a process of their own (#11); OBJ, STL
// (`mesh-metrics.ts`) and media (`media-duration.ts`) are read in bounded chunks here.
import { type ChildProcess, fork } from "node:child_process";
import { buffer } from "node:stream/consumers";
import sharp from "sharp";
import { type Conn, getVersionById, listRenditions, setAutoMetadata } from "./db/index.ts";
import {
  deriveAssetType,
  gltfFormat,
  isGltf,
  isViewableModel,
  type MetadataWarningCode,
  meshFormat,
  normalizeMime,
  PREVIEW_GLB_KIND,
} from "./index.ts";
import { mediaDuration } from "./media-duration.ts";
import { objMetrics, stlMetrics } from "./mesh-metrics.ts";
import {
  type AutoMetadata,
  failed,
  type MetadataWarning,
  PNG_SIGNATURE,
} from "./metadata-parse.ts";
import { type BlobStore, isBlobMissing } from "./storage.ts";

export * from "./metadata-parse.ts";

/** Larger files are not loaded into memory for metadata (N-2: little RAM). */
export const MAX_METADATA_BYTES = 100 * 1024 * 1024;
export const METADATA_TIMEOUT_MS = 10_000;

/**
 * Heap limit of the parser process. It bounds what parsing builds from a file (strings, JSON, objects), so a crafted
 * file ends the parser instead of the server (N-2: 512 MB RAM).
 */
export const PARSER_HEAP_MB = 256;

const PARSER_ENTRY = new URL("./metadata-child.ts", import.meta.url);
const PARSER_MODULE = new URL("./metadata-parse.ts", import.meta.url);

export type ParserOptions = {
  /** Kills the parser process and rejects with its reason. */
  signal?: AbortSignal;
  /** Module with the parsers (`parseFile`, `parsePreview`); only tests pass another one. */
  parser?: URL;
};

/** Parser processes that wait for the next file; more than this end after their file. */
const MAX_IDLE_PARSERS = 2;

type Parser = { child: ChildProcess; module: string; stderr: string };
const idleParsers: Parser[] = [];
/** All parser processes; they end with the server instead of looping on as orphans. */
const liveParsers = new Set<ChildProcess>();
process.once("exit", () => {
  for (const child of liveParsers) child.kill();
});

function spawnParser(module: string): Parser {
  const child = fork(PARSER_ENTRY, [], {
    execArgv: [`--max-old-space-size=${PARSER_HEAP_MB}`],
    serialization: "advanced",
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  const parser: Parser = { child, module, stderr: "" };
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    parser.stderr = (parser.stderr + chunk).slice(-4096);
  });
  liveParsers.add(child);
  child.once("exit", () => {
    liveParsers.delete(child);
    const idle = idleParsers.indexOf(parser);
    if (idle >= 0) idleParsers.splice(idle, 1);
  });
  return parser;
}

/** An idle parser keeps neither the server nor a script alive; a busy one does, until its file is done. */
function setBusy(child: ChildProcess, busy: boolean) {
  if (busy) {
    child.ref();
    child.channel?.ref();
  } else {
    child.unref();
    child.channel?.unref();
  }
}

/**
 * Calls `name` of the parser module in a process of its own, with `PARSER_HEAP_MB` of heap, and kills it when `signal`
 * fires: synchronous code that hangs (S-02 of #8) can neither hold the server's event loop nor outlive the time limit,
 * and running out of memory ends only the parser. A process rather than a worker thread: V8 aborts the whole process
 * when a worker's heap limit is hit while it allocates strings, despite `resourceLimits` (#11). A parser that answered
 * waits for the next file (`MAX_IDLE_PARSERS`), so a run of 100 images does not start 100 processes.
 * ponytail: the file goes over IPC as a copy (at most `MAX_METADATA_BYTES`).
 */
function runParser<T>(name: string, args: unknown[], options: ParserOptions): Promise<T> {
  const { signal, parser: parserModule = PARSER_MODULE } = options;
  const module = parserModule.href;
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const idle = idleParsers.findIndex((p) => p.module === module && p.child.connected);
    const parser = idle >= 0 ? (idleParsers.splice(idle, 1)[0] as Parser) : spawnParser(module);
    const { child } = parser;
    setBusy(child, true);
    let settled = false;
    const finish = () => {
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      child.off("message", onMessage);
      child.off("exit", onExit);
      child.off("error", onError);
    };
    const fail = (err: unknown) => {
      if (settled) return;
      finish();
      child.kill();
      reject(err);
    };
    function onMessage(message: { result?: T; error?: string }) {
      if (settled) return;
      finish();
      if (idleParsers.length < MAX_IDLE_PARSERS && child.connected) {
        setBusy(child, false);
        idleParsers.push(parser);
      } else {
        child.kill();
      }
      if (message.error === undefined) resolve(message.result as T);
      else reject(new Error(message.error));
    }
    function onExit(code: number | null, exitSignal: NodeJS.Signals | null) {
      fail(
        new Error(
          /heap out of memory/i.test(parser.stderr)
            ? `Parser ran out of memory (${PARSER_HEAP_MB} MB heap)`
            : `Parser process exited (${code ?? exitSignal})`,
        ),
      );
    }
    function onError(err: Error) {
      fail(err);
    }
    function onAbort() {
      fail(signal?.reason);
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("message", onMessage);
    child.once("exit", onExit);
    child.once("error", onError);
    child.send({ module, name, args });
  });
}

/**
 * Evaluates a file: the image size with sharp here, the rest (`parseFile`) in the parser process. Errors become warnings
 * in `warnings`, never exceptions; except that `signal` (the time limit) kills the parser and rejects.
 */
export async function extractMetadata(
  data: Buffer,
  file: { mime: string; path: string },
  options: ParserOptions = {},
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

  if (isPng || gltf) {
    try {
      const { warnings: parsed = [], ...rest } = await runParser<AutoMetadata>(
        "parseFile",
        [data, { isPng, gltf }],
        options,
      );
      Object.assign(result, rest);
      warnings.push(...parsed);
    } catch (err) {
      if (options.signal?.aborted) throw err;
      // The parser process died (memory limit) instead of returning warnings.
      warnings.push(failed("metadata_unreadable", err));
    }
  }

  if (warnings.length > 0) result.warnings = warnings;
  return result;
}

class MetadataTimeout extends Error {}

const timeout = (ms: number) =>
  new Promise<never>((_, reject) => setTimeout(() => reject(new MetadataTimeout()), ms).unref());

/** A file in memory: fully read (images, glTF), as a stream (OBJ, STL) or in ranges (audio, video). */
type BlobSource = {
  buffer: () => Promise<Buffer>;
  stream: () => Promise<AsyncIterable<Uint8Array>>;
  range: (offset: number, length: number) => Promise<Buffer>;
};
type Extract = (source: BlobSource, signal: AbortSignal) => Promise<AutoMetadata>;

/** Evaluates the supplied 3D preview (`preview-glb`, a `.glb`) in the parser process: model metrics; `source` names it. */
const extractPreview =
  (options: ParserOptions): Extract =>
  async (source, signal) => ({
    model: await runParser("parsePreview", [await source.buffer()], { ...options, signal }),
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
 * Reads the duration of an audio or video file from its container headers (`media-duration.ts`, ADR 0037): only a few
 * ranges of the file, so its size does not matter. Unknown or broken: no `media`, no warning.
 */
const extractMedia =
  (file: { size: number }): Extract =>
  async (source, signal) => {
    const durationSeconds = await mediaDuration(source.range, file.size, signal);
    return durationSeconds === undefined ? {} : { media: { durationSeconds } };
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
  timeoutMs: number,
  maxBytes = MAX_METADATA_BYTES,
): Promise<AutoMetadata> {
  if (file.size > maxBytes) {
    return {
      warnings: [{ code: codes.tooLarge, params: { maxMb: MAX_METADATA_BYTES / 1024 / 1024 } }],
    };
  }
  // After the time limit a stream reader stops (it checks `signal` between two chunks) and the parser process is killed,
  // instead of running on in the background.
  const controller = new AbortController();
  const source: BlobSource = {
    buffer: async () => buffer(await blobs.get(file.sha256)),
    stream: () => blobs.get(file.sha256),
    range: async (offset, length) =>
      offset >= file.size || length <= 0
        ? Buffer.alloc(0)
        : buffer(
            await blobs.get(file.sha256, {
              start: offset,
              end: Math.min(offset + length, file.size) - 1,
            }),
          ),
  };
  try {
    return await Promise.race([extract(source, controller.signal), timeout(timeoutMs)]);
  } catch (err) {
    // Here only storage throws a `DomainError`, when the file is missing.
    return {
      warnings: [
        err instanceof MetadataTimeout
          ? { code: codes.timeout, params: { seconds: timeoutMs / 1000 } }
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

/** Audio and video by MIME type, or audio by extension if the type is generic (`deriveAssetType`). */
const isMedia = (file: { path: string; mime: string }) => {
  const type = deriveAssetType(file.mime, file.path);
  return type === "audio" || type === "video";
};

/** Only for tests: another parser module (`ParserOptions.parser`) and another time limit. */
export type MetadataOptions = { parser?: URL; timeoutMs?: number };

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
  { parser, timeoutMs = METADATA_TIMEOUT_MS }: MetadataOptions = {},
) {
  const version = getVersionById(db, versionId);
  const main = version.files.find((f) => f.role === "main");
  if (!main) return version;

  const auto: AutoMetadata = meshFormat(main)
    ? await readMetadata(blobs, main, extractMesh(main), MAIN_FILE_CODES, timeoutMs)
    : isMedia(main)
      ? await readMetadata(blobs, main, extractMedia(main), MAIN_FILE_CODES, timeoutMs, Infinity)
      : hasFileMetadata(main)
        ? await readMetadata(
            blobs,
            main,
            async (source, signal) =>
              extractMetadata(await source.buffer(), main, { parser, signal }),
            MAIN_FILE_CODES,
            timeoutMs,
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
      extractPreview({ parser }),
      PREVIEW_CODES,
      timeoutMs,
    );
    Object.assign(auto, fromPreview);
    if (warnings.length > 0) auto.warnings = [...(auto.warnings ?? []), ...warnings];
  }
  if (Object.keys(auto).length === 0) return version;
  signal?.throwIfAborted();
  setAutoMetadata(db, version.id, auto);
  return getVersionById(db, versionId);
}
