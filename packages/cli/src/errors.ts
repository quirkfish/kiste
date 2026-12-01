// Errors the CLI shows the user. Everything else is a bug (see `toCliError`).

/** Exit codes: 0 ok, 1 runtime error, 2 wrong usage (command, option or argument). */
export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

export class CliError extends Error {
  /** Machine-readable, in the error object with `--json` (e.g. `usage`, `unauthorized`, `network`). */
  readonly code: string;
  readonly exitCode: number;
  /**
   * The server's code if it sent one (e.g. `insufficient_scope`, where `code` only says `forbidden`). In the error
   * object as `serverCode` with `--json`; humans do not see it.
   */
  readonly serverCode: string | undefined;
  /**
   * Data about the error that a program needs without parsing the message (e.g. the existing project for
   * `slug_taken`). In the error object as `details` with `--json`; humans read it in the message.
   */
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: string,
    message: string,
    exitCode = EXIT_ERROR,
    serverCode?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.exitCode = exitCode;
    this.serverCode = serverCode;
    this.details = details;
  }

  /** The same error with a different code and message; exit code, server code and details stay. */
  with(code: string, message: string): CliError {
    return new CliError(code, message, this.exitCode, this.serverCode, this.details);
  }
}

/** An error whose result the command has already printed: `run` only sets the exit code and prints nothing more. */
export class ReportedError extends CliError {}

export const usageError = (message: string) => new CliError("usage", message, EXIT_USAGE);

/**
 * Turns any error into a `CliError`. The CLI never shows stack traces; the message goes through `Output` like any
 * output and loses the token there.
 */
export function toCliError(err: unknown): CliError {
  if (err instanceof CliError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new CliError("internal", `Unexpected error: ${message}`);
}
