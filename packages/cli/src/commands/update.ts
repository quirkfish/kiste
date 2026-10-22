import { parseRef, resolveAsset } from "../assets.ts";
import { call, createApiClient, resolveConnection } from "../connection.ts";
import { CliError, usageError } from "../errors.ts";
import { DESCRIPTION_EXCERPT, excerpt, plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { stringOption, tagsOption, textOption } from "../options.ts";
import { withHint } from "../uploads.ts";
import type { Command } from "./command.ts";

export const update: Command = {
  name: "update",
  summary: "Change the name, description or tags of an asset or a candidate set",
  usage: "update <project/asset|project/set>",
  details: [
    "Options (at least one):",
    optionsHelp([
      ["--name <name>", "New display name (the reference stays)"],
      [
        "--description <text|@file>",
        "New description; an empty text clears it, @file reads it from a file",
      ],
      ["--tag <name>", "Add this tag, repeatable; the other tags stay"],
      ["--untag <name>", "Remove this tag, repeatable; the other tags stay"],
    ]),
    "",
    'Tag names are lowercased, "/" makes them hierarchical (stil/rost); a tag to remove that the asset does not',
    "have is ignored. Works the same on a candidate set (project/set), e.g. to say what it is for:",
    '  kiste update space-boys/sound-ui-ready --description "Ready sound of the arcade menu" --tag sound/ui',
    "Needs the scopes read and write. With --json the output is the asset (or set) as the API returns it.",
  ].join("\n"),
  options: {
    name: { type: "string" },
    description: { type: "string" },
    tag: { type: "string", multiple: true },
    untag: { type: "string", multiple: true },
  },
  async run(ctx, { values, positionals }) {
    // Erst alles prüfen, was lokal geht: Ein Tippfehler soll nichts ändern und keine Anmeldung brauchen.
    if (positionals.length !== 1) {
      throw usageError(
        "update takes one argument: the asset or candidate set (project/asset or project/set).",
      );
    }
    const ref = parseRef(positionals[0]);
    const name = stringOption(values, "name");
    if (name !== undefined && name.trim() === "") throw usageError("--name must not be empty.");
    const description = await textOption(values, "description");
    const add = tagsOption(values, "tag");
    const remove = tagsOption(values, "untag");
    // „Schiff“ hinzufügen und „schiff“ entfernen ist derselbe Tag: lieber ein Fehler als ein verlorener Tag.
    const both = add.find((tag) => remove.includes(tag));
    if (both !== undefined) {
      throw usageError(`"${both}" is given to both --tag and --untag; use one of them.`);
    }
    const changesTags = add.length > 0 || remove.length > 0;
    if (name === undefined && description === undefined && !changesTags) {
      throw usageError("Say what to change: --name, --description, --tag or --untag.");
    }

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    // Ein Kandidaten-Set ist ein Asset der Art `candidate_set`: dieselben Routen ändern Name, Beschreibung und Tags.
    const asset = await resolveAsset(server, client, ref);

    let updated = asset;
    // `PUT` ersetzt die Liste: die vorhandenen Tags lesen, ändern, zurückschreiben. Wer gleichzeitig Tags ändert,
    // verliert dabei seine Änderung (ponytail: letzter Schreiber gewinnt; ein Tag-Abgleich am Server bräuchte eine neue Route).
    // Die Tags zuerst: Sie können am Server noch scheitern (mehr als 100), Name und Beschreibung nach der Prüfung kaum.
    if (changesTags) {
      const tags = [...new Set([...asset.tags, ...add])].filter((tag) => !remove.includes(tag));
      updated = await call(
        server,
        client.api.PUT("/assets/{id}/tags", { params: { path: { id: asset.id } }, body: { tags } }),
      );
    }
    if (name !== undefined || description !== undefined) {
      try {
        updated = await call(
          server,
          client.api.PATCH("/assets/{id}", {
            params: { path: { id: asset.id } },
            body: { name, description },
          }),
        );
      } catch (err) {
        throw changesTags && err instanceof CliError
          ? withHint(err, "The tags were already changed; name and description were not.")
          : err;
      }
    }

    const lines = [`Updated ${plain(updated.ref)}`];
    if (name !== undefined) lines.push(`Name: ${plain(updated.name)}`);
    if (description !== undefined) {
      lines.push(`Description: ${excerpt(updated.description, DESCRIPTION_EXCERPT) || "(none)"}`);
    }
    if (changesTags) {
      lines.push(
        `Tags: ${updated.tags.length > 0 ? updated.tags.map(plain).join(", ") : "(none)"}`,
      );
    }
    lines.push(`Web UI: ${plain(updated.url)}`);
    ctx.out.result(updated, lines.join("\n"));
  },
};
