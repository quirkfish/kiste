// Der Bestandsstreifen und seine Legende (ADR 0029, #393) als Bausteine: Start und Projektseite (#395) benutzen sie.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import "./i18n";
import { InventoryLegend, InventoryStrip } from "@/components/start/inventory-strip";
import type { StateCounts } from "@/lib/inventory";

afterEach(cleanup);

const ZERO: StateCounts = { waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 };
const tones = (container: Element) =>
  [...(container.querySelector("[data-slot=inventory-strip]")?.children ?? [])].map((cell) =>
    cell.getAttribute("data-tone"),
  );

test("Streifen: eine Zelle je Asset in der Rangfolge der Zustände, ausgeblendet für Screenreader, ohne `style`", () => {
  const { container } = render(
    <div data-crate="teal">
      <InventoryStrip
        counts={{ ...ZERO, never: 1, waiting: 1, new: 2, in_game: 1, needed: 1, left_game: 1 }}
        synced
      />
    </div>,
  );
  const strip = container.querySelector("[data-slot=inventory-strip]");
  expect(strip?.getAttribute("aria-hidden")).toBe("true");
  expect(tones(container)).toEqual(["attn", "new", "new", "game", "need", "left", "never"]);
  // Der Rand nimmt die Projektfarbe des Vorfahren (`--crate`).
  expect(strip?.className).toContain("border-[var(--crate,var(--border))]");
  expect(container.querySelectorAll("[style]")).toHaveLength(0);
});

test("Streifen: ohne Abgleich ist das Spiel Bestand; ab 400 Assets bleibt es bei 400 Zellen, auch bei 10 000", () => {
  const { container, rerender } = render(
    <InventoryStrip counts={{ ...ZERO, new: 2, in_game: 1, never: 2 }} synced={false} />,
  );
  expect(tones(container)).toEqual(["new", "new", "stock", "stock", "stock"]);

  rerender(<InventoryStrip counts={{ ...ZERO, waiting: 3, new: 2497, never: 7500 }} synced />);
  const cells = tones(container);
  expect(cells).toHaveLength(400);
  expect(cells.filter((tone) => tone === "attn")).toHaveLength(1);
  expect(cells.filter((tone) => tone === "new")).toHaveLength(100);
  expect(container.querySelector("[data-slot=inventory-strip]")?.getAttribute("data-cells")).toBe(
    "400",
  );
});

test("Legende: nur Zustände mit Zahl; ohne Abgleich „Bestand“ und „no game sync“, mit Abgleich die Zustände des Spiels", () => {
  const counts = { ...ZERO, new: 280, never: 12 };
  const { rerender } = render(<InventoryLegend counts={counts} synced={false} />);
  expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "280 New",
    "12 Inventory",
    "no game sync",
  ]);
  rerender(<InventoryLegend counts={counts} synced />);
  expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "280 New",
    "12 Never in game",
  ]);
  rerender(<InventoryLegend counts={ZERO} synced={false} />);
  expect(screen.queryAllByRole("listitem")).toEqual([]);
});
