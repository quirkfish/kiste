import { basename, extname } from "node:path";
import { type Asset, newIdempotencyKey } from "@quirkfish/kiste-api";
import { explainNotFound, parseRef, resolveAsset } from "../assets.ts";
import { createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, usageError } from "../errors.ts";
import { formatSize, plain, uploadWarningLine } from "../format.ts";
import { optionsHelp } from "../help.ts";
import {
  jsonObjectOption,
  stringOption,
  stringsOption,
  tagsOption,
  textOption,
} from "../options.ts";
import { createUploadStore } from "../state.ts";
import {
  checkIdempotencyKey,
  createResumption,
  localFile,
  outcomeUnknown,
  RENDITION_KIND,
  RENDITION_KIND_RULE,
  restartHint,
  UPLOAD_RETRIES,
  withHint,
} from "../uploads.ts";
import type { Command, CommandArgs } from "./command.ts";

/** Asset name from the file name without extension (`hull.v2.glb` becomes `hull.v2`), at most 200 characters; like the web UI. */
function assetName(path: string): string {
  const file = basename(path);
  const name = file.slice(0, file.length - extname(file).length);
  return (name.trim() || file).slice(0, 200);
}

/** `--rendition <kind>=<file>`, repeatable; each kind only once. */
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
      throw usageError(`--rendition: "${kind}" is not a valid kind (${RENDITION_KIND_RULE}).`);
    }
    return { kind, path };
  });
  const kinds = renditions.map((r) => r.kind);
  const repeated = kinds.find((kind, i) => kinds.indexOf(kind) !== i);
  if (repeated) throw usageError(`--rendition: the kind "${repeated}" is given twice.`);
  return renditions;
}

/** What `push` does once the target is resolved: add a version to the asset or create an asset. */
type Plan = { kind: "version"; asset: Asset } | { kind: "asset"; project: string; name: string };

type Target = { kind: "version"; ref: string } | { kind: "asset"; project: string; name?: string };

/** Where the file goes: `--asset` (new version) or `--new` (new asset), exactly one. */
function parseTarget(values: CommandArgs["values"]): Target {
  const assetRef = stringOption(values, "asset");
  const project = stringOption(values, "new");
  const name = stringOption(values, "name");
  if (assetRef !== undefined && project === undefined) {
    // What describes a new asset belongs to `--new`; `kiste update` changes an existing one.
    for (const option of ["name", "description", "tag"]) {
      if (values[option] !== undefined) throw usageError(`--${option} only goes with --new.`);
    }
    return { kind: "version", ref: parseRef(assetRef) };
  }
  if (project !== undefined && assetRef === undefined) {
    // With an empty project or name the server would do something unexpected (404, or a name from the slug).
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
    "Give a new asset a description and tags: that is how it is found later (kiste search).",
    "",
    "Options:",
    optionsHelp([
      ["--name <name>", "Name of the new asset (with --new)"],
      [
        "--description <text|@file>",
        "Description of the new asset (with --new): what it is, in a few keywords or one sentence;\n@file reads it from a file",
      ],
      [
        "--tag <name>",
        'Tag for the new asset (with --new), repeatable: --tag style/rust --tag ship; lowercase,\n"/" makes it hierarchical',
      ],
      ["--note <text>", "Note for the version"],
      ["--meta <json|@file>", "Free metadata of the version, a JSON object"],
      [
        "--provenance <json|@file>",
        'Where the file comes from (tool, prompt, seed, sources, …), a JSON object. A version you built\nfrom candidate n of a raw-material set names it: {"sources": ["<project/set>#<n>"]}; then report\nit with kiste set built',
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
    description: { type: "string" },
    tag: { type: "string", multiple: true },
    note: { type: "string" },
    meta: { type: "string" },
    provenance: { type: "string" },
    rendition: { type: "string", multiple: true },
    "idempotency-key": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    // First check everything that can be checked locally: a typo should upload nothing and need no login.
    const [path, ...rest] = positionals;
    if (path === undefined || rest.length > 0) {
      throw usageError("push takes exactly one argument: the file to upload.");
    }
    const target = parseTarget(values);
    const description = await textOption(values, "description");
    const tags = tagsOption(values, "tag");
    const givenKey = stringOption(values, "idempotency-key");
    const key = checkIdempotencyKey(givenKey ?? newIdempotencyKey());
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
    // No per-request deadline (default 30 s): an upload may take time, only Ctrl+C cancels it.
    const uploader = createApiClient(ctx, connection, { timeoutMs: 0 });

    // Before uploading: creating a version on a candidate set would silently create a candidate.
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
      // Renditions first: only their hashes go into creating the version.
      const uploaded = [];
      for (const rendition of renditions) {
        ctx.out.note(
          `Uploading ${rendition.kind} rendition ${basename(rendition.path)} (${formatSize(rendition.size)})…`,
        );
        const blob = await uploader.uploadBlob(rendition.data, {
          ...shared,
          ...(await resumption.optionsFor(rendition)),
        });
        const mime = rendition.data.type;
        uploaded.push({ kind: rendition.kind, sha256: blob.sha256, ...(mime && { mime }) });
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
      // The key applies to the creation; the helpers repeat it with the same key after transient errors.
      const options = { ...shared, idempotencyKey: key };
      const size = formatSize(file.size);
      const renditionLine =
        uploaded.length > 0 ? `\nRenditions: ${uploaded.map((r) => r.kind).join(", ")}` : "";
      if (plan.kind === "version") {
        const version = await uploader.uploadVersion(plan.asset.id, files, details, options);
        ctx.out.result(
          version,
          `Pushed ${fileName} to ${plain(plan.asset.ref)} as version ${version.number} (${size})\nWeb UI: ${plain(plan.asset.url)}${renditionLine}`,
        );
        for (const { code } of version.warnings ?? []) {
          ctx.out.note(uploadWarningLine(code, fileName));
        }
      } else {
        const created = await uploader.uploadAsset(
          {
            project: plan.project,
            name: plan.name,
            description,
            tags: tags.length > 0 ? tags : undefined,
          },
          files,
          details,
          options,
        );
        const tagLine =
          created.tags.length > 0 ? `\nTags: ${created.tags.map(plain).join(", ")}` : "";
        ctx.out.result(
          created,
          `Created ${plain(created.ref)} from ${fileName} (${size}), version ${created.currentVersion ?? 1}\nWeb UI: ${plain(created.url)}${tagLine}${renditionLine}`,
        );
        for (const { code } of created.warnings ?? []) {
          ctx.out.note(uploadWarningLine(code, fileName));
        }
      }
      await resumption.settled();
    } catch (err) {
      const restarted = await resumption.afterFailure(err);
      const failure = describeFailure(server, err);
      // 404 when creating an asset means: the project does not exist (or the token may not see it).
      const explained =
        plan.kind === "asset"
          ? explainNotFound(
              failure,
              `Project ${plan.project} not found. Check the project slug and that your token may use it.`,
            )
          : failure;
      // Without an answer (also after Ctrl+C or a timeout) nobody knows whether the server created it: whoever tries
      // again uses the same key.
      const hinted =
        givenKey === undefined && outcomeUnknown(err, explained)
          ? withHint(
              explained,
              `Run the same command again with --idempotency-key ${key} to be sure nothing is created twice.`,
            )
          : explained;
      throw restartHint(hinted, restarted);
    }
  },
};
