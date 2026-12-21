import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { CANDIDATES_PER_REQUEST } from "@kiste/core";
import { type Candidate, newIdempotencyKey, type UploadFile } from "@quirkfish/kiste-api";
import { parseRef, resolveCandidateSet } from "../assets.ts";
import { createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, usageError } from "../errors.ts";
import { formatSize, plain, renderTable, uploadWarningLine } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { parseJson, stringOption, unsafeIntegerMessage } from "../options.ts";
import { createUploadStore } from "../state.ts";
import {
  checkIdempotencyKey,
  createResumption,
  type LocalFile,
  localFile,
  outcomeUnknown,
  RENDITION_KIND,
  RENDITION_KIND_RULE,
  restartHint,
  UPLOAD_RETRIES,
  withHint,
} from "../uploads.ts";
import type { Subcommand } from "./command.ts";

/** Characters that stay free for the suffix `-<batch>` on the run's key (batches 1 to 99999). */
const BATCH_SUFFIX = 6;

/** A rendition from a line's `renditions` field: kind and path as in the line (relative to the current directory). */
type RenditionSpec = { kind: string; path: string };

/** Provenance, metadata and renditions of a file from a line of the JSONL file; `line` for messages. */
type ProvenanceLine = {
  line: number;
  file: string;
  provenance: Record<string, unknown>;
  metadata: Record<string, unknown> | undefined;
  renditions: RenditionSpec[];
};

/**
 * The `metadata` field of a line: the candidate's free metadata (like `push --meta`), a JSON object, e.g. the grid of a
 * sprite sheet (`{"spritesheet": {"columns": 8, "rows": 8}}`). The server checks whether the grid is right.
 */
function parseMetadataField(value: unknown, line: number): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw usageError(
      `--provenance-from: line ${line}: "metadata" must be a JSON object, like {"spritesheet": {"columns": 8, "rows": 8}}. Nothing was uploaded.`,
    );
  }
  return value as Record<string, unknown>;
}

/**
 * The `renditions` field of a line: an object from kind to path (`{"preview-glb": "a.glb"}`), each kind as in
 * `push --rendition`. There are no duplicate kinds: in a JSON object every key counts only once.
 */
function parseRenditionField(value: unknown, line: number): RenditionSpec[] {
  if (value === undefined) return [];
  const where = `--provenance-from: line ${line}`;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw usageError(
      `${where}: "renditions" must be a JSON object from kind to file, like {"preview-glb": "a.glb"}. Nothing was uploaded.`,
    );
  }
  return Object.entries(value).map(([kind, path]) => {
    if (!RENDITION_KIND.test(kind)) {
      throw usageError(
        `${where}: "${kind}" is not a valid rendition kind (${RENDITION_KIND_RULE}). Nothing was uploaded.`,
      );
    }
    if (typeof path !== "string" || path === "") {
      throw usageError(
        `${where}: the rendition "${kind}" needs the path of its file, a non-empty string. Nothing was uploaded.`,
      );
    }
    return { kind, path };
  });
}

/**
 * Reads the file of `--provenance-from`: one JSON object per line, `file` is the path of the file, `renditions` its
 * renditions (`parseRenditionField`), `metadata` its free metadata (`parseMetadataField`) and everything else its
 * provenance (`{"file": "a.png", "seed": 7, "prompt": "…"}`).
 * Empty lines do not count. The messages of `JSON.parse` and of the file system never appear in the output, because
 * they quote pieces of the input.
 */
async function readProvenanceFile(path: string): Promise<ProvenanceLine[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw usageError(`--provenance-from: cannot read the file "${path}".`);
  }
  const entries: ProvenanceLine[] = [];
  // A BOM at the start (editors on Windows) does not belong to the JSON of the first line.
  for (const [index, raw] of text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .entries()) {
    if (raw.trim() === "") continue;
    const line = index + 1;
    const result = parseJson(raw);
    if (!result.ok && result.problem === "unsafe-integer") {
      throw usageError(unsafeIntegerMessage(`--provenance-from: line ${line}`, result.digits));
    }
    if (!result.ok) throw usageError(`--provenance-from: line ${line} is not valid JSON.`);
    const parsed = result.value;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw usageError(
        `--provenance-from: line ${line} must be a JSON object like {"file": "a.png", "seed": 7}.`,
      );
    }
    // `renditions` and `metadata` do not belong to the provenance (a key named like that used to end up there).
    const { file, renditions, metadata, ...provenance } = parsed as Record<string, unknown>;
    if (typeof file !== "string" || file === "") {
      throw usageError(
        `--provenance-from: line ${line} has no "file" (the path of the file as given on the command line).`,
      );
    }
    entries.push({
      line,
      file,
      provenance,
      metadata: parseMetadataField(metadata, line),
      renditions: parseRenditionField(renditions, line),
    });
  }
  return entries;
}

/**
 * Assigns the lines to the files: a line's file must be on the command line (the same path, relative to the current
 * directory, not to the JSONL file), and each at most once. A file without a line has no provenance; the server reads
 * the PNG metadata.
 */
function lineByFile(
  entries: ProvenanceLine[],
  byPath: Map<string, LocalFile>,
): Map<LocalFile, ProvenanceLine> {
  const result = new Map<LocalFile, ProvenanceLine>();
  const lineOf = new Map<LocalFile, number>();
  for (const entry of entries) {
    const file = byPath.get(resolve(entry.file));
    if (!file) {
      throw usageError(
        `--provenance-from: "${entry.file}" (line ${entry.line}) is not one of the files given on the command line. Nothing was uploaded.`,
      );
    }
    const earlier = lineOf.get(file);
    if (earlier !== undefined) {
      throw usageError(
        `--provenance-from: line ${entry.line} repeats the file "${entry.file}" of line ${earlier}.`,
      );
    }
    lineOf.set(file, entry.line);
    result.set(file, entry);
  }
  return result;
}

/** A rendition, ready for upload. */
type RenditionFile = { kind: string; file: LocalFile };

/**
 * Checks the renditions' files before anything is uploaded: each must be a non-empty file (path relative to the current
 * directory, like `file`). The message names the line.
 */
async function renditionFiles(lines: Map<LocalFile, ProvenanceLine>) {
  const result = new Map<LocalFile, RenditionFile[]>();
  for (const [file, entry] of lines) {
    if (entry.renditions.length === 0) continue;
    const found: RenditionFile[] = [];
    for (const { kind, path } of entry.renditions) {
      try {
        found.push({
          kind,
          file: await localFile(path, `--provenance-from: line ${entry.line}, rendition ${kind}`),
        });
      } catch (err) {
        throw err instanceof CliError ? withHint(err, "Nothing was uploaded.") : err;
      }
    }
    result.set(file, found);
  }
  return result;
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}

export const setAdd: Subcommand = {
  name: "add",
  help: [
    "set add <project/set> <file…> [--provenance-from <jsonl>] [--idempotency-key <key>]",
    "  Upload files as candidates of a set, one candidate per file, in batches of 100.",
    optionsHelp([
      [
        "--provenance-from <jsonl>",
        'Where each file comes from: a file with one JSON object per line, "file" is the path as on the\ncommand line, the other fields are the provenance (tool, seed, prompt, …) of that candidate:\n{"file": "img1.png", "seed": 7, "prompt": "a blue anchor"}\nFiles without a line get none; the server reads the metadata of PNG files itself.\nThe field "renditions" is not provenance: it ships derived files with the candidate, kind to file,\ne.g. the 3D preview of a .blend: {"file": "a.blend", "renditions": {"preview-glb": "a.glb"}}\n(paths relative to the current directory; a file named in several lines goes up once).\nThe field "metadata" is not provenance either: it is the free metadata of the candidate, like\npush --meta, e.g. the grid of a sprite sheet (frames row by row from the top left, fps default 24):\n{"file": "boom.png", "metadata": {"spritesheet": {"columns": 8, "rows": 8, "frames": 60, "fps": 24}}}\nA path in the file that is not on the command line is an error, before anything is uploaded.',
      ],
      [
        "--idempotency-key <key>",
        "Make the run safe to repeat: each batch gets its own key derived from this one. After a failure, run\nthe same command with the same key and the batches already added are not added twice\n(default: a random key per run, named in the error message when it matters)",
      ],
    ]),
    "  Files over 50 MB go up in resumable chunks, like with push. The candidate set must exist (set create);",
    "  an asset is not a target, use push for it. With --json the output is {items, url}: the candidates in the",
    "  order of the files and the link to the set in the web UI.",
  ].join("\n"),
  options: {
    "provenance-from": { type: "string" },
    "idempotency-key": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    // First check everything that can be checked locally: a typo should upload nothing and need no login.
    const [refArg, ...paths] = positionals;
    if (refArg === undefined || paths.length === 0) {
      throw usageError("set add takes the candidate set (project/set) and at least one file.");
    }
    const ref = parseRef(refArg);
    const givenKey = stringOption(values, "idempotency-key");
    const runKey = checkIdempotencyKey(givenKey ?? newIdempotencyKey(), BATCH_SUFFIX);
    const provenanceFile = stringOption(values, "provenance-from");
    const entries = provenanceFile === undefined ? [] : await readProvenanceFile(provenanceFile);
    const files = await Promise.all(paths.map((path) => localFile(path, "File")));
    const byPath = new Map<string, LocalFile>();
    for (const file of files) {
      if (byPath.has(file.absolute)) throw usageError(`The file "${file.path}" is given twice.`);
      byPath.set(file.absolute, file);
    }
    const lines = lineByFile(entries, byPath);
    const renditions = await renditionFiles(lines);

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const lookup = createApiClient(ctx, connection);
    // No per-request deadline (default 30 s): an upload may take time, only Ctrl+C cancels it.
    const uploader = createApiClient(ctx, connection, { timeoutMs: 0 });
    const set = await resolveCandidateSet(server, lookup, ref);

    const shared = { signal: ctx.rt.signal, retries: UPLOAD_RETRIES };
    const resumption = createResumption(createUploadStore(ctx.statePath), server, (text) =>
      ctx.out.note(text),
    );
    const batches = chunks(files, CANDIDATES_PER_REQUEST);
    const added: Candidate[] = [];
    /** The hashes of the renditions already sent, by absolute path: each file is uploaded only once per run. */
    const sentRenditions = new Map<string, string>();
    try {
      for (const [index, batch] of batches.entries()) {
        ctx.out.note(
          batches.length > 1
            ? `Adding batch ${index + 1} of ${batches.length} (${batch.length} ${batch.length === 1 ? "file" : "files"}) to ${set.ref}…`
            : `Adding ${batch.length} ${batch.length === 1 ? "file" : "files"} to ${set.ref}…`,
        );
        const candidates = [];
        for (const file of batch) {
          // Renditions before creating: only their hashes go into the candidates. Lines as for the files.
          const shipped = [];
          for (const { kind, file: rendition } of renditions.get(file) ?? []) {
            let sha256 = sentRenditions.get(rendition.absolute);
            if (sha256 === undefined) {
              const options = await resumption.optionsFor(rendition, () =>
                ctx.out.note(
                  `Uploading ${kind} rendition ${basename(rendition.path)} (${formatSize(rendition.size)})…`,
                ),
              );
              sha256 = (await uploader.uploadBlob(rendition.data, { ...shared, ...options }))
                .sha256;
              sentRenditions.set(rendition.absolute, sha256);
            }
            shipped.push({ kind, sha256 });
          }
          // Large files get a line when their transfer begins (the files are uploaded one after another), small ones
          // none: a batch has up to 100.
          const upload: UploadFile = {
            path: basename(file.path),
            data: file.data,
            upload: await resumption.optionsFor(file, () =>
              ctx.out.note(`Uploading ${basename(file.path)} (${formatSize(file.size)})…`),
            ),
          };
          const provenance = lines.get(file)?.provenance ?? {};
          candidates.push({
            files: [upload],
            details: {
              provenance: Object.keys(provenance).length > 0 ? provenance : undefined,
              metadata: lines.get(file)?.metadata,
              renditions: shipped.length > 0 ? shipped : undefined,
            },
          });
        }
        // One key per batch: if the client retries a batch, it uses the same one, and a new run with the run's key does
        // not create the batches already created again.
        added.push(
          ...(await uploader.uploadCandidates(set.id, candidates, {
            ...shared,
            idempotencyKey: `${runKey}-${index + 1}`,
          })),
        );
      }
      await resumption.settled();
    } catch (err) {
      const restarted = await resumption.afterFailure(err);
      const failure = describeFailure(server, err);
      let explained = failure;
      if (added.length > 0) {
        // A new run without the key would create these candidates again.
        explained = withHint(
          failure,
          `${added.length} of ${files.length} files were already added to ${set.ref}. Run the same command again${givenKey === undefined ? ` with --idempotency-key ${runKey}` : ""}: the files already added are not added twice.`,
        );
      } else if (givenKey === undefined && outcomeUnknown(err, failure)) {
        // Without an answer (or after Ctrl+C) nobody knows whether the server created the batch.
        explained = withHint(
          failure,
          `Run the same command again with --idempotency-key ${runKey} to be sure nothing is added twice.`,
        );
      }
      throw restartHint(explained, restarted);
    }

    const rows = added.map((candidate) => {
      const main = candidate.files.find((f) => f.role === "main");
      return [`#${candidate.number}`, main?.path ?? "-", main ? formatSize(main.size) : "-"];
    });
    ctx.out.result(
      { items: added, url: set.url },
      [
        `Added ${added.length} ${added.length === 1 ? "candidate" : "candidates"} to ${plain(set.ref)}.`,
        `Web UI: ${plain(set.url)}`,
        renderTable(["CANDIDATE", "FILE", "SIZE"], rows),
      ].join("\n"),
    );
    for (const candidate of added) {
      const main = candidate.files.find((f) => f.role === "main");
      for (const { code } of candidate.warnings ?? []) {
        ctx.out.note(uploadWarningLine(code, `#${candidate.number} ${main?.path ?? ""}`.trim()));
      }
    }
  },
};
