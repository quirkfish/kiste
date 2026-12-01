// Remembers per file the URL of its started tus upload so a new attempt continues there: in the page's memory (retry
// after an abort) and, as far as the browser allows, in localStorage (continuing after a reload when the file is chosen
// again). The entries belong to one user (`kiste.user.<userId>.upload.<fingerprint>`): tus does not bind an upload to
// whoever created it; whoever signs in in the same browser afterwards would otherwise continue the predecessor's upload.

/** Keys without a user from the time before invitations: deleted, not migrated. */
const LEGACY_PREFIX = "kiste.upload.";
/** Resume key of any user (user IDs contain no dot). */
const ANY_USER = /^kiste\.user\.[^.]+\.upload\./;
/** The server discards unfinished uploads after 7 days; the URL is valid a little shorter. */
export const MAX_AGE_MS = 6 * 24 * 60 * 60 * 1000;

/** Prefix of a user's resume keys. */
export const resumePrefix = (userId: string) => `kiste.user.${userId}.upload.`;

type Entry = { url: string; at: number };

export type ResumeStore = {
  get(key: string): string | undefined;
  set(key: string, url: string): void;
  delete(key: string): void;
  /** All valid entries of the user (fingerprint and URL), from the page's memory and from localStorage. */
  entries(): [key: string, url: string][];
  /** Forgets all entries of the user (on sign-out); those of other users stay. */
  clear(): void;
};

/** localStorage, or `undefined` if the browser refuses access (private window, blocked cookies). */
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
  /** Access to the browser's storage; any error (full, blocked) just means: not remembered. */
  const persistent = <T>(action: (storage: Storage) => T): T | undefined => {
    try {
      const store = storage();
      if (!store) return undefined;
      if (!legacyDropped) {
        // On first access: the old keys belong to nobody; whoever read them first would take over someone else's uploads.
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
   * Removes expired and broken entries of all users so that not every file ever chosen leaves a trace. Valid entries of
   * other users stay.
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

/** FNV-1a over the bytes, 32 bits; no protection against attacks, only against chance. */
function checksum(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return (hash >>> 0).toString(16);
}

const SAMPLE = 64 * 1024;

/**
 * A file's fingerprint for recognizing it after a reload: name, size, modification time and one checksum each over the
 * beginning and the end. An upload is only continued for the same bytes; two different files share the fingerprint only
 * if they match in size, time and both edges. A hash of the whole file is out: it is several GB large, and
 * `crypto.subtle` does not exist on pages without HTTPS.
 */
export async function fingerprint(file: File): Promise<string> {
  const edge = async (blob: Blob) => checksum(new Uint8Array(await blob.arrayBuffer()));
  const head = await edge(file.slice(0, SAMPLE));
  const tail = await edge(file.slice(Math.max(0, file.size - SAMPLE)));
  return [file.name, file.size, file.lastModified, head, tail].join(":");
}
