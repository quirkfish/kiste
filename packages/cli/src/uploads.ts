// Shared helpers for the commands that create things (`push`, `set create`, `set add`, `set promote`): read local files,
// resume uploads across runs, check the `Idempotency-Key` and word the hint for a new run.
import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import {
  DIRECT_UPLOAD_LIMIT,
  type FileUploadOptions,
  isTransient,
  KisteApiError,
} from "@quirkfish/kiste-api";
import { CliError, usageError } from "./errors.ts";
import { mimeOfPath } from "./mime.ts";
import type { UploadKey, UploadStore } from "./state.ts";

/**
 * Retries per step after network errors and 502/503/504, as in the web UI (ADR 0011): about a minute in total, so that
 * a server restart does not make an upload fail. The client's default (3) gives up after 7 s.
 */
export const UPLOAD_RETRIES = 6;

/** Kind of a rendition, as the server checks it (`push --rendition`, `renditions` in `set add --provenance-from`). */
export const RENDITION_KIND = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The rule of `RENDITION_KIND` in words, for messages. */
export const RENDITION_KIND_RULE =
  "lowercase letters and digits, separated by single hyphens, e.g. preview-glb";

/** Visible ASCII characters without spaces, at most 255: what the server accepts as an `Idempotency-Key`. */
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

/**
 * The key from `--idempotency-key`, checked; `reserve` characters stay free if the command appends a suffix (`set add`
 * derives one of its own per batch from it).
 */
export function checkIdempotencyKey(key: string, reserve = 0): string {
  if (!IDEMPOTENCY_KEY.test(key) || key.length > 255 - reserve) {
    throw usageError(
      `--idempotency-key must be ${reserve > 0 ? `1 to ${255 - reserve}` : "1 to 255"} visible ASCII characters without spaces.`,
    );
  }
  return key;
}

export type LocalFile = Awaited<ReturnType<typeof localFile>>;

/** A file to be uploaded: it is read only when sent and in chunks, never entirely in memory. */
export async function localFile(path: string, what: string) {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw usageError(`${what}: "${path}" is not a file.`);
  if (info.size === 0)
    throw usageError(`${what}: "${path}" is empty; Kiste does not store empty files.`);
  return {
    path,
    absolute: resolve(path),
    size: info.size,
    mtimeMs: info.mtimeMs,
    data: await openAsBlob(path, { type: mimeOfPath(path) }),
  };
}

/**
 * How the upload of a file connects to an earlier one. Only files over 50 MB go in tus chunks and can be resumed;
 * smaller ones go in a single `PUT`, where there is nothing to resume. The state lives in `state.ts`.
 */
export function createResumption(store: UploadStore, server: string, note: (text: string) => void) {
  /** Per file of this run: whether a saved state was used and whether the server already has everything. */
  const entries: { key: UploadKey; name: string; resumed: boolean; done: boolean }[] = [];
  return {
    /**
     * The options for `uploadBlob` or `UploadFile.upload`; none without anything resumable. Without `onStart`,
     * "Resuming …" appears in the output at once (the caller uploads right after); with `onStart` only when the file's
     * transfer begins, right after what `onStart` prints. This happens once per file, even if the client starts over
     * after the server forgot an upload.
     */
    async optionsFor(
      file: LocalFile,
      onStart?: () => void,
    ): Promise<FileUploadOptions | undefined> {
      if (file.size <= DIRECT_UPLOAD_LIMIT) return undefined;
      const key = { server, path: file.absolute, size: file.size, mtimeMs: file.mtimeMs };
      const uploadUrl = await store.find(key);
      const entry = {
        key,
        name: basename(file.path),
        resumed: uploadUrl !== undefined,
        done: false,
      };
      entries.push(entry);
      const resuming = () => {
        if (uploadUrl) note(`Resuming the earlier upload of ${entry.name}…`);
      };
      let started = onStart === undefined;
      if (started) resuming();
      return {
        uploadUrl,
        // Remember every new upload (including one that replaces an upload the server forgot) ...
        onUploadUrl: (url) => void store.save(key, url),
        onProgress: (sent, total) => {
          if (!started && sent === 0) {
            started = true;
            onStart?.();
            resuming();
          }
          // ... and forget it as soon as the server has everything: after that the URL leads nowhere.
          if (sent >= total) {
            entry.done = true;
            void store.forget(key);
          }
        },
      };
    },

    /**
     * After an error: the state stays if a new run can continue there (connection lost, Ctrl+C, expired login);
     * otherwise it counts as rejected and the next run starts from the beginning. Returns the names of the files whose
     * saved state is lost in the process: used, but not completely uploaded (see `restartHint`).
     */
    async afterFailure(err: unknown): Promise<string[]> {
      const resumable =
        isTransient(err) ||
        (err instanceof CliError && err.code === "cancelled") ||
        (err instanceof KisteApiError && err.status === 401);
      if (!resumable) await Promise.all(entries.map((entry) => store.forget(entry.key)));
      await store.settled();
      return resumable ? [] : entries.filter((e) => e.resumed && !e.done).map((e) => e.name);
    },

    /** Waits until the state is written (before the command ends). */
    settled: () => store.settled(),
  };
}

/**
 * Appends to the message, per file, a sentence saying that its earlier upload could not be resumed (`afterFailure`):
 * otherwise whoever starts the same command again wonders why everything is uploaded from the beginning.
 */
export function restartHint(failure: CliError, names: string[]): CliError {
  if (names.length === 0) return failure;
  return withHint(
    failure,
    names
      .map(
        (name) =>
          `The earlier upload of ${name} could not be continued; the next run starts it from the beginning.`,
      )
      .join(" "),
  );
}

/** The message of an error followed by a hint; if it already ends with punctuation, no second full stop follows. */
export function withHint(failure: CliError, hint: string): CliError {
  const sentence = /[.!?]$/.test(failure.message) ? failure.message : `${failure.message}.`;
  return failure.with(failure.code, `${sentence} ${hint}`);
}

/**
 * Does nobody know whether the server has already carried out the operation? After an error without an answer
 * (`isTransient`), after Ctrl+C and after a timeout: the request may have arrived. Then the message names the key with
 * which a new run is safe; without it, the run would create something a second time or get "already kept".
 */
export function outcomeUnknown(err: unknown, failure: CliError): boolean {
  return isTransient(err) || failure.code === "cancelled" || failure.code === "timeout";
}
