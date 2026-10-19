import type { ParseArgsOptionsConfig } from "node:util";
import type { Context } from "../context.ts";

export type CommandArgs = {
  /** Werte der Optionen des Befehls und der globalen Optionen; `parseArgs` prüft sie streng (Unbekanntes ist ein Aufruffehler). */
  values: Record<string, string | boolean | (string | boolean)[] | undefined>;
  /** Argumente nach dem Namen des Befehls. */
  positionals: string[];
};

/**
 * Ein Befehl der CLI: eine Datei in `commands/` und ein Eintrag in `commands/index.ts`. Er gibt sein Ergebnis über
 * `ctx.out.result` aus und meldet Fehler als `CliError`; um Exit-Code und Fehlerausgabe kümmert sich `run`.
 */
export type Command = {
  name: string;
  /** Eine Zeile für die Liste in `kiste --help`. */
  summary: string;
  /** Aufruf ohne `kiste`, z. B. `login [url]`. */
  usage: string;
  /** Ausführlicher Hilfetext für `kiste <name> --help`, unter der Zusammenfassung. */
  details?: string;
  /** Eigene Optionen; die globalen (`--server`, `--json`, `--quiet`) gelten immer. */
  options?: ParseArgsOptionsConfig;
  run(ctx: Context, args: CommandArgs): Promise<void>;
};
