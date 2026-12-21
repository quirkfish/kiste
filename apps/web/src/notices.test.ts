import { JOB_ERROR_CODES, METADATA_WARNING_CODES } from "@kiste/core";
import {
  KisteApiError,
  KisteNetworkError,
  KisteProtocolError,
  type RenditionList,
} from "@quirkfish/kiste-api";
import i18n from "i18next";
import { expect, test } from "vitest";
import { pollForRenditions, RENDITION_POLL, renditionPollInterval } from "@/api";
import { isNetworkError, isResumable, uploadErrorText } from "@/lib/errors";
import { noticeOf, noticeText } from "@/lib/notices";
import de from "./locales/de.json";
import en from "./locales/en.json";
import "./i18n";

const [tEn, tDe] = [i18n.getFixedT("en"), i18n.getFixedT("de")];

test("every server code has a text in both languages", () => {
  // One namespace for both: a code in both lists (`blob_missing`) has one text.
  const codes = new Set([...METADATA_WARNING_CODES, ...JOB_ERROR_CODES]);
  for (const code of codes) {
    expect([code, code in en.notices], code).toEqual([code, true]);
    expect([code, code in de.notices], code).toEqual([code, true]);
  }
});

test("codes with parameters are translated; unknown codes name themselves", () => {
  const timeout = { code: "job_timeout", params: { seconds: 120 } };
  expect(noticeText(tEn, timeout)).toBe("Took longer than 120 s and was stopped");
  expect(noticeText(tDe, timeout)).toBe("Dauerte länger als 120 s und wurde abgebrochen");
  expect(noticeText(tEn, { code: "image_unreadable", params: { detail: "bad header" } })).toBe(
    "Image not readable (bad header)",
  );
  expect(noticeText(tEn, { code: "from_the_future" })).toBe("Unknown notice (from_the_future)");
  expect(noticeText(tEn, { code: "blob_missing" })).toBe("The file is missing from storage");
  // Kiste's own errors come only with their code as `detail` (`errorDetail`), never with a sentence.
  expect(noticeText(tEn, { code: "job_failed", params: { detail: "not_found" } })).toBe(
    "Failed: not_found",
  );
  // A parameter is never an i18next option: `lng` does not switch the language.
  expect(noticeText(tEn, { code: "unknown_job_type", params: { type: "x", lng: "de" } })).toBe(
    "Unknown job type “x”",
  );
});

test("legacy German sentences are recognized and shown in the UI language", () => {
  // Legacy German messages stored by older versions: deliberately German input.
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
  // Any other sentence (such as a message from sharp) stays as it is.
  expect(noticeOf("Input file is missing")).toBe("Input file is missing");
  // Not a notice: empty, number, object without code; parameters that are not valid are dropped.
  for (const value of ["", 3, null, {}, { code: 7 }, ["x"]])
    expect(noticeOf(value)).toBeUndefined();
  expect(noticeOf({ code: "job_failed", params: { detail: { deep: 1 } } })).toEqual({
    code: "job_failed",
  });
});

test("renditions: backoff from 2 s to 30 s, no more polling after 15 minutes", () => {
  expect(renditionPollInterval(0)).toBe(2000);
  expect(renditionPollInterval(8000)).toBe(2000);
  expect(renditionPollInterval(40_000)).toBe(10_000);
  expect(renditionPollInterval(5 * 60_000)).toBe(30_000);
  expect(renditionPollInterval(RENDITION_POLL.giveUpMs - 1)).toBe(30_000);
  expect(renditionPollInterval(RENDITION_POLL.giveUpMs)).toBe(false);

  // Counted from the first `pending` response the query saw; any other status ends the polling.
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
  // A new generation (`pending` again after it was done): the backoff starts over.
  const again = { state: { data: pending, dataUpdatedAt: 5_000_000 } };
  pollForRenditions(again);
  again.state = { data: { status: "done", items: [] }, dataUpdatedAt: 5_010_000 };
  pollForRenditions(again);
  again.state = { data: pending, dataUpdatedAt: 9_000_000 };
  expect(pollForRenditions(again)).toBe(2000);
});

test("upload errors: kinds are distinguishable, only connection problems resume by themselves", () => {
  const network = new KisteNetworkError(new TypeError("fetch failed"));
  const protocol = new KisteProtocolError("no hash");
  const refused = new KisteApiError(422, { error: { code: "invalid", message: "x" } });
  const gateway = new KisteApiError(503, undefined);
  expect(isNetworkError(network)).toBe(true);
  expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
  expect(uploadErrorText(tEn, network)).toContain("The connection was interrupted");
  expect(uploadErrorText(tEn, protocol)).toBe(
    "The server answered unexpectedly. Trying again starts the upload anew.",
  );
  const inProgress = new KisteApiError(409, {
    error: { code: "idempotency_in_progress", message: "still running" },
  });
  expect(uploadErrorText(tEn, inProgress)).toBe(
    "An earlier attempt is still running. Try again in a moment.",
  );
  expect(isResumable(inProgress)).toBe(true);
  // A foreign upload location comes back on every attempt: do not resume by itself.
  expect(isResumable(new KisteProtocolError("foreign", { transient: false }))).toBe(false);
  expect(
    [network, new TypeError("Failed to fetch"), gateway, protocol].map((e) => isResumable(e)),
  ).toEqual([true, true, true, true]);
  const unreadable = new DOMException("x", "NotReadableError");
  expect([refused, unreadable, new Error("broken")].map((e) => isResumable(e))).toEqual([
    false,
    false,
    false,
  ]);
});
