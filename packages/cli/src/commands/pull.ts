import { createHash, randomBytes } from "node:crypto";
import { lstat, open, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { explainNotFound, parseRef, resolveAsset, versionNumber } from "../assets.ts";
import { call, createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, usageError } from "../errors.ts";
import { formatSize, plain, shortHash } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { MANIFEST_NAME, recordPull, UNNAMED_NOTE } from "../manifest.ts";
import { integerOption, stringOption } from "../options.ts";
import type { Command } from "./command.ts";

/**
 * Der Dateiname aus dem Pfad einer Version (`textures/hull.png` wird `hull.png`). Der Pfad kommt vom Server: Ein
 * Name, der aus dem Verzeichnis herausführte oder das Terminal des Lesers steuerte, wird nicht benutzt.
 */
function fileNameOf(path: string): string {
  const name = path.split(/[/\\]/).at(-1) ?? "";
  if (name === "" || name === "." || name === ".." || plain(name) !== name) {
    throw new CliError(
      "invalid_name",
      "The file name in this version is not usable as a local name. Choose one with -o <path>.",
    );
  }
  return name;
}

/** Was unter `path` liegt, ohne Symlinks aufzulösen (ein Link an der Stelle des Ziels zählt als belegt), sonst `undefined`. */
const entryAt = (path: string) => lstat(path).catch(() => undefined);

/**
 * Führt einen eigenen Aufruf des Dateisystems aus (Anlegen, Schreiben, Umbenennen). Scheitert er (EACCES, ENOSPC …),
 * ist das ein Fehler beim Schreiben von `target`, nie einer des Netzes: Nur der Code kommt in die Meldung, nie der Text
 * samt Pfaden. Fehler, die nicht aus diesen Aufrufen kommen, fasst das nicht an.
 */
const onDisk = <T>(target: string, operation: () => Promise<T>): Promise<T> =>
  operation().catch((err: unknown) => {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    throw new CliError("file", `Cannot write ${target} (${code ?? "unknown error"}).`);
  });

/** Wohin die Datei kommt: eine Datei (`-o datei`) oder ein Verzeichnis, in dem sie ihren Namen behält. */
type Destination = { dir: string; file?: string };

/**
 * Das Ziel aus `-o` (Verzeichnis, wenn es eins ist oder mit `/` endet; ohne `-o` das aktuelle), geprüft, bevor etwas
 * angefragt wird: Das Verzeichnis muss es geben.
 */
async function planDestination(output: string | undefined): Promise<Destination> {
  if (output === undefined) return { dir: resolve(".") };
  const info = await stat(output).catch(() => undefined);
  if (/[/\\]$/.test(output) || info?.isDirectory()) {
    if (!info?.isDirectory()) throw usageError(`-o: the directory "${output}" does not exist.`);
    return { dir: resolve(output) };
  }
  const file = resolve(output);
  const parent = await stat(dirname(file)).catch(() => undefined);
  if (!parent?.isDirectory()) {
    throw usageError(`-o: the directory "${dirname(file)}" does not exist.`);
  }
  return { dir: dirname(file), file };
}

export const pull: Command = {
  name: "pull",
  summary: "Download the main file of a version and verify its SHA-256",
  usage: "pull <project/asset>",
  details: [
    "Options:",
    optionsHelp([
      ["--version <n>", "Version to download (default: the current one)"],
      [
        "-o, --output <path>",
        "File or directory to save to (default: the file's name in the current directory)",
      ],
      ["--force", "Overwrite an existing file"],
    ]),
    "",
    "The file is written to a temporary file next to the target and renamed only when its SHA-256 matches",
    "the one the server has on record; otherwise nothing is left behind and the command fails. A version",
    "with more than one file saves only its main file.",
    `If a ${MANIFEST_NAME} lies in the target's directory or above (kiste init), the file is recorded there with`,
    "its path, ref, version and SHA-256, replacing an entry for the same path; kiste sync reports the list as what",
    "the repo uses, under its consumer name. In every repo that uses assets from Kiste, run kiste init once, fetch",
    "assets with kiste pull, and run kiste sync after every change; a repo reports for each project it has files",
    `from. Candidate sets are never recorded. A ${MANIFEST_NAME} without a consumer name gets a note on stderr.`,
    "With --json the output is {ref, version, file, path, size, sha256, recorded}; recorded is the path in",
    `${MANIFEST_NAME} or null.`,
  ].join("\n"),
  options: {
    version: { type: "string" },
    output: { type: "string", short: "o" },
    force: { type: "boolean" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) {
      throw usageError("pull takes exactly one argument: the asset (project/asset).");
    }
    const ref = parseRef(positionals[0]);
    const requested = integerOption(values, "version", { min: 1 });
    const force = values.force === true;
    const destination = await planDestination(stringOption(values, "output"));

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const lookup = createApiClient(ctx, connection);
    // Ohne Frist je Anfrage (Standard 30 s): Ein Download darf dauern, nur Strg+C bricht ihn ab.
    const downloader = createApiClient(ctx, connection, { timeoutMs: 0 });

    const asset = await resolveAsset(server, lookup, ref);
    const number = versionNumber(asset, requested);
    const version = await call(
      server,
      lookup.api.GET("/assets/{id}/versions/{n}", {
        params: { path: { id: asset.id, n: number } },
      }),
    ).catch((err) => {
      throw explainNotFound(err, `Version ${number} of ${asset.ref} not found.`);
    });
    const main = version.files.find((f) => f.role === "main");
    if (!main) throw new CliError("server", `Version ${number} of ${asset.ref} has no main file.`);

    const target = destination.file ?? join(destination.dir, fileNameOf(main.path));
    const taken = await entryAt(target);
    if (taken?.isDirectory()) throw new CliError("exists", `${target} is a directory.`);
    if (taken && !force) {
      throw new CliError("exists", `${target} already exists. Use --force to overwrite it.`);
    }

    // Neben dem Ziel, damit das Umbenennen am Ende im selben Dateisystem bleibt und atomar ist.
    const temporary = join(dirname(target), `.kiste-${randomBytes(4).toString("hex")}.part`);
    const hash = createHash("sha256");
    let size = 0;
    try {
      const response = await downloader.downloadFile(asset.id, number, main.path);
      // Die Datei zuerst anlegen: Ein Abbruch beim Öffnen darf sie nicht erst nach dem Aufräumen entstehen lassen.
      const file = await onDisk(target, () => open(temporary, "wx"));
      try {
        // Erst jetzt den Strom lesen: Ein Readable ohne Zuhörer, dessen Quelle abbricht, wirft einen unbehandelten Fehler.
        const body = response.body
          ? Readable.fromWeb(response.body as WebReadableStream)
          : Readable.from([]);
        // Selbst schreiben statt über einen Schreibstrom: So kommt ein Fehler des Dateisystems als solcher aus
        // `onDisk` und lässt sich nie mit einem Fehler des Netzes aus `body` verwechseln.
        await pipeline(
          body,
          async (chunks: AsyncIterable<Buffer>) => {
            for await (const chunk of chunks) {
              hash.update(chunk);
              size += chunk.length;
              await onDisk(target, () => file.writeFile(chunk));
            }
          },
          { signal: ctx.rt.signal },
        );
      } finally {
        // Die einzige Stelle, die die Datei schließt – auch wenn die Pipeline gar nicht erst beginnt.
        await file.close().catch(() => {});
      }
      const sha256 = hash.digest("hex");
      if (sha256 !== main.sha256 || size !== main.size) {
        throw new CliError(
          "hash_mismatch",
          `The downloaded file does not match the SHA-256 the server has on record for ${asset.ref} version ${number} (expected ${shortHash(main.sha256)}…, got ${shortHash(sha256)}…). Nothing was saved.`,
        );
      }
      // Zwischen der Prüfung am Anfang und jetzt kann das Ziel entstanden sein.
      if (!force && (await entryAt(target))) {
        throw new CliError("exists", `${target} already exists. Use --force to overwrite it.`);
      }
      await onDisk(target, () => rename(temporary, target));
      const others = version.files.length - 1;
      if (others > 0) {
        ctx.out.note(
          `Note: this version has ${others} more file${others === 1 ? "" : "s"} (${version.files
            .filter((f) => f !== main)
            .map((f) => plain(f.path))
            .join(", ")}); pull saves only the main file.`,
        );
      }
      const recorded =
        asset.kind === "asset"
          ? await recordPull(target, { ref: asset.ref, version: number, sha256 })
          : undefined;
      ctx.out.result(
        {
          ref: asset.ref,
          version: number,
          file: main.path,
          path: target,
          size,
          sha256,
          recorded: recorded?.path ?? null,
        },
        [
          `Saved ${asset.ref} version ${number} to ${target} (${formatSize(size)}, sha256 ${shortHash(sha256)}…)`,
          ...(recorded ? [`Recorded in ${recorded.file} as ${plain(recorded.path)}.`] : []),
        ].join("\n"),
      );
      // Auf stderr in jeder Betriebsart; stdout bleibt, wie es war.
      if (recorded && !recorded.named) ctx.out.alert(UNNAMED_NOTE);
    } catch (err) {
      // Kein halbes oder falsches Ergebnis: weder die Datei am Ziel noch die Temp-Datei daneben.
      await rm(temporary, { force: true }).catch(() => {});
      throw describeFailure(server, err);
    }
  },
};
