import { type AssetType, COMMENT_MAX_LENGTH, deriveAssetType } from "@kiste/core";
import type { Anchor } from "@kiste/core/anchors";
import type { Asset, KisteClient, Version } from "@quirkfish/kiste-api";
import { explainNotFound, parseRef, resolveAsset, versionNumber } from "../assets.ts";
import { call, createApiClient, resolveConnection } from "../connection.ts";
import { CliError, usageError } from "../errors.ts";
import { describeAnchor, plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { integerOption, stringOption } from "../options.ts";
import type { Command, CommandArgs } from "./command.ts";

// ---------------------------------------------------------------- Location of the comment (F-53, ADR 0013)

/**
 * The options that pin a comment to a place in the version, and which file types each fits (we do not load the core's
 * table, `ANCHOR_KINDS_BY_TYPE`: it comes with Zod, which does not belong in the CLI; a test keeps both in line).
 * `surface` (3D) has no option: a place on the model is set by whoever sees it, through MCP or REST.
 */
const AT_OPTIONS = {
  "--at": {
    types: ["image", "video"],
    does: "points into an image or a video",
    use: "--at <x>,<y>",
  },
  "--at-time": {
    types: ["audio", "video"],
    does: "marks a time range in audio or video",
    use: "--at-time <from>-<to>",
  },
  "--at-line": {
    types: ["text"],
    does: "marks lines in a text file",
    use: "--at-line <from>[-<to>]",
  },
} as const;

const TYPE_LABEL: Record<AssetType, string> = {
  image: "an image",
  video: "a video",
  audio: "audio",
  text: "a text file",
  model: "a 3D model",
  other: "another kind of file",
};

/** What the call requires before the version is known: pixels need its image size, the file type its main file. */
type At =
  | { option: "--at"; x: number; y: number; px: boolean }
  | { option: "--at-time"; from: number; to: number | undefined }
  | { option: "--at-line"; from: number; to: number | undefined };

const NUMBER = String.raw`(\d+(?:\.\d+)?|\.\d+)`;
const AT_PATTERN = new RegExp(String.raw`^\s*${NUMBER}(px)?\s*,\s*${NUMBER}(px)?\s*$`, "i");

/** `--at <x>,<y>`: two numbers from 0 to 1, or two pixel values with the suffix `px`. */
function parseAt(raw: string): At {
  const match = AT_PATTERN.exec(raw);
  if (!match) {
    throw usageError(
      `--at must be <x>,<y>: two numbers from 0 to 1 (e.g. 0.61,0.56) or two pixel values with the suffix px (e.g. 624px,573px), not "${raw}".`,
    );
  }
  const [x, y] = [Number(match[1]), Number(match[3])];
  if (Boolean(match[2]) !== Boolean(match[4])) {
    throw usageError(
      `--at: write both as 0-1 or both as pixels with the suffix px, not mixed ("${raw}").`,
    );
  }
  const px = Boolean(match[2]);
  for (const [axis, value] of [
    ["x", x],
    ["y", y],
  ] as const) {
    if (!px && value > 1) {
      throw usageError(
        `--at: ${axis} must be from 0 to 1, not ${value}; pixels need the suffix px (e.g. --at 624px,573px).`,
      );
    }
  }
  return { option: "--at", x, y, px };
}

/** Seconds from `42`, `42.5` or `m:ss` (`0:42`, `1:02:03`), otherwise `undefined`. */
function seconds(text: string): number | undefined {
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
  const clock = /^(?:(\d+):)?(\d+):([0-5]\d(?:\.\d+)?)$/.exec(text);
  return clock
    ? Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3])
    : undefined;
}

/** `--at-time <from>[-<to>]`: seconds or `m:ss`. */
function parseAtTime(raw: string): At {
  const parts = raw.split("-").map((part) => part.trim());
  const [from, to] = parts.map(seconds);
  if (parts.length > 2 || from === undefined || (parts.length === 2 && to === undefined)) {
    throw usageError(
      `--at-time must be <from>[-<to>] in seconds or m:ss (e.g. 42-48 or 0:42-0:48), not "${raw}".`,
    );
  }
  if (to !== undefined && to < from) {
    throw usageError(`--at-time: the end (${parts[1]}) is before the start (${parts[0]}).`);
  }
  return { option: "--at-time", from, to };
}

/** `--at-line <from>[-<to>]`: line numbers from 1. */
function parseAtLine(raw: string): At {
  const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(raw);
  const [from, to] = [Number(match?.[1]), match?.[2] === undefined ? undefined : Number(match[2])];
  if (!match || from < 1 || (to !== undefined && to < 1)) {
    throw usageError(
      `--at-line must be <from>[-<to>] with line numbers from 1 (e.g. 12 or 12-14), not "${raw}".`,
    );
  }
  if (to !== undefined && to < from) {
    throw usageError(`--at-line: the last line (${to}) is before the first (${from}).`);
  }
  return { option: "--at-line", from, to };
}

/** The location from the options; at most one, and only what can be checked locally. */
function parseAtOptions(values: CommandArgs["values"]): At | undefined {
  const given = [
    ["--at", stringOption(values, "at"), parseAt],
    ["--at-time", stringOption(values, "at-time"), parseAtTime],
    ["--at-line", stringOption(values, "at-line"), parseAtLine],
  ] as const;
  const used = given.filter(([, raw]) => raw !== undefined);
  if (used.length > 1) throw usageError("Use only one of --at, --at-time and --at-line.");
  const [first] = used;
  return first?.[1] === undefined ? undefined : first[2](first[1]);
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const positive = (value: unknown): value is number => typeof value === "number" && value > 0;

/** A version's image size as the server reads it for `anchorPx`: first `metadata.auto.image`, then `width`/`height`. */
function imageSize(metadata: Record<string, unknown>) {
  const { width, height } = record(record(metadata.auto).image);
  if (positive(width) && positive(height)) return { width, height };
  return positive(metadata.width) && positive(metadata.height)
    ? { width: metadata.width, height: metadata.height }
    : undefined;
}

/**
 * The anchor for the server, checked against the version: the option must fit the file type of its main file
 * (otherwise exit 2 with what fits), and pixels are scaled to 0–1 with the version's image size. The server checks
 * everything else (rendition, range).
 */
function anchorFor(at: At, version: Version, label: string): Anchor {
  const main = version.files.find((f) => f.role === "main");
  const type = main ? deriveAssetType(main.mime, main.path) : "other";
  const { types, does } = AT_OPTIONS[at.option];
  if (!(types as readonly string[]).includes(type)) {
    const fitting = Object.values(AT_OPTIONS)
      .filter((option) => (option.types as readonly string[]).includes(type))
      .map((option) => option.use);
    const advice =
      fitting.length > 0
        ? `Use ${fitting.join(" or ")}.`
        : type === "model"
          ? "A spot on a 3D model (kind surface) can only be set with MCP add_comment or the REST API."
          : "A comment on this kind of file cannot point to a spot.";
    throw usageError(
      `${at.option} ${does}, but ${label} is ${TYPE_LABEL[type]}${main ? ` (${plain(main.path)})` : ""}. ${advice}`,
    );
  }
  if (at.option === "--at-time") return { kind: "time", from: at.from, to: at.to };
  if (at.option === "--at-line") return { kind: "lines", from: at.from, to: at.to };
  if (!at.px) return { kind: "point", x: at.x, y: at.y };

  const size = imageSize(version.metadata);
  if (!size) {
    // A job reads the size after the upload: it can be there in a moment, hence exit 1 and not 2.
    throw new CliError(
      "no_image_size",
      `${label} has no image size yet (it is read in the background after the upload), so pixels cannot be converted. Try again in a moment, or give the spot as 0-1, e.g. --at 0.61,0.56.`,
    );
  }
  for (const [value, extent] of [
    [at.x, size.width],
    [at.y, size.height],
  ] as const) {
    if (value >= extent) {
      throw usageError(`--at: ${value}px is outside the image (${size.width}×${size.height} px).`);
    }
  }
  return { kind: "point", x: at.x / size.width, y: at.y / size.height };
}

/** The version the comment is attached to, looked up (file type, image size), and the anchor for it. */
async function anchoredVersion(
  at: At,
  asset: Asset,
  requested: number | undefined,
  server: string,
  client: KisteClient,
) {
  const number = versionNumber(asset, requested);
  const found = await call(
    server,
    client.api.GET("/assets/{id}/versions/{n}", { params: { path: { id: asset.id, n: number } } }),
  ).catch((err) => {
    throw explainNotFound(err, `Version ${number} of ${asset.ref} not found.`);
  });
  const label = `${asset.ref} ${asset.kind === "candidate_set" ? "candidate #" : "v"}${number}`;
  return { version: number, anchor: anchorFor(at, found, label) };
}

// ---------------------------------------------------------------- Command

/** What `comment` does: a comment on a version, a reply to a thread or resolving a thread. */
type Mode =
  | { kind: "comment"; ref: string; version: number | undefined; body: string; at: At | undefined }
  | { kind: "reply"; id: string; body: string }
  | { kind: "resolve"; id: string; fixedIn: number | undefined };

/** The comment text: one argument, not empty, not longer than the server accepts. */
function bodyOf(text: string | undefined, many: boolean): string {
  if (text === undefined || many) {
    throw usageError(
      'Give the comment text as one argument; put it in quotes, e.g. kiste comment space/anchor "Needs more blue".',
    );
  }
  if (text.trim() === "") throw usageError("The comment text must not be empty.");
  if (text.length > COMMENT_MAX_LENGTH) {
    throw usageError(`The comment text is too long (at most ${COMMENT_MAX_LENGTH} characters).`);
  }
  return text;
}

/** Exactly one of the three kinds from the options and arguments; everything local is checked here before anything is sent. */
function parseMode(values: CommandArgs["values"], positionals: string[]): Mode {
  const reply = stringOption(values, "reply");
  const resolve = stringOption(values, "resolve");
  const version = integerOption(values, "version", { min: 1 });
  const fixedIn = integerOption(values, "fixed-in", { min: 1 });
  const at = parseAtOptions(values);
  const needsId = (name: string, value: string) => {
    if (value.trim() === "") throw usageError(`--${name} needs the id of a comment thread.`);
    return value;
  };

  if (reply !== undefined && resolve !== undefined) {
    throw usageError("Use either --reply or --resolve, not both.");
  }
  if (resolve !== undefined) {
    if (positionals.length > 0) {
      throw usageError("--resolve takes no further arguments (the version goes in --fixed-in).");
    }
    if (version !== undefined)
      throw usageError("--version does not go with --resolve; use --fixed-in.");
    if (at) throw usageError(`${at.option} does not go with --resolve.`);
    return { kind: "resolve", id: needsId("resolve", resolve), fixedIn };
  }
  if (fixedIn !== undefined) throw usageError("--fixed-in only goes with --resolve.");
  if (reply !== undefined) {
    if (version !== undefined) {
      throw usageError(
        "--version does not go with --reply: a reply belongs to the version of its thread.",
      );
    }
    if (at) {
      throw usageError(
        `${at.option} does not go with --reply: only the first comment of a thread points to a spot, a reply belongs to it.`,
      );
    }
    return {
      kind: "reply",
      id: needsId("reply", reply),
      body: bodyOf(positionals[0], positionals.length > 1),
    };
  }
  if (positionals.length === 0) {
    throw usageError(
      "comment takes the asset (project/asset) and the text, or --reply <id> <text>, or --resolve <id>.",
    );
  }
  return {
    kind: "comment",
    ref: parseRef(positionals[0]),
    version,
    body: bodyOf(positionals[1], positionals.length > 2),
    at,
  };
}

export const comment: Command = {
  name: "comment",
  summary: "Comment on a version, reply to a comment thread, or resolve one",
  usage: "comment <project/asset> <text>",
  details: [
    "  kiste comment <project/asset> <text>        Comment on the current version (or --version <n>)",
    "  kiste comment --reply <id> <text>           Reply to a comment thread (the id of its first comment)",
    "  kiste comment --resolve <id>                Mark a thread as done",
    "",
    "Options:",
    optionsHelp([
      [
        "--version <n>",
        "Version to comment on (default: the current one); for a candidate set, the candidate number",
      ],
      [
        "--reply <id>",
        "Reply to this thread instead of starting one; takes the text as its argument",
      ],
      ["--resolve <id>", "Resolve this thread"],
      ["--fixed-in <n>", "With --resolve: the version of the same asset that fixes the comment"],
      [
        "--at <x>,<y>",
        "Point at a spot in an image or video: two numbers from 0 to 1 from the top left, or pixels with the suffix px",
      ],
      [
        "--at-time <from>-<to>",
        "Mark a time range in audio or video: seconds or m:ss; the end is optional",
      ],
      [
        "--at-line <from>[-<to>]",
        "Mark lines in a text file: line numbers from 1; the last line is optional",
      ],
    ]),
    "",
    "A comment can point to a spot of the version, with at most one of --at, --at-time and --at-line. The option must fit",
    "the file type of the commented version (--at: image, video; --at-time: audio, video; --at-line: text), else the",
    "command ends with exit code 2 and says which one fits. Pixels (624px,573px) are converted with the image size of the",
    "version. The spot on a 3D model (kind surface) can only be set with MCP add_comment or the REST API. A spot belongs",
    "to the first comment of a thread: a reply has none, and it cannot be changed later. kiste feedback shows the spots.",
    "",
    "Examples:",
    '  kiste comment space/anchor "Rust is too orange" --at 0.61,0.56     a point in an image (0-1 from the top left)',
    '  kiste comment space/anchor "Rust is too orange" --at 624px,573px   the same point as pixels',
    '  kiste comment space/klang "Transition too hard" --at-time 0:42-0:48',
    '  kiste comment space/notiz "Unclear" --at-line 12-14',
    "",
    'The text is Markdown, one argument (use quotes; a text starting with "-" goes after "--"); @handle mentions',
    'a user. Thread ids are in the output of "kiste feedback" and of "kiste show --json" (plain "kiste show"',
    "does not print them). The check that --fixed-in is not older than the commented version is up to the server.",
    "With --json the output is the comment as the API returns it.",
  ].join("\n"),
  options: {
    version: { type: "string" },
    reply: { type: "string" },
    resolve: { type: "string" },
    "fixed-in": { type: "string" },
    at: { type: "string" },
    "at-time": { type: "string" },
    "at-line": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    const mode = parseMode(values, positionals);
    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);

    if (mode.kind === "resolve") {
      const resolved = await call(
        server,
        client.api.POST("/comments/{id}/resolve", {
          params: { path: { id: mode.id } },
          body: mode.fixedIn === undefined ? undefined : { version: mode.fixedIn },
        }),
      ).catch((err) => {
        throw explainNotFound(err, `Comment ${mode.id} not found.`);
      });
      // Whether the comment is on an asset or on a candidate is not in the comment: neutrally "version" (a candidate is
      // a version of its set).
      ctx.out.result(
        resolved,
        `Resolved comment ${plain(resolved.id)} on version ${resolved.version}${resolved.resolvedInVersion === null ? "" : ` (fixed in version ${resolved.resolvedInVersion})`}.`,
      );
      return;
    }

    if (mode.kind === "reply") {
      // Replies go to the thread's asset; only the comment knows its ID.
      const parent = await call(
        server,
        client.api.GET("/comments/{id}", { params: { path: { id: mode.id } } }),
      ).catch((err) => {
        throw explainNotFound(err, `Comment ${mode.id} not found.`);
      });
      const created = await call(
        server,
        client.api.POST("/assets/{id}/comments", {
          params: { path: { id: parent.assetId } },
          body: { body: mode.body, parentId: parent.id },
        }),
      );
      ctx.out.result(
        created,
        `Replied to thread ${plain(parent.id)} on version ${created.version} (comment ${plain(created.id)}).`,
      );
      return;
    }

    const asset = await resolveAsset(server, client, mode.ref);
    // An anchor belongs to a specific version: it is looked up and sent with its number, otherwise a new one could
    // come in between and the anchor would be attached to the wrong one.
    const anchored =
      mode.at && (await anchoredVersion(mode.at, asset, mode.version, server, client));
    // A candidate set has no current version: the candidate must be given there.
    const version =
      anchored?.version ??
      (asset.kind === "candidate_set" ? versionNumber(asset, mode.version) : mode.version);
    const created = await call(
      server,
      client.api.POST("/assets/{id}/comments", {
        params: { path: { id: asset.id } },
        body: { body: mode.body, version, anchor: anchored?.anchor },
      }),
    ).catch((err) => {
      // Without a version given the server picks it; then there is nothing the CLI could name.
      throw version === undefined
        ? err
        : explainNotFound(err, `Version ${version} of ${asset.ref} not found.`);
    });
    const where = created.anchor ? ` at ${describeAnchor(created.anchor, created.anchorPx)}` : "";
    ctx.out.result(
      created,
      `Commented on ${plain(asset.ref)} ${asset.kind === "candidate_set" ? "candidate #" : "v"}${created.version}${where} (comment ${plain(created.id)}).`,
    );
  },
};
