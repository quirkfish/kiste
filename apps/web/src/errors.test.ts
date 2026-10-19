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
