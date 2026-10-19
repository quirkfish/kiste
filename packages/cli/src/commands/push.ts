import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import {
  type Asset,
  DIRECT_UPLOAD_LIMIT,
  type FileUploadOptions,
  isTransient,
  KisteApiError,
  newIdempotencyKey,
} from "@kiste/api";
import { explainNotFound, parseRef, resolveAsset } from "../assets.ts";
import { createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, usageError } from "../errors.ts";
import { formatSize, plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { mimeOfPath } from "../mime.ts";
import { jsonObjectOption, stringOption, stringsOption } from "../options.ts";
import { createUploadStore, type UploadKey, type UploadStore } from "../state.ts";
import type { Command, CommandArgs } from "./command.ts";

/**
 * Wiederholungen je Schritt nach Netzwerkfehlern und 502/503/504, wie in der Web-UI (ADR 0011): zusammen rund eine
 * Minute, damit ein Neustart des Servers einen Upload nicht scheitern lässt. Der Standard des Clients (3) gibt nach 7 s auf.
 */
const UPLOAD_RETRIES = 6;

/** Sichtbare ASCII-Zeichen ohne Leerzeichen, höchstens 255: Was der Server als `Idempotency-Key` annimmt. */
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;
/** Art einer Rendition, wie der Server sie prüft. */
const RENDITION_KIND = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Asset-Name aus dem Dateinamen ohne Endung (`rumpf.v2.glb` wird `rumpf.v2`), höchstens 200 Zeichen; wie die Web-UI. */
function assetName(path: string): string {
  const file = basename(path);
  const name = file.slice(0, file.length - extname(file).length);
  return (name.trim() || file).slice(0, 200);
}

type LocalFile = Awaited<ReturnType<typeof localFile>>;

/** Eine Datei, die hochgeladen werden soll: gelesen wird erst beim Senden und in Abschnitten, nie ganz im Speicher. */
async function localFile(path: string, what: string) {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw usageError(`${what}: "${path}" is not a file.`);
  if (info.size === 0)
    throw usageError(`${what}: "${path}" is empty; Kiste does not store empty files.`);
  return {
    path,
    absolute: resolve(path),
    size: info.size,
    mtimeMs: info.mtimeMs,
    data: await openAsBlob(path, { type: mimeOfPath(path) }),
  };
}

/**
 * Wie ein Upload einer Datei an einen früheren anknüpft. Nur Dateien über 50 MB gehen in tus-Abschnitten und lassen sich
 * fortsetzen; kleinere gehen in einem `PUT`, da gibt es nichts fortzusetzen. Der Stand liegt in `state.ts`.
 */
function createResumption(store: UploadStore, server: string, note: (text: string) => void) {
  const keys: UploadKey[] = [];
  return {
    /** Die Optionen für `uploadBlob` bzw. `UploadFile.upload`; ohne etwas Fortsetzbares keine. */
    async optionsFor(file: LocalFile): Promise<FileUploadOptions | undefined> {
      if (file.size <= DIRECT_UPLOAD_LIMIT) return undefined;
      const key = { server, path: file.absolute, size: file.size, mtimeMs: file.mtimeMs };
      keys.push(key);
      const uploadUrl = await store.find(key);
      if (uploadUrl) note(`Resuming the earlier upload of ${basename(file.path)}…`);
      return {
        uploadUrl,
        // Jeden neuen Upload merken (auch den, der an die Stelle eines vom Server vergessenen tritt) ...
        onUploadUrl: (url) => void store.save(key, url),
        // ... und vergessen, sobald der Server alles hat: Danach führt die Adresse ins Leere.
        onProgress: (sent, total) => {
          if (sent >= total) void store.forget(key);
        },
      };
    },

    /**
     * Nach einem Fehler: Der Stand bleibt, wenn ein neuer Lauf dort weitermachen kann (Verbindung weg, Strg+C, abgelaufene
     * Anmeldung); sonst gilt er als abgelehnt und der nächste Lauf beginnt von vorn.
     */
    async afterFailure(err: unknown) {
      const resumable =
        isTransient(err) ||
        (err instanceof CliError && err.code === "cancelled") ||
        (err instanceof KisteApiError && err.status === 401);
      if (!resumable) await Promise.all(keys.map((key) => store.forget(key)));
      await store.settled();
    },

    /** Wartet, bis der Stand geschrieben ist (vor dem Ende des Befehls). */
    settled: () => store.settled(),
  };
}

/** `--rendition <art>=<datei>`, mehrfach erlaubt; jede Art nur einmal. */
function parseRenditions(values: string[]): { kind: string; path: string }[] {
  const renditions = values.map((value) => {
    const split = value.indexOf("=");
    const kind = value.slice(0, split);
    const path = value.slice(split + 1);
    if (split < 1 || !path) {
      throw usageError(
        `--rendition expects <kind>=<file>, e.g. preview-glb=model.glb, not "${value}".`,
      );
    }
    if (!RENDITION_KIND.test(kind)) {
      throw usageError(
        `--rendition: "${kind}" is not a valid kind (lowercase letters and digits, separated by single hyphens, e.g. preview-glb).`,
      );
    }
    return { kind, path };
  });
  const kinds = renditions.map((r) => r.kind);
  const repeated = kinds.find((kind, i) => kinds.indexOf(kind) !== i);
  if (repeated) throw usageError(`--rendition: the kind "${repeated}" is given twice.`);
  return renditions;
}

/** Was `push` tut, nachdem das Ziel aufgelöst ist: eine Version an das Asset hängen oder ein Asset anlegen. */
type Plan = { kind: "version"; asset: Asset } | { kind: "asset"; project: string; name: string };

type Target = { kind: "version"; ref: string } | { kind: "asset"; project: string; name?: string };

/** Wohin die Datei geht: `--asset` (neue Version) oder `--new` (neues Asset), genau eins. */
function parseTarget(values: CommandArgs["values"]): Target {
  const assetRef = stringOption(values, "asset");
  const project = stringOption(values, "new");
  const name = stringOption(values, "name");
  if (assetRef !== undefined && project === undefined) {
    if (name !== undefined) throw usageError("--name only goes with --new.");
    return { kind: "version", ref: parseRef(assetRef) };
  }
  if (project !== undefined && assetRef === undefined) {
    // Der Server täte mit einem leeren Projekt oder Namen etwas Unerwartetes (404, oder ein Name aus dem Slug).
    if (project.trim() === "")
      throw usageError("--new needs the project (slug or ID), not an empty value.");
    if (name !== undefined && name.trim() === "") throw usageError("--name must not be empty.");
    return { kind: "asset", project, name };
  }
  throw usageError(
    "Say where the file goes: --asset <project/asset> for a new version, or --new <project> for a new asset.",
  );
}

export const push: Command = {
  name: "push",
  summary: "Upload a file as a new version of an asset, or as a new asset",
  usage: "push <file>",
  details: [
    "Target (exactly one):",
    optionsHelp([
      ["--asset <project/asset>", "Add the file as a new version of an existing asset"],
      [
        "--new <project>",
        "Create a new asset; its name is --name or the file name without extension",
      ],
    ]),
    "",
    "Options:",
    optionsHelp([
      ["--name <name>", "Name of the new asset (with --new)"],
      ["--note <text>", "Note for the version"],
      ["--meta <json|@file>", "Free metadata of the version, a JSON object"],
      [
        "--provenance <json|@file>",
        "Where the file comes from (tool, prompt, seed, …), a JSON object",
      ],
      [
        "--rendition <kind>=<file>",
        "Ship a derived file with the version, e.g. the 3D preview of a .blend:\n--rendition preview-glb=model.glb (repeatable, one per kind)",
      ],
      [
        "--idempotency-key <key>",
        "Make the upload safe to repeat: after a failure, run the same command with the same key\nand no second version or asset appears (default: a random key per run)",
      ],
    ]),
    "",
    "Files over 50 MB go up in resumable chunks; a dropped connection is retried for about a minute. If a run",
    "stops (Ctrl+C, a longer outage), the same command with the same unchanged file continues where it left off.",
    'A candidate set is not a target: its entries come with "kiste set add".',
    "With --json the output is the created version (--asset) or the created asset (--new).",
  ].join("\n"),
  options: {
    asset: { type: "string" },
    new: { type: "string" },
    name: { type: "string" },
    note: { type: "string" },
    meta: { type: "string" },
    provenance: { type: "string" },
    rendition: { type: "string", multiple: true },
    "idempotency-key": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    // Erst alles prüfen, was lokal geht: Ein Tippfehler soll nichts hochladen und keine Anmeldung brauchen.
    const [path, ...rest] = positionals;
    if (path === undefined || rest.length > 0) {
      throw usageError("push takes exactly one argument: the file to upload.");
    }
    const target = parseTarget(values);
    const givenKey = stringOption(values, "idempotency-key");
    const key = givenKey ?? newIdempotencyKey();
    if (!IDEMPOTENCY_KEY.test(key)) {
      throw usageError(
        "--idempotency-key must be 1 to 255 visible ASCII characters without spaces.",
      );
    }
    const metadata = await jsonObjectOption(values, "meta");
    const provenance = await jsonObjectOption(values, "provenance");
    const file = await localFile(path, "File");
    const renditions = await Promise.all(
      parseRenditions(stringsOption(values, "rendition")).map(async (r) => ({
        kind: r.kind,
        ...(await localFile(r.path, `--rendition ${r.kind}`)),
      })),
    );

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const lookup = createApiClient(ctx, connection);
    // Ohne Frist je Anfrage (Standard 30 s): Ein Upload darf dauern, nur Strg+C bricht ihn ab.
    const uploader = createApiClient(ctx, connection, { timeoutMs: 0 });

    // Vor dem Hochladen: Das Anlegen einer Version an einem Kandidaten-Set legte stillschweigend einen Kandidaten an.
    const plan: Plan =
      target.kind === "version"
        ? { kind: "version", asset: await resolveAsset(server, lookup, target.ref) }
        : { kind: "asset", project: target.project, name: target.name ?? assetName(path) };
    if (plan.kind === "version" && plan.asset.kind === "candidate_set") {
      throw new CliError(
        "candidate_set",
        `${plan.asset.ref} is a candidate set, not an asset: "kiste push" would not add a version to it. Add candidates with "kiste set add" instead. Nothing was uploaded.`,
      );
    }

    const shared = { signal: ctx.rt.signal, retries: UPLOAD_RETRIES };
    const fileName = basename(path);
    const resumption = createResumption(createUploadStore(ctx.statePath), server, (text) =>
      ctx.out.note(text),
    );
    try {
      // Die Renditions zuerst: Erst ihre Hashes stehen im Anlegen der Version.
      const uploaded = [];
      for (const rendition of renditions) {
        ctx.out.note(
          `Uploading ${rendition.kind} rendition ${basename(rendition.path)} (${formatSize(rendition.size)})…`,
        );
        const blob = await uploader.uploadBlob(rendition.data, {
          ...shared,
          ...(await resumption.optionsFor(rendition)),
        });
        uploaded.push({ kind: rendition.kind, sha256: blob.sha256 });
      }
      ctx.out.note(`Uploading ${fileName} (${formatSize(file.size)})…`);
      const files = [
        { path: fileName, data: file.data, upload: await resumption.optionsFor(file) },
      ];
      const details = {
        note: stringOption(values, "note"),
        metadata,
        provenance,
        renditions: uploaded.length > 0 ? uploaded : undefined,
      };
      // Der Schlüssel gilt für das Anlegen; die Hilfen wiederholen es mit demselben nach vorübergehenden Fehlern.
      const options = { ...shared, idempotencyKey: key };
      const size = formatSize(file.size);
      const extra =
        uploaded.length > 0 ? `\nRenditions: ${uploaded.map((r) => r.kind).join(", ")}` : "";
      if (plan.kind === "version") {
        const version = await uploader.uploadVersion(plan.asset.id, files, details, options);
        ctx.out.result(
          version,
          `Pushed ${fileName} to ${plain(plan.asset.ref)} as version ${version.number} (${size})${extra}`,
        );
      } else {
        const created = await uploader.uploadAsset(
          { project: plan.project, name: plan.name },
          files,
          details,
          options,
        );
        ctx.out.result(
          created,
          `Created ${plain(created.ref)} from ${fileName} (${size}), version ${created.currentVersion ?? 1}${extra}`,
        );
      }
      await resumption.settled();
    } catch (err) {
      await resumption.afterFailure(err);
      const failure = describeFailure(server, err);
      // 404 beim Anlegen eines Assets heißt: Das Projekt gibt es nicht (oder das Token darf es nicht).
      const explained =
        plan.kind === "asset"
          ? explainNotFound(
              failure,
              `Project ${plan.project} not found. Check the project slug and that your token may use it.`,
            )
          : failure;
      // Ohne Antwort weiß niemand, ob der Server angelegt hat: Wer es noch einmal versucht, nimmt denselben Schlüssel.
      if (givenKey === undefined && isTransient(err)) {
        const sentence = /[.!?]$/.test(explained.message)
          ? explained.message
          : `${explained.message}.`;
        throw new CliError(
          explained.code,
          `${sentence} Run the same command again with --idempotency-key ${key} to be sure nothing is created twice.`,
        );
      }
      throw explained;
    }
  },
};
