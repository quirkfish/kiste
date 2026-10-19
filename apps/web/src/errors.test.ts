import { KisteApiError } from "@kiste/api";
import i18n from "i18next";
import { expect, test } from "vitest";
import { errorText, hardError, isChunkError, isNetworkError } from "@/lib/errors";
import "./i18n";

test("hardError: nur ein Fehler ohne Daten ersetzt die Seite, ein gescheitertes Auffrischen nicht", () => {
  expect(hardError({ isError: true, data: undefined })).toBe(true);
  // Mit Daten (auch leeren oder „falsy“) bleibt die Seite stehen.
  expect(hardError({ isError: true, data: [] })).toBe(false);
  expect(hardError({ isError: true, data: 0 })).toBe(false);
  expect(hardError({ isError: false, data: [] })).toBe(false);
  // Noch am Laden ist kein Fehler.
  expect(hardError({ isError: false, data: undefined })).toBe(false);
});

test("hardError: 404 beim Auffrischen zählt auch mit Daten (das Objekt ist weg), andere Fehler nicht", () => {
  const gone = new KisteApiError(404, { error: { code: "not_found", message: "x" } });
  const broken = new KisteApiError(500, { error: { code: "internal_error", message: "x" } });
  expect(hardError({ isError: true, data: { name: "Hull" }, error: gone })).toBe(true);
  expect(hardError({ isError: true, data: undefined, error: gone })).toBe(true);
  expect(hardError({ isError: true, data: { name: "Hull" }, error: broken })).toBe(false);
  expect(
    hardError({ isError: true, data: { name: "Hull" }, error: new TypeError("Failed to fetch") }),
  ).toBe(false);
  // Ohne Fehler (null, solange die Abfrage gelingt) bleibt es dabei.
  expect(hardError({ isError: false, data: { name: "Hull" }, error: null })).toBe(false);
});

test("errorText: ein Netzwerkfehler heißt „Keine Verbindung“, nicht „Unbekannter Fehler“", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const offline = new TypeError("Failed to fetch");
  expect(errorText(en, offline)).toBe(
    "No connection to the server. Check your connection and try again.",
  );
  expect(errorText(de, new TypeError("Load failed"))).toBe(
    "Keine Verbindung zum Server. Bitte Verbindung prüfen und erneut versuchen.",
  );
  // Mit Bereich gilt dessen eigener Text, sonst der allgemeine.
  expect(errorText(en, offline, "uploads")).toBe(en("uploads.errors.network"));
  expect(errorText(en, offline, "comments")).toBe(en("errors.network"));
  // Alles andere ohne eigenen Text bleibt „unbekannt“, auch ein TypeError aus dem eigenen Code.
  expect(errorText(en, new Error("kaputt"))).toBe("Unknown error");
  expect(errorText(en, new TypeError("x is not a function"))).toBe("Unknown error");
  expect(
    errorText(de, new KisteApiError(500, { error: { code: "internal_error", message: "x" } })),
  ).toBe("Interner Fehler auf dem Server");
});

test("errors.unauthorized ist neutral, die Einrichtung hat für das Admin-Token einen eigenen Text", () => {
  const unauthorized = new KisteApiError(401, { error: { code: "unauthorized", message: "x" } });
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  expect(errorText(en, unauthorized)).toBe(
    "Not signed in, or your session has expired. Please sign in again.",
  );
  expect(errorText(de, unauthorized)).toBe(
    "Nicht angemeldet oder die Sitzung ist abgelaufen. Bitte neu anmelden.",
  );
  expect(errorText(en, unauthorized, "setup")).toBe("Invalid admin token");
  expect(errorText(de, unauthorized, "setup")).toBe("Admin-Token ungültig");
});

test("isChunkError erkennt das Fehlschlagen eines dynamischen Imports in Chrome, Firefox und Safari", () => {
  const chunk = [
    new TypeError("Failed to fetch dynamically imported module: https://kiste/assets/a.js"),
    new TypeError("error loading dynamically imported module: https://kiste/assets/a.js"),
    new TypeError("Importing a module script failed."),
    Object.assign(new Error("Loading chunk 7 failed."), { name: "ChunkLoadError" }),
  ];
  expect(chunk.map(isChunkError)).toEqual([true, true, true, true]);
  const other = [new Error("kaputt"), new TypeError("Failed to fetch"), new KisteApiError(500, {})];
  expect(other.map(isChunkError)).toEqual([false, false, false]);
});

test("isNetworkError erkennt, dass der Server nicht erreichbar ist, nicht aber andere Fehler", () => {
  const network = [
    new TypeError("Failed to fetch"),
    new TypeError("Load failed"),
    new TypeError("NetworkError when attempting to fetch resource."),
  ];
  expect(network.map(isNetworkError)).toEqual([true, true, true]);
  const other = [
    new Error("Failed to fetch"), // kein TypeError
    new TypeError("Cannot read properties of undefined (reading 'fetch')"),
    new TypeError("Failed to fetch dynamically imported module: https://kiste/assets/a.js"),
    new KisteApiError(502, undefined),
  ];
  expect(other.map(isNetworkError)).toEqual([false, false, false, false]);
});

test("errorText: „behoben in“ älter als die kommentierte Version, in beiden Sprachen", () => {
  const error = new KisteApiError(422, {
    error: { code: "fixed_in_before_comment", message: "Version 1 ist älter als …" },
  });
  expect(errorText(i18n.getFixedT("en"), error, "comments")).toBe(
    "The version that fixes it is older than the commented version. Choose that version or a later one.",
  );
  expect(errorText(i18n.getFixedT("de"), error, "comments")).toBe(
    "Die Version, die es behebt, ist älter als die kommentierte. Wähle diese oder eine spätere.",
  );
});
