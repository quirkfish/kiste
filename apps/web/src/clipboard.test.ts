import { afterEach, expect, test, vi } from "vitest";
import { copyText } from "@/lib/clipboard";

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "execCommand");
});

test("benutzt die Zwischenablage-API, wenn es sie gibt", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });

  expect(await copyText("Prompt")).toBe(true);
  expect(writeText).toHaveBeenCalledWith("Prompt");
});

test("ohne sichere Verbindung (keine API) kopiert der Umweg über ein Textfeld", async () => {
  vi.stubGlobal("navigator", {});
  const copied: string[] = [];
  document.execCommand = vi.fn(() => {
    copied.push(document.querySelector("textarea")?.value ?? "");
    return true;
  });

  expect(await copyText("Prompt")).toBe(true);
  expect(copied).toEqual(["Prompt"]);
  expect(document.querySelector("textarea")).toBeNull(); // aufgeräumt
});

test("verweigert die API den Zugriff, greift der Umweg; scheitert auch er, meldet es false", async () => {
  vi.stubGlobal("navigator", {
    clipboard: { writeText: vi.fn().mockRejectedValue(new Error("NotAllowedError")) },
  });
  document.execCommand = vi.fn(() => true);
  expect(await copyText("Prompt")).toBe(true);

  document.execCommand = vi.fn(() => false);
  expect(await copyText("Prompt")).toBe(false);
  // jsdom kennt execCommand nicht: auch eine Ausnahme ist nur ein Fehlschlag.
  Reflect.deleteProperty(document, "execCommand");
  expect(await copyText("Prompt")).toBe(false);
  expect(document.querySelector("textarea")).toBeNull();
});
