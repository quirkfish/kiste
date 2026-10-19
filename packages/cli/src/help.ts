import type { Command } from "./commands/command.ts";

const GLOBAL_OPTION_ROWS: [string, string][] = [
  ["--server <url>", "Kiste server (overrides KISTE_SERVER and the saved login)"],
  [
    "--json",
    'Machine-readable output. stdout is one JSON document, errors included:\n{"error": {"code": "...", "message": "..."}}',
  ],
  ["--quiet", "Print only errors (--json output is still printed)"],
  ["--version", "Print the CLI version and compare it with the server's"],
  ["-h, --help", "Show this help"],
];

/**
 * Eine Liste von Optionen für die Hilfe: Option links, Beschreibung rechts ausgerichtet; Zeilenumbrüche in der
 * Beschreibung rücken auf dieselbe Spalte ein.
 */
export function optionsHelp(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([option]) => option.length));
  return rows
    .map(([option, description]) =>
      description
        .split("\n")
        .map((line, i) => `  ${(i === 0 ? option : "").padEnd(width)}  ${line}`.trimEnd())
        .join("\n"),
    )
    .join("\n");
}

/**
 * Die globalen Optionen; ein Befehl mit eigenem `--version` (`pull`, `status`) verdeckt das globale. In der Hilfe eines
 * Befehls heißen sie „Global options“, denn dort stehen darüber die eigenen.
 */
const globalOptions = (command?: Command) =>
  `${command ? "Global options" : "Options"}:\n${optionsHelp(
    GLOBAL_OPTION_ROWS.filter(([option]) => !(option === "--version" && command?.options?.version)),
  )}`;

const FOOTER = `Environment:
  KISTE_SERVER, KISTE_TOKEN  Server and token; they take precedence over the saved login

Exit codes: 0 ok, 1 error, 2 wrong usage`;

export function rootHelp(commands: readonly Command[]): string {
  const width = Math.max(...commands.map((c) => c.usage.length));
  return [
    "kiste - command line client for a Kiste server",
    "",
    "Usage: kiste [options] <command> [arguments]",
    "The options below work before or after the command; a command's own options go after its name.",
    "",
    "Commands:",
    ...commands.map((c) => `  ${c.usage.padEnd(width)}  ${c.summary}`),
    "",
    globalOptions(),
    "",
    FOOTER,
  ].join("\n");
}

export function commandHelp(command: Command): string {
  return [
    `Usage: kiste [options] ${command.usage}`,
    "",
    command.summary,
    ...(command.details ? ["", command.details] : []),
    "",
    globalOptions(command),
  ].join("\n");
}
