// Was ein einzelner Upload tut: Datei zum Server bringen (direkt oder fortsetzbar), dann ein Asset mit
// erster Version oder eine neue Version anlegen.
import { type BlobInfo, type KisteClient, type UploadOptions, unwrap } from "@kiste/api";
import { fingerprint, type ResumeStore } from "@/lib/resume-store";
import type { Upload, UploadHooks, UploadResult, UploadRunner } from "@/lib/upload-queue";

const MB = 1024 * 1024;

/**
 * Im Browser früher auf tus umsteigen und in kleineren Abschnitten senden als der Standard des Clients:
 * Ein Abschnitt ist die kleinste Einheit, nach der der Server den Fortschritt bestätigt.
 */
export const WEB_UPLOAD: UploadOptions = { directLimit: 8 * MB, chunkSize: 4 * MB };

/** Asset-Name aus dem Dateinamen ohne Endung (`rumpf.v2.glb` wird `rumpf.v2`), höchstens 200 Zeichen. */
export function assetName(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  const name = dot > 0 ? fileName.slice(0, dot) : fileName;
  return (name.trim() || fileName).slice(0, 200);
}

/** `client` und der Speicher sind austauschbar, damit Tests ohne Browser auskommen. */
export function createUploader({
  client,
  store,
  options = WEB_UPLOAD,
}: {
  client: KisteClient;
  store: ResumeStore;
  options?: UploadOptions;
}): UploadRunner {
  // Ist die Datei oben, schlägt aber das Anlegen von Asset oder Version fehl, soll der nächste Versuch sie nicht erneut senden.
  const uploaded = new WeakMap<File, BlobInfo>();

  async function sendBlob(file: File, { signal, onProgress }: UploadHooks): Promise<BlobInfo> {
    const base: UploadOptions = {
      ...options,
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
      // Abbrechen heißt verwerfen; bei jedem anderen Fehler bleibt der Stand für den nächsten Versuch.
      if (signal.aborted) {
        const url = store.get(key);
        store.delete(key);
        if (url) client.cancelUpload(url).catch(() => {}); // ponytail: bleibt er liegen, räumt ihn der Server nach 7 Tagen auf
      }
      throw error;
    }
  }

  return async (upload: Upload, hooks: UploadHooks): Promise<UploadResult> => {
    const { file, target } = upload;
    let blob = uploaded.get(file);
    if (!blob) {
      blob = await sendBlob(file, hooks);
      uploaded.set(file, blob);
    }
    const files = [{ path: file.name, sha256: blob.sha256, role: "main" as const }];

    if (target.kind === "asset") {
      const asset = unwrap(
        await client.api.POST("/assets", {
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
        params: { path: { id: target.asset.id } },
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
}
