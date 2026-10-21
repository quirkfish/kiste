// Merkt sich je Datei die Adresse ihres angefangenen tus-Uploads, damit ein neuer Versuch dort weitermacht:
// im Speicher der Seite (Wiederholen nach einem Abbruch) und, soweit der Browser es erlaubt, in
// localStorage (Weitermachen nach dem Neuladen, wenn die Datei erneut gewählt wird). Die Einträge gehören einem
// Benutzer (`kiste.user.<userId>.upload.<Kennung>`): tus bindet einen Upload nicht an den, der ihn angelegt hat; wer
// danach am selben Browser angemeldet ist, setzte sonst den Upload des Vorgängers fort.

/** Schlüssel ohne Benutzer aus der Zeit vor den Einladungen: werden gelöscht, nicht übernommen. */
const LEGACY_PREFIX = "kiste.upload.";
/** Resume-Schlüssel irgendeines Benutzers (Benutzer-IDs enthalten keinen Punkt). */
const ANY_USER = /^kiste\.user\.[^.]+\.upload\./;
/** Der Server verwirft unfertige Uploads nach 7 Tagen; die Adresse gilt etwas kürzer. */
export const MAX_AGE_MS = 6 * 24 * 60 * 60 * 1000;

/** Präfix der Resume-Schlüssel eines Benutzers. */
export const resumePrefix = (userId: string) => `kiste.user.${userId}.upload.`;

type Entry = { url: string; at: number };

export type ResumeStore = {
  get(key: string): string | undefined;
  set(key: string, url: string): void;
  delete(key: string): void;
  /** Alle gültigen Einträge des Benutzers (Kennung und Adresse), aus dem Speicher der Seite und aus localStorage. */
  entries(): [key: string, url: string][];
  /** Vergisst alle Einträge des Benutzers (beim Abmelden); die anderer Benutzer bleiben. */
  clear(): void;
};

/** localStorage, oder `undefined`, wenn der Browser den Zugriff verweigert (privates Fenster, gesperrte Cookies). */
function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function parse(raw: string | null): Entry | undefined {
  try {
    const entry: unknown = JSON.parse(raw ?? "null");
    const { url, at } = (entry ?? {}) as Partial<Entry>;
    return typeof url === "string" && typeof at === "number" ? { url, at } : undefined;
  } catch {
    return undefined;
  }
}

const keysOf = (store: Storage) =>
  Array.from({ length: store.length }, (_, i) => store.key(i)).filter(
    (key): key is string => key !== null,
  );

export function createResumeStore({
  userId,
  storage = browserStorage,
  now = Date.now,
}: {
  userId: string;
  storage?: () => Storage | undefined;
  now?: () => number;
}): ResumeStore {
  const prefix = resumePrefix(userId);
  const memory = new Map<string, Entry>();
  let legacyDropped = false;
  /** Zugriff auf den Speicher des Browsers; jeder Fehler (voll, gesperrt) heißt nur: nicht gemerkt. */
  const persistent = <T>(action: (storage: Storage) => T): T | undefined => {
    try {
      const store = storage();
      if (!store) return undefined;
      if (!legacyDropped) {
        // Beim ersten Zugriff: Die alten Schlüssel gehören niemandem; wer sie zuerst läse, übernähme fremde Uploads.
        for (const key of keysOf(store)) if (key.startsWith(LEGACY_PREFIX)) store.removeItem(key);
        legacyDropped = true;
      }
      return action(store);
    } catch {
      return undefined;
    }
  };
  const expired = (entry: Entry) => now() - entry.at > MAX_AGE_MS;

  /**
   * Entfernt abgelaufene und kaputte Einträge aller Benutzer, damit nicht jede je gewählte Datei eine Spur hinterlässt.
   * Gültige Einträge anderer Benutzer bleiben.
   */
  function prune(store: Storage) {
    for (const key of keysOf(store)) {
      if (!ANY_USER.test(key) && !key.startsWith(prefix)) continue;
      const entry = parse(store.getItem(key));
      if (!entry || expired(entry)) store.removeItem(key);
    }
  }

  const store: ResumeStore = {
    get(key) {
      const entry = memory.get(key) ?? persistent((s) => parse(s.getItem(prefix + key)));
      if (!entry) return undefined;
      if (expired(entry)) {
        store.delete(key);
        return undefined;
      }
      return entry.url;
    },
    set(key, url) {
      const entry = { url, at: now() };
      memory.set(key, entry);
      persistent((s) => {
        prune(s);
        s.setItem(prefix + key, JSON.stringify(entry));
      });
    },
    delete(key) {
      memory.delete(key);
      persistent((s) => s.removeItem(prefix + key));
    },
    entries() {
      const keys = new Set(memory.keys());
      persistent((s) => {
        for (const key of keysOf(s)) if (key.startsWith(prefix)) keys.add(key.slice(prefix.length));
      });
      return [...keys].flatMap((key) => {
        const url = store.get(key);
        return url === undefined ? [] : [[key, url] as [string, string]];
      });
    },
    clear() {
      memory.clear();
      persistent((s) => {
        for (const key of keysOf(s)) if (key.startsWith(prefix)) s.removeItem(key);
      });
    },
  };
  return store;
}

/** FNV-1a über die Bytes, 32 Bit; kein Schutz gegen Angriffe, nur gegen Zufall. */
function checksum(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return (hash >>> 0).toString(16);
}

const SAMPLE = 64 * 1024;

/**
 * Kennung einer Datei für das Wiedererkennen nach dem Neuladen: Name, Größe, Änderungszeit und je eine
 * Prüfsumme über den Anfang und das Ende. Ein Upload wird nur für dieselben Bytes fortgesetzt; zwei
 * verschiedene Dateien teilen sich die Kennung allenfalls, wenn sie in Größe, Zeit und beiden Rändern
 * übereinstimmen. Ein Hash der ganzen Datei scheidet aus: Sie ist mehrere GB groß, und `crypto.subtle`
 * gibt es auf Seiten ohne HTTPS nicht.
 */
export async function fingerprint(file: File): Promise<string> {
  const edge = async (blob: Blob) => checksum(new Uint8Array(await blob.arrayBuffer()));
  const head = await edge(file.slice(0, SAMPLE));
  const tail = await edge(file.slice(Math.max(0, file.size - SAMPLE)));
  return [file.name, file.size, file.lastModified, head, tail].join(":");
}
