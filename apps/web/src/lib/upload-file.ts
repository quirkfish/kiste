// What a single upload does: get the file to the server (directly or resumable), then create an asset with a first
// version or a new version.

import { audioMimeOf, normalizeMime } from "@kiste/core";
import {
  type BlobInfo,
  type KisteClient,
  KisteProtocolError,
  type UploadOptions,
  unwrap,
} from "@quirkfish/kiste-api";
import { fingerprint, type ResumeStore } from "@/lib/resume-store";
import type { Upload, UploadHooks, UploadResult, UploadRunner } from "@/lib/upload-queue";

const MB = 1024 * 1024;

/**
 * In the browser, switch to tus earlier and send in smaller chunks than the client's default: a chunk is the smallest
 * unit after which the server confirms progress. More retries than the default (6 instead of 3, about a minute in
 * total) so a server restart does not make an upload fail; if it takes longer, the bar resumes it once the browser is
 * back online.
 */
export const WEB_UPLOAD: UploadOptions = { directLimit: 8 * MB, chunkSize: 4 * MB, retries: 6 };

/** Asset name from the file name without extension (`hull.v2.glb` becomes `hull.v2`), at most 200 characters. */
export function assetName(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  const name = dot > 0 ? fileName.slice(0, dot) : fileName;
  return (name.trim() || fileName).slice(0, 200);
}

/**
 * The MIME type the file is uploaded with: the browser's. If it names none or only a generic one (Windows often returns
 * `""` for `.flac`), audio gets the type for the extension; otherwise the asset would be `other` and without a player.
 * `undefined`: the browser's type (or `application/octet-stream`, as the client adds it).
 */
export function uploadMime(file: Pick<File, "name" | "type">): string | undefined {
  if (normalizeMime(file.type) !== "application/octet-stream") return undefined;
  return audioMimeOf(file.name);
}

/**
 * An upload's run and `discard`: discards an upload's stored state, on the server (`cancelUpload`) and in storage. If
 * discarding fails on the server, the upload stays there until the server cleans it up after 7 days.
 */
export type Uploader = UploadRunner & { discard: (upload: Upload) => Promise<void> };

/** `client` and the store are replaceable so tests get by without a browser. */
export function createUploader({
  client,
  store,
  options = WEB_UPLOAD,
}: {
  client: KisteClient;
  store: ResumeStore;
  options?: UploadOptions;
}): Uploader {
  // If the file is up but creating the asset or version fails, the next attempt should not send it again.
  const uploaded = new WeakMap<File, BlobInfo>();

  async function sendBlob(file: File, { signal, onProgress }: UploadHooks): Promise<BlobInfo> {
    const mime = uploadMime(file);
    const base: UploadOptions = {
      ...options,
      ...(mime && { mime }),
      signal,
      onProgress: (sent) => onProgress(sent),
    };
    // Small files go in one piece; there is nothing to resume.
    if (file.size <= (options.directLimit ?? Number.POSITIVE_INFINITY)) {
      return client.uploadBlob(file, base);
    }
    const key = await fingerprint(file);
    try {
      const blob = await client.uploadBlob(file, {
        ...base,
        uploadUrl: store.get(key),
        onUploadUrl: (url) => store.set(key, url),
      });
      store.delete(key);
      return blob;
    } catch (error) {
      // On an error the state stays for the next attempt. An abort only discards it with `discard`, which the queue calls
      // after the run ends: that way no URL arrives after discarding. If the server's state does not fit the protocol
      // (e.g. complete but without a hash), resuming would lead there again: the next attempt starts from scratch.
      if (error instanceof KisteProtocolError) store.delete(key);
      throw error;
    }
  }

  async function discard({ file }: Upload) {
    // Small files go in one piece; they have no state.
    if (file.size <= (options.directLimit ?? Number.POSITIVE_INFINITY)) return;
    const key = await fingerprint(file);
    const url = store.get(key);
    store.delete(key);
    if (url) await client.cancelUpload(url);
  }

  const run = async (upload: Upload, hooks: UploadHooks): Promise<UploadResult> => {
    const { file, target } = upload;
    let blob = uploaded.get(file);
    if (!blob) {
      blob = await sendBlob(file, hooks);
      uploaded.set(file, blob);
    }
    // The declared type goes into the version: the blob's type is that of whoever uploaded the bytes first.
    const mime = uploadMime(file) ?? file.type;
    const files = [
      { path: file.name, sha256: blob.sha256, role: "main" as const, ...(mime && { mime }) },
    ];
    // The same key on every attempt of this upload: if the response did not arrive, the next one creates nothing twice.
    const header = { "idempotency-key": upload.key };

    if (target.kind === "asset") {
      const asset = unwrap(
        await client.api.POST("/assets", {
          params: { header },
          body: { project: target.project, name: assetName(file.name), version: { files } },
          signal: hooks.signal,
        }),
      );
      return {
        assetId: asset.id,
        projectSlug: asset.projectSlug,
        slug: asset.slug,
        version: asset.currentVersion ?? 1,
      };
    }
    const version = unwrap(
      await client.api.POST("/assets/{id}/versions", {
        params: { path: { id: target.asset.id }, header },
        body: { files, note: target.note?.trim() || undefined },
        signal: hooks.signal,
      }),
    );
    return {
      assetId: target.asset.id,
      projectSlug: target.asset.projectSlug,
      slug: target.asset.slug,
      version: version.number,
    };
  };
  return Object.assign(run, { discard });
}
