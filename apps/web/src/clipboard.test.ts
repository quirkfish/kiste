import { afterEach, expect, test, vi } from "vitest";
import { copyText } from "@/lib/clipboard";

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "execCommand");
});

test("uses the Clipboard API when it exists", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });

  expect(await copyText("Prompt")).toBe(true);
  expect(writeText).toHaveBeenCalledWith("Prompt");
});

test("without a secure context (no API), the fallback copies via a text field", async () => {
  vi.stubGlobal("navigator", {});
  const copied: string[] = [];
  document.execCommand = vi.fn(() => {
    copied.push(document.querySelector("textarea")?.value ?? "");
    return true;
  });

  expect(await copyText("Prompt")).toBe(true);
  expect(copied).toEqual(["Prompt"]);
  expect(document.querySelector("textarea")).toBeNull(); // cleaned up
});

test("if the API denies access, the fallback kicks in; if that fails too, it reports false", async () => {
  vi.stubGlobal("navigator", {
    clipboard: { writeText: vi.fn().mockRejectedValue(new Error("NotAllowedError")) },
  });
  document.execCommand = vi.fn(() => true);
  expect(await copyText("Prompt")).toBe(true);

  document.execCommand = vi.fn(() => false);
  expect(await copyText("Prompt")).toBe(false);
  // jsdom has no execCommand: an exception is just a failure, too.
  Reflect.deleteProperty(document, "execCommand");
  expect(await copyText("Prompt")).toBe(false);
  expect(document.querySelector("textarea")).toBeNull();
});
