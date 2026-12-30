import { KisteApiError } from "@quirkfish/kiste-api";
import i18n from "i18next";
import { expect, test } from "vitest";
import { errorText, hardError, isChunkError, isNetworkError } from "@/lib/errors";
import "./i18n";

test("hardError: only an error without data replaces the page, a failed refetch does not", () => {
  expect(hardError({ isError: true, data: undefined })).toBe(true);
  // With data (even empty or falsy) the page stays.
  expect(hardError({ isError: true, data: [] })).toBe(false);
  expect(hardError({ isError: true, data: 0 })).toBe(false);
  expect(hardError({ isError: false, data: [] })).toBe(false);
  // Still loading is not an error.
  expect(hardError({ isError: false, data: undefined })).toBe(false);
});

test("hardError: a 404 on refetch counts even with data (the object is gone), other errors do not", () => {
  const gone = new KisteApiError(404, { error: { code: "not_found", message: "x" } });
  const broken = new KisteApiError(500, { error: { code: "internal_error", message: "x" } });
  expect(hardError({ isError: true, data: { name: "Hull" }, error: gone })).toBe(true);
  expect(hardError({ isError: true, data: undefined, error: gone })).toBe(true);
  expect(hardError({ isError: true, data: { name: "Hull" }, error: broken })).toBe(false);
  expect(
    hardError({ isError: true, data: { name: "Hull" }, error: new TypeError("Failed to fetch") }),
  ).toBe(false);
  // Without an error (null while the query succeeds) it stays that way.
  expect(hardError({ isError: false, data: { name: "Hull" }, error: null })).toBe(false);
});

test("errorText: a network error says “No connection”, not “Unknown error”", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const offline = new TypeError("Failed to fetch");
  expect(errorText(en, offline)).toBe(
    "No connection to the server. Check your connection and try again.",
  );
  expect(errorText(de, new TypeError("Load failed"))).toBe(
    "Keine Verbindung zum Server. Bitte Verbindung prüfen und erneut versuchen.",
  );
  // With an area its own text applies, otherwise the general one.
  expect(errorText(en, offline, "uploads")).toBe(en("uploads.errors.network"));
  expect(errorText(en, offline, "comments")).toBe(en("errors.network"));
  // Everything else without its own text stays “unknown”, even a TypeError from our own code.
  expect(errorText(en, new Error("broken"))).toBe("Unknown error");
  expect(errorText(en, new TypeError("x is not a function"))).toBe("Unknown error");
  expect(
    errorText(de, new KisteApiError(500, { error: { code: "internal_error", message: "x" } })),
  ).toBe("Interner Fehler auf dem Server");
});

test("errors.unauthorized is neutral, the setup has its own text for the setup code", () => {
  const unauthorized = new KisteApiError(401, { error: { code: "unauthorized", message: "x" } });
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  expect(errorText(en, unauthorized)).toBe(
    "Not signed in, or your session has expired. Please sign in again.",
  );
  expect(errorText(de, unauthorized)).toBe(
    "Nicht angemeldet oder die Sitzung ist abgelaufen. Bitte neu anmelden.",
  );
  expect(errorText(en, unauthorized, "setup")).toBe(
    "This setup code is not right. Look it up again on the server and enter it here.",
  );
  expect(errorText(de, unauthorized, "setup")).toBe(
    "Dieser Setup-Code stimmt nicht. Sieh auf dem Server noch einmal nach und trage ihn hier ein.",
  );
});

test("isChunkError detects a failed dynamic import in Chrome, Firefox and Safari", () => {
  const chunk = [
    new TypeError("Failed to fetch dynamically imported module: https://kiste/assets/a.js"),
    new TypeError("error loading dynamically imported module: https://kiste/assets/a.js"),
    new TypeError("Importing a module script failed."),
    Object.assign(new Error("Loading chunk 7 failed."), { name: "ChunkLoadError" }),
  ];
  expect(chunk.map(isChunkError)).toEqual([true, true, true, true]);
  const other = [new Error("broken"), new TypeError("Failed to fetch"), new KisteApiError(500, {})];
  expect(other.map(isChunkError)).toEqual([false, false, false]);
});

test("isNetworkError detects an unreachable server, but not other errors", () => {
  const network = [
    new TypeError("Failed to fetch"),
    new TypeError("Load failed"),
    new TypeError("NetworkError when attempting to fetch resource."),
  ];
  expect(network.map(isNetworkError)).toEqual([true, true, true]);
  const other = [
    new Error("Failed to fetch"), // not a TypeError
    new TypeError("Cannot read properties of undefined (reading 'fetch')"),
    new TypeError("Failed to fetch dynamically imported module: https://kiste/assets/a.js"),
    new KisteApiError(502, undefined),
  ];
  expect(other.map(isNetworkError)).toEqual([false, false, false, false]);
});

test("errorText: “fixed in” older than the commented version, in both languages", () => {
  const error = new KisteApiError(422, {
    error: { code: "fixed_in_before_comment", message: "Version 1 is older than …" },
  });
  expect(errorText(i18n.getFixedT("en"), error, "comments")).toBe(
    "The version that fixes it is older than the commented version. Choose that version or a later one.",
  );
  expect(errorText(i18n.getFixedT("de"), error, "comments")).toBe(
    "Die Version, die es behebt, ist älter als die kommentierte. Wähle diese oder eine spätere.",
  );
});
