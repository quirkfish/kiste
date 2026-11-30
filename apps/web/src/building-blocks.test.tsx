// Die Bausteine aus ADR 0029 (#391): Kiste, Anhänger, Urteilstaste, Umschalter, Popover und die Button-Variante `crate`.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Crate } from "@/components/crate";
import { Button } from "@/components/ui/button";
import { HANG_TAG_TONES, HangTag } from "@/components/ui/hang-tag";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { VerdictKey } from "@/components/ui/verdict-key";
import { cn } from "@/lib/utils";

afterEach(cleanup);

/** Kein Baustein setzt ein `style`-Attribut ins HTML (ADR 0007, CSP `style-src 'self'`). */
function expectNoStyleAttribute(container: Element) {
  expect(container.querySelectorAll("[style]")).toHaveLength(0);
}

test("Kiste: Projektfarbe über `data-crate`, für Screenreader ausgeblendet", () => {
  const { container } = render(<Crate color="teal" size="lg" />);
  const crate = container.querySelector("[data-slot=crate]");
  expect(crate).toHaveProperty("dataset.crate", "teal");
  expect(crate?.getAttribute("data-size")).toBe("lg");
  expect(crate?.getAttribute("aria-hidden")).toBe("true");
  expect(crate?.className).toContain("bg-crate");
  expectNoStyleAttribute(container);
});

test("Kiste: ohne oder mit unbekanntem Schlüssel neutral, auch in einem farbigen Projekt", () => {
  const { container } = render(
    <div data-crate="amber">
      <Crate />
      <Crate color={null} />
      <Crate color="pink" size="xs" />
    </div>,
  );
  const crates = container.querySelectorAll("[data-slot=crate]");
  expect(crates).toHaveLength(3);
  for (const crate of crates) {
    expect(crate.hasAttribute("data-crate")).toBe(false);
    // Die neutrale Fläche liest nicht `--crate`, erbt die Farbe des Projekts also nicht.
    expect(crate.className).not.toContain("bg-crate");
    expect(crate.getAttribute("data-size")).toMatch(/^(md|xs)$/);
  }
  expect(screen.queryByRole("img")).toBeNull();
});

test("Anhänger: trägt seinen Text in jedem Ton", () => {
  const { container } = render(
    <div>
      {HANG_TAG_TONES.map((tone) => (
        <HangTag key={tone} tone={tone}>
          {`Zustand ${tone}`}
        </HangTag>
      ))}
    </div>,
  );
  for (const tone of HANG_TAG_TONES) {
    const tag = screen.getByText(`Zustand ${tone}`);
    expect(tag.dataset.tone).toBe(tone);
    expect(tag.dataset.slot).toBe("hang-tag");
  }
  expect(screen.getByText("Zustand new").className).toContain("bg-state-new");
  expect(screen.getByText("Zustand neutral").className).toContain("bg-secondary");
  expectNoStyleAttribute(container);
});

test("Urteilstaste: Rolle und Name ohne Kürzel, Ton je Urteil, Klick", () => {
  const onClick = vi.fn();
  const { container } = render(
    <>
      <VerdictKey verdict="pass" shortcut="↵" onClick={onClick}>
        Passt
      </VerdictKey>
      <VerdictKey verdict="none" shortcut="X" size="sm">
        Keiner passt
      </VerdictKey>
      <VerdictKey verdict="comment" shortcut="C">
        Kommentieren
      </VerdictKey>
      <VerdictKey verdict="other" shortcut="1–9">
        #14 nehmen
      </VerdictKey>
    </>,
  );
  const pass = screen.getByRole("button", { name: "Passt" });
  expect(pass.getAttribute("type")).toBe("button");
  expect(pass.dataset.verdict).toBe("pass");
  expect(pass.className).toContain("bg-verdict-pass");
  expect(pass.className).toContain("press");
  // Die Kante in der Farbe der Taste, nicht in der des Buttons darunter.
  expect(pass.className).toContain(
    "[--tw-shadow-color:color-mix(in_oklab,var(--verdict-pass)_55%,black)]",
  );
  expect(pass.className).not.toContain("var(--primary)");
  expect(pass.querySelector("kbd")?.textContent).toBe("↵");
  fireEvent.click(pass);
  expect(onClick).toHaveBeenCalledOnce();

  const none = screen.getByRole("button", { name: "Keiner passt" });
  expect(none.dataset.size).toBe("sm");
  expect(none.className).toContain("text-destructive");
  // Unter dem Zeiger bleibt der Ton (die Variante `outline` setzte sonst `hover:text-foreground`).
  expect(none.className).toContain("hover:text-destructive");
  expect(none.className).not.toContain("hover:text-foreground");
  // Das Kürzel sagt `aria-keyshortcuts` an, auch ohne sichtbares `kbd`.
  expect(none.getAttribute("aria-keyshortcuts")).toBe("x");
  expect(pass.getAttribute("aria-keyshortcuts")).toBe("Enter");
  expect(screen.getByRole("button", { name: "#14 nehmen" }).hasAttribute("aria-keyshortcuts")).toBe(
    false,
  );
  // Auch die kleine Taste ist unter `lg` 44 px groß.
  expect(none.className).toContain("max-lg:min-h-11");
  const comment = screen.getByRole("button", { name: "Kommentieren" });
  expect(comment.className).toContain("text-state-attn-fg");
  expect(comment.className).toContain("hover:text-state-attn-fg");
  expect(comment.getAttribute("aria-keyshortcuts")).toBe("c");
  expect(screen.getByRole("button", { name: "#14 nehmen" })).toBeTruthy();
  expectNoStyleAttribute(container);
});

test("Button-Variante `crate`: Fläche und Schrift aus der Projektfarbe", () => {
  render(
    <div data-crate="violet">
      <Button variant="crate">Durchgang starten</Button>
    </div>,
  );
  const button = screen.getByRole("button", { name: "Durchgang starten" });
  expect(button.dataset.variant).toBe("crate");
  expect(button.className).toContain("bg-[var(--crate,var(--primary))]");
  expect(button.className).toContain("text-[var(--crate-ink,var(--primary-foreground))]");
});

test("Button: Kante, Nachgeben, voller Fokusring und 44 px unter `lg` für jede Größe", () => {
  const sizes = ["default", "xs", "sm", "lg", "icon", "icon-xs", "icon-sm", "icon-lg"] as const;
  render(
    <div>
      {sizes.map((size) => (
        <Button key={size} size={size} aria-label={size} />
      ))}
    </div>,
  );
  for (const size of sizes) {
    const classes = screen.getByRole("button", { name: size }).className.split(" ");
    expect(classes).toEqual(
      expect.arrayContaining([
        "max-lg:min-h-11",
        "max-lg:min-w-11",
        "press",
        "shadow-edge",
        "focus-visible:ring-ring",
      ]),
    );
  }
});

/** Ein Umschalter mit Zustand, wie ihn eine Seite benutzt. */
function Switcher({ onChange }: { onChange?: (value: string) => void }) {
  const [value, setValue] = useState("audio");
  return (
    <SegmentedControl
      label="Typ"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      options={[
        { value: "all", label: "Alle" },
        { value: "audio", label: "Audio" },
        { value: "video", label: "Video", disabled: true },
        { value: "image", label: "Bilder" },
      ]}
    />
  );
}

test("Umschalter: Radiogruppe mit Namen, Einträge mit `aria-checked`, Klick wählt", () => {
  const onChange = vi.fn();
  const { container } = render(<Switcher onChange={onChange} />);
  expect(screen.getByRole("radiogroup", { name: "Typ" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Audio" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("radio", { name: "Alle" }).getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("radio", { name: "Video" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("radio", { name: "Bilder" }));
  expect(onChange).toHaveBeenLastCalledWith("image");
  expect(screen.getByRole("radio", { name: "Bilder" }).getAttribute("aria-checked")).toBe("true");
  for (const button of screen.getAllByRole("radio")) {
    expect(button.className).toContain("max-lg:min-h-11");
    // Der Radius der Taste (15), nicht der kleinen Taste, obwohl der Eintrag `size="sm"` hat (`cn` führt zusammen).
    expect(button.className.split(" ")).toContain("rounded-button");
    expect(button.className.split(" ")).not.toContain("rounded-button-sm");
  }
  expectNoStyleAttribute(container);
});

test("Umschalter: Tastatur wie eine Radiogruppe", () => {
  const onChange = vi.fn();
  render(<Switcher onChange={onChange} />);
  const button = (name: string) => screen.getByRole("radio", { name });
  // Nur die gewählte Schaltfläche liegt in der Tab-Reihenfolge.
  expect(
    screen.getAllByRole("radio").map((b) => [b.textContent, b.getAttribute("tabindex")]),
  ).toEqual([
    ["Alle", "-1"],
    ["Audio", "0"],
    ["Video", "-1"],
    ["Bilder", "-1"],
  ]);
  act(() => button("Audio").focus());

  // Rechts überspringt die gesperrte Schaltfläche und wählt die nächste freie.
  const right = fireEvent.keyDown(button("Audio"), { key: "ArrowRight" });
  expect(right).toBe(false); // `preventDefault`: Die Kürzel der Seite (← →) bekommen die Taste nicht.
  expect(onChange).toHaveBeenLastCalledWith("image");
  expect(document.activeElement).toBe(button("Bilder"));
  expect(button("Bilder").getAttribute("tabindex")).toBe("0");

  // Am Ende geht es vorne weiter; Pos1 und Ende springen.
  fireEvent.keyDown(button("Bilder"), { key: "ArrowDown" });
  expect(onChange).toHaveBeenLastCalledWith("all");
  expect(document.activeElement).toBe(button("Alle"));
  fireEvent.keyDown(button("Alle"), { key: "ArrowLeft" });
  expect(onChange).toHaveBeenLastCalledWith("image");
  fireEvent.keyDown(button("Bilder"), { key: "Home" });
  expect(onChange).toHaveBeenLastCalledWith("all");
  fireEvent.keyDown(button("Alle"), { key: "End" });
  expect(onChange).toHaveBeenLastCalledWith("image");
  expect(document.activeElement).toBe(button("Bilder"));

  // Andere Tasten und Pfeile mit Modifikator gehören nicht dem Umschalter.
  onChange.mockClear();
  expect(fireEvent.keyDown(button("Bilder"), { key: "a" })).toBe(true);
  expect(fireEvent.keyDown(button("Bilder"), { key: "ArrowLeft", altKey: true })).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
});

test("Popover: öffnet mit Fokus im Panel, schließt mit Esc und gibt den Fokus zurück", async () => {
  render(
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline">Filter</Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Filter der Bibliothek">
        <input aria-label="Tag" />
      </PopoverContent>
    </Popover>,
  );
  const trigger = screen.getByRole("button", { name: "Filter" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await act(async () => fireEvent.click(trigger));
  const panel = await screen.findByRole("dialog", { name: "Filter der Bibliothek" });
  expect(panel.dataset.slot).toBe("popover-content");
  expect(panel.className).toContain("rounded-panel");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(panel.contains(document.activeElement)).toBe(true);

  await act(async () => fireEvent.keyDown(document.activeElement ?? panel, { key: "Escape" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  // Radix gibt den Fokus nach dem Abbau zurück (FocusScope, einen Takt später).
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("`cn` kennt die Formen und die Kante aus `index.css`", () => {
  // Die spätere Klasse ersetzt die frühere, wie bei den Formen von Tailwind selbst.
  expect(cn("rounded-button", "rounded-button-sm")).toBe("rounded-button-sm");
  expect(cn("h-8 rounded-button-sm", "rounded-button")).toBe("h-8 rounded-button");
  expect(cn("rounded-lg", "rounded-panel")).toBe("rounded-panel");
  for (const shape of ["tile", "row", "field", "pill"]) {
    expect(cn("rounded-button", `rounded-${shape}`)).toBe(`rounded-${shape}`);
  }
  // `shadow-edge` ist ein Schatten, keine Schattenfarbe: Eine Farbe daneben streicht ihn nicht.
  expect(cn("shadow-edge", "shadow-red-500")).toBe("shadow-edge shadow-red-500");
  expect(cn("shadow-edge", "shadow-none")).toBe("shadow-none");
});
