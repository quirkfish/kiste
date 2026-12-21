// Where the 3D viewer loads a model from (F-31, F-82) and which URLs the model may load in addition.
// No three.js: the viewer selection needs this in the main bundle already.

import { deriveAssetType, isGltf, meshFormat, PREVIEW_GLB_KIND } from "@kiste/core";
import type { Asset, VersionFile } from "@quirkfish/kiste-api";
import type { AssetSource, SourceRenditionList } from "@/lib/asset-source";
import { mainFile } from "@/lib/version-info";

/** What the viewer selection and `modelSource` read from a version's files. */
type ModelFiles = { files: readonly Pick<VersionFile, "path" | "mime" | "role">[] };

/**
 * Does the version belong in the 3D viewer? Yes for glTF as the main file, for other model formats (`.blend`, `.fbx`, …)
 * and for assets of type "Model". Without glTF only the `preview-glb` rendition decides whether there is anything to show.
 */
export function isModel(asset: Pick<Asset, "type">, version: ModelFiles): boolean {
  const file = mainFile(version);
  if (asset.type === "model") return true;
  return !!file && (isGltf(file) || deriveAssetType(file.mime, file.path) === "model");
}

/** The formats the 3D viewer loads: glTF (also the preview), OBJ and STL. */
export type ModelFormat = "gltf" | "obj" | "stl";

/** What the 3D viewer loads. */
export type ModelSource = {
  /** URL of the model. */
  url: string;
  /**
   * Path under which a `.gltf` may load external files (buffers, textures), or an OBJ its `.mtl` and textures: the files
   * of the same version. Missing for the preview, since a `.glb` brings everything along.
   */
  base?: string;
  /** The bundled preview (`preview-glb`) instead of the main file. */
  preview: boolean;
  /** Missing for glTF. OBJ and STL have no unit and no fixed up axis (`metadata.model`). */
  format?: Exclude<ModelFormat, "gltf">;
};

/** Format of the main file if the viewer shows it directly (glTF, OBJ, STL), otherwise `undefined`. */
export function directFormat(version: ModelFiles): ModelFormat | undefined {
  const file = mainFile(version);
  if (!file) return undefined;
  return isGltf(file) ? "gltf" : meshFormat(file);
}

/**
 * A version's model: the main file if it is a glTF, OBJ or STL, otherwise the `preview-glb` rendition; `undefined`
 * without either (then the file info remains). The URLs come from `source`.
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
    // An STL loads nothing else; an OBJ loads its `.mtl` and that file's textures from the same version.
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
 * The URL as the model may load it, or `undefined`. Allowed are embedded data (`data:`, `blob:`), the model itself and
 * files under `base`, all only from our own server: no other hosts (N-5) and, not even via `../`, no other API paths.
 * `url` is as the loader assembles it from the URI in the glTF and the model's URL.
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
