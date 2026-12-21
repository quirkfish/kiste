// Audio in the browser (F-35): when the audio player shows a version, whether the browser supports the format, and that
// only one playback runs at a time. No React: the viewer selection needs this in the main bundle already.

import { audioMimeOf, deriveAssetType, normalizeMime } from "@kiste/core";
import type { Asset, VersionFile } from "@quirkfish/kiste-api";
import { mainFile } from "@/lib/version-info";

type AudioFile = Pick<VersionFile, "path" | "mime">;

/**
 * Does the version belong in the audio player? Yes for audio files (by MIME type, for a generic type by extension, the
 * same way the asset type `audio` is derived) and for assets someone set to "Audio". The player detects what the browser
 * cannot play and then shows the file info.
 */
export function isAudio(
  asset: Pick<Asset, "type">,
  version: { files: readonly Pick<VersionFile, "path" | "mime" | "role">[] },
): boolean {
  const file = mainFile(version);
  if (!file) return false;
  return asset.type === "audio" || deriveAssetType(file.mime, file.path) === "audio";
}

/**
 * The MIME types under which the browser might know the file: the stored one and the one for the extension (an upload
 * without a type has `application/octet-stream`, and not every browser knows spellings such as `audio/x-flac`).
 */
function candidateMimes(file: AudioFile): string[] {
  const stored = normalizeMime(file.mime);
  const byExtension = audioMimeOf(file.path);
  return [...new Set([stored, byExtension].filter((mime): mime is string => Boolean(mime)))].filter(
    (mime) => mime !== "application/octet-stream",
  );
}

/**
 * Can the browser probably play the file (`canPlayType` not empty for one of its types)? Only loading tells for sure: if
 * that fails (`error` event), the player shows the hint anyway.
 */
export function canPlayAudio(file: AudioFile): boolean {
  const probe = document.createElement("audio");
  return candidateMimes(file).some((mime) => probe.canPlayType(mime) !== "");
}

/** Duration as `m:ss` or `h:mm:ss`; `undefined` without a finite duration (live stream, not yet known). */
export function formatDuration(seconds: number): string | undefined {
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  const total = Math.round(seconds);
  const s = String(total % 60).padStart(2, "0");
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

let singlePlayback = false;

/**
 * Only one playback at a time: when an `<audio>` or `<video>` on the page starts, all others pause (players, play
 * buttons of the tiles). Once for the whole document; `play` does not bubble, hence the capture phase.
 */
export function playOneAtATime() {
  if (singlePlayback || typeof document === "undefined") return;
  singlePlayback = true;
  document.addEventListener(
    "play",
    (event) => {
      const started = event.target;
      if (!(started instanceof HTMLMediaElement)) return;
      for (const media of document.querySelectorAll<HTMLMediaElement>("audio, video")) {
        if (media !== started && !media.paused) media.pause();
      }
    },
    true,
  );
}

/**
 * Starts or pauses playback in `root` (shortcut): a tile's play button, otherwise the player. `false` if there is
 * nothing to play there.
 */
export function toggleAudioIn(root: Element | null | undefined): boolean {
  const button = root?.querySelector<HTMLButtonElement>("[data-audio-toggle]");
  if (button) {
    if (!button.disabled) button.click();
    return true;
  }
  const audio = root?.querySelector("audio");
  if (!audio) return false;
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
  return true;
}
