// Content-addressed file storage (F-4, F-90, F-92). S3 can follow behind the same interface.
import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { mkdir, rename, rm, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DomainError } from "./index.ts";

/** Byte range as in HTTP Range, `end` inclusive. */
export type ByteRange = { start: number; end?: number };

/**
 * A blob that was written but not yet stored (see `BlobStore.stage`). `commit` puts it into storage; it is synchronous
 * so it fits as the last step of a database transaction: if the transaction fails before it, the blob never reaches
 * storage. `discard` throws it away; after `commit` it does nothing.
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
   * Like `put`, but in two steps: writes the data and computes SHA-256 and size, but stores it only on `commit`. For
   * uploads that can still fail afterwards (hash, permissions, single use): a stored blob could not safely be deleted
   * again, because identical contents share a blob.
   */
  stage(source: Readable | AsyncIterable<Uint8Array>): Promise<StagedBlob>;
  get(sha256: string, range?: ByteRange): Promise<Readable>;
  has(sha256: string): Promise<boolean>;
  stat(sha256: string): Promise<{ size: number } | undefined>;
  /**
   * Removes the blob regardless of references (identical contents share a blob).
   * Only for garbage collection (F-94), after it has checked that nothing points to it anymore.
   */
  delete(sha256: string): Promise<void>;
}

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * Errors with which Windows refuses a rename onto a target that exists or that another process holds open (a parallel
 * rename of the same content, a reader, antivirus or the search indexer). POSIX replaces the target atomically and never
 * gets here.
 */
const RENAME_BUSY = new Set(["EPERM", "EACCES", "EBUSY", "EEXIST"]);
const RENAME_TRIES = 5;
const RENAME_WAIT_MS = 20;

const isRenameBusy = (err: unknown) => RENAME_BUSY.has((err as NodeJS.ErrnoException).code ?? "");

/**
 * Moves `tmp` to the content-addressed `target`. If the rename fails because the target already exists, the content is
 * stored (same name, same bytes) and the temporary file is dropped; a busy target is retried briefly.
 */
async function moveInto(tmp: string, target: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(tmp, target);
      return;
    } catch (err) {
      if (!isRenameBusy(err)) throw err;
      if (existsSync(target)) {
        await rm(tmp, { force: true, maxRetries: RENAME_TRIES, retryDelay: RENAME_WAIT_MS });
        return;
      }
      if (attempt >= RENAME_TRIES) throw err;
      await new Promise((resolve) => setTimeout(resolve, RENAME_WAIT_MS * attempt));
    }
  }
}

/** Synchronous `moveInto` for `StagedBlob.commit`. */
function moveIntoSync(tmp: string, target: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, target);
      return;
    } catch (err) {
      if (!isRenameBusy(err)) throw err;
      if (existsSync(target)) {
        rmSync(tmp, { force: true, maxRetries: RENAME_TRIES, retryDelay: RENAME_WAIT_MS });
        return;
      }
      if (attempt >= RENAME_TRIES) throw err;
      // A short blocking wait: only on Windows, and only while another process holds the file.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAIT_MS * attempt);
    }
  }
}

/** Whether `BlobStore.get` failed because the file is missing although its row in `blobs` exists (`DomainError` `not_found`). */
export const isBlobMissing = (err: unknown) =>
  err instanceof DomainError && err.code === "not_found";

/** Stored at `<root>/ab/cd/<sha256>`; written via a temporary file with an atomic rename. */
export function createLocalBlobStore(root: string): BlobStore {
  const tmpDir = join(root, ".tmp");

  const pathOf = (sha256: string) => {
    // Also guards against path tricks, because sha256 can come from requests.
    if (!SHA256.test(sha256)) throw new DomainError("invalid", `Invalid SHA-256 "${sha256}"`);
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

  // Remove leftovers of aborted writes from an earlier run. Synchronous, once at startup: an error reaches the caller
  // instead of becoming an unhandled rejection, and nothing is still running when the caller goes on.
  rmSync(tmpDir, { recursive: true, force: true });
  mkdirSync(tmpDir, { recursive: true });

  /** Writes to a temporary file and measures along the way; on an error nothing is left behind. */
  async function write(source: Readable | AsyncIterable<Uint8Array>) {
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
          await moveInto(tmp, pathOf(sha256));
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
          // Synchronous (see `StagedBlob`); a rename within one file system is fast.
          if (existsSync(target)) {
            unlinkSync(tmp);
          } else {
            mkdirSync(dirname(target), { recursive: true });
            moveIntoSync(tmp, target);
          }
        },
        discard: () => rm(tmp, { force: true }),
      };
    },

    // `get` throws only this `DomainError` (see `isBlobMissing`).
    async get(sha256, range) {
      if (!(await statOf(sha256))) throw new DomainError("not_found", "Blob not found");
      return createReadStream(pathOf(sha256), range);
    },

    has: async (sha256) => (await statOf(sha256)) !== undefined,

    stat: statOf,

    async delete(sha256) {
      await rm(pathOf(sha256), { force: true });
    },
  };
}
