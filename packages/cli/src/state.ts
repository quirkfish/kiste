// The state of started uploads of large files (tus), so that a new run of `kiste push` continues where the earlier one
// ended (Ctrl+C, a longer connection outage). A small JSON file in the user's state directory; it is only a shortcut:
// if it is missing, broken or cannot be written, the upload starts from the beginning.
import { readFile, rm } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { writePrivateFile } from "./config.ts";

/**
 * Path of the state file: `$XDG_STATE_HOME/kiste/uploads.json`, otherwise `~/.local/state/kiste/uploads.json`, on
 * Windows `%LOCALAPPDATA%\kiste\uploads.json`. `undefined` if no directory can be determined (no home).
 */
export function stateFilePath(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  homedir: string | undefined,
): string | undefined {
  if (platform === "win32") {
    const base =
      env.LOCALAPPDATA || (homedir ? win32.join(homedir, "AppData", "Local") : undefined);
    return base ? win32.join(base, "kiste", "uploads.json") : undefined;
  }
  // According to the XDG specification only an absolute path counts; POSIX paths as in `configFilePath`.
  const xdg = env.XDG_STATE_HOME;
  if (xdg && posix.isAbsolute(xdg)) return posix.join(xdg, "kiste", "uploads.json");
  return homedir ? posix.join(homedir, ".local", "state", "kiste", "uploads.json") : undefined;
}

/**
 * How a started upload is recognised: the same server, the same file in the same place, unchanged (size and
 * modification time). If any of these differs, the state does not belong to this file.
 */
export type UploadKey = { server: string; path: string; size: number; mtimeMs: number };

type Entry = UploadKey & {
  /** URL of the tus upload below the API, e.g. `/uploads/abc` (the client's `onUploadUrl`). */
  url: string;
  /** When the state was saved, ISO 8601. */
  savedAt: string;
};

/** The server cleans up started uploads after 7 days (ADR 0009); an older entry leads nowhere. */
export const UPLOAD_STATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The same file in the same place, unchanged: only then does the state lead further. */
const sameFile = (a: UploadKey, b: UploadKey) =>
  sameLocation(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs;

/** The same place on the same server, whether or not the file has changed since: an older state there is outdated. */
const sameLocation = (a: UploadKey, b: UploadKey) => a.server === b.server && a.path === b.path;

function parseEntries(text: string): Entry[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const list = (data as { uploads?: unknown } | null)?.uploads;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (e): e is Entry =>
      typeof e?.server === "string" &&
      typeof e.path === "string" &&
      typeof e.size === "number" &&
      typeof e.mtimeMs === "number" &&
      typeof e.url === "string" &&
      typeof e.savedAt === "string",
  );
}

/**
 * The store for the state of started uploads. Nothing here throws: it is a shortcut, not a result. Accesses run one
 * after another (including those triggered by a callback of the upload client); `settled()` waits for all of them. The
 * file never contains the token, only server, path, size, modification time and URL of the upload.
 */
export function createUploadStore(path: string | undefined, now: () => number = Date.now) {
  let tail: Promise<unknown> = Promise.resolve();
  /** Appends `op` after everything earlier; an error in it has no consequences (`tail` never ends with an error). */
  const queue = <T>(op: () => Promise<T>, fallback: T): Promise<T> => {
    const result = tail.then(op).catch(() => fallback);
    tail = result;
    return result;
  };

  async function load(): Promise<Entry[]> {
    if (!path) return [];
    const text = await readFile(path, "utf8").catch(() => undefined);
    const fresh = (e: Entry) => now() - Date.parse(e.savedAt) < UPLOAD_STATE_MAX_AGE_MS;
    return text === undefined ? [] : parseEntries(text).filter(fresh);
  }

  async function store(entries: Entry[]) {
    if (!path) return;
    // Without entries nothing is left behind.
    if (entries.length === 0) await rm(path, { force: true });
    else await writePrivateFile(path, `${JSON.stringify({ uploads: entries }, null, 2)}\n`);
  }

  return {
    /** The saved URL of this file's started upload, if there is one. */
    find: (key: UploadKey) =>
      queue(async () => (await load()).find((e) => sameFile(e, key))?.url, undefined),

    /** Remembers the URL (replaces any older state of this place, including that of an earlier version of the file). */
    save: (key: UploadKey, url: string) =>
      queue(async () => {
        const others = (await load()).filter((e) => !sameLocation(e, key));
        const entry: Entry = { ...key, url, savedAt: new Date(now()).toISOString() };
        await store([...others, entry]);
      }, undefined),

    /** Forgets the state of this place (finished or rejected), including that of an earlier version of the file. */
    forget: (key: UploadKey) =>
      queue(async () => {
        const entries = await load();
        const others = entries.filter((e) => !sameLocation(e, key));
        if (others.length !== entries.length) await store(others);
      }, undefined),

    /** Waits until all triggered accesses have finished. */
    settled: () => tail.then(() => undefined),
  };
}

export type UploadStore = ReturnType<typeof createUploadStore>;
