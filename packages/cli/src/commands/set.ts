import { usageError } from "../errors.ts";
import type { Command, Subcommand } from "./command.ts";
import { setAdd } from "./set-add.ts";
import { setBuilt } from "./set-built.ts";
import { setCreate } from "./set-create.ts";
import { setFavorite } from "./set-favorite.ts";
import { setPromote } from "./set-promote.ts";

const SUBCOMMANDS: readonly Subcommand[] = [setCreate, setAdd, setBuilt, setFavorite, setPromote];

export const set: Command = {
  name: "set",
  summary:
    "Work with candidate sets: create one, add candidates, report built versions, mark your favorite, keep others as assets",
  usage: "set <create|add|built|favorite|promote> …",
  details: [
    "A candidate set collects the results of a run (images, models), each with its own provenance, for review",
    "in the web UI. Commands:",
    "",
    ...SUBCOMMANDS.flatMap((sub) => [sub.help, ""]),
    "Sets are referenced like assets (project/set). Their options go after the subcommand name.",
  ].join("\n"),
  // `parseArgs` knows one list per command; `run` accepts only what belongs to the chosen subcommand.
  options: Object.fromEntries(SUBCOMMANDS.flatMap((sub) => Object.entries(sub.options))),
  async run(ctx, { values, positionals }) {
    const [name, ...rest] = positionals;
    const sub = SUBCOMMANDS.find((candidate) => candidate.name === name);
    if (!sub) {
      throw usageError(
        `set needs a subcommand: ${SUBCOMMANDS.map((s) => s.name).join(", ")}${name === undefined ? "" : `, not "${name}"`}. Run "kiste set --help" for usage.`,
      );
    }
    for (const option of Object.keys(values)) {
      if (option in (set.options ?? {}) && !(option in sub.options)) {
        throw usageError(`--${option} does not go with "set ${sub.name}".`);
      }
    }
    await sub.run(ctx, { values, positionals: rest });
  },
};
