import { usageError } from "../errors.ts";
import type { Command, Subcommand } from "./command.ts";
import { projectCreate } from "./project-create.ts";

const SUBCOMMANDS: readonly Subcommand[] = [projectCreate];

export const project: Command = {
  name: "project",
  summary: "Work with projects: create one",
  usage: "project <create> …",
  details: [
    "A project holds assets and candidate sets; its slug is the first part of every reference (project/asset).",
    "Commands:",
    "",
    ...SUBCOMMANDS.flatMap((sub) => [sub.help, ""]),
    "Options go after the subcommand name.",
  ].join("\n"),
  // `parseArgs` knows one list per command; `run` accepts only what belongs to the chosen subcommand.
  options: Object.fromEntries(SUBCOMMANDS.flatMap((sub) => Object.entries(sub.options))),
  async run(ctx, { values, positionals }) {
    const [name, ...rest] = positionals;
    const sub = SUBCOMMANDS.find((candidate) => candidate.name === name);
    if (!sub) {
      throw usageError(
        `project needs a subcommand: ${SUBCOMMANDS.map((s) => s.name).join(", ")}${name === undefined ? "" : `, not "${name}"`}. Run "kiste project --help" for usage.`,
      );
    }
    for (const option of Object.keys(values)) {
      if (option in (project.options ?? {}) && !(option in sub.options)) {
        throw usageError(`--${option} does not go with "project ${sub.name}".`);
      }
    }
    await sub.run(ctx, { values, positionals: rest });
  },
};
