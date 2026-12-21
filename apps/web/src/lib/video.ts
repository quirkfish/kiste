// Video in the browser (F-34): when the video player shows a version. No React: the viewer selection needs this in the
// main bundle already.

import { deriveAssetType } from "@kiste/core";
import type { Asset, VersionFile } from "@quirkfish/kiste-api";
import { mainFile } from "@/lib/version-info";

/**
 * Does the version belong in the video player? Yes for video files (by MIME type) and for assets of type "Video". Whether
 * the browser can play the format only shows on loading (`error` event); `canPlayType` often says "no" to
 * `video/quicktime` even though most `.mov` files (H.264) play.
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
 * Length of a single frame in seconds for the step buttons. ponytail: fixed at 30 fps, the browser does not report the
 * frame rate; at 60 fps one step skips a frame. More precise once the server extracts the frame rate (F-5, ffmpeg with F-83).
 */
export const FRAME_SECONDS = 1 / 30;
