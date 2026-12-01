import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ShortcutsProvider, useShortcuts } from "@/components/shortcuts";
import "./i18n";

afterEach(cleanup);

/** A page with the shortcut `c` and every place where keys do not belong to shortcuts. */
function Page({ onCompose, children }: { onCompose: () => void; children?: ReactNode }) {
  useShortcuts([{ key: "c", description: "common.save", handler: onCompose }]);
  return (
    <main>
      <input aria-label="Text field" />
      <input type="checkbox" aria-label="Box" />
      <textarea aria-label="Text area" />
      <select aria-label="Select">
        <option>A</option>
      </select>
      {/* biome-ignore lint/a11y/useSemanticElements: `contenteditable` is exactly the case under test */}
      <div
        role="textbox"
        tabIndex={0}
        contentEditable
        suppressContentEditableWarning
        aria-label="Editable"
      >
        <span>Child</span>
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: like the viewer stages */}
      <div role="application" tabIndex={0} aria-label="Stage">
        <button type="button">In the stage</button>
      </div>
      <button type="button">Plain button</button>
      {children}
    </main>
  );
}

function setup(onCompose = vi.fn(), children?: ReactNode) {
  render(
    <ShortcutsProvider>
      <Page onCompose={onCompose}>{children}</Page>
    </ShortcutsProvider>,
  );
  return onCompose;
}

const press = (target: Element | Window, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });

test("the shortcut calls the handler and keeps the character out of the focused field", () => {
  const onCompose = setup();
  // The handler moves focus into a field; without `preventDefault` the "c" would end up there.
  expect(press(document.body, { key: "c" })).toBe(false);
  expect(onCompose).toHaveBeenCalledOnce();
  press(screen.getByRole("button", { name: "Plain button" }), { key: "c" });
  expect(onCompose).toHaveBeenCalledTimes(2);
  // Other keys belong to nobody.
  expect(press(document.body, { key: "x" })).toBe(true);
  expect(onCompose).toHaveBeenCalledTimes(2);
});

test("in inputs, selects and contenteditable the shortcut does nothing", () => {
  const onCompose = setup();
  for (const name of ["Text field", "Text area", "Select", "Editable"]) {
    expect(press(screen.getByLabelText(name), { key: "c" }), name).toBe(true);
  }
  // Also in a child of an editable element.
  press(screen.getByText("Child"), { key: "c" });
  expect(onCompose).not.toHaveBeenCalled();
});

test("a checkbox is not a text field: shortcuts still apply there", () => {
  const onCompose = setup();
  press(screen.getByRole("checkbox", { name: "Box" }), { key: "c" });
  expect(onCompose).toHaveBeenCalledOnce();
});

test("on and inside a viewer stage (role=application) shortcuts are inactive", () => {
  const onCompose = setup();
  press(screen.getByRole("application", { name: "Stage" }), { key: "c" });
  press(screen.getByRole("button", { name: "In the stage" }), { key: "c" });
  press(screen.getByRole("application", { name: "Stage" }), { key: "?", shiftKey: true });
  expect(onCompose).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("with Ctrl, Meta or Alt, on repeat, during IME composition and when already handled, shortcuts are inactive", () => {
  const onCompose = setup();
  press(document.body, { key: "c", ctrlKey: true });
  press(document.body, { key: "c", metaKey: true });
  press(document.body, { key: "c", altKey: true });
  press(document.body, { key: "c", repeat: true });
  press(document.body, { key: "c", isComposing: true });
  expect(onCompose).not.toHaveBeenCalled();

  // Someone already handled the key (`preventDefault`): not again.
  const input = screen.getByRole("button", { name: "Plain button" });
  input.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
  press(input, { key: "c" });
  expect(onCompose).not.toHaveBeenCalled();

  // With Shift (upper case) it is a different key.
  press(document.body, { key: "C", shiftKey: true });
  expect(onCompose).not.toHaveBeenCalled();
});

test("behind an open dialog, menu or listbox shortcuts are inactive", () => {
  const onCompose = setup(
    vi.fn(),
    <>
      <div role="dialog" aria-label="Dialog">
        <button type="button">In the dialog</button>
      </div>
      <div role="menu" aria-label="Menu">
        <button type="button">In the menu</button>
      </div>
      <div role="listbox" aria-label="Options">
        <div role="option" aria-selected="false" tabIndex={-1}>
          Option
        </div>
      </div>
    </>,
  );
  press(screen.getByRole("button", { name: "In the dialog" }), { key: "c" });
  press(screen.getByRole("button", { name: "In the menu" }), { key: "c" });
  press(screen.getByRole("option", { name: "Option" }), { key: "c" });
  expect(onCompose).not.toHaveBeenCalled();
});

test("? shows the page's shortcuts including the one for the overview; Esc closes it", () => {
  setup();
  press(document.body, { key: "?", shiftKey: true });

  const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
  const entries = within(dialog)
    .getAllByRole("term")
    .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
  expect(entries).toEqual([
    ["c", "Save"],
    ["?", "Show this overview"],
  ]);
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("? does nothing in inputs, nor without registered shortcuts", () => {
  setup();
  press(screen.getByLabelText("Text field"), { key: "?", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();
  cleanup();

  render(
    <ShortcutsProvider>
      <main>No shortcuts</main>
    </ShortcutsProvider>,
  );
  press(document.body, { key: "?", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("shortcuts apply only while their page is mounted and they are in the current list", () => {
  function Toggle() {
    const [on, setOn] = useState(true);
    const [count, setCount] = useState(0);
    useShortcuts(
      on ? [{ key: "t", description: "common.save", handler: () => setCount(count + 1) }] : [],
    );
    return (
      <>
        <p>Count {count}</p>
        <button type="button" onClick={() => setOn(!on)}>
          Switch
        </button>
      </>
    );
  }
  function Other() {
    useShortcuts([{ key: "o", description: "common.cancel", handler: () => {} }]);
    return null;
  }
  const { unmount } = render(
    <ShortcutsProvider>
      <Toggle />
    </ShortcutsProvider>,
  );
  press(document.body, { key: "t" });
  press(document.body, { key: "t" });
  expect(screen.getByText("Count 2")).toBeTruthy(); // the handler always sees the latest state

  fireEvent.click(screen.getByRole("button", { name: "Switch" }));
  press(document.body, { key: "t" });
  expect(screen.getByText("Count 2")).toBeTruthy();
  press(document.body, { key: "?", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull(); // no shortcuts, no overview

  unmount();
  render(
    <ShortcutsProvider>
      <Other />
      <Other />
    </ShortcutsProvider>,
  );
  press(document.body, { key: "t" });
  press(document.body, { key: "?", shiftKey: true });
  // Two registrations with the same key: the first wins, the overview lists the key once.
  const keys = within(screen.getByRole("dialog"))
    .getAllByRole("term")
    .map((term) => term.textContent);
  expect(keys).toEqual(["o", "?"]);
});

test("without ShortcutsProvider useShortcuts is a no-op", () => {
  const onCompose = vi.fn();
  render(<Page onCompose={onCompose} />);
  press(document.body, { key: "c" });
  expect(onCompose).not.toHaveBeenCalled();
});

test("Enter and Space belong to the focused element they activate; letters and arrows do not", () => {
  const onKey = vi.fn();
  function Keys() {
    useShortcuts(
      ["Enter", " ", "ArrowRight", "x"].map((key) => ({
        key,
        description: "common.save",
        handler: () => onKey(key),
      })),
    );
    return (
      <main>
        <button type="button">Button</button>
        <a href="/somewhere">Go somewhere</a>
        <input type="checkbox" aria-label="Box" />
        <input type="radio" aria-label="Radio" />
        <details>
          <summary>Summary</summary>
        </details>
        {/* biome-ignore lint/a11y/useSemanticElements: the ARIA checkbox without <input> is exactly the case under test */}
        <div role="checkbox" aria-checked="false" tabIndex={0} aria-label="Custom box" />
        <p>Text</p>
      </main>
    );
  }
  render(
    <ShortcutsProvider>
      <Keys />
    </ShortcutsProvider>,
  );
  const fired = (target: Element, key: string) => {
    onKey.mockClear();
    const notHandled = press(target, { key });
    return { fired: onKey.mock.calls.length === 1, defaultAllowed: notHandled };
  };

  // On the page itself they count as shortcuts (and keep the page from scrolling) …
  expect(fired(screen.getByText("Text"), " ")).toEqual({ fired: true, defaultAllowed: false });
  expect(fired(screen.getByText("Text"), "Enter")).toEqual({ fired: true, defaultAllowed: false });
  // … on buttons Enter activates (natively), and so does Space, without a shortcut getting in the way.
  const button = screen.getByRole("button", { name: "Button" });
  expect(fired(button, "Enter")).toEqual({ fired: false, defaultAllowed: true });
  expect(fired(button, " ")).toEqual({ fired: false, defaultAllowed: true });
  // A link is activated only by Enter; Space stays a shortcut.
  const link = screen.getByRole("link", { name: "Go somewhere" });
  expect(fired(link, "Enter")).toEqual({ fired: false, defaultAllowed: true });
  expect(fired(link, " ")).toEqual({ fired: true, defaultAllowed: false });
  // Space toggles checkboxes and radio buttons; Enter does nothing there and stays a shortcut.
  for (const name of ["Box", "Radio", "Custom box"]) {
    const control = screen.getByLabelText(name);
    expect(fired(control, " "), name).toEqual({ fired: false, defaultAllowed: true });
    expect(fired(control, "Enter"), name).toEqual({ fired: true, defaultAllowed: false });
  }
  expect(fired(screen.getByText("Summary"), " ")).toEqual({ fired: false, defaultAllowed: true });
  // Arrows and letters keep their shortcut on buttons too.
  expect(fired(button, "ArrowRight")).toEqual({ fired: true, defaultAllowed: false });
  expect(fired(button, "x")).toEqual({ fired: true, defaultAllowed: false });
});

test("on the browser's media player Space, Enter and arrows belong to it; letters stay shortcuts", () => {
  const onKey = vi.fn();
  function Keys() {
    useShortcuts(
      [" ", "Enter", "ArrowLeft", "ArrowRight", "f"].map((key) => ({
        key,
        description: "common.save",
        handler: () => onKey(key),
      })),
    );
    return (
      <main>
        {/* biome-ignore lint/a11y/useMediaCaption: only a target for key presses */}
        <audio controls aria-label="Player" />
        {/* biome-ignore lint/a11y/useMediaCaption: only a target for key presses */}
        <audio aria-label="Hidden" />
      </main>
    );
  }
  render(
    <ShortcutsProvider>
      <Keys />
    </ShortcutsProvider>,
  );
  const player = document.querySelector("audio[controls]") as HTMLElement;
  for (const key of [" ", "Enter", "ArrowLeft", "ArrowRight"]) press(player, { key });
  expect(onKey).not.toHaveBeenCalled();
  press(player, { key: "f" });
  expect(onKey).toHaveBeenCalledExactlyOnceWith("f");
  // Without `controls` (the hidden player behind a play button) the browser handles nothing.
  press(document.querySelector("audio:not([controls])") as HTMLElement, { key: "ArrowRight" });
  expect(onKey).toHaveBeenLastCalledWith("ArrowRight");
});

test("the overview names Space, Enter, Esc and arrows instead of showing an empty cell", () => {
  function Keys() {
    useShortcuts(
      [" ", "Enter", "Escape", "ArrowLeft", "ArrowRight", "f"].map((key) => ({
        key,
        description: "common.save",
        handler: () => {},
      })),
    );
    return null;
  }
  render(
    <ShortcutsProvider>
      <Keys />
    </ShortcutsProvider>,
  );
  press(document.body, { key: "?", shiftKey: true });
  const keys = within(screen.getByRole("dialog"))
    .getAllByRole("term")
    .map((term) => term.textContent);
  expect(keys).toEqual(["Space", "Enter", "Esc", "←", "→", "f", "?"]);
});

test("a stage shortcut is listed in the help but not dispatched, and does not shadow the same page shortcut", () => {
  const onPage = vi.fn();
  function Both() {
    // As in a candidate set: `p` means "take the pick" there and, in the image, "place a pin", which the stage handles itself.
    useShortcuts([
      { key: "p", description: "viewer.image.pins.shortcut", stage: true },
      { key: "p", description: "common.save", handler: onPage },
    ]);
    return <main />;
  }
  render(
    <ShortcutsProvider>
      <Both />
    </ShortcutsProvider>,
  );
  // The key goes to the page shortcut; the stage one does nothing.
  press(document.body, { key: "p" });
  expect(onPage).toHaveBeenCalledOnce();

  press(document.body, { key: "?", shiftKey: true });
  const help = within(screen.getByRole("dialog"));
  expect(help.getAllByText("p")).toHaveLength(2);
  expect(help.getByText(/In the image view: place a point/)).toBeTruthy();
  expect(help.getByText("Save")).toBeTruthy();
});

test("stage-only shortcuts are enough for the help but trigger nothing", () => {
  function OnlyStage() {
    useShortcuts([{ key: "p", description: "viewer.image.pins.shortcut", stage: true }]);
    return <main />;
  }
  render(
    <ShortcutsProvider>
      <OnlyStage />
    </ShortcutsProvider>,
  );
  expect(press(document.body, { key: "p" })).toBe(true); // not handled: the key stays where it is
  press(document.body, { key: "?", shiftKey: true });
  expect(within(screen.getByRole("dialog")).getByText("p")).toBeTruthy();
});
