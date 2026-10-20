// Die gespeicherte Anmeldung (`kiste login`): Server und Token in einer JSON-Datei im Konfigurationsverzeichnis des Benutzers.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { CliError } from "./errors.ts";

export type StoredConfig = { server?: string; token?: string };

/**
 * Pfad der Konfigurationsdatei: `$XDG_CONFIG_HOME/kiste/config.json`, sonst `~/.config/kiste/config.json`, unter
 * Windows `%APPDATA%\kiste\config.json`. `undefined`, wenn sich kein Verzeichnis bestimmen lässt (kein Home).
 */
export function configFilePath(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  homedir: string | undefined,
): string | undefined {
  if (platform === "win32") {
    const base = env.APPDATA || (homedir ? win32.join(homedir, "AppData", "Roaming") : undefined);
    return base ? win32.join(base, "kiste", "config.json") : undefined;
  }
  // Laut XDG-Spezifikation gilt nur ein absoluter Pfad. POSIX-Pfade wie `win32` oben: Das Ergebnis hängt nur von
  // `platform` ab, nicht vom Rechner, auf dem der Code läuft (Tests unter Windows).
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg && posix.isAbsolute(xdg)) return posix.join(xdg, "kiste", "config.json");
  return homedir ? posix.join(homedir, ".config", "kiste", "config.json") : undefined;
}

const errnoCode = (err: unknown) => (err as NodeJS.ErrnoException).code ?? "unknown error";

/**
 * Liest die gespeicherte Anmeldung; ohne Datei `undefined`. Fehlermeldungen nennen nie den Inhalt der Datei: Die
 * Meldung von `JSON.parse` enthält ein Stück davon, und darin könnte das Token stehen.
 */
export async function loadConfig(path: string | undefined): Promise<StoredConfig | undefined> {
  if (!path) return undefined;
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if (errnoCode(err) === "ENOENT") return undefined;
    throw new CliError("config", `Cannot read ${path} (${errnoCode(err)})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CliError(
      "config",
      `${path} is not valid JSON. Delete it and run "kiste login" again.`,
    );
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new CliError(
      "config",
      `${path} has an unexpected format. Delete it and run "kiste login" again.`,
    );
  }
  const { server, token } = data as Record<string, unknown>;
  return {
    server: typeof server === "string" ? server : undefined,
    token: typeof token === "string" ? token : undefined,
  };
}

/**
 * Schreibt `text` atomar und nur für den Benutzer lesbar: in eine neue Temp-Datei neben dem Ziel (mit 0600 von der ersten
 * Sekunde an, `wx` folgt keinem Symlink), dann umbenennen. So ist die Datei nie lesbar für andere und nie halb
 * geschrieben, und eine ältere Datei mit weiteren Rechten wird ersetzt statt weiterverwendet. Das Verzeichnis bekommt
 * 0700. Fehler des Dateisystems gehen unverändert weiter.
 */
export async function writePrivateFile(path: string, text: string) {
  const dir = dirname(path);
  const temp = join(dir, `.kiste.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    const file = await open(temp, "wx", 0o600);
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, path);
  } catch (err) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** Schreibt die Anmeldung (siehe `writePrivateFile`); ohne Pfad und bei Fehlern ein `CliError`, der nur den Code nennt. */
export async function saveConfig(path: string | undefined, config: Required<StoredConfig>) {
  if (!path) {
    throw new CliError(
      "config",
      "Cannot find a directory for the login. Set XDG_CONFIG_HOME (or HOME) and try again.",
    );
  }
  try {
    await writePrivateFile(path, `${JSON.stringify(config, null, 2)}\n`);
  } catch (err) {
    throw new CliError("config", `Cannot write ${path} (${errnoCode(err)})`);
  }
}
