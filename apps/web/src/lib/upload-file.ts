// Was ein einzelner Upload tut: Datei zum Server bringen (direkt oder fortsetzbar), dann ein Asset mit
// erster Version oder eine neue Version anlegen.
import {
  type BlobInfo,
  type KisteClient,
  KisteProtocolError,
  type UploadOptions,
  unwrap,
} from "@kiste/api";
import { audioMimeOf, normalizeMime } from "@kiste/core";
import { fingerprint, type ResumeStore } from "@/lib/resume-store";
import type { Upload, UploadHooks, UploadResult, UploadRunner } from "@/lib/upload-queue";

const MB = 1024 * 1024;

/**
 * Im Browser früher auf tus umsteigen und in kleineren Abschnitten senden als der Standard des Clients:
 * Ein Abschnitt ist die kleinste Einheit, nach der der Server den Fortschritt bestätigt. Mehr Wiederholungen als der
 * Standard (6 statt 3, zusammen rund eine Minute), damit ein Neustart des Servers einen Upload nicht scheitern lässt;
 * dauert es länger, setzt die Leiste ihn fort, sobald der Browser wieder online ist.
 */
export const WEB_UPLOAD: UploadOptions = { directLimit: 8 * MB, chunkSize: 4 * MB, retries: 6 };

/** Asset-Name aus dem Dateinamen ohne Endung (`rumpf.v2.glb` wird `rumpf.v2`), höchstens 200 Zeichen. */
export function assetName(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  const name = dot > 0 ? fileName.slice(0, dot) : fileName;
  return (name.trim() || fileName).slice(0, 200);
}

/**
 * Der MIME-Typ, mit dem die Datei hochgeht: der des Browsers. Nennt er keinen oder nur einen allgemeinen (Windows liefert
 * für `.flac` oft `""`), gilt bei Audio der Typ zur Endung; sonst wäre das Asset `other` und ohne Player. `undefined`:
 * der Typ des Browsers (bzw. `application/octet-stream`, wie der Client ihn ergänzt).
 */
export function uploadMime(file: Pick<File, "name" | "type">): string | undefined {
  if (normalizeMime(file.type) !== "application/octet-stream") return undefined;
  return audioMimeOf(file.name);
}

/**
 * Der Lauf eines Uploads und `discard`: verwirft den gespeicherten Stand eines Uploads, auf dem Server
 * (`cancelUpload`) und im Speicher. Scheitert das Verwerfen auf dem Server, bleibt der Upload dort liegen, bis der Server
 * ihn nach 7 Tagen aufräumt.
 */
export type Uploader = UploadRunner & { discard: (upload: Upload) => Promise<void> };

/** `client` und der Speicher sind austauschbar, damit Tests ohne Browser auskommen. */
export function createUploader({
  client,
  store,
  options = WEB_UPLOAD,
}: {
  client: KisteClient;
  store: ResumeStore;
  options?: UploadOptions;
}): Uploader {
  // Ist die Datei oben, schlägt aber das Anlegen von Asset oder Version fehl, soll der nächste Versuch sie nicht erneut senden.
  const uploaded = new WeakMap<File, BlobInfo>();

  async function sendBlob(file: File, { signal, onProgress }: UploadHooks): Promise<BlobInfo> {
    const mime = uploadMime(file);
    const base: UploadOptions = {
      ...options,
      ...(mime && { mime }),
      signal,
      onProgress: (sent) => onProgress(sent),
    };
    // Kleine Dateien gehen in einem Stück, da gibt es nichts fortzusetzen.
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
      // Bei einem Fehler bleibt der Stand für den nächsten Versuch. Ein Abbruch verwirft ihn erst mit `discard`, den die
      // Warteschlange nach dem Ende des Laufs ruft: So kommt keine Adresse mehr nach, wenn schon verworfen ist.
      // Passt der Stand des Servers nicht zum Protokoll (etwa fertig, aber ohne Hash), führte ein Fortsetzen wieder
      // dorthin: Der nächste Versuch beginnt von vorn.
      if (error instanceof KisteProtocolError) store.delete(key);
      throw error;
    }
  }

  async function discard({ file }: Upload) {
    // Kleine Dateien gehen in einem Stück, von ihnen gibt es keinen Stand.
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
    const files = [{ path: file.name, sha256: blob.sha256, role: "main" as const }];
    // Derselbe Schlüssel bei jedem Versuch dieses Uploads: Kam die Antwort nicht an, legt der nächste nichts doppelt an.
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
