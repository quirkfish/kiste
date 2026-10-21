// Gemeinsame Hilfen der Befehle, die anlegen (`push`, `set create`, `set add`, `set promote`): lokale Dateien lesen, Uploads
// über Läufe hinweg fortsetzen, den `Idempotency-Key` prüfen und den Hinweis für einen neuen Lauf formulieren.
import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import {
  DIRECT_UPLOAD_LIMIT,
  type FileUploadOptions,
  isTransient,
  KisteApiError,
} from "@kiste/api";
import { CliError, usageError } from "./errors.ts";
import { mimeOfPath } from "./mime.ts";
import type { UploadKey, UploadStore } from "./state.ts";

/**
 * Wiederholungen je Schritt nach Netzwerkfehlern und 502/503/504, wie in der Web-UI (ADR 0011): zusammen rund eine
 * Minute, damit ein Neustart des Servers einen Upload nicht scheitern lässt. Der Standard des Clients (3) gibt nach 7 s auf.
 */
export const UPLOAD_RETRIES = 6;

/** Art einer Rendition, wie der Server sie prüft (`push --rendition`, `renditions` bei `set add --provenance-from`). */
export const RENDITION_KIND = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Die Regel von `RENDITION_KIND` in Worten, für Meldungen. */
export const RENDITION_KIND_RULE =
  "lowercase letters and digits, separated by single hyphens, e.g. preview-glb";

/** Sichtbare ASCII-Zeichen ohne Leerzeichen, höchstens 255: Was der Server als `Idempotency-Key` annimmt. */
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

/**
 * Der Schlüssel aus `--idempotency-key`, geprüft; `reserve` Zeichen bleiben frei, wenn der Befehl einen Zusatz anhängt
 * (`set add` leitet daraus je Stapel einen eigenen ab).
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

/** Eine Datei, die hochgeladen werden soll: gelesen wird erst beim Senden und in Abschnitten, nie ganz im Speicher. */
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
 * Wie ein Upload einer Datei an einen früheren anknüpft. Nur Dateien über 50 MB gehen in tus-Abschnitten und lassen sich
 * fortsetzen; kleinere gehen in einem `PUT`, da gibt es nichts fortzusetzen. Der Stand liegt in `state.ts`.
 */
export function createResumption(store: UploadStore, server: string, note: (text: string) => void) {
  /** Je Datei dieses Laufs: ob ein gespeicherter Stand verwendet wurde und ob der Server schon alles hat. */
  const entries: { key: UploadKey; name: string; resumed: boolean; done: boolean }[] = [];
  return {
    /**
     * Die Optionen für `uploadBlob` bzw. `UploadFile.upload`; ohne etwas Fortsetzbares keine. Ohne `onStart` steht
     * „Resuming …“ sofort in der Ausgabe (der Aufrufer lädt gleich danach hoch); mit `onStart` erst, wenn die
     * Übertragung der Datei beginnt, direkt nach dem, was `onStart` ausgibt. Das gilt einmal je Datei, auch wenn der
     * Client nach einem vom Server vergessenen Upload von vorn beginnt.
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
        // Jeden neuen Upload merken (auch den, der an die Stelle eines vom Server vergessenen tritt) ...
        onUploadUrl: (url) => void store.save(key, url),
        onProgress: (sent, total) => {
          if (!started && sent === 0) {
            started = true;
            onStart?.();
            resuming();
          }
          // ... und vergessen, sobald der Server alles hat: Danach führt die Adresse ins Leere.
          if (sent >= total) {
            entry.done = true;
            void store.forget(key);
          }
        },
      };
    },

    /**
     * Nach einem Fehler: Der Stand bleibt, wenn ein neuer Lauf dort weitermachen kann (Verbindung weg, Strg+C, abgelaufene
     * Anmeldung); sonst gilt er als abgelehnt und der nächste Lauf beginnt von vorn. Liefert die Namen der Dateien, deren
     * gespeicherter Stand dabei verloren geht: verwendet, aber nicht fertig hochgeladen (siehe `restartHint`).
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

    /** Wartet, bis der Stand geschrieben ist (vor dem Ende des Befehls). */
    settled: () => store.settled(),
  };
}

/**
 * Hängt an die Meldung je Datei einen Satz, dass ihr früherer Upload nicht fortgesetzt werden konnte (`afterFailure`):
 * Sonst wundert sich, wer denselben Befehl noch einmal startet, dass alles von vorn hochgeht.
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

/** Die Meldung eines Fehlers mit einem Hinweis dahinter; endet sie schon mit einem Satzzeichen, folgt kein zweiter Punkt. */
export function withHint(failure: CliError, hint: string): CliError {
  const sentence = /[.!?]$/.test(failure.message) ? failure.message : `${failure.message}.`;
  return failure.with(failure.code, `${sentence} ${hint}`);
}

/**
 * Weiß niemand, ob der Server den Vorgang schon ausgeführt hat? Nach einem Fehler ohne Antwort (`isTransient`), nach Strg+C
 * und nach einer Zeitüberschreitung: Die Anfrage kann angekommen sein. Dann nennt die Meldung den Schlüssel, mit dem
 * ein neuer Lauf gefahrlos ist; ohne ihn legte er etwas ein zweites Mal an oder bekäme „schon übernommen“.
 */
export function outcomeUnknown(err: unknown, failure: CliError): boolean {
  return isTransient(err) || failure.code === "cancelled" || failure.code === "timeout";
}
