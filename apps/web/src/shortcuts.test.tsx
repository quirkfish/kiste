import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ShortcutsProvider, useShortcuts } from "@/components/shortcuts";
import "./i18n";

afterEach(cleanup);

/** Eine Seite mit dem Kürzel `c` und allem, wo Tasten nicht den Kürzeln gehören. */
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
      {/* biome-ignore lint/a11y/useSemanticElements: gerade `contenteditable` ist hier der Fall */}
      <div
        role="textbox"
        tabIndex={0}
        contentEditable
        suppressContentEditableWarning
        aria-label="Editable"
      >
        <span>Kind</span>
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: wie die Viewer-Bühnen */}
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

test("das Kürzel ruft den Handler und hält das Zeichen vom fokussierten Feld fern", () => {
  const onCompose = setup();
  // Der Handler holt den Fokus in ein Feld; ohne `preventDefault` landete das „c“ dort.
  expect(press(document.body, { key: "c" })).toBe(false);
  expect(onCompose).toHaveBeenCalledOnce();
  press(screen.getByRole("button", { name: "Plain button" }), { key: "c" });
  expect(onCompose).toHaveBeenCalledTimes(2);
  // Andere Tasten gehören niemandem.
  expect(press(document.body, { key: "x" })).toBe(true);
  expect(onCompose).toHaveBeenCalledTimes(2);
});

test("in Eingabefeldern, Auswahlen und contenteditable löst das Kürzel nichts aus", () => {
  const onCompose = setup();
  for (const name of ["Text field", "Text area", "Select", "Editable"]) {
    expect(press(screen.getByLabelText(name), { key: "c" }), name).toBe(true);
  }
  // Auch in einem Kind eines bearbeitbaren Elements.
  press(screen.getByText("Kind"), { key: "c" });
  expect(onCompose).not.toHaveBeenCalled();
});

test("ein Kontrollkästchen ist kein Texteingabefeld: Danach gelten die Kürzel weiter", () => {
  const onCompose = setup();
  press(screen.getByRole("checkbox", { name: "Box" }), { key: "c" });
  expect(onCompose).toHaveBeenCalledOnce();
});

test("auf einer Viewer-Bühne (role=application) und in ihr ruhen die Kürzel", () => {
  const onCompose = setup();
  press(screen.getByRole("application", { name: "Stage" }), { key: "c" });
  press(screen.getByRole("button", { name: "In the stage" }), { key: "c" });
  press(screen.getByRole("application", { name: "Stage" }), { key: "?", shiftKey: true });
  expect(onCompose).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("mit Strg, Meta oder Alt, bei Wiederholung, IME und schon Behandeltem ruhen die Kürzel", () => {
  const onCompose = setup();
  press(document.body, { key: "c", ctrlKey: true });
  press(document.body, { key: "c", metaKey: true });
  press(document.body, { key: "c", altKey: true });
  press(document.body, { key: "c", repeat: true });
  press(document.body, { key: "c", isComposing: true });
  expect(onCompose).not.toHaveBeenCalled();

  // Jemand hat die Taste schon behandelt (`preventDefault`): nicht noch einmal.
  const input = screen.getByRole("button", { name: "Plain button" });
  input.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
  press(input, { key: "c" });
  expect(onCompose).not.toHaveBeenCalled();

  // Mit Umschalt (Großbuchstabe) ist es eine andere Taste.
  press(document.body, { key: "C", shiftKey: true });
  expect(onCompose).not.toHaveBeenCalled();
});

test("hinter einem offenen Dialog, Menü oder einer Auswahlliste ruhen die Kürzel", () => {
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

test("? zeigt die Kürzel der Seite samt dem Kürzel für die Übersicht; Esc schließt sie", () => {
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

test("? tut in Eingabefeldern nichts und ohne angemeldete Kürzel auch nicht", () => {
  setup();
  press(screen.getByLabelText("Text field"), { key: "?", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();
  cleanup();

  render(
    <ShortcutsProvider>
      <main>Keine Kürzel</main>
    </ShortcutsProvider>,
  );
  press(document.body, { key: "?", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Kürzel gelten nur, solange ihre Seite da ist und sie in der aktuellen Liste stehen", () => {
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
  expect(screen.getByText("Count 2")).toBeTruthy(); // der Handler sieht jeweils den neuesten Stand

  fireEvent.click(screen.getByRole("button", { name: "Switch" }));
  press(document.body, { key: "t" });
  expect(screen.getByText("Count 2")).toBeTruthy();
  press(document.body, { key: "?", shiftKey: true });
  expect(screen.queryByRole("dialog")).toBeNull(); // ohne Kürzel keine Übersicht

  unmount();
  render(
    <ShortcutsProvider>
      <Other />
      <Other />
    </ShortcutsProvider>,
  );
  press(document.body, { key: "t" });
  press(document.body, { key: "?", shiftKey: true });
  // Zwei Stellen mit derselben Taste: Es gilt die erste, die Übersicht zeigt die Taste nur einmal.
  const keys = within(screen.getByRole("dialog"))
    .getAllByRole("term")
    .map((term) => term.textContent);
  expect(keys).toEqual(["o", "?"]);
});

test("ohne ShortcutsProvider ist useShortcuts ein Nichtstun", () => {
  const onCompose = vi.fn();
  render(<Page onCompose={onCompose} />);
  press(document.body, { key: "c" });
  expect(onCompose).not.toHaveBeenCalled();
});

test("Enter und Leertaste gehören dem fokussierten Element, das sie auslöst; Buchstaben und Pfeile nicht", () => {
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
        {/* biome-ignore lint/a11y/useSemanticElements: gerade das ARIA-Kästchen ohne <input> ist hier der Fall */}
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

  // Auf der Seite selbst gelten sie als Kürzel (und halten die Seite vom Scrollen ab) …
  expect(fired(screen.getByText("Text"), " ")).toEqual({ fired: true, defaultAllowed: false });
  expect(fired(screen.getByText("Text"), "Enter")).toEqual({ fired: true, defaultAllowed: false });
  // … auf Schaltflächen löst Enter aus (nativ), Leertaste ebenso, ohne dass ein Kürzel dazwischenfährt.
  const button = screen.getByRole("button", { name: "Button" });
  expect(fired(button, "Enter")).toEqual({ fired: false, defaultAllowed: true });
  expect(fired(button, " ")).toEqual({ fired: false, defaultAllowed: true });
  // Ein Link löst nur Enter aus; die Leertaste bleibt ein Kürzel.
  const link = screen.getByRole("link", { name: "Go somewhere" });
  expect(fired(link, "Enter")).toEqual({ fired: false, defaultAllowed: true });
  expect(fired(link, " ")).toEqual({ fired: true, defaultAllowed: false });
  // Kästchen und Auswahlknöpfe schaltet die Leertaste; Enter bewirkt dort nichts und bleibt Kürzel.
  for (const name of ["Box", "Radio", "Custom box"]) {
    const control = screen.getByLabelText(name);
    expect(fired(control, " "), name).toEqual({ fired: false, defaultAllowed: true });
    expect(fired(control, "Enter"), name).toEqual({ fired: true, defaultAllowed: false });
  }
  expect(fired(screen.getByText("Summary"), " ")).toEqual({ fired: false, defaultAllowed: true });
  // Pfeile und Buchstaben behalten ihr Kürzel auch auf Schaltflächen.
  expect(fired(button, "ArrowRight")).toEqual({ fired: true, defaultAllowed: false });
  expect(fired(button, "x")).toEqual({ fired: true, defaultAllowed: false });
});

test("auf dem Player des Browsers gehören Leertaste, Enter und Pfeile ihm; Buchstaben bleiben Kürzel", () => {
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
        {/* biome-ignore lint/a11y/useMediaCaption: nur ein Ziel für Tasten */}
        <audio controls aria-label="Player" />
        {/* biome-ignore lint/a11y/useMediaCaption: nur ein Ziel für Tasten */}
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
  // Ohne `controls` (der unsichtbare Player eines Abspielknopfs) bedient der Browser nichts.
  press(document.querySelector("audio:not([controls])") as HTMLElement, { key: "ArrowRight" });
  expect(onKey).toHaveBeenLastCalledWith("ArrowRight");
});

test("die Übersicht nennt Leertaste, Enter, Esc und Pfeile mit ihrem Namen statt eines leeren Feldes", () => {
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

test("ein Kürzel der Bühne steht in der Hilfe, wird aber nicht verteilt und verdeckt das gleiche der Seite nicht", () => {
  const onPage = vi.fn();
  function Both() {
    // Wie im Kandidaten-Set: `p` ist dort „Auswahl übernehmen“, im Bild zugleich „Punkt setzen“, das die Bühne selbst behandelt.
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
  // Die Taste geht an das Kürzel der Seite; das der Bühne tut nichts.
  press(document.body, { key: "p" });
  expect(onPage).toHaveBeenCalledOnce();

  press(document.body, { key: "?", shiftKey: true });
  const help = within(screen.getByRole("dialog"));
  expect(help.getAllByText("p")).toHaveLength(2);
  expect(help.getByText(/In the image view: place a point/)).toBeTruthy();
  expect(help.getByText("Save")).toBeTruthy();
});

test("nur Kürzel einer Bühne genügen für die Hilfe, lösen aber nichts aus", () => {
  function OnlyStage() {
    useShortcuts([{ key: "p", description: "viewer.image.pins.shortcut", stage: true }]);
    return <main />;
  }
  render(
    <ShortcutsProvider>
      <OnlyStage />
    </ShortcutsProvider>,
  );
  expect(press(document.body, { key: "p" })).toBe(true); // nicht behandelt: die Taste bleibt, wo sie ist
  press(document.body, { key: "?", shiftKey: true });
  expect(within(screen.getByRole("dialog")).getByText("p")).toBeTruthy();
});
