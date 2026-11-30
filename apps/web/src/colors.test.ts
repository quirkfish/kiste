// Farb-Tokens und Formen aus `index.css` (ADR 0029): Die Werte der ADR stimmen, und jede Textfarbe ist auf jeder Fläche
// lesbar, hell wie dunkel, auf der Bühne und auf jeder Projektfarbe. Gelesen wird die CSS-Datei selbst, damit der Test
// nicht eine zweite Kopie der Werte pflegt.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_COLORS } from "@kiste/core";
import { expect, test } from "vitest";

const css = readFileSync(join(import.meta.dirname, "index.css"), "utf8");

/** Die Variablen eines Regelrumpfs als Name ohne `--` → Wert. */
function declarations(body: string) {
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]?.trim()]),
  ) as Record<string, string>;
}

/** Die Variablen eines Blocks (`:root`, `.dark`, `.stage`). */
function variables(selector: ":root" | ".dark" | ".stage") {
  const pattern = new RegExp(`^${selector.replace(".", "\\.")}\\s*{([^}]*)}`, "m");
  return declarations(pattern.exec(css)?.[1] ?? "");
}

/** Die Regeln `[data-crate="<key>"] { … }` als Schlüssel → Variablen, in der Reihenfolge der Datei. */
function crates() {
  return [...css.matchAll(/^\[data-crate="([^"]+)"\]\s*{([^}]*)}/gm)].map(
    (m) => [m[1] ?? "", declarations(m[2] ?? "")] as const,
  );
}

const light = variables(":root");
// `.dark` überschreibt nur, was sich ändert; alles andere (etwa die Bühne) gilt wie hell.
const dark = { ...light, ...variables(".dark") };

/**
 * Was im Teilbaum der Bühne gilt (`.stage`, Baustein `Stage`) unter einem Theme: dessen Werte, darüber die der Bühne. Ein
 * Wert `var(--stage-…)` gilt, wie ihn das Theme an der Stelle der Bühne hat.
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
 * Die Tönungen von „destructive“ (Ruhe, Zeiger, Fokus) aus den Klassen der Bausteine selbst, damit der Test nicht von
 * ihnen abweichen kann: `bg-destructive/10` gilt hell (und dunkel, wo nichts es überschreibt), `dark:…/20` nur dunkel.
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

/** Name, Werte und die Tönungen von „destructive“, die in diesem Theme vorkommen können. */
const THEMES = [
  ["hell", light, TINTS.light],
  ["dunkel", dark, TINTS.dark],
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

/** Jede Textfarbe auf jeder Fläche, auf der sie vorkommen darf; `muted` ist die Arbeitsfläche. */
const TEXTS = ["foreground", "muted-foreground", "signal", "destructive"];
const SURFACES = ["background", "card", "popover", "muted", "sidebar", "secondary", "accent"];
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
  "verdict-pass",
];
const STATUSES = ["draft", "review", "approved", "rejected"];
/** Zustände der Besetzung (ADR 0029): Schrift `state-<name>-fg` auf Fläche `state-<name>`. */
const STATES = ["attn", "new", "game", "need", "left", "never", "stock"];
/** Fokusring, Fläche: kein Text, aber 3:1 (WCAG 1.4.11); Größe 24 steht dafür. */
const RING = 24;

/** Alle Paare (Text, Grund, Schriftgröße in px) eines Themes; Größe 16 steht für Fließtext. */
function pairs(theme: Record<string, string>, tints: readonly number[]) {
  const named = (fg: string, bg: string, px = 16) => ({
    label: `${fg} auf ${bg}`,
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
    // Die Bühne: Text und gedämpfter Text auf der Fläche und dem Filmstreifen, dazu ihr eigener Fokusring.
    ...["stage", "stage-film"].flatMap((bg) => [
      named("stage-foreground", bg),
      named("stage-muted-foreground", bg),
      named("stage-ring", bg, RING),
    ]),
    // Die Marke des Favoriten im Filmstreifen: Schrift darauf, und sie selbst hebt sich vom Streifen und seinen Feldern ab.
    named("stage-favorite-foreground", "stage-favorite"),
    named("stage-favorite", "stage-film", RING),
    // Die Fettstift-Zeichen auf dem Inhalt (Ring „Passt“, Kreuz „Keiner passt“): Grafik, 3:1 gegen die Bühne.
    named("stage-favorite", "stage", RING),
    named("stage-mark-none", "stage", RING),
    // Der Fortschritt des Durchgangs (`ProgressStrip`): bestätigt, umgewählt, keiner passt und kommentiert heben sich als
    // Flächen von der Arbeitsfläche ab und, am Handy, von der Karte.
    ...["state-game-fg", "signal", "destructive", "state-attn-fg"].flatMap((fg) =>
      ["muted", "card"].map((bg) => named(fg, bg, RING)),
    ),
    named("ring", "background", RING),
    named("ring", "card", RING),
    named("ring", "muted", RING),
    // Der Feldrand macht ein Feld erkennbar (WCAG 1.4.11): 3:1 gegen die Flächen, auf denen Felder stehen (gemessen in
    // #423: nur Karte, Popover und Arbeitsfläche; innen ist jedes Feld `card`). Auf `background`, `secondary` und `accent`
    // hätte er 2,75 bis 2,89:1, dort steht keins (ADR 0029, Nachträge).
    ...["card", "popover", "muted"].map((bg) => named("input", bg, RING)),
    // Urteilstasten auf der Karte und unter dem Zeiger (`accent`): Keiner passt rot, Kommentieren gelb; „destructive“ auf
    // allen Flächen steht schon oben.
    ...["card", "popover", "muted", "accent"].map((bg) => named("state-attn-fg", bg)),
    // Schaltfläche und Menüeintrag „destructive“: Text in der eigenen Farbe auf jeder ihrer Tönungen (Ruhe, Zeiger,
    // Fokus) über Karte und Arbeitsfläche.
    ...tints.flatMap((tint) =>
      ["card", "muted"].map((bg) => ({
        label: `destructive auf destructive/${Math.round(tint * 100)} über ${bg}`,
        fg: destructive,
        bg: mix(destructive, rgb(theme, bg), tint),
        px: 16,
      })),
    ),
  ];
}

/**
 * Die Paare im Teilbaum der Bühne: Jede Textfarbe der Bausteine auf jeder ihrer Flächen (Grund ist die Bühne selbst),
 * Flächen mit eigener Schrift, der Fokusring, die Punkte (ADR 0013) und die Wellenform.
 */
function stagePairs(theme: Record<string, string>) {
  const named = (fg: string, bg: string, px = 16) => ({
    label: `Bühne: ${fg} auf ${bg}`,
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
    // Punkte: Ein offener hebt sich mit seiner Füllung ab, ein erledigter und ein Geisterpunkt mit ihrem Rand; die Nummer
    // steht lesbar auf der Füllung.
    named("signal", "background", RING),
    named("status-approved-fg", "background", RING),
    named("status-approved-fg", "status-approved"),
    named("foreground", "card"),
    // Ein aktiver Punkt trägt `ring-ring/70` (`pin-marker.tsx`): gemischt über der Bühne noch 3:1.
    {
      label: "Bühne: ring/70 (aktiver Punkt) auf background",
      fg: mix(rgb(theme, "ring"), rgb(theme, "background"), 0.7),
      bg: rgb(theme, "background"),
      px: RING,
    },
    // Felder: Rand 3:1 auf jeder Fläche, auf der ein Feld stehen kann.
    ...["background", "card", "secondary"].map((bg) => named("input", bg, RING)),
    // Tasten und Anhänger mit eigenem Ton (`VerdictKey`, `HangTag`), Status, Zustände.
    named("verdict-pass-foreground", "verdict-pass"),
    ...["background", "card", "secondary"].map((bg) => named("state-attn-fg", bg)),
    ...STATUSES.map((status) => named(`status-${status}-fg`, `status-${status}`)),
    ...STATES.map((state) => named(`state-${state}-fg`, `state-${state}`)),
    // Die Wellenform ist eine Fläche: 3:1 gegen die Bühne, gespielt wie ungespielt.
    named("wave", "background", RING),
    named("wave-played", "background", RING),
  ];
}

const failing = (list: { label: string; fg: Rgb; bg: Rgb; px: number }[]) =>
  list
    .map((p) => ({ ...p, ratio: contrast(p.fg, p.bg), min: required(p.px) }))
    .filter((p) => p.ratio < p.min)
    .map((p) => `${p.label}: ${p.ratio.toFixed(2)}:1 statt ${p.min}:1`);

test("die Berechnung stimmt mit den Beispielen der WCAG überein", () => {
  expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
  // #767676 auf Weiß ist die bekannte Grenze von 4,5:1.
  expect(contrast([0x76, 0x76, 0x76], [255, 255, 255])).toBeCloseTo(4.54, 2);
  expect(required(23.9)).toBe(4.5);
  expect(required(24)).toBe(3);
});

test("die Tönungen von „destructive“ kommen aus Schaltfläche und Menü", () => {
  // Ruhe und Zeiger der Schaltfläche, Fokus des Menüeintrags; so fällt auf, wenn das Muster nichts mehr findet.
  expect(TINTS).toEqual({ light: [0.1, 0.12], dark: [0.1, 0.12, 0.15, 0.2] });
});

for (const [name, theme, tints] of THEMES) {
  test(`Kontrast ${name}: jede Textfarbe ist auf jeder Fläche lesbar`, () => {
    expect(failing(pairs(theme, tints))).toEqual([]);
  });
}

/** Die Werte der ADR in Großbuchstaben, damit der Vergleich nicht an der Schreibweise hängt. */
const pick = (theme: Record<string, string>, keys: string[]) =>
  Object.fromEntries(keys.map((k) => [k, theme[k]?.toUpperCase()]));

// ADR 0029, Abschnitt 4: „Farben (Namen wie in `index.css`)“, hell | dunkel.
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
// Die Zustände der Besetzung: Schrift auf Fläche.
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
// Abschnitt 5: die Bühne, in beiden Themes gleich.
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
// Abschnitt 3: die Palette in der Reihenfolge der Vergabe, Fläche und `ink`.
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

test("hell: die Farben der ADR 0029", () => {
  expect(pick(light, Object.keys(ADR_LIGHT))).toEqual(ADR_LIGHT);
  expect(pick(light, Object.keys(ADR_STATES_LIGHT))).toEqual(ADR_STATES_LIGHT);
});

test("dunkel: die Farben der ADR 0029", () => {
  expect(pick(dark, Object.keys(ADR_DARK))).toEqual(ADR_DARK);
  expect(pick(dark, Object.keys(ADR_STATES_DARK))).toEqual(ADR_STATES_DARK);
});

test("die Bühne ist in beiden Themes dieselbe", () => {
  expect(pick(light, Object.keys(ADR_STAGE))).toEqual(ADR_STAGE);
  expect(pick(dark, Object.keys(ADR_STAGE))).toEqual(ADR_STAGE);
});

/**
 * Die Tokens, die die Bausteine (`components/ui/*`) lesen und die `.stage` deshalb neu belegen muss: aus ihren Klassen
 * (`bg-card`, `text-state-attn-fg/80` …) und `var(--…)`, abgeglichen mit den Farben in `@theme inline`. Die Bühnenwerte
 * selbst (`stage-*`) und die Projektfarbe (`crate*`, gesetzt über `data-crate`) gelten unverändert. Dazu die Punkte
 * (`components/pins/*`) mit Signal und Status.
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

test("Bühne: belegt jedes Token der Bausteine neu, mit den Werten der ADR", () => {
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

test("Bühne: die Tokens kommen aus den Bausteinen (das Muster findet sie)", () => {
  expect(STAGE_TOKENS).toEqual(
    expect.arrayContaining(["card", "input", "verdict-pass", "state-attn-fg", "status-approved"]),
  );
});

test("Bühne: Urteil, Status und Zustände tragen die Werte des dunklen Themes", () => {
  const own = variables(".stage");
  const names = Object.keys(own).filter((name) => /^(verdict|status|state)-/.test(name));
  expect(names.length).toBe(2 + STATUSES.length * 2 + STATES.length * 2);
  expect(pick(own, names)).toEqual(pick(dark, names));
});

test("Bühne: hell und dunkel gilt darin dasselbe", () => {
  const names = Object.keys(variables(".stage"));
  expect(pick(onStage(dark), names)).toEqual(pick(onStage(light), names));
});

for (const [name, theme] of THEMES) {
  test(`Bühne, ${name}: Text, Ring, Punkte und Wellenform heben sich ab`, () => {
    expect(failing(stagePairs(onStage(theme)))).toEqual([]);
  });
}

test("Projektfarben: genau die zehn Regeln der Palette mit Fläche und ink", () => {
  expect(
    crates().map(([key, vars]) => [
      key,
      vars.crate?.toUpperCase(),
      vars["crate-ink"]?.toUpperCase(),
    ]),
  ).toEqual(ADR_CRATES);
});

test("Projektfarben: ink ist auf der Fläche lesbar", () => {
  const list = crates().map(([key, vars]) => ({
    label: `crate-ink auf crate (${key})`,
    fg: rgb(vars, "crate-ink"),
    bg: rgb(vars, "crate"),
    px: 16,
  }));
  expect(list).toHaveLength(10);
  expect(failing(list)).toEqual([]);
});

test("Projektfarben: die Zahl auf der Projektfarbe (Pille in „Durchgang starten · n“ und am aktuellen Projekt) ist lesbar", () => {
  // Ton und Form stehen einmal in `crate.tsx` (`CRATE_COUNT`, `COUNT_PILL`); gelesen wird die Quelle, damit der Test nicht
  // von ihr abweichen kann. Die Pille ist 11,5 px groß, braucht also 4,5:1.
  const source = readFileSync(join(import.meta.dirname, "components/crate.tsx"), "utf8");
  const tone = /CRATE_COUNT\s*=\s*"([^"]+)"/.exec(source)?.[1] ?? "";
  const fg = /(?:^|\s)text-([\w-]+)/.exec(tone)?.[1] ?? "";
  const bg = /(?:^|\s)bg-([\w-]+)/.exec(tone)?.[1] ?? "";
  expect([fg, bg].every((name) => name.startsWith("crate"))).toBe(true);
  expect(/text-\[11\.5px\]/.test(/COUNT_PILL\s*=\s*"([^"]+)"/.exec(source)?.[1] ?? "")).toBe(true);
  const list = crates().map(([key, vars]) => ({
    label: `Pille: ${fg} auf ${bg} (${key})`,
    fg: rgb(vars, fg),
    bg: rgb(vars, bg),
    px: 11.5,
  }));
  expect(list).toHaveLength(10);
  expect(failing(list)).toEqual([]);
  // Beide Orte nehmen diesen Ton; eine mit Schwarz abgedunkelte Fläche (früher `bg-black/15` und `/20`) fiel bei teal,
  // brick und moss unter 4,5:1.
  for (const file of ["components/cast/start-pass-link.tsx", "components/nav-parts.tsx"]) {
    const text = readFileSync(join(import.meta.dirname, file), "utf8");
    expect(/CrateCount|CRATE_COUNT/.test(text), file).toBe(true);
    expect(text, file).not.toMatch(/bg-black\//);
  }
});

test("Projektfarben: der Fokus der Taste `crate` hebt sich bei jeder Farbe ab (Rahmen in foreground mit Abstand)", () => {
  // `ring` liegt auf der Projektfarbe und hätte auf Cobalt kaum Kontrast (Prüfung zu #392). Der Rahmen der Variante steht
  // deshalb mit Abstand: Neben ihm liegt auf beiden Seiten der Grund (Arbeitsfläche, Karte, Seite), nie die Projektfarbe.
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
      label: `${name}: Fokus der Taste crate (foreground) auf ${bg}`,
      fg: rgb(theme, "foreground"),
      bg: rgb(theme, bg),
      px: RING,
    })),
  );
  expect(failing(list)).toEqual([]);
  // Gegen den Ring der Hülle: Auf mindestens einer Projektfarbe (Cobalt) fiele er unter 3:1; der Abstand ist also nötig.
  const cobalt = crates().find(([key]) => key === "cobalt")?.[1] ?? {};
  expect(contrast(rgb(light, "ring"), rgb(cobalt, "crate"))).toBeLessThan(3);
});

test("Formen: Kachel 28, Panel 24, Zeile 20, Taste 15 (klein 12), Feld 16, Pille 999", () => {
  // Die Formen gelten in beiden Themes und stehen deshalb im Block `@theme { … }`.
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

test("Projektfarben: die Regeln in `index.css` sind genau die Palette aus `@kiste/core`", () => {
  // Die Reihenfolge der Vergabe (`PROJECT_COLORS`) ist auch die Reihenfolge der Regeln.
  expect(crates().map(([key]) => key)).toEqual([...PROJECT_COLORS]);
});

/** Alle Quelltexte der Oberfläche, ohne Tests (mit `tests` auch sie). */
function sources(dir = import.meta.dirname, tests = false): { file: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path, tests);
    if (!/\.(tsx?|css)$/.test(entry.name) || (!tests && /\.test\.tsx?$/.test(entry.name)))
      return [];
    return [{ file: path.slice(import.meta.dirname.length + 1), text: readFileSync(path, "utf8") }];
  });
}

/**
 * Getönte Ringe, die keine Fokusringe sind: die Hervorhebung des aktiven Pins und der gestrichelte Platzhalter beim
 * Setzen eines Pins. Ihren Fokus zeigt `focus-visible:ring-ring` (voll) darüber.
 */
const NOT_FOCUS_RINGS = [
  "components/pins/pin-marker.tsx: ring-ring/70",
  "components/asset-detail/image-pins.tsx: ring-ring/40",
  "components/asset-detail/model-pins.tsx: ring-ring/40",
];

test("Fokusring: überall voll deckend, damit er 3:1 erreicht", () => {
  // Eine Tönung (`ring-ring/50`) läge über Karte und Arbeitsfläche bei 2,2 bis 3,0:1 (Prüfung zu #389). Gesucht wird in
  // jeder Klasse jeder Quelldatei: eine Ring- oder Outline-Farbe mit Deckkraft hinter einer Variante mit „focus“
  // (`focus-visible:`, `group-focus-within:`, `has-focus-visible:`, `peer-focus:` …), egal welche Farbe, und jede
  // getönte Farbe `ring`, wo sie steht.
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
  // Die Ausnahmen gibt es noch (sonst gehören sie aus der Liste), und das Muster findet sie: Es sucht also wirklich.
  expect(found.filter((finding) => NOT_FOCUS_RINGS.includes(finding)).sort()).toEqual(
    [...NOT_FOCUS_RINGS].sort(),
  );
  // Die Bausteine benutzen den vollen Ring wirklich.
  const ui = sources().filter(({ file }) => file.startsWith("components/ui/"));
  expect(
    ui.filter(({ text }) => text.includes("focus-visible:ring-ring")).length,
  ).toBeGreaterThanOrEqual(3);
});

test("`cn` kommt überall aus `@/lib/utils`, das die eigenen Formen kennt, auch in Tests", () => {
  // Auch Tests: Ein Test, der Klassen mit dem rohen `cn` zusammensetzt, sähe ein anderes Ergebnis als die Bausteine.
  const direct = sources(import.meta.dirname, true)
    .filter(({ file, text }) => file !== "lib/utils.ts" && /from "cn(?:\/[\w-]+)?"/.test(text))
    .map(({ file }) => file);
  expect(direct).toEqual([]);
});
