import { afterEach, expect, test, vi } from "vitest";
import { copyText } from "@/lib/clipboard";

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "execCommand");
  document.body.innerHTML = "";
});

test("uses the Clipboard API when it exists", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });

  expect(await copyText("Prompt")).toBe(true);
  expect(writeText).toHaveBeenCalledWith("Prompt");
});

/** `execCommand("copy")` as browsers run it: a `copy` event whose data ends up in the clipboard. Returns what arrived. */
function stubExecCommand() {
  const clipboard: string[] = [];
  document.execCommand = vi.fn(() => {
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.assign(event, {
      clipboardData: { setData: (_type: string, value: string) => clipboard.push(value) },
    });
    (document.activeElement ?? document.body).dispatchEvent(event);
    return true;
  });
  return clipboard;
}

test("without a secure context (no API), the fallback copies via a text field", async () => {
  vi.stubGlobal("navigator", {});
  const clipboard = stubExecCommand();

  expect(await copyText("Prompt")).toBe(true);
  expect(clipboard).toEqual(["Prompt"]);
  expect(document.querySelector("textarea")).toBeNull(); // cleaned up
});

test("in a dialog the text field sits inside it (its focus trap), and the focus returns to the button", async () => {
  vi.stubGlobal("navigator", {});
  document.body.innerHTML = '<div role="dialog"><button type="button">Copy</button></div>';
  const button = document.querySelector("button");
  button?.focus();
  const clipboard = stubExecCommand();
  const append = vi.spyOn(document.querySelector('[role="dialog"]') as HTMLElement, "append");

  expect(await copyText("Prompt")).toBe(true);
  expect(append).toHaveBeenCalledOnce();
  expect(clipboard).toEqual(["Prompt"]);
  expect(document.activeElement).toBe(button);
});

test("`execCommand` that returns true without copying anything is a failure, not `Copied`", async () => {
  vi.stubGlobal("navigator", {});
  document.execCommand = vi.fn(() => true);
  expect(await copyText("Prompt")).toBe(false);
});

test("if the API denies access, the fallback kicks in; if that fails too, it reports false", async () => {
  vi.stubGlobal("navigator", {
    clipboard: { writeText: vi.fn().mockRejectedValue(new Error("NotAllowedError")) },
  });
  stubExecCommand();
  expect(await copyText("Prompt")).toBe(true);

  document.execCommand = vi.fn(() => false);
  expect(await copyText("Prompt")).toBe(false);
  // jsdom has no execCommand: an exception is just a failure, too.
  Reflect.deleteProperty(document, "execCommand");
  expect(await copyText("Prompt")).toBe(false);
  expect(document.querySelector("textarea")).toBeNull();
});
