import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { type Candidate, newIdempotencyKey, type UploadFile } from "@kiste/api";
import { CANDIDATES_PER_REQUEST } from "@kiste/core";
import { parseRef, resolveCandidateSet } from "../assets.ts";
import { createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, usageError } from "../errors.ts";
import { formatSize, plain, renderTable } from "../format.ts";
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

/** Zeichen, die für den Zusatz `-<Stapel>` am Schlüssel des Laufs frei bleiben (Stapel 1 bis 99999). */
const BATCH_SUFFIX = 6;

/** Eine Rendition aus dem Feld `renditions` einer Zeile: Art und Pfad wie in der Zeile (relativ zum aktuellen Verzeichnis). */
type RenditionSpec = { kind: string; path: string };

/** Herkunft, Metadaten und Renditions einer Datei aus einer Zeile der JSONL-Datei; `line` für Meldungen. */
type ProvenanceLine = {
  line: number;
  file: string;
  provenance: Record<string, unknown>;
  metadata: Record<string, unknown> | undefined;
  renditions: RenditionSpec[];
};

/**
 * Das Feld `metadata` einer Zeile: die freien Metadaten des Kandidaten (wie `push --meta`), ein JSON-Objekt, etwa das
 * Raster eines Sprite-Sheets (`{"spritesheet": {"columns": 8, "rows": 8}}`). Ob das Raster stimmt, prüft der Server.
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
 * Das Feld `renditions` einer Zeile: ein Objekt von Art zu Pfad (`{"preview-glb": "a.glb"}`), jede Art wie bei
 * `push --rendition`. Doppelte Arten gibt es nicht: In einem JSON-Objekt gilt jeder Schlüssel nur einmal.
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
 * Liest die Datei von `--provenance-from`: je Zeile ein JSON-Objekt, `file` ist der Pfad der Datei, `renditions` ihre
 * Renditions (`parseRenditionField`), `metadata` ihre freien Metadaten (`parseMetadataField`) und alles andere ihre
 * Herkunft (`{"file": "a.png", "seed": 7, "prompt": "…"}`).
 * Leere Zeilen zählen nicht. Die Meldungen von `JSON.parse` und des Dateisystems stehen nie in der Ausgabe, denn sie
 * zitieren Stücke der Eingabe.
 */
async function readProvenanceFile(path: string): Promise<ProvenanceLine[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw usageError(`--provenance-from: cannot read the file "${path}".`);
  }
  const entries: ProvenanceLine[] = [];
  // Ein BOM am Anfang (Editoren unter Windows) gehört nicht zum JSON der ersten Zeile.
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
    // `renditions` und `metadata` gehören nicht zur Herkunft (früher landete ein so genannter Schlüssel dort).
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
 * Ordnet die Zeilen den Dateien zu: Die Datei einer Zeile muss auf der Kommandozeile stehen (derselbe Pfad, relativ zum
 * aktuellen Verzeichnis, nicht zur JSONL-Datei), und jede höchstens einmal. Eine Datei ohne Zeile hat keine Herkunft;
 * die PNG-Metadaten liest der Server.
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

/** Eine Rendition, bereit zum Hochladen. */
type RenditionFile = { kind: string; file: LocalFile };

/**
 * Prüft die Dateien der Renditions, bevor etwas hochgeht: Jede muss eine nicht leere Datei sein (Pfad relativ zum
 * aktuellen Verzeichnis, wie `file`). Die Meldung nennt die Zeile.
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
    // Erst alles prüfen, was lokal geht: Ein Tippfehler soll nichts hochladen und keine Anmeldung brauchen.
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
    // Ohne Frist je Anfrage (Standard 30 s): Ein Upload darf dauern, nur Strg+C bricht ihn ab.
    const uploader = createApiClient(ctx, connection, { timeoutMs: 0 });
    const set = await resolveCandidateSet(server, lookup, ref);

    const shared = { signal: ctx.rt.signal, retries: UPLOAD_RETRIES };
    const resumption = createResumption(createUploadStore(ctx.statePath), server, (text) =>
      ctx.out.note(text),
    );
    const batches = chunks(files, CANDIDATES_PER_REQUEST);
    const added: Candidate[] = [];
    /** Die Hashes der schon gesendeten Renditions nach absolutem Pfad: Jede Datei geht je Lauf nur einmal hoch. */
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
          // Die Renditions vor dem Anlegen: Erst ihre Hashes stehen in den Kandidaten. Zeilen wie bei den Dateien.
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
          // Große Dateien bekommen eine Zeile, wenn ihre Übertragung beginnt (die Dateien gehen nacheinander hoch),
          // kleine keine: Ein Stapel hat bis zu 100.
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
        // Ein Schlüssel je Stapel: Wiederholt der Client einen Stapel, nimmt er denselben, und ein neuer Lauf mit dem
        // Schlüssel des Laufs legt die schon angelegten Stapel nicht noch einmal an.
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
        // Ein neuer Lauf ohne den Schlüssel legte diese Kandidaten noch einmal an.
        explained = withHint(
          failure,
          `${added.length} of ${files.length} files were already added to ${set.ref}. Run the same command again${givenKey === undefined ? ` with --idempotency-key ${runKey}` : ""}: the files already added are not added twice.`,
        );
      } else if (givenKey === undefined && outcomeUnknown(err, failure)) {
        // Ohne Antwort (oder nach Strg+C) weiß niemand, ob der Server den Stapel angelegt hat.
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
  },
};
