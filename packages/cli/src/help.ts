import type { Command } from "./commands/command.ts";

const GLOBAL_OPTIONS = `Options:
  --server <url>  Kiste server (overrides KISTE_SERVER and the saved login)
  --json          Machine-readable output. stdout is one JSON document, errors included:
                  {"error": {"code": "...", "message": "..."}}
  --quiet         Print only errors (--json output is still printed)
  --version       Print the CLI version and compare it with the server's
  -h, --help      Show this help`;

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
    GLOBAL_OPTIONS,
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
    GLOBAL_OPTIONS,
  ].join("\n");
}
