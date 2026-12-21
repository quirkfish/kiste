// Color tokens and shapes from `index.css` (ADR 0029): the ADR's values match, and every text color is readable on every
// surface, light and dark, on the stage and on every project color. The test reads the CSS file itself so that it does
// not keep a second copy of the values.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { PROJECT_COLORS } from "@kiste/core";
import { expect, test } from "vitest";

const css = readFileSync(join(import.meta.dirname, "index.css"), "utf8");

/** The variables of a rule body as name without `--` → value. */
function declarations(body: string) {
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]?.trim()]),
  ) as Record<string, string>;
}

/** The variables of a block (`:root`, `.dark`, `.stage`). */
function variables(selector: ":root" | ".dark" | ".stage") {
  const pattern = new RegExp(`^${selector.replace(".", "\\.")}\\s*{([^}]*)}`, "m");
  return declarations(pattern.exec(css)?.[1] ?? "");
}

/** The rules `[data-crate="<key>"] { … }` as key → variables, in file order. */
function crates() {
  return [...css.matchAll(/^\[data-crate="([^"]+)"\]\s*{([^}]*)}/gm)].map(
    (m) => [m[1] ?? "", declarations(m[2] ?? "")] as const,
  );
}

const light = variables(":root");
// `.dark` only overrides what changes; everything else (such as the stage) is as in light.
const dark = { ...light, ...variables(".dark") };

/**
 * What applies in the stage subtree (`.stage`, building block `Stage`) under a theme: its values, overlaid with the
 * stage's. A value `var(--stage-…)` resolves to what the theme has at the stage.
 */
function onStage(theme: Record<string, string>) {
  const own = Object.fromEntries(
    Object.entries(variables(".stage")).map(([name, value]) => {
      const reference = /^var\(--([\w-]+)\)$/.exec(value)?.[1];
      return [name, reference ? (theme[reference] ?? value) : value];
    }),
  );
  return { ...theme, ...own };
}

/**
 * The tints of "destructive" (rest, hover, focus) from the building blocks' own classes, so that the test cannot drift
 * from them: `bg-destructive/10` applies in light (and in dark where nothing overrides it), `dark:…/20` only in dark.
 */
function destructiveTints() {
  const sources = ["components/ui/button.tsx", "components/ui/dropdown-menu.tsx"].map((file) =>
    readFileSync(join(import.meta.dirname, file), "utf8"),
  );
  const tints = { light: new Set<number>(), dark: new Set<number>() };
  for (const m of sources.join(" ").matchAll(/(\S*?)bg-destructive\/(\d+)\b/g)) {
    const alpha = Number(m[2]) / 100;
    if (!m[1]?.includes("dark:")) tints.light.add(alpha);
    tints.dark.add(alpha);
  }
  const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b);
  return { light: sorted(tints.light), dark: sorted(tints.dark) };
}
const TINTS = destructiveTints();

/** Name, values and the tints of "destructive" that can occur in this theme. */
const THEMES = [
  ["light", light, TINTS.light],
  ["dark", dark, TINTS.dark],
] as const;

type Rgb = [number, number, number];

function rgb(theme: Record<string, string>, name: string): Rgb {
  const value = theme[name];
  if (!value || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`--${name} is not a hex value`);
  return [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16)) as Rgb;
}

/** Relative luminance per WCAG 2. */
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

/** Text needs 4.5:1; from 24 px (large text) 3:1 is enough. */
const required = (px: number) => (px >= 24 ? 3 : 4.5);

/** `alpha` share of `top` over `bottom`, like `bg-destructive/10` on a card. */
const mix = (top: Rgb, bottom: Rgb, alpha: number) =>
  top.map((c, i) => Math.round(c * alpha + (bottom[i] ?? 0) * (1 - alpha))) as Rgb;

/** Every text color on every surface it may appear on; `muted` is the work surface. */
const TEXTS = ["foreground", "muted-foreground", "signal", "destructive"];
const SURFACES = ["background", "card", "popover", "muted", "sidebar", "secondary", "accent"];
/** Surfaces with their own text color `<name>-foreground`. */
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
  "verdict-pass",
];
const STATUSES = ["draft", "review", "approved", "rejected"];
/** Cast states (ADR 0029): text `state-<name>-fg` on surface `state-<name>`. */
const STATES = ["attn", "new", "game", "need", "left", "never", "stock"];
/** Focus ring, surfaces: not text, but 3:1 (WCAG 1.4.11); size 24 stands for that. */
const RING = 24;

/** All pairs (text, background, font size in px) of a theme; size 16 stands for body text. */
function pairs(theme: Record<string, string>, tints: readonly number[]) {
  const named = (fg: string, bg: string, px = 16) => ({
    label: `${fg} on ${bg}`,
    fg: rgb(theme, fg),
    bg: rgb(theme, bg),
    px,
  });
  const destructive = rgb(theme, "destructive");
  return [
    ...TEXTS.flatMap((fg) => SURFACES.map((bg) => named(fg, bg))),
    ...PAIRED.map((name) => named(`${name}-foreground`, name)),
    ...STATUSES.map((status) => named(`status-${status}-fg`, `status-${status}`)),
    ...STATES.map((state) => named(`state-${state}-fg`, `state-${state}`)),
    // The stage: text and muted text on the surface and the film strip, plus its own focus ring.
    ...["stage", "stage-film"].flatMap((bg) => [
      named("stage-foreground", bg),
      named("stage-muted-foreground", bg),
      named("stage-ring", bg, RING),
    ]),
    // The favorite mark in the film strip: text on it, and the mark itself stands out from the strip and its cells.
    named("stage-favorite-foreground", "stage-favorite"),
    named("stage-favorite", "stage-film", RING),
    // The marker strokes on the content (ring "fits", cross "none fits"): graphics, 3:1 against the stage.
    named("stage-favorite", "stage", RING),
    named("stage-mark-none", "stage", RING),
    // The pass progress (`ProgressStrip`): confirmed, changed, none fits and commented stand out as surfaces from the
    // work surface and, on phones, from the card.
    ...["state-game-fg", "signal", "destructive", "state-attn-fg"].flatMap((fg) =>
      ["muted", "card"].map((bg) => named(fg, bg, RING)),
    ),
    named("ring", "background", RING),
    named("ring", "card", RING),
    named("ring", "muted", RING),
    // The field border makes a field recognizable (WCAG 1.4.11): 3:1 against the surfaces fields sit on (only card,
    // popover and work surface; inside, every field is `card`). On `background`, `secondary` and `accent` it would have
    // 2.75 to 2.89:1; no field sits there (ADR 0029, addenda).
    ...["card", "popover", "muted"].map((bg) => named("input", bg, RING)),
    // Verdict keys on the card and under the pointer (`accent`): none fits red, comment yellow; "destructive" on all
    // surfaces is already covered above.
    ...["card", "popover", "muted", "accent"].map((bg) => named("state-attn-fg", bg)),
    // Button and menu item "destructive": text in its own color on each of its tints (rest, hover, focus) over card and
    // work surface.
    ...tints.flatMap((tint) =>
      ["card", "muted"].map((bg) => ({
        label: `destructive on destructive/${Math.round(tint * 100)} over ${bg}`,
        fg: destructive,
        bg: mix(destructive, rgb(theme, bg), tint),
        px: 16,
      })),
    ),
  ];
}

/**
 * The pairs in the stage subtree: every text color of the building blocks on each of their surfaces (background is the
 * stage itself), surfaces with their own text color, the focus ring, the pins (ADR 0013) and the waveform.
 */
function stagePairs(theme: Record<string, string>) {
  const named = (fg: string, bg: string, px = 16) => ({
    label: `stage: ${fg} on ${bg}`,
    fg: rgb(theme, fg),
    bg: rgb(theme, bg),
    px,
  });
  const surfaces = ["background", "card", "popover", "muted", "secondary", "accent"];
  return [
    ...["foreground", "muted-foreground", "destructive"].flatMap((fg) =>
      surfaces.map((bg) => named(fg, bg)),
    ),
    ...["card", "popover", "primary", "secondary", "accent", "signal"].map((name) =>
      named(`${name}-foreground`, name),
    ),
    ...["background", "card", "secondary", "accent"].map((bg) => named("ring", bg, RING)),
    // Pins: an open one stands out by its fill, a resolved one and a ghost pin by their border; the number is readable on
    // the fill.
    named("signal", "background", RING),
    named("status-approved-fg", "background", RING),
    named("status-approved-fg", "status-approved"),
    named("foreground", "card"),
    // An active pin carries `ring-ring/70` (`pin-marker.tsx`): mixed over the stage still 3:1.
    {
      label: "stage: ring/70 (active pin) on background",
      fg: mix(rgb(theme, "ring"), rgb(theme, "background"), 0.7),
      bg: rgb(theme, "background"),
      px: RING,
    },
    // Fields: border 3:1 on every surface a field can sit on.
    ...["background", "card", "secondary"].map((bg) => named("input", bg, RING)),
    // Keys and tags with their own tone (`VerdictKey`, `HangTag`), statuses, states.
    named("verdict-pass-foreground", "verdict-pass"),
    ...["background", "card", "secondary"].map((bg) => named("state-attn-fg", bg)),
    ...STATUSES.map((status) => named(`status-${status}-fg`, `status-${status}`)),
    ...STATES.map((state) => named(`state-${state}-fg`, `state-${state}`)),
    // The waveform is a surface: 3:1 against the stage, played and unplayed.
    named("wave", "background", RING),
    named("wave-played", "background", RING),
  ];
}

const failing = (list: { label: string; fg: Rgb; bg: Rgb; px: number }[]) =>
  list
    .map((p) => ({ ...p, ratio: contrast(p.fg, p.bg), min: required(p.px) }))
    .filter((p) => p.ratio < p.min)
    .map((p) => `${p.label}: ${p.ratio.toFixed(2)}:1 instead of ${p.min}:1`);

test("the calculation matches the WCAG examples", () => {
  expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
  // #767676 on white is the well-known 4.5:1 threshold.
  expect(contrast([0x76, 0x76, 0x76], [255, 255, 255])).toBeCloseTo(4.54, 2);
  expect(required(23.9)).toBe(4.5);
  expect(required(24)).toBe(3);
});

test('the tints of "destructive" come from button and menu', () => {
  // Rest and hover of the button, focus of the menu item; this catches the pattern no longer finding anything.
  expect(TINTS).toEqual({ light: [0.1, 0.12], dark: [0.1, 0.12, 0.15, 0.2] });
});

for (const [name, theme, tints] of THEMES) {
  test(`contrast ${name}: every text color is readable on every surface`, () => {
    expect(failing(pairs(theme, tints))).toEqual([]);
  });
}

/** The ADR values in upper case so that the comparison does not depend on letter case. */
const pick = (theme: Record<string, string>, keys: string[]) =>
  Object.fromEntries(keys.map((k) => [k, theme[k]?.toUpperCase()]));

// ADR 0029, section 4: colors (names as in `index.css`), light | dark.
const ADR_LIGHT = {
  background: "#E2E8EE",
  sidebar: "#E2E8EE",
  muted: "#F4F6F9",
  card: "#FFFFFF",
  popover: "#FFFFFF",
  border: "#D3DBE3",
  foreground: "#14212D",
  "muted-foreground": "#4A5D70",
  primary: "#14212D",
  "primary-foreground": "#FFFFFF",
  secondary: "#E8EDF2",
  accent: "#E8EDF2",
  signal: "#2C52C4",
  ring: "#2C52C4",
  "signal-foreground": "#FFFFFF",
  destructive: "#B3392A",
  edge: "#CDD6DF",
};
const ADR_DARK = {
  background: "#0E1318",
  sidebar: "#0E1318",
  muted: "#171E25",
  card: "#202933",
  popover: "#202933",
  border: "#2A3541",
  foreground: "#EAF0F5",
  "muted-foreground": "#A8B7C5",
  primary: "#EAF0F5",
  "primary-foreground": "#0E1318",
  secondary: "#26313C",
  accent: "#2B3744",
  signal: "#93ABFF",
  ring: "#93ABFF",
  "signal-foreground": "#0E1318",
  destructive: "#FF8E7B",
  edge: "#0B0F13",
};
// The cast states: text on surface.
const ADR_STATES_LIGHT = {
  "state-attn-fg": "#8F5B00",
  "state-attn": "#FCEBC2",
  "state-new-fg": "#2C52C4",
  "state-new": "#DBE4FB",
  "state-game-fg": "#17704F",
  "state-game": "#CFEADD",
  "state-need-fg": "#85378A",
  "state-need": "#EFD9F0",
  "state-left-fg": "#AD3825",
  "state-left": "#F7D9D2",
  "state-never-fg": "#4F6070",
  "state-never": "#DFE6ED",
  "state-stock-fg": "#46688A",
  "state-stock": "#D9E5F0",
};
const ADR_STATES_DARK = {
  "state-attn-fg": "#F2B92E",
  "state-attn": "#3A2F12",
  "state-new-fg": "#93ABFF",
  "state-new": "#1D2A50",
  "state-game-fg": "#5FD3A2",
  "state-game": "#163A2C",
  "state-need-fg": "#DC9FDF",
  "state-need": "#3B2441",
  "state-left-fg": "#FF8E7B",
  "state-left": "#41201A",
  "state-never-fg": "#9BAAB9",
  "state-never": "#26313C",
  "state-stock-fg": "#8FB0D1",
  "state-stock": "#22313F",
};
// Section 5: the stage, the same in both themes.
const ADR_STAGE = {
  stage: "#0D0D0F",
  "stage-foreground": "#ECECEE",
  "stage-muted-foreground": "#A9A9B1",
  "stage-border": "#2E2E33",
  "stage-film": "#0A0A0B",
  "stage-ring": "#93ABFF",
  "stage-favorite": "#FFD23F",
  "stage-mark-none": "#FF6B57",
};
// Section 3: the palette in assignment order, surface and `ink`.
const ADR_CRATES = [
  ["amber", "#E8912D", "#2A1600"],
  ["teal", "#2A9D8F", "#04201C"],
  ["violet", "#7E62D9", "#FFFFFF"],
  ["cobalt", "#2F6AD0", "#FFFFFF"],
  ["rose", "#CC3D68", "#FFFFFF"],
  ["sky", "#19A7C9", "#021D25"],
  ["orchid", "#9D52A8", "#FFFFFF"],
  ["moss", "#5FA23A", "#08200A"],
  ["olive", "#9AA12C", "#1B1D02"],
  ["brick", "#D2603A", "#1F0A03"],
];

test("light: the colors of ADR 0029", () => {
  expect(pick(light, Object.keys(ADR_LIGHT))).toEqual(ADR_LIGHT);
  expect(pick(light, Object.keys(ADR_STATES_LIGHT))).toEqual(ADR_STATES_LIGHT);
});

test("dark: the colors of ADR 0029", () => {
  expect(pick(dark, Object.keys(ADR_DARK))).toEqual(ADR_DARK);
  expect(pick(dark, Object.keys(ADR_STATES_DARK))).toEqual(ADR_STATES_DARK);
});

test("the stage is the same in both themes", () => {
  expect(pick(light, Object.keys(ADR_STAGE))).toEqual(ADR_STAGE);
  expect(pick(dark, Object.keys(ADR_STAGE))).toEqual(ADR_STAGE);
});

/**
 * The tokens the building blocks (`components/ui/*`) read and that `.stage` therefore has to redefine: from their classes
 * (`bg-card`, `text-state-attn-fg/80` …) and `var(--…)`, matched against the colors in `@theme inline`. The stage values
 * themselves (`stage-*`) and the project color (`crate*`, set via `data-crate`) apply unchanged. Plus the pins
 * (`components/pins/*`) with signal and status.
 */
function stageTokens() {
  const colors = new Set([...css.matchAll(/--color-([\w-]+):/g)].map((m) => m[1] ?? ""));
  const text = sources()
    .filter(({ file }) => /^components\/(ui|pins)\//.test(file))
    .map(({ text }) => text)
    .join(" ");
  const found = [
    ...text.matchAll(
      /(?:^|[\s"'`:[(-])(?:bg|text|border|ring|outline|fill|stroke|shadow|decoration|caret|divide|from|to|via)-([a-z][\w-]*)/g,
    ),
    ...text.matchAll(/var\(--([a-z][\w-]*)/g),
  ].map((m) => m[1] ?? "");
  return [...new Set(found)]
    .filter((name) => colors.has(name) && !/^(stage|crate)/.test(name))
    .sort();
}
const STAGE_TOKENS = stageTokens();

test("stage: redefines every token of the building blocks, with the ADR values", () => {
  const own = variables(".stage");
  expect(STAGE_TOKENS.filter((name) => !(name in own))).toEqual([]);
  for (const theme of [light, dark]) {
    const stage = onStage(theme);
    expect(pick(stage, ["background", "foreground", "muted-foreground", "border", "ring"])).toEqual(
      {
        background: ADR_STAGE.stage,
        foreground: ADR_STAGE["stage-foreground"],
        "muted-foreground": ADR_STAGE["stage-muted-foreground"],
        border: ADR_STAGE["stage-border"],
        ring: ADR_STAGE["stage-ring"],
      },
    );
  }
});

test("stage: the tokens come from the building blocks (the pattern finds them)", () => {
  expect(STAGE_TOKENS).toEqual(
    expect.arrayContaining(["card", "input", "verdict-pass", "state-attn-fg", "status-approved"]),
  );
});

test("stage: verdict, statuses and states carry the dark theme values", () => {
  const own = variables(".stage");
  const names = Object.keys(own).filter((name) => /^(verdict|status|state)-/.test(name));
  expect(names.length).toBe(2 + STATUSES.length * 2 + STATES.length * 2);
  expect(pick(own, names)).toEqual(pick(dark, names));
});

test("stage: light and dark are identical inside it", () => {
  const names = Object.keys(variables(".stage"));
  expect(pick(onStage(dark), names)).toEqual(pick(onStage(light), names));
});

for (const [name, theme] of THEMES) {
  test(`stage, ${name}: text, ring, pins and waveform stand out`, () => {
    expect(failing(stagePairs(onStage(theme)))).toEqual([]);
  });
}

test("project colors: exactly the ten palette rules with surface and ink", () => {
  expect(
    crates().map(([key, vars]) => [
      key,
      vars.crate?.toUpperCase(),
      vars["crate-ink"]?.toUpperCase(),
    ]),
  ).toEqual(ADR_CRATES);
});

test("project colors: ink is readable on the surface", () => {
  const list = crates().map(([key, vars]) => ({
    label: `crate-ink on crate (${key})`,
    fg: rgb(vars, "crate-ink"),
    bg: rgb(vars, "crate"),
    px: 16,
  }));
  expect(list).toHaveLength(10);
  expect(failing(list)).toEqual([]);
});

test('project colors: the count on the project color (pill in "Start pass · n" and at the current project) is readable', () => {
  // Tone and shape live once in `crate.tsx` (`CRATE_COUNT`, `COUNT_PILL`); the test reads the source so that it cannot
  // drift from it. The pill is 11.5 px, so it needs 4.5:1.
  const source = readFileSync(join(import.meta.dirname, "components/crate.tsx"), "utf8");
  const tone = /CRATE_COUNT\s*=\s*"([^"]+)"/.exec(source)?.[1] ?? "";
  const fg = /(?:^|\s)text-([\w-]+)/.exec(tone)?.[1] ?? "";
  const bg = /(?:^|\s)bg-([\w-]+)/.exec(tone)?.[1] ?? "";
  expect([fg, bg].every((name) => name.startsWith("crate"))).toBe(true);
  expect(/text-\[11\.5px\]/.test(/COUNT_PILL\s*=\s*"([^"]+)"/.exec(source)?.[1] ?? "")).toBe(true);
  const list = crates().map(([key, vars]) => ({
    label: `pill: ${fg} on ${bg} (${key})`,
    fg: rgb(vars, fg),
    bg: rgb(vars, bg),
    px: 11.5,
  }));
  expect(list).toHaveLength(10);
  expect(failing(list)).toEqual([]);
  // Both places use this tone; a surface darkened with black (formerly `bg-black/15` and `/20`) fell below 4.5:1 for
  // teal, brick and moss.
  for (const file of ["components/cast/start-pass-link.tsx", "components/nav-parts.tsx"]) {
    const text = readFileSync(join(import.meta.dirname, file), "utf8");
    expect(/CrateCount|CRATE_COUNT/.test(text), file).toBe(true);
    expect(text, file).not.toMatch(/bg-black\//);
  }
});

test("project colors: the focus of the `crate` button stands out on every color (outline in foreground with offset)", () => {
  // `ring` sits on the project color and would have hardly any contrast on cobalt. The variant's outline therefore has an
  // offset: on both sides of it lies the background (work surface, card, page), never the project color.
  const button = readFileSync(join(import.meta.dirname, "components/ui/button.tsx"), "utf8");
  const crate = /crate:\s*"([^"]+)"/.exec(button)?.[1] ?? "";
  const focus = crate.split(/\s+/).filter((token) => token.startsWith("focus-visible:"));
  expect(focus).toEqual(
    expect.arrayContaining([
      "focus-visible:ring-0",
      "focus-visible:outline-solid",
      "focus-visible:outline-2",
      "focus-visible:outline-offset-2",
      "focus-visible:outline-foreground",
    ]),
  );
  const list = THEMES.flatMap(([name, theme]) =>
    ["background", "card", "muted"].map((bg) => ({
      label: `${name}: focus of the crate button (foreground) on ${bg}`,
      fg: rgb(theme, "foreground"),
      bg: rgb(theme, bg),
      px: RING,
    })),
  );
  expect(failing(list)).toEqual([]);
  // Against the shell ring: on at least one project color (cobalt) it would fall below 3:1, so the offset is needed.
  const cobalt = crates().find(([key]) => key === "cobalt")?.[1] ?? {};
  expect(contrast(rgb(light, "ring"), rgb(cobalt, "crate"))).toBeLessThan(3);
});

test("shapes: tile 28, panel 24, row 20, button 15 (small 12), field 16, pill 999", () => {
  // The shapes apply in both themes and therefore live in the `@theme { … }` block.
  const shapes = declarations(/^@theme\s*{([^}]*)}/m.exec(css)?.[1] ?? "");
  expect(shapes).toEqual({
    "radius-tile": "28px",
    "radius-panel": "24px",
    "radius-row": "20px",
    "radius-button": "15px",
    "radius-button-sm": "12px",
    "radius-field": "16px",
    "radius-pill": "999px",
  });
});

test("project colors: the rules in `index.css` are exactly the palette from `@kiste/core`", () => {
  // The assignment order (`PROJECT_COLORS`) is also the order of the rules.
  expect(crates().map(([key]) => key)).toEqual([...PROJECT_COLORS]);
});

/** All UI source files, without tests (with `tests`, including them). */
function sources(dir = import.meta.dirname, tests = false): { file: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path, tests);
    if (!/\.(tsx?|css)$/.test(entry.name) || (!tests && /\.test\.tsx?$/.test(entry.name)))
      return [];
    // Paths with `/` on every platform, as the allow lists write them.
    const file = path.slice(import.meta.dirname.length + 1).replaceAll(sep, "/");
    return [{ file, text: readFileSync(path, "utf8") }];
  });
}

/**
 * Tinted rings that are not focus rings: the highlight of the active pin and the dashed placeholder while placing a pin.
 * Their focus is shown by `focus-visible:ring-ring` (opaque) on top.
 */
const NOT_FOCUS_RINGS = [
  "components/pins/pin-marker.tsx: ring-ring/70",
  "components/asset-detail/image-pins.tsx: ring-ring/40",
  "components/asset-detail/model-pins.tsx: ring-ring/40",
];

test("focus ring: opaque everywhere so that it reaches 3:1", () => {
  // A tint (`ring-ring/50`) would be 2.2 to 3.0:1 over card and work surface. The search covers every class of every
  // source file: a ring or outline color with opacity behind a variant containing "focus" (`focus-visible:`,
  // `group-focus-within:`, `has-focus-visible:`, `peer-focus:` …), whatever the color, and every tinted `ring` color
  // wherever it appears.
  const found = sources().flatMap(({ file, text }) =>
    [...text.matchAll(/[^\s"'`{}(),]+/g)]
      .map((m) => m[0])
      .filter((token) => {
        const parts = token.split(":");
        const utility = parts.pop() ?? "";
        const tinted = /^(?:ring|outline)-(?!offset)[\w-]+\/\d+!?$/.test(utility);
        const focus = parts.some((variant) => variant.includes("focus"));
        return tinted && (focus || /^(?:ring|outline)-ring\//.test(utility));
      })
      .map((token) => `${file}: ${token}`),
  );
  expect(found.filter((finding) => !NOT_FOCUS_RINGS.includes(finding))).toEqual([]);
  // The exceptions still exist (otherwise they belong off the list), and the pattern finds them: so it really searches.
  expect(found.filter((finding) => NOT_FOCUS_RINGS.includes(finding)).sort()).toEqual(
    [...NOT_FOCUS_RINGS].sort(),
  );
  // The building blocks really use the opaque ring.
  const ui = sources().filter(({ file }) => file.startsWith("components/ui/"));
  expect(
    ui.filter(({ text }) => text.includes("focus-visible:ring-ring")).length,
  ).toBeGreaterThanOrEqual(3);
});

test("`cn` always comes from `@/lib/utils`, which knows the custom shapes, in tests too", () => {
  // Tests too: a test that combines classes with the raw `cn` would see a different result than the building blocks.
  const direct = sources(import.meta.dirname, true)
    .filter(({ file, text }) => file !== "lib/utils.ts" && /from "cn(?:\/[\w-]+)?"/.test(text))
    .map(({ file }) => file);
  expect(direct).toEqual([]);
});
