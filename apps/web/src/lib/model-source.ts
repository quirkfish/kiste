// Woher der 3D-Viewer ein Modell lädt (F-31, F-82) und welche Adressen das Modell nachladen darf.
// Ohne three.js: Die Auswahl des Viewers braucht das schon im Haupt-Bundle.
import type { Asset, VersionFile } from "@kiste/api";
import { deriveAssetType, isGltf, meshFormat, PREVIEW_GLB_KIND } from "@kiste/core";
import type { AssetSource, SourceRenditionList } from "@/lib/asset-source";
import { mainFile } from "@/lib/version-info";

/** Was die Auswahl des Viewers und `modelSource` von den Dateien einer Version lesen. */
type ModelFiles = { files: readonly Pick<VersionFile, "path" | "mime" | "role">[] };

/**
 * Gehört die Version in den 3D-Viewer? Ja bei glTF als Hauptdatei, bei anderen Modellformaten (`.blend`, `.fbx`, …)
 * und bei Assets vom Typ „Modell“. Ohne glTF entscheidet erst die Rendition `preview-glb`, ob es etwas zu zeigen gibt.
 */
export function isModel(asset: Pick<Asset, "type">, version: ModelFiles): boolean {
  const file = mainFile(version);
  if (asset.type === "model") return true;
  return !!file && (isGltf(file) || deriveAssetType(file.mime, file.path) === "model");
}

/** Die Formate, die der 3D-Viewer lädt: glTF (auch die Vorschau), OBJ und STL (#286). */
export type ModelFormat = "gltf" | "obj" | "stl";

/** Was der 3D-Viewer lädt. */
export type ModelSource = {
  /** Adresse des Modells. */
  url: string;
  /**
   * Pfad, unter dem ein `.gltf` externe Dateien (Buffer, Texturen) bzw. ein OBJ seine `.mtl` und Texturen nachladen darf:
   * die Dateien derselben Version. Fehlt bei der Vorschau, denn eine `.glb` bringt alles mit.
   */
  base?: string;
  /** Die mitgelieferte Vorschau (`preview-glb`) statt der Hauptdatei. */
  preview: boolean;
  /** Fehlt bei glTF. OBJ und STL haben keine Einheit und keine feste Oben-Achse (`metadata.model`). */
  format?: Exclude<ModelFormat, "gltf">;
};

/** Format der Hauptdatei, wenn der Viewer sie direkt zeigt (glTF, OBJ, STL), sonst `undefined`. */
export function directFormat(version: ModelFiles): ModelFormat | undefined {
  const file = mainFile(version);
  if (!file) return undefined;
  return isGltf(file) ? "gltf" : meshFormat(file);
}

/**
 * Das Modell einer Version: die Hauptdatei, wenn sie ein glTF, OBJ oder STL ist, sonst die Rendition `preview-glb`;
 * ohne beides `undefined` (dann bleibt es bei der Dateiinfo). Die Adressen kommen aus `source`.
 */
export function modelSource(
  source: AssetSource,
  version: ModelFiles,
  renditions: SourceRenditionList | undefined,
): ModelSource | undefined {
  const file = mainFile(version);
  const format = directFormat(version);
  if (file && format) {
    if (format === "gltf") {
      return { url: source.fileUrl(file.path), base: source.fileUrl(""), preview: false };
    }
    // Ein STL lädt nichts nach; ein OBJ seine `.mtl` und deren Texturen aus derselben Version.
    return {
      url: source.fileUrl(file.path),
      ...(format === "obj" ? { base: source.fileUrl("") } : {}),
      preview: false,
      format,
    };
  }
  const preview = renditions?.items.find((item) => item.kind === PREVIEW_GLB_KIND);
  return preview && { url: source.renditionUrl(preview), preview: true };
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
