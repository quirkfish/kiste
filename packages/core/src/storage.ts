// Inhaltsadressierter Dateispeicher (F-4, F-90, F-92). S3 folgt in M6 hinter derselben Schnittstelle.
import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { mkdir, rename, rm, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DomainError } from "./index.ts";

/** Bytebereich wie bei HTTP-Range, `end` inklusive. */
export type ByteRange = { start: number; end?: number };

/**
 * Ein geschriebener, aber noch nicht abgelegter Blob (siehe `BlobStore.stage`). `commit` legt ihn in den Speicher; es ist
 * synchron, damit es als letzter Schritt in eine Datenbank-Transaktion passt: Scheitert die Transaktion davor, kommt der
 * Blob nie in den Speicher. `discard` verwirft ihn; nach `commit` tut es nichts mehr.
 */
export type StagedBlob = {
  sha256: string;
  size: number;
  commit(): void;
  discard(): Promise<void>;
};

export interface BlobStore {
  put(source: Readable | AsyncIterable<Uint8Array>): Promise<{ sha256: string; size: number }>;
  /**
   * Wie `put`, aber in zwei Schritten: schreibt die Daten und berechnet SHA-256 und Größe, legt sie aber erst mit `commit`
   * ab. Für Uploads, die danach noch scheitern können (Hash, Rechte, Einmalnutzung): Ein abgelegter Blob ließe sich nicht
   * sicher wieder löschen, weil gleiche Inhalte sich einen Blob teilen.
   */
  stage(source: Readable | AsyncIterable<Uint8Array>): Promise<StagedBlob>;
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

/** Ob `BlobStore.get` scheiterte, weil die Datei fehlt, obwohl es ihre Zeile in `blobs` gibt (`DomainError` `not_found`). */
export const isBlobMissing = (err: unknown) =>
  err instanceof DomainError && err.code === "not_found";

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

  /** Schreibt in eine temporäre Datei und misst dabei; bei einem Fehler bleibt nichts liegen. */
  async function write(source: Readable | AsyncIterable<Uint8Array>) {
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
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    return { tmp, sha256: hash.digest("hex"), size };
  }

  return {
    async put(source) {
      const { tmp, sha256, size } = await write(source);
      try {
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

    async stage(source) {
      const { tmp, sha256, size } = await write(source);
      const target = pathOf(sha256);
      return {
        sha256,
        size,
        commit() {
          // Synchron (siehe `StagedBlob`); Umbenennen innerhalb eines Dateisystems ist schnell.
          if (existsSync(target)) {
            unlinkSync(tmp);
          } else {
            mkdirSync(dirname(target), { recursive: true });
            renameSync(tmp, target);
          }
        },
        discard: () => rm(tmp, { force: true }),
      };
    },

    // Nur diesen `DomainError` wirft `get` (siehe `isBlobMissing`).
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
