// MIME-Typ einer Datei aus ihrer Endung. Der Server vertraut der Angabe des Uploaders: Ohne `image/png` entstünden weder
// Thumbnails noch ausgelesene Bildmetadaten, und der Typ des Assets (`deriveAssetType`) hinge allein am Dateinamen. Ein
// Browser erledigt das bei `File.type` selbst; ein Node-Prozess nicht, und eine Bibliothek dafür wäre mehr als diese Liste.
import { extname } from "node:path";
import { AUDIO_MIME_BY_EXTENSION } from "@kiste/core";

const MIME_BY_EXTENSION: Record<string, string> = {
  // Bilder (die Arten, die der Server als Thumbnail erzeugen kann, siehe `canThumbnail` in `@kiste/core`)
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
  // Audio: die Tabelle aus `@kiste/core`, die auch der Web-Upload und `deriveAssetType` lesen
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

/** Der MIME-Typ zur Endung von `path`, sonst `application/octet-stream` (Groß- und Kleinschreibung egal). */
export function mimeOfPath(path: string): string {
  return MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? "application/octet-stream";
}
