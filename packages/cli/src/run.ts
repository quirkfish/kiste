// The CLI's entry point without a process: read the arguments, find and run the command, print errors, return the exit code.
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { COMMANDS } from "./commands/index.ts";
import { createContext, type Runtime } from "./context.ts";
import { EXIT_OK, ReportedError, toCliError, usageError } from "./errors.ts";
import { commandHelp, rootHelp } from "./help.ts";
import { createOutput, type Output } from "./output.ts";
import { showVersion } from "./version-check.ts";

/** Global options, before or after the command. */
const GLOBAL_OPTIONS = {
  server: { type: "string" },
  json: { type: "boolean" },
  quiet: { type: "boolean" },
  version: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

/** Runs `kiste <argv>` and returns the exit code (0 ok, 1 error, 2 wrong usage). */
export async function run(argv: string[], rt: Runtime): Promise<number> {
  // Read leniently first (none of this throws): `--json` and `--quiet` must also apply to the error message of a wrong
  // call, and the command determines which further options exist.
  const pre = parseArgs({
    args: argv,
    options: GLOBAL_OPTIONS,
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  const json = pre.values.json === true;
  const quiet = pre.values.quiet === true;
  const out = createOutput({ stdout: rt.stdout, stderr: rt.stderr, json, quiet });
  // A command's options belong after its name. Before it the option is unknown, and its value (`--project foo upload`)
  // would count as the command name; then a hint helps more than "unknown command".
  const nameToken = pre.tokens.find((t) => t.kind === "positional");
  const misplaced = pre.tokens.find(
    (t) =>
      t.kind === "option" &&
      !(t.name in GLOBAL_OPTIONS) &&
      (nameToken === undefined || t.index < nameToken.index),
  );
  try {
    await dispatch(
      argv,
      pre.positionals[0],
      misplaced?.kind === "option" ? misplaced.rawName : undefined,
      rt,
      out,
      {
        json,
        quiet,
      },
    );
    return EXIT_OK;
  } catch (err) {
    const error = toCliError(err);
    if (!(error instanceof ReportedError)) out.error(error);
    return error.exitCode;
  }
}

async function dispatch(
  argv: string[],
  name: string | undefined,
  /** An unknown option before the command name, if there is one. */
  misplacedOption: string | undefined,
  rt: Runtime,
  out: Output,
  mode: { json: boolean; quiet: boolean },
) {
  const command = COMMANDS.find((c) => c.name === name);
  // Now strictly: unknown options and missing values are usage errors.
  let parsed: ReturnType<typeof parseStrict>;
  try {
    parsed = parseStrict(argv, command?.options);
  } catch (err) {
    // An unknown command is the likelier cause than an unknown option (see `misplacedOption`).
    if (name !== undefined && !command) throw unknownCommand(name, misplacedOption);
    throw usageError(err instanceof Error ? err.message : String(err));
  }
  const { values, positionals } = parsed;

  if (values.help === true) {
    rt.stdout.write(`${command ? commandHelp(command) : rootHelp(COMMANDS)}\n`);
    return;
  }
  const ctx = createContext(rt, out, {
    server: typeof values.server === "string" ? values.server : undefined,
    ...mode,
  });
  if (values.version === true) return showVersion(ctx);
  if (!name) throw usageError('No command given. Run "kiste --help" for usage.');
  if (!command) throw unknownCommand(name, misplacedOption);
  await command.run(ctx, { values, positionals: positionals.slice(1) });
}

function unknownCommand(name: string, misplacedOption: string | undefined) {
  const hint = misplacedOption
    ? ` If ${misplacedOption} is an option of a command, put it after the command name.`
    : "";
  return usageError(`Unknown command "${name}".${hint} Run "kiste --help" for usage.`);
}

function parseStrict(argv: string[], options: ParseArgsOptionsConfig = {}) {
  return parseArgs({
    args: argv,
    options: { ...GLOBAL_OPTIONS, ...options },
    allowPositionals: true,
    strict: true,
  });
}
