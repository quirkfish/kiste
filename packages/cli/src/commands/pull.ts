import { createHash, randomBytes } from "node:crypto";
import { link, lstat, open, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { deriveAssetType } from "@kiste/core";
import { explainNotFound, parseRef, resolveAsset, versionNumber } from "../assets.ts";
import { call, createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, usageError } from "../errors.ts";
import { formatSize, plain, shortHash } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { MANIFEST_NAME, recordPull, UNNAMED_NOTE } from "../manifest.ts";
import { mimeOfPath } from "../mime.ts";
import { integerOption, stringOption } from "../options.ts";
import type { Command } from "./command.ts";

/** The kinds of file whose name `pull` takes from the server: media, which no tool reads as code or configuration. */
const MEDIA = new Set(["image", "audio", "video", "model"]);

/**
 * Windows device names, with any extension and with spaces before it (`CON`, `nul.txt`, `COM1 .png`): opening one
 * opens the device, not a file. The superscript digits count too.
 */
const DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(\..*)?$/i;

/**
 * Why a name from the server must not become a local file name, or `undefined`. The uploader chooses the name and a new
 * version is current at once, so `kiste pull` without `-o` must not write what a tool in the directory would read
 * (`.npmrc`, `.envrc`, `CLAUDE.md`, `conftest.py`, `Makefile`), what a shell reads as an option (`-rf`), what Windows
 * reads as a device or a stream (`CON`, `a.txt:stream`) or shortens (`trailing.`), our own `kiste.json`, or a name with
 * characters the reader cannot see. Beyond that only a media file whose extension fits its type keeps its name.
 */
export function unsafeName(name: string, mime: string): string | undefined {
  if (name === "" || name === "." || name === "..") return "it is empty or a directory";
  if (plain(name) !== name) return "it contains control or invisible characters";
  if (name.startsWith(".")) return "it starts with a dot";
  if (name.startsWith("-")) return "it starts with -";
  if (name.includes(":")) return "it contains a colon";
  if (/[. ]$/.test(name)) return "it ends with a dot or a space";
  if (DEVICE_NAME.test(name)) return "it is a Windows device name";
  if (name.toLowerCase() === MANIFEST_NAME) return `it is ${MANIFEST_NAME}`;
  const byExtension = deriveAssetType(mimeOfPath(name), name);
  if (!MEDIA.has(byExtension) || deriveAssetType(mime, name) !== byExtension) {
    return "only image, audio, video and model files whose extension fits their type keep their name";
  }
  return undefined;
}

/**
 * The file name from a version's main file (`textures/hull.png` becomes `hull.png`). The name comes from the server: it
 * is used only if `unsafeName` finds nothing wrong with it, otherwise `-o <file>` has to name the file.
 */
function fileNameOf(file: { path: string; mime: string }): string {
  const name = file.path.split(/[/\\]/).at(-1) ?? "";
  const why = unsafeName(name, file.mime);
  if (why !== undefined) {
    throw new CliError(
      "invalid_name",
      `The file name in this version is not usable as a local name (${why}). Choose one with -o <file>.`,
    );
  }
  return name;
}

/** What lies at `path`, without resolving symlinks (a link in the target's place counts as taken), otherwise `undefined`. */
const entryAt = (path: string) => lstat(path).catch(() => undefined);

/**
 * Runs one of our own file system calls (create, write, rename). If it fails (EACCES, ENOSPC …), that is an error
 * writing `target`, never a network error: only the code goes into the message, never the text with its paths. Errors
 * that do not come from these calls are left alone.
 */
const onDisk = <T>(target: string, operation: () => Promise<T>): Promise<T> =>
  operation().catch((err: unknown) => {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    throw new CliError("file", `Cannot write ${target} (${code ?? "unknown error"}).`);
  });

/** File systems without hard links (FAT, some network shares) answer `link` with one of these. */
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EINVAL"]);

/**
 * Moves the finished `temporary` to `target` without ever overwriting an entry there (no `--force`). The target may have
 * appeared since the check at the start; a check followed by `rename` would still leave a gap in which another process
 * creates it and `rename` replaces it. `link` fails atomically with `EEXIST` instead, after which the temporary file goes.
 * Only where the file system has no hard links does it fall back to the check right before `rename`.
 */
async function placeNew(temporary: string, target: string): Promise<void> {
  const exists = () =>
    new CliError("exists", `${target} already exists. Use --force to overwrite it.`);
  try {
    await link(temporary, target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "EEXIST") throw exists();
    if (!code || !NO_LINKS.has(code)) {
      throw new CliError("file", `Cannot write ${target} (${code ?? "unknown error"}).`);
    }
    if (await entryAt(target)) throw exists();
    await onDisk(target, () => rename(temporary, target));
    return;
  }
  // The target is in place; the second name of the same file goes. If that fails, only a hidden `.part` file remains.
  await rm(temporary, { force: true }).catch(() => {});
}

/** Where the file goes: a file (`-o file`) or a directory in which it keeps its name. */
type Destination = { dir: string; file?: string };

/**
 * The target from `-o` (a directory if it is one or ends with `/`; without `-o` the current one), checked before
 * anything is requested: the directory must exist.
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
        "File or directory to save to (default: the file's name in the current directory, only for image, audio, video and model files)",
      ],
      ["--force", "Overwrite an existing file"],
    ]),
    "",
    "The file is written to a temporary file next to the target and renamed only when its SHA-256 matches",
    "the one the server has on record; otherwise nothing is left behind and the command fails. A version",
    "with more than one file saves only its main file.",
    "Without -o <file> the file keeps the name the uploader gave it, but only an image, audio, video or model file",
    "whose extension fits its type, and never a name that starts with a dot or -, contains a colon or invisible",
    `characters, ends with a dot or a space, is a Windows device name or ${MANIFEST_NAME}; anything else needs -o <file>`,
    "(error invalid_name). Fetch files into a repo with -o <path> anyway: the path is then yours, not the uploader's.",
    `If a ${MANIFEST_NAME} lies in the target's directory or above (kiste init), the file is recorded there with`,
    "its path, ref, version and SHA-256, replacing an entry for the same path; kiste sync reports the list as what",
    "the repo uses, under its consumer name. In every repo that uses assets from Kiste, run kiste init once, fetch",
    "assets with kiste pull -o <path>, and run kiste sync after every change; a repo reports for each project it has files",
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
    // No per-request deadline (default 30 s): a download may take time, only Ctrl+C cancels it.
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

    const target = destination.file ?? join(destination.dir, fileNameOf(main));
    const taken = await entryAt(target);
    if (taken?.isDirectory()) throw new CliError("exists", `${target} is a directory.`);
    if (taken && !force) {
      throw new CliError("exists", `${target} already exists. Use --force to overwrite it.`);
    }

    // Next to the target, so that the final rename stays on the same file system and is atomic.
    const temporary = join(dirname(target), `.kiste-${randomBytes(4).toString("hex")}.part`);
    const hash = createHash("sha256");
    let size = 0;
    try {
      const response = await downloader.downloadFile(asset.id, number, main.path);
      // Create the file first: a cancellation while opening must not let it appear only after the cleanup.
      const file = await onDisk(target, () => open(temporary, "wx"));
      try {
        // Read the stream only now: a Readable without a listener whose source aborts throws an unhandled error.
        const body = response.body
          ? Readable.fromWeb(response.body as WebReadableStream)
          : Readable.from([]);
        // Write ourselves instead of through a write stream: that way a file system error comes out of `onDisk` as such
        // and can never be confused with a network error from `body`.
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
        // The only place that closes the file, even if the pipeline never starts.
        await file.close().catch(() => {});
      }
      const sha256 = hash.digest("hex");
      if (sha256 !== main.sha256 || size !== main.size) {
        throw new CliError(
          "hash_mismatch",
          `The downloaded file does not match the SHA-256 the server has on record for ${asset.ref} version ${number} (expected ${shortHash(main.sha256)}…, got ${shortHash(sha256)}…). Nothing was saved.`,
        );
      }
      if (force) await onDisk(target, () => rename(temporary, target));
      else await placeNew(temporary, target);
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
      // On stderr in every mode; stdout stays as it was.
      if (recorded && !recorded.named) ctx.out.alert(UNNAMED_NOTE);
    } catch (err) {
      // No half or wrong result: neither the file at the target nor the temp file next to it.
      await rm(temporary, { force: true }).catch(() => {});
      throw describeFailure(server, err);
    }
  },
};
