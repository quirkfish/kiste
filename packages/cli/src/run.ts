// Einstieg der CLI ohne Prozess: Argumente lesen, Befehl suchen und ausführen, Fehler ausgeben, Exit-Code liefern.
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { COMMANDS } from "./commands/index.ts";
import { createContext, type Runtime } from "./context.ts";
import { EXIT_OK, ReportedError, toCliError, usageError } from "./errors.ts";
import { commandHelp, rootHelp } from "./help.ts";
import { createOutput, type Output } from "./output.ts";
import { showVersion } from "./version-check.ts";

/** Globale Optionen, vor oder nach dem Befehl. */
const GLOBAL_OPTIONS = {
  server: { type: "string" },
  json: { type: "boolean" },
  quiet: { type: "boolean" },
  version: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

/** Führt `kiste <argv>` aus und liefert den Exit-Code (0 ok, 1 Fehler, 2 falsche Benutzung). */
export async function run(argv: string[], rt: Runtime): Promise<number> {
  // Erst nachsichtig lesen (nichts davon wirft): `--json` und `--quiet` müssen auch für die Fehlermeldung eines
  // falschen Aufrufs gelten, und der Befehl bestimmt, welche weiteren Optionen es gibt.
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
  // Optionen eines Befehls gehören hinter seinen Namen. Davor ist die Option unbekannt, und ihr Wert
  // (`--project foo upload`) gälte als Name des Befehls; dann hilft ein Hinweis mehr als "unbekannter Befehl".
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
  /** Eine unbekannte Option vor dem Namen des Befehls, falls es eine gibt. */
  misplacedOption: string | undefined,
  rt: Runtime,
  out: Output,
  mode: { json: boolean; quiet: boolean },
) {
  const command = COMMANDS.find((c) => c.name === name);
  // Jetzt streng: Unbekannte Optionen und fehlende Werte sind Aufruffehler.
  let parsed: ReturnType<typeof parseStrict>;
  try {
    parsed = parseStrict(argv, command?.options);
  } catch (err) {
    // Ein unbekannter Befehl ist die wahrscheinlichere Ursache als eine unbekannte Option (siehe `misplacedOption`).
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
