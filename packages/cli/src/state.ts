// Der Stand angefangener Uploads großer Dateien (tus), damit ein neuer Lauf von `kiste push` dort weitermacht, wo der
// frühere endete (Strg+C, längerer Ausfall der Verbindung). Eine kleine JSON-Datei im Zustandsverzeichnis des Benutzers;
// sie ist nur eine Abkürzung: Fehlt sie, ist sie kaputt oder lässt sie sich nicht schreiben, beginnt der Upload von vorn.
import { readFile, rm } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { writePrivateFile } from "./config.ts";

/**
 * Pfad der Zustandsdatei: `$XDG_STATE_HOME/kiste/uploads.json`, sonst `~/.local/state/kiste/uploads.json`, unter
 * Windows `%LOCALAPPDATA%\kiste\uploads.json`. `undefined`, wenn sich kein Verzeichnis bestimmen lässt (kein Home).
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
  // Laut XDG-Spezifikation gilt nur ein absoluter Pfad; POSIX-Pfade wie in `configFilePath`.
  const xdg = env.XDG_STATE_HOME;
  if (xdg && posix.isAbsolute(xdg)) return posix.join(xdg, "kiste", "uploads.json");
  return homedir ? posix.join(homedir, ".local", "state", "kiste", "uploads.json") : undefined;
}

/**
 * Woran ein angefangener Upload erkannt wird: derselbe Server, dieselbe Datei am selben Ort, unverändert (Größe und
 * Änderungszeit). Ist eines davon anders, gehört der Stand nicht zu dieser Datei.
 */
export type UploadKey = { server: string; path: string; size: number; mtimeMs: number };

type Entry = UploadKey & {
  /** Adresse des tus-Uploads unterhalb der API, z. B. `/uploads/abc` (`onUploadUrl` des Clients). */
  url: string;
  /** Wann der Stand gespeichert wurde, ISO-8601. */
  savedAt: string;
};

/** Der Server räumt angefangene Uploads nach 7 Tagen auf (ADR 0009); ein älterer Eintrag führt ins Leere. */
export const UPLOAD_STATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Dieselbe Datei am selben Ort, unverändert: nur dann führt der Stand weiter. */
const sameFile = (a: UploadKey, b: UploadKey) =>
  sameLocation(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs;

/** Derselbe Ort auf demselben Server, gleich ob die Datei seither anders ist: Ein älterer Stand dort ist überholt. */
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
 * Der Speicher für den Stand angefangener Uploads. Nichts hier wirft: Er ist eine Abkürzung, kein Ergebnis. Zugriffe
 * laufen nacheinander (auch die, die ein Rückruf des Upload-Clients anstößt); `settled()` wartet auf alle. Die Datei
 * enthält nie das Token, nur Server, Pfad, Größe, Änderungszeit und Adresse des Uploads.
 */
export function createUploadStore(path: string | undefined, now: () => number = Date.now) {
  let tail: Promise<unknown> = Promise.resolve();
  /** Hängt `op` hinter alles Frühere; ein Fehler darin bleibt ohne Folgen (`tail` endet nie mit einem Fehler). */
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
    // Ohne Einträge bleibt nichts zurück.
    if (entries.length === 0) await rm(path, { force: true });
    else await writePrivateFile(path, `${JSON.stringify({ uploads: entries }, null, 2)}\n`);
  }

  return {
    /** Die gespeicherte Adresse des angefangenen Uploads dieser Datei, falls es einen gibt. */
    find: (key: UploadKey) =>
      queue(async () => (await load()).find((e) => sameFile(e, key))?.url, undefined),

    /** Merkt sich die Adresse (ersetzt jeden älteren Stand dieses Ortes, auch den einer früheren Fassung der Datei). */
    save: (key: UploadKey, url: string) =>
      queue(async () => {
        const others = (await load()).filter((e) => !sameLocation(e, key));
        const entry: Entry = { ...key, url, savedAt: new Date(now()).toISOString() };
        await store([...others, entry]);
      }, undefined),

    /** Vergisst den Stand dieses Ortes (fertig oder abgelehnt), auch den einer früheren Fassung der Datei. */
    forget: (key: UploadKey) =>
      queue(async () => {
        const entries = await load();
        const others = entries.filter((e) => !sameLocation(e, key));
        if (others.length !== entries.length) await store(others);
      }, undefined),

    /** Wartet, bis alle angestoßenen Zugriffe fertig sind. */
    settled: () => tail.then(() => undefined),
  };
}

export type UploadStore = ReturnType<typeof createUploadStore>;
