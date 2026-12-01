// The saved login (`kiste login`): server and token in a JSON file in the user's config directory.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { CliError } from "./errors.ts";

export type StoredConfig = { server?: string; token?: string };

/**
 * Path of the config file: `$XDG_CONFIG_HOME/kiste/config.json`, otherwise `~/.config/kiste/config.json`, on Windows
 * `%APPDATA%\kiste\config.json`. `undefined` if no directory can be determined (no home).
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
  // According to the XDG specification only an absolute path counts. POSIX paths like `win32` above: the result depends
  // only on `platform`, not on the machine the code runs on (tests on Windows).
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg && posix.isAbsolute(xdg)) return posix.join(xdg, "kiste", "config.json");
  return homedir ? posix.join(homedir, ".config", "kiste", "config.json") : undefined;
}

const errnoCode = (err: unknown) => (err as NodeJS.ErrnoException).code ?? "unknown error";

/**
 * Reads the saved login; `undefined` without a file. Error messages never quote the file's content: the message of
 * `JSON.parse` contains a piece of it, and the token could be in there.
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
 * Writes `text` atomically and readable only by the user: into a new temp file next to the target (0600 from the first
 * second, `wx` follows no symlink), then renames it. So the file is never readable by others and never half written,
 * and an older file with wider permissions is replaced instead of reused. The directory gets 0700. File system errors
 * pass through unchanged.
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

/** Writes the login (see `writePrivateFile`); without a path and on errors a `CliError` that names only the code. */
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
