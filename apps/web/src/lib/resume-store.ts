// Merkt sich je Datei die Adresse ihres angefangenen tus-Uploads, damit ein neuer Versuch dort weitermacht:
// im Speicher der Seite (Wiederholen nach einem Abbruch) und, soweit der Browser es erlaubt, in
// localStorage (Weitermachen nach dem Neuladen, wenn die Datei erneut gewählt wird).

const PREFIX = "kiste.upload.";
/** Der Server verwirft unfertige Uploads nach 7 Tagen; die Adresse gilt etwas kürzer. */
export const MAX_AGE_MS = 6 * 24 * 60 * 60 * 1000;

type Entry = { url: string; at: number };

export type ResumeStore = {
  get(key: string): string | undefined;
  set(key: string, url: string): void;
  delete(key: string): void;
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

export function createResumeStore(
  storage: () => Storage | undefined = browserStorage,
  now: () => number = Date.now,
): ResumeStore {
  const memory = new Map<string, Entry>();
  /** Zugriff auf den Speicher des Browsers; jeder Fehler (voll, gesperrt) heißt nur: nicht gemerkt. */
  const persistent = <T>(action: (storage: Storage) => T): T | undefined => {
    try {
      const store = storage();
      return store ? action(store) : undefined;
    } catch {
      return undefined;
    }
  };
  const expired = (entry: Entry) => now() - entry.at > MAX_AGE_MS;

  /** Entfernt abgelaufene Einträge, damit nicht jede je gewählte Datei eine Spur hinterlässt. */
  function prune(store: Storage) {
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i));
    for (const key of keys) {
      if (!key?.startsWith(PREFIX)) continue;
      const entry = parse(store.getItem(key));
      if (!entry || expired(entry)) store.removeItem(key);
    }
  }

  const store: ResumeStore = {
    get(key) {
      const entry = memory.get(key) ?? persistent((s) => parse(s.getItem(PREFIX + key)));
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
        s.setItem(PREFIX + key, JSON.stringify(entry));
      });
    },
    delete(key) {
      memory.delete(key);
      persistent((s) => s.removeItem(PREFIX + key));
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
