// Farb-Tokens aus `index.css` (ADR 0012): Die Werte der ADR stimmen, und jede Textfarbe ist auf jeder Fläche lesbar,
// hell wie dunkel. Gelesen wird die CSS-Datei selbst, damit der Test nicht eine zweite Kopie der Werte pflegt.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(join(import.meta.dirname, "index.css"), "utf8");

/** Die Variablen eines Blocks (`:root`, `.dark`) als Name ohne `--` → Wert. */
function variables(selector: ":root" | ".dark") {
  const pattern = new RegExp(`^${selector.replace(".", "\\.")}\\s*{([^}]*)}`, "m");
  const body = pattern.exec(css)?.[1] ?? "";
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]?.trim()]),
  ) as Record<string, string>;
}

const light = variables(":root");
// `.dark` überschreibt nur, was sich ändert; alles andere gilt wie hell.
const dark = { ...light, ...variables(".dark") };
const THEMES = [
  ["hell", light],
  ["dunkel", dark],
] as const;

type Rgb = [number, number, number];

function rgb(theme: Record<string, string>, name: string): Rgb {
  const value = theme[name];
  if (!value || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`--${name} ist kein Hex-Wert`);
  return [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16)) as Rgb;
}

/** Relative Leuchtdichte nach WCAG 2. */
function luminance([r, g, b]: Rgb) {
  const [lr = 0, lg = 0, lb = 0] = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a: Rgb, b: Rgb) {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** Text braucht 4,5:1; ab 24 px (große Schrift) genügen 3:1. */
const required = (px: number) => (px >= 24 ? 3 : 4.5);

/** `alpha` Anteil von `top` über `bottom`, wie `bg-destructive/10` auf einer Karte. */
const mix = (top: Rgb, bottom: Rgb, alpha: number) =>
  top.map((c, i) => Math.round(c * alpha + (bottom[i] ?? 0) * (1 - alpha))) as Rgb;

/** Jede Textfarbe auf jeder Fläche, auf der sie vorkommen darf. */
const TEXTS = ["foreground", "muted-foreground", "signal", "destructive"];
const SURFACES = ["background", "card", "popover", "muted", "sidebar"];
/** Flächen mit eigener Textfarbe `<name>-foreground`. */
const PAIRED = [
  "card",
  "popover",
  "primary",
  "secondary",
  "accent",
  "signal",
  "sidebar",
  "sidebar-primary",
  "sidebar-accent",
];
const STATUSES = ["draft", "review", "approved", "rejected"];

/** Alle Paare (Text, Grund, Schriftgröße in px) eines Themes; Größe 16 steht für Fließtext. */
function pairs(theme: Record<string, string>) {
  const named = (fg: string, bg: string, px = 16) => ({
    label: `${fg} auf ${bg}`,
    fg: rgb(theme, fg),
    bg: rgb(theme, bg),
    px,
  });
  const destructive = rgb(theme, "destructive");
  const card = rgb(theme, "card");
  return [
    ...TEXTS.flatMap((fg) => SURFACES.map((bg) => named(fg, bg))),
    ...PAIRED.map((name) => named(`${name}-foreground`, name)),
    ...STATUSES.map((status) => named(`status-${status}-fg`, `status-${status}`)),
    // Der Fokusring ist kein Text, braucht aber ebenfalls 3:1 (WCAG 1.4.11).
    named("ring", "background", 24),
    named("ring", "card", 24),
    // Schaltfläche „destructive“: Text in der eigenen Farbe auf deren Tönung (10 % hell, 20 % dunkel).
    ...[0.1, 0.2].map((alpha) => ({
      label: `destructive auf destructive/${alpha * 100} über card`,
      fg: destructive,
      bg: mix(destructive, card, alpha),
      px: 16,
    })),
  ];
}

test("die Berechnung stimmt mit den Beispielen der WCAG überein", () => {
  expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
  // #767676 auf Weiß ist die bekannte Grenze von 4,5:1.
  expect(contrast([0x76, 0x76, 0x76], [255, 255, 255])).toBeCloseTo(4.54, 2);
  expect(required(23.9)).toBe(4.5);
  expect(required(24)).toBe(3);
});

for (const [name, theme] of THEMES) {
  test(`Kontrast ${name}: jede Textfarbe ist auf jeder Fläche lesbar`, () => {
    const failures = pairs(theme)
      .map((p) => ({ ...p, ratio: contrast(p.fg, p.bg), min: required(p.px) }))
      .filter((p) => p.ratio < p.min)
      .map((p) => `${p.label}: ${p.ratio.toFixed(2)}:1 statt ${p.min}:1`);
    expect(failures).toEqual([]);
  });
}

// ADR 0012: „die Werte dort sind verbindlich“.
const ADR_LIGHT = {
  background: "#ECEEF2",
  card: "#FFFFFF",
  popover: "#FFFFFF",
  border: "#E2E5EA",
  foreground: "#12151C",
  "muted-foreground": "#5B6372",
  primary: "#12151C",
  ring: "#2A4BEF",
  signal: "#2A4BEF",
  "status-draft": "#EEF0F4",
  "status-draft-fg": "#3A4252",
  "status-review": "#FFF1CC",
  "status-review-fg": "#7A4F00",
  "status-approved": "#DDF3E6",
  "status-approved-fg": "#0E6B40",
  "status-rejected": "#FDE3E0",
  "status-rejected-fg": "#A3281C",
};
// Dunkel: Palette des Konzepts B (Grund, Fläche, Linie, Text, gedämpft) mit dem Signal aus Konzept A.
const ADR_DARK = {
  background: "#121214",
  card: "#1A1A1D",
  border: "#2E2E33",
  foreground: "#EDEDF0",
  "muted-foreground": "#A3A3AD",
  signal: "#8FA2FF",
};

test("hell: die Werte der ADR 0012", () => {
  const actual = Object.fromEntries(
    Object.keys(ADR_LIGHT).map((k) => [k, light[k]?.toUpperCase()]),
  );
  expect(actual).toEqual(ADR_LIGHT);
});

test("dunkel: die Werte aus Konzept B und das Signal aus der Aufgabe", () => {
  const actual = Object.fromEntries(Object.keys(ADR_DARK).map((k) => [k, dark[k]?.toUpperCase()]));
  expect(actual).toEqual(ADR_DARK);
});

test("Radien: Panels 12, Schaltflächen 8", () => {
  expect(light["radius-panel"]).toBe("12px");
  expect(light["radius-button"]).toBe("8px");
});
