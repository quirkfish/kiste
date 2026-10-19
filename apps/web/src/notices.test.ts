import {
  KisteApiError,
  KisteNetworkError,
  KisteProtocolError,
  type RenditionList,
} from "@kiste/api";
import { JOB_ERROR_CODES, METADATA_WARNING_CODES } from "@kiste/core";
import i18n from "i18next";
import { expect, test } from "vitest";
import { pollForRenditions, RENDITION_POLL, renditionPollInterval } from "@/api";
import { isNetworkError, isResumable, uploadErrorText } from "@/lib/errors";
import { noticeOf, noticeText } from "@/lib/notices";
import de from "./locales/de.json";
import en from "./locales/en.json";
import "./i18n";

const [tEn, tDe] = [i18n.getFixedT("en"), i18n.getFixedT("de")];

test("jeder Code des Servers hat einen Text in beiden Sprachen", () => {
  // Ein Namensraum für beide: Ein Code in beiden Listen (`blob_missing`) hat einen Text.
  const codes = new Set([...METADATA_WARNING_CODES, ...JOB_ERROR_CODES]);
  for (const code of codes) {
    expect([code, code in en.notices], code).toEqual([code, true]);
    expect([code, code in de.notices], code).toEqual([code, true]);
  }
});

test("Codes mit Parametern werden übersetzt; unbekannte Codes nennen sich", () => {
  const timeout = { code: "job_timeout", params: { seconds: 120 } };
  expect(noticeText(tEn, timeout)).toBe("Took longer than 120 s and was stopped");
  expect(noticeText(tDe, timeout)).toBe("Dauerte länger als 120 s und wurde abgebrochen");
  expect(noticeText(tEn, { code: "image_unreadable", params: { detail: "bad header" } })).toBe(
    "Image not readable (bad header)",
  );
  expect(noticeText(tEn, { code: "aus_der_zukunft" })).toBe("Unknown notice (aus_der_zukunft)");
  expect(noticeText(tEn, { code: "blob_missing" })).toBe("The file is missing from storage");
  // Kistes eigene Fehler kommen nur mit ihrem Code als `detail` (`errorDetail`), nie mit dem deutschen Satz.
  expect(noticeText(tEn, { code: "job_failed", params: { detail: "not_found" } })).toBe(
    "Failed: not_found",
  );
  // Ein Parameter ist nie eine Option von i18next: `lng` wechselt nicht die Sprache.
  expect(noticeText(tEn, { code: "unknown_job_type", params: { type: "x", lng: "de" } })).toBe(
    "Unknown job type “x”",
  );
});

test("alte deutsche Sätze werden erkannt und in der Sprache der Oberfläche gezeigt", () => {
  const cases: [string, string][] = [
    [
      "Datei größer als 100 MB, keine automatischen Metadaten",
      "File larger than 100 MB, no metadata read",
    ],
    [
      "Metadaten nicht lesbar: Zeitlimit von 10 s überschritten",
      "Reading the metadata took longer than 10 s",
    ],
    ["Metadaten nicht lesbar: Unexpected end", "Metadata not readable (Unexpected end)"],
    [
      "Bild nicht lesbar: Input buffer contains unsupported image format",
      "Image not readable (Input buffer contains unsupported image format)",
    ],
    ["KI-Metadaten nicht lesbar: Unexpected token", "AI metadata not readable (Unexpected token)"],
    ["3D-Modell nicht lesbar: Invalid glTF", "3D model not readable (Invalid glTF)"],
    ["Bild zu groß für Thumbnails", "Image larger than 100 MB, no thumbnails"],
    ["Unbekannter Job-Typ „video.frames“", "Unknown job type “video.frames”"],
  ];
  for (const [legacy, english] of cases) {
    const notice = noticeOf(legacy);
    expect(typeof notice, legacy).toBe("object");
    expect(noticeText(tEn, notice ?? "")).toBe(english);
  }
  // Ein anderer Satz (etwa die Meldung von sharp) bleibt, wie er ist.
  expect(noticeOf("Input file is missing")).toBe("Input file is missing");
  // Kein Hinweis: leer, Zahl, Objekt ohne Code; Parameter, die keine sind, entfallen.
  for (const value of ["", 3, null, {}, { code: 7 }, ["x"]])
    expect(noticeOf(value)).toBeUndefined();
  expect(noticeOf({ code: "job_failed", params: { detail: { tief: 1 } } })).toEqual({
    code: "job_failed",
  });
});

test("Renditions: Backoff von 2 s bis 30 s, nach 15 Minuten kein Nachfragen mehr", () => {
  expect(renditionPollInterval(0)).toBe(2000);
  expect(renditionPollInterval(8000)).toBe(2000);
  expect(renditionPollInterval(40_000)).toBe(10_000);
  expect(renditionPollInterval(5 * 60_000)).toBe(30_000);
  expect(renditionPollInterval(RENDITION_POLL.giveUpMs - 1)).toBe(30_000);
  expect(renditionPollInterval(RENDITION_POLL.giveUpMs)).toBe(false);

  // Gezählt ab der ersten Antwort `pending`, die die Abfrage sah; ein anderer Stand beendet das Nachfragen.
  const pending: RenditionList = { status: "pending", items: [] };
  const query = { state: { data: pending, dataUpdatedAt: 1_000_000 } };
  expect(pollForRenditions(query)).toBe(2000);
  query.state.dataUpdatedAt += 60_000;
  expect(pollForRenditions(query)).toBe(15_000);
  query.state.dataUpdatedAt += RENDITION_POLL.giveUpMs;
  expect(pollForRenditions(query)).toBe(false);
  const done = {
    state: { data: { status: "done", items: [] } as RenditionList, dataUpdatedAt: 0 },
  };
  expect(pollForRenditions(done)).toBe(false);
  // Neue Erzeugung (wieder `pending`, nachdem sie fertig war): Der Backoff beginnt von vorn.
  const again = { state: { data: pending, dataUpdatedAt: 5_000_000 } };
  pollForRenditions(again);
  again.state = { data: { status: "done", items: [] }, dataUpdatedAt: 5_010_000 };
  pollForRenditions(again);
  again.state = { data: pending, dataUpdatedAt: 9_000_000 };
  expect(pollForRenditions(again)).toBe(2000);
});

test("Upload-Fehler: Arten unterscheidbar, von selbst fortgesetzt wird nur, was an der Verbindung lag", () => {
  const network = new KisteNetworkError(new TypeError("fetch failed"));
  const protocol = new KisteProtocolError("kein Hash");
  const refused = new KisteApiError(422, { error: { code: "invalid", message: "x" } });
  const gateway = new KisteApiError(503, undefined);
  expect(isNetworkError(network)).toBe(true);
  expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
  expect(uploadErrorText(tEn, network)).toContain("The connection was interrupted");
  expect(uploadErrorText(tEn, protocol)).toBe(
    "The server answered unexpectedly. Trying again starts the upload anew.",
  );
  const inProgress = new KisteApiError(409, {
    error: { code: "idempotency_in_progress", message: "läuft noch" },
  });
  expect(uploadErrorText(tEn, inProgress)).toBe(
    "An earlier attempt is still running. Try again in a moment.",
  );
  expect(isResumable(inProgress)).toBe(true);
  // Eine fremde Upload-Location kommt bei jedem Versuch wieder: nicht von selbst fortsetzen.
  expect(isResumable(new KisteProtocolError("fremd", { transient: false }))).toBe(false);
  expect(
    [network, new TypeError("Failed to fetch"), gateway, protocol].map((e) => isResumable(e)),
  ).toEqual([true, true, true, true]);
  const unreadable = new DOMException("x", "NotReadableError");
  expect([refused, unreadable, new Error("kaputt")].map((e) => isResumable(e))).toEqual([
    false,
    false,
    false,
  ]);
});
