import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { CliError, usageError } from "../errors.ts";
import { emptyManifest, MANIFEST_NAME, writeManifest } from "../manifest.ts";
import type { Command } from "./command.ts";

export const init: Command = {
  name: "init",
  summary: `Create ${MANIFEST_NAME} here, the list of assets this repo uses`,
  usage: "init",
  details: [
    `Creates an empty ${MANIFEST_NAME} in the current directory, usually the root of the game's repo (ADR 0023).`,
    "From then on, kiste pull records every file it saves below this directory there, and kiste sync tells Kiste",
    "which versions the game uses. Exactly one repo reports for a Kiste project: the repo of its consumer (usually the",
    "game). Run it there; until that repo reports, Kiste cannot tell which assets are in use. A repo that only uses",
    "single assets of another Kiste project does not run kiste sync for now: each sync replaces the project's whole",
    "list. Fails if the file already exists.",
    "With --json the output is {path}.",
  ].join("\n"),
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw usageError("init takes no arguments.");
    const file = join(resolve("."), MANIFEST_NAME);
    if (
      await stat(file).then(
        () => true,
        () => false,
      )
    ) {
      throw new CliError("exists", `${file} already exists.`);
    }
    await writeManifest(file, emptyManifest());
    ctx.out.result(
      { path: file },
      `Created ${file}. Fetch assets with kiste pull, then run kiste sync after every change.`,
    );
  },
};
