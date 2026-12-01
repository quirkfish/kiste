// The building blocks from ADR 0029: crate, hang tag, verdict key, segmented control, popover and the button variant `crate`.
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

/** No building block puts a `style` attribute into the HTML (ADR 0007, CSP `style-src 'self'`). */
function expectNoStyleAttribute(container: Element) {
  expect(container.querySelectorAll("[style]")).toHaveLength(0);
}

test("crate: project color via `data-crate`, hidden from screen readers", () => {
  const { container } = render(<Crate color="teal" size="lg" />);
  const crate = container.querySelector("[data-slot=crate]");
  expect(crate).toHaveProperty("dataset.crate", "teal");
  expect(crate?.getAttribute("data-size")).toBe("lg");
  expect(crate?.getAttribute("aria-hidden")).toBe("true");
  expect(crate?.className).toContain("bg-crate");
  expectNoStyleAttribute(container);
});

test("crate: neutral without a key or with an unknown one, even in a colored project", () => {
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
    // The neutral surface does not read `--crate`, so it does not inherit the project's color.
    expect(crate.className).not.toContain("bg-crate");
    expect(crate.getAttribute("data-size")).toMatch(/^(md|xs)$/);
  }
  expect(screen.queryByRole("img")).toBeNull();
});

test("hang tag: carries its text in every tone", () => {
  const { container } = render(
    <div>
      {HANG_TAG_TONES.map((tone) => (
        <HangTag key={tone} tone={tone}>
          {`State ${tone}`}
        </HangTag>
      ))}
    </div>,
  );
  for (const tone of HANG_TAG_TONES) {
    const tag = screen.getByText(`State ${tone}`);
    expect(tag.dataset.tone).toBe(tone);
    expect(tag.dataset.slot).toBe("hang-tag");
  }
  expect(screen.getByText("State new").className).toContain("bg-state-new");
  expect(screen.getByText("State neutral").className).toContain("bg-secondary");
  expectNoStyleAttribute(container);
});

test("verdict key: role and name without the shortcut, tone per verdict, click", () => {
  const onClick = vi.fn();
  const { container } = render(
    <>
      <VerdictKey verdict="pass" shortcut="↵" onClick={onClick}>
        Fits
      </VerdictKey>
      <VerdictKey verdict="none" shortcut="X" size="sm">
        None fits
      </VerdictKey>
      <VerdictKey verdict="comment" shortcut="C">
        Comment
      </VerdictKey>
      <VerdictKey verdict="other" shortcut="1–9">
        Take #14
      </VerdictKey>
    </>,
  );
  const pass = screen.getByRole("button", { name: "Fits" });
  expect(pass.getAttribute("type")).toBe("button");
  expect(pass.dataset.verdict).toBe("pass");
  expect(pass.className).toContain("bg-verdict-pass");
  expect(pass.className).toContain("press");
  // The edge in the key's color, not in that of the button underneath.
  expect(pass.className).toContain(
    "[--tw-shadow-color:color-mix(in_oklab,var(--verdict-pass)_55%,black)]",
  );
  expect(pass.className).not.toContain("var(--primary)");
  expect(pass.querySelector("kbd")?.textContent).toBe("↵");
  fireEvent.click(pass);
  expect(onClick).toHaveBeenCalledOnce();

  const none = screen.getByRole("button", { name: "None fits" });
  expect(none.dataset.size).toBe("sm");
  expect(none.className).toContain("text-destructive");
  // The tone stays under the pointer (the `outline` variant would otherwise set `hover:text-foreground`).
  expect(none.className).toContain("hover:text-destructive");
  expect(none.className).not.toContain("hover:text-foreground");
  // `aria-keyshortcuts` announces the shortcut, even without a visible `kbd`.
  expect(none.getAttribute("aria-keyshortcuts")).toBe("x");
  expect(pass.getAttribute("aria-keyshortcuts")).toBe("Enter");
  expect(screen.getByRole("button", { name: "Take #14" }).hasAttribute("aria-keyshortcuts")).toBe(
    false,
  );
  // The small key is 44 px below `lg` too.
  expect(none.className).toContain("max-lg:min-h-11");
  const comment = screen.getByRole("button", { name: "Comment" });
  expect(comment.className).toContain("text-state-attn-fg");
  expect(comment.className).toContain("hover:text-state-attn-fg");
  expect(comment.getAttribute("aria-keyshortcuts")).toBe("c");
  expect(screen.getByRole("button", { name: "Take #14" })).toBeTruthy();
  expectNoStyleAttribute(container);
});

test("button variant `crate`: surface and text from the project color", () => {
  render(
    <div data-crate="violet">
      <Button variant="crate">Start pass</Button>
    </div>,
  );
  const button = screen.getByRole("button", { name: "Start pass" });
  expect(button.dataset.variant).toBe("crate");
  expect(button.className).toContain("bg-[var(--crate,var(--primary))]");
  expect(button.className).toContain("text-[var(--crate-ink,var(--primary-foreground))]");
});

test("button: edge, press, full focus ring and 44 px below `lg` for every size", () => {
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

/** A segmented control with state, as a page uses it. */
function Switcher({ onChange }: { onChange?: (value: string) => void }) {
  const [value, setValue] = useState("audio");
  return (
    <SegmentedControl
      label="Type"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      options={[
        { value: "all", label: "All" },
        { value: "audio", label: "Audio" },
        { value: "video", label: "Video", disabled: true },
        { value: "image", label: "Images" },
      ]}
    />
  );
}

test("segmented control: radio group with a name, items with `aria-checked`, click selects", () => {
  const onChange = vi.fn();
  const { container } = render(<Switcher onChange={onChange} />);
  expect(screen.getByRole("radiogroup", { name: "Type" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Audio" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("radio", { name: "All" }).getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("radio", { name: "Video" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("radio", { name: "Images" }));
  expect(onChange).toHaveBeenLastCalledWith("image");
  expect(screen.getByRole("radio", { name: "Images" }).getAttribute("aria-checked")).toBe("true");
  for (const button of screen.getAllByRole("radio")) {
    expect(button.className).toContain("max-lg:min-h-11");
    // The key's radius (15), not the small key's, although the item has `size="sm"` (`cn` merges them).
    expect(button.className.split(" ")).toContain("rounded-button");
    expect(button.className.split(" ")).not.toContain("rounded-button-sm");
  }
  expectNoStyleAttribute(container);
});

test("segmented control: keyboard like a radio group", () => {
  const onChange = vi.fn();
  render(<Switcher onChange={onChange} />);
  const button = (name: string) => screen.getByRole("radio", { name });
  // Only the selected button is in the tab order.
  expect(
    screen.getAllByRole("radio").map((b) => [b.textContent, b.getAttribute("tabindex")]),
  ).toEqual([
    ["All", "-1"],
    ["Audio", "0"],
    ["Video", "-1"],
    ["Images", "-1"],
  ]);
  act(() => button("Audio").focus());

  // Right skips the disabled button and selects the next enabled one.
  const right = fireEvent.keyDown(button("Audio"), { key: "ArrowRight" });
  expect(right).toBe(false); // `preventDefault`: the page's shortcuts (← →) do not get the key.
  expect(onChange).toHaveBeenLastCalledWith("image");
  expect(document.activeElement).toBe(button("Images"));
  expect(button("Images").getAttribute("tabindex")).toBe("0");

  // At the end it wraps to the start; Home and End jump.
  fireEvent.keyDown(button("Images"), { key: "ArrowDown" });
  expect(onChange).toHaveBeenLastCalledWith("all");
  expect(document.activeElement).toBe(button("All"));
  fireEvent.keyDown(button("All"), { key: "ArrowLeft" });
  expect(onChange).toHaveBeenLastCalledWith("image");
  fireEvent.keyDown(button("Images"), { key: "Home" });
  expect(onChange).toHaveBeenLastCalledWith("all");
  fireEvent.keyDown(button("All"), { key: "End" });
  expect(onChange).toHaveBeenLastCalledWith("image");
  expect(document.activeElement).toBe(button("Images"));

  // Other keys and arrows with a modifier do not belong to the segmented control.
  onChange.mockClear();
  expect(fireEvent.keyDown(button("Images"), { key: "a" })).toBe(true);
  expect(fireEvent.keyDown(button("Images"), { key: "ArrowLeft", altKey: true })).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
});

test("popover: opens with focus in the panel, closes with Esc and returns the focus", async () => {
  render(
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline">Filter</Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Library filter">
        <input aria-label="Tag" />
      </PopoverContent>
    </Popover>,
  );
  const trigger = screen.getByRole("button", { name: "Filter" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await act(async () => fireEvent.click(trigger));
  const panel = await screen.findByRole("dialog", { name: "Library filter" });
  expect(panel.dataset.slot).toBe("popover-content");
  expect(panel.className).toContain("rounded-panel");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(panel.contains(document.activeElement)).toBe(true);

  await act(async () => fireEvent.keyDown(document.activeElement ?? panel, { key: "Escape" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  // Radix returns the focus after unmounting (FocusScope, one tick later).
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("`cn` knows the shapes and the edge from `index.css`", () => {
  // The later class replaces the earlier one, as with Tailwind's own shapes.
  expect(cn("rounded-button", "rounded-button-sm")).toBe("rounded-button-sm");
  expect(cn("h-8 rounded-button-sm", "rounded-button")).toBe("h-8 rounded-button");
  expect(cn("rounded-lg", "rounded-panel")).toBe("rounded-panel");
  for (const shape of ["tile", "row", "field", "pill"]) {
    expect(cn("rounded-button", `rounded-${shape}`)).toBe(`rounded-${shape}`);
  }
  // `shadow-edge` is a shadow, not a shadow color: a color next to it does not remove it.
  expect(cn("shadow-edge", "shadow-red-500")).toBe("shadow-edge shadow-red-500");
  expect(cn("shadow-edge", "shadow-none")).toBe("shadow-none");
});
