import type { Command } from "./commands/command.ts";

const GLOBAL_OPTION_ROWS: [string, string][] = [
  ["--server <url>", "Kiste server (overrides KISTE_SERVER and the last login)"],
  [
    "--json",
    'Machine-readable output. stdout is one JSON document, errors included:\n{"error": {"code": "...", "message": "..."}}',
  ],
  ["--quiet", "Print only errors (--json output is still printed)"],
  ["--version", "Print the CLI version and compare it with the server's"],
  ["-h, --help", "Show this help"],
];

/**
 * A list of options for the help: option on the left, description aligned on the right; line breaks in the description
 * are indented to the same column.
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
 * The global options; a command with its own `--version` (`pull`, `status`) hides the global one. In a command's help
 * they are called "Global options", because the command's own options are listed above them.
 */
const globalOptions = (command?: Command) =>
  `${command ? "Global options" : "Options"}:\n${optionsHelp(
    GLOBAL_OPTION_ROWS.filter(([option]) => !(option === "--version" && command?.options?.version)),
  )}`;

const FOOTER = `Environment:
  KISTE_SERVER, KISTE_TOKEN  Server and token; they take precedence over the saved login.
                             KISTE_TOKEN is only sent to KISTE_SERVER: it needs KISTE_SERVER,
                             and a --server naming another server is refused.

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
