// Inhaltsadressierter Dateispeicher (F-4, F-90, F-92). S3 folgt in M6 hinter derselben Schnittstelle.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DomainError } from "./index.ts";

/** Bytebereich wie bei HTTP-Range, `end` inklusive. */
export type ByteRange = { start: number; end?: number };

export interface BlobStore {
  put(source: Readable | AsyncIterable<Uint8Array>): Promise<{ sha256: string; size: number }>;
  get(sha256: string, range?: ByteRange): Promise<Readable>;
  has(sha256: string): Promise<boolean>;
  stat(sha256: string): Promise<{ size: number } | undefined>;
  /**
   * Entfernt den Blob ohne Rücksicht auf Verweise – gleiche Inhalte teilen sich einen Blob.
   * Nur für die Garbage Collection (M6, F-94), nachdem sie geprüft hat, dass nichts mehr darauf zeigt.
   */
  delete(sha256: string): Promise<void>;
}

const SHA256 = /^[0-9a-f]{64}$/;

/** Ablage unter `<root>/ab/cd/<sha256>`; Schreiben über eine temporäre Datei mit atomarem Umbenennen. */
export function createLocalBlobStore(root: string): BlobStore {
  const tmpDir = join(root, ".tmp");

  const pathOf = (sha256: string) => {
    // Schützt auch vor Pfad-Tricks, weil sha256 aus Requests kommen kann.
    if (!SHA256.test(sha256)) throw new DomainError("invalid", `Ungültiger SHA-256 „${sha256}“`);
    return join(root, sha256.slice(0, 2), sha256.slice(2, 4), sha256);
  };

  const statOf = async (sha256: string) => {
    try {
      return { size: (await stat(pathOf(sha256))).size };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
  };

  // Reste abgebrochener Schreibvorgänge eines früheren Laufs entfernen.
  const ready = rm(tmpDir, { recursive: true, force: true }).then(() =>
    mkdir(tmpDir, { recursive: true }),
  );

  return {
    async put(source) {
      await ready;
      const tmp = join(tmpDir, randomUUID());
      const hash = createHash("sha256");
      let size = 0;
      const measure = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          hash.update(chunk);
          size += chunk.length;
          done(null, chunk);
        },
      });
      try {
        await pipeline(source, measure, createWriteStream(tmp, { flags: "wx" }));
        const sha256 = hash.digest("hex");
        if (await statOf(sha256)) {
          await unlink(tmp);
        } else {
          await mkdir(dirname(pathOf(sha256)), { recursive: true });
          await rename(tmp, pathOf(sha256));
        }
        return { sha256, size };
      } catch (err) {
        await rm(tmp, { force: true });
        throw err;
      }
    },

    async get(sha256, range) {
      if (!(await statOf(sha256))) throw new DomainError("not_found", "Blob nicht gefunden");
      return createReadStream(pathOf(sha256), range);
    },

    has: async (sha256) => (await statOf(sha256)) !== undefined,

    stat: statOf,

    async delete(sha256) {
      await rm(pathOf(sha256), { force: true });
    },
  };
}
