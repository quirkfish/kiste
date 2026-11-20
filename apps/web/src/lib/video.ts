// Video im Browser (F-34): wann der Video-Player eine Version zeigt. Ohne React: Die Auswahl des Viewers braucht das schon
// im Haupt-Bundle.
import type { Asset, VersionFile } from "@kiste/api";
import { deriveAssetType } from "@kiste/core";
import { mainFile } from "@/lib/version-info";

/**
 * Gehört die Version in den Video-Player? Ja bei Videodateien (nach MIME-Typ) und bei Assets vom Typ „Video“. Ob der
 * Browser das Format abspielen kann, zeigt erst das Laden (`error`-Ereignis); `canPlayType` sagt zu `video/quicktime` oft
 * „nein“, obwohl die meisten `.mov` (H.264) laufen.
 */
export function isVideo(
  asset: Pick<Asset, "type">,
  version: { files: readonly Pick<VersionFile, "path" | "mime" | "role">[] },
): boolean {
  const file = mainFile(version);
  if (!file) return false;
  return asset.type === "video" || deriveAssetType(file.mime, file.path) === "video";
}

/**
 * Länge eines Einzelbilds in Sekunden für die Schritt-Knöpfe. ponytail: fest 30 fps, der Browser nennt die Bildrate nicht;
 * bei 60 fps überspringt ein Schritt ein Bild. Genauer, sobald der Server die Bildrate ausliest (F-5, ffmpeg mit F-83).
 */
export const FRAME_SECONDS = 1 / 30;
