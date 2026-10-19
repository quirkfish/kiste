// Woher der 3D-Viewer ein Modell lädt (F-31, F-82) und welche Adressen das Modell nachladen darf.
// Ohne three.js: Die Auswahl des Viewers braucht das schon im Haupt-Bundle.
import type { Asset, RenditionList, Version, VersionFile } from "@kiste/api";
import { deriveAssetType, PREVIEW_GLB_KIND } from "@kiste/core";
import { blobUrl, fileUrl } from "@/api";
import { mainFile, mimeType } from "@/lib/version-info";

const GLTF_TYPES = ["model/gltf-binary", "model/gltf+json"];

/** Ist die Datei ein glTF (`.glb` oder `.gltf`), das der Viewer direkt zeigen kann? */
export const isGltf = (file: VersionFile) =>
  /\.(glb|gltf)$/i.test(file.path) || GLTF_TYPES.includes(mimeType(file.mime));

/**
 * Gehört die Version in den 3D-Viewer? Ja bei glTF als Hauptdatei, bei anderen Modellformaten (`.blend`, `.fbx`, …)
 * und bei Assets vom Typ „Modell“. Ohne glTF entscheidet erst die Rendition `preview-glb`, ob es etwas zu zeigen gibt.
 */
export function isModel(asset: Asset, version: Version): boolean {
  const file = mainFile(version);
  if (asset.type === "model") return true;
  return !!file && (isGltf(file) || deriveAssetType(mimeType(file.mime), file.path) === "model");
}

/** Was der 3D-Viewer lädt. */
export type ModelSource = {
  /** Adresse des glTF. */
  url: string;
  /**
   * Pfad, unter dem ein `.gltf` externe Dateien (Buffer, Texturen) nachladen darf: die Dateien derselben Version.
   * Fehlt bei der Vorschau, denn eine `.glb` bringt alles mit.
   */
  base?: string;
  /** Die mitgelieferte Vorschau (`preview-glb`) statt der Hauptdatei. */
  preview: boolean;
};

/**
 * Das Modell einer Version: die Hauptdatei, wenn sie ein glTF ist, sonst die Rendition `preview-glb`; ohne beides
 * `undefined` (dann bleibt es bei der Dateiinfo).
 */
export function modelSource(
  asset: Asset,
  version: Version,
  renditions: RenditionList | undefined,
): ModelSource | undefined {
  const file = mainFile(version);
  if (file && isGltf(file)) {
    return {
      url: fileUrl(asset.id, version.number, file.path),
      base: fileUrl(asset.id, version.number, ""),
      preview: false,
    };
  }
  const preview = renditions?.items.find((item) => item.kind === PREVIEW_GLB_KIND);
  return preview && { url: blobUrl(preview.sha256), preview: true };
}

/**
 * Die Adresse, wie das Modell sie laden darf, oder `undefined`. Erlaubt sind eingebettete Daten (`data:`, `blob:`),
 * das Modell selbst und Dateien unter `base`, alles nur vom eigenen Server: keine fremden Hosts (N-5) und, auch
 * nicht über `../`, keine anderen Pfade der API. `url` ist so, wie der Loader sie aus der URI im glTF und der
 * Adresse des Modells zusammensetzt.
 */
export function allowedUrl(
  url: string,
  source: ModelSource,
  origin = window.location.origin,
): string | undefined {
  if (/^(data|blob):/i.test(url)) return url;
  let target: URL;
  try {
    target = new URL(url, origin);
  } catch {
    return undefined;
  }
  if (target.origin !== origin) return undefined;
  const self = new URL(source.url, origin).pathname;
  const inBase = source.base !== undefined && target.pathname.startsWith(source.base);
  return target.pathname === self || inBase ? target.href : undefined;
}
