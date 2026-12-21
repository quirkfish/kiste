// The saved logins (`kiste login`): one token per server in a JSON file in the user's config directory (ADR 0031).
import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { CliError } from "./errors.ts";

/**
 * The saved logins. `servers` maps a normalised server URL (`normalizeServerUrl`) to its token; a token is only ever sent
 * to the server it is stored under. `current` is the server of the last `kiste login`, the default when neither
 * `--server` nor `KISTE_SERVER` names one.
 */
export type StoredConfig = {
  current?: string;
  servers: Record<string, { token: string }>;
  /**
   * The file is in the old format (one `token` without a valid `server`): the token is not used, because nobody knows
   * which server it belongs to. The user has to log in again.
   */
  orphanedToken?: boolean;
};

/**
 * Normalises a server URL for use as a key; the same rules as `normalizeServerUrl` in `connection.ts` (which imports this
 * module, so the function lives here).
 */
export function serverKey(input: string): string | undefined {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username || url.password || url.search || url.hash) return undefined;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** The config with `token` stored for `server` (a normalised URL), which becomes the current server. */
export function withLogin(
  config: StoredConfig | undefined,
  server: string,
  token: string,
): StoredConfig {
  return { current: server, servers: { ...config?.servers, [server]: { token } } };
}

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
 * Reads the saved logins; `undefined` without a file. Error messages never quote the file's content: the message of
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
      `${path} is not valid JSON. Delete it and run "kiste login <url>" again.`,
    );
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw unexpected(path);
  return parseConfig(data as Record<string, unknown>, path);
}

const unexpected = (path: string) =>
  new CliError(
    "config",
    `${path} has an unexpected format. Delete it and run "kiste login <url>" again.`,
  );

/**
 * The file's content as `StoredConfig`. The old format of a single login (`{ server, token }`, before ADR 0031) is read
 * as the login for that server; a token without a valid server is kept out (`orphanedToken`). The next `kiste login`
 * writes the new format.
 */
function parseConfig(data: Record<string, unknown>, path: string): StoredConfig {
  if (!("servers" in data)) {
    const server = typeof data.server === "string" ? serverKey(data.server) : undefined;
    const token = typeof data.token === "string" && data.token !== "" ? data.token : undefined;
    if (token && server) return { current: server, servers: { [server]: { token } } };
    return { current: server, servers: {}, orphanedToken: token !== undefined };
  }
  const { current, servers } = data;
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
    throw unexpected(path);
  }
  const result: StoredConfig["servers"] = {};
  for (const [key, entry] of Object.entries(servers)) {
    const token = (entry as { token?: unknown } | null)?.token;
    // Only keys that are already normalised: a key that only normalises to a server could be one written by hand for a
    // different server than the reader thinks.
    if (serverKey(key) !== key || typeof token !== "string" || token === "") throw unexpected(path);
    result[key] = { token };
  }
  return {
    current: typeof current === "string" ? serverKey(current) : undefined,
    servers: result,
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

/** Writes the logins (see `writePrivateFile`); without a path and on errors a `CliError` that names only the code. */
export async function saveConfig(path: string | undefined, config: StoredConfig) {
  if (!path) {
    throw new CliError(
      "config",
      "Cannot find a directory for the login. Set XDG_CONFIG_HOME (or HOME) and try again.",
    );
  }
  try {
    const { current, servers } = config;
    await writePrivateFile(path, `${JSON.stringify({ current, servers }, null, 2)}\n`);
  } catch (err) {
    throw new CliError("config", `Cannot write ${path} (${errnoCode(err)})`);
  }
}
