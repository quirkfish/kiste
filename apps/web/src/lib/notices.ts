// Hinweise und Fehler des Servers als Code mit Parametern (ADR 0011): Metadaten-Warnungen und Fehler der Hintergrund-Jobs.
// Der Text kommt aus `notices.<code>` in der Sprache der Oberfläche. Ältere Daten haben deutsche Sätze; die bekannten
// werden erkannt und übersetzt, jeder andere Satz bleibt, wie er ist.
import type { Notice } from "@kiste/api";
import type { TFunction } from "i18next";

const detail = (code: string) => (m: RegExpMatchArray) => ({
  code,
  params: { detail: m[1] ?? "" },
});

/** Die Sätze, die der Server vor den Codes speicherte, und der Code dahinter (Parameter aus dem Satz). */
const LEGACY: [RegExp, (m: RegExpMatchArray) => Notice][] = [
  [
    /^Datei größer als (\d+) MB, keine automatischen Metadaten$/,
    (m) => ({ code: "file_too_large", params: { maxMb: Number(m[1]) } }),
  ],
  [
    /^Metadaten nicht lesbar: Zeitlimit von (\d+) s überschritten$/,
    (m) => ({ code: "metadata_timeout", params: { seconds: Number(m[1]) } }),
  ],
  [/^Metadaten nicht lesbar: (.*)$/s, detail("metadata_unreadable")],
  [/^Bild nicht lesbar: (.*)$/s, detail("image_unreadable")],
  [/^KI-Metadaten nicht lesbar: (.*)$/s, detail("generator_unreadable")],
  [/^3D-Modell nicht lesbar: (.*)$/s, detail("model_unreadable")],
  // Thumbnails gab es nur bis 100 MB, auch damals schon.
  [/^Bild zu groß für Thumbnails$/, () => ({ code: "image_too_large", params: { maxMb: 100 } })],
  [
    /^Unbekannter Job-Typ „(.*)“$/,
    (m) => ({ code: "unknown_job_type", params: { type: m[1] ?? "" } }),
  ],
];

const isParams = (value: unknown): value is Notice["params"] =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((v) => typeof v === "string" || typeof v === "number");

/**
 * Ein Hinweis aus den Daten: ein Code mit Parametern, ein alter Satz (erkannt als Code, sonst unverändert) oder
 * `undefined`, wenn es keiner ist (leer, eine Zahl, kaputt). Metadaten sind freies JSON; nichts davon ist garantiert.
 */
export function noticeOf(value: unknown): Notice | string | undefined {
  if (typeof value === "string") {
    if (!value) return undefined;
    for (const [pattern, toNotice] of LEGACY) {
      const match = value.match(pattern);
      if (match) return toNotice(match);
    }
    return value;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { code, params } = value as { code?: unknown; params?: unknown };
  if (typeof code !== "string" || !code) return undefined;
  return isParams(params) ? { code, params } : { code };
}

/**
 * Text zu einem Hinweis in der Sprache der Oberfläche; einen Code, den diese Version nicht kennt, nennt der Text. Die
 * Parameter gehen als `replace` mit, damit keiner als Option von i18next gilt (`lng`, `count` …).
 */
export function noticeText(t: TFunction, notice: Notice | string): string {
  if (typeof notice === "string") return notice;
  return t([`notices.${notice.code}`, "notices.unknown"], {
    replace: { ...notice.params, code: notice.code },
  });
}
