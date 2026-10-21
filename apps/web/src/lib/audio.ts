// Audio im Browser (F-35): wann der Audio-Player eine Version zeigt, ob der Browser das Format kann, und dass immer nur
// eine Wiedergabe läuft. Ohne React: Die Auswahl des Viewers braucht das schon im Haupt-Bundle.
import type { Asset, VersionFile } from "@kiste/api";
import { audioMimeOf, deriveAssetType, normalizeMime } from "@kiste/core";
import { mainFile } from "@/lib/version-info";

type AudioFile = Pick<VersionFile, "path" | "mime">;

/**
 * Gehört die Version in den Audio-Player? Ja bei Audiodateien (nach MIME-Typ, bei allgemeinem Typ nach Endung, wie der
 * Asset-Typ `audio` entsteht) und bei Assets, die jemand auf „Audio“ gestellt hat. Was der Browser nicht abspielen kann,
 * erkennt der Player und zeigt dann die Dateiinfo.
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
 * Die MIME-Typen, unter denen der Browser die Datei kennen könnte: der gespeicherte und der zur Endung (ein Upload ohne Typ
 * hat `application/octet-stream`, und manche Schreibweisen wie `audio/x-flac` kennt nicht jeder Browser).
 */
function candidateMimes(file: AudioFile): string[] {
  const stored = normalizeMime(file.mime);
  const byExtension = audioMimeOf(file.path);
  return [...new Set([stored, byExtension].filter((mime): mime is string => Boolean(mime)))].filter(
    (mime) => mime !== "application/octet-stream",
  );
}

/**
 * Kann der Browser die Datei vermutlich abspielen (`canPlayType` nicht leer für einen ihrer Typen)? Sicher ist es erst
 * beim Laden: Scheitert das (`error`-Ereignis), zeigt der Player trotzdem den Hinweis.
 */
export function canPlayAudio(file: AudioFile): boolean {
  const probe = document.createElement("audio");
  return candidateMimes(file).some((mime) => probe.canPlayType(mime) !== "");
}

/** Dauer als `m:ss` bzw. `h:mm:ss`; ohne endliche Dauer (Livestream, noch unbekannt) `undefined`. */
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
 * Immer nur eine Wiedergabe: Startet ein `<audio>` oder `<video>` der Seite, halten alle anderen an (Player, Abspielknöpfe
 * der Kacheln). Einmal für das ganze Dokument; `play` steigt nicht auf, darum in der Capture-Phase.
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
 * Startet oder hält die Wiedergabe in `root` an (Kürzel): den Abspielknopf einer Kachel, sonst den Player. `false`, wenn
 * es dort nichts abzuspielen gibt.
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
