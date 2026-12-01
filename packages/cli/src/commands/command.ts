import type { ParseArgsOptionsConfig } from "node:util";
import type { Context } from "../context.ts";

export type CommandArgs = {
  /** Values of the command's and the global options; `parseArgs` checks them strictly (anything unknown is a usage error). */
  values: Record<string, string | boolean | (string | boolean)[] | undefined>;
  /** Arguments after the command name. */
  positionals: string[];
};

/**
 * A CLI command: a file in `commands/` and an entry in `commands/index.ts`. It prints its result through
 * `ctx.out.result` and reports errors as `CliError`; `run` takes care of the exit code and error output.
 */
export type Command = {
  name: string;
  /** One line for the list in `kiste --help`. */
  summary: string;
  /** Usage without `kiste`, e.g. `login [url]`. */
  usage: string;
  /** Detailed help text for `kiste <name> --help`, below the summary. */
  details?: string;
  /** The command's own options; the global ones (`--server`, `--json`, `--quiet`) always apply. */
  options?: ParseArgsOptionsConfig;
  run(ctx: Context, args: CommandArgs): Promise<void>;
};

/**
 * A subcommand of a command like `set` (`set create`, `set add`, …): a file in `commands/` and an entry in the command's
 * list. The options of all subcommands apply together to the command (`parseArgs` knows only one list); the command
 * rejects an option that does not belong to the chosen subcommand.
 */
export type Subcommand = {
  name: string;
  /** The subcommand's text for the command's help: first the usage line, then the explanation. */
  help: string;
  options: ParseArgsOptionsConfig;
  /** `positionals` are the arguments after the subcommand name. */
  run(ctx: Context, args: CommandArgs): Promise<void>;
};
