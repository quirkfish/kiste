// MIME type of a file from its extension. The server trusts what the uploader states: without `image/png` there would be
// no thumbnails and no extracted image metadata, and the asset type (`deriveAssetType`) would depend on the file name
// alone. A browser does this itself for `File.type`; a Node process does not, and a library for it would be more than
// this list.
import { extname } from "node:path";
import { AUDIO_MIME_BY_EXTENSION } from "@kiste/core";

const MIME_BY_EXTENSION: Record<string, string> = {
  // Images (the kinds the server can make thumbnails of, see `canThumbnail` in `@kiste/core`)
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".svg": "image/svg+xml",
  // 3D
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".blend": "application/x-blender",
  // Video
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  // Audio: the table from `@kiste/core`, which the web upload and `deriveAssetType` also read
  ...Object.fromEntries(
    Object.entries(AUDIO_MIME_BY_EXTENSION).map(([extension, mime]) => [`.${extension}`, mime]),
  ),
  // Text
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
};

/** The MIME type for the extension of `path`, otherwise `application/octet-stream` (case-insensitive). */
export function mimeOfPath(path: string): string {
  return MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? "application/octet-stream";
}
