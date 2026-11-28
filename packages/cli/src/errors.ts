// Fehler, die die CLI dem Benutzer zeigt. Alles andere ist ein Programmfehler (siehe `toCliError`).

/** Exit-Codes: 0 ok, 1 Fehler zur Laufzeit, 2 falsche Benutzung (Befehl, Option oder Argument). */
export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_USAGE = 2;

export class CliError extends Error {
  /** Maschinenlesbar, steht bei `--json` im Fehlerobjekt (z. B. `usage`, `unauthorized`, `network`). */
  readonly code: string;
  readonly exitCode: number;
  /**
   * Der Code des Servers, wenn er einen schickte (z. B. `insufficient_scope`, wo `code` nur `forbidden` sagt). Steht
   * bei `--json` als `serverCode` im Fehlerobjekt; Menschen sehen ihn nicht.
   */
  readonly serverCode: string | undefined;
  /**
   * Daten zum Fehler, die ein Programm braucht, ohne die Meldung zu zerlegen (z. B. bei `slug_taken` das vorhandene
   * Projekt). Steht bei `--json` als `details` im Fehlerobjekt; Menschen lesen es in der Meldung.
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

  /** Derselbe Fehler mit anderem Code und anderer Meldung; Exit-Code, Code des Servers und Daten bleiben. */
  with(code: string, message: string): CliError {
    return new CliError(code, message, this.exitCode, this.serverCode, this.details);
  }
}

/** Ein Fehler, dessen Ergebnis der Befehl schon ausgegeben hat: `run` setzt nur den Exit-Code und gibt nichts mehr aus. */
export class ReportedError extends CliError {}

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
