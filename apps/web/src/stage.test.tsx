// Die Bühne (ADR 0029, Abschnitt 5): Der Baustein `Stage` trägt die Klasse `stage`, die in `index.css` die Tokens neu
// belegt (die Werte prüft `colors.test.ts`); Bild, 3D, Video, Ton und Sprite stehen darauf, Text und Datei-Info nicht.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, test } from "vitest";
import { Button } from "@/components/ui/button";
import { Stage } from "@/components/ui/stage";

afterEach(cleanup);

const read = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8");

test("Stage: trägt die Klasse der Bühne, Radius und Fläche, und gibt Ref, Rolle und Klassen weiter", () => {
  const ref = createRef<HTMLDivElement>();
  render(
    <Stage ref={ref} role="application" tabIndex={0} aria-label="Bühne" className="h-40">
      <Button>Zoom</Button>
    </Stage>,
  );
  const stage = screen.getByRole("application", { name: "Bühne" });
  expect(ref.current).toBe(stage);
  expect(stage.dataset.slot).toBe("stage");
  expect(stage.classList).toContain("stage");
  expect(stage.classList).toContain("bg-stage");
  expect(stage.classList).toContain("rounded-tile");
  expect(stage.classList).toContain("h-40");
  // Der Fokusring steht innen am Rand, in der Farbe des Rings der Bühne (`--ring` ist dort `stage-ring`).
  expect(stage.className).toContain("focus-visible:outline-ring");
  // `outline-none` setzt den Stil auf `none`; ohne `outline-solid` hätte der Ring Breite, aber keinen Strich.
  expect(stage.className).toContain("focus-visible:outline-solid");
  expect(stage.className).toContain("focus-visible:-outline-offset-3");
  // Bausteine darin bekommen keine eigene Variante: Sie lesen die neu belegten Tokens.
  expect(screen.getByRole("button", { name: "Zoom" }).closest(".stage")).toBe(stage);
});

test("Stage mit asChild: das Kind trägt die Bühne, eine eigene Fläche des Aufrufers ersetzt die der Bühne", () => {
  render(
    <Stage asChild className="bg-white">
      <section aria-label="Ton" />
    </Stage>,
  );
  const section = screen.getByRole("region", { name: "Ton" });
  expect(section.classList).toContain("stage");
  expect(section.classList).toContain("bg-white");
  expect(section.classList).not.toContain("bg-stage");
});

test("index.css: `.stage` belegt die Tokens neu, die dark-Variante gilt auf der Bühne", () => {
  const css = read("index.css");
  expect(css).toMatch(/^\.stage\s*{[^}]*--foreground: var\(--stage-foreground\);/m);
  expect(css).toMatch(/^\.stage\s*{[^}]*--ring: var\(--stage-ring\);/m);
  expect(css).toMatch(/^\.stage\s*{[^}]*color-scheme: dark;/m);
  expect(css).toContain("@custom-variant dark (&:is(.dark *, .stage, .stage *));");
});

/** Alle Quelldateien unter `components/`, Pfad relativ zu `src`. */
function components(dir = join(import.meta.dirname, "components")): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return components(path);
    return /\.tsx?$/.test(entry.name) ? [path.slice(import.meta.dirname.length + 1)] : [];
  });
}

/**
 * Erlaubt: die Bühne selbst, das Farbfeld „Dunkel“ der Hintergrundwahl des Sprite-Players (zeigt die Bühnenfarbe als
 * Wahl, 16 px), und die durchscheinenden Abdunkelungen hinter Dialogen und Blättern (`bg-black/40`) und auf der Kiste.
 * Der Filmstreifen ist eine `Stage` mit der Fläche `stage-film` (ADR 0029, Abschnitt 5); seine gelbe Marke des Favoriten
 * ist keine dunkle Fläche, ebenso die Marke des Favoriten im Kontaktabzug der Set-Seite.
 */
const ALLOWED = [
  "components/ui/stage.tsx: bg-stage",
  "components/sprite/sprite-player.tsx: bg-stage",
  "components/pass/filmstrip.tsx: bg-stage-film",
  "components/pass/filmstrip.tsx: bg-stage-favorite",
  "components/sets/candidate-badges.tsx: bg-stage-favorite",
];

test("Dunkle Flächen entstehen nur über Stage: keine dunklen Hintergründe ad hoc unter components/", () => {
  const found = components().flatMap((file) =>
    [
      ...read(file).matchAll(
        /\bbg-(?:stage[\w-]*|black|neutral-\d+|zinc-\d+|gray-\d+|slate-\d+|stone-\d+|\[#[^\]]*\])(?!\/)/g,
      ),
    ].map((m) => `${file}: ${m[0]}`),
  );
  expect(found.filter((finding) => !ALLOWED.includes(finding))).toEqual([]);
  // Das Muster findet die erlaubten Stellen: Es sucht also wirklich.
  expect(found.filter((finding) => ALLOWED.includes(finding)).sort()).toEqual([...ALLOWED].sort());
  // Text und Datei-Info bleiben Lesefläche in der Hülle.
  for (const file of [
    "components/asset-detail/viewers/text-viewer.tsx",
    "components/asset-detail/viewers/file-info-viewer.tsx",
  ]) {
    expect(read(file), file).not.toContain("<Stage");
  }
});
