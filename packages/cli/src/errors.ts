// Fehler, die die CLI dem Benutzer zeigt. Alles andere ist ein Programmfehler (siehe `toCliError`).

/** Exit-Codes: 0 ok, 1 Fehler zur Laufzeit, 2 falsche Benutzung (Befehl, Option oder Argument). */
export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

export class CliError extends Error {
  /** Maschinenlesbar, steht bei `--json` im Fehlerobjekt (z. B. `usage`, `unauthorized`, `network`). */
  readonly code: string;
  readonly exitCode: number;

  constructor(code: string, message: string, exitCode = EXIT_ERROR) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

export const usageError = (message: string) => new CliError("usage", message, EXIT_USAGE);

/**
 * Macht aus einem beliebigen Fehler einen `CliError`. Stacktraces zeigt die CLI nie; die Meldung läuft wie jede Ausgabe
 * durch `Output` und verliert dort das Token.
 */
export function toCliError(err: unknown): CliError {
  if (err instanceof CliError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new CliError("internal", `Unexpected error: ${message}`);
}
