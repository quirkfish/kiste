// Server notices and errors as a code with parameters (ADR 0011): metadata warnings and background job errors. The text
// comes from `notices.<code>` in the UI language. Older data has German sentences; the known ones are recognized and
// translated, any other sentence stays as it is.
import type { Notice } from "@quirkfish/kiste-api";
import type { TFunction } from "i18next";

const detail = (code: string) => (m: RegExpMatchArray) => ({
  code,
  params: { detail: m[1] ?? "" },
});

/**
 * The sentences the server stored before the codes, and the code behind each (parameters from the sentence). They are
 * German on purpose: they must match the legacy data exactly.
 */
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
  // Thumbnails only existed up to 100 MB, back then too.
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
 * A notice from the data: a code with parameters, a legacy sentence (recognized as a code, otherwise unchanged) or
 * `undefined` if it is none (empty, a number, broken). Metadata is free-form JSON; nothing about it is guaranteed.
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
 * Text for a notice in the UI language; the text names a code this version does not know. The parameters are passed as
 * `replace` so none of them counts as an i18next option (`lng`, `count` …).
 */
export function noticeText(t: TFunction, notice: Notice | string): string {
  if (typeof notice === "string") return notice;
  return t([`notices.${notice.code}`, "notices.unknown"], {
    replace: { ...notice.params, code: notice.code },
  });
}
