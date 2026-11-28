import { stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { USAGE_DEFAULT_CONSUMER, validConsumer } from "@kiste/core";
import { createApiClient, resolveConnection } from "../connection.ts";
import { CliError, ReportedError, usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import {
  consumerOf,
  emptyManifest,
  MANIFEST_NAME,
  readManifest,
  writeManifest,
} from "../manifest.ts";
import { stringOption } from "../options.ts";
import { reportUsage } from "../usage.ts";
import type { Command } from "./command.ts";

/** Der Name eines Verzeichnisses in der Form des ADR 0026 (klein, `[a-z0-9-]`, höchstens 64 Zeichen); sonst `default`. */
export function consumerFromDirectory(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return validConsumer(slug) ? slug : USAGE_DEFAULT_CONSUMER;
}

export const init: Command = {
  name: "init",
  summary: `Create ${MANIFEST_NAME} here, the list of assets this repo uses`,
  usage: "init [--name <name>]",
  details: [
    "Options:",
    optionsHelp([
      [
        "--name <name>",
        "The name this repo reports under: a-z, 0-9 and -, 1 to 64 characters (default: the directory's name)",
      ],
    ]),
    "",
    `Creates an empty ${MANIFEST_NAME} in the current directory, usually the root of a repo that uses assets from`,
    "Kiste (ADR 0023, 0026). It names the repo's consumer: Kiste keeps one list of used versions per project and",
    "consumer. Run kiste init once in every repo that uses assets from Kiste. From then on, kiste pull records every",
    "file it saves below this directory there, and kiste sync tells Kiste which versions the repo uses, under its",
    "name, for every project it has files from. Fails if the file already exists.",
    `With --name on an existing ${MANIFEST_NAME}, the repo is renamed: the old name reports an empty list for every`,
    `project of the file, the new name is written, and the next kiste sync reports under it. The same name changes`,
    "nothing. A project the token cannot reach (HTTP 404 or 403) is skipped: the rename still completes, a message on",
    "stderr names the project, and the command exits with 1; its old list stays until a project admin signs it off in",
    `the project's settings or the old name reports an empty list for it. A ${MANIFEST_NAME} without a name (from before ADR 0026) reports as "${USAGE_DEFAULT_CONSUMER}".`,
    "With --json the output is {path, consumer}, on a rename also {previous, retracted, skipped}.",
  ].join("\n"),
  options: { name: { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw usageError("init takes no arguments.");
    const given = stringOption(values, "name");
    if (given !== undefined && !validConsumer(given)) {
      throw usageError(
        "--name: use 1 to 64 characters of a-z, 0-9 and - (no capitals, no spaces).",
      );
    }
    const dir = resolve(".");
    const file = join(dir, MANIFEST_NAME);
    const present = await stat(file).then(
      () => true,
      () => false,
    );
    if (!present) {
      const consumer = given ?? consumerFromDirectory(basename(dir));
      await writeManifest(file, { ...emptyManifest(), consumer });
      ctx.out.result(
        { path: file, consumer },
        `Created ${file} for the consumer ${plain(consumer)}. Fetch assets with kiste pull, then run kiste sync after every change.`,
      );
      return;
    }
    if (given === undefined) throw new CliError("exists", `${file} already exists.`);

    const manifest = await readManifest(file);
    const previous = consumerOf(manifest);
    if (given === previous) {
      ctx.out.result(
        { path: file, consumer: given, previous, retracted: [], skipped: [] },
        `${file} already reports as ${plain(given)}. Nothing changed.`,
      );
      return;
    }
    // Erst abmelden, dann schreiben: Scheitert das Abmelden, bleibt die Datei, und der Befehl lässt sich wiederholen.
    const retracted: string[] = [];
    const skipped: string[] = [];
    if (manifest.projects.length > 0) {
      const connection = await resolveConnection(ctx);
      const client = createApiClient(ctx, connection);
      for (const project of manifest.projects) {
        const result = await reportUsage(connection, client, project, previous, []);
        (result ? retracted : skipped).push(project);
      }
    }
    await writeManifest(file, { ...manifest, consumer: given });
    ctx.out.result(
      { path: file, consumer: given, previous, retracted, skipped },
      [
        ...retracted.map((p) => `${plain(p)}: signed off ${plain(previous)}.`),
        `${file} now names the consumer ${plain(given)}; the next kiste sync reports under the new name.`,
      ].join("\n"),
    );
    for (const p of skipped) {
      ctx.out.alert(
        `Could not sign off ${plain(previous)} in ${plain(p)}: the token cannot reach it (HTTP 404 or 403). Its list stays in the game there until a project admin signs it off in the project's settings ("Verbraucher", "Abmelden"), or until ${plain(previous)} reports an empty list for it.`,
      );
    }
    if (skipped.length > 0) {
      throw new ReportedError(
        "skipped",
        `Could not sign off ${previous} in ${skipped.length} project${skipped.length === 1 ? "" : "s"}.`,
      );
    }
  },
};
