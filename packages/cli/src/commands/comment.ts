import { COMMENT_MAX_LENGTH } from "@kiste/core";
import { explainNotFound, parseRef, resolveAsset, versionNumber } from "../assets.ts";
import { call, createApiClient, resolveConnection } from "../connection.ts";
import { usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { integerOption, stringOption } from "../options.ts";
import type { Command, CommandArgs } from "./command.ts";

/** Was `comment` tut: ein Kommentar zu einer Version, eine Antwort auf einen Thread oder einen Thread erledigen. */
type Mode =
  | { kind: "comment"; ref: string; version: number | undefined; body: string }
  | { kind: "reply"; id: string; body: string }
  | { kind: "resolve"; id: string; fixedIn: number | undefined };

/** Der Text des Kommentars: ein Argument, nicht leer, nicht länger als der Server annimmt. */
function bodyOf(text: string | undefined, many: boolean): string {
  if (text === undefined || many) {
    throw usageError(
      'Give the comment text as one argument; put it in quotes, e.g. kiste comment space/anker "Needs more blue".',
    );
  }
  if (text.trim() === "") throw usageError("The comment text must not be empty.");
  if (text.length > COMMENT_MAX_LENGTH) {
    throw usageError(`The comment text is too long (at most ${COMMENT_MAX_LENGTH} characters).`);
  }
  return text;
}

/** Aus den Optionen und Argumenten genau eine der drei Arten; alles Lokale ist hier geprüft, bevor etwas gesendet wird. */
function parseMode(values: CommandArgs["values"], positionals: string[]): Mode {
  const reply = stringOption(values, "reply");
  const resolve = stringOption(values, "resolve");
  const version = integerOption(values, "version", { min: 1 });
  const fixedIn = integerOption(values, "fixed-in", { min: 1 });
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
    return { kind: "resolve", id: needsId("resolve", resolve), fixedIn };
  }
  if (fixedIn !== undefined) throw usageError("--fixed-in only goes with --resolve.");
  if (reply !== undefined) {
    if (version !== undefined) {
      throw usageError(
        "--version does not go with --reply: a reply belongs to the version of its thread.",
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
    ]),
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
      // Ob der Kommentar an einem Asset oder an einem Kandidaten hängt, steht nicht im Kommentar: neutral „version“
      // (ein Kandidat ist eine Version seines Sets).
      ctx.out.result(
        resolved,
        `Resolved comment ${plain(resolved.id)} on version ${resolved.version}${resolved.resolvedInVersion === null ? "" : ` (fixed in version ${resolved.resolvedInVersion})`}.`,
      );
      return;
    }

    if (mode.kind === "reply") {
      // Antworten gehen an das Asset des Threads; dessen ID kennt nur der Kommentar.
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
    // Ein Kandidaten-Set hat keine aktuelle Version: Dort muss der Kandidat angegeben sein.
    const version =
      asset.kind === "candidate_set" ? versionNumber(asset, mode.version) : mode.version;
    const created = await call(
      server,
      client.api.POST("/assets/{id}/comments", {
        params: { path: { id: asset.id } },
        body: { body: mode.body, version },
      }),
    ).catch((err) => {
      // Ohne Angabe wählt der Server die Version; dann gibt es nichts, was die CLI beim Namen nennen könnte.
      throw version === undefined
        ? err
        : explainNotFound(err, `Version ${version} of ${asset.ref} not found.`);
    });
    ctx.out.result(
      created,
      `Commented on ${plain(asset.ref)} ${asset.kind === "candidate_set" ? "candidate #" : "v"}${created.version} (comment ${plain(created.id)}).`,
    );
  },
};
